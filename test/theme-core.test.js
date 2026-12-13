'use strict';

// Farben und Kontrast für Themes (lib/theme-core.js), gemeinsam für Server und
// Theme-Editor. Was der Editor erzeugt, muss validateTheme() bestehen.

const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../lib/theme-core');
const { validateTheme, DEFAULT_THEME } = require('../lib/theme');

// kleiner, fester Zufall (wiederholbar)
function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; };
}
const randHex = (r) => core.rgbToHex([r() * 255, r() * 255, r() * 255]);

test('contrast follows WCAG 2 (black/white 21:1, same colour 1:1)', () => {
  assert.equal(Math.round(core.contrast('#000000', '#ffffff') * 10) / 10, 21);
  assert.equal(core.contrast('#777777', '#777777'), 1);
  // bekannter Wert: #767676 auf Weiß ist knapp 4,5:1
  assert.ok(core.contrast('#767676', '#ffffff') >= 4.5);
  assert.ok(core.contrast('#777777', '#ffffff') < 4.5);
  assert.equal(core.fmtRatio(4.49), '4,4');
});

test('hex helpers normalise and mix', () => {
  assert.equal(core.normHex('#ABC'), '#aabbcc');
  assert.equal(core.normHex('f0883e'), '#f0883e');
  assert.equal(core.normHex('red'), null);
  assert.equal(core.mix('#000000', '#ffffff', 0.5), '#808080');
  assert.equal(core.mix('#102030', '#ffffff', 0), '#102030');
});

test('server and editor check the same pairs', () => {
  const theme = require('../lib/theme');
  // validateTheme meldet genau die Paare, die problems() findet
  const bad = { ...core.DEFAULT_MODES.dark, faint: '#3a3d42', accent: '#202226' };
  const fromCore = core.problems(bad, 'dark').map((p) => `--${p.fg} auf --${p.bg}`);
  const fromServer = theme.validateTheme({ modes: { dark: bad, light: core.DEFAULT_MODES.light } })
    .map((e) => /^(--[a-z0-9-]+ auf --[a-z0-9-]+)/.exec(e)?.[1]).filter(Boolean);
  assert.deepEqual(fromServer.sort(), fromCore.sort());
  assert.ok(fromCore.includes('--accent auf --bg'));
});

test('the built-in theme passes', () => {
  for (const mode of core.MODE_NAMES) assert.deepEqual(core.problems(core.DEFAULT_MODES[mode], mode), []);
  assert.deepEqual(validateTheme(DEFAULT_THEME), []);
});

test('deriveSimple keeps the four base colours and reproduces Hearth closely', () => {
  for (const mode of core.MODE_NAMES) {
    const d = core.DEFAULT_MODES[mode];
    const out = core.deriveSimple({ bg: d.bg, ink: d.ink, accent: d.accent, border: d.border }, mode);
    for (const k of core.SIMPLE) assert.equal(out[k], d[k]);
    for (const k of core.TOKENS) assert.ok(out[k], k);
    assert.deepEqual(core.problems(out, mode), [], mode);
    // Grund-Abstufungen liegen nah am eingebauten Theme (je Kanal ±8)
    for (const k of ['surface', 'surface-hover', 'line', 'ink-2', 'muted']) {
      const a = core.hexToRgb(out[k]), b = core.hexToRgb(d[k]);
      assert.ok(a.every((v, i) => Math.abs(v - b[i]) <= 8), `${mode} ${k}: ${out[k]} vs ${d[k]}`);
    }
  }
});

test('fixToken reaches the minimum on every background of that colour', () => {
  const m = { ...core.DEFAULT_MODES.dark, muted: '#3b3e44' };
  assert.ok(core.problems(m, 'dark').some((p) => p.fg === 'muted'));
  m.muted = core.fixToken(m, 'dark', 'muted');
  assert.ok(!core.problems(m, 'dark').some((p) => p.fg === 'muted'), m.muted);
  // Akzent zu nah am hellen Grund: wird dunkler
  const l = { ...core.DEFAULT_MODES.light, accent: '#f5e6c8' };
  const fixed = core.fixToken(l, 'light', 'accent');
  assert.ok(core.contrast(fixed, l.bg) >= 3);
  assert.ok(core.luminance(fixed) < core.luminance('#f5e6c8'));
});

test('deriveOther gives the accent at least 3:1 and a usable mode', () => {
  for (const accent of ['#f0883e', '#ffe066', '#1a1a80', '#7ee787', '#ff00ff']) {
    const src = core.deriveSimple({ ...core.DEFAULT_MODES.dark, accent }, 'dark');
    const light = core.deriveOther(src, 'light');
    assert.ok(core.contrast(light.accent, light.bg) >= 3, accent);
    assert.deepEqual(core.problems(light, 'light'), [], accent);
    // Tönung: Grund bleibt nah am Standard
    assert.ok(core.contrast(light.bg, core.DEFAULT_MODES.light.bg) < 1.15);
    const dark = core.deriveOther(light, 'dark');
    assert.deepEqual(core.problems(dark, 'dark'), [], accent);
  }
});

