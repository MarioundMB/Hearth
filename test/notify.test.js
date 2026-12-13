'use strict';
// Benachrichtigungen: Einstellungen, Ruhezeiten, Zusammenfassen, Kanäle
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const n = require('../lib/notify');
const wp = require('../lib/webpush');
const { createContainerWatch } = require('../lib/container-watch');

test('migration adds notify, pushSubs and knownDevices, keeps what is there', () => {
  const c = {};
  assert.equal(n.migrate(c), true);
  assert.deepEqual(c.notify, n.defaults());
  assert.deepEqual(c.pushSubs, []);
  assert.deepEqual(c.knownDevices, []);
  assert.equal(n.migrate(c), false);
  const old = { notify: { events: { vpn: { on: true, level: 'critical' } }, ntfy: { on: true, url: 'https://ntfy.sh/x1', token: '' } }, pushSubs: [{ id: 'a' }] };
  n.migrate(old);
  assert.deepEqual(old.notify.events.vpn, { on: true, level: 'critical' });
  assert.equal(old.notify.events.container.level, 'important');
  assert.equal(old.notify.ntfy.url, 'https://ntfy.sh/x1');
  assert.equal(old.notify.quiet.from, '23:00');
  assert.deepEqual(old.pushSubs, [{ id: 'a' }]);
});

test('settings: secrets are write-only, empty keeps, null removes', () => {
  let cfg = n.defaults();
  let r = n.applyPatch(cfg, { ntfy: { on: true, url: 'https://ntfy.sh/hearth-geheim-42', token: 'tk_abcdef123456' }, telegram: { token: '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw', chatId: '-100123' }, webhook: { on: true, url: 'https://hooks.example.com/abc/SECRET123' } });
  assert.equal(r.error, undefined);
  cfg = r.notify;
  const pub = n.publicView(cfg);
  const json = JSON.stringify(pub);
  for (const s of ['hearth-geheim-42', 'tk_abcdef123456', 'AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw', 'SECRET123']) assert.ok(!json.includes(s), s);
  assert.equal(pub.ntfy.urlHint, 'ntfy.sh/••••m-42');
  assert.equal(pub.telegram.tokenHint, '••••Dsaw');
  assert.equal(pub.telegram.chatId, '-100123');
  // leer = behalten
  r = n.applyPatch(cfg, { ntfy: { url: '', token: '' }, webhook: { on: false } });
  assert.equal(r.notify.ntfy.url, 'https://ntfy.sh/hearth-geheim-42');
  assert.equal(r.notify.ntfy.token, 'tk_abcdef123456');
  assert.equal(r.notify.webhook.on, false);
  // null = entfernen; ohne Adresse kein „an“
  r = n.applyPatch(cfg, { ntfy: { url: null, token: null } });
  assert.equal(r.notify.ntfy.url, '');
  assert.equal(r.notify.ntfy.on, false);
  // ungültig
  assert.equal(n.applyPatch(cfg, { ntfy: { url: 'https://ntfy.sh/' } }).error, 'ntfyUrl');
  assert.equal(n.applyPatch(cfg, { ntfy: { url: 'ftp://x/y' } }).error, 'ntfyUrl');
  assert.equal(n.applyPatch(cfg, { telegram: { token: 'abc' } }).error, 'tgToken');
  assert.equal(n.applyPatch(cfg, { telegram: { chatId: 'x y' } }).error, 'tgChat');
  assert.equal(n.applyPatch(cfg, { quiet: { from: '25:00' } }).error, 'time');
  assert.equal(n.applyPatch(cfg, { events: { container: { level: 'loud' } } }).error, 'level');
  assert.equal(n.applyPatch(cfg, { webhook: { url: 'javascript:alert(1)' } }).error, 'webhookUrl');
  assert.equal(n.applyPatch(cfg, { watchdog: { url: 'https://hc-ping.com/abc' } }).notify.watchdog.url, 'https://hc-ping.com/abc');
});

