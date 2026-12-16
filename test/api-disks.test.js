'use strict';

// Partitionsmanager-API gegen eine nachgestellte Ausführung (HEARTH_DISK_FAKE):
// Sie liefert den Lese-Befehl aus einer Datei und schreibt jeden Befehl mit.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startServer } = require('./helpers/server');
const { mountArgv } = require('../lib/file-owner');
const { GiB, S, part, layout, statusText } = require('./helpers/disks');

function fakeFile(state) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-disks-'));
  const file = path.join(dir, 'state.json');
  fs.writeFileSync(file, JSON.stringify(state));
  return {
    file,
    set: (s) => { fs.writeFileSync(file, JSON.stringify(s)); try { fs.unlinkSync(file + '.calls'); } catch (_) { /* */ } },
    calls: () => { try { return fs.readFileSync(file + '.calls', 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch (_) { return []; } },
    writes: function () { return this.calls().filter((c) => !(c.argv[0] === 'sh' && /lsblk -J/.test(c.argv[2]))); },
  };
}

test('partition manager API', async (t) => {
  const fake = fakeFile({ status: statusText(layout()) });
  const srv = await startServer({ env: { HEARTH_DISK_FAKE: fake.file, DATA_DIR: '/srv/hearth-data' } });
  t.after(() => srv.stop());

  await t.test('lists disks with protection info', async () => {
    const r = await srv.request('GET', '/api/disks');
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.available, true);
    assert.deepEqual(r.body.disks.map((d) => d.name), ['sda', 'sdb', 'sdc', 'sdd', 'sde']);
    const by = Object.fromEntries(r.body.disks.map((d) => [d.name, d]));
    assert.equal(by.sda.system, true);
    assert.equal(by.sde.system, true, 'DATA_DIR liegt auf /srv');
    assert.equal(by.sdb.parts[0].fstab, 'hearth');
    assert.deepEqual(r.body.mkfs, ['ext4', 'vfat']);
  });

  await t.test('the system disk and the data disk are refused, nothing runs', async () => {
    fake.set({ status: statusText(layout()) });
    for (const [url, body] of [
      ['/api/disks/sda/table', { confirm: 'sda' }],
      ['/api/disks/sde/table', { confirm: 'sde' }],
      ['/api/disks/partitions/sda2/format', { fs: 'ext4', confirm: 'sda2' }],
      ['/api/disks/partitions/sda1/unmount', {}],
    ]) {
      const r = await srv.request('POST', url, body);
      assert.equal(r.status, 403, `${url}: ${r.text}`);
    }
    assert.deepEqual(fake.writes(), []);
  });

  await t.test('in use, wrong confirm, missing tools', async () => {
    fake.set({ status: statusText(layout()) });
    let r = await srv.request('POST', '/api/disks/partitions/sdb1/delete', { confirm: 'sdb1' });
    assert.equal(r.status, 409);
    assert.match(r.body.error, /eingehängt/);
    r = await srv.request('POST', '/api/disks/sdb/table', { confirm: 'sdb' });
    assert.equal(r.status, 409);
    r = await srv.request('POST', '/api/disks/partitions/sdd/format', { fs: 'ext4', confirm: 'sdd' });
    assert.equal(r.status, 409, 'RAID-Mitglied');
    r = await srv.request('POST', '/api/disks/partitions/sdb2/format', { fs: 'ext4', confirm: 'sdb' });
    assert.equal(r.status, 400);
    r = await srv.request('POST', '/api/disks/partitions/sdb2/format', { fs: 'xfs', confirm: 'sdb2' });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /mkfs\.xfs/);
    r = await srv.request('POST', '/api/disks/partitions/sdb2/format', { fs: 'ext4', label: 'a;b', confirm: 'sdb2' });
    assert.equal(r.status, 400);
    r = await srv.request('POST', '/api/disks/partitions/sdx9/delete', { confirm: 'sdx9' });
    assert.equal(r.status, 404);
    assert.deepEqual(fake.writes(), []);
  });

  await t.test('new GPT table on an empty stick', async () => {
    fake.set({ status: statusText(layout()) });
    const r = await srv.request('POST', '/api/disks/sdc/table', { confirm: 'sdc' });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(fake.writes(), [
      { argv: ['wipefs', '-a', '/dev/sdc'], input: null },
      { argv: ['sfdisk', '--wipe', 'always', '/dev/sdc'], input: 'label: gpt\n' },
    ]);
  });

  await t.test('format and delete a free partition', async () => {
    fake.set({ status: statusText(layout()) });
    let r = await srv.request('POST', '/api/disks/partitions/sdb2/format', { fs: 'ext4', label: 'neu', confirm: 'sdb2' });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(fake.writes().map((c) => c.argv), [['wipefs', '-a', '/dev/sdb2'], ['mkfs.ext4', '-F', '-L', 'neu', '/dev/sdb2']]);
    fake.set({ status: statusText(layout()) });
    r = await srv.request('POST', '/api/disks/partitions/sdb2/delete', { confirm: 'sdb2' });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(fake.writes().map((c) => c.argv), [['sfdisk', '--delete', '/dev/sdb', '2']]);
  });

  await t.test('create, format, mount and add to fstab in one go', async () => {
    const base = layout();
    const gapStart = 2048 + (100 * GiB) / S; // Lücke nach sdb1
    const withPart = (extra) => {
      const l = layout({ sdbParts: [base.blockdevices[2].children[0], base.blockdevices[2].children[1], part('sdb3', 5 * GiB, extra)] });
      l.pt['/dev/sdb'].partitions[2] = { node: '/dev/sdb3', start: gapStart, size: (5 * GiB) / S };
      return statusText(l);
    };
    const first = statusText(base);
    fake.set({ status: first, statusQueue: [first, withPart({}), withPart({ fstype: 'ext4', label: 'filme', uuid: '5555-cccc-6666' })] });
    const r = await srv.request('POST', '/api/disks/sdb/partitions', { startSector: gapStart, size: 5 * GiB, fs: 'ext4', label: 'filme', mount: true, autoMount: true });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.part, 'sdb3');
    assert.equal(r.body.mounted, '/mnt/filme');
    const w = fake.writes();
    assert.deepEqual(w.map((c) => c.argv), [
      ['sfdisk', '--append', '--wipe-partitions', 'always', '/dev/sdb'],
      ['wipefs', '-a', '/dev/sdb3'],
      ['mkfs.ext4', '-F', '-L', 'filme', '/dev/sdb3'],
      ['mkdir', '-p', '/mnt/filme'],
      ['mount', '/dev/sdb3', '/mnt/filme'],
      mountArgv('/mnt/filme', 'ext4', { uid: 1000, gid: 1000 }),
      ['sh', '-c', 'cp /etc/fstab /etc/fstab.hearth-bak && cat > /etc/fstab.hearth-new && mv /etc/fstab.hearth-new /etc/fstab'],
    ]);
    assert.equal(w[0].input, `start=${gapStart}, size=${(5 * GiB) / S}, type=0FC63DAF-8483-4772-8E79-3D69D8477DE4\n`);
    assert.match(w[6].input, /^UUID=aaaa-0002 \/ ext4 defaults 0 1$/m, 'bestehende Zeilen bleiben');
    assert.match(w[6].input, /^UUID=5555-cccc-6666 \/mnt\/filme ext4 defaults,nofail 0 2 # hearth$/m);
  });

  await t.test('once the partition exists, later failures come back as a warning (no second partition on retry)', async () => {
    const gapStart = 2048 + (100 * GiB) / S;
    fake.set({ status: statusText(layout()) }); // die neue Partition erscheint nie
    const r = await srv.request('POST', '/api/disks/sdb/partitions', { startSector: gapStart, size: null, fs: 'ext4', mount: true });
    assert.equal(r.status, 200, r.text);
    assert.match(r.body.warning, /angelegt, aber/);
    assert.equal(fake.writes().filter((c) => c.argv[0] === 'sfdisk').length, 1);
  });

  await t.test('unmount removes the own fstab line; busy is explained', async () => {
    fake.set({ status: statusText(layout()) });
    let r = await srv.request('POST', '/api/disks/partitions/sdb1/unmount', {});
    assert.equal(r.status, 200, r.text);
    const w = fake.writes();
    assert.deepEqual(w[0].argv, ['umount', '/mnt/daten']);
    assert.doesNotMatch(w[1].input, /1111-aaaa-2222/);
    assert.match(w[1].input, /UUID=aaaa-0002/);

    fake.set({ status: statusText(layout()), fail: { 'umount /mnt/daten': 'umount: /mnt/daten: target is busy.' } });
    r = await srv.request('POST', '/api/disks/partitions/sdb1/unmount', {});
    assert.equal(r.status, 409);
    assert.match(r.body.error, /wird gerade benutzt/);
    assert.equal(fake.writes().length, 1, 'fstab bleibt, wenn umount scheitert');
  });

  await t.test('mount and auto-mount toggle', async () => {
    fake.set({ status: statusText(layout()) });
    let r = await srv.request('POST', '/api/disks/partitions/sdb2/mount', { autoMount: false });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.mounted, '/mnt/archiv');
    assert.deepEqual(fake.writes().map((c) => c.argv), [['mkdir', '-p', '/mnt/archiv'], ['mount', '/dev/sdb2', '/mnt/archiv'],
      mountArgv('/mnt/archiv', 'ext4', { uid: 1000, gid: 1000 })]);

    fake.set({ status: statusText(layout()) });
    r = await srv.request('POST', '/api/disks/partitions/sdb1/automount', { on: false });
    assert.equal(r.status, 200, r.text);
    assert.doesNotMatch(fake.writes()[0].input, /1111-aaaa-2222/);
    r = await srv.request('POST', '/api/disks/partitions/sdb2/automount', { on: true });
    assert.equal(r.status, 409, 'nicht eingehängt');
  });

  await t.test('without a readable host the page says so', async () => {
    fake.set({ status: '' });
    const r = await srv.request('GET', '/api/disks');
    assert.equal(r.status, 200);
    assert.equal(r.body.available, false);
    assert.ok(r.body.error);
  });
});
