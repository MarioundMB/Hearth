'use strict';

// Routen, die Geheimnisse liefern oder Admin-Vorgänge verfolgen, sind nur für
// Admins: ein Viewer bekommt 403, nicht den privaten VPN-Schlüssel.

const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer } = require('./helpers/server');

test('viewer gets 403 on admin-only routes', async (t) => {
  const srv = await startServer();
  t.after(() => srv.stop());
  const add = await srv.request('POST', '/api/users', { username: 'leser', password: 'leser-pass-123', role: 'viewer' });
  assert.equal(add.status, 200, add.text);
  await srv.request('POST', '/api/logout');
  const login = await srv.request('POST', '/api/login', { username: 'leser', password: 'leser-pass-123' });
  assert.equal(login.status, 200, login.text);
  const me = await srv.request('GET', '/api/me');
  assert.equal(me.body.role, 'viewer');

  for (const url of [
    '/api/vpn/peers/peer_handy/qr',
    '/api/vpn/peers/peer_handy/conf',
    '/api/system-updates/job/x',
    '/api/updates/hearth/stream',
    '/api/users',
  ]) {
    const r = await srv.request('GET', url);
    assert.equal(r.status, 403, `${url}: ${r.status} ${r.text.slice(0, 120)}`);
  }
});

test('stack export uses :presetId and still answers 404 for unknown presets', async (t) => {
  const srv = await startServer();
  t.after(() => srv.stop());
  const r = await srv.request('GET', '/api/stacks/gibt-es-nicht/export');
  assert.equal(r.status, 404, r.text);
});

test('Docker-Netze: Viewer darf nichts ändern', async (t) => {
  const srv = await startServer();
  t.after(() => srv.stop());
  await srv.request('POST', '/api/users', { username: 'leser', password: 'leser-pass-123', role: 'viewer' });
  await srv.request('POST', '/api/logout');
  await srv.request('POST', '/api/login', { username: 'leser', password: 'leser-pass-123' });
  for (const [m, url, body] of [
    ['POST', '/api/networks', { name: 'x' }],
    ['DELETE', '/api/networks/x'],
    ['POST', '/api/networks/prune'],
    ['POST', '/api/networks/x/connect', { container: 'c' }],
    ['POST', '/api/networks/x/disconnect', { container: 'c' }],
  ]) {
    const r = await srv.request(m, url, body);
    assert.equal(r.status, 403, `${m} ${url}: ${r.status} ${r.text.slice(0, 120)}`);
  }
  await srv.request('POST', '/api/logout');
  const anon = await srv.request('GET', '/api/networks');
  assert.equal(anon.status, 401);
});

test('Container anlegen: ungültiger Netzwerk-Modus gibt 400', async (t) => {
  const srv = await startServer();
  t.after(() => srv.stop());
  const r = await srv.request('POST', '/api/containers', { image: 'nginx', network: 'a b; rm' });
  assert.equal(r.status, 400, r.text);
  assert.match(r.body.error, /Netzwerk-Modus/);
});
