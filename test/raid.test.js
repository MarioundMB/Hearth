'use strict';
// Software-RAID: mdadm.conf, fstab, mdstat und Pläne mit Fixtures, ohne Platten.

const test = require('node:test');
const assert = require('node:assert/strict');
const raid = require('../lib/raid');
const disksLib = require('../lib/disks');
const { GiB, layout, statusText } = require('./helpers/disks');
const { raidStatus, MDSTAT_SYNC, MDSTAT_CLEAN, UUID0, UUID1 } = require('./helpers/raid');

const CONF_DEBIAN = `# mdadm.conf
#
HOMEHOST <system>
MAILADDR root

# definitions of existing MD arrays
ARRAY /dev/md0 metadata=1.2 name=srv:0 UUID=${UUID0}
`;

test('mdadm.conf: ergänzt nur das neue Array, ohne Duplikate', () => {
  const line1 = `ARRAY /dev/md1 metadata=1.2 name=srv:1 UUID=${UUID1}`;
  const a = raid.confAdd(CONF_DEBIAN, line1);
  assert.equal(a.changed, true);
  assert.equal(a.text, CONF_DEBIAN + line1 + '\n');
  // zweites Mal: nichts
  const b = raid.confAdd(a.text, line1);
  assert.equal(b.changed, false);
  assert.equal(b.text, a.text);
  // UUID in anderer Schreibweise zählt als dieselbe
  assert.equal(raid.confAdd(a.text, line1.replace(UUID1, UUID1.toUpperCase())).changed, false);
  // leere oder fehlende Datei
  assert.equal(raid.confAdd('', line1).text, line1 + '\n');
  // keine gültige Zeile
  assert.throws(() => raid.confAdd(CONF_DEBIAN, 'mdadm: cannot open /dev/md9'), /ARRAY/);
  assert.throws(() => raid.confAdd(CONF_DEBIAN, `ARRAY /dev/md1 UUID=${UUID1}; rm -rf /`), /ARRAY/);
});

test('mdadm.conf: Duplikate aus „--detail --scan | tee -a“ bereinigen', () => {
  // So sah es nach zwei Arrays mit dem alten Code aus
  const broken = CONF_DEBIAN +
    `ARRAY /dev/md0 metadata=1.2 name=srv:0 UUID=${UUID0}\n` +
    `ARRAY /dev/md0 metadata=1.2 name=srv:0 UUID=${UUID0}\n` +
    `ARRAY /dev/md1 metadata=1.2 name=srv:1 UUID=${UUID1}\n` +
    `ARRAY /dev/md/1 metadata=1.2 UUID=${UUID1}\n   devices=/dev/sdd,/dev/sde\n`;
  const r = raid.confDedupe(broken);
  assert.equal(r.removed, 3);
  assert.equal(r.text, CONF_DEBIAN + `ARRAY /dev/md1 metadata=1.2 name=srv:1 UUID=${UUID1}\n`);
  assert.equal(raid.confDedupe(r.text).removed, 0);
  assert.equal(raid.confDedupe(CONF_DEBIAN).text, CONF_DEBIAN);
  // confAdd räumt dabei auch auf
  assert.equal(raid.confAdd(broken, `ARRAY /dev/md1 metadata=1.2 name=srv:1 UUID=${UUID1}`).text, r.text);
});

test('mdadm.conf: Array austragen, samt Folgezeilen', () => {
  const conf = CONF_DEBIAN + `ARRAY /dev/md1 metadata=1.2 UUID=${UUID1}\n   devices=/dev/sdd,/dev/sde\nMAILFROM hearth\n`;
  const r = raid.confRemove(conf, UUID1);
  assert.equal(r.changed, true);
  assert.equal(r.text, CONF_DEBIAN + 'MAILFROM hearth\n');
  assert.equal(raid.confRemove(r.text, UUID1).changed, false);
  assert.equal(raid.confHas(conf, UUID1.toUpperCase()), true);
  assert.equal(raid.confHas(r.text, UUID1), false);
});

test('initramfs: Werkzeug je Distribution', () => {
  assert.deepEqual(raid.initramfsPlan(['mdadm', 'update-initramfs', 'dracut']).argv, ['update-initramfs', '-u']);
  assert.deepEqual(raid.initramfsPlan(['dracut']).argv, ['dracut', '-f']);
  assert.deepEqual(raid.initramfsPlan(['mkinitcpio']).argv, ['mkinitcpio', '-P']);
  assert.equal(raid.initramfsPlan(['mdadm']), null);
});

