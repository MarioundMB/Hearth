'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer } = require('./helpers/server');

test('Linux update API (Issue #1)', async (t) => {
  // An existing setup from before v1.5.66: no excludeDocker yet.
  const srv = await startServer({ config: { autoUpdateLinux: { enabled: true } } });
  t.after(() => srv.stop());

  await t.test('migration: existing autoUpdateLinux gets excludeDocker = true', async () => {
    assert.deepEqual(srv.readConfig().autoUpdateLinux, { enabled: true, excludeDocker: true });
    const { body } = await srv.request('GET', '/api/settings');
    assert.equal(body.autoUpdateLinux.excludeDocker, true);
  });

  await t.test('excludeDocker can be switched off and stays off when the field is omitted', async () => {
    await srv.request('POST', '/api/settings', { autoUpdateLinux: { enabled: true, excludeDocker: false } });
    assert.equal(srv.readConfig().autoUpdateLinux.excludeDocker, false);
    await srv.request('POST', '/api/settings', { autoUpdateLinux: { enabled: false } });
    assert.deepEqual(srv.readConfig().autoUpdateLinux, { enabled: false, excludeDocker: false });
  });

  await t.test('repair is refused without apt (no host package manager here)', async () => {
    const r = await srv.request('POST', '/api/system-updates/repair');
    assert.equal(r.status, 400);
  });

  await t.test('check reports the missing package manager instead of crashing', async () => {
    const r = await srv.request('GET', '/api/system-updates/check');
    assert.equal(r.status, 200);
    assert.equal(r.body.pkgMgr, null);
    assert.ok('lastRun' in r.body);
  });

  await t.test('log endpoint answers with an error object when the helper cannot run', async () => {
    const r = await srv.request('GET', '/api/system-updates/log?kind=upgrade');
    assert.ok([200, 500].includes(r.status));
    assert.equal(r.body.unit, 'hearth-apt-upgrade');
  });

  await t.test('log endpoint only accepts known units', async () => {
    const r = await srv.request('GET', '/api/system-updates/log?kind=../../etc');
    assert.equal(r.body.unit, 'hearth-apt-upgrade');
  });
});
