'use strict';

// Proxy hosts: choose the certificate when creating a host (existing
// wildcard/SAN, new from Let's Encrypt, upload, none). Before, every new
// host requested a fresh certificate and re-requesting deleted the working
// one first.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startServer } = require('./helpers/server');
const { writeFakeAcme } = require('./helpers/cloudflare');

const FIX = path.join(__dirname, 'fixtures', 'certs');
const pem = (n) => fs.readFileSync(path.join(FIX, `${n}.pem`), 'utf8');

const waitFor = async (fn, ms = 8000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 60)); }
  return null;
};

const rule = (id, domain, extra = {}) => ({
  id, domain, extraDomains: [], forwardScheme: 'http', forwardHost: '127.0.0.1', forwardPort: '8080',
  target: 'http://127.0.0.1:8080', locations: [], enabled: true, cfSync: false, cfDnsId: null,
  certType: 'self-signed', ...extra,
});

const newHost = (domain, cert) => ({ domain, forwardScheme: 'http', forwardHost: '127.0.0.1', forwardPort: '8080', ...(cert ? { cert } : {}) });

async function setup(config = {}) {
  const acmeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-acme-'));
  const acme = writeFakeAcme(acmeDir, { certPem: pem('san') });
  const srv = await startServer({ config, env: { HEARTH_ACME_SH: acme.script.replace(/\\/g, '/') } });
  const certsDir = path.join(srv.dir, 'nginx', 'hearth-certs');
  const confDir = path.join(srv.dir, 'nginx', 'hearth-proxy');
  const putCert = (ref, fixture) => {
    fs.mkdirSync(path.join(certsDir, ref), { recursive: true });
    fs.writeFileSync(path.join(certsDir, ref, 'cert.pem'), pem(fixture));
    fs.writeFileSync(path.join(certsDir, ref, 'key.pem'), 'KEY');
  };
  const conf = (id) => { try { return fs.readFileSync(path.join(confDir, `${id}.conf`), 'utf8'); } catch (_) { return null; } };
  const ruleById = (id) => (srv.readConfig().proxyRules || []).find((r) => r.id === id);
  const task = async (id) => (await srv.request('GET', '/api/tasks')).body.tasks.find((x) => x.id === id);
  return { srv, acme, certsDir, putCert, conf, ruleById, task, stop: () => srv.stop() };
}

