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
  assert.deepEqual(peers[0], { name: 'peer_phone', address: '10.13.13.2', handshake: 1765540000, rx: 1048576, tx: 524288 });
  assert.equal(peers[1].handshake, 0);
  assert.deepEqual(peers[2], { name: 'peer_new', address: '', handshake: 0, rx: 0, tx: 0 });
  // a peer wg knows without a directory is listed under its key
  assert.equal(peers.length, 4);
  assert.equal(peers[3].name, 'MANUALKE…');
  assert.equal(peers[3].address, '10.13.13.9/32');
});

test('a stopped container (empty outputs) gives an empty list', () => {
  assert.deepEqual(parseVpnPeers('', ''), []);
});
