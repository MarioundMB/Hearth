'use strict';
const test = require('node:test');
const assert = require('node:assert');
const net = require('../lib/networks');

const raw = (o) => ({
  Id: o.id || o.name, Name: o.name, Driver: o.driver || 'bridge', Scope: 'local',
  Internal: !!o.internal, Labels: o.labels || {}, Options: o.options || {},
  IPAM: { Config: o.subnet ? [{ Subnet: o.subnet, Gateway: o.gateway }] : [] },
  Containers: o.containers || {},
});

const ifaces = [{ name: 'eth0', address: '192.168.1.10', cidr: '192.168.1.0/24' }];

test('CIDR: parsen, enthalten, überschneiden', () => {
  assert.deepStrictEqual(net.parseCidr('10.1.2.3/24').base, '10.1.2.0');
  assert.strictEqual(net.parseCidr('10.1.2.3/33'), null);
  assert.strictEqual(net.parseCidr('300.1.2.3/24'), null);
  assert.ok(net.inCidr('10.1.2.200', '10.1.2.0/24'));
  assert.ok(!net.inCidr('10.1.3.1', '10.1.2.0/24'));
  assert.ok(net.overlaps('10.0.0.0/8', '10.20.0.0/16'));
  assert.ok(!net.overlaps('172.18.0.0/16', '172.19.0.0/16'));
  assert.strictEqual(net.maskBits('255.255.255.0'), 24);
  assert.strictEqual(net.maskBits('255.255.240.0'), 20);
});

test('hostInterfaces: nur echte IPv4-Karten', () => {
  const r = net.hostInterfaces({
    lo: [{ family: 'IPv4', address: '127.0.0.1', netmask: '255.0.0.0', internal: true }],
    eth0: [{ family: 'IPv4', address: '192.168.1.10', netmask: '255.255.255.0', cidr: '192.168.1.10/24' },
      { family: 'IPv6', address: 'fe80::1', netmask: 'ffff::' }],
    docker0: [{ family: 'IPv4', address: '172.17.0.1', netmask: '255.255.0.0' }],
    'br-abc': [{ family: 'IPv4', address: '172.18.0.1', netmask: '255.255.0.0' }],
    enp3s0: [{ family: 4, address: '10.0.0.5', netmask: '255.255.255.0' }],
  });
  assert.deepStrictEqual(r, [
    { name: 'eth0', address: '192.168.1.10', cidr: '192.168.1.0/24' },
    { name: 'enp3s0', address: '10.0.0.5', cidr: '10.0.0.0/24' },
  ]);
});

test('toModel: Herkunft, Mitglieder, Löschbarkeit', () => {
  const containers = [
    { Id: 'c1', Names: ['/jellyfin'], State: 'running', Labels: {} },
    { Id: 'c2', Names: ['/hearth'], State: 'running', Labels: { 'hearth.self': 'true' } },
  ];
  const bridge = net.toModel(raw({ name: 'bridge', subnet: '172.17.0.0/16' }), containers);
  assert.strictEqual(bridge.origin.kind, 'system');
  assert.strictEqual(bridge.canDelete, false);
  assert.strictEqual(bridge.fixedIp, false);
  assert.strictEqual(net.toModel(raw({ name: 'host', driver: 'host' })).canConnect, false);

  const media = net.toModel(raw({
    name: 'hearth-media', labels: { 'hearth.stack': 'media' }, subnet: '172.20.0.0/16',
    containers: { c1: { Name: 'jellyfin', IPv4Address: '172.20.0.2/16' }, c2: { Name: 'hearth', IPv4Address: '172.20.0.3/16' } },
  }), containers);
  assert.deepStrictEqual(media.origin, { kind: 'stack', stack: 'media' });
  assert.strictEqual(media.canDelete, false);
  assert.deepStrictEqual(media.containers.map((c) => [c.name, c.ipv4, c.self]),
    [['hearth', '172.20.0.3', true], ['jellyfin', '172.20.0.2', false]]);

  assert.strictEqual(net.toModel(raw({ name: 'x_default', labels: { 'com.docker.compose.project': 'x' } })).origin.kind, 'compose');
  assert.strictEqual(net.toModel(raw({ name: 'mine', labels: { 'hearth.network': 'true' } })).origin.kind, 'hearth');
  const empty = net.toModel(raw({ name: 'leer' }));
  assert.strictEqual(empty.origin.kind, 'other');
  assert.strictEqual(empty.canDelete, true);
  const emptyStack = net.toModel(raw({ name: 'hearth-alt', labels: { 'hearth.stack': 'alt' } }));
  const emptyCompose = net.toModel(raw({ name: 'p_default', labels: { 'com.docker.compose.project': 'p' } }));
  assert.strictEqual(emptyStack.canDelete, true);
  assert.deepStrictEqual(net.unused([bridge, media, empty, emptyStack, emptyCompose]).map((n) => n.name), ['leer']);
});