test('certificate choice for proxy hosts', async (t) => {
  const env = await setup({ proxyRules: [rule('old1', 'a.example.com')] });
  t.after(env.stop);
  const { srv, acme, putCert, conf, ruleById, task } = env;
  putCert('wild.example.com', 'wildcard');
  putCert('ab.example.com', 'san');
  putCert('c.example.com', 'expired');

  await t.test('existing certificates that fit are suggested, wildcard first', async () => {
    const r = await srv.request('GET', '/api/certs/match?domains=seerr.example.com');
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.body.map((c) => c.ref), ['wild.example.com']);
    assert.ok(r.body[0].names.includes('*.example.com'));
    assert.ok(!('key' in r.body[0]) && !/BEGIN/.test(r.text), 'no PEM data leaves the server');
    const ab = await srv.request('GET', '/api/certs/match?domains=a.example.com,b.example.com');
    assert.deepEqual(ab.body.map((c) => c.ref), ['wild.example.com', 'ab.example.com']);
    const none = await srv.request('GET', '/api/certs/match?domains=x.other.org');
    assert.deepEqual(none.body, []);
  });

  await t.test('a new host can use the existing wildcard, nothing is requested', async () => {
    const before = acme.calls().length;
    const r = await srv.request('POST', '/api/proxy/rules', newHost('seerr.example.com', { mode: 'existing', ref: 'wild.example.com' }));
    assert.equal(r.status, 200, r.text);
    const saved = ruleById(r.body.id);
    assert.equal(saved.certType, 'shared');
    assert.equal(saved.certRef, 'wild.example.com');
    assert.match(conf(r.body.id), /hearth-certs[\\/]wild\.example\.com[\\/]cert\.pem/);
    assert.equal(acme.calls().length, before, "no Let's Encrypt request");
    assert.equal(r.body.taskId ?? null, null);
  });

  await t.test('an existing certificate that does not fit is refused', async () => {
    const r = await srv.request('POST', '/api/proxy/rules', newHost('photos.other.org', { mode: 'existing', ref: 'wild.example.com' }));
    assert.equal(r.status, 400, r.text);
    const bad = await srv.request('POST', '/api/proxy/rules', newHost('x.example.com', { mode: 'existing', ref: '../../etc' }));
    assert.equal(bad.status, 400);
  });

  await t.test('no HTTPS: plain HTTP host, no certificate', async () => {
    const r = await srv.request('POST', '/api/proxy/rules', newHost('lan.example.com', { mode: 'none' }));
    assert.equal(r.status, 200, r.text);
    const c = conf(r.body.id);
    assert.doesNotMatch(c, /ssl_certificate/);
    assert.match(c, /proxy_pass http:\/\/127\.0\.0\.1:8080/);
    assert.doesNotMatch(c, /return 301 https/);
    assert.equal(ruleById(r.body.id).certType, 'none');
  });

  await t.test("Let's Encrypt runs as a task; the host goes live when the certificate is there", async () => {
    acme.delay(600);
    const r = await srv.request('POST', '/api/proxy/rules', newHost('new.example.com', { mode: 'letsencrypt' }));
    assert.equal(r.status, 200, r.text);
    assert.ok(r.body.taskId, 'answers right away with a task id');
    assert.equal(ruleById(r.body.id).awaitingCert, true);
    assert.equal(conf(r.body.id), null, 'host stays off while the certificate is pending');
    const running = await task(r.body.taskId);
    assert.equal(running.state, 'running');
    assert.deepEqual(running.steps, ['cert', 'reload']);
    assert.equal(running.kind, 'cert');
    assert.equal(running.subject, 'new.example.com');
    acme.delay(0);
    const done = await waitFor(async () => { const x = await task(r.body.taskId); return x.state !== 'running' && x; });
    assert.equal(done.state, 'done', JSON.stringify(done));
    const saved = ruleById(r.body.id);
    assert.equal(saved.certType, 'letsencrypt');
    assert.ok(!saved.awaitingCert);
    assert.ok(!saved.certState);
    assert.match(conf(r.body.id), /ssl_certificate/);
  });

  await t.test('a failed certificate keeps the row red with reason, log and retry', async () => {
    acme.failIssue(true);
    const r = await srv.request('POST', '/api/proxy/rules', newHost('photos.example.com', { mode: 'letsencrypt' }));
    const failed = await waitFor(async () => { const x = await task(r.body.taskId); return x.state !== 'running' && x; });
    assert.equal(failed.state, 'failed');
    assert.match(failed.error, /NXDOMAIN/);
    const saved = ruleById(r.body.id);
    assert.equal(saved.certState, 'failed');
    assert.match(saved.certError, /NXDOMAIN/);
    assert.equal(saved.certTaskId, r.body.taskId);
    assert.equal(conf(r.body.id), null, 'host stays off');
    const counts = (await srv.request('GET', '/api/tasks')).body.counts;
    assert.ok(counts.failed >= 1);
    const log = await srv.request('GET', `/api/tasks/${r.body.taskId}/log`);
    assert.equal(log.status, 200);
    assert.ok(log.body.lines.some((l) => /Verifying/.test(l)), log.text);
    // the list carries the state for the row
    const listed = (await srv.request('GET', '/api/proxy/rules')).body.find((x) => x.id === r.body.id);
    assert.equal(listed.certState, 'failed');

    acme.failIssue(false);
    const retry = await srv.request('POST', `/api/proxy/rules/${r.body.id}/cert/retry`);
    assert.equal(retry.status, 200, retry.text);
    assert.ok(retry.body.taskId && retry.body.taskId !== r.body.taskId);
    const ok = await waitFor(async () => { const x = await task(retry.body.taskId); return x.state !== 'running' && x; });
    assert.equal(ok.state, 'done');
    assert.ok(!ruleById(r.body.id).certState);
    assert.match(conf(r.body.id), /ssl_certificate/);
    // the failed attempt is out of the way
    const all = (await srv.request('GET', '/api/tasks')).body.tasks.map((x) => x.id);
    assert.ok(!all.includes(r.body.taskId));
  });

  await t.test('a failed renewal keeps the old certificate', async () => {
    // old1 has a working certificate already
    putCert('a.example.com', 'wildcard');
    acme.failIssue(true);
    const r = await srv.request('POST', '/api/proxy/rules/old1/cert/letsencrypt');
    assert.notEqual(r.status, 200);
    assert.ok(fs.existsSync(path.join(env.certsDir, 'a.example.com', 'cert.pem')), 'certificate still there');
    assert.ok(conf('old1'), 'host still served');
    assert.ok(!ruleById('old1').awaitingCert);
    acme.failIssue(false);
  });

  await t.test('switching an existing host to a shared certificate', async () => {
    const r = await srv.request('POST', '/api/proxy/rules/old1/cert/use', { ref: 'wild.example.com' });
    assert.equal(r.status, 200, r.text);
    assert.equal(ruleById('old1').certType, 'shared');
    assert.match(conf('old1'), /wild\.example\.com[\\/]cert\.pem/);
  });

  await t.test('without a choice the API keeps the old behaviour (self-signed)', async () => {
    const r = await srv.request('POST', '/api/proxy/rules', newHost('plain.example.com'));
    assert.equal(r.status, 200, r.text);
    assert.equal(ruleById(r.body.id).certType, 'self-signed');
  });
});

