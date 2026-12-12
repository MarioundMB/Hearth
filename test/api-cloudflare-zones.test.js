'use strict';

// Acceptance criteria of Issue #2 (multiple Cloudflare zones), against a
// real server, a fake Cloudflare API and a fake acme.sh.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startServer } = require('./helpers/server');
const { startFakeCloudflare, writeFakeAcme } = require('./helpers/cloudflare');

const T1 = 'tok-lukitv-AAAAAAAAAAAAAAAAAAAA1111';
const T2 = 'tok-example-BBBBBBBBBBBBBBBBBBBB2222';
const Z1 = 'zone0000000000000000000000000001';
const Z2 = 'zone0000000000000000000000000002';

const proxyRule = (id, domain, extra = {}) => ({
  id, domain, extraDomains: [], forwardScheme: 'http', forwardHost: '127.0.0.1', forwardPort: '8080',
  target: 'http://127.0.0.1:8080', locations: [], enabled: true, cfSync: false, cfDnsId: null,
  certType: 'self-signed', ...extra,
});

async function setup(config) {
  const cf = await startFakeCloudflare({ [Z1]: { name: 'lukitv.de', token: T1 }, [Z2]: { name: 'example.org', token: T2 } });
  const acmeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-acme-'));
  const acme = writeFakeAcme(acmeDir);
  const srv = await startServer({
    config: { serverPublicIp: '203.0.113.7', ...config },
    env: { HEARTH_CF_API_BASE: cf.base, HEARTH_ACME_SH: acme.script.replace(/\\/g, '/') },
  });
  return { cf, acme, srv, stop: async () => { await srv.stop(); await cf.stop(); } };
}

const waitFor = async (fn, ms = 3000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 50)); }
  return false;
};

test('Issue #2: two zones with different tokens', async (t) => {
  const { cf, acme, srv, stop } = await setup({
    cfZones: [
      { id: 'a', name: 'lukitv.de', zoneId: Z1, apiToken: T1 },
      { id: 'b', name: 'example.org', zoneId: Z2, apiToken: T2 },
    ],
    proxyRules: [
      proxyRule('r1', 'ha.lukitv.de'),
      proxyRule('r2', 'app.example.org'),
      proxyRule('r3', 'foo.unknown.net'),
      proxyRule('r4', 'mixed.lukitv.de', { extraDomains: ['mixed.example.org'] }),
      proxyRule('r5', '*.example.org'),
    ],
  });
  t.after(stop);

  await t.test("Let's Encrypt DNS-01 uses the token and zone of each domain", async () => {
    let r = await srv.request('POST', '/api/proxy/rules/r1/cert/letsencrypt');
    assert.equal(r.status, 200, r.text);
    r = await srv.request('POST', '/api/proxy/rules/r2/cert/letsencrypt');
    assert.equal(r.status, 200, r.text);
    const issues = acme.calls().filter((c) => c.args.includes('--issue'));
    assert.deepEqual(issues.map((c) => [c.args[c.args.indexOf('-d') + 1], c.CF_Token, c.CF_Zone_ID]), [
      ['ha.lukitv.de', T1, Z1],
      ['app.example.org', T2, Z2],
    ]);
  });

  await t.test('the zone-for lookup maps wildcards and subdomains', async () => {
    let r = await srv.request('GET', '/api/cloudflare/zone-for?domain=*.example.org');
    assert.equal(r.body.zone.name, 'example.org');
    r = await srv.request('GET', '/api/cloudflare/zone-for?domain=a.b.lukitv.de');
    assert.equal(r.body.zone.name, 'lukitv.de');
    r = await srv.request('GET', '/api/cloudflare/zone-for?domain=x.unknown.net');
    assert.equal(r.body.zone, null);
  });

  // Windows file names can't contain "*" (the cert directory is named after the domain).
  await t.test('a wildcard certificate uses its zone', { skip: process.platform === 'win32' }, async () => {
    const r = await srv.request('POST', '/api/proxy/rules/r5/cert/letsencrypt');
    assert.equal(r.status, 200, r.text);
    const last = acme.calls().filter((c) => c.args.includes('--issue')).pop();
    assert.equal(last.CF_Zone_ID, Z2);
  });

  await t.test('a domain without a matching zone fails with a clear message, acme.sh is not called', async () => {
    const before = acme.calls().length;
    const r = await srv.request('POST', '/api/proxy/rules/r3/cert/letsencrypt');
    assert.equal(r.status, 400, r.text);
    assert.match(r.body.error, /foo\.unknown\.net/);
    assert.match(r.body.error, /Zone/);
    assert.equal(acme.calls().length, before);
  });

  await t.test('a certificate with SANs from two zones fails with a clear message', async () => {
    const r = await srv.request('POST', '/api/proxy/rules/r4/cert/letsencrypt');
    assert.equal(r.status, 400, r.text);
    assert.match(r.body.error, /lukitv\.de/);
    assert.match(r.body.error, /example\.org/);
  });

  await t.test('DNS sync creates the record in the right zone and deletes it there', async () => {
    let r = await srv.request('POST', '/api/cloudflare/dns-sync/r2');
    assert.equal(r.status, 200, r.text);
    assert.equal(cf.records[Z2].length, 1);
    assert.equal(cf.records[Z2][0].name, 'app.example.org');
    assert.equal(cf.records[Z1].length, 0);

    r = await srv.request('POST', '/api/cloudflare/dns-sync/r1');
    assert.equal(r.status, 200, r.text);
    assert.equal(cf.records[Z1].length, 1);

    r = await srv.request('DELETE', '/api/cloudflare/dns-sync/r2');
    assert.equal(r.status, 200, r.text);
    assert.equal(cf.records[Z2].length, 0);
    assert.equal(cf.records[Z1].length, 1, 'other zone untouched');
  });

  await t.test('DNS sync for a domain without a zone fails clearly', async () => {
    const r = await srv.request('POST', '/api/cloudflare/dns-sync/r3');
    assert.equal(r.status, 400, r.text);
    assert.match(r.body.error, /foo\.unknown\.net/);
  });

  await t.test('tokens never appear in API responses', async () => {
    for (const p of ['/api/settings', '/api/cloudflare/zones', '/api/proxy/rules']) {
      const r = await srv.request('GET', p);
      assert.equal(r.status, 200, `${p}: ${r.text}`);
      assert.ok(!r.text.includes(T1) && !r.text.includes(T2), `${p} leaks a token`);
    }
  });

  await t.test('the proxy rule list shows the detected zone', async () => {
    const r = await srv.request('GET', '/api/proxy/rules');
    const byId = Object.fromEntries(r.body.map((x) => [x.id, x]));
    assert.equal(byId.r1.cfZoneName, 'lukitv.de');
    assert.equal(byId.r2.cfZoneName, 'example.org');
    assert.equal(byId.r3.cfZoneName, null);
  });

  await t.test('tokens never appear in the server log', () => {
    assert.ok(!srv.log.includes(T1) && !srv.log.includes(T2));
  });
});

