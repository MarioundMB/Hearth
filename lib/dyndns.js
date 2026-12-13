'use strict';

// Built-in DynDNS (M4): keeps every DNS record Hearth created at Cloudflare
// on the current public IP. Pure helpers — the run itself lives in server.js.
//
// Records Hearth created:
//   - proxy, redirect and 404 hosts with "Cloudflare DNS sync" (cfDnsId on
//     the rule, proxied A record)
//   - cfManagedRecords: [{ id, zoneId, recordId, name, type: 'A'|'AAAA',
//     purpose: 'vpn', createdAt }] — DNS-only records, for now the VPN host
//
// Config: dynDns: { enabled, intervalMin, lastIp4, lastIp6, lastRun,
//                   lastChange, lastError, lastUpdated }

const INTERVALS = [1, 5, 15, 30, 60];

const DEFAULTS = Object.freeze({
  enabled: false,
  intervalMin: 5,
  lastIp4: '',
  lastIp6: '',
  lastRun: null,
  lastChange: null,
  lastError: '',
  lastUpdated: 0,
});

const RULE_LISTS = ['proxyRules', 'redirectRules', 'notFoundHosts'];

function normalize(d) {
  const x = { ...DEFAULTS, ...(d && typeof d === 'object' ? d : {}) };
  x.enabled = !!x.enabled;
  x.intervalMin = INTERVALS.includes(Number(x.intervalMin)) ? Number(x.intervalMin) : DEFAULTS.intervalMin;
  return x;
}

// One-time: adds dynDns and cfManagedRecords to an older config. Returns
// the updates, or null when there is nothing to add.
function migrate(cfg) {
  const m = {};
  if (!cfg.dynDns || typeof cfg.dynDns !== 'object') m.dynDns = { ...DEFAULTS };
  if (!Array.isArray(cfg.cfManagedRecords)) m.cfManagedRecords = [];
  return Object.keys(m).length ? m : null;
}

function isDue(dyn, now = Date.now()) {
  const d = normalize(dyn);
  if (!d.enabled) return false;
  const last = d.lastRun ? Date.parse(d.lastRun) : 0;
  return !last || now - last >= d.intervalMin * 60e3 - 5e3;
}

// Every record the run looks after.
function targets(cfg) {
  const out = [];
  for (const key of RULE_LISTS) {
    for (const r of cfg[key] || []) {
      if (r.cfSync && r.cfDnsId) out.push({ source: 'rule', id: r.id, name: r.domain, type: 'A', proxied: true });
    }
  }
  for (const r of cfg.cfManagedRecords || []) {
    out.push({ source: 'managed', id: r.id, name: r.name, type: r.type === 'AAAA' ? 'AAAA' : 'A', proxied: false, purpose: r.purpose || '' });
  }
  return out;
}

// Does a run have to touch Cloudflare? Only when an address changed since
// the last good run, the last run failed, or someone pressed "Jetzt prüfen".
function needsUpdate(dyn, { ip4 = null, ip6 = null, manual = false } = {}) {
  const d = normalize(dyn);
  if (manual || d.lastError) return true;
  if (ip4 && ip4 !== d.lastIp4) return true;
  if (ip6 && ip6 !== d.lastIp6) return true;
  return false;
}

// What the panel may see (no tokens are in here anyway).
function publicState(cfg) {
  const d = normalize(cfg.dynDns);
  return {
    enabled: d.enabled,
    intervalMin: d.intervalMin,
    intervals: INTERVALS,
    lastIp4: d.lastIp4,
    lastIp6: d.lastIp6,
    lastRun: d.lastRun,
    lastChange: d.lastChange,
    lastError: d.lastError,
    lastUpdated: d.lastUpdated,
    fixedIp: !!cfg.serverPublicIp,
    records: targets(cfg).map(({ source, id, name, type, proxied }) => ({ source, id, name, type, proxied })),
  };
}

module.exports = { INTERVALS, DEFAULTS, normalize, migrate, isDue, targets, needsUpdate, publicState };
