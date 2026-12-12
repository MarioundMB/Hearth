'use strict';

// Reads the VPN client list from two command outputs of the hearth-vpn
// container (linuxserver/wireguard):
//
//   info: one line per client directory, "name|address|publickey"
//         (see VPN_PEER_INFO_CMD)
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
  'k=$(cat "$d/publickey-$n" 2>/dev/null); echo "$n|$a|$k"; done';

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
    const [name, address = '', key = ''] = line.trim().split('|');
    if (!name) continue;
    const live = key ? wg.get(key) : null;
    if (key) seen.add(key);
    peers.push({
      name,
      address: address || (live?.allowed || '').split(',')[0] || '',
      handshake: live?.handshake || 0,
      rx: live?.rx || 0,
      tx: live?.tx || 0,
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

module.exports = { VPN_PEER_INFO_CMD, parseWgDump, parseVpnPeers };
