'use strict';

// Werbeblocker-API gegen einen echten Hearth-Server, ein falsches AdGuard
// Home und einen falschen Docker-Socket.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startServer } = require('./helpers/server');
const { startFakeAdGuard, startFakeDocker } = require('./helpers/adguard');

const PW = 'geheim-geheim-geheim-geheim-1234';

async function setup(t, config = { dnsBlocker: { password: PW, webPort: 4553, ip: '198.51.100.7' } }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-dns-'));
  const ag = await startFakeAdGuard({ password: PW });
  const dk = await startFakeDocker(dir);
  const srv = await startServer({ config, env: { HEARTH_DNS_API: ag.base, DOCKER_SOCKET: dk.socket } });
  t.after(async () => { await srv.stop(); await ag.stop(); await dk.stop(); });
  return { srv, ag, dk };
}

test('ohne Einrichtung: aus, und Änderungen geben 409', async (t) => {
  const { srv } = await setup(t, {});
  assert.equal(srv.readConfig().dnsBlocker, null);
  assert.equal((await srv.request('GET', '/api/dns')).body.state, 'off');
  assert.equal((await srv.request('POST', '/api/dns/protection', { enabled: false })).status, 409);
  assert.equal((await srv.request('DELETE', '/api/dns')).status, 409);
});

test('Status, Pause, Regeln, Listen, Einstellungen', { skip: process.platform === 'win32' }, async (t) => {
  const { srv, ag, dk } = await setup(t);
  let r = await srv.request('GET', '/api/dns');
  assert.equal(r.body.state, 'ready', r.text);
  assert.deepEqual([r.body.stats.total, r.body.stats.blocked, r.body.stats.percent], [200, 50, 25]);
  assert.equal(r.body.rules.other, 2);
  assert.ok(r.body.lists.some((l) => l.suggested === 'hagezi' && !l.added));
  assert.ok(!r.text.includes(PW), 'das Passwort verlässt den Server nicht');
  assert.ok(!(await srv.request('GET', '/api/settings')).text.includes(PW));

  await t.test('Pause mit Dauer', async () => {
    assert.equal((await srv.request('POST', '/api/dns/protection', { enabled: false, minutes: 7 })).status, 400);
    assert.equal((await srv.request('POST', '/api/dns/protection', { enabled: false, minutes: 5 })).status, 200);
    const s = (await srv.request('GET', '/api/dns')).body;
    assert.equal(s.protection, false);
    assert.ok(s.pausedUntil > Date.now());
    await srv.request('POST', '/api/dns/protection', { enabled: true });
  });

  await t.test('gleichzeitige Regeln überschreiben sich nicht, fremde bleiben', async () => {
    const rs = await Promise.all(['a.de', 'b.de', 'c.de'].map((domain) => srv.request('POST', '/api/dns/rules', { domain, action: 'block' })));
    assert.ok(rs.every((x) => x.status === 200));
    assert.deepEqual(ag.state.rules, ['# von Hand', '||alt.test^$client=1.2.3.4', '||a.de^', '||b.de^', '||c.de^']);
    assert.equal((await srv.request('POST', '/api/dns/rules', { domain: '||x^', action: 'block' })).status, 400);
    assert.equal((await srv.request('POST', '/api/dns/rules', { domain: 'x.de', action: 'weg' })).status, 400);
  });

  await t.test('Filterlisten', async () => {
    const url = 'https://listen.example/l.txt';
    assert.equal((await srv.request('POST', '/api/dns/lists', { url: 'file:///etc/passwd' })).status, 400);
    const bad = await srv.request('POST', '/api/dns/lists', { url: 'https://kaputt.example/l.txt' });
    assert.equal(bad.status, 400);
    assert.match(bad.body.error, /Filterliste/);
    await srv.request('POST', '/api/dns/lists', { url });
    await srv.request('PUT', '/api/dns/lists', { url, enabled: false });
    assert.deepEqual(ag.state.filters.map((f) => [f.name, f.enabled]), [['AdGuard DNS filter', true], ['listen.example', false]]);
    assert.equal((await srv.request('DELETE', '/api/dns/lists', { url })).status, 200);
    assert.equal(ag.state.filters.length, 1);
    assert.equal((await srv.request('PUT', '/api/dns/lists', { url, enabled: true })).status, 404);
  });

  await t.test('ein toter eigener DNS-Server wird nicht gespeichert', async () => {
    const x = await srv.request('PUT', '/api/dns/settings', { upstream: 'custom', customUpstreams: '192.0.2.200' });
    assert.equal(x.status, 400);
    assert.match(x.body.error, /192\.0\.2\.200/);
    assert.equal(ag.state.dns, null);
    assert.equal((await srv.request('PUT', '/api/dns/settings', { upstream: 'custom', customUpstreams: '9.9.9.9' })).status, 200);
    assert.equal(ag.state.dns.upstream_dns[0], '9.9.9.9');
    assert.equal(srv.readConfig().dnsBlocker.upstream, 'custom');
    assert.equal(srv.readConfig().dnsBlocker.password, PW);
  });

  await t.test('Protokoll ausschalten löscht es', async () => {
    assert.equal((await srv.request('PUT', '/api/dns/settings', { log: false, logDays: 1 })).status, 200);
    assert.equal(ag.state.log.enabled, false);
    assert.equal(ag.state.cleared, 1);
  });

  await t.test('Container gestoppt oder weg', async () => {
    dk.state.container.running = false;
    assert.equal((await srv.request('GET', '/api/dns')).body.state, 'stopped');
    dk.state.container = null;
    assert.equal((await srv.request('GET', '/api/dns')).body.state, 'missing');
    dk.state.container = { running: true };
  });

  await t.test('Viewer: Zahlen ja, Protokoll und Änderungen nein', async () => {
    await srv.request('POST', '/api/users', { username: 'leser', password: 'leser-pass-123', role: 'viewer' });
    await srv.request('POST', '/api/logout');
    await srv.request('POST', '/api/login', { username: 'leser', password: 'leser-pass-123' });
    const s = await srv.request('GET', '/api/dns');
    assert.equal(s.body.stats.total, 200);
    assert.equal(s.body.stats.topBlocked, undefined);
    for (const [m, u] of [['GET', '/api/dns/log'], ['DELETE', '/api/dns/log'], ['POST', '/api/dns/setup'], ['POST', '/api/dns/start'], ['POST', '/api/dns/rebind'],
      ['DELETE', '/api/dns'], ['POST', '/api/dns/protection'], ['POST', '/api/dns/test'], ['POST', '/api/dns/rules'], ['POST', '/api/dns/lists'],
      ['PUT', '/api/dns/lists'], ['DELETE', '/api/dns/lists'], ['POST', '/api/dns/lists/refresh'], ['PUT', '/api/dns/settings']]) {
      assert.equal((await srv.request(m, u, m === 'GET' ? undefined : {})).status, 403, `${m} ${u}`);
    }
    await srv.request('POST', '/api/logout');
    assert.equal((await srv.request('GET', '/api/dns')).status, 401);
  });
});
