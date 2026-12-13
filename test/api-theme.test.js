'use strict';

// Light/dark mode is stored on the account (Hell, Dunkel, Wie das System) and
// every theme brings both modes. Old one-mode themes are set aside by a
// migration, not deleted.

const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer } = require('./helpers/server');
const theme = require('../lib/theme');

const clone = (o) => JSON.parse(JSON.stringify(o));

test('mode is stored on the account and comes with /api/me', async (t) => {
  const srv = await startServer();
  t.after(() => srv.stop());
  let me = await srv.request('GET', '/api/me');
  assert.equal(me.body.mode, 'dark', 'existing installs keep their dark look');
  let r = await srv.request('POST', '/api/me/mode', { mode: 'light' });
  assert.equal(r.status, 200, r.text);
  me = await srv.request('GET', '/api/me');
  assert.equal(me.body.mode, 'light');
  assert.equal(srv.readConfig().users[0].prefs.mode, 'light');
  r = await srv.request('POST', '/api/me/mode', { mode: 'sepia' });
  assert.equal(r.status, 400);
  // the admin page starts in the account's mode, nothing flashes
  const page = await srv.request('GET', '/admin', undefined, { raw: true });
  const html = await page.text();
  assert.match(html, /<html[^>]*data-mode-pref="light"/);
});

test('a one-mode theme from before is set aside, not deleted', async (t) => {
  const srv = await startServer({ config: { customTheme: { id: 'nord', name: 'Nord', css: ':root { --bg: #2e3440; --text: #eceff4; }' } } });
  t.after(() => srv.stop());
  const cfg = srv.readConfig();
  assert.equal(cfg.customTheme, null);
  assert.equal(cfg.customThemeLegacy.name, 'Nord');
  assert.match(cfg.customThemeLegacy.css, /--bg: #2e3440/);
  const r = await srv.request('GET', '/api/theme');
  assert.equal(r.body.legacy.name, 'Nord');
  assert.equal(r.body.id, 'hearth');
});

test('the old "Hearth Light" theme becomes the light mode', async (t) => {
  const srv = await startServer({ config: { customTheme: { id: 'hearth-light', name: 'Hearth Light', css: ':root { --bg: #fff; }' } } });
  t.after(() => srv.stop());
  const cfg = srv.readConfig();
  assert.equal(cfg.customTheme, null);
  assert.equal(cfg.customThemeLegacy ?? null, null);
  assert.equal(cfg.users[0].prefs.mode, 'light');
});

test('themes need both modes and readable text', async (t) => {
  const srv = await startServer();
  t.after(() => srv.stop());
  const one = clone(theme.DEFAULT_THEME);
  one.id = 'one'; delete one.modes.light;
  let r = await srv.request('POST', '/api/theme', one);
  assert.equal(r.status, 400);
  assert.match(r.body.error, /hell/i);

  r = await srv.request('POST', '/api/theme', { css: ':root { --bg: #000; --text: #fff; }' });
  assert.equal(r.status, 400, 'old one-mode CSS is rejected');

  const ok = clone(theme.DEFAULT_THEME);
  ok.id = 'mine'; ok.name = 'Meins'; ok.modes.dark.accent = '#5aa9ff';
  r = await srv.request('POST', '/api/theme', ok);
  assert.equal(r.status, 200, r.text);
  const css = await (await srv.request('GET', '/custom.css', undefined, { raw: true })).text();
  assert.match(css, /:root\[data-mode="dark"\][^}]*--accent: #5aa9ff/);
  assert.match(css, /:root\[data-mode="light"\]/);
  assert.equal((await srv.request('GET', '/api/theme')).body.id, 'mine');

  // CSS with both mode blocks works too
  r = await srv.request('POST', '/api/theme', { name: 'Aus CSS', css: theme.themeToCss(theme.DEFAULT_THEME) });
  assert.equal(r.status, 200, r.text);
});

// Theme-Editor: gespeicherte eigene Themes bleiben in ownThemes, auch wenn
// danach ein anderes Theme genutzt wird. Was der Editor baut, nimmt der
// Server an.
test('own themes from the editor are kept and can be removed', async (t) => {
  const core = require('../lib/theme-core');
  const srv = await startServer();
  t.after(() => srv.stop());
  assert.deepEqual(srv.readConfig().ownThemes, [], 'migration adds an empty list');
  const dark = core.deriveSimple({ ...core.DEFAULT_MODES.dark, accent: '#58a6ff' }, 'dark');
  const built = core.buildTheme('Mein Ozean', { dark, light: core.deriveOther(dark, 'light') });
  let r = await srv.request('POST', '/api/theme', { ...built, own: true });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.id, 'own-mein-ozean');
  r = await srv.request('GET', '/api/themes/own');
  assert.equal(r.body.length, 1);
  assert.equal(r.body[0].name, 'Mein Ozean');
  assert.equal(Object.keys(r.body[0].modes.light).length, core.TOKENS.length);
  // ein anderes Theme nutzen: das eigene bleibt in der Liste
  r = await srv.request('DELETE', '/api/theme');
  assert.equal(srv.readConfig().customTheme, null);
  assert.equal((await srv.request('GET', '/api/themes/own')).body.length, 1);
  // gleicher Name: ersetzt, statt doppelt
  await srv.request('POST', '/api/theme', { ...built, own: true });
  assert.equal((await srv.request('GET', '/api/themes/own')).body.length, 1);
  r = await srv.request('DELETE', '/api/themes/own/own-mein-ozean');
  assert.equal(r.status, 200);
  assert.equal((await srv.request('GET', '/api/themes/own')).body.length, 0);
  r = await srv.request('DELETE', '/api/themes/own/own-gibt-es-nicht');
  assert.equal(r.status, 404);
  // das gemeinsame Modul ist für den Browser erreichbar
  const js = await fetch(srv.base + '/js/theme-core.js');
  assert.equal(js.status, 200);
  assert.match(js.headers.get('content-type'), /javascript/);
  assert.match(await js.text(), /HearthThemeCore/);
});

