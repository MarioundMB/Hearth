'use strict';

// Entwicklermodus: nur damit lässt sich ein anderer Update-Branch wählen.

const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer } = require('./helpers/server');

test('Entwicklermodus', async (t) => {
  const srv = await startServer({ password: 'admin-pass-123' });
  t.after(() => srv.stop());

  await t.test('neu: aus, nur main', async () => {
    assert.equal(srv.readConfig().devMode, false);
    const s = await srv.request('GET', '/api/settings');
    assert.equal(s.body.devMode, false);
    assert.equal(s.body.updateBranch, 'main');
    const b = await srv.request('GET', '/api/updates/branches');
    assert.deepEqual(b.body.branches, ['main']);
  });

  await t.test('anderer Branch ohne Entwicklermodus: 403', async () => {
    const r = await srv.request('POST', '/api/settings', { updateBranch: 'beta' });
    assert.equal(r.status, 403, r.text);
    assert.equal(srv.readConfig().updateBranch || 'main', 'main');
    const ok = await srv.request('POST', '/api/settings', { updateBranch: 'main' });
    assert.equal(ok.status, 200, ok.text);
  });

  await t.test('einschalten braucht das richtige Passwort', async () => {
    const bad = await srv.request('POST', '/api/devmode', { on: true, password: 'falsch' });
    assert.equal(bad.status, 401);
    const none = await srv.request('POST', '/api/devmode', { on: true });
    assert.equal(none.status, 401);
    assert.equal(srv.readConfig().devMode, false);
    const r = await srv.request('POST', '/api/devmode', { on: true, password: 'admin-pass-123' });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.devMode, true);
    assert.equal((await srv.request('GET', '/api/settings')).body.devMode, true);
  });

  await t.test('mit Entwicklermodus: Branch wählbar, ausschalten setzt main', async () => {
    const r = await srv.request('POST', '/api/settings', { updateBranch: 'beta' });
    assert.equal(r.status, 200, r.text);
    assert.equal(srv.readConfig().updateBranch, 'beta');
    const off = await srv.request('POST', '/api/devmode', { on: false });
    assert.equal(off.status, 200);
    const cfg = srv.readConfig();
    assert.equal(cfg.devMode, false);
    assert.equal(cfg.updateBranch, 'main');
  });
});

test('Entwicklermodus: wer schon einen anderen Branch nutzt, behält ihn', async (t) => {
  const srv = await startServer({ config: { updateBranch: 'beta' } });
  t.after(() => srv.stop());
  const cfg = srv.readConfig();
  assert.equal(cfg.devMode, true);
  assert.equal(cfg.updateBranch, 'beta');
});
