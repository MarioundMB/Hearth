'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const nc = require('../lib/net-checks');
const upnp = require('../lib/upnp');
const dyndns = require('../lib/dyndns');

test('CIDR helpers', () => {
  assert.ok(nc.inCidr('100.64.0.1', '100.64.0.0/10'));
  assert.ok(nc.inCidr('100.127.255.254', '100.64.0.0/10'));
  assert.ok(!nc.inCidr('100.128.0.1', '100.64.0.0/10'));
  assert.ok(!nc.inCidr('100.63.255.255', '100.64.0.0/10'));
  assert.ok(nc.isPrivate4('192.168.178.20') && nc.isPrivate4('10.1.2.3') && nc.isPrivate4('172.31.0.1'));
  assert.ok(!nc.isPrivate4('172.32.0.1') && !nc.isPrivate4('8.8.8.8'));
  assert.ok(nc.cidrsOverlap('192.168.1.0/24', '192.168.0.0/16'));
  assert.ok(!nc.cidrsOverlap('192.168.1.0/24', '192.168.0.0/24'));
  assert.ok(nc.isIp('2a02:810d::1') && nc.isIp('91.66.1.2') && !nc.isIp('vpn.example.de'));
  assert.ok(nc.isGlobalIpv6('2a02:810d:4b3f::1') && !nc.isGlobalIpv6('fe80::1') && !nc.isGlobalIpv6('fd00::1'));
});

test('classifyWan: own public IPv4, DS-Lite, CGNAT, double NAT, unknown', () => {
  const pub = '91.66.194.215';
  assert.equal(nc.classifyWan({ publicIp4: pub, routerWanIp: pub }).state, 'ok');
  // FRITZ!Box on DS-Lite reports the B4 address of the tunnel.
  let r = nc.classifyWan({ publicIp4: pub, routerWanIp: '192.0.0.2', publicIp6: '2a02:810d::5' });
  assert.deepEqual([r.state, r.kind, r.ipv6], ['shared', 'dslite', '2a02:810d::5']);
  r = nc.classifyWan({ publicIp4: pub, routerWanIp: '100.72.13.9' });
  assert.deepEqual([r.state, r.kind], ['shared', 'cgnat']);
  r = nc.classifyWan({ publicIp4: '100.72.13.9' });
  assert.deepEqual([r.state, r.kind], ['shared', 'cgnat']);
  r = nc.classifyWan({ publicIp4: pub, routerWanIp: '81.0.0.9' });
  assert.deepEqual([r.state, r.kind], ['shared', 'mismatch']);
  r = nc.classifyWan({ publicIp4: pub, routerWanIp: '192.168.0.2' });
  assert.deepEqual([r.state, r.kind], ['doubleNat', 'private']);
  r = nc.classifyWan({ publicIp4: pub, localIps4: ['192.168.1.5', '100.100.1.1'] });
  assert.deepEqual([r.state, r.kind], ['shared', 'cgnat']);
  assert.equal(nc.classifyWan({ publicIp4: pub }).state, 'unknown');
  assert.equal(nc.classifyWan({ publicIp4: pub, routerWanIp: '0.0.0.0' }).state, 'unknown');
  r = nc.classifyWan({ publicIp4: null, publicIp6: '2a02:810d::5' });
  assert.deepEqual([r.state, r.kind], ['shared', 'noIpv4']);
  // A link-local IPv6 is no way in from outside.
  assert.equal(nc.classifyWan({ publicIp4: pub, routerWanIp: '192.0.0.2', publicIp6: 'fe80::1' }).ipv6, null);
});

test('LAN subnets: common home subnets are flagged, Docker bridges ignored', () => {
  const ifaces = {
    lo: [{ address: '127.0.0.1', family: 'IPv4', internal: true, cidr: '127.0.0.1/8' }],
    eth0: [{ address: '192.168.1.20', family: 'IPv4', internal: false, cidr: '192.168.1.20/24' },
      { address: 'fe80::1', family: 'IPv6', internal: false, cidr: 'fe80::1/64' }],
    docker0: [{ address: '172.17.0.1', family: 'IPv4', internal: false, cidr: '172.17.0.1/16' }],
    'br-1234': [{ address: '192.168.0.1', family: 'IPv4', internal: false, cidr: '192.168.0.1/24' }],
  };
  const subs = nc.lanSubnets(ifaces);
  assert.deepEqual(subs.map((s) => s.cidr), ['192.168.1.0/24']);
  assert.deepEqual(nc.subnetClashes(subs), ['192.168.1.0/24']);
  assert.deepEqual(nc.subnetClashes([{ cidr: '192.168.47.0/24' }]), []);
  // Routes handed to clients count as well; 0.0.0.0/0 does not.
  assert.deepEqual(nc.subnetClashes([], '0.0.0.0/0, 192.168.0.0/24'), ['192.168.0.0/24']);
  assert.deepEqual(nc.subnetClashes([], '0.0.0.0/0'), []);
});

test('dnsVerdict: proxied, missing, stale', () => {
  const ip = '91.66.194.215';
  let v = nc.dnsVerdict([{ id: '1', type: 'A', content: ip, proxied: true }], ip);
  assert.ok(v.proxied && !v.missing && !v.stale);
  v = nc.dnsVerdict([], ip);
  assert.ok(v.missing && !v.proxied);
  v = nc.dnsVerdict([{ id: '1', type: 'A', content: '1.2.3.4', proxied: false }, { id: '2', type: 'TXT', content: 'x' }], ip);
  assert.ok(v.stale && !v.proxied);
  assert.equal(v.records.length, 1);
  v = nc.dnsVerdict([{ id: '1', type: 'A', content: ip, proxied: false }], ip);
  assert.ok(!v.stale && !v.proxied && v.hasA);
});

