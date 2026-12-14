'use strict';

// Partitionsmanager: Lesen, Schutzregeln und Befehle aus lib/disks.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const disks = require('../lib/disks');
const { GiB, S, part, layout, statusText } = require('./helpers/disks');

const model = (opts = {}, l = layout(), st = {}) => disks.buildModel(disks.parseStatus(statusText(l, st)), opts);

test('reads disks, hides loop/zram, finds kinds, tables and free space', () => {
  const m = model({ protectPaths: ['/srv/hearth-data'] });
  assert.deepEqual(m.disks.map((d) => d.name), ['sda', 'sdb', 'sdc', 'sdd', 'sde']);
  assert.deepEqual(m.mkfs, ['ext4', 'vfat']);
  const by = Object.fromEntries(m.disks.map((d) => [d.name, d]));
  assert.equal(by.sda.kind, 'ssd');
  assert.equal(by.sdb.kind, 'hdd');
  assert.equal(by.sdc.kind, 'usb');
  assert.equal(by.sdb.table, 'gpt');
  assert.equal(by.sdc.table, null);

  // sdb: 100 GiB, 10 GiB Lücke, 50 GiB, Rest frei
  const segs = by.sdb.segments.map((s) => [s.kind, s.name || Math.round(s.size / GiB)]);
  assert.deepEqual(segs, [['part', 'sdb1'], ['free', 10], ['part', 'sdb2'], ['free', 340]]);
  for (const g of by.sdb.segments.filter((s) => s.kind === 'free')) assert.equal(g.startSector % 2048, 0);
  assert.equal(by.sda.segments.filter((s) => s.kind === 'free').length, 1); // Rest hinter swap
});

test('protection: system disk, data dir disk, mounted, swap, RAID, fstab', () => {
  const m = model({ protectPaths: ['/srv/hearth-data', '/var/lib/docker'] });
  const by = Object.fromEntries(m.disks.map((d) => [d.name, d]));
  assert.equal(by.sda.system, true);
  assert.deepEqual(by.sda.systemWhy.sort(), ['/', '/boot/efi']);
  assert.equal(by.sde.system, true, 'Hearth-Daten liegen unter /srv');
  assert.equal(by.sdb.system, false);
  assert.equal(by.sdc.system, false);

  const sdb1 = by.sdb.parts[0];
  const sdb2 = by.sdb.parts[1];
  assert.equal(sdb1.use, 'mounted');
  assert.equal(sdb1.fstab, 'hearth');
  assert.equal(sdb2.use, null);
  assert.equal(by.sda.parts[2].use, 'swap');
  assert.equal(by.sdd.parts[0].use, 'raid');
  assert.equal(by.sdd.inUse, true);

  assert.throws(() => disks.assertWritable(by.sda), (e) => e.statusCode === 403 && /Systemplatte/.test(e.message));
  assert.throws(() => disks.assertPartFree(sdb1), (e) => e.statusCode === 409 && /eingehängt/.test(e.message));
  assert.doesNotThrow(() => disks.assertPartFree(sdb2));
  assert.equal(by.sdb.canNewTable, false, 'sdb1 ist eingehängt');
  assert.equal(by.sdc.canNewTable, true);
  assert.equal(by.sdb.canCreate, true);

  // Eine fremde fstab-Zeile sperrt die Partition
  const m2 = model({}, layout(), { fstab: 'LABEL=archiv /media/a ext4 defaults 0 2\n' });
  const sdb2b = m2.disks.find((d) => d.name === 'sdb').parts[1];
  assert.equal(sdb2b.fstab, 'other');
  assert.throws(() => disks.assertPartFree(sdb2b), /fstab/);
});

test('confirm, file systems and labels', () => {
  assert.throws(() => disks.assertConfirm('sdb', 'sdb1'), /sdb1/);
  assert.doesNotThrow(() => disks.assertConfirm(' sdb1 ', 'sdb1'));
  assert.equal(disks.validFs('none'), null);
  assert.equal(disks.validFs('ext4', ['ext4']), 'ext4');
  assert.throws(() => disks.validFs('xfs', ['ext4']), /mkfs\.xfs/);
  assert.throws(() => disks.validFs('zfs'), /Unbekannt/);
  assert.equal(disks.validLabel(' daten_1 ', 'ext4'), 'daten_1');
  assert.throws(() => disks.validLabel('a b', 'ext4'), /Buchstaben/);
  assert.throws(() => disks.validLabel('$(reboot)', 'ext4'), /Buchstaben/);
  assert.throws(() => disks.validLabel('ZWOELFZEICHEN', 'vfat'), /11/);
});