test('whatever the editor builds after fixing passes validateTheme (random)', () => {
  const r = rng(42);
  for (let i = 0; i < 300; i++) {
    const modes = {};
    for (const mode of core.MODE_NAMES) {
      // Einfach-Modus mit zufälligen Grundfarben, danach „Beheben“ für alles
      const simple = core.deriveSimple({ bg: randHex(r), ink: randHex(r), accent: randHex(r), border: randHex(r) }, mode);
      modes[mode] = core.fixAll(simple, mode);
    }
    const names = ['Mein Theme', 'Wald & Wiese', 'Ünïcödé <b>', '   ', 'x'.repeat(90)];
    const theme = core.buildTheme(names[i % names.length], modes);
    const errs = validateTheme(theme);
    // Wenn fixAll ein Problem nicht lösen konnte (Flächen extrem
    // unterschiedlich), meldet es auch problems(); dann bleibt Veröffentlichen
    // im Editor aus. Sonst muss der Server es annehmen.
    const open = core.MODE_NAMES.flatMap((m) => core.problems(theme.modes[m], m));
    if (open.length === 0) assert.deepEqual(errs, [], JSON.stringify(theme));
    else assert.ok(errs.length > 0);
  }
});

test('fixAll solves typical themes completely', () => {
  const r = rng(7);
  let unsolved = 0;
  for (let i = 0; i < 200; i++) {
    const mode = i % 2 ? 'light' : 'dark';
    const base = mode === 'dark'
      ? { bg: core.mix('#000000', randHex(r), 0.15), ink: core.mix('#ffffff', randHex(r), 0.2), accent: randHex(r), border: core.mix('#303030', randHex(r), 0.2) }
      : { bg: core.mix('#ffffff', randHex(r), 0.08), ink: core.mix('#000000', randHex(r), 0.2), accent: randHex(r), border: core.mix('#dddddd', randHex(r), 0.2) };
    const out = core.fixAll(core.deriveSimple(base, mode), mode);
    if (core.problems(out, mode).length) unsolved++;
  }
  assert.equal(unsolved, 0);
});

test('names and ids are safe', () => {
  assert.equal(core.slug('Mein Theme'), 'own-mein-theme');
  assert.equal(core.slug('Grüße aus Köln!'), 'own-gruesse-aus-koeln');
  assert.equal(core.slug(''), 'own-theme');
  assert.match(core.slug('x'.repeat(200)), /^[a-z0-9][a-z0-9-]{0,40}$/);
  assert.equal(core.cleanName('  <script>Hallo</script>  '), 'scriptHallo/script');
  assert.equal(core.cleanName('a'.repeat(80)).length, 60);
  const t = core.buildTheme('Test', { dark: { bg: '#ABC' }, light: {} });
  assert.equal(t.modes.dark.bg, '#aabbcc');
  assert.equal(Object.keys(t.modes.light).length, core.TOKENS.length);
});

test('backdrop keeps the default opacity', () => {
  assert.equal(core.backdropHex('rgba(8, 9, 10, 0.85)'), '#08090a');
  assert.equal(core.backdropFrom('#102030', 'dark'), 'rgba(16, 32, 48, 0.85)');
  assert.equal(core.backdropFrom('#102030', 'light'), 'rgba(16, 32, 48, 0.45)');
});

test('submission link: GitHub issue form with all fields, CSS left out when too long', () => {
  const theme = require('../lib/theme');
  const t = core.buildTheme('Wald & Wiese', {});
  const r = core.submitUrl(t, { description: 'Grün, ruhig', author: '@octo-cat' });
  assert.ok(r.cssInUrl);
  const u = new URL(r.url);
  assert.equal(u.origin + u.pathname, 'https://github.com/MarioundMB/Hearth/issues/new');
  assert.equal(u.searchParams.get('template'), 'community-theme.yml');
  assert.equal(u.searchParams.get('theme-name'), 'Wald & Wiese');
  assert.equal(u.searchParams.get('title'), '[Community Theme] Wald & Wiese');
  assert.equal(u.searchParams.get('theme-description'), 'Grün, ruhig');
  assert.equal(u.searchParams.get('theme-author'), 'octo-cat');
  // genau das CSS, das der Server schreibt, und das die Action wieder liest
  assert.equal(u.searchParams.get('theme-css'), theme.themeToCss(t));
  const parsed = theme.parseThemeCss(u.searchParams.get('theme-css'));
  assert.deepEqual(validateTheme({ name: 'Wald', modes: parsed.modes }), []);
  assert.ok(r.url.length < core.MAX_URL);
  // ohne Autor kein leeres Feld
  assert.equal(new URL(core.submitUrl(t, { description: 'x' }).url).searchParams.has('theme-author'), false);
  // zu lang: CSS fehlt in der Adresse, kommt aber zurück
  const long = core.submitUrl(t, { description: 'x', maxUrl: 600 });
  assert.equal(long.cssInUrl, false);
  assert.equal(new URL(long.url).searchParams.has('theme-css'), false);
  assert.equal(long.css, theme.themeToCss(t));
});

test('GitHub user names', () => {
  for (const ok of ['octocat', 'octo-cat', 'a', 'A1-b2']) assert.match(ok, core.GH_USER_RE);
  for (const bad of ['-octo', 'octo-', 'oc--to', 'a'.repeat(40), 'octo cat', 'octo_cat']) assert.doesNotMatch(bad, core.GH_USER_RE);
});
