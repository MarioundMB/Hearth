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