test('planCreate: Bridge mit und ohne Subnetz', () => {
  const o = net.planCreate({ name: 'apps' });
  assert.strictEqual(o.Driver, 'bridge');
  assert.deepStrictEqual(o.IPAM.Config, []);
  assert.strictEqual(o.Labels['hearth.network'], 'true');
  assert.strictEqual(o.Internal, false);

  const p = net.planCreate({ name: 'db', subnet: '10.30.0.7/24', gateway: '10.30.0.1', internal: true }, { ifaces });
  assert.deepStrictEqual(p.IPAM.Config, [{ Subnet: '10.30.0.0/24', Gateway: '10.30.0.1' }]);
  assert.strictEqual(p.Internal, true);
});

test('planCreate: lehnt Unsinn ab', () => {
  const existing = [net.toModel(raw({ name: 'hearth-media', subnet: '172.20.0.0/16' }))];
  const code = (fn) => { try { fn(); } catch (e) { return e.statusCode; } return 0; };
  assert.strictEqual(code(() => net.planCreate({ name: '' })), 400);
  assert.strictEqual(code(() => net.planCreate({ name: '-x' })), 400);
  assert.strictEqual(code(() => net.planCreate({ name: 'a b' })), 400);
  assert.strictEqual(code(() => net.planCreate({ name: 'hearth-media' }, { existing })), 409);
  assert.strictEqual(code(() => net.planCreate({ name: 'n', subnet: 'zehn' })), 400);
  assert.strictEqual(code(() => net.planCreate({ name: 'n', subnet: '10.0.0.0/30' })), 400);
  assert.strictEqual(code(() => net.planCreate({ name: 'n', gateway: '10.0.0.1' })), 400);
  assert.strictEqual(code(() => net.planCreate({ name: 'n', subnet: '10.0.0.0/24', gateway: '10.0.1.1' })), 400);
  assert.strictEqual(code(() => net.planCreate({ name: 'n', subnet: '172.20.5.0/24' }, { existing })), 409);
  assert.strictEqual(code(() => net.planCreate({ name: 'n', subnet: '192.168.0.0/16' }, { ifaces })), 409);
  assert.strictEqual(code(() => net.planCreate({ name: 'n', subnet: '10.0.0.0/24', ipRange: '10.0.1.0/28' })), 400);
});

test('planCreate: Macvlan an der Netzwerkkarte', () => {
  const o = net.planCreate({ name: 'lan', driver: 'macvlan', parent: 'eth0', gateway: '192.168.1.1', ipRange: '192.168.1.192/27' }, { ifaces });
  assert.strictEqual(o.Driver, 'macvlan');
  assert.deepStrictEqual(o.Options, { parent: 'eth0' });
  assert.deepStrictEqual(o.IPAM.Config, [{ Subnet: '192.168.1.0/24', Gateway: '192.168.1.1', IPRange: '192.168.1.192/27' }]);
  assert.strictEqual(o.Internal, false);

  const code = (fn) => { try { fn(); } catch (e) { return e.statusCode; } return 0; };
  assert.strictEqual(code(() => net.planCreate({ name: 'lan', driver: 'macvlan', parent: 'wlan9', gateway: '192.168.1.1' }, { ifaces })), 400);
  assert.strictEqual(code(() => net.planCreate({ name: 'lan', driver: 'macvlan', parent: 'eth0' }, { ifaces })), 400);
  assert.strictEqual(code(() => net.planCreate({ name: 'lan', driver: 'macvlan', parent: 'eth0', subnet: '10.0.0.0/24', gateway: '10.0.0.1' }, { ifaces })), 400);
  assert.strictEqual(code(() => net.planCreate({ name: 'lan', driver: 'macvlan', parent: 'eth0', gateway: '192.168.1.1', ipRange: '192.168.1.0/30' }, { ifaces })), 400);
  const existing = [net.toModel(raw({ name: 'lan1', driver: 'macvlan', options: { parent: 'eth0' }, subnet: '192.168.1.0/24' }))];
  assert.strictEqual(code(() => net.planCreate({ name: 'lan2', driver: 'macvlan', parent: 'eth0', gateway: '192.168.1.1' }, { ifaces, existing })), 409);
});