test('quiet hours: 23–07 over midnight, important comes through (switchable)', () => {
  const q = { on: true, from: '23:00', to: '07:00', urgentThrough: true };
  const at = (h, m = 0) => new Date(2026, 11, 13, h, m);
  assert.equal(n.inQuiet(q, at(23, 0)), true);
  assert.equal(n.inQuiet(q, at(3)), true);
  assert.equal(n.inQuiet(q, at(6, 59)), true);
  assert.equal(n.inQuiet(q, at(7, 0)), false);
  assert.equal(n.inQuiet(q, at(12)), false);
  assert.equal(n.inQuiet({ ...q, from: '13:00', to: '14:00' }, at(13, 30)), true);
  assert.equal(n.inQuiet({ ...q, on: false }, at(3)), false);
  assert.equal(n.decide('normal', q, at(3)), 'hold');
  assert.equal(n.decide('quiet', q, at(3)), 'hold');
  assert.equal(n.decide('important', q, at(3)), 'now');
  assert.equal(n.decide('critical', q, at(3)), 'now');
  assert.equal(n.decide('critical', { ...q, urgentThrough: false }, at(3)), 'hold');
  assert.equal(n.decide('quiet', q, at(12)), 'now');
});

function fakeFetch() {
  const calls = [];
  const fn = async (url, opts) => { calls.push({ url: String(url), opts, body: opts && opts.body }); return { status: 200, ok: true, text: async () => '', json: async () => ({}) }; };
  fn.calls = calls;
  return fn;
}

function center(cfgPatch, { clock, fetchImpl, subs = [] } = {}) {
  const config = { notify: n.applyPatch(n.defaults(), cfgPatch).notify, pushSubs: subs };
  config.notify.panelUrl = 'https://hearth.example.de';
  const saved = [];
  const c = n.createCenter({ getConfig: () => config, saveSubs: (l) => { config.pushSubs = l; saved.push(l); }, statePath: null, vapid: wp.generateVapidKeys(), fetchImpl, now: () => clock.t });
  return { c, config, saved };
}

test('center: same message within 30 minutes is combined into one summary', async () => {
  const clock = { t: new Date(2026, 11, 13, 12, 0).getTime() };
  const f = fakeFetch();
  const { c } = center({ webhook: { on: true, url: 'https://hooks.example.com/x' }, quiet: { on: false } }, { clock, fetchImpl: f });
  const msg = { event: 'container', key: 'loop:immich', title: 'immich startet ständig neu', body: '14 Neustarts', url: '/admin#containers' };
  assert.equal(await c.emit(msg), 'sent');
  clock.t += 60e3; assert.equal(await c.emit(msg), 'grouped');
  clock.t += 60e3; assert.equal(await c.emit(msg), 'grouped');
  assert.equal(await c.emit({ ...msg, key: 'loop:jellyfin', title: 'jellyfin' }), 'sent');
  assert.equal(f.calls.length, 2);
  clock.t += 10 * 60e3; await c.tick();
  assert.equal(f.calls.length, 2, 'still inside the window');
  clock.t += 20 * 60e3; await c.tick();
  assert.equal(f.calls.length, 3);
  const sum = JSON.parse(f.calls[2].body);
  assert.equal(sum.count, 3);
  assert.match(sum.body, /\(3× in 30 Min\.\)/);
  assert.equal(sum.url, 'https://hearth.example.de/admin#containers');
  assert.equal(sum.level, 'important');
  // Aus = nichts
  assert.equal(await c.emit({ event: 'vpn', title: 'x' }), 'off');
});

test('center: quiet hours hold normal messages and send one digest in the morning', async () => {
  const clock = { t: new Date(2026, 11, 13, 23, 30).getTime() };
  const f = fakeFetch();
  const { c } = center({ ntfy: { on: true, url: 'https://ntfy.example.com/topic-1', token: 'tk_secret99' } }, { clock, fetchImpl: f });
  assert.equal(await c.emit({ event: 'updateDone', key: 'a', title: 'Nachtlauf fertig' }), 'held');
  assert.equal(await c.emit({ event: 'updates', key: 'b', title: 'Update für jellyfin' }), 'held');
  assert.equal(await c.emit({ event: 'login', key: 'c', title: '5 Fehlversuche' }), 'sent');
  assert.equal(f.calls.length, 1);
  const crit = JSON.parse(f.calls[0].body);
  assert.equal(f.calls[0].url, 'https://ntfy.example.com/');
  assert.equal(crit.topic, 'topic-1');
  assert.equal(crit.priority, 5);
  assert.equal(f.calls[0].opts.headers.Authorization, 'Bearer tk_secret99');
  clock.t = new Date(2026, 11, 14, 3, 0).getTime(); await c.tick();
  assert.equal(f.calls.length, 1);
  clock.t = new Date(2026, 11, 14, 7, 1).getTime(); await c.tick();
  assert.equal(f.calls.length, 2);
  const d = JSON.parse(f.calls[1].body);
  assert.equal(d.title, 'Über Nacht: 2 Meldungen');
  assert.match(d.message, /Update für jellyfin/);
  assert.match(d.message, /Nachtlauf fertig/);
  assert.equal(d.priority, 3);
  assert.equal(c.heldCount(), 0);
});

