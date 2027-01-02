'use strict';

// Fehlgeschlagene Downloads dürfen niemanden abmelden: 401 ist im Panel für
// abgelaufene Sitzungen reserviert.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { startServer } = require('./helpers/server');

function startRegistryDocker(socket) {
  const server = http.createServer((req, res) => {
    const url = decodeURIComponent(req.url);
    const send = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (!url.includes('/images/create')) return /\/(containers|images)\/json/.test(url) ? send(200, []) : send(404, { message: 'no such object' });
    if (url.includes('privat')) return send(401, { message: 'Head "https://ghcr.io/v2/x/privat/manifests/latest": unauthorized' });
    if (url.includes('limit')) { res.writeHead(200); return res.end('{"status":"Pulling"}\n{"errorDetail":{"message":"toomanyrequests: slow down"},"error":"toomanyrequests: slow down"}\n'); }
    if (url.includes('offline')) return send(500, { message: 'dial tcp: lookup registry-1.docker.io: no such host' });
    if (url.includes('gut')) { res.writeHead(200); return res.end('{"status":"Pulling"}\n{"status":"Done"}\n'); }
    return send(404, { message: 'manifest unknown' });
  });
  return new Promise((resolve) => server.listen(socket, () => resolve(server)));
}

test('fehlgeschlagener Download: nie 401, klare Meldung', { skip: process.platform === 'win32' }, async (t) => {
  const socket = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-pull-')), 'docker.sock');
  const docker = await startRegistryDocker(socket);
  const srv = await startServer({ env: { DOCKER_SOCKET: socket } });
  t.after(async () => { await srv.stop(); docker.closeAllConnections(); docker.close(); });

  for (const [image, status, text] of [['ghcr.io/x/privat', 400, /privat.*nicht laden.*Prüf den Namen/], ['fehlt', 404, /Tag gibt es nicht/], ['limit', 500, /Download-Limit/], ['offline', 400, /no such host/]]) {
    for (const [url, body] of [['/api/images/pull', { image }], ['/api/containers', { image, pull: true }]]) {
      const r = await srv.request('POST', url, body);
      assert.equal(r.status, status, `${url} ${image}: ${r.text}`);
      assert.match(r.body.error, text);
    }
  }
  assert.equal((await srv.request('POST', '/api/images/pull', { image: 'gut' })).status, 200);
  assert.equal((await srv.request('GET', '/api/me')).status, 200);
  await srv.request('POST', '/api/logout');
  const out = await srv.request('GET', '/api/containers');
  assert.deepEqual([out.status, out.body.error], [401, 'Not authenticated']);
});

test('api(): nur eine abgelaufene Sitzung führt zur Anmeldung', async () => {
  const code = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'common.js'), 'utf8');
  const call = async (error) => {
    const location = { pathname: '/admin', href: '/admin' };
    const ctx = vm.createContext({
      location, window: {}, document: { addEventListener() {}, getElementById: () => null, querySelectorAll: () => [] },
      fetch: async () => new Response(JSON.stringify({ error }), { status: 401, headers: { 'content-type': 'application/json' } }),
    });
    vm.runInContext(code.slice(code.indexOf('async function api('), code.indexOf('function toast(')), ctx);
    const message = await ctx.api('POST', '/x').then(() => '', (e) => e.message);
    return { href: location.href, message };
  };
  assert.deepEqual(await call('Not authenticated'), { href: '/login', message: 'Nicht angemeldet' });
  assert.deepEqual(await call('Falsches Passwort'), { href: '/admin', message: 'Falsches Passwort' });
});
