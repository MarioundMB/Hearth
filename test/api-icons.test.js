'use strict';

// App-Icons unter /icons/ brauchen keine Anmeldung (Login-Seite, Browserleiste,
// Home-Bildschirm). Alte Favicon-Adressen leiten auf die neuen um.

const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer } = require('./helpers/server');

test('icons are public, old favicon URLs redirect', async () => {
  const srv = await startServer();
  try {
    for (const [p, type] of [
      ['/icons/favicon.svg', /image\/svg\+xml/],
      ['/icons/favicon.ico', /image\/(x-icon|vnd\.microsoft\.icon)/],
      ['/icons/apple-touch-icon.png', /image\/png/],
      ['/icons/badge-96.png', /image\/png/],
    ]) {
      const res = await fetch(srv.base + p, { redirect: 'manual' });
      assert.equal(res.status, 200, p);
      assert.match(res.headers.get('content-type') || '', type, p);
    }
    for (const [p, to] of [['/favicon.ico', '/icons/favicon.ico'], ['/favicon.svg', '/icons/favicon.svg']]) {
      const res = await fetch(srv.base + p, { redirect: 'manual' });
      assert.equal(res.status, 301, p);
      assert.equal(res.headers.get('location'), to, p);
    }
  } finally {
    await srv.stop();
  }
});
