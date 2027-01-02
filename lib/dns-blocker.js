'use strict';

// Werbeblocker: ein DNS-Server fürs Heimnetz, der Werbe- und Tracking-Domains
// nicht auflöst. Die Arbeit macht AdGuard Home in einem eigenen Container
// (hearth-dns); Hearth richtet ihn ein und bedient ihn über dessen API.
//
// Hier liegt alles ohne Docker und ohne Express: API-Client, Prüfungen,
// Container-Optionen und die Umrechnung der Antworten fürs Panel.
//
//  - Die Weboberfläche von AdGuard Home hört nur auf 127.0.0.1. Bedient wird
//    sie nur über Hearth, mit einem Zugang, den Hearth erzeugt.
//  - DNS hört nur auf der LAN-Adresse des Servers, nicht auf 0.0.0.0: Port 53
//    auf 127.0.0.53 gehört auf Ubuntu systemd-resolved.
//  - Antworten bekommen nur private Adressen (allowed_clients). Ein offener
//    Resolver im Internet wird sonst für Angriffe auf andere benutzt.

const IMAGE = 'adguard/adguardhome:latest';
const CONTAINER = 'hearth-dns';
const VOLUMES = { conf: 'hearth-dns-conf', work: 'hearth-dns-work' };
const CONF_FILE = '/opt/adguardhome/conf/AdGuardHome.yaml';
const WORK_DIR = '/opt/adguardhome/work';
const API_USER = 'hearth';
const WEB_PORT = 4553;
const DAY = 86400e3;

const UPSTREAMS = {
  quad9:      ['https://dns10.quad9.net/dns-query'],
  cloudflare: ['https://cloudflare-dns.com/dns-query'],
};
// Nur für den Fall, dass der gewählte Anbieter nicht antwortet.
const FALLBACK = ['9.9.9.10', '1.1.1.1'];
const BOOTSTRAP = ['9.9.9.10', '149.112.112.10', '1.1.1.1', '1.0.0.1'];
const PRIVATE_CLIENTS = ['127.0.0.0/8', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '::1/128', 'fc00::/7', 'fe80::/10'];
const LOG_DAYS = [1, 7, 30];
const PAUSE_MINUTES = [5, 30, 60];

const LIST = (n) => `https://adguardteam.github.io/HostlistsRegistry/assets/filter_${n}.txt`;
// Vorschläge in der Filterlisten-Tabelle. Die erste ist von Anfang an aktiv.
const SUGGESTED_LISTS = [
  { id: 'adguard',  name: 'AdGuard DNS filter',            url: LIST(1), on: true },
  { id: 'hagezi',   name: 'HaGeZi Pro',                    url: LIST(48) },
  { id: 'oisd',     name: 'OISD Small',                    url: LIST(5) },
  { id: 'smarttv',  name: 'Smart-TV Blocklist',            url: LIST(7) },
  { id: 'threat',   name: 'HaGeZi Threat Intelligence',    url: LIST(44) },
];

// ── Adressen ────────────────────────────────────────────────────────────────

// /proc/net/route → { iface, gateway } der Standardroute (kleinste Metrik).
function parseDefaultRoute(text) {
  let best = null;
  for (const line of String(text || '').split('\n').slice(1)) {
    const f = line.trim().split(/\s+/);
    if (f.length < 8 || f[1] !== '00000000' || f[7] !== '00000000') continue;
    if (!(parseInt(f[3], 16) & 2) || !/^[0-9A-Fa-f]{8}$/.test(f[2])) continue; // RTF_GATEWAY
    const metric = Number(f[6]) || 0;
    if (best && best.metric <= metric) continue;
    const gateway = f[2].match(/../g).reverse().map((h) => parseInt(h, 16)).join('.');
    best = { iface: f[0], gateway, metric };
  }
  return best && { iface: best.iface, gateway: best.gateway };
}

const _isUla = (ip) => /^f[cd][0-9a-f]{2}:/i.test(ip);

