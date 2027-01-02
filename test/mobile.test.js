'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const pub = path.join(__dirname, '..', 'public');
const read = (f) => fs.readFileSync(path.join(pub, f), 'utf8');

test('Handy-Ansicht: Dateien sind in der richtigen Reihenfolge eingebunden', () => {
  const html = read('admin.html');
  assert.ok(html.indexOf('/css/admin.css') < html.indexOf('/css/mobile.css'));
  assert.ok(html.indexOf('/css/mobile.css') < html.indexOf('/custom.css'));
  // admin.js ruft renderSubtabs() beim ersten showView() auf
  assert.ok(html.indexOf('/js/mobile.js') > 0 && html.indexOf('/js/mobile.js') < html.indexOf('/js/admin.js'));
});

test('jede Seite gehört zu genau einem Tab und ist am Handy erreichbar', () => {
  const html = read('admin.html');
  const admin = read('js/admin.js');
  const list = (src) => [...src.matchAll(/'([\w-]+)'/g)].map((m) => m[1]);
  const views = list(admin.match(/const VIEWS = \[([^\]]+)\]/)[1]);
  const block = admin.match(/const MOBILE_TABS = \{([\s\S]*?)\n\};/)[1];
  assert.deepEqual(list(block).sort(), [...views].sort());

  const tabIds = [...block.matchAll(/^\s+(\w+):/gm)].map((m) => m[1]);
  const buttons = [...html.matchAll(/data-mtab="(\w+)"/g)].map((m) => m[1]);
  assert.deepEqual(buttons, tabIds);

  // Was weder erste Seite eines Tabs noch Reiter ist, steht in der Liste unter den Einstellungen
  const nav = html.slice(html.indexOf('id="nav"'), html.indexOf('class="side-foot"'));
  const extra = html.slice(html.indexOf('class="settings-extra"'), html.indexOf('id="settings-content"'));
  const reach = ['overview', 'files', 'settings', 'containers', 'store', 'images', 'proxy', 'firewall', 'vpn', 'dns', 'networks', ...[...extra.matchAll(/data-view="([^"]+)"/g)].map((m) => m[1])];
  assert.deepEqual([...nav.matchAll(/data-view="([^"]+)"/g)].map((m) => m[1]).filter((v) => !reach.includes(v)), []);
});

test('mobile.css: kein :has() in :has(), das verwirft der Browser', () => {
  for (const m of read('css/mobile.css').matchAll(/:has\(/g)) {
    const css = read('css/mobile.css');
    let depth = 1; let i = m.index + 5;
    const start = i;
    while (depth && i < css.length) { if (css[i] === '(') depth++; if (css[i] === ')') depth--; i++; }
    assert.ok(!css.slice(start, i).includes(':has('), css.slice(m.index, i));
  }
});

test('motion.css: lädt zuletzt, lässt die Tabs unten fixiert und achtet „Bewegung reduzieren“', () => {
  const html = read('admin.html');
  const css = read('css/motion.css');
  assert.ok(html.indexOf('/css/mobile.css') < html.indexOf('/css/motion.css'));
  assert.ok(html.indexOf('/js/motion.js') > 0 && html.indexOf('/js/motion.js') < html.indexOf('/js/admin.js'));
  assert.doesNotMatch(css, /(^|\})\s*(\.mtabs|\.has-glide)\s*\{[^}]*position:\s*relative/m);
  assert.match(css, /prefers-reduced-motion: reduce/);
  assert.match(read('js/motion.js'), /prefers-reduced-motion: reduce/);
});