test('mdstat: Erstsynchronisation mit Prozent und Restzeit', () => {
  const [a] = raid.parseMdstat(MDSTAT_SYNC);
  assert.equal(a.name, 'md0');
  assert.equal(a.level, 'RAID 1');
  assert.deepEqual(a.devices, ['sdc', 'sdb']);
  assert.equal(a.size, 976630464 * 1024);
  assert.equal(a.statusStr, 'UU');
  assert.equal(a.degraded, false);
  assert.deepEqual(a.sync, { kind: 'resync', percent: 12.6, finishMin: 81.7, speedKBs: 175432 });
  const [b] = raid.parseMdstat(MDSTAT_CLEAN);
  assert.equal(b.sync, null);
  const deg = raid.parseMdstat('md2 : active raid5 sdb[0] sdc[1] sdd[3](F)\n      2093056 blocks super 1.2 level 5, 512k chunk, algorithm 2 [3/2] [UU_]\n      \n');
  assert.equal(deg[0].degraded, true);
  assert.deepEqual(deg[0].devices, ['sdb', 'sdc', 'sdd']);
  const ro = raid.parseMdstat('md127 : active (auto-read-only) raid1 sdb[0] sdc[1]\n      1047552 blocks super 1.2 [2/2] [UU]\n');
  assert.equal(ro[0].name, 'md127');
  const inactive = raid.parseMdstat('md3 : inactive sdf[0](S)\n      1046528 blocks super 1.2\n');
  assert.equal(inactive[0].activity, 'inactive');
  assert.equal(inactive[0].level, '–');
});

test('Status: Arrays mit Dateisystem, Mount, fstab und mdadm.conf', () => {
  const st = raid.parseStatus(raidStatus());
  assert.equal(st.mdadm, true);
  assert.deepEqual(st.mkfs, ['ext4', 'xfs']);
  assert.deepEqual(st.initramfs.argv, ['update-initramfs', '-u']);
  assert.equal(st.confPath, '/etc/mdadm/mdadm.conf');
  const [a] = st.arrays;
  assert.equal(a.uuid, UUID0);
  assert.equal(a.fstype, 'ext4');
  assert.deepEqual(a.mountpoints, ['/mnt/md0']);
  assert.equal(a.fsused, 200 * GiB);
  assert.equal(a.fstab, 'hearth');
  assert.equal(a.inConf, true);
  assert.equal(a.detail.disks.length, 2);
  assert.deepEqual(a.detail.disks.map((d) => d.path), ['/dev/sdb', '/dev/sdc']);
});

test('fstab-Zeilen für Arrays: per UUID, nofail, keine Duplikate', () => {
  const fs0 = 'UUID=aaaa-0002 / ext4 defaults 0 1\n';
  const once = disksLib.fstabAdd(fs0, 'f5e1-aaaa', '/mnt/md0', 'ext4');
  assert.equal(once, fs0 + 'UUID=f5e1-aaaa /mnt/md0 ext4 defaults,nofail 0 2 # hearth\n');
  assert.equal(disksLib.fstabAdd(once, 'f5e1-aaaa', '/mnt/md0', 'ext4'), once);
  const two = disksLib.fstabAdd(once, 'f5e1-bbbb', '/mnt/md1', 'xfs');
  assert.equal(two.split('\n').filter((l) => l.includes('# hearth')).length, 2);
  assert.equal(disksLib.fstabRemove(two, { uuid: 'f5e1-aaaa' }), fs0 + 'UUID=f5e1-bbbb /mnt/md1 xfs defaults,nofail 0 2 # hearth\n');
  assert.equal(raid.fstabState(once, 'f5e1-aaaa', '/dev/md0'), 'hearth');
  assert.equal(raid.fstabState('/dev/md0 /data ext4 defaults 0 2\n', 'x', '/dev/md0'), 'other');
  assert.equal(raid.fstabState(fs0, 'f5e1-aaaa', '/dev/md0'), null);
});

function model() {
  return disksLib.buildModel(disksLib.parseStatus(statusText(layout({ sdbParts: [] }))), { protectPaths: ['/srv'] });
}