// Die Adressen, unter denen Geräte im Heimnetz den Server erreichen: IPv4 der
// Karte mit der Standardroute und, falls vorhanden, eine feste ULA (fd…). Die
// öffentlichen IPv6-Adressen wechseln und taugen nicht als DNS-Adresse.
function lanAddresses(ifaces, route) {
  const list = (route && ifaces?.[route.iface]) || [];
  const v4 = list.find((a) => a.family === 'IPv4' && !a.internal);
  const ulas = list.filter((a) => a.family === 'IPv6' && !a.internal && _isUla(a.address)).map((a) => a.address);
  // SLAAC mit EUI-64 (…ff:fe…) bleibt gleich; ist nur eine da, ist es die.
  // Bei mehreren ohne EUI-64 ist unklar, welche temporär ist: dann keine.
  const stable = ulas.find((a) => /ff:fe[0-9a-f]{2}:[0-9a-f]{1,4}$/i.test(a)) || (ulas.length === 1 ? ulas[0] : null);
  return { ip: v4?.address || null, ip6: stable, gateway: route?.gateway || null };
}

// ── Eingaben prüfen ─────────────────────────────────────────────────────────

// "https://ads.example.de/x" → "ads.example.de"; null, wenn es keine Domain ist.
function normalizeDomain(input) {
  let s = String(input ?? '').trim().toLowerCase();
  if (!s || s.length > 500) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//.test(s)) s = `http://${s}`;
  let host;
  try { host = new URL(s.replace('://*.', '://')).hostname; } catch (_) { return null; }
  host = host.replace(/\.$/, '');
  if (host.length > 253 || !host.includes('.') || /^[\d.]+$/.test(host)) return null;
  return host.split('.').every((l) => /^[a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?$/.test(l)) ? host : null;
}

function normalizeListUrl(input) {
  const s = String(input ?? '').trim();
  if (!s || s.length > 1000) return null;
  try {
    const u = new URL(s);
    return ['http:', 'https:'].includes(u.protocol) && !u.username && !u.password ? u.href : null;
  } catch (_) { return null; }
}

// Eigene Upstreams: IP, DoH, DoT, DoQ. Zeilen oder Kommas. { list } | { error }.
function parseUpstreams(input) {
  const list = String(input ?? '').split(/[\s,]+/).filter(Boolean);
  if (!list.length || list.length > 8) return { error: list.length ? 'many' : 'empty' };
  const ok = (u) => /^(https|tls|quic):\/\/[a-z0-9.[\]:-]+(\/[\w./?=&-]*)?$/i.test(u)
    || /^(\d{1,3}\.){3}\d{1,3}(:\d{1,5})?$/.test(u)
    || (/^[0-9a-f:]+$/i.test(u) && u.split(':').length > 2);
  const bad = list.find((u) => !ok(u));
  return bad ? { error: 'format', value: bad } : { list };
}

// ── Eigene Regeln ───────────────────────────────────────────────────────────
// Hearth verwaltet genau zwei Formen; alles andere in user_rules (von Hand
// oder über AdGuard angelegt) bleibt unverändert stehen.

const RULE_RE = /^(@@)?\|\|([a-z0-9._-]+)\^(\$important)?$/i;

function splitRules(rules) {
  const out = { block: [], allow: [], other: [] };
  for (const r of rules || []) {
    const m = String(r).trim().match(RULE_RE);
    if (m) out[m[1] ? 'allow' : 'block'].push(m[2].toLowerCase());
    else if (String(r).trim()) out.other.push(r);
  }
  return out;
}

// action: 'block' | 'allow' | 'remove'. Eine Domain hat höchstens eine Regel.
function changeRules(rules, domain, action) {
  const rest = (rules || []).filter((r) => {
    const m = String(r).trim().match(RULE_RE);
    return !(m && m[2].toLowerCase() === domain);
  });
  if (action === 'block') rest.push(`||${domain}^`);
  if (action === 'allow') rest.push(`@@||${domain}^$important`);
  return rest;
}

// ── Container ───────────────────────────────────────────────────────────────

function containerSpec({ webPort = WEB_PORT, tz = '' } = {}) {
  return {
    Image: IMAGE,
    name: CONTAINER,
    Cmd: ['--no-check-update', '-c', CONF_FILE, '-w', WORK_DIR, '--web-addr', `127.0.0.1:${webPort}`],
    Env: tz ? [`TZ=${tz}`] : [],
    Labels: { 'hearth.name': 'Werbeblocker', 'hearth.dns': 'true' },
    HostConfig: {
      NetworkMode: 'host',
      RestartPolicy: { Name: 'unless-stopped' },
      Binds: [`${VOLUMES.conf}:/opt/adguardhome/conf`, `${VOLUMES.work}:${WORK_DIR}`],
    },
  };
}

// AdGuard Home kann seine DNS-Adressen nicht über die API ändern. Dieses
// Skript ersetzt die Liste unter dns.bind_hosts in der Datei; es läuft nur,
// solange der Container steht (sonst überschreibt AdGuard die Datei wieder).
function bindHostsScript(ips, file = CONF_FILE) {
  for (const ip of ips) if (!/^[0-9a-fA-F.:]+$/.test(ip)) throw new Error(`Ungültige Adresse: ${ip}`);
  if (!ips.length) throw new Error('Keine Adresse');
  const items = ips.map((ip) => `print \\"    - \\\\\\"${ip}\\\\\\"\\";`).join(' ');
  const awk = `/^  bind_hosts:/ { print; ${items} skip=1; next } skip && /^    - / { next } { skip=0; print }`;
  return `set -e; [ -s "${file}" ]; awk "${awk}" "${file}" > "${file}.hearth"; ` +
    `grep -q "bind_hosts:" "${file}.hearth"; cat "${file}.hearth" > "${file}"; rm -f "${file}.hearth"`;
}

// ── API-Client ──────────────────────────────────────────────────────────────

function createClient({ base, user = API_USER, password, fetchImpl = fetch, timeout = 10000 }) {
  const auth = 'Basic ' + Buffer.from(`${user}:${password}`).toString('base64');
  return async function call(method, p, body, { ms = timeout } = {}) {
    let res;
    try {
      res = await fetchImpl(`${base}/control${p}`, {
        method,
        headers: { authorization: auth, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        redirect: 'manual',
        signal: AbortSignal.timeout(ms),
      });
    } catch (_) {
      throw Object.assign(new Error('Der Werbeblocker antwortet gerade nicht.'), { statusCode: 503, unreachable: true });
    }
    const text = await res.text();
    if (res.status === 401 || res.status === 403) throw Object.assign(new Error('Der Werbeblocker nimmt Hearths Zugang nicht an.'), { statusCode: 502, denied: true });
    if (res.status >= 300 && res.status < 400) throw Object.assign(new Error('Der Werbeblocker ist noch nicht eingerichtet.'), { statusCode: 503, notConfigured: true });
    if (!res.ok) throw Object.assign(new Error(text.trim().slice(0, 300) || `AdGuard Home: ${res.status}`), { statusCode: 400 });
    try { return JSON.parse(text); } catch (_) { return text; }
  };
}

// ── DNS-Einstellungen ───────────────────────────────────────────────────────

function dnsConfig({ upstream = 'quad9', custom = [], gateway = null }) {
  const list = upstream === 'custom' ? custom : (UPSTREAMS[upstream] || UPSTREAMS.quad9);
  return {
    // Namen wie nas.fritz.box kennt nur der Router selbst.
    upstream_dns: [...list, ...(gateway ? [`[/fritz.box/]${gateway}`] : [])],
    bootstrap_dns: BOOTSTRAP,
    fallback_dns: FALLBACK,
    use_private_ptr_resolvers: !!gateway,
    local_ptr_upstreams: gateway ? [gateway] : [],
    // Voreingestellt sind 20 Anfragen pro Sekunde für ein ganzes /24, also für
    // alle Geräte zusammen. Zu wenig fürs Heimnetz; von außen kommt niemand ran.
    ratelimit: 0,
    cache_optimistic: true,
  };
}

function accessConfig(lanCidrs = []) {
  return {
    allowed_clients: [...new Set([...PRIVATE_CLIENTS, ...lanCidrs])],
    disallowed_clients: [],
    blocked_hosts: ['version.bind', 'id.server', 'hostname.bind'],
  };
}

const logConfig = ({ enabled = true, days = 1, anonymize = true } = {}) => ({
  enabled: !!enabled, interval: days * DAY, anonymize_client_ip: !!anonymize, ignored: [],
});

// ── Antworten fürs Panel ────────────────────────────────────────────────────

const _top = (list, n = 5) => (list || []).slice(0, n).map((o) => { const [name, count] = Object.entries(o)[0] || ['', 0]; return { name, count }; });

function shapeStats(s) {
  const total = Number(s?.num_dns_queries) || 0;
  const blocked = (Number(s?.num_blocked_filtering) || 0) + (Number(s?.num_replaced_safebrowsing) || 0);
  return {
    total, blocked,
    percent: total ? Math.round((1000 * blocked) / total) / 10 : 0,
    avgMs: Math.round((Number(s?.avg_processing_time) || 0) * 1000),
    topBlocked: _top(s?.top_blocked_domains, 6),
  };
}

function shapeFilters(f) {
  const lists = (f?.filters || []).map((x) => ({
    url: x.url, name: x.name || x.url, enabled: !!x.enabled, rules: Number(x.rules_count) || 0, updated: x.last_updated || null,
    suggested: SUGGESTED_LISTS.find((s) => s.url === x.url)?.id || null, added: true,
  }));
  for (const s of SUGGESTED_LISTS) {
    if (!lists.some((l) => l.url === s.url)) lists.push({ url: s.url, name: s.name, enabled: false, rules: 0, updated: null, suggested: s.id, added: false });
  }
  return lists;
}

const BLOCK_REASONS = /^(FilteredBlackList|FilteredBlockedService|FilteredSafeBrowsing|FilteredParental|FilteredInvalid)$/;

function shapeLog(l) {
  return (l?.data || []).map((e) => ({
    time: e.time,
    domain: String(e.question?.unicode_name || e.question?.name || '').replace(/\.$/, ''),
    type: e.question?.type || '',
    client: e.client_info?.name || e.client || '',
    blocked: BLOCK_REASONS.test(e.reason || ''),
    allowed: e.reason === 'NotFilteredWhiteList',
  }));
}

// Der gespeicherte Teil in hearth.config.json, ergänzt um Vorgaben. null = aus.
function normalize(c) {
  if (!c || typeof c !== 'object' || Array.isArray(c) || !c.password) return null;
  return {
    password: String(c.password),
    webPort: Number(c.webPort) || WEB_PORT,
    ip: c.ip || null,
    ip6: c.ip6 || null,
    gateway: c.gateway || null,
    upstream: c.upstream === 'custom' || UPSTREAMS[c.upstream] ? c.upstream : 'quad9',
    customUpstreams: Array.isArray(c.customUpstreams) ? c.customUpstreams : [],
    fwRules: Array.isArray(c.fwRules) ? c.fwRules : [],
  };
}

module.exports = {
  IMAGE, CONTAINER, VOLUMES, API_USER, WEB_PORT, UPSTREAMS, LOG_DAYS, PAUSE_MINUTES, SUGGESTED_LISTS, DAY,
  parseDefaultRoute, lanAddresses, normalizeDomain, normalizeListUrl, parseUpstreams, splitRules, changeRules,
  containerSpec, bindHostsScript, createClient, dnsConfig, accessConfig, logConfig,
  shapeStats, shapeFilters, shapeLog, normalize,
};