// nginx >= 1.27.4 keeps certificates cached across reloads while a file's
// inode and mtime (seconds) stay the same. Overwriting cert.pem in place
// within the same second as the previous write made nginx keep serving the
// old certificate (seen in the Docker test: an uploaded wildcard right after
// the self-signed one). Certificate files must be replaced, not rewritten.
test('certificate files are replaced (new inode), not rewritten in place', async (t) => {
  const env = await setup({ proxyRules: [rule('i1', 'i.example.com')] });
  t.after(env.stop);
  env.putCert('i.example.com', 'selfsigned');
  const certFile = path.join(env.certsDir, 'i.example.com', 'cert.pem');
  const ino = () => fs.statSync(certFile).ino;
  const afterSelfSigned = ino();
  let r;
  // upload
  const fd = new FormData();
  fd.append('cert', new Blob([pem('wildcard')]), 'cert.pem');
  fd.append('key', new Blob(['KEY']), 'key.pem');
  r = await env.srv.upload('/api/proxy/rules/i1/cert/upload', fd);
  assert.equal(r.status, 200, r.text);
  const afterUpload = ino();
  assert.notEqual(afterUpload, afterSelfSigned, 'upload: new file');
  assert.match(fs.readFileSync(certFile, 'utf8'), /BEGIN CERTIFICATE/);
  // Let's Encrypt install
  r = await env.srv.request('POST', '/api/proxy/rules/i1/cert/letsencrypt');
  assert.equal(r.status, 200, r.text);
  assert.notEqual(ino(), afterUpload, "Let's Encrypt: new file");
  const leftovers = fs.readdirSync(path.dirname(certFile)).filter((f) => !['cert.pem', 'key.pem'].includes(f));
  assert.deepEqual(leftovers, [], 'no temp files left behind');
});

test('a certificate pending at shutdown is failed after the restart', async (t) => {
  const env = await setup({
    proxyRules: [rule('p1', 'p.example.com', { certType: 'letsencrypt', awaitingCert: true, certState: 'pending' })],
  });
  t.after(env.stop);
  const saved = await waitFor(async () => { const x = env.ruleById('p1'); return x.certState === 'failed' && x; });
  assert.ok(saved, JSON.stringify(env.ruleById('p1')));
  assert.match(saved.certError, /neu gestartet/);
  assert.equal(env.conf('p1'), null);
});
