'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const L = require('../lib/stacks');
const { validateStackDefinition } = require('../lib/community-validation');

// Die mitgelieferten Stacks stehen in server.js; ohne Server laden.
function builtinStacks() {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const a = src.indexOf('const _GRAFANA_DATASOURCE');
  const b = src.indexOf('function _matchService(');
  // eslint-disable-next-line no-new-func
  return new Function('stacksLib', `${src.slice(a, b)}; return STACK_PRESETS;`)(L);
}
const BUILTIN = builtinStacks();
const COMMUNITY = require('../community/stacks/index.json').stacks;
const I18N_DE = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'i18n.js'), 'utf8');

test('newSecret: Länge, nur A–Z a–z 0–9, verschieden', () => {
  const a = L.newSecret(), b = L.newSecret();
  assert.equal(a.length, 32);
  assert.match(a, /^[A-Za-z0-9]{32}$/);
  assert.notEqual(a, b);
});

test('ensureSecrets: vorhandene bleiben, fehlende kommen dazu', () => {
  let n = 0;
  const gen = () => `neu${++n}`;
  const r = L.ensureSecrets({ db: 'alt' }, ['db', 'admin'], gen);
  assert.deepEqual(r, { secrets: { db: 'alt', admin: 'neu1' }, changed: true });
  assert.equal(L.ensureSecrets({ db: 'x' }, ['db'], gen).changed, false);
});

test('containerSpec: Stack-Netz mit Alias, Passwörter, Ports, init, cmd, pid', () => {
  const preset = { id: 'demo', paths: { config: { default: '/opt/demo' } } };
  const service = {
    key: 'app', image: 'demo/app',
    ports: [{ host: '8080', container: '80' }, { host: '53', container: '53', proto: 'udp' }],
    volumes: [{ host: '{config}/app', container: '/data' }, { host: 'named-vol', container: '/cache' }, { host: '/', container: '/rootfs', extra: ':ro' }],
    env: [{ key: 'DB_PASSWORD', value: '{secret:db}' }, { key: 'X', value: 'y' }],
    cmd: ['--pass={secret:db}'],
    extra: { init: true, extraHosts: ['host.docker.internal:host-gateway'], shmSize: 134217728, user: '1000:1000' },
  };
  const s = L.containerSpec({ preset, service, pathVars: {}, secrets: { db: 'geheim' }, ports: [{ host: '8081', container: '80' }, { host: '53', container: '53', proto: 'udp' }], network: 'hearth-demo' });
  assert.equal(s.name, 'app');
  assert.deepEqual(s.Env, ['DB_PASSWORD=geheim', 'X=y']);
  assert.deepEqual(s.Cmd, ['--pass=geheim']);
  assert.equal(s.User, '1000:1000');
  assert.deepEqual(s.HostConfig.PortBindings, { '80/tcp': [{ HostIp: '', HostPort: '8081' }], '53/udp': [{ HostIp: '', HostPort: '53' }] });
  assert.deepEqual(s.HostConfig.Binds, ['/opt/demo/app:/data', 'named-vol:/cache', '/:/rootfs:ro']);
  assert.equal(s.HostConfig.NetworkMode, 'hearth-demo');
  assert.deepEqual(s.NetworkingConfig, { EndpointsConfig: { 'hearth-demo': { Aliases: ['app'] } } });
  assert.equal(s.HostConfig.Init, true);
  assert.deepEqual(s.HostConfig.ExtraHosts, ['host.docker.internal:host-gateway']);
  assert.equal(s.HostConfig.ShmSize, 134217728);
  assert.deepEqual(s.Labels, { 'hearth.stack': 'demo', 'hearth.stack.service': 'app' });
});

test('containerSpec: Host-Netz ohne Portfreigaben und ohne Stack-Netz', () => {
  const s = L.containerSpec({
    preset: { id: 'm', paths: {} },
    service: { key: 'ne', image: 'x', ports: [{ host: '9100', container: '9100' }], extra: { network: 'host', pid: 'host' } },
    pathVars: {}, secrets: {}, network: 'hearth-m',
  });
  assert.equal(s.HostConfig.NetworkMode, 'host');
  assert.deepEqual(s.HostConfig.PortBindings, {});
  assert.equal(s.HostConfig.PidMode, 'host');
  assert.equal(s.NetworkingConfig, undefined);
});