test('center: push to every device, gone subscriptions are removed; errors are scrubbed', async () => {
  const clock = { t: new Date(2026, 11, 13, 12, 0).getTime() };
  const ua = crypto.createECDH('prime256v1'); ua.generateKeys();
  const keys = { p256dh: wp.b64u(ua.getPublicKey()), auth: wp.b64u(crypto.randomBytes(16)) };
  const subs = [{ id: 's1', endpoint: 'https://push.example.com/a', keys }, { id: 's2', endpoint: 'https://push.example.com/gone', keys }];
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push(String(url));
    if (String(url).includes('/gone')) return { status: 410, ok: false };
    if (String(url).includes('telegram')) return { status: 401, ok: false, text: async () => 'Unauthorized for bot 123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw' };
    return { status: 201, ok: true };
  };
  const { c, config } = center({ quiet: { on: false }, telegram: { on: true, token: '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw', chatId: '42' } }, { clock, fetchImpl, subs });
  await c.emit({ event: 'cert', key: 'cert:x', title: 'Zertifikat fehlgeschlagen' });
  assert.deepEqual(config.pushSubs.map((s) => s.id), ['s1']);
  assert.ok(config.pushSubs[0].lastOkAt);
  const tg = c.channelState().telegram;
  assert.match(tg.lastError, /HTTP 401/);
  assert.ok(!tg.lastError.includes('AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw'));
  assert.ok(calls.some((u) => u.includes('/sendMessage')));
  // Test an ein Gerät
  calls.length = 0;
  await c.test({ sub: 's1' });
  assert.deepEqual(calls, ['https://push.example.com/a']);
});

test('container watch: crash is reported, own stops are not, three crashes are a loop', async () => {
  let t = 0; const timers = [];
  const stopped = [], loops = [];
  let running = false;
  const w = createContainerWatch({ isRunning: async () => running, onStopped: (x) => stopped.push(x), onLoop: (x) => loops.push(x), now: () => t, setTimer: (fn) => timers.push(fn) });
  const ev = (action, id = 'c1', extra = {}) => w.handle({ Type: 'container', Action: action, id, Actor: { ID: id, Attributes: { name: id === 'c1' ? 'immich' : 'other', ...extra } } });
  // vom Nutzer gestoppt
  ev('kill'); t += 1000; ev('die', 'c1', { exitCode: '143' }); ev('stop');
  assert.equal(timers.length, 0);
  // Absturz, bleibt aus
  t += 120e3; ev('die', 'c1', { exitCode: '1' });
  await timers.shift()();
  assert.deepEqual(stopped.map((x) => [x.name, x.exitCode]), [['immich', 1]]);
  // Absturz, Docker startet neu → kein „gestoppt“
  running = true; t += 1000; ev('die', 'c1', { exitCode: '1' });
  await timers.shift()();
  assert.equal(stopped.length, 1);
  // dritter Absturz in 10 Minuten = Schleife, nur einmal gemeldet
  t += 1000; ev('die', 'c1', { exitCode: '1' });
  t += 1000; ev('die', 'c1', { exitCode: '1' });
  assert.equal(loops.length, 1);
  assert.equal(loops[0].restarts, 3);
  // Hearth selbst wird ignoriert
  ev('die', 'c2', { 'hearth.self': 'true' });
  assert.equal(timers.length, 0);
});