test('commands are argv lists, never a shell with user input', () => {
  const m = model();
  const sdb = m.disks.find((d) => d.name === 'sdb');
  const sdc = m.disks.find((d) => d.name === 'sdc');
  assert.deepEqual(disks.planNewTable(sdc), [
    { argv: ['wipefs', '-a', '/dev/sdc'] },
    { argv: ['sfdisk', '--wipe', 'always', '/dev/sdc'], input: 'label: gpt\n' },
  ]);

  const gap = sdb.segments.find((s) => s.kind === 'free');
  const plan = disks.planCreate(sdb, { startSector: gap.startSector, size: 5 * GiB, fs: 'ext4' });
  assert.equal(plan.sectors, 5 * GiB / S);
  assert.deepEqual(plan.steps[0].argv, ['sfdisk', '--append', '--wipe-partitions', 'always', '/dev/sdb']);
  assert.equal(plan.steps[0].input, `start=${gap.startSector}, size=${5 * GiB / S}, type=0FC63DAF-8483-4772-8E79-3D69D8477DE4\n`);
  const whole = disks.planCreate(sdb, { startSector: gap.startSector, size: null, fs: 'vfat' });
  assert.equal(whole.sectors, gap.sectors);
  assert.match(whole.steps[0].input, /type=EBD0A0A2/);
  assert.throws(() => disks.planCreate(sdb, { startSector: 12345 }), (e) => e.statusCode === 409);
  assert.throws(() => disks.planCreate(sdb, { startSector: gap.startSector, size: 11 * GiB }), /Größer/);

  const sdb2 = sdb.parts[1];
  assert.deepEqual(disks.planDelete(sdb, sdb2), [{ argv: ['sfdisk', '--delete', '/dev/sdb', '2'] }]);
  assert.deepEqual(disks.planFormat(sdb2, 'ext4', 'neu').map((x) => x.argv), [['wipefs', '-a', '/dev/sdb2'], ['mkfs.ext4', '-F', '-L', 'neu', '/dev/sdb2']]);
  assert.deepEqual(disks.planFormat(sdb2, 'vfat', 'stick').map((x) => x.argv)[1], ['mkfs.vfat', '-F', '32', '-n', 'STICK', '/dev/sdb2']);
  assert.equal(disks.mountTarget(sdb2, m), '/mnt/archiv');
  assert.equal(disks.mountTarget({ ...sdb2, label: 'daten' }, m), '/mnt/daten-2', 'kollidiert mit sdb1');
  assert.throws(() => disks.planMount(sdb2, '/etc'), /Ungültiges/);
  assert.deepEqual(disks.planUnmount(sdb.parts[0]), [{ argv: ['umount', '/mnt/daten'] }]);
});

test('fstab: only own lines are added and removed', () => {
  const base = 'UUID=aaaa / ext4 defaults 0 1\n# Kommentar\nUUID=1111 /mnt/x ext4 defaults 0 2\n';
  const added = disks.fstabAdd(base, '3333-bbbb', '/mnt/archiv', 'ext4');
  assert.match(added, /^UUID=3333-bbbb \/mnt\/archiv ext4 defaults,nofail 0 2 # hearth$/m);
  assert.ok(added.startsWith(base.trimEnd()));
  assert.equal(disks.fstabHas(added, '3333-bbbb'), true);
  const again = disks.fstabAdd(added, '3333-bbbb', '/mnt/archiv', 'ext4');
  assert.equal(again.match(/3333-bbbb/g).length, 1, 'keine doppelte Zeile');
  const removed = disks.fstabRemove(added, { uuid: '3333-bbbb' });
  assert.equal(removed.trimEnd(), base.trimEnd());
  // fremde Zeile mit gleicher UUID bleibt
  assert.match(disks.fstabRemove('UUID=1111 /mnt/x ext4 defaults 0 2\n', { uuid: '1111' }), /UUID=1111/);
  assert.match(disks.fstabAdd('', 'ABCD-1234', '/mnt/stick', 'vfat'), / 0 0 # hearth/);
  assert.throws(() => disks.fstabAdd('', 'x;rm', '/mnt/a', 'ext4'), /UUID/);
  assert.throws(() => disks.fstabAdd('', 'abcd-1234', '/mnt/a b', 'ext4'), /Mountpunkt/);
});

test('whole-disk file system and an unpartitioned disk', () => {
  const l = layout({ sdbTable: false });
  l.blockdevices.find((d) => d.name === 'sdc').fstype = 'exfat';
  l.blockdevices.find((d) => d.name === 'sdc').uuid = '64AB-12CD';
  const m = model({}, l);
  const sdb = m.disks.find((d) => d.name === 'sdb');
  assert.equal(sdb.table, null);
  assert.deepEqual(sdb.segments, []);
  assert.equal(sdb.canNewTable, true);
  assert.equal(sdb.canCreate, false);
  const sdc = m.disks.find((d) => d.name === 'sdc');
  assert.equal(sdc.parts.length, 1);
  assert.equal(sdc.parts[0].whole, true);
  assert.equal(sdc.parts[0].mountable, true);
  assert.throws(() => disks.planDelete(sdc, sdc.parts[0]), /einzeln/);
});

test('loop devices only on request, read-only ones never', () => {
  const l = layout();
  l.blockdevices.push({ name: 'loop7', path: '/dev/loop7', type: 'loop', size: 256 * 1024 * 1024, ro: false, 'log-sec': S, mountpoints: [null] });
  assert.ok(!model({}, l).disks.some((d) => d.type === 'loop' || /^loop/.test(d.name)));
  const names = model({ showLoop: true }, l).disks.map((d) => d.name);
  assert.ok(names.includes('loop7'));
  assert.ok(!names.includes('loop0'));
  void part;
});

test('missing file system info is filled from blkid (no udev, right after mkfs)', () => {
  const l = layout();
  const sdb2 = l.blockdevices.find((d) => d.name === 'sdb').children[1];
  delete sdb2.fstype; delete sdb2.uuid; delete sdb2.label;
  let txt = statusText(l);
  txt = txt.replace('@@MKFS', '@@BLKID\nDEVNAME=/dev/sdb2\nUUID=9999-dddd\nTYPE=xfs\nLABEL=neu\nPARTUUID=pp-1\n\nDEVNAME=/dev/sdb1\nTYPE=btrfs\n\n@@MKFS');
  const m = disks.buildModel(disks.parseStatus(txt));
  const sdb = m.disks.find((d) => d.name === 'sdb');
  assert.equal(sdb.parts[1].fstype, 'xfs');
  assert.equal(sdb.parts[1].uuid, '9999-dddd');
  assert.equal(sdb.parts[1].label, 'neu');
  assert.equal(sdb.parts[1].mountable, true);
  assert.equal(sdb.parts[0].fstype, 'ext4', 'lsblk wins when it knows');
});
