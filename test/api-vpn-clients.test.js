'use strict';

// M5: VPN client routes that answer without a WireGuard container (input
// checks, migration). Renaming and new keys against a real container are
// covered by hand, see the PR.

const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer } = require('./helpers/server');

test('VPN clients: migration and input checks', async (t) => {
  const srv = await startServer({});
  t.after(() => srv.stop());

  await t.test('an old config gets an empty name list', async () => {
    assert.deepEqual(srv.readConfig().vpnClients, {});
  });

  await t.test('names are checked before anything happens in the container', async () => {
    for (const name of ['', 'Größe', '-x', 'a'.repeat(33), 'tab_let']) {
      const r = await srv.request('PATCH', '/api/vpn/peers/peer_phone', { name });
      assert.equal(r.status, 400, `${name}: ${r.text}`);
    }
    const r = await srv.request('POST', '/api/vpn/peers', { name: 'nicht erlaubt!' });
    assert.equal(r.status, 400);
  });

  await t.test('only real client directories are accepted', async () => {
    for (const dir of ['server', 'peer_a;id', 'wg_confs', 'peer_']) {
      assert.equal((await srv.request('PATCH', `/api/vpn/peers/${encodeURIComponent(dir)}`, { name: 'ok' })).status, 404, dir);
      assert.equal((await srv.request('POST', `/api/vpn/peers/${encodeURIComponent(dir)}/rekey`)).status, 404, dir);
      assert.equal((await srv.request('GET', `/api/vpn/peers/${encodeURIComponent(dir)}`)).status, 404, dir);
      assert.equal((await srv.request('DELETE', `/api/vpn/peers/${encodeURIComponent(dir)}`)).status, 404, dir);
    }
  });

  await t.test('the overview list is empty without a VPN container', async () => {
    const r = await srv.request('GET', '/api/vpn/stale');
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, []);
  });
});
