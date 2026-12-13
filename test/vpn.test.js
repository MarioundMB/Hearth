'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseVpnPeers, parseWgDump } = require('../lib/vpn');

const DUMP = [
  'wg0\tPRIVKEY=\tSERVERPUB=\t51820\toff',
  'wg0\tPHONEKEY=\t(none)\t203.0.113.9:4242\t10.13.13.2/32\t1765540000\t1048576\t524288\toff',
  'wg0\tLAPTOPKEY=\t(none)\t(none)\t10.13.13.3/32\t0\t0\t0\toff',
  'wg0\tMANUALKEY123=\t(none)\t(none)\t10.13.13.9/32\t0\t0\t0\toff',
].join('\n');

test('wg dump: peer lines are read, the interface line is skipped', () => {
  const m = parseWgDump(DUMP);
  assert.equal(m.size, 3);
  assert.deepEqual(m.get('PHONEKEY='), { endpoint: '203.0.113.9:4242', allowed: '10.13.13.2/32', handshake: 1765540000, rx: 1048576, tx: 524288 });
  assert.equal(m.get('LAPTOPKEY=').endpoint, null);
});

test('client directories get address, last handshake and traffic from wg', () => {
  const info = 'peer_phone|10.13.13.2|PHONEKEY=\npeer_laptop|10.13.13.3|LAPTOPKEY=\npeer_new||';
  const peers = parseVpnPeers(info, DUMP);
  assert.deepEqual(peers[0], { name: 'peer_phone', address: '10.13.13.2', handshake: 1765540000, rx: 1048576, tx: 524288, created: 0 });
  assert.equal(peers[1].handshake, 0);
  assert.deepEqual(peers[2], { name: 'peer_new', address: '', handshake: 0, rx: 0, tx: 0, created: 0 });
  // a peer wg knows without a directory is listed under its key
  assert.equal(peers.length, 4);
  assert.equal(peers[3].name, 'MANUALKE…');
  assert.equal(peers[3].address, '10.13.13.9/32');
});

test('a stopped container (empty outputs) gives an empty list', () => {
  assert.deepEqual(parseVpnPeers('', ''), []);
});

test('client names: spaces become hyphens, only a–z, 0–9 and -, at most 32', () => {
  const { normalizeClientName: n } = require('../lib/vpn');
  assert.deepEqual(n('Handy Lukas'), { name: 'handy-lukas' });
  assert.deepEqual(n('  macbook-pro '), { name: 'macbook-pro' });
  assert.deepEqual(n(''), { error: 'empty' });
  assert.deepEqual(n('a'.repeat(33)), { error: 'long' });
  assert.deepEqual(n('a'.repeat(32)), { name: 'a'.repeat(32) });
  assert.deepEqual(n('tablet_alt'), { error: 'chars' });
  assert.deepEqual(n('-start'), { error: 'chars' });
  assert.deepEqual(n('größe'), { error: 'chars' });
});

test('client labels, tokens and duplicates', () => {
  const v = require('../lib/vpn');
  const clients = { peer_phone: { name: 'handy-lukas' } };
  assert.equal(v.clientLabel('peer_phone', clients), 'handy-lukas');
  assert.equal(v.clientLabel('peer_laptop', clients), 'laptop');
  assert.equal(v.clientLabel('peer1', clients), 'peer1');
  assert.equal(v.peerToken('altes-tablet', ['peer_phone']), 'altestablet');
  assert.equal(v.peerToken('handy-lukas', ['peer_handylukas', 'peer_handylukas2']), 'handylukas3');
  assert.ok(v.nameTaken('handy-lukas', ['peer_phone', 'peer_laptop'], clients));
  assert.ok(!v.nameTaken('handy-lukas', ['peer_phone', 'peer_laptop'], clients, 'peer_phone'));
  assert.ok(v.nameTaken('laptop', ['peer_phone', 'peer_laptop'], clients));
  assert.ok(v.DIR_RE.test('peer_phone') && v.DIR_RE.test('peer3'));
  assert.ok(!v.DIR_RE.test('peer_a;rm') && !v.DIR_RE.test('../x') && !v.DIR_RE.test('server'));
});

test('client conf: address, endpoint, routes — never the private key', () => {
  const v = require('../lib/vpn');
  const c = v.parseClientConf('[Interface]\nAddress = 10.13.13.2\nPrivateKey = SECRETSECRET=\nDNS = 10.13.13.1\n\n[Peer]\nPublicKey = x\nPresharedKey = y\nEndpoint = vpn.example.de:51820\nAllowedIPs = 192.168.178.0/24, 10.13.13.0/24\n');
  assert.deepEqual(c, { address: '10.13.13.2', endpoint: 'vpn.example.de:51820', allowedIps: '192.168.178.0/24, 10.13.13.0/24', dns: '10.13.13.1' });
  assert.ok(!JSON.stringify(c).includes('SECRET'));
  assert.equal(v.accessKind(c.allowedIps), 'lan');
  assert.equal(v.accessKind('0.0.0.0/0, ::/0'), 'all');
  assert.equal(v.accessKind('8.8.8.8/32'), 'custom');
});

test('long not seen: more than 14 days without handshake', () => {
  const { isStale } = require('../lib/vpn');
  const now = Date.parse('2026-12-13T12:00:00Z');
  const s = (d) => Math.floor((now - d * 86400e3) / 1000);
  assert.equal(isStale({ handshake: s(2) }, now), false);
  assert.equal(isStale({ handshake: s(15) }, now), true);
  assert.equal(isStale({ handshake: 0, createdAt: '2026-12-10T00:00:00Z' }, now), false);
  assert.equal(isStale({ handshake: 0, createdAt: '2026-11-01T00:00:00Z' }, now), true);
  assert.equal(isStale({ handshake: 0, createdAt: null }, now), false);
});

test('the name goes into the wg0.conf comment, nothing else changes', () => {
  const { setPeerComment } = require('../lib/vpn');
  const conf = '[Interface]\nAddress = 10.13.13.1\n\n[Peer]\n# peer_phone\nPublicKey = A\n\n[Peer]\n# peer_phone2\nPublicKey = B\n';
  const out = setPeerComment(conf, 'peer_phone', 'handy-lukas');
  assert.equal(out, conf.replace('# peer_phone\n', '# peer_phone handy-lukas\n'));
  assert.equal(setPeerComment(out, 'peer_phone', 'handy'), conf.replace('# peer_phone\n', '# peer_phone handy\n'));
  assert.equal(setPeerComment(conf, 'peer_nope', 'x'), conf);
});

test('the info command line carries the creation time', () => {
  const { parseVpnPeers } = require('../lib/vpn');
  const p = parseVpnPeers('peer_phone|10.13.13.2|KEY|1797145379', '');
  assert.equal(p[0].created, 1797145379);
});
