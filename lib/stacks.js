'use strict';
/**
 * Stack-Installation ohne Docker: aus einer Stack-Definition die
 * Container-Optionen, die Vorbereitung auf dem Host und die Reihenfolge
 * berechnen. server.js führt das nur noch aus.
 *
 * Was hier gegenüber früher anders ist:
 *  - Jeder Stack bekommt ein eigenes Docker-Netz (hearth-<id>), und jeder
 *    Dienst ist dort unter seinem Schlüssel erreichbar (`nextcloud-db`,
 *    `prowlarr`, …). Im Standard-Netz von Docker lösen Containernamen nicht
 *    auf – Stacks mit Datenbank konnten sie so nie finden.
 *  - `{secret:name}` in Umgebungsvariablen wird durch ein zufälliges
 *    Passwort ersetzt, das pro Stack einmal erzeugt und gespeichert wird.
 *    Alle Dienste eines Stacks bekommen dasselbe (App und Datenbank passen).
 *  - Mitgelieferte Stacks dürfen den Host vorbereiten: leere Ordner mit dem
 *    richtigen Besitzer anlegen (Grafana, Prometheus, Node-RED, Seerr laufen
 *    nicht als root) und fehlende Startdateien schreiben (prometheus.yml,
 *    mosquitto.conf). Vorhandenes wird nie überschrieben.
 */
const crypto = require('crypto');
const path = require('path');

const SECRET_RE = /\{secret:([a-z0-9_-]{1,40})\}/gi;
const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

/** Name des Docker-Netzes eines Stacks. */
function networkName(stackId) {
  return 'hearth-' + String(stackId || 'stack').toLowerCase().replace(/[^a-z0-9_.-]/g, '-').slice(0, 50);
}

/**
 * Zufälliges Passwort nur aus A–Z, a–z, 0–9 (manche Apps, z. B. Immich,
 * vertragen keine Sonderzeichen). Ohne Modulo-Verzerrung.
 */
function newSecret(len = 32) {
  let out = '';
  while (out.length < len) {
    for (const b of crypto.randomBytes(len * 2)) {
      if (b < 248) out += ALNUM[b % 62];
      if (out.length === len) break;
    }
  }
  return out;
}

/** Alle `{secret:…}`-Namen, die ein Dienst benutzt. */
function secretNames(service) {
  const names = new Set();
  const scan = (s) => { for (const m of String(s ?? '').matchAll(SECRET_RE)) names.add(m[1].toLowerCase()); };
  for (const e of service.env || []) scan(e.value);
  for (const c of service.cmd || []) scan(c);
  for (const n of service.secrets || []) names.add(String(n).toLowerCase());
  return [...names];
}

/** Ergänzt fehlende Passwörter. Rückgabe { secrets, changed }. */
function ensureSecrets(existing, names, gen = newSecret) {
  const secrets = { ...(existing || {}) };
  let changed = false;
  for (const n of names) {
    if (!secrets[n]) { secrets[n] = gen(); changed = true; }
  }
  return { secrets, changed };
}

/** Pfad-Platzhalter `{config}` usw. auflösen (Eingabe > Vorgabe > /<name>). */
function resolvePath(p, pathVars, presetPaths) {
  return String(p).replace(/\{(\w+)\}/g, (_, k) => (pathVars || {})[k] || (presetPaths || {})[k]?.default || `/${k}`);
}

/** `{secret:…}` ersetzen. Unbekannte Namen bleiben stehen (fällt in Tests auf). */
function fillSecrets(s, secrets) {
  return String(s ?? '').replace(SECRET_RE, (all, n) => (secrets || {})[n.toLowerCase()] ?? all);
}

/**
 * Ein Host-Pfad, den wir binden oder vorbereiten: absolut, ohne `..`, ohne
 * Zeichen, die den Bind-String oder das Shell-Skript zerlegen würden.
 */
