'use strict';

// Static checks on the pages in public/: they start in the right light/dark
// mode before any CSS loads (no flash) and load nothing from outside.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const PUB = path.join(__dirname, '..', 'public');
const pages = fs.readdirSync(PUB).filter((f) => f.endsWith('.html'));
const read = (f) => fs.readFileSync(path.join(PUB, f), 'utf8');
const { MODE_INIT } = require('../public/js/mode.js');
const { startServer } = require('./helpers/server');

test('every page sets the mode before its stylesheets', () => {
  assert.ok(pages.length >= 5);
  for (const f of pages) {
    const html = read(f);
    const init = html.indexOf(MODE_INIT);
    assert.ok(init > 0, `${f}: MODE_INIT missing (copy it from public/js/mode.js)`);
    const css = html.search(/<link[^>]+stylesheet|<style/);
    assert.ok(css === -1 || init < css, `${f}: MODE_INIT must come before CSS`);
  }
});

test('no fonts or styles from outside', () => {
  for (const f of [...pages.map(read), fs.readFileSync(path.join(PUB, 'css', 'style.css'), 'utf8')]) {
    assert.doesNotMatch(f, /fonts\.googleapis|fonts\.gstatic/);
  }
});

// Logo „Terminal im Kamin“ (public/icons/README.md): Kopfzeilen für Favicon,
// Apple-Icon und Browserleiste, das Zeichen inline mit Token-Farben, und vom
// alten Haus-Logo bleibt nichts übrig.
const HEAD_ICONS = [
  /<link rel="icon" href="\/icons\/favicon\.svg" type="image\/svg\+xml"/,
  /<link rel="icon" href="\/icons\/favicon\.ico" sizes="48x48"/,
  /<link rel="apple-touch-icon" href="\/icons\/apple-touch-icon\.png"/,
  /<meta name="theme-color" content="#0f1012" media="\(prefers-color-scheme: dark\)"/,
  /<meta name="theme-color" content="#f6f5f3" media="\(prefers-color-scheme: light\)"/,
];

test('every page links the new icons and both theme colors', () => {
  for (const f of pages) {
    const html = read(f);
    for (const re of HEAD_ICONS) assert.match(html, re, `${f}: ${re} missing`);
  }
});

test('the logo is inline with token colors, the old one is gone', () => {
  const withMark = ['admin.html', 'index.html', 'login.html', 'setup.html', 'setup-access.html', 'access-restricted.html'];
  for (const f of withMark) {
    const html = read(f);
    assert.match(html, /<svg class="logo-mark[^"]*" viewBox="0 0 48 48"/, `${f}: logo missing`);
    // Farben kommen aus dem CSS, nicht fest im Zeichen
    for (const m of html.match(/<svg class="logo-mark[\s\S]*?<\/svg>/g)) {
      assert.doesNotMatch(m, /(fill|stroke)="#/, `${f}: fixed colour in logo`);
    }
  }
  assert.equal((read('admin.html').match(/class="logo-mark/g) || []).length, 2, 'sidebar + mobile head');
  const css = fs.readFileSync(path.join(PUB, 'css', 'style.css'), 'utf8');
  assert.match(css, /\.logo-mark \.lm-ink \{[^}]*stroke: var\(--ink\)/);
  assert.match(css, /\.logo-mark \.lm-acc \{[^}]*stroke: var\(--accent\)/);
  assert.match(css, /\.logo-mark \.lm-flame \{[^}]*fill: var\(--accent\)/);
  for (const f of [...pages.map(read), css]) {
    assert.doesNotMatch(f, /M7 19V11\.5L13 7l6 4\.5V19h-4v-4\.5h-4V19z/);
    assert.doesNotMatch(f, /brand-mark|src="\/favicon\.svg"|href="\/favicon\.svg"/);
  }
  assert.ok(!fs.existsSync(path.join(PUB, 'favicon.svg')), 'old public/favicon.svg still there');
});

test('the theme editor gets the shared colour module before admin.js', () => {
  const html = read('admin.html');
  const core = html.indexOf('src="/js/theme-core.js"');
  const editor = html.indexOf('src="/js/theme-editor.js"');
  const admin = html.indexOf('src="/js/admin.js"');
  const publish = html.indexOf('src="/js/theme-publish.js"');
  assert.ok(core > 0 && core < editor && editor < publish && publish < admin, 'theme-core.js, theme-editor.js, theme-publish.js, admin.js');
  assert.match(html, /id="view-theme-editor"/);
});

test('script URLs change with every commit, not only with the version', async () => {
  const { version } = require('../package.json');
  const srv = await startServer({ env: { HEARTH_SHA: 'abcdef1234567890abcdef1234567890abcdef12' } });
  try {
    const page = await (await fetch(srv.base + '/login.html')).text();
    assert.ok(page.includes(`.js?v=${version}-abcdef1`), page.match(/[^"]*\?v=[^"]*/)?.[0]);
  } finally {
    await srv.stop();
  }
});
