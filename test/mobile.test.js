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

test('Einstellungen: jede Kategorie steht in genau einer benannten Gruppe', () => {
  const html = read('admin.html');
  const menu = html.slice(html.indexOf('id="s-overview"'), html.indexOf('class="settings-extra"'));
  const groups = menu.split('class="s-nav-group"').slice(1);
  assert.equal(groups.length, 4);
  const cats = groups.flatMap((g) => [...g.matchAll(/openSettingsCat\('(\w+)'\)/g)].map((m) => m[1]));
  assert.equal(new Set(cats).size, cats.length);
  const panels = [...html.matchAll(/id="s-cat-(\w+)"/g)].map((m) => m[1]);
  assert.deepEqual([...cats].sort(), panels.sort());
  const i18n = read('js/i18n.js');
  for (const g of groups) {
    const key = g.match(/data-i18n="(settings\.group\.\w+)"/)[1];
    assert.equal(i18n.split(`"${key}"`).length - 1, 9, key);
  }
});

test('Leiste unten bleibt stehen, Hintergrund scrollt hinter Dialogen nicht', () => {
  const css = read('css/motion.css');
  assert.match(css, /\.main \{ overflow-x: clip; \}/);
  assert.match(css, /html:has\(\.modal-backdrop\.open, \.qs-backdrop\.open\)[^{]*\{ overflow: hidden; \}/);
});

test('Dialoge werden nur über die Klasse open gezeigt, sonst bleiben sie durchsichtig', () => {
  const html = read('admin.html');
  const ids = [...html.matchAll(/class="modal-backdrop" id="([\w-]+)"/g)].map((m) => m[1]);
  assert.ok(ids.includes('modal-update-progress'));
  for (const f of fs.readdirSync(path.join(pub, 'js')).filter((n) => n.endsWith('.js'))) {
    const js = read(`js/${f}`);
    for (const id of ids) assert.ok(!js.includes(`getElementById('${id}').style.display`), `${f}: ${id}`);
  }
  for (const id of ['modal-update-progress', 'modal-terminal-login']) assert.ok(read('js/admin.js').includes(`openModal('${id}')`), id);
  assert.doesNotMatch(html, /class="modal-backdrop"[^>]*style="[^"]*display/);
});
