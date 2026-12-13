'use strict';

// M4: Cloudflare checks of the VPN address and the built-in DynDNS, against
// a real server, a fake Cloudflare API and a fake "what is my IP" service.

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { startServer } = require('./helpers/server');
const { startFakeCloudflare } = require('./helpers/cloudflare');

const TOKEN = 'tok-example-CCCCCCCCCCCCCCCCCCCC3333';
const ZONE = 'zone0000000000000000000000000009';

function startFakeIp() {
  const ips = { 4: '91.66.194.215', 6: '2a02:810d:4b3f::15' };
  const server = http.createServer((req, res) => {
    const fam = req.url.startsWith('/ip6') ? 6 : 4;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ip: ips[fam] }));
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
    ips,
    base: `http://127.0.0.1:${server.address().port}`,
    stop: () => new Promise((r) => server.close(r)),
  })));
}

const waitFor = async (fn, ms = 4000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 50)); }
  return false;
};

async function setup(config = {}) {
  const cf = await startFakeCloudflare({ [ZONE]: { name: 'example.de', token: TOKEN } });
  const ip = await startFakeIp();
  const srv = await startServer({
    config: {
      vpnHost: 'vpn.example.de',
      cfZones: [{ id: 'z', name: 'example.de', zoneId: ZONE, apiToken: TOKEN }],
      ...config,
    },
    env: {
      HEARTH_CF_API_BASE: cf.base,
      HEARTH_PUBLIC_IP_URL: `${ip.base}/ip4`,
      HEARTH_PUBLIC_IP6_URL: `${ip.base}/ip6`,
      HEARTH_UPNP: 'off',
    },
  });
  return { cf, ip, srv, stop: async () => { await srv.stop(); await cf.stop(); await ip.stop(); } };
}

test('an old config gets DynDNS (off) and an empty record list', async (t) => {
  const { srv, stop } = await setup();
  t.after(stop);
  const cfg = srv.readConfig();
  assert.equal(cfg.dynDns.enabled, false);
  assert.equal(cfg.dynDns.intervalMin, 5);
  assert.deepEqual(cfg.cfManagedRecords, []);
  assert.equal(cfg.vpnHost, 'vpn.example.de');
});

