'use strict';

// RAID-API gegen die nachgestellte Ausführung (HEARTH_DISK_FAKE): jeder
// Befehl wird mitgeschrieben, der Lese-Befehl kommt aus der Datei.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startServer } = require('./helpers/server');
const { mountArgv } = require('../lib/file-owner');
const { layout, statusText } = require('./helpers/disks');
const { raidStatus, MDSTAT_SYNC, MDSTAT_CLEAN, UUID0, UUID1 } = require('./helpers/raid');

function fakeFile(state) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-raid-'));
  const file = path.join(dir, 'state.json');
  fs.writeFileSync(file, JSON.stringify(state));
  return {
    file,
    set: (s) => { fs.writeFileSync(file, JSON.stringify(s)); try { fs.unlinkSync(file + '.calls'); } catch (_) { /* */ } },
    calls: () => { try { return fs.readFileSync(file + '.calls', 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch (_) { return []; } },
    writes: function () { return this.calls().filter((c) => c.argv[0] !== 'sh' || !/lsblk -J|cat \/proc\/mdstat 2>/.test(c.argv[2])); },
  };
}

const disks = () => statusText(layout({ sdbParts: [] }));
const BRIEF0 = `ARRAY /dev/md0 metadata=1.2 name=srv:0 UUID=${UUID0}`;
const BRIEF1 = `ARRAY /dev/md1 metadata=1.2 name=srv:1 UUID=${UUID1}`;
const CONF_WRITE = ['sh', '-c', 'f="$1"; mkdir -p "$(dirname "$f")" && { [ ! -f "$f" ] || cp "$f" "$f.bak"; } && cat > "$f.hearth-new" && mv "$f.hearth-new" "$f"', 'sh', '/etc/mdadm/mdadm.conf'];
const FSTAB_WRITE = ['sh', '-c', 'cp /etc/fstab /etc/fstab.hearth-bak && cat > /etc/fstab.hearth-new && mv /etc/fstab.hearth-new /etc/fstab'];

async function waitTask(srv, id) {
  for (let i = 0; i < 100; i++) {
    const r = await srv.request('GET', '/api/tasks');
    const t = r.body.tasks.find((x) => x.id === id);
    if (t && t.state !== 'running') return t;
    await new Promise((res) => setTimeout(res, 50));
  }
  throw new Error('Aufgabe wurde nicht fertig');
}

test('RAID-API', async (t) => {
  const fake = fakeFile({ status: disks(), raid: raidStatus({ arrays: false }) });
  const srv = await startServer({ env: { HEARTH_DISK_FAKE: fake.file, DATA_DIR: '/srv/hearth-data', HEARTH_RAID_POLL_MS: '20' } });
  t.after(() => srv.stop());

  await t.test('Status ohne mdadm.conf und fstab', async () => {
    fake.set({ status: disks(), raid: raidStatus({ sync: true }) });
    const r = await srv.request('GET', '/api/raid/status');
    assert.equal(r.status, 200, r.text);
    const [a] = r.body.arrays;
    assert.equal(a.name, 'md0');
    assert.deepEqual(a.mountpoints, ['/mnt/md0']);
    assert.equal(a.fstype, 'ext4');
    assert.equal(a.sync.percent, 12.6);
    assert.equal(r.body.initramfs, 'update-initramfs');
    assert.deepEqual(r.body.mkfs, ['ext4', 'xfs']);
    assert.ok(!('conf' in r.body) && !('fstab' in r.body) && !('brief' in a));
  });

  await t.test('Systemplatte, Hearth-Daten, falsche Bestätigung: nichts läuft', async () => {
    fake.set({ status: disks(), raid: raidStatus({ arrays: false }) });
    for (const [body, code] of [
      [{ level: 1, mddev: 'md0', devices: ['/dev/sda', '/dev/sdc'], confirm: 'md0' }, 403],
      [{ level: 1, mddev: 'md0', devices: ['/dev/sde', '/dev/sdc'], confirm: 'md0' }, 403],
      [{ level: 1, mddev: 'md0', devices: ['/dev/sdb', '/dev/sdc'], confirm: 'md9' }, 400],
      [{ level: 5, mddev: 'md0', devices: ['/dev/sdb', '/dev/sdc'], confirm: 'md0' }, 400],
      [{ level: 1, mddev: 'md0', devices: ['/dev/sdb', '/dev/sdc'], confirm: 'md0', target: '/etc' }, 400],
    ]) {
      const r = await srv.request('POST', '/api/raid/create', body);
      assert.equal(r.status, code, `${JSON.stringify(body)}: ${r.text}`);
    }
    assert.deepEqual(fake.writes(), []);
  });

  await t.test('Anlegen mit Formatieren und Einhängen, ohne Duplikate', async () => {
    fake.set({
      status: disks(), raid: raidStatus({ arrays: false }),
      out: {
        'mdadm --detail --brief /dev/md0': BRIEF0 + '\n',
        'blkid -c /dev/null -s UUID -o value /dev/md0': 'f5e1-aaaa\n',
        'findmnt -rn -o TARGET -S /dev/md0': '/mnt/md0\n',
        'cat /proc/mdstat': MDSTAT_CLEAN,
      },
    });
    const r = await srv.request('POST', '/api/raid/create', { level: 1, mddev: 'md0', devices: ['/dev/sdb', '/dev/sdc'], confirm: 'md0', fs: 'ext4' });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.target, '/mnt/md0');
    const task = await waitTask(srv, r.body.taskId);
    assert.equal(task.state, 'done', JSON.stringify(task));
    const w = fake.writes();
    assert.deepEqual(w.map((c) => c.argv), [
      ['wipefs', '-a', '/dev/sdb'],
      ['wipefs', '-a', '/dev/sdc'],
      ['mdadm', '--create', '/dev/md0', '--run', '--level=1', '--metadata=1.2', '--raid-devices=2', '/dev/sdb', '/dev/sdc'],
      ['mdadm', '--detail', '--brief', '/dev/md0'],
      CONF_WRITE,
      ['update-initramfs', '-u'],
      ['mkfs.ext4', '-F', '/dev/md0'],
      ['blkid', '-c', '/dev/null', '-s', 'UUID', '-o', 'value', '/dev/md0'],
      ['mkdir', '-p', '/mnt/md0'],
      FSTAB_WRITE,
      ['mount', '-a'],
      ['findmnt', '-rn', '-o', 'TARGET', '-S', '/dev/md0'],
      mountArgv('/mnt/md0', 'ext4', { uid: 1000, gid: 1000 }),
      ['cat', '/proc/mdstat'],
    ]);
    assert.equal(w[4].input, `HOMEHOST <system>\n${BRIEF0}\n`);
    assert.equal(w[9].input, 'UUID=aaaa-0002 / ext4 defaults 0 1\nUUID=f5e1-aaaa /mnt/md0 ext4 defaults,nofail 0 2 # hearth\n');
  });

  await t.test('zweites Array: mdadm.conf und fstab je eine Zeile mehr', async () => {
    // md0 existiert (mit Duplikat aus alten Versionen), md1 kommt dazu
    const conf = `HOMEHOST <system>\n${BRIEF0}\n${BRIEF0}\n`;
    const fstab = 'UUID=aaaa-0002 / ext4 defaults 0 1\nUUID=f5e1-aaaa /mnt/md0 ext4 defaults,nofail 0 2 # hearth\n';
    fake.set({
      status: statusText(layout({ sdbParts: [] })), raid: raidStatus({ conf, fstab, arrays: true }),
      out: {
        'mdadm --detail --brief /dev/md1': BRIEF1 + '\n',
        'blkid -c /dev/null -s UUID -o value /dev/md1': 'f5e1-bbbb\n',
        'findmnt -rn -o TARGET -S /dev/md1': '/mnt/md1\n',
        'cat /proc/mdstat': MDSTAT_CLEAN.replace('unused', 'md1 : active raid1 sdc[1] sdb[0]\n      1047552 blocks super 1.2 [2/2] [UU]\n\nunused'),
      },
    });
    // Laufwerke kommen aus dem Laufwerks-Fixture (dort sind sdb und sdc frei)
    const r = await srv.request('POST', '/api/raid/create', { level: 1, mddev: 'md1', devices: ['sdb', 'sdc'], confirm: 'md1', fs: 'xfs' });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.target, '/mnt/md1');
    const task = await waitTask(srv, r.body.taskId);
    assert.equal(task.state, 'done', JSON.stringify(task));
    const w = fake.writes();
    const confW = w.find((c) => c.argv[1] === CONF_WRITE[1]);
    assert.equal(confW.input, `HOMEHOST <system>\n${BRIEF0}\n${BRIEF1}\n`);
    const fstabW = w.find((c) => c.argv[2] === FSTAB_WRITE[2]);
    assert.equal(fstabW.input, fstab + 'UUID=f5e1-bbbb /mnt/md1 xfs defaults,nofail 0 2 # hearth\n');
    assert.ok(w.some((c) => c.argv.join(' ') === 'mkfs.xfs -f /dev/md1'));
  });

  await t.test('initramfs schlägt fehl: Aufgabe zeigt es, Array ist trotzdem eingehängt', async () => {
    fake.set({
      status: disks(), raid: raidStatus({ arrays: false }),
      fail: { 'update-initramfs -u': 'update-initramfs: failed for /boot/initrd.img' },
      out: {
        'mdadm --detail --brief /dev/md0': BRIEF0 + '\n',
        'blkid -c /dev/null -s UUID -o value /dev/md0': 'f5e1-aaaa\n',
        'findmnt -rn -o TARGET -S /dev/md0': '/mnt/md0\n',
        'cat /proc/mdstat': MDSTAT_SYNC,
      },
    });
    const r = await srv.request('POST', '/api/raid/create', { level: 1, mddev: 'md0', devices: ['sdb', 'sdc'], confirm: 'md0' });
    assert.equal(r.status, 200, r.text);
    const task = await waitTask(srv, r.body.taskId);
    assert.equal(task.state, 'failed');
    assert.match(task.error, /initramfs/);
    assert.match(task.error, /\/mnt\/md0/);
    assert.ok(fake.writes().some((c) => c.argv[0] === 'mkfs.ext4'));
  });

  await t.test('ohne Formatieren: nur Array, conf, initramfs, Sync', async () => {
    fake.set({ status: disks(), raid: raidStatus({ arrays: false }), out: { 'mdadm --detail --brief /dev/md0': BRIEF0, 'cat /proc/mdstat': MDSTAT_CLEAN } });
    const r = await srv.request('POST', '/api/raid/create', { level: 0, mddev: 'md0', devices: ['sdb', 'sdc'], confirm: 'md0', format: false });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.target, null);
    const task = await waitTask(srv, r.body.taskId);
    assert.equal(task.state, 'done');
    assert.ok(!fake.writes().some((c) => /^mkfs|^mount$/.test(c.argv[0])));
  });

  await t.test('Erstsynchronisation: Aufgabe läuft, bis mdstat fertig meldet', async () => {
    fake.set({
      status: disks(), raid: raidStatus({ arrays: false }),
      out: { 'mdadm --detail --brief /dev/md0': BRIEF0 },
      outQueue: { 'cat /proc/mdstat': [MDSTAT_SYNC, MDSTAT_SYNC.replace('12.6%', '80.0%'), MDSTAT_CLEAN] },
    });
    const r = await srv.request('POST', '/api/raid/create', { level: 1, mddev: 'md0', devices: ['sdb', 'sdc'], confirm: 'md0', format: false });
    assert.equal(r.status, 200, r.text);
    const task = await waitTask(srv, r.body.taskId);
    assert.equal(task.state, 'done', JSON.stringify(task));
    assert.equal(fake.writes().filter((c) => c.argv.join(' ') === 'cat /proc/mdstat').length, 3);
  });

  await t.test('Löschen räumt fstab, mdadm.conf und initramfs auf', async () => {
    fake.set({ status: disks(), raid: raidStatus() });
    let r = await srv.request('DELETE', '/api/raid/array/md0', { confirm: 'md1' });
    assert.equal(r.status, 400);
    assert.deepEqual(fake.writes(), []);
    r = await srv.request('DELETE', '/api/raid/array/md0', { confirm: 'md0' });
    assert.equal(r.status, 200, r.text);
    const w = fake.writes();
    assert.deepEqual(w.map((c) => c.argv), [
      ['umount', '/mnt/md0'],
      FSTAB_WRITE,
      ['mdadm', '--stop', '/dev/md0'],
      ['mdadm', '--zero-superblock', '/dev/sdb'],
      ['mdadm', '--zero-superblock', '/dev/sdc'],
      CONF_WRITE,
      ['update-initramfs', '-u'],
    ]);
    assert.equal(w[1].input, 'UUID=aaaa-0002 / ext4 defaults 0 1\n');
    assert.equal(w[5].input, 'HOMEHOST <system>\n');
  });

  await t.test('Verwalten: stoppen, Laufwerk hinzufügen, defekt markieren, entfernen', async () => {
    // eingehängt: stoppen abgelehnt, nichts läuft
    fake.set({ status: disks(), raid: raidStatus() });
    let r = await srv.request('POST', '/api/raid/array/md0/stop');
    assert.equal(r.status, 409, r.text);
    assert.match(r.body.error, /aus/);
    assert.deepEqual(fake.writes(), []);
    // Systemplatte und Mitglied: abgelehnt
    r = await srv.request('POST', '/api/raid/array/md0/add-disk', { disk: '/dev/sda' });
    assert.equal(r.status, 403, r.text);
    r = await srv.request('POST', '/api/raid/array/md0/add-disk', { disk: '/dev/sdc' });
    assert.equal(r.status, 409, r.text);
    r = await srv.request('POST', '/api/raid/array/md0/add-disk', { disk: '/dev/sdb; rm -rf /' });
    assert.equal(r.status, 400, r.text);
    assert.deepEqual(fake.writes(), []);
    // sdc fällt aus dem Array: dann lässt es sich wieder hinzufügen
    const oneDisk = raidStatus().replace(/\n\s+1\s+8\s+32\s+1\s+active sync\s+\/dev\/sdc/, '');
    fake.set({ status: disks(), raid: oneDisk });
    r = await srv.request('POST', '/api/raid/array/md0/add-disk', { disk: '/dev/sdc' });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(fake.writes().map((c) => c.argv), [['wipefs', '-a', '/dev/sdc'], ['mdadm', '/dev/md0', '--add', '/dev/sdc']]);
    // defekt markieren, dann entfernen (entfernen erst nach „defekt“)
    fake.set({ status: disks(), raid: raidStatus() });
    r = await srv.request('POST', '/api/raid/array/md0/remove-disk', { disk: '/dev/sdc' });
    assert.equal(r.status, 409, r.text);
    r = await srv.request('POST', '/api/raid/array/md0/fail-disk', { disk: '/dev/sdc' });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(fake.writes().map((c) => c.argv), [['mdadm', '/dev/md0', '--fail', '/dev/sdc']]);
    fake.set({ status: disks(), raid: raidStatus().replace('active sync   /dev/sdc', 'faulty   /dev/sdc') });
    r = await srv.request('POST', '/api/raid/array/md0/remove-disk', { disk: '/dev/sdc' });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(fake.writes().map((c) => c.argv), [['mdadm', '/dev/md0', '--remove', '/dev/sdc']]);
    r = await srv.request('POST', '/api/raid/array/md0/fail-disk', { disk: '/dev/sdd' });
    assert.equal(r.status, 404, r.text);
    // mdadm-Fehler kommen als Fehler zurück
    fake.set({ status: disks(), raid: raidStatus(), fail: { 'mdadm /dev/md0 --fail /dev/sdb': 'mdadm: set device faulty failed for /dev/sdb:  Device or resource busy' } });
    r = await srv.request('POST', '/api/raid/array/md0/fail-disk', { disk: 'sdb' });
    assert.equal(r.status, 500, r.text);
    assert.match(r.body.error, /busy/);
    // nicht eingehängt: stoppen geht
    fake.set({ status: disks(), raid: raidStatus().replace(/"mountpoints":\["\/mnt\/md0"\]/, '"mountpoints":[]') });
    r = await srv.request('POST', '/api/raid/array/md0/stop');
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(fake.writes().map((c) => c.argv), [['mdadm', '--stop', '/dev/md0']]);
  });

  await t.test('Löschen mit fremder fstab-Zeile wird abgelehnt', async () => {
    fake.set({ status: disks(), raid: raidStatus({ fstab: 'UUID=f5e1-aaaa /data ext4 defaults 0 2\n' }) });
    const r = await srv.request('DELETE', '/api/raid/array/md0', { confirm: 'md0' });
    assert.equal(r.status, 409, r.text);
    assert.deepEqual(fake.writes(), []);
  });
});

test('nach dem Start: doppelte ARRAY-Zeilen einmal bereinigen', async (t) => {
  const conf = `HOMEHOST <system>\n${BRIEF0}\n${BRIEF0}\n${BRIEF0}\n`;
  const fake = fakeFile({ status: disks(), raid: raidStatus({ conf }) });
  const srv = await startServer({ env: { HEARTH_DISK_FAKE: fake.file, HEARTH_RAID_CLEAN_NOW: '1', HEARTH_RAID_CLEAN_DELAY_MS: '50' } });
  t.after(() => srv.stop());
  let w = [];
  for (let i = 0; i < 100 && !w.some((c) => c.argv[0] === 'update-initramfs'); i++) {
    await new Promise((res) => setTimeout(res, 50));
    w = fake.writes();
  }
  assert.deepEqual(w.map((c) => c.argv[0] === 'sh' ? 'conf' : c.argv.join(' ')), ['conf', 'update-initramfs -u']);
  assert.equal(w[0].input, `HOMEHOST <system>\n${BRIEF0}\n`);
});
