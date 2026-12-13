'use strict';

// Network checks for the VPN page (M4). Pure helpers — no network, no fs.
//
//   - Does the WAN connection have its own public IPv4? DS-Lite and CGNAT
//     share one IPv4 among many customers, so nothing from outside reaches
//     the WireGuard port over IPv4.
//   - Is the home LAN one of the two subnets that most foreign Wi-Fi
//     networks use as well? Then the route through the VPN collides there.
//   - What does Cloudflare say about the VPN host name?

const IPV4_RE = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

function isIpv4(ip) { return IPV4_RE.test(String(ip || '').trim()); }

function isIpv6(ip) {
  const s = String(ip || '').trim();
  return s.includes(':') && /^[0-9a-fA-F:.]+$/.test(s);
}

function isIp(host) { return isIpv4(host) || isIpv6(host); }

function ipv4ToInt(ip) {
  return String(ip).trim().split('.').reduce((n, p) => (n * 256) + Number(p), 0);
}

function intToIpv4(n) {
  return [24, 16, 8, 0].map((s) => Math.floor(n / 2 ** s) % 256).join('.');
}

// "100.64.0.0/10" → { base, bits }; a bare address is a /32.
function parseCidr(cidr) {
  const [ip, b] = String(cidr || '').trim().split('/');
  if (!isIpv4(ip)) return null;
  const bits = b === undefined ? 32 : Number(b);
  if (!Number.isInteger(bits) || bits < 0 || bits > 32) return null;
  const size = 2 ** (32 - bits);
  return { base: Math.floor(ipv4ToInt(ip) / size) * size, bits, size };
}

function inCidr(ip, cidr) {
  const c = parseCidr(cidr);
  if (!c || !isIpv4(ip)) return false;
  const n = ipv4ToInt(ip);
  return n >= c.base && n < c.base + c.size;
}

function cidrsOverlap(a, b) {
  const x = parseCidr(a), y = parseCidr(b);
  if (!x || !y) return false;
  return x.base < y.base + y.size && y.base < x.base + x.size;
}

const CGNAT = '100.64.0.0/10';            // RFC 6598, shared address space
const DSLITE_B4 = '192.0.0.0/29';         // RFC 6333, the router's side of the DS-Lite tunnel
const PRIVATE = ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16'];

const isCgnat = (ip) => inCidr(ip, CGNAT);
const isDsLiteB4 = (ip) => inCidr(ip, DSLITE_B4);
const isPrivate4 = (ip) => PRIVATE.some((c) => inCidr(ip, c));

// Global unicast IPv6 (2000::/3), the kind a client can reach from outside.
function isGlobalIpv6(ip) {
  const s = String(ip || '').trim().toLowerCase();
  if (!isIpv6(s)) return false;
  const first = parseInt(s.split(':')[0] || '0', 16);
  return first >= 0x2000 && first <= 0x3fff;
}

// Does the WAN connection have its own public IPv4?
//
//   publicIp4    what the internet sees (ipify)
//   routerWanIp  what the router says its WAN address is (UPnP), or null
//   localIps4    IPv4 addresses of the host's own interfaces
//   publicIp6    the host's public IPv6, or null
//
// Returns { state: 'ok'|'shared'|'doubleNat'|'unknown', kind, ipv6 }:
//   shared     DS-Lite or CGNAT — port forwarding cannot work over IPv4
//   doubleNat  the router sits behind another router (private WAN address):
//              forwarding works, but on both routers
//   kind       dslite | cgnat | mismatch | private | noIpv4
function classifyWan({ publicIp4 = null, routerWanIp = null, localIps4 = [], publicIp6 = null } = {}) {
  const ipv6 = isGlobalIpv6(publicIp6) ? publicIp6 : null;
  const out = (state, kind = null) => ({ state, kind, publicIp4: publicIp4 || null, routerWanIp: routerWanIp || null, ipv6 });
  if (!publicIp4) return ipv6 ? out('shared', 'noIpv4') : out('unknown');
  if (isCgnat(publicIp4)) return out('shared', 'cgnat');
  if ((localIps4 || []).some(isCgnat)) return out('shared', 'cgnat');
  if ((localIps4 || []).some(isDsLiteB4)) return out('shared', 'dslite');
  const wan = isIpv4(routerWanIp) && routerWanIp !== '0.0.0.0' ? routerWanIp : null;
  if (!wan) return out('unknown');
  if (isDsLiteB4(wan)) return out('shared', 'dslite');
  if (isCgnat(wan)) return out('shared', 'cgnat');
  if (isPrivate4(wan)) return out('doubleNat', 'private');
  if (wan !== publicIp4) return out('shared', 'mismatch');
  return out('ok');
}