test('UPnP: answers are parsed, only LAN routers are asked', async () => {
  const ssdp = 'HTTP/1.1 200 OK\r\nCACHE-CONTROL: max-age=1800\r\nLOCATION: http://192.168.178.1:49000/igddesc.xml\r\nST: urn:schemas-upnp-org:device:InternetGatewayDevice:1\r\n\r\n';
  assert.equal(upnp.parseLocation(ssdp), 'http://192.168.178.1:49000/igddesc.xml');
  assert.equal(upnp.parseLocation('LOCATION: http://evil.example.com/x.xml\r\n'), null);
  assert.equal(upnp.parseLocation('LOCATION: http://8.8.8.8/x.xml\r\n'), null);
  const desc = `<root><device><serviceList>
    <service><serviceType>urn:schemas-upnp-org:service:Layer3Forwarding:1</serviceType><controlURL>/l3</controlURL></service>
    <service><serviceType>urn:schemas-upnp-org:service:WANIPConnection:1</serviceType><controlURL>/igdupnp/control/WANIPConn1</controlURL></service>
  </serviceList></device></root>`;
  const loc = 'http://192.168.178.1:49000/igddesc.xml';
  assert.deepEqual(upnp.parseControl(desc, loc), { service: 'urn:schemas-upnp-org:service:WANIPConnection:1', url: 'http://192.168.178.1:49000/igdupnp/control/WANIPConn1' });
  // A control URL on another host is not followed.
  assert.equal(upnp.parseControl(desc.replace('/igdupnp/control/WANIPConn1', 'http://10.0.0.9/c'), loc), null);
  assert.equal(upnp.parseExternalIp('<s:Envelope><s:Body><u:GetExternalIPAddressResponse><NewExternalIPAddress>192.0.0.2</NewExternalIPAddress></u:GetExternalIPAddressResponse></s:Body></s:Envelope>'), '192.0.0.2');

  const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    calls.push([url, opts.method || 'GET', opts.headers?.SOAPAction || '']);
    if (url === loc) return { text: async () => desc };
    return { text: async () => '<NewExternalIPAddress>100.70.1.2</NewExternalIPAddress>' };
  };
  assert.equal(await upnp.routerWanIp({ fetchImpl, discoverImpl: async () => loc }), '100.70.1.2');
  assert.equal(calls[1][1], 'POST');
  assert.match(calls[1][2], /WANIPConnection:1#GetExternalIPAddress/);
  assert.equal(await upnp.routerWanIp({ fetchImpl, discoverImpl: async () => null }), null);
});

test('DynDNS: defaults, migration, due, targets, when to update', () => {
  assert.deepEqual(dyndns.migrate({}), { dynDns: { ...dyndns.DEFAULTS }, cfManagedRecords: [] });
  assert.equal(dyndns.migrate({ dynDns: { enabled: true }, cfManagedRecords: [] }), null);
  assert.equal(dyndns.normalize({ intervalMin: 7 }).intervalMin, 5);
  assert.equal(dyndns.normalize({ intervalMin: 15 }).intervalMin, 15);

  const now = Date.parse('2026-12-13T10:00:00Z');
  assert.equal(dyndns.isDue({ enabled: false }, now), false);
  assert.equal(dyndns.isDue({ enabled: true }, now), true);
  assert.equal(dyndns.isDue({ enabled: true, intervalMin: 5, lastRun: '2026-12-13T09:58:00Z' }, now), false);
  assert.equal(dyndns.isDue({ enabled: true, intervalMin: 5, lastRun: '2026-12-13T09:55:00Z' }, now), true);

  const cfg = {
    proxyRules: [{ id: 'r1', domain: 'ha.example.de', cfSync: true, cfDnsId: 'x' }, { id: 'r2', domain: 'b.example.de', cfSync: false }],
    redirectRules: [{ id: 'r3', domain: 'old.example.de', cfSync: true, cfDnsId: 'y' }],
    cfManagedRecords: [{ id: 'm1', name: 'vpn.example.de', type: 'A', zoneId: 'z', recordId: 'q', purpose: 'vpn' }],
  };
  assert.deepEqual(dyndns.targets(cfg).map((t) => `${t.source}:${t.name}:${t.proxied}`),
    ['rule:ha.example.de:true', 'rule:old.example.de:true', 'managed:vpn.example.de:false']);

  const d = { lastIp4: '1.2.3.4', lastIp6: '', lastError: '' };
  assert.equal(dyndns.needsUpdate(d, { ip4: '1.2.3.4' }), false);
  assert.equal(dyndns.needsUpdate(d, { ip4: '1.2.3.5' }), true);
  assert.equal(dyndns.needsUpdate(d, { ip4: '1.2.3.4', manual: true }), true);
  assert.equal(dyndns.needsUpdate({ ...d, lastError: 'x' }, { ip4: '1.2.3.4' }), true);
  assert.equal(dyndns.publicState({ serverPublicIp: '1.1.1.1', ...cfg }).fixedIp, true);
});
