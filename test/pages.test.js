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
