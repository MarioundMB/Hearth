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
  // admin.js ruft renderNetTabs() beim ersten showView() auf
  assert.ok(html.indexOf('/js/mobile.js') > 0 && html.indexOf('/js/mobile.js') < html.indexOf('/js/admin.js'));
});

test('„Mehr“ und die unteren Reiter erreichen jede Seite der Seitenleiste', () => {
  const html = read('admin.html');
  const nav = html.slice(html.indexOf('id="nav"'), html.indexOf('class="side-foot"'));
  const pages = [...nav.matchAll(/data-view="([^"]+)"/g)].map((m) => m[1]);
  const more = [...read('js/mobile.js').matchAll(/group\('[^']+', \[([^\]]+)\]/g)].flatMap((m) => m[1].match(/[\w-]+/g));
  assert.ok(pages.length >= 11);
  assert.deepEqual(pages.filter((p) => !['overview', 'containers', ...more].includes(p)), []);
  assert.deepEqual(more.filter((p) => !pages.includes(p)), []);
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
