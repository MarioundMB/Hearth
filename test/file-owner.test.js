'use strict';

// Besitzer neuer Dateien (Issue #25): welche Pfade, welche Rechte, und die
// beiden Host-Skripte in einer echten POSIX-Shell.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const o = require('../lib/file-owner');

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-own-')));
const hasSh = spawnSync('sh', ['-c', 'exit 0']).status === 0;

test('owner: only whole numbers from 0', () => {
  assert.deepEqual(o.parseOwner({ uid: '1000', gid: 100 }), { uid: 1000, gid: 100 });
  assert.deepEqual(o.parseOwner({ uid: 0, gid: 0 }), { uid: 0, gid: 0 });
  for (const bad of [null, 'x', {}, { uid: 1000 }, { uid: -1, gid: 0 }, { uid: 1.5, gid: 0 }, { uid: '1;id', gid: 0 }, { uid: '', gid: 0 }, { uid: 2 ** 32, gid: 0 }, { uid: null, gid: 0 }]) {
    assert.equal(o.parseOwner(bad), null, JSON.stringify(bad));
  }
});

test('system folders, seen from the container and from the host', () => {
  for (const p of ['/host/etc', '/host/etc/cron.d/x', '/host/root/.ssh', '/host/var/lib/docker', '/usr/bin', '/host/boot']) assert.equal(o.isSystemPath(p), true, p);
  for (const p of ['/host/mnt/filme', '/host/etcetera', '/mnt/data/etc', '/host/srv/media', '/host/home/lukas/docker']) assert.equal(o.isSystemPath(p), false, p);
  assert.equal(o.isSystemPath('/host/mnt/ssd/docker/overlay2', ['/mnt/ssd/docker']), true);
  for (const p of ['/host', '/host/mnt', '/host/home', '/']) assert.equal(o.isBaseDir(p), true, p);
  assert.equal(o.isBaseDir('/host/mnt/filme'), false);
});

test('modes of a copy: usable for the owner, private files stay private', () => {
  assert.equal(o.copyMode(0o100644, false), 0o664);
  assert.equal(o.copyMode(0o100755, false), 0o775);
  assert.equal(o.copyMode(0o100600, false), 0o600);
  assert.equal(o.copyMode(0o100640, false), 0o640);
  assert.equal(o.copyMode(0o104755, false), 0o775, 'ohne setuid');
  assert.equal(o.copyMode(0o040755, true), 0o775);
  assert.equal(o.copyMode(0o040700, true), 0o700);
});

function setup(opts = {}) {
  const dir = tmp();
  const calls = [];
  const own = o.create({
    owner: () => ({ uid: 1000, gid: 1000 }),
    chown: async (p, uid, gid) => {
      if (opts.failAll) throw Object.assign(new Error('nope'), { code: 'EPERM' });
      calls.push([path.relative(dir, p).replace(/\\/g, '/'), uid, gid]);
    },
    ...opts,
  });
  return { dir, own, calls };
}

test('mkdir: every new level, nothing that existed', async () => {
  const { dir, own, calls } = setup();
  fs.mkdirSync(path.join(dir, 'da'));
  await own.mkdir(path.join(dir, 'da', 'a', 'b'));
  assert.deepEqual(calls, [['da/a/b', 1000, 1000], ['da/a', 1000, 1000]]);
  calls.length = 0;
  await own.mkdir(path.join(dir, 'da', 'a', 'b'));
  assert.deepEqual(calls, []);
});

test('copy: new entries get the owner, overwritten ones keep theirs', async () => {
  const { dir, own, calls } = setup();
  fs.mkdirSync(path.join(dir, 'q', 'sub'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'q', 'alt.txt'), 'neu');
  fs.writeFileSync(path.join(dir, 'q', 'sub', 'x.txt'), 'x');
  fs.mkdirSync(path.join(dir, 'z'));
  fs.writeFileSync(path.join(dir, 'z', 'alt.txt'), 'alt');
  const st = fs.statSync(path.join(dir, 'z', 'alt.txt'));
  await own.copy(path.join(dir, 'q'), path.join(dir, 'z'));
  const by = Object.fromEntries(calls.map(([p, u, g]) => [p, `${u}:${g}`]));
  assert.equal(fs.readFileSync(path.join(dir, 'z', 'alt.txt'), 'utf8'), 'neu');
  assert.deepEqual(by, { z: `${st.uid}:${st.gid}`, 'z/alt.txt': `${st.uid}:${st.gid}`, 'z/sub': '1000:1000', 'z/sub/x.txt': '1000:1000' });
});

test('a drive without owners (NTFS, SMB): creating still works', async () => {
  const { dir, own } = setup({ failAll: true });
  await own.mkdir(path.join(dir, 'neu'));
  assert.ok(fs.statSync(path.join(dir, 'neu')).isDirectory());
  const r = await own.change(path.join(dir, 'neu'));
  assert.equal(r.failed, 1);
  assert.equal(r.error, 'EPERM');
});

test('system folders and protected files are left alone', async () => {
  const { dir, own, calls } = setup({ isProtected: (p) => path.basename(p) === 'hearth.config.json' });
  fs.writeFileSync(path.join(dir, 'hearth.config.json'), '{}');
  fs.writeFileSync(path.join(dir, 'film.mkv'), 'x');
  const r = await own.change(dir, { recursive: true });
  assert.deepEqual([r.changed, r.skipped], [2, 1]);
  assert.deepEqual(calls.map((c) => c[0]), ['', 'film.mkv']);
  assert.equal(own.refuse(path.join(dir, 'hearth.config.json'), '/nirgends'), 'system');
  assert.equal(own.refuse(dir, dir), 'base');

  const sys = setup({ extraSystem: () => [dir.replace(/\\/g, '/')] });
  const s2 = o.create({ owner: () => ({ uid: 1, gid: 1 }), extraSystem: () => [sys.dir.replace(/\\/g, '/')], chown: async () => { throw new Error('darf nicht laufen'); } });
  await s2.mkdir(path.join(sys.dir, 'x'));
  assert.equal(s2.refuse(path.join(sys.dir, 'x'), '/nirgends'), 'system');
});

