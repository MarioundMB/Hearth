'use strict';

// Multiple Cloudflare zones (Issue #2). Pure helpers — no network, no fs.
//
// Config model:
//   cfZones:    [{ id, name, zoneId, apiToken }]   name = zone apex, e.g. "lukitv.de"
//   cfApiToken: optional global token, used by zones without their own token
//   cfTunnelToken: unchanged, one tunnel serves hostnames of every zone
//
// Tokens are secrets: they never leave the server (publicZones / maskToken),
// never go into logs (redact) and are never echoed in API responses.

const crypto = require('crypto');

function normalizeDomain(d) {
  return String(d || '').trim().toLowerCase().replace(/\.$/, '').replace(/^\*\./, '');
}

// Longest-suffix match: "ha.lukitv.de" → zone "lukitv.de", "*.example.de"
// → "example.de", and with zones "example.de" + "a.example.de" the more
// specific one wins. "notexample.de" does NOT match "example.de".
//
// A zone whose name isn't known yet (migrated, Cloudflare not reachable
// for the lookup) matches every domain when it is the only zone — that's
// exactly how the old single-zone setup behaved.
function zoneForDomain(domain, zones) {
  const d = normalizeDomain(domain);
  const list = Array.isArray(zones) ? zones : [];
  let best = null;
  for (const z of list) {
    const name = normalizeDomain(z.name);
    if (!name) continue;
    if ((d === name || d.endsWith(`.${name}`)) && (!best || name.length > normalizeDomain(best.name).length)) best = z;
  }
  if (!best && list.length === 1 && !normalizeDomain(list[0].name)) return list[0];
  return best;
}

// Groups the domains of one certificate/rule by zone.
function groupByZone(domains, zones) {
  const groups = new Map();
  const unmatched = [];
  for (const d of domains) {
    const z = zoneForDomain(d, zones);
    if (!z) { unmatched.push(d); continue; }
    if (!groups.has(z.id)) groups.set(z.id, { zone: z, domains: [] });
    groups.get(z.id).domains.push(d);
  }
  return { groups: [...groups.values()], unmatched };
}

function tokenForZone(zone, cfg) {
  return (zone && zone.apiToken) || (cfg && cfg.cfApiToken) || '';
}

function maskToken(t) {
  if (!t) return '';
  return `••••${String(t).slice(-4)}`;
}

function publicZone(z, cfg) {
  const own = !!z.apiToken;
  return {
    id: z.id,
    name: z.name || '',
    zoneId: z.zoneId,
    hasToken: own || !!(cfg && cfg.cfApiToken),
    usesGlobalToken: !own && !!(cfg && cfg.cfApiToken),
    tokenHint: maskToken(z.apiToken || (cfg && cfg.cfApiToken)),
  };
}

function publicZones(cfg) {
  return (cfg.cfZones || []).map((z) => publicZone(z, cfg));
}

const newZoneId = () => crypto.randomBytes(6).toString('hex');

function validZoneId(zoneId) {
  return /^[a-f0-9]{32}$/i.test(String(zoneId || '')) || /^[A-Za-z0-9_-]{8,64}$/.test(String(zoneId || ''));
}

// One-time migration of { cfApiToken, cfZoneId } → cfZones. The old token
// stays as the global fallback token, so it isn't duplicated; the zone name
// is filled in later from GET /zones/{id}. Existing DNS records remember
// the zone they were created in (cfDnsZoneId), so deletes keep hitting it.
// Returns the updates to save, or null if nothing changes.
function migrateConfig(cfg) {
  const updates = {};
  if (!Array.isArray(cfg.cfZones)) {
    updates.cfZones = cfg.cfZoneId
      ? [{ id: newZoneId(), name: '', zoneId: String(cfg.cfZoneId).trim(), apiToken: '' }]
      : [];
  }
  if (cfg.cfZoneId !== undefined) updates.cfZoneId = undefined;
  if (cfg.cfZoneId) {
    for (const key of ['proxyRules', 'redirectRules', 'notFoundHosts']) {
      const list = cfg[key];
      if (!Array.isArray(list) || !list.some((r) => r.cfDnsId && !r.cfDnsZoneId)) continue;
      updates[key] = list.map((r) => (r.cfDnsId && !r.cfDnsZoneId ? { ...r, cfDnsZoneId: String(cfg.cfZoneId).trim() } : r));
    }
  }
  return Object.keys(updates).length ? updates : null;
}

// Replaces every configured secret in `text` (acme.sh output, CF errors)
// before it is logged or returned.
function redact(text, cfg) {
  let out = String(text ?? '');
  const secrets = [cfg.cfApiToken, cfg.cfTunnelToken, ...(cfg.cfZones || []).map((z) => z.apiToken)]
    .filter((s) => s && String(s).length >= 6);
  for (const s of secrets) out = out.split(String(s)).join('••••');
  return out;
}

module.exports = {
  normalizeDomain, zoneForDomain, groupByZone, tokenForZone,
  maskToken, publicZone, publicZones, newZoneId, validZoneId, migrateConfig, redact,
};
