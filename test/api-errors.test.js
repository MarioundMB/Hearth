'use strict';

// Routen, die `res.status(400); throw new Error(…)` nutzen, antworten mit 400
// und der Meldung, nicht mit 500. Unerwartete Fehler bleiben 500.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startServer } = require('./helpers/server');

test('client errors come back as 400 with their message', async (t) => {
  const srv = await startServer();
  t.after(() => srv.stop());
  fs.mkdirSync(path.join(srv.dir, 'files', 'ordner'), { recursive: true });

  const cases = [
    ['POST', '/api/containers', {}, /Image ist erforderlich/],
    ['PUT', '/api/containers/abc', {}, /Image is required/],
    ['POST', '/api/images/pull', {}, /Image-Name erforderlich/],
    ['GET', '/api/files/content?path=ordner', undefined, /Ordner haben keinen Textinhalt/],
    ['PUT', '/api/files/content', { path: 'ordner', content: 'x' }, /Ordner können nicht beschrieben werden/],
    ['DELETE', '/api/files?path=/', undefined, /Wurzelverzeichnis/],
    ['POST', '/api/files/copy', { from: 'a.txt', toDir: '/' }, /identisch/],
  ];
  for (const [method, url, body, msg] of cases) {
    const r = await srv.request(method, url, body);
    assert.equal(r.status, 400, `${method} ${url}: ${r.text}`);
    assert.match(r.body.error, msg, `${method} ${url}`);
  }
  assert.ok(fs.existsSync(path.join(srv.dir, 'files', 'ordner')), 'root must not be deleted');
});

test('unexpected errors stay 500', async (t) => {
  const srv = await startServer();
  t.after(() => srv.stop());
  // Docker fehlt im Test: die Container-Liste scheitert unerwartet
  const r = await srv.request('GET', '/api/containers');
  assert.equal(r.status, 500, r.text);
  assert.ok(r.body.error);
});