// The two subnets most consumer routers ship with. A phone in a hotel or a
// friend's Wi-Fi is often in one of them too, and then the home LAN behind
// the VPN is unreachable (the local route wins).
const COMMON_SUBNETS = ['192.168.0.0/24', '192.168.1.0/24'];

// Interfaces that are not the home LAN: Docker bridges, veth pairs,
// WireGuard, tunnels.
const VIRTUAL_IFACE = /^(docker|br-|veth|wg|tun|tap|virbr|lxc|cni|flannel|cali|zt|tailscale|lo)/;

// IPv4 networks of the host's LAN interfaces, from os.networkInterfaces().
function lanSubnets(ifaces) {
  const out = [];
  for (const [name, addrs] of Object.entries(ifaces || {})) {
    if (VIRTUAL_IFACE.test(name)) continue;
    for (const a of addrs || []) {
      if (a.internal || a.family !== 'IPv4' && a.family !== 4) continue;
      if (!isPrivate4(a.address)) continue;
      const bits = Number(String(a.cidr || '').split('/')[1]) || 24;
      const c = parseCidr(`${a.address}/${bits}`);
      const net = `${intToIpv4(c.base)}/${bits}`;
      if (!out.some((x) => x.cidr === net)) out.push({ iface: name, address: a.address, cidr: net });
    }
  }
  return out;
}

// Common subnets that the home LAN (or the routes handed to clients)
// overlap with.
function subnetClashes(subnets, allowedIps = '') {
  const nets = [...(subnets || []).map((s) => s.cidr || s),
    ...String(allowedIps || '').split(',').map((s) => s.trim()).filter((s) => s && s !== '0.0.0.0/0' && isIpv4(s.split('/')[0]))];
  return COMMON_SUBNETS.filter((c) => nets.some((n) => cidrsOverlap(n, c)));
}

// What Cloudflare has for the VPN host name. records: the zone's DNS
// records for that name (A, AAAA, CNAME). Returns
//   { proxied: [records behind the orange cloud], a, aaaa, missing, stale }
// stale: the A record is DNS only but points somewhere else than publicIp4.
function dnsVerdict(records, publicIp4 = null) {
  const rel = (records || []).filter((r) => ['A', 'AAAA', 'CNAME'].includes(r.type));
  const a = rel.filter((r) => r.type === 'A');
  const aaaa = rel.filter((r) => r.type === 'AAAA');
  const proxied = rel.filter((r) => r.proxied);
  return {
    records: rel.map((r) => ({ id: r.id, type: r.type, content: r.content, proxied: !!r.proxied })),
    proxied: proxied.length > 0,
    missing: rel.length === 0,
    hasA: a.length > 0,
    hasAAAA: aaaa.length > 0,
    stale: !!publicIp4 && a.length > 0 && !a.some((r) => r.proxied) && !a.some((r) => r.content === publicIp4),
  };
}

module.exports = {
  isIpv4, isIpv6, isIp, ipv4ToInt, intToIpv4, parseCidr, inCidr, cidrsOverlap,
  isCgnat, isDsLiteB4, isPrivate4, isGlobalIpv6, classifyWan,
  COMMON_SUBNETS, lanSubnets, subnetClashes, dnsVerdict,
};