test('planConnect und Trennen', () => {
  const containers = [{ Id: 'c2', Names: ['/hearth'], Labels: { 'hearth.self': 'true' } }];
  const n = net.toModel(raw({
    name: 'apps', subnet: '10.40.0.0/24', gateway: '10.40.0.1',
    containers: { c1: { Name: 'a', IPv4Address: '10.40.0.2/24' }, c2: { Name: 'hearth', IPv4Address: '10.40.0.3/24' } },
  }), containers);
  const ctr = (id, mode = 'bridge') => ({ Id: id, name: id, HostConfig: { NetworkMode: mode } });
  const code = (fn) => { try { fn(); } catch (e) { return e.statusCode; } return 0; };

  assert.deepStrictEqual(net.planConnect(n, ctr('c9'), {}), {});
  assert.deepStrictEqual(net.planConnect(n, ctr('c9'), { alias: 'db', ip: '10.40.0.50' }),
    { Aliases: ['db'], IPAMConfig: { IPv4Address: '10.40.0.50' } });
  assert.strictEqual(code(() => net.planConnect(n, ctr('c1'), {})), 409);
  assert.strictEqual(code(() => net.planConnect(n, ctr('c9', 'host'), {})), 409);
  assert.strictEqual(code(() => net.planConnect(n, ctr('c9', 'container:abc'), {})), 409);
  assert.strictEqual(code(() => net.planConnect(n, null, {})), 404);
  assert.strictEqual(code(() => net.planConnect(n, ctr('c9'), { alias: 'a b' })), 400);
  assert.strictEqual(code(() => net.planConnect(n, ctr('c9'), { ip: '10.41.0.5' })), 400);
  assert.strictEqual(code(() => net.planConnect(n, ctr('c9'), { ip: '10.40.0.1' })), 400);
  assert.strictEqual(code(() => net.planConnect(n, ctr('c9'), { ip: '10.40.0.255' })), 400);
  assert.strictEqual(code(() => net.planConnect(n, ctr('c9'), { ip: '10.40.0.2' })), 409);

  const bridge = net.toModel(raw({ name: 'bridge', subnet: '172.17.0.0/16' }));
  assert.strictEqual(code(() => net.planConnect(bridge, ctr('c9'), { ip: '172.17.0.9' })), 400);

  assert.strictEqual(net.assertDisconnectable(n, 'c1').name, 'a');
  assert.strictEqual(net.assertDisconnectable(n, 'a').id, 'c1');
  assert.strictEqual(code(() => net.assertDisconnectable(n, 'c2')), 403);
  assert.strictEqual(code(() => net.assertDisconnectable(n, 'zz')), 404);
  assert.strictEqual(code(() => net.assertDeletable(n)), 409);
  assert.strictEqual(code(() => net.assertDeletable(bridge)), 403);
  assert.strictEqual(code(() => net.assertDeletable(null)), 404);
});

test('candidates: ohne Hearth, ohne host/none/container:', () => {
  const r = net.candidates([
    { Id: '1', Names: ['/b'], State: 'running', HostConfig: { NetworkMode: 'bridge' }, Labels: {} },
    { Id: '2', Names: ['/a'], State: 'exited', HostConfig: { NetworkMode: 'hearth-media' }, Labels: {} },
    { Id: '3', Names: ['/h'], HostConfig: { NetworkMode: 'host' }, Labels: {} },
    { Id: '4', Names: ['/v'], HostConfig: { NetworkMode: 'container:x' }, Labels: {} },
    { Id: '5', Names: ['/hearth'], HostConfig: { NetworkMode: 'bridge' }, Labels: { 'hearth.self': 'true' } },
  ]);
  assert.deepStrictEqual(r, [{ id: '2', name: 'a', state: 'exited' }, { id: '1', name: 'b', state: 'running' }]);
});