test('containerSpec: unsichere Pfade werden abgelehnt', () => {
  for (const bad of ['/opt/../etc', 'relativ/pfad', "/opt/a'b", '/opt/$(x)', '/opt/a:b']) {
    assert.throws(() => L.containerSpec({
      preset: { id: 'x', paths: { config: { default: bad } } },
      service: { key: 'a', image: 'x', volumes: [{ host: '{config}', container: '/c' }] },
      pathVars: {}, secrets: {},
    }), /Ungültiger Pfad/, bad);
  }
});

test('installOrder: Datenbank, Redis, MQTT vor der App; Datenbankname zählt nicht', () => {
  const services = [
    { key: 'app', env: [{ key: 'MYSQL_HOST', value: 'app-db' }, { key: 'REDIS_HOST', value: 'app-redis' }] },
    { key: 'app-db', env: [{ key: 'MYSQL_DATABASE', value: 'app' }] },
    { key: 'app-redis', env: [] },
    { key: 'extra', env: [{ key: 'MQTT_SERVER', value: 'mqtt://broker:1883' }] },
    { key: 'broker', env: [] },
  ];
  assert.deepEqual(L.installOrder(services), ['app-db', 'app-redis', 'broker', 'app', 'extra']);
});

test('prepareScript: Ordner nur wenn neu/leer, Dateien nur wenn fehlend, sicher gequotet', () => {
  const plan = L.preparePlan({
    prepare: {
      dirs: [{ path: '{config}/g', owner: '472:0' }],
      files: [{ path: '{config}/p/mein ordner.yml', content: 'a: 1\n', mode: '600', owner: '1:1' }, { path: '{config}/f', content: ({ secrets }) => `pw=${secrets.x}` }],
    },
  }, { pathVars: { config: '/opt/s' }, presetPaths: {}, secrets: { x: 'abc' } });
  assert.deepEqual(plan.dirs, [{ path: '/opt/s/g', owner: '472:0' }]);
  assert.equal(plan.files[1].content, 'pw=abc');
  const sh = L.prepareScript(plan);
  assert.match(sh, /if \[ ! -d '\/host\/opt\/s\/g' \] \|\| \[ -z "\$\(ls -A '\/host\/opt\/s\/g' 2>\/dev\/null\)" \]; then mkdir -p '\/host\/opt\/s\/g' && chown 472:0 '\/host\/opt\/s\/g'; fi/);
  assert.match(sh, /'\/host\/opt\/s\/p\/mein ordner\.yml'/);
  assert.match(sh, new RegExp(`printf '%s' '${Buffer.from('a: 1\n').toString('base64')}' \\| base64 -d`));
  assert.match(sh, /chmod 600 .* && chown 1:1/);
  assert.ok(!sh.includes('pw=abc'), 'Inhalte nur base64 im Skript');
});

test('mosquittoPasswd: Format von mosquitto_passwd (PBKDF2-SHA512, 101 Runden)', () => {
  const salt = Buffer.alloc(12, 7);
  const line = L.mosquittoPasswd('hearth', 'geheim', salt);
  const [user, rest] = line.trim().split(':');
  assert.equal(user, 'hearth');
  const [, alg, iter, s64, h64] = rest.split('$');
  assert.equal(alg, '7');
  assert.equal(iter, '101');
  assert.equal(s64, salt.toString('base64'));
  assert.equal(h64, crypto.pbkdf2Sync('geheim', salt, 101, 64, 'sha512').toString('base64'));
});

test('redactSecrets: alle Stack-Passwörter verschwinden aus Texten', () => {
  const out = L.redactSecrets('fehler mit Passwort1234 und Zweites5678', { a: { db: 'Passwort1234' }, b: { x: 'Zweites5678', kurz: 'ab' } });
  assert.equal(out, 'fehler mit •••• und ••••');
});