function validHostPath(p) {
  if (typeof p !== 'string' || !p.startsWith('/') || p.length > 400) return false;
  if (/[\0\n\r:'"`$\\]/.test(p)) return false;
  return !p.split('/').includes('..');
}

function hostPathOrThrow(p) {
  if (!validHostPath(p)) {
    const e = new Error(`Ungültiger Pfad: ${p}`);
    e.statusCode = 400;
    throw e;
  }
  return path.posix.normalize(p);
}

/**
 * Optionen für docker.createContainer.
 *   ports: bereits aufgelöste Ports [{ host, container, proto, ip }]
 *   network: Name des Stack-Netzes (bei extra.network 'host' ignoriert)
 */
function containerSpec({ preset, service, pathVars, secrets, ports, network }) {
  const extra = service.extra || {};
  const hostNet = extra.network === 'host';
  const exposedPorts = {}, portBindings = {};
  for (const p of ports || service.ports || []) {
    if (!p.container) continue;
    const key = `${p.container}/${p.proto === 'udp' ? 'udp' : 'tcp'}`;
    exposedPorts[key] = {};
    if (!hostNet && p.host) {
      (portBindings[key] = portBindings[key] || []).push({ HostIp: p.ip || '', HostPort: String(p.host) });
    }
  }
  // Ein Host-Pfad oder ein benanntes Docker-Volume (`daten:/data`).
  const source = (v) => {
    const r = resolvePath(v.host, pathVars, preset.paths);
    return /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(r) ? r : hostPathOrThrow(r);
  };
  const binds = (service.volumes || [])
    .filter((v) => v.host && v.container)
    .map((v) => `${source(v)}:${v.container}${v.extra || ''}`);

  const spec = {
    Image: service.image,
    name: service.key,
    Env: (service.env || []).map((e) => `${e.key}=${fillSecrets(e.value, secrets)}`),
    Labels: { 'hearth.stack': preset.id, 'hearth.stack.service': service.key },
    ExposedPorts: exposedPorts,
    HostConfig: {
      PortBindings: portBindings,
      Binds: binds,
      RestartPolicy: { Name: 'unless-stopped' },
      Privileged: !!extra.privileged,
      NetworkMode: hostNet ? 'host' : (network || extra.network || 'bridge'),
    },
  };
  if (Array.isArray(service.cmd) && service.cmd.length) spec.Cmd = service.cmd.map((c) => fillSecrets(c, secrets));
  if (extra.user) spec.User = String(extra.user);
  if (extra.init) spec.HostConfig.Init = true;
  if (extra.pid === 'host') spec.HostConfig.PidMode = 'host';
  if (Array.isArray(extra.extraHosts) && extra.extraHosts.length) spec.HostConfig.ExtraHosts = extra.extraHosts.map(String);
  if (extra.shmSize) spec.HostConfig.ShmSize = Number(extra.shmSize);
  if (!hostNet && network) {
    spec.NetworkingConfig = { EndpointsConfig: { [network]: { Aliases: [service.key] } } };
  }
  return spec;
}

/**
 * Reihenfolge für „Fehlende installieren“: Dienste, deren Schlüssel in den
 * Umgebungsvariablen anderer Dienste vorkommt (Datenbank, Redis, MQTT …),
 * zuerst – dann findet die App beim ersten Start schon ihre Datenbank.
 * Sonst bleibt die Reihenfolge der Definition.
 */
function installOrder(services) {
  const list = services || [];
  // Nur Variablen, die einen Rechner meinen – sonst zählt z. B. der
  // Datenbankname „nextcloud“ als Verweis auf den Dienst „nextcloud“.
  const HOSTISH = /(HOST|HOSTNAME|URL|URI|SERVER|REDIS|ADDR|ADDRESS|BROKER|ENDPOINT)$/i;
  const text = (s) => (s.env || [])
    .filter((e) => HOSTISH.test(String(e.key || '')) || String(e.value ?? '').includes('://'))
    .map((e) => String(e.value ?? '')).join(' ');
  const needed = (svc) => list.some((o) => o !== svc && new RegExp(`(^|[^a-z0-9_-])${svc.key.replace(/[^a-z0-9_-]/gi, '')}([^a-z0-9_-]|$)`, 'i').test(text(o)));
  const first = list.filter(needed);
  return [...first, ...list.filter((s) => !first.includes(s))].map((s) => s.key);
}

// ── Host vorbereiten ───────────────────────────────────────────────────────

/** Shell-sicher in einfache Anführungszeichen setzen. */
function q(s) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

/**
 * Schritte aus `service.prepare` (nur mitgelieferte Stacks):
 *   dirs:  [{ path, owner: 'uid:gid' }]          – anlegen; Besitzer nur, wenn leer
 *   files: [{ path, content|content(ctx), owner }] – nur, wenn es die Datei nicht gibt
 * ctx = { secrets } für Inhalte, die ein Passwort brauchen (Mosquitto).
 */
function preparePlan(service, { pathVars, presetPaths, secrets }) {
  const prep = service.prepare || {};
  const res = (p) => hostPathOrThrow(resolvePath(p, pathVars, presetPaths));
  const owner = (o) => (o && /^\d{1,6}:\d{1,6}$/.test(o) ? o : null);
  const dirs = (prep.dirs || []).map((d) => ({ path: res(d.path), owner: owner(d.owner) }));
  const files = (prep.files || []).map((f) => ({
    path: res(f.path),
    owner: owner(f.owner),
    mode: /^[0-7]{3,4}$/.test(f.mode || '') ? f.mode : '644',
    content: typeof f.content === 'function' ? f.content({ secrets: secrets || {} }) : String(f.content ?? ''),
  }));
  return { dirs, files };
}

/**
 * Shell-Skript für einen Hilfscontainer, der den Host unter /host sieht.
 * Ordner: anlegen; Besitzer setzen, wenn er neu oder leer ist (ein von
 * Docker als root angelegter leerer Ordner zählt mit). Dateien: nur, wenn
 * sie fehlen. Nichts Vorhandenes wird geändert.
 */
function prepareScript(plan, root = '/host') {
  const lines = ['set -e'];
  for (const d of plan.dirs) {
    const p = q(root + d.path);
    lines.push(`if [ ! -d ${p} ] || [ -z "$(ls -A ${p} 2>/dev/null)" ]; then mkdir -p ${p}${d.owner ? ` && chown ${d.owner} ${p}` : ''}; fi`);
  }
  for (const f of plan.files) {
    const p = q(root + f.path);
    const dir = q(root + path.posix.dirname(f.path));
    const b64 = Buffer.from(f.content, 'utf8').toString('base64');
    lines.push(`if [ ! -e ${p} ]; then mkdir -p ${dir} && printf '%s' ${q(b64)} | base64 -d > ${p} && chmod ${f.mode} ${p}${f.owner ? ` && chown ${f.owner} ${p}` : ''}; fi`);
  }
  return lines.join('\n');
}

/**
 * Passwortzeile für Mosquitto 2 (mosquitto_passwd, PBKDF2-SHA512,
 * 101 Runden, 12 Byte Salz): `user:$7$101$<salz>$<hash>`.
 */
function mosquittoPasswd(user, password, salt = crypto.randomBytes(12)) {
  const hash = crypto.pbkdf2Sync(String(password), salt, 101, 64, 'sha512');
  return `${user}:$7$101$${salt.toString('base64')}$${hash.toString('base64')}\n`;
}

/** Alle Passwörter eines Stacks aus einem Text entfernen (Logs, Fehler). */
function redactSecrets(text, allStackSecrets) {
  let out = String(text ?? '');
  for (const per of Object.values(allStackSecrets || {})) {
    for (const v of Object.values(per || {})) {
      if (v && String(v).length >= 8) out = out.split(String(v)).join('••••');
    }
  }
  return out;
}

module.exports = {
  networkName, newSecret, secretNames, ensureSecrets, resolvePath, fillSecrets,
  validHostPath, containerSpec, installOrder, preparePlan, prepareScript,
  mosquittoPasswd, redactSecrets,
};
