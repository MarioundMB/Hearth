'use strict';

// Nächster freier Port: Logik in lib/ports.js und GET /api/ports/next-free.

const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const ports = require('../lib/ports');
const { startServer } = require('./helpers/server');

test('container ports: running from the list, stopped from PortBindings, TCP only', () => {
  const running = ports.containerPorts({ Ports: [
    { PrivatePort: 80, PublicPort: 8080, Type: 'tcp' },
    { PrivatePort: 53, PublicPort: 5353, Type: 'udp' },
    { PrivatePort: 9000, Type: 'tcp' },
  ] }, null);
  assert.deepEqual([...running], [8080]);

  const stopped = ports.containerPorts({ Ports: [] }, { HostConfig: { PortBindings: {
    '80/tcp': [{ HostIp: '', HostPort: '8081' }],
    '443/tcp': [{ HostPort: '' }],
    '51820/udp': [{ HostPort: '51820' }],
    '9000/tcp': null,
  } } });
  assert.deepEqual([...stopped], [8081]);
});

test('used map: Hearth first, then containers with their state', () => {
  const used = ports.usedMap(
    [{ port: 4500, label: 'Hearth' }, { port: 'x' }],
    [{ name: 'web', running: true, ports: new Set([8080, 4500]) }, { name: 'old', running: false, ports: new Set([8081]) }],
  );
  assert.deepEqual(used.get(4500), { by: 'hearth', name: 'Hearth' });
  assert.deepEqual(used.get(8080), { by: 'container', name: 'web', running: true });
  assert.deepEqual(used.get(8081), { by: 'container', name: 'old', running: false });
  assert.equal(used.size, 3);
});

test('next free skips containers, Hearth and what the host already uses', async () => {
  const used = new Map([[8080, { by: 'container', name: 'web', running: true }], [8081, { by: 'hearth', name: 'Hearth' }]]);
  const busy = new Set([8082]);
  const r = await ports.nextFree(8080, used, { canBind: async (p) => !busy.has(p) });
  assert.equal(r.port, 8083);
  assert.equal(r.skippedCount, 3);
  assert.deepEqual(r.skipped.map((s) => [s.port, s.by]), [[8080, 'container'], [8081, 'hearth'], [8082, 'system']]);

  const direct = await ports.nextFree(9000, used, { canBind: async () => true });
  assert.equal(direct.port, 9000);
  assert.equal(direct.skippedCount, 0);

  const none = await ports.nextFree(65534, new Map(), { canBind: async () => false });
  assert.equal(none.port, null);
  assert.equal(none.skippedCount, 2);

  await assert.rejects(() => ports.nextFree(0, used), /port/);
  await assert.rejects(() => ports.nextFree(70000, used), /port/);
});

test('the probe bind sees a real listener', async (t) => {
  const srv = net.createServer();
  await new Promise((r) => srv.listen(0, '0.0.0.0', r));
  t.after(() => new Promise((r) => srv.close(r)));
  const p = srv.address().port;
  assert.equal(await ports.canBind(p), false);
  const r = await ports.nextFree(p, new Map());
  assert.ok(r.port > p);
  assert.equal(r.skipped[0].by, 'system');
});

test('GET /api/ports/next-free', async (t) => {
  const srv = await startServer();
  t.after(() => srv.stop());
  const hearthPort = Number(new URL(srv.base).port);

  await t.test('skips the port Hearth runs on (Docker missing is reported)', async () => {
    const r = await srv.request('GET', `/api/ports/next-free?from=${hearthPort}`);
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.from, hearthPort);
    assert.ok(r.body.port > hearthPort);
    assert.equal(r.body.skipped[0].port, hearthPort);
    assert.equal(r.body.skipped[0].by, 'hearth');
    assert.equal(r.body.docker, false);
  });

  await t.test('another program on the host counts as taken', async () => {
    const other = net.createServer();
    await new Promise((r) => other.listen(0, '0.0.0.0', r));
    const p = other.address().port;
    try {
      const r = await srv.request('GET', `/api/ports/next-free?from=${p}`);
      assert.equal(r.status, 200, r.text);
      assert.notEqual(r.body.port, p);
      assert.equal(r.body.skipped.find((s) => s.port === p).by, 'system');
    } finally { await new Promise((r) => other.close(r)); }
  });

  await t.test('without a start it begins at 8080, bad input is refused', async () => {
    const r = await srv.request('GET', '/api/ports/next-free');
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.from, 8080);
    assert.ok(r.body.port >= 8080);
    for (const bad of ['0', '65536', 'abc', '80.5', '-1']) {
      const b = await srv.request('GET', `/api/ports/next-free?from=${bad}`);
      assert.equal(b.status, 400, bad);
    }
  });

  await t.test('needs a login', async () => {
    const r = await fetch(`${srv.base}/api/ports/next-free`);
    assert.equal(r.status, 401);
  });
});
