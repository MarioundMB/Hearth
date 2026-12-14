'use strict';

// Reads the VPN client list from two command outputs of the hearth-vpn
// container (linuxserver/wireguard):
//
//   info: one line per client directory, "name|address|publickey|created"
//         (see VPN_PEER_INFO_CMD; created = the directory's mtime, unix s)
//   dump: output of `wg show all dump`. The first line per interface has 5
//         fields; every peer line has 9: interface, public key, preshared key,
//         endpoint, allowed IPs, latest handshake (unix s), rx bytes,
//         tx bytes, keepalive.
//
// Returns [{ name, address, handshake, rx, tx }] for every client directory,
// plus entries for peers that wg knows but that have no directory (manually
// configured): those are named after the start of their public key.

const VPN_PEER_INFO_CMD =
  'for d in /config/peer*; do [ -d "$d" ] || continue; n=$(basename "$d"); ' +
  'a=$(grep -m1 "^Address" "$d/$n.conf" 2>/dev/null | cut -d= -f2 | tr -d " "); ' +
  'k=$(cat "$d/publickey-$n" 2>/dev/null); c=$(stat -c %Y "$d" 2>/dev/null); echo "$n|$a|$k|$c"; done';

function parseWgDump(dump) {
  const byKey = new Map();
  for (const line of String(dump || '').split('\n')) {
    const f = line.trim().split('\t');
    if (f.length < 9) continue;
    const [, key, , endpoint, allowed, hs, rx, tx] = f;
    byKey.set(key, {
      endpoint: endpoint === '(none)' ? null : endpoint,
      allowed: allowed === '(none)' ? '' : allowed,
      handshake: Number(hs) || 0,
      rx: Number(rx) || 0,
      tx: Number(tx) || 0,
    });
  }
  return byKey;
}

function parseVpnPeers(info, dump) {
  const wg = parseWgDump(dump);
  const seen = new Set();
  const peers = [];
  for (const line of String(info || '').split('\n')) {
    const [name, address = '', key = '', created = ''] = line.trim().split('|');
    if (!name) continue;
    const live = key ? wg.get(key) : null;
    if (key) seen.add(key);
    peers.push({
      name,
      address: address || (live?.allowed || '').split(',')[0] || '',
      handshake: live?.handshake || 0,
      rx: live?.rx || 0,
      tx: live?.tx || 0,
      created: Number(created) || 0,
    });
  }
  for (const [key, live] of wg) {
    if (seen.has(key)) continue;
    peers.push({
      name: key.slice(0, 8) + '…',
      pubkey: key,
      address: (live.allowed || '').split(',')[0] || '',
      handshake: live.handshake,
      rx: live.rx,
      tx: live.tx,
    });
  }
  return peers;
}

// ── Client names (M5) ──────────────────────────────────────────────────
// The directory in /config (peer_<token>) is tied to $PEERS and the key
// files; renaming it would mean recreating the container and dropping every
// connection. So the name people see lives in Hearth's config
// (vpnClients[dir].name) and is written into the container as a comment;
// the directory keeps its name.

const NAME_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
const DIR_RE = /^peer(_[A-Za-z0-9]+|\d+)$/;
const STALE_DAYS = 14;

// "Handy Lukas" → "handy-lukas". Returns { name } or { error }.
function normalizeClientName(input) {
  const name = String(input ?? '').trim().toLowerCase().replace(/\s+/g, '-');
  if (!name) return { error: 'empty' };
  if (name.length > 32) return { error: 'long' };
  if (!NAME_RE.test(name)) return { error: 'chars' };
  return { name };
}

// What a client is called: its saved name, else the directory without
// "peer_" (peer1 stays peer1).
function clientLabel(dir, clients) {
  return clients?.[dir]?.name || String(dir).replace(/^peer_/, '');
}

// The $PEERS token for a new client: letters and digits only (the image's
// own rule), unique among the existing directories.
function peerToken(name, existingDirs = []) {
  const base = String(name).replace(/[^a-zA-Z0-9]/g, '') || 'client';
  const taken = new Set(existingDirs.map((d) => String(d).toLowerCase()));
  let token = base;
  for (let i = 2; taken.has(`peer_${token}`.toLowerCase()); i++) token = `${base}${i}`;
  return token;
}

function nameTaken(name, dirs, clients, exceptDir = null) {
  return dirs.some((d) => d !== exceptDir && clientLabel(d, clients) === name);
}

// The client's own .conf: address, server endpoint, routes, DNS. The
// private key is never part of the result.
function parseClientConf(conf) {
  const get = (k) => (String(conf || '').match(new RegExp(`^\\s*${k}\\s*=\\s*(.+?)\\s*$`, 'mi')) || [])[1] || '';
  return {
    address: get('Address'),
    endpoint: get('Endpoint'),
    allowedIps: get('AllowedIPs'),
    dns: get('DNS'),
  };
}

// "all" when every IPv4 goes through the tunnel, "lan" when only private
// networks do, else "custom".
function accessKind(allowedIps) {
  const list = String(allowedIps || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (list.includes('0.0.0.0/0')) return 'all';
  if (list.length && list.every((c) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(c))) return 'lan';
  return 'custom';
}

// No contact for more than 14 days. A client that never connected counts
// from the day it was created; without a date it is not flagged.
function isStale(peer, now = Date.now()) {
  const last = peer.handshake ? peer.handshake * 1000 : (peer.createdAt ? Date.parse(peer.createdAt) : 0);
  return !!last && now - last > STALE_DAYS * 86400e3;
}

// Sets the comment under the client's [Peer] block in wg0.conf to
// "# <dir> <name>". The running interface does not read comments.
function setPeerComment(wgConf, dir, name) {
  const lines = String(wgConf || '').split('\n');
  const re = new RegExp(`^#\\s*${dir}(\\s.*)?$`);
  for (let i = 0; i < lines.length; i++) {
    if (re.test(lines[i].replace(/\r$/, ''))) {
      const cr = lines[i].endsWith('\r') ? '\r' : '';
      lines[i] = `# ${dir} ${name}${cr}`;
      return lines.join('\n');
    }
  }
  return wgConf;
}

module.exports = {
  VPN_PEER_INFO_CMD, parseWgDump, parseVpnPeers,
  NAME_RE, DIR_RE, STALE_DAYS, normalizeClientName, clientLabel, peerToken, nameTaken,
  parseClientConf, accessKind, isStale, setPeerComment,
};
