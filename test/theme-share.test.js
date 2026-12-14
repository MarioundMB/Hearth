'use strict';
// Teilen per Link (#theme=…) und Farben aus einem Bild (lib/theme-core.js)
const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../lib/theme-core');
const { validateTheme } = require('../lib/theme');

function sample(name) {
  const t = core.buildTheme(name || 'Nordlicht', core.DEFAULT_MODES);
  t.modes.dark.accent = '#5fb3f0';
  t.modes.light.accent = '#1f6fb2';
  return core.buildTheme(t.name, { dark: core.fixAll(t.modes.dark, 'dark'), light: core.fixAll(t.modes.light, 'light') });
}

test('server and browser check with the same function', () => {
  assert.equal(validateTheme, core.validate);
  assert.deepEqual(core.validate({ modes: core.DEFAULT_MODES }), []);
  const bad = core.buildTheme('x', core.DEFAULT_MODES);
  bad.modes.dark.muted = '#202020';
  assert.ok(core.validate(bad).some((e) => /--muted auf --bg \(dunkel\)/.test(e)));
});

test('share link: round trip keeps every colour, stays short', () => {
  const t = sample();
  const hash = core.shareHash(t);
  assert.match(hash, /^#theme=1\.[A-Za-z0-9_-]+$/);
  assert.ok(hash.length < 600, `link too long: ${hash.length}`);
  const r = core.parseShare(hash);
  assert.equal(r.error, undefined);
  assert.equal(r.theme.name, 'Nordlicht');
  assert.equal(r.theme.id, 'own-nordlicht');
  for (const mode of ['dark', 'light']) {
    for (const n of core.TOKENS) {
      if (n === 'backdrop') continue;
      assert.equal(r.theme.modes[mode][n], t.modes[mode][n], `${mode} ${n}`);
    }
  }
  assert.equal(r.theme.modes.dark.backdrop, 'rgba(8, 9, 10, 0.85)');
  assert.equal(r.theme.modes.light.backdrop, 'rgba(28, 27, 26, 0.45)');
  assert.deepEqual(validateTheme(r.theme), [], 'what the link opens, the server accepts');
});

test('share link: umlauts and a solid backdrop survive', () => {
  const t = sample('Grün & Grau');
  t.modes.dark.backdrop = '#000000';
  const r = core.parseShare(core.shareHash(t));
  assert.equal(r.theme.name, 'Grün & Grau');
  assert.equal(r.theme.modes.dark.backdrop, '#000000');
});

test('share link: only themes without a problem get a link', () => {
  const t = sample();
  t.modes.light.ink = '#eeeeee';
  assert.equal(core.shareCode(t), null);
  assert.equal(core.shareCode(null), null);
});

function encode(arr) {
  return '#theme=1.' + Buffer.from(JSON.stringify(arr), 'utf8').toString('base64url');
}

test('share link: broken or tampered links are refused', () => {
  const t = sample();
  const good = core.shareHash(t);
  const payload = JSON.parse(Buffer.from(good.split('.')[1], 'base64url').toString('utf8'));
  // Format
  assert.equal(core.parseShare('').error, 'format');
  assert.equal(core.parseShare('#containers').error, 'format');
  assert.equal(core.parseShare('#theme=').error, 'format');
  assert.equal(core.parseShare('#theme=2.' + good.split('.')[1]).error, 'version');
  assert.equal(core.parseShare('#theme=1.***').error, 'format');
  assert.equal(core.parseShare('#theme=1.' + 'A'.repeat(3000)).error, 'format');
  assert.equal(core.parseShare(good.slice(0, -6)).error, 'format');
  assert.equal(core.parseShare(encode({ a: 1 })).error, 'format');
  assert.equal(core.parseShare(encode([payload[0], payload[1]])).error, 'format');
  // Andere Zeichen als Hex in den Farben (z. B. CSS einschleusen)
  const inj = payload[1].slice(0, -20) + ';}body{x:url(';
  assert.equal(core.parseShare(encode([payload[0], inj.padEnd(payload[1].length, '0').slice(0, payload[1].length), payload[2]])).error, 'format');
  // Name mit Markup
  assert.equal(core.parseShare(encode(['<img src=x>', payload[1], payload[2]])).error, 'invalid');
  assert.equal(core.parseShare(encode(['', payload[1], payload[2]])).error, 'invalid');
  // Gültiges Format, aber unlesbarer Text: Kontrast verletzt
  const darkInk = payload[1].slice(0, 7 * 6) + '101112' + payload[1].slice(8 * 6);
  const r = core.parseShare(encode([payload[0], darkInk, payload[2]]));
  assert.equal(r.error, 'invalid');
  assert.ok(r.errors.some((e) => /--ink auf/.test(e)));
});

function pixels(colors) {
  // colors: [[r,g,b,count], …]
  const out = [];
  for (const [r, g, b, n] of colors) for (let i = 0; i < n; i++) out.push(r, g, b, 255);
  return Uint8ClampedArray.from(out);
}

test('image palette: 3–5 distinct colours, vivid ones first', () => {
  const p = core.palette(pixels([[20, 20, 22, 900], [230, 120, 40, 120], [40, 120, 220, 80], [240, 240, 240, 300], [30, 160, 90, 60]]), 5);
  assert.ok(p.length >= 3 && p.length <= 5, `got ${p.length}`);
  p.forEach((h) => assert.match(h, /^#[0-9a-f]{6}$/));
  assert.equal(new Set(p).size, p.length);
  const orange = core.hexToRgb(p[0]);
  assert.ok(orange[0] > 200 && orange[2] < 80, `first should be the orange, got ${p[0]}`);
});

test('image palette: a flat image still gives three choices; transparent pixels ignored', () => {
  const flat = core.palette(pixels([[200, 50, 50, 400]]), 5);
  assert.equal(flat.length, 3);
  assert.equal(flat[0], '#c83232');
  const clear = Uint8ClampedArray.from([255, 0, 0, 0, 255, 0, 0, 10]);
  assert.deepEqual(core.palette(clear, 5), []);
});