test('VPN address behind the Cloudflare proxy: warning, DNS only, record kept up to date', async (t) => {
  const { cf, ip, srv, stop } = await setup({
    proxyRules: [{ id: 'r1', domain: 'ha.example.de', extraDomains: [], forwardScheme: 'http', forwardHost: '127.0.0.1',
      forwardPort: '8080', target: 'http://127.0.0.1:8080', locations: [], enabled: true, cfSync: true, cfDnsId: 'rec900',
      cfDnsZoneId: ZONE, certType: 'self-signed' }],
  });
  t.after(stop);
  cf.records[ZONE].push(
    { id: 'rec900', type: 'A', name: 'ha.example.de', content: '1.1.1.1', proxied: true },
    { id: 'rec901', type: 'A', name: 'vpn.example.de', content: '1.1.1.1', proxied: true },
  );

  await t.test('the check sees the orange cloud, and no token leaves the server', async () => {
    const r = await srv.request('GET', '/api/vpn/checks');
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.hostKind, 'domain');
    assert.equal(r.body.cf.zone, 'example.de');
    assert.equal(r.body.cf.proxied, true);
    assert.equal(r.body.wan.publicIp4, '91.66.194.215');
    assert.equal(r.body.wan.state, 'unknown');           // no router asked in tests
    assert.ok(Array.isArray(r.body.lan.clashes));
    assert.ok(!r.text.includes(TOKEN));
  });

  await t.test('"Auf DNS only stellen" switches the proxy off', async () => {
    const r = await srv.request('POST', '/api/vpn/dns-only', {});
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.changed, 1);
    assert.equal(cf.records[ZONE].find((x) => x.id === 'rec901').proxied, false);
    const c = await srv.request('GET', '/api/vpn/checks');
    assert.equal(c.body.cf.proxied, false);
    assert.equal(c.body.cf.stale, true);                   // still the old IP
  });

  await t.test('the A record is set to the current IP and tracked', async () => {
    const r = await srv.request('POST', '/api/vpn/dns-record', { type: 'A' });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.action, 'updated');
    const rec = cf.records[ZONE].find((x) => x.id === 'rec901');
    assert.deepEqual([rec.content, rec.proxied], ['91.66.194.215', false]);
    assert.deepEqual(srv.readConfig().cfManagedRecords.map((m) => `${m.type}:${m.name}:${m.recordId}`), ['A:vpn.example.de:rec901']);
  });

  await t.test('an AAAA record is created for VPN over IPv6', async () => {
    const r = await srv.request('POST', '/api/vpn/dns-record', { type: 'AAAA' });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.action, 'created');
    const rec = cf.records[ZONE].find((x) => x.type === 'AAAA');
    assert.deepEqual([rec.name, rec.content, rec.proxied], ['vpn.example.de', '2a02:810d:4b3f::15', false]);
  });

  await t.test('DynDNS: a new IP updates every record Hearth created, as a task', async () => {
    let r = await srv.request('POST', '/api/dyndns', { enabled: true, intervalMin: 15 });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.intervalMin, 15);
    assert.equal(r.body.records.length, 3);
    assert.ok(await waitFor(async () => srv.readConfig().dynDns.lastIp4 === '91.66.194.215'));

    ip.ips[4] = '91.66.200.1';
    ip.ips[6] = '2a02:810d:4b3f::16';
    r = await srv.request('POST', '/api/dyndns/run');
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.lastIp4, '91.66.200.1');
    assert.equal(r.body.lastError, '');
    const byName = (n, type = 'A') => cf.records[ZONE].find((x) => x.name === n && x.type === type);
    assert.deepEqual([byName('vpn.example.de').content, byName('vpn.example.de').proxied], ['91.66.200.1', false]);
    assert.deepEqual([byName('ha.example.de').content, byName('ha.example.de').proxied], ['91.66.200.1', true]);
    assert.equal(byName('vpn.example.de', 'AAAA').content, '2a02:810d:4b3f::16');

    const tasks = await srv.request('GET', '/api/tasks');
    const list = Array.isArray(tasks.body) ? tasks.body : tasks.body.tasks;
    const dyn = list.filter((x) => x.kind === 'dyndns');
    assert.ok(dyn.length >= 1);
    assert.ok(dyn.some((x) => x.subject === '91.66.200.1' && x.state === 'done'));
  });

  await t.test('a record deleted at Cloudflare is created again', async () => {
    const i = cf.records[ZONE].findIndex((x) => x.name === 'vpn.example.de' && x.type === 'A');
    cf.records[ZONE].splice(i, 1);
    ip.ips[4] = '91.66.200.2';
    const r = await srv.request('POST', '/api/dyndns/run');
    assert.equal(r.body.lastError, '');
    const rec = cf.records[ZONE].find((x) => x.name === 'vpn.example.de' && x.type === 'A');
    assert.deepEqual([rec.content, rec.proxied], ['91.66.200.2', false]);
    assert.equal(srv.readConfig().cfManagedRecords.find((m) => m.type === 'A').recordId, rec.id);
  });

  await t.test('untracking keeps the record at Cloudflare', async () => {
    const m = srv.readConfig().cfManagedRecords.find((x) => x.type === 'AAAA');
    const r = await srv.request('DELETE', `/api/dyndns/records/${m.id}`);
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.records.length, 2);
    assert.ok(cf.records[ZONE].some((x) => x.type === 'AAAA'));
    assert.equal((await srv.request('DELETE', '/api/dyndns/records/nope')).status, 404);
  });
});

test('missing record: the check says so, and a CNAME blocks creating one', async (t) => {
  const { cf, srv, stop } = await setup({ vpnHost: 'wg.example.de' });
  t.after(stop);
  let r = await srv.request('GET', '/api/vpn/checks');
  assert.equal(r.body.cf.missing, true);
  r = await srv.request('GET', '/api/vpn/checks?host=other.example.de');
  assert.equal(r.body.host, 'other.example.de');
  assert.equal(r.body.wan, null);                          // the dialog only asks about the name
  r = await srv.request('GET', '/api/vpn/checks?host=10.0.0.1');
  assert.equal(r.body.hostKind, 'ip');
  assert.equal(r.body.cf, null);
  r = await srv.request('GET', '/api/vpn/checks?host=vpn.elsewhere.org');
  assert.equal(r.body.cf, null);

  cf.records[ZONE].push({ id: 'c1', type: 'CNAME', name: 'wg.example.de', content: 'home.example.net', proxied: false });
  r = await srv.request('POST', '/api/vpn/dns-record', { type: 'A' });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /CNAME/);
  r = await srv.request('POST', '/api/vpn/dns-only', { host: 'vpn.elsewhere.org' });
  assert.equal(r.status, 400);
});

test('DynDNS cannot be switched on while a fixed public IP is set', async (t) => {
  const { srv, stop } = await setup({ serverPublicIp: '203.0.113.7' });
  t.after(stop);
  const r = await srv.request('POST', '/api/dyndns', { enabled: true });
  assert.equal(r.status, 400);
  assert.equal(srv.readConfig().dynDns.enabled, false);
  assert.equal((await srv.request('POST', '/api/dyndns', { intervalMin: 7 })).status, 400);
  assert.equal((await srv.request('GET', '/api/dyndns')).body.fixedIp, true);
});
