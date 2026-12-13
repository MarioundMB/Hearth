'use strict';

// M7: Benachrichtigungen über die API – Einstellungen ohne Geheimnisse im
// Klartext, Test an ntfy/Telegram/Webhook (Fake-Server), Geräte, Anmelde-
// Ereignisse, Manifest und Service Worker.

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { startServer } = require('./helpers/server');

const TG_TOKEN = '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw';
const NTFY_TOKEN = 'tk_geheim1234567890';

function startFake() {
  const hits = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      let json = null;
      try { json = JSON.parse(body); } catch (_) { /* */ }
      hits.push({ method: req.method, url: req.url, headers: req.headers, json });
      if (req.url.includes('/getUpdates')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ ok: true, result: [{ update_id: 1, message: { chat: { id: 987654, first_name: 'Lukas', type: 'private' }, text: '/start' } }] }));
      }
      if (req.url.includes('/bad')) { res.writeHead(401); return res.end('Unauthorized ' + req.url); }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
    hits, base: `http://127.0.0.1:${server.address().port}`,
    stop: () => new Promise((r) => server.close(r)),
  })));
}

const waitFor = async (fn, ms = 4000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = fn(); if (v) return v; await new Promise((r) => setTimeout(r, 50)); }
  return fn();
};

test('notifications API', async (t) => {
  const fake = await startFake();
  const srv = await startServer({ env: { HEARTH_TELEGRAM_API: fake.base + '/tg', HEARTH_DOCKER_EVENTS: 'off' } });
  t.after(async () => { await srv.stop(); await fake.stop(); });

  await t.test('migration: defaults, nothing on, keys stored with mode 0600', async () => {
    const cfg = srv.readConfig();
    assert.equal(cfg.notify.events.container.level, 'important');
    assert.equal(cfg.notify.quiet.from, '23:00');
    assert.equal(cfg.notify.ntfy.on, false);
    assert.deepEqual(cfg.pushSubs, []);
    assert.ok(Array.isArray(cfg.knownDevices));
    const r = await srv.request('GET', '/api/notify');
    assert.equal(r.status, 200);
    assert.match(r.body.pushKey, /^[A-Za-z0-9_-]{86,88}$/);
    const vapid = JSON.parse(fs.readFileSync(path.join(srv.dir, 'hearth.vapid.json'), 'utf8'));
    assert.equal(vapid.publicKey, r.body.pushKey);
    assert.ok(!r.text.includes(vapid.privateKey), 'private key never leaves the server');
    assert.ok(!JSON.stringify(cfg).includes(vapid.privateKey), 'not in the config (and its exports) either');
    if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(srv.dir, 'hearth.vapid.json')).mode & 0o777, 0o600);
  });

  await t.test('settings: secrets are stored but only shown masked', async () => {
    const r = await srv.request('PUT', '/api/notify', {
      ntfy: { on: true, url: fake.base + '/hearth-topic-x9', token: NTFY_TOKEN },
      telegram: { token: TG_TOKEN },
      webhook: { on: true, url: fake.base + '/hook/SECRETPATH' },
      events: { vpn: { on: true, level: 'normal' } },
      quiet: { on: false },
    });
    assert.equal(r.status, 200, r.text);
    for (const s of [NTFY_TOKEN, TG_TOKEN, 'hearth-topic-x9', 'SECRETPATH']) assert.ok(!r.text.includes(s), s);
    assert.equal(r.body.settings.ntfy.tokenSet, true);
    assert.equal(r.body.settings.telegram.tokenHint, '••••Dsaw');
    assert.equal(r.body.settings.telegram.on, false, 'no chat id yet');
    const cfg = srv.readConfig().notify;
    assert.equal(cfg.ntfy.token, NTFY_TOKEN);
    assert.equal(cfg.events.vpn.level, 'normal');
    const g = await srv.request('GET', '/api/notify');
    for (const s of [NTFY_TOKEN, TG_TOKEN, 'SECRETPATH']) assert.ok(!g.text.includes(s), s);
    const bad = await srv.request('PUT', '/api/notify', { telegram: { token: 'nope' } });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.field, 'tgToken');
    // leer = behalten
    await srv.request('PUT', '/api/notify', { ntfy: { url: '', token: '' } });
    assert.equal(srv.readConfig().notify.ntfy.token, NTFY_TOKEN);
  });

  await t.test('test messages reach ntfy, the webhook and Telegram', async () => {
    fake.hits.length = 0;
    let r = await srv.request('POST', '/api/notify/test', { channel: 'ntfy' });
    assert.equal(r.status, 200, r.text);
    const n = fake.hits.find((h) => h.json && h.json.topic);
    assert.equal(n.url, '/');
    assert.equal(n.json.topic, 'hearth-topic-x9');
    assert.equal(n.headers.authorization, 'Bearer ' + NTFY_TOKEN);
    assert.equal(n.json.title, 'Test von Hearth');
    r = await srv.request('POST', '/api/notify/test', { channel: 'webhook' });
    assert.equal(r.status, 200, r.text);
    const w = fake.hits.find((h) => h.url === '/hook/SECRETPATH');
    assert.equal(w.json.source, 'hearth');
    assert.equal(w.json.event, 'test');
    // Telegram: Chat suchen, dann senden
    r = await srv.request('POST', '/api/notify/telegram/find-chat', {});
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.chatId, '987654');
    assert.equal(r.body.name, 'Lukas');
    assert.ok(fake.hits.some((h) => h.url === `/tg/bot${TG_TOKEN}/getUpdates`));
    r = await srv.request('POST', '/api/notify/test', { channel: 'telegram' });
    assert.equal(r.status, 200, r.text);
    const tg = fake.hits.find((h) => h.url.endsWith('/sendMessage'));
    assert.equal(tg.json.chat_id, '987654');
    assert.match(tg.json.text, /^Test von Hearth\n/);
  });

  await t.test('a failing channel: error is shown, the secret is not (not in the log either)', async () => {
    await srv.request('PUT', '/api/notify', { webhook: { url: fake.base + '/bad/SECRETPATH2' } });
    const r = await srv.request('POST', '/api/notify/test', { channel: 'webhook' });
    assert.equal(r.status, 502);
    assert.match(r.body.error, /HTTP 401/);
    assert.ok(!r.text.includes('SECRETPATH2'));
    const g = await srv.request('GET', '/api/notify');
    assert.match(g.body.channels.webhook.lastError, /HTTP 401/);
    assert.ok(!g.text.includes('SECRETPATH2'));
    assert.ok(!srv.log.includes('SECRETPATH2'), 'not in the log');
    assert.ok(!srv.log.includes(TG_TOKEN), 'bot token not in the log');
    await srv.request('PUT', '/api/notify', { webhook: { url: fake.base + '/hook/SECRETPATH' } });
  });

  await t.test('push devices: only valid subscriptions, rename, remove', async () => {
    const ecdh = crypto.createECDH('prime256v1'); ecdh.generateKeys();
    const keys = { p256dh: ecdh.getPublicKey().toString('base64url'), auth: crypto.randomBytes(16).toString('base64url') };
    let r = await srv.request('POST', '/api/push/subscriptions', { subscription: { endpoint: 'https://127.0.0.1/x', keys } });
    assert.equal(r.status, 400, 'no IP literal');
    r = await srv.request('POST', '/api/push/subscriptions', { subscription: { endpoint: 'https://push.example.invalid/abc', keys }, name: 'iPhone <b>von</b> Lukas', kind: 'app' });
    assert.equal(r.status, 200, r.text);
    const id = r.body.id;
    assert.deepEqual(r.body.view.devices.map((d) => [d.name, d.kind]), [['iPhone bvon/b Lukas', 'app']]);
    assert.ok(!r.text.includes(keys.auth), 'keys stay on the server');
    r = await srv.request('PATCH', '/api/push/subscriptions/' + id, { name: 'iPhone' });
    assert.equal(r.body.devices[0].name, 'iPhone');
    r = await srv.request('POST', `/api/push/subscriptions/${id}/test`, {});
    assert.equal(r.status, 502, 'push service not reachable');
    r = await srv.request('DELETE', '/api/push/subscriptions/' + id);
    assert.deepEqual(r.body.devices, []);
    assert.equal((await srv.request('DELETE', '/api/push/subscriptions/' + id)).status, 404);
  });

  await t.test('login: a new device and 5 failed attempts are reported', async () => {
    fake.hits.length = 0;
    const before = srv.readConfig().knownDevices.length;
    assert.ok(before >= 1, 'the first login learned its device without a message');
    const res = await fetch(srv.base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1' }, body: JSON.stringify({ username: 'admin', password: 'test-password-123' }) });
    assert.equal(res.status, 200);
    assert.ok(res.headers.getSetCookie().some((c) => /^hearth_device=.+HttpOnly/i.test(c)));
    const hit = await waitFor(() => fake.hits.find((h) => h.json && h.json.event === 'login'));
    assert.ok(hit, 'webhook got the login');
    assert.equal(hit.json.title, 'Neue Anmeldung von admin');
    assert.match(hit.json.body, /^Safari auf iPhone/);
    assert.equal(hit.json.level, 'critical');
    const devs = srv.readConfig().knownDevices;
    assert.equal(devs.length, before + 1);
    assert.ok(devs.every((d) => /^[A-Za-z0-9_-]{32}$/.test(d.hash)), 'only hashes are stored');
    fake.hits.length = 0;
    for (let i = 0; i < 5; i++) {
      await fetch(srv.base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'wrong' }) });
    }
    const fail = await waitFor(() => fake.hits.find((h) => h.url.startsWith('/hook') && h.json && h.json.title === '5 Fehlversuche in 10 Minuten'));
    assert.ok(fail, 'webhook got the failed attempts');
    assert.equal(fail.json.url, null, 'no panel address known in tests (no Origin header)');
  });

  await t.test('manifest and service worker', async () => {
    const m = await fetch(srv.base + '/manifest.webmanifest');
    assert.match(m.headers.get('content-type'), /application\/manifest\+json/);
    const j = await m.json();
    assert.equal(j.start_url, '/admin');
    assert.equal(j.display, 'standalone');
    assert.deepEqual(j.icons.map((i) => i.purpose).sort(), ['any', 'any', 'maskable', 'monochrome']);
    const sw = await fetch(srv.base + '/sw.js');
    assert.equal(sw.status, 200);
    assert.match(sw.headers.get('content-type'), /javascript/);
    const code = await sw.text();
    assert.match(code, /addEventListener\('push'/);
    assert.ok(!/\/api\//.test(code.replace(/\/\/.*$/gm, '')), 'the service worker never touches the API');
    const off = await fetch(srv.base + '/offline.html');
    assert.equal(off.status, 200);
  });
});