test('an own theme from before (pasted CSS) is taken over into ownThemes', async (t) => {
  const own = { ...clone(theme.DEFAULT_THEME), id: 'custom', name: 'Eigenes Theme' };
  const srv = await startServer({ config: { customTheme: own } });
  t.after(() => srv.stop());
  const cfg = srv.readConfig();
  assert.equal(cfg.ownThemes.length, 1);
  assert.equal(cfg.ownThemes[0].id, 'custom');
  assert.equal(cfg.customTheme.id, 'custom', 'still active');
});

// Veröffentlichen: Hearth merkt sich, was eingereicht wurde (für „Meine
// Einreichungen“). Nur geprüfte Themes, GitHub-Name optional.
test('theme submissions are remembered', async (t) => {
  const core = require('../lib/theme-core');
  const srv = await startServer();
  t.after(() => srv.stop());
  assert.deepEqual(srv.readConfig().themeSubmissions, [], 'migration adds an empty list');
  const built = core.buildTheme('Wald', {});
  let r = await srv.request('POST', '/api/themes/submissions', { name: 'Wald', author: '@octocat', description: '  Grün,\n ruhig ', modes: built.modes });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.name, 'Wald');
  assert.equal(r.body.author, 'octocat');
  assert.equal(r.body.description, 'Grün, ruhig');
  assert.equal(r.body.issue, null);
  assert.ok(Date.parse(r.body.submittedAt));
  const id = r.body.id;
  r = await srv.request('GET', '/api/themes/submissions');
  assert.equal(r.body.length, 1);
  assert.equal(r.body[0].themeId, 'own-wald');
  // ungültig: schlechter Kontrast, falscher GitHub-Name, kein Name
  const bad = clone(built.modes); bad.dark.faint = bad.dark.bg;
  assert.equal((await srv.request('POST', '/api/themes/submissions', { name: 'X', modes: bad })).status, 400);
  assert.equal((await srv.request('POST', '/api/themes/submissions', { name: 'X', author: 'no way', modes: built.modes })).status, 400);
  assert.equal((await srv.request('POST', '/api/themes/submissions', { name: '<>', modes: built.modes })).status, 400);
  r = await srv.request('DELETE', '/api/themes/submissions/' + id);
  assert.equal(r.status, 200);
  assert.equal((await srv.request('GET', '/api/themes/submissions')).body.length, 0);
});

// „Meine Einreichungen“: Stand über die GitHub-API (hier ein kleiner Ersatz)
test('submission status comes from GitHub and is stored', async (t) => {
  const http = require('node:http');
  let hits = 0;
  const fake = http.createServer((req, res) => {
    hits++;
    const path = req.url.split('?')[0];
    const send = (body) => { res.writeHead(200, { 'content-type': 'application/json', 'x-ratelimit-remaining': '50', etag: '"' + path + '"' }); res.end(JSON.stringify(body)); };
    if (path === '/repos/MarioundMB/Hearth/issues') return send([{ number: 77, title: '[Community Theme] Wald', created_at: new Date().toISOString() }]);
    if (path === '/repos/MarioundMB/Hearth/issues/77') return send({ number: 77, state: 'closed' });
    if (path === '/repos/MarioundMB/Hearth/issues/77/comments') return send([{ user: { login: 'github-actions[bot]' }, created_at: new Date().toISOString(), body: '❌ **Automated validation failed.** Please edit:\n\n- Theme name is missing.' }]);
    res.writeHead(404); res.end('{}');
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  t.after(() => fake.close());
  const core = require('../lib/theme-core');
  const srv = await startServer({ env: { HEARTH_GITHUB_API: `http://127.0.0.1:${fake.address().port}` } });
  t.after(() => srv.stop());
  // ohne Einreichungen: keine Anfrage an GitHub
  let r = await srv.request('GET', '/api/themes/submissions/status');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.submissions, []);
  assert.equal(hits, 0);
  await srv.request('POST', '/api/themes/submissions', { name: 'Wald', description: 'x', modes: core.buildTheme('Wald', {}).modes });
  r = await srv.request('GET', '/api/themes/submissions/status?refresh=1');
  assert.equal(r.status, 200, r.text);
  const s = r.body.submissions[0];
  assert.equal(s.issue, 77);
  assert.equal(s.state, 'rejected');
  assert.equal(s.reason, 'Theme name is missing.');
  assert.equal(srv.readConfig().themeSubmissions[0].state, 'rejected', 'stored');
  // zwischengespeichert: gleich danach keine neue Anfrage
  const n = hits;
  await srv.request('GET', '/api/themes/submissions/status?refresh=1');
  assert.equal(hits, n);
});