test('toModel: gestoppte Container zählen mit', () => {
  const n = net.toModel(raw({ id: 'N1', name: 'apps', subnet: '10.40.0.0/24', containers: { c1: { Name: 'a', IPv4Address: '10.40.0.2/24' } } }), [
    { Id: 'c1', Names: ['/a'], State: 'running', Labels: {}, NetworkSettings: { Networks: { apps: { NetworkID: 'N1', IPAddress: '10.40.0.2' } } } },
    { Id: 'c2', Names: ['/b'], State: 'exited', Labels: {}, NetworkSettings: { Networks: { apps: { NetworkID: 'N1', IPAddress: '', IPAMConfig: { IPv4Address: '10.40.0.9' } } } } },
    { Id: 'c3', Names: ['/c'], State: 'exited', Labels: {}, NetworkSettings: { Networks: { other: { NetworkID: 'N2' } } } },
  ]);
  assert.deepStrictEqual(n.containers.map((c) => [c.name, c.state, c.ipv4]), [['a', 'running', '10.40.0.2'], ['b', 'exited', '10.40.0.9']]);
  assert.strictEqual(n.canDelete, false);
  assert.throws(() => net.planConnect(n, { Id: 'c2', name: 'b', HostConfig: { NetworkMode: 'bridge' } }, {}), /schon/);
  assert.throws(() => net.planConnect(n, { Id: 'c9', name: 'z', HostConfig: { NetworkMode: 'bridge' } }, { ip: '10.40.0.9' }), /hat schon/);
});

test('extraEndpoints: weitere Netze mit Alias und IP nach dem Neu-Erstellen', () => {
  const nets = {
    bridge: { Aliases: null },
    apps: { Aliases: ['web', 'abcdef123456'], IPAMConfig: { IPv4Address: '10.77.0.50' } },
    'hearth-media': { Aliases: ['jellyfin'] },
    db: { Aliases: null, IPAMConfig: null },
  };
  const id = 'abcdef1234567890';
  // Update: Haupt-Netz bleibt bridge
  assert.deepStrictEqual(net.extraEndpoints(nets, { oldPrimary: 'bridge', newPrimary: 'bridge', oldId: id }), [
    { name: 'apps', EndpointConfig: { Aliases: ['web'], IPAMConfig: { IPv4Address: '10.77.0.50' } } },
    { name: 'hearth-media', EndpointConfig: { Aliases: ['jellyfin'] } },
    { name: 'db', EndpointConfig: {} },
  ]);
  // Editor: von bridge nach apps gewechselt → bridge und apps nicht nochmal
  assert.deepStrictEqual(net.extraEndpoints(nets, { oldPrimary: 'bridge', newPrimary: 'apps', oldId: id }).map((e) => e.name), ['hearth-media', 'db']);
  assert.deepStrictEqual(net.extraEndpoints(nets, { oldPrimary: 'bridge', newPrimary: 'host' }), []);
  assert.deepStrictEqual(net.extraEndpoints(nets, { newPrimary: 'container:vpn' }), []);
  assert.deepStrictEqual(net.extraEndpoints(null, { newPrimary: 'bridge' }), []);
});

test('networkMode: Modus beim Anlegen und Bearbeiten', () => {
  assert.strictEqual(net.networkMode(''), 'bridge');
  assert.strictEqual(net.networkMode(undefined), 'bridge');
  for (const v of ['bridge', 'host', 'none', 'hst-apps', 'my_net.1', 'container:gluetun']) assert.strictEqual(net.networkMode(v), v);
  for (const v of ['a b', '-x', 'container:', 'container:a b', 'x;rm', '../x']) assert.throws(() => net.networkMode(v), (e) => e.statusCode === 400, v);
  // „default“ ist bei älteren Containern das Haupt-Netz bridge
  assert.deepStrictEqual(net.extraEndpoints({ bridge: {}, apps: {} }, { oldPrimary: 'default', newPrimary: 'apps' }), []);
});