test('Issue #2: an old single-token setup is migrated and keeps working', async (t) => {
  const { cf, srv, stop } = await setup({
    cfApiToken: T1, cfZoneId: Z1,
    proxyRules: [proxyRule('r1', 'ha.lukitv.de', { cfSync: true, cfDnsId: 'existing-1' })],
  });
  t.after(stop);
  cf.records[Z1].push({ id: 'existing-1', type: 'A', name: 'ha.lukitv.de', content: '198.51.100.1' });

  await t.test('cfZones gets one entry with the zone name looked up from Cloudflare', async () => {
    const ok = await waitFor(() => srv.readConfig().cfZones?.[0]?.name === 'lukitv.de');
    assert.ok(ok, JSON.stringify(srv.readConfig().cfZones));
    const cfg = srv.readConfig();
    assert.equal(cfg.cfZones.length, 1);
    assert.equal(cfg.cfZones[0].zoneId, Z1);
    assert.equal(cfg.cfZoneId, undefined, 'old field removed');
  });

  await t.test('existing DNS records are remembered with their zone', () => {
    assert.equal(srv.readConfig().proxyRules[0].cfDnsZoneId, Z1);
  });

  await t.test('DNS sync updates the existing record', async () => {
    const r = await srv.request('POST', '/api/cloudflare/dns-sync/r1');
    assert.equal(r.status, 200, r.text);
    assert.equal(cf.records[Z1].length, 1);
    assert.equal(cf.records[Z1][0].content, '203.0.113.7');
  });

  await t.test('the token is still not sent to the frontend', async () => {
    const r = await srv.request('GET', '/api/settings');
    assert.ok(!r.text.includes(T1));
    assert.equal(r.body.cfApiTokenSet, true);
  });
});

test('Issue #2: zones API (add, verify, edit without re-entering the token, delete)', async (t) => {
  const { cf, srv, stop } = await setup({ proxyRules: [proxyRule('r2', 'app.example.org')] });
  t.after(stop);

  let id;
  await t.test('add a zone: name is looked up, the token is not echoed back', async () => {
    const r = await srv.request('POST', '/api/cloudflare/zones', { zoneId: Z2, apiToken: T2 });
    assert.equal(r.status, 200, r.text);
    assert.ok(!r.text.includes(T2));
    assert.equal(r.body.zone.name, 'example.org');
    assert.equal(r.body.zone.hasToken, true);
    id = r.body.zone.id;
  });

  await t.test('verify a zone with its own token', async () => {
    const r = await srv.request('POST', '/api/cloudflare/verify', { id });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.ok, true);
  });

  await t.test('editing without a token keeps the stored one', async () => {
    const r = await srv.request('PUT', `/api/cloudflare/zones/${id}`, { name: 'example.org', zoneId: Z2 });
    assert.equal(r.status, 200, r.text);
    const s = await srv.request('POST', '/api/cloudflare/dns-sync/r2');
    assert.equal(s.status, 200, s.text);
    assert.equal(cf.records[Z2].length, 1);
  });

  await t.test('a wrong token is reported by verify', async () => {
    const r = await srv.request('POST', '/api/cloudflare/verify', { zoneId: Z2, apiToken: 'nope' });
    assert.equal(r.status, 400);
    assert.equal(r.body.ok, false);
  });

  await t.test('delete a zone', async () => {
    const r = await srv.request('DELETE', `/api/cloudflare/zones/${id}`);
    assert.equal(r.status, 200, r.text);
    const list = await srv.request('GET', '/api/cloudflare/zones');
    assert.equal(list.body.zones.length, 0);
  });
});
