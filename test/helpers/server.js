'use strict';

// Starts a real `node server.js` against a throw-away config directory and
// returns a tiny HTTP client that is already logged in as admin. Docker is
// pointed at a socket that doesn't exist, nginx isn't installed — the
// server degrades gracefully, which is enough to test config/API logic.

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');

const ROOT = path.join(__dirname, '..', '..');

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
    srv.on('error', reject);
  });
}

async function startServer({ config = {}, env = {}, password = 'test-password-123' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-test-'));
  const configPath = path.join(dir, 'hearth.config.json');
  fs.writeFileSync(configPath, JSON.stringify({
    setupDone: true,
    users: [{ username: 'admin', password, role: 'admin' }],
    ...config,
  }, null, 2));

  const [port, httpPort, proxyPort] = [await freePort(), await freePort(), await freePort()];
  const proc = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port), GUEST_PORT: String(port),
      HTTP_PORT: String(httpPort), PROXY_PORT: String(proxyPort),
      CONFIG_PATH: configPath,
      NOTIF_ARCHIVE_PATH: path.join(dir, 'notif-archive.json'),
      DATA_DIR: dir,
      FILES_ROOT: path.join(dir, 'files'),
      DOCKER_SOCKET: path.join(dir, 'no-docker.sock'),
      HEARTH_NGINX_ROOT: path.join(dir, 'nginx'),
      HEARTH_NGINX_LOG_DIR: path.join(dir, 'nginx-log'),
      HEARTH_ACME_SH: path.join(dir, 'no-acme.sh'),
      HEARTH_ACME_WEBROOT: path.join(dir, 'acme-webroot'),
      // No nginx in tests: reloading always "works".
      HEARTH_NGINX_RELOAD: 'exit 0',
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  proc.stdout.on('data', (d) => { log += d; });
  proc.stderr.on('data', (d) => { log += d; });

  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`server did not start:\n${log}`)), 15000);
    const check = () => { if (/Admin panel/.test(log)) { clearTimeout(t); resolve(); } };
    proc.stdout.on('data', check);
    proc.on('exit', (code) => { clearTimeout(t); reject(new Error(`server exited (${code}):\n${log}`)); });
  });

  const base = `http://127.0.0.1:${port}`;
  let cookie = '';
  const jar = new Map();
  async function request(method, p, body, { raw = false } = {}) {
    const res = await fetch(base + p, {
      method,
      headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'manual',
    });
    // Cookie jar: the session cookie and the device cookie (login)
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';');
      const name = pair.split('=')[0];
      jar.set(name, pair);
    }
    cookie = [...jar.values()].join('; ');
    if (raw) return res;
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch (_) {}
    return { status: res.status, body: json, text };
  }

  const login = await request('POST', '/api/login', { username: 'admin', password });
  if (login.status !== 200) throw new Error(`login failed: ${login.status} ${login.text}\n${log}`);

  // multipart upload (FormData) with the session cookie
  async function upload(p, formData) {
    const res = await fetch(base + p, { method: 'POST', body: formData, headers: cookie ? { cookie } : {} });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch (_) {}
    return { status: res.status, body: json, text };
  }

  return {
    dir, configPath, base, request, upload,
    get log() { return log; },
    readConfig: () => JSON.parse(fs.readFileSync(configPath, 'utf8')),
    async stop() {
      if (proc.exitCode === null) {
        proc.kill();
        await new Promise((r) => proc.once('exit', r));
      }
    },
  };
}

module.exports = { startServer };
