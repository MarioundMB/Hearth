'use strict';

// On a fresh install there is no _default certificate yet. startNginx()
// runs while server.js is still loading and creates it — that used to throw
// "Cannot access 'IPV4_RE' before initialization", so nginx never started
// until the first proxy rule was saved.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startServer } = require('./helpers/server');

test('the default certificate is created at startup', async (t) => {
  // Any executable works as "nginx" here: it only has to exist. node exits
  // on the unknown -g flag, which Hearth just logs and retries.
  const srv = await startServer({ env: { HEARTH_NGINX_BIN: process.execPath } });
  t.after(() => srv.stop());
  const cert = path.join(srv.dir, 'nginx', 'hearth-certs', '_default', 'cert.pem');
  const end = Date.now() + 8000;
  while (!fs.existsSync(cert) && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
  assert.ok(fs.existsSync(cert), `no _default cert; log:\n${srv.log}`);
  assert.doesNotMatch(srv.log, /before initialization/);
});
