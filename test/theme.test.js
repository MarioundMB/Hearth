'use strict';

// Themes always come with a light and a dark mode, and every text colour has
// to stay readable (4.5:1) in both. Before, a theme was free CSS for one look.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const theme = require('../lib/theme');

const clone = (o) => JSON.parse(JSON.stringify(o));

test('contrast ratio', () => {
  assert.equal(Math.round(theme.contrast('#000000', '#ffffff') * 10) / 10, 21);
  assert.equal(theme.contrast('#777', '#777'), 1);
});

test('the built-in Hearth theme passes its own rules', () => {
  assert.deepEqual(theme.validateTheme(theme.DEFAULT_THEME), []);
});

test('a theme with only one mode is rejected', () => {
  const t = clone(theme.DEFAULT_THEME);
  delete t.modes.light;
  const errs = theme.validateTheme(t);
  assert.ok(errs.some((e) => /hell/i.test(e)), errs.join('\n'));
});

test('missing tokens and unreadable text are rejected', () => {
  const t = clone(theme.DEFAULT_THEME);
  delete t.modes.dark.ink;
  t.modes.light.faint = '#d0d0d0';     // light grey on white
  const errs = theme.validateTheme(t);
  assert.ok(errs.some((e) => /ink/.test(e) && /dunkel/i.test(e)), errs.join('\n'));
  assert.ok(errs.some((e) => /faint/.test(e) && /4,5/.test(e)), errs.join('\n'));
});

test('colour values cannot smuggle markup or urls', () => {
  const t = clone(theme.DEFAULT_THEME);
  t.modes.dark.line = 'red;}</style><script>';
  t.modes.light.line = 'url(https://example.com/x)';
  const errs = theme.validateTheme(t);
  assert.equal(errs.filter((e) => /line/.test(e)).length, 2, errs.join('\n'));
});

test('theme CSS has one block per mode and nothing else', () => {
  const css = theme.themeToCss(theme.DEFAULT_THEME);
  assert.match(css, /:root\[data-mode="dark"\]\s*\{[^}]*--bg:\s*#0f1012/);
  assert.match(css, /:root\[data-mode="light"\]\s*\{[^}]*--bg:\s*#f6f5f3/);
  assert.equal((css.match(/\{/g) || []).length, 2);
});

test('CSS with both mode blocks can be read back as a theme', () => {
  const css = theme.themeToCss(theme.DEFAULT_THEME);
  const parsed = theme.parseThemeCss(css);
  assert.deepEqual(parsed.modes.dark, theme.DEFAULT_THEME.modes.dark);
  assert.deepEqual(parsed.modes.light, theme.DEFAULT_THEME.modes.light);
  // old one-mode CSS has no mode blocks
  assert.equal(theme.parseThemeCss(':root { --bg: #000; --text: #fff; }'), null);
});

test('every theme in the community catalog has both modes and passes', () => {
  const idx = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'community', 'themes', 'index.json'), 'utf8'));
  const withModes = idx.themes.filter((t) => t.modes);
  assert.ok(withModes.length >= 5, 'catalog themes were converted');
  for (const t of withModes) assert.deepEqual(theme.validateTheme(t), [], t.id);
});

test('style.css defines every token for both modes with the built-in values', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'style.css'), 'utf8');
  const parsed = theme.parseThemeCss(css);
  assert.ok(parsed, 'style.css has :root[data-mode] blocks');
  for (const mode of ['dark', 'light']) {
    for (const name of theme.TOKENS) {
      assert.equal(parsed.modes[mode][name], theme.DEFAULT_THEME.modes[mode][name], `${mode} --${name}`);
    }
  }
});
