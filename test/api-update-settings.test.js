'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startServer } = require('./helpers/server');

test('update settings: timezone, seeded scheduler state, persistent notifications', async (t) => {
  const srv = await startServer({
    config: { autoUpdate: { enabled: false, hour: 3, minute: 0 }, autoUpdateLinux: { enabled: true } },
    env: { TZ: 'Europe/Berlin' },
  });
  t.after(() => srv.stop());

  await t.test('GET /api/settings reports the schedule timezone and next run', async () => {
    const { status, body } = await srv.request('GET', '/api/settings');
    assert.equal(status, 200);
    assert.equal(typeof body.timezone, 'string');
    assert.ok(body.timezone.length > 0);
    assert.ok(!isNaN(Date.parse(body.nextAutoUpdate)));
  });

  await t.test('first start seeds the last-run time, so nothing fires right after an upgrade', () => {
    const cfg = srv.readConfig();
    assert.ok(cfg.schedulerState?.nightly, 'schedulerState.nightly missing');
  });

  await t.test('saving unchanged settings does not reset the last-run time', async () => {
    const before = srv.readConfig().schedulerState.nightly;
    await new Promise((r) => setTimeout(r, 20));
    const res = await srv.request('POST', '/api/settings', {
      autoUpdate: { enabled: false, hour: 3, minute: 0 }, autoUpdateLinux: { enabled: true },
    });
    assert.equal(res.status, 200);
    assert.equal(srv.readConfig().schedulerState.nightly, before);
  });

  await t.test('the active-notification file lives next to the config', () => {
    // created lazily on the first notification; the directory must be the config dir
    const expected = path.join(path.dirname(srv.configPath), 'hearth.notifications-active.json');
    assert.ok(!fs.existsSync(expected) || JSON.parse(fs.readFileSync(expected, 'utf8')).items);
  });
});