test('recursive change does not follow links', { skip: process.platform === 'win32' }, async () => {
  const { dir, own, calls } = setup();
  fs.mkdirSync(path.join(dir, 'a'));
  fs.mkdirSync(path.join(dir, 'fremd'));
  fs.writeFileSync(path.join(dir, 'fremd', 'geheim'), 'x');
  fs.symlinkSync('../fremd', path.join(dir, 'a', 'link'));
  await own.change(path.join(dir, 'a'), { recursive: true });
  assert.deepEqual(calls.map((c) => c[0]), ['a', 'a/link']);
});

test('bind folders: PUID or the configured owner, only new ones, never system folders', () => {
  const env = ['TZ=Europe/Zurich', 'PUID=1000', 'PGID=100'];
  const binds = ['/srv/sonarr:/config', '/mnt/filme:/data:ro', '/etc/localtime:/etc/localtime:ro', '/var/run/docker.sock:/s', 'volume:/x', '/mnt:/all', '/alt:/alt'];
  const a = o.bindArgv({ env, binds, known: ['/alt:/woanders'] });
  assert.deepEqual(a.slice(0, 2), ['sh', '-c']);
  assert.deepEqual(a.slice(4), ['1000:100', '/srv/sonarr', '/mnt/filme']);
  const who = (e, extra) => o.bindArgv({ env: e, binds, ...extra })?.[4];
  assert.equal(who(['A=1']), '1000:1000', 'ohne PUID der Standard');
  assert.equal(who([], { owner: { uid: 1001, gid: 100 } }), '1001:100', 'oder der eingestellte Besitzer');
  assert.equal(who(['PUID=33'], { owner: { uid: 1001, gid: 100 } }), '33:33', 'PUID geht vor');
  assert.equal(who(['PUID=$(id)']), '1000:1000', 'keine Zahl: wie ohne PUID');
  assert.equal(who([], { owner: { uid: 0, gid: 0 } }), undefined, 'root macht Docker selbst');
  assert.equal(o.bindArgv({ env: ['PUID=0'], binds }), null);
  assert.equal(o.bindArgv({ env, binds: ['/srv/../etc/x:/x'] }), null);
  assert.equal(o.bindArgv({ env, binds: ['/mnt/ssd/docker/x:/x'], extraSystem: ['/mnt/ssd/docker'] }), null);
});

test('mount: only file systems that store an owner', () => {
  assert.deepEqual(o.mountArgv('/mnt/filme', 'ext4', { uid: 1000, gid: 1000 }).slice(3), ['sh', '1000:1000', '/mnt/filme']);
  for (const f of ['ntfs', 'exfat', 'vfat']) assert.equal(o.mountArgv('/mnt/x', f, { uid: 1000, gid: 1000 }), null);
  assert.equal(o.mountArgv('/mnt/x', 'ext4', { uid: 0, gid: 0 }), null);
});

test('host scripts in a real shell', { skip: !hasSh }, async (t) => {
  const run = (script, args, stat = '0:0') => {
    const dir = tmp();
    const log = path.join(dir, 'log').replace(/\\/g, '/');
    // chown und stat als Funktionen: echte Besitzer brauchen root
    const pre = `chown() { echo "chown $*" >> '${log}'; }; stat() { echo ${stat}; }; `;
    const r = spawnSync('sh', ['-c', pre + script, 'sh', ...args], { encoding: 'utf8' });
    return { r, log: () => { try { return fs.readFileSync(log, 'utf8').trim().split('\n'); } catch (_) { return []; } } };
  };
  const root = tmp().replace(/\\/g, '/');

  await t.test('mkdir: missing parents too, existing folders and files untouched', () => {
    fs.mkdirSync(`${root}/da`);
    fs.writeFileSync(`${root}/datei`, 'x');
    const { r, log } = run(o.MKDIR_SCRIPT, ['1000:1000', `${root}/da`, `${root}/neu/mit leer/$(x)`, `${root}/datei/unter`, `${root}/zwei`]);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(fs.existsSync(`${root}/neu/mit leer/$(x)`));
    assert.ok(fs.existsSync(`${root}/zwei`));
    assert.deepEqual(log(), [`chown 1000:1000 ${root}/neu`, `chown 1000:1000 ${root}/neu/mit leer`, `chown 1000:1000 ${root}/neu/mit leer/$(x)`, `chown 1000:1000 ${root}/zwei`]);
  });

  await t.test('mount: only an empty root folder that belongs to root', () => {
    fs.mkdirSync(`${root}/leer/lost+found`, { recursive: true });
    fs.mkdirSync(`${root}/voll/filme`, { recursive: true });
    assert.deepEqual(run(o.MOUNT_SCRIPT, ['1000:1000', `${root}/leer`]).log(), [`chown 1000:1000 ${root}/leer`]);
    assert.deepEqual(run(o.MOUNT_SCRIPT, ['1000:1000', `${root}/voll`]).log(), []);
    assert.deepEqual(run(o.MOUNT_SCRIPT, ['1000:1000', `${root}/leer`], '33:33').log(), []);
  });
});