test('planCreate: Laufwerke wie im Partitionsmanager geschützt', () => {
  const st = raid.parseStatus(raidStatus({ arrays: false }));
  const m = model();
  const code = (b) => { try { raid.planCreate(b, { model: m, status: st }); } catch (e) { return [e.statusCode, e.message]; } return [0]; };
  const ok = { level: 1, mddev: 'md0', devices: ['/dev/sdb', '/dev/sdc'], confirm: 'md0', fs: 'ext4', target: '/mnt/md0' };
  const p = raid.planCreate(ok, { model: m, status: st });
  assert.deepEqual(p.steps.map((s) => s.argv.join(' ')), [
    'wipefs -a /dev/sdb', 'wipefs -a /dev/sdc',
    'mdadm --create /dev/md0 --run --level=1 --metadata=1.2 --raid-devices=2 /dev/sdb /dev/sdc',
  ]);
  assert.deepEqual(p.format, { fs: 'ext4', target: '/mnt/md0' });
  assert.equal(raid.planCreate({ ...ok, format: false }, { model: m, status: st }).format, null);
  assert.equal(raid.planCreate({ ...ok, target: undefined }, { model: m, status: st }).format.target, '/mnt/md0');

  assert.equal(code({ ...ok, devices: ['/dev/sda', '/dev/sdc'] })[0], 403, 'Systemplatte');
  assert.equal(code({ ...ok, devices: ['/dev/sde', '/dev/sdc'] })[0], 403, 'Datenplatte von Hearth');
  assert.equal(code({ ...ok, devices: ['/dev/sdd', '/dev/sdc'] })[0], 409, 'gehört schon zu einem RAID');
  assert.equal(code({ ...ok, devices: ['/dev/sdc', '/dev/sdc'] })[0], 400);
  assert.equal(code({ ...ok, devices: ['/dev/sdc'] })[0], 400);
  assert.equal(code({ ...ok, devices: ['/dev/sdz', '/dev/sdc'] })[0], 404);
  assert.equal(code({ ...ok, level: 5 })[0], 400, 'RAID 5 braucht 3');
  assert.equal(code({ ...ok, level: 7 })[0], 400);
  assert.equal(code({ ...ok, mddev: 'md0; reboot' })[0], 400);
  assert.equal(code({ ...ok, mddev: 'md127' })[0], 400);
  assert.equal(code({ ...ok, confirm: 'md1' })[0], 400, 'Bestätigung');
  assert.equal(code({ ...ok, fs: 'ntfs' })[0], 400);
  assert.equal(code({ ...ok, target: '/etc' })[0], 400);
  assert.equal(code({ ...ok, target: '/mnt/../etc' })[0], 400);
  const stMd0 = raid.parseStatus(raidStatus());
  const codeMd0 = (body) => { try { raid.planCreate(body, { model: m, status: stMd0 }); } catch (e) { return e.statusCode; } return 0; };
  assert.equal(codeMd0(ok), 409, 'md0 gibt es schon');
  assert.equal(codeMd0({ ...ok, mddev: 'md1', confirm: 'md1', target: '/mnt/md0' }), 409, 'Mountpunkt belegt');
  assert.equal(raid.planCreate({ ...ok, mddev: 'md1', confirm: 'md1', target: undefined }, { model: m, status: stMd0 }).format.target, '/mnt/md1');
  assert.equal(raid.suggestTarget('md0', ['/mnt/md0']), '/mnt/md0-2');
  const noXfs = raid.parseStatus(raidStatus({ arrays: false, tools: ['mdadm', 'mkfs.ext4'] }));
  assert.throws(() => raid.planCreate({ ...ok, fs: 'xfs' }, { model: m, status: noXfs }), /mkfs.xfs/);
  const noMdadm = raid.parseStatus(raidStatus({ arrays: false, tools: [] }));
  assert.throws(() => raid.planCreate(ok, { model: m, status: noMdadm }), /mdadm/);
});

test('planDelete: aushängen, stoppen, Superblock löschen; System und fremde fstab-Zeile nicht', () => {
  const st = raid.parseStatus(raidStatus());
  const m = model();
  const a = st.arrays[0];
  const p = raid.planDelete(a, { model: m, confirm: 'md0' });
  assert.deepEqual(p.unmount.map((s) => s.argv.join(' ')), ['umount /mnt/md0']);
  assert.deepEqual(p.stop.argv, ['mdadm', '--stop', '/dev/md0']);
  assert.deepEqual(p.zero.map((s) => s.argv.join(' ')), ['mdadm --zero-superblock /dev/sdb', 'mdadm --zero-superblock /dev/sdc']);
  assert.throws(() => raid.planDelete(a, { model: m, confirm: 'md1' }), /md0/);
  assert.throws(() => raid.planDelete({ ...a, fstab: 'other' }, { model: m, confirm: 'md0' }), (e) => e.statusCode === 409);
  assert.throws(() => raid.planDelete({ ...a, mountpoints: ['/home'] }, { model: m, confirm: 'md0' }), (e) => e.statusCode === 403);
  assert.throws(() => raid.planDelete(null, { model: m, confirm: 'md0' }), (e) => e.statusCode === 404);
});