test('Validierung: pid host und prepare nur für mitgelieferte Stacks', () => {
  const base = { id: 'x', name: 'X', services: [{ key: 'a', name: 'A', image: 'i' }] };
  const withSvc = (svc) => ({ ...base, services: [{ ...base.services[0], ...svc }] });
  assert.deepEqual(validateStackDefinition(base), []);
  assert.match(validateStackDefinition(withSvc({ extra: { pid: 'host' } }))[0], /pid/);
  assert.match(validateStackDefinition(withSvc({ prepare: { dirs: [] } }))[0], /prepare/);
  assert.match(validateStackDefinition(withSvc({ firewall: [{ port: '22' }] }))[0], /firewall/);
  assert.match(validateStackDefinition(withSvc({ cmd: 'kein array' }))[0], /cmd/);
  assert.deepEqual(validateStackDefinition(withSvc({ cmd: ['--a'], extra: { init: true, shmSize: 1 } })), []);
});

// ── Alle vorhandenen Stacks ────────────────────────────────────────────────

for (const stack of [...BUILTIN, ...COMMUNITY]) {
  test(`Stack „${stack.id}“: baut für jeden Dienst gültige Container-Optionen`, () => {
    const keys = stack.services.map((s) => s.key);
    assert.equal(new Set(keys).size, keys.length, 'Schlüssel eindeutig');
    for (const svc of stack.services) {
      const names = L.secretNames(svc);
      const { secrets } = L.ensureSecrets({}, names);
      const spec = L.containerSpec({ preset: stack, service: svc, pathVars: {}, secrets, network: L.networkName(stack.id) });
      for (const e of spec.Env) assert.ok(!/\{secret:/.test(e), `${svc.key}: ${e}`);
      for (const b of spec.HostConfig.Binds) assert.ok(!/\{\w+\}/.test(b), `${svc.key}: Platzhalter übrig in ${b}`);
      if (svc.prepare) {
        const plan = L.preparePlan(svc, { pathVars: {}, presetPaths: stack.paths, secrets });
        assert.ok(plan.dirs.length + plan.files.length > 0);
        assert.ok(L.prepareScript(plan).length > 0);
      }
      if (svc.note) assert.ok(I18N_DE.includes(`'${svc.note}'`) || I18N_DE.includes(`"${svc.note}"`), `i18n-Schlüssel ${svc.note} fehlt`);
      // Infrastruktur nur über den Namen erkennen: ein „redis“/„postgres“
      // im Image passt sonst auf jeden Redis/Postgres eines anderen Stacks.
      for (const m of svc.matchImages || []) {
        assert.ok(!['redis', 'postgres', 'mariadb', 'mysql', 'valkey'].includes(m), `${svc.key}: matchImages „${m}“ zu allgemein`);
      }
    }
  });
}

test('Community-Stacks bestehen die Validierung', () => {
  for (const s of COMMUNITY) assert.deepEqual(validateStackDefinition(s), [], s.id);
});

test('Ein Passwort, das App und Datenbank teilen, ist für beide gleich', () => {
  for (const stack of COMMUNITY) {
    const names = new Set(stack.services.flatMap((s) => L.secretNames(s)));
    const { secrets } = L.ensureSecrets({}, [...names]);
    const env = Object.fromEntries(stack.services.flatMap((svc) => L.containerSpec({ preset: stack, service: svc, pathVars: {}, secrets }).Env.map((e) => e.split(/=(.*)/s).slice(0, 2))));
    if (stack.id === 'immich') assert.equal(env.DB_PASSWORD, env.POSTGRES_PASSWORD);
    if (stack.id === 'paperless') assert.equal(env.PAPERLESS_DBPASS, env.POSTGRES_PASSWORD);
    if (stack.id === 'nextcloud') assert.equal(env.MYSQL_PASSWORD, secrets.db);
  }
});

test('Media-Stack enthält Seerr (erkennt auch Overseerr/Jellyseerr)', () => {
  const media = BUILTIN.find((s) => s.id === 'media');
  const seerr = media.services.find((s) => s.key === 'seerr');
  assert.ok(seerr);
  assert.equal(seerr.image, 'ghcr.io/seerr-team/seerr:latest');
  assert.deepEqual(seerr.ports, [{ host: '5055', container: '5055' }]);
  assert.equal(seerr.extra.init, true);
  for (const m of ['fallenbagel/jellyseerr', 'sctx/overseerr']) assert.ok(seerr.matchImages.includes(m));
});
