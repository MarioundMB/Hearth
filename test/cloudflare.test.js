'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const cf = require('../lib/cloudflare');

const zones = [
  { id: 'a', name: 'lukitv.de', zoneId: 'Z1', apiToken: 'T1' },
  { id: 'b', name: 'example.de', zoneId: 'Z2', apiToken: '' },
  { id: 'c', name: 'a.example.de', zoneId: 'Z3', apiToken: 'T3' },
];

test('zoneForDomain: longest suffix, wildcard, apex, no partial label match', () => {
  assert.equal(cf.zoneForDomain('ha.lukitv.de', zones).id, 'a');
  assert.equal(cf.zoneForDomain('lukitv.de', zones).id, 'a');
  assert.equal(cf.zoneForDomain('*.example.de', zones).id, 'b');
  assert.equal(cf.zoneForDomain('x.a.example.de', zones).id, 'c');
  assert.equal(cf.zoneForDomain('HA.LUKITV.DE.', zones).id, 'a');
  assert.equal(cf.zoneForDomain('notexample.de', zones), null);
  assert.equal(cf.zoneForDomain('foo.net', zones), null);
});

test('zoneForDomain: a single zone without a name (just migrated) still matches', () => {
  const z = [{ id: 'm', name: '', zoneId: 'Z1', apiToken: '' }];
  assert.equal(cf.zoneForDomain('anything.de', z).id, 'm');
  assert.equal(cf.zoneForDomain('anything.de', [...z, zones[0]]), null);
});

test('groupByZone splits domains and lists unmatched ones', () => {
  const r = cf.groupByZone(['a.lukitv.de', 'b.lukitv.de', 'x.example.de', 'foo.net'], zones);
  assert.deepEqual(r.groups.map((g) => [g.zone.id, g.domains]), [['a', ['a.lukitv.de', 'b.lukitv.de']], ['b', ['x.example.de']]]);
  assert.deepEqual(r.unmatched, ['foo.net']);
});

test('tokenForZone falls back to the global token', () => {
  assert.equal(cf.tokenForZone(zones[0], { cfApiToken: 'G' }), 'T1');
  assert.equal(cf.tokenForZone(zones[1], { cfApiToken: 'G' }), 'G');
  assert.equal(cf.tokenForZone(zones[1], {}), '');
});

test('publicZones never contains a token', () => {
  const cfg = { cfApiToken: 'GLOBALTOKEN123', cfZones: zones };
  const out = JSON.stringify(cf.publicZones(cfg));
  for (const t of ['T1', 'T3', 'GLOBALTOKEN123']) assert.ok(!out.includes(`"${t}"`) && !out.includes('GLOBALTOKEN123'), t);
  assert.equal(cf.publicZones(cfg)[1].usesGlobalToken, true);
  assert.equal(cf.publicZones(cfg)[1].tokenHint, '••••N123');
});

test('migrateConfig moves cfZoneId into cfZones and tags existing DNS records', () => {
  const u = cf.migrateConfig({ cfApiToken: 'G', cfZoneId: 'Z1', proxyRules: [{ id: 'r', cfDnsId: 'd1' }, { id: 's' }] });
  assert.equal(u.cfZones.length, 1);
  assert.equal(u.cfZones[0].zoneId, 'Z1');
  assert.equal(u.cfZones[0].apiToken, '', 'global token stays the fallback, not duplicated');
  assert.ok('cfZoneId' in u && u.cfZoneId === undefined);
  assert.equal(u.proxyRules[0].cfDnsZoneId, 'Z1');
  assert.equal(u.proxyRules[1].cfDnsZoneId, undefined);
});

test('migrateConfig is idempotent and handles setups without Cloudflare', () => {
  assert.deepEqual(cf.migrateConfig({}), { cfZones: [] });
  assert.equal(cf.migrateConfig({ cfZones: [] }), null);
  assert.equal(cf.migrateConfig({ cfZones: zones, cfApiToken: 'G' }), null);
});

test('redact removes every configured secret', () => {
  const cfg = { cfApiToken: 'GLOBALTOKEN', cfTunnelToken: 'TUNNELTOKEN', cfZones: [{ apiToken: 'ZONETOKEN1' }] };
  const out = cf.redact('x GLOBALTOKEN y TUNNELTOKEN z ZONETOKEN1', cfg);
  assert.equal(out, 'x •••• y •••• z ••••');
});
