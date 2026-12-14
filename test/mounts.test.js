'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { parseMountinfo, drivesUnder } = require('../lib/mounts');

// So sieht /proc/self/mountinfo im Hearth-Container aus: eigenes overlay als /,
// Bind-Mounts für docker.sock, /mnt/data (DATA_DIR) und /app/repo, und der
// ganze Host unter /host – samt seiner Einhängungen.
const INFO = [
  '600 500 0:60 / / rw,relatime master:1 - overlay overlay rw,lowerdir=/x',
  '601 600 0:62 / /proc rw,nosuid - proc proc rw',
  '602 600 0:63 / /dev rw,nosuid - tmpfs tmpfs rw',
  '610 600 8:2 /srv/hearth-data /mnt/data rw,relatime - ext4 /dev/sda2 rw',
  '611 600 8:2 /home/me/Hearth /app/repo rw,relatime - ext4 /dev/sda2 rw',
  '612 600 0:25 /docker.sock /run/docker.sock rw - tmpfs tmpfs rw',
  '620 600 8:2 / /host rw,relatime - ext4 /dev/sda2 rw,errors=remount-ro',
  '621 620 0:5 / /host/dev rw,nosuid - devtmpfs udev rw',
  '622 620 0:22 / /host/proc rw - proc proc rw',
  '623 620 0:25 / /host/run rw - tmpfs tmpfs rw',
  '624 620 8:1 / /host/boot/efi rw - vfat /dev/sda1 rw',
  '625 620 7:3 / /host/snap/core22/1380 ro - squashfs /dev/loop3 ro',
  '626 620 0:70 / /host/var/lib/docker/overlay2/abc/merged rw - overlay overlay rw',
  '627 620 8:17 / /host/mnt/daten rw,relatime - ext4 /dev/sdb1 rw',
  '628 620 8:33 / /host/mnt/backup\\040platte rw,relatime - xfs /dev/sdc1 rw',
  '629 620 9:0 / /host/raid rw,relatime - ext4 /dev/md0 rw',
  // dieselbe Platte noch einmal per Bind-Mount: kein zweites Laufwerk
  '630 620 8:17 /filme /host/srv/filme rw - ext4 /dev/sdb1 rw',
  // ein Ordner der Systemplatte per Bind-Mount: auch kein Laufwerk
  '631 620 8:2 /var/foo /host/opt/foo rw - ext4 /dev/sda2 rw',
  '632 620 8:49 / /host/media/usb rw - exfat /dev/sdd1 rw',
  '633 620 0:80 / /host/mnt/nas rw - nfs4 nas:/share rw',
].join('\n');

test('parseMountinfo: Felder und Oktal-Escapes', () => {
  const m = parseMountinfo(INFO);
  assert.strictEqual(m.length, 20);
  const b = m.find((e) => e.dev === '8:33');
  assert.deepStrictEqual(b, { dev: '8:33', root: '/', mount: '/host/mnt/backup platte', fstype: 'xfs', source: '/dev/sdc1' });
  assert.deepStrictEqual(parseMountinfo('kaputt\n\n'), []);
});

test('drivesUnder /host: Systemplatte plus echte Platten, sonst nichts', () => {
  const d = drivesUnder(parseMountinfo(INFO), '/host');
  assert.deepStrictEqual(d.map((x) => [x.path, x.name, x.root]), [
    ['/', 'host', true],
    ['/media/usb', 'usb', false],
    ['/mnt/backup platte', 'backup platte', false],
    ['/mnt/daten', 'daten', false],
    ['/mnt/nas', 'nas', false],
    ['/raid', 'raid', false],
  ]);
  assert.strictEqual(d[0].fstype, 'ext4');
  assert.strictEqual(d[0].mount, '/host');
  assert.strictEqual(d[3].mount, '/host/mnt/daten');
});

test('drivesUnder /mnt (Standard): Datenordner als Laufwerk, Wurzel ist overlay', () => {
  const d = drivesUnder(parseMountinfo(INFO), '/mnt');
  assert.deepStrictEqual(d.map((x) => [x.path, x.fstype, x.root]), [
    ['/', 'overlay', true],
    ['/data', 'ext4', false],
  ]);
});

test('drivesUnder: Bind-Mount eines Ordners bevorzugt keine Einhängung der Wurzel', () => {
  const d = drivesUnder(parseMountinfo([
    '1 0 0:60 / / rw - overlay overlay rw',
    '2 1 8:17 /filme /files/a rw - ext4 /dev/sdb1 rw',
    '3 1 8:17 / /files/z/daten rw - ext4 /dev/sdb1 rw',
  ].join('\n')), '/files/');
  assert.deepStrictEqual(d.map((x) => x.path), ['/', '/z/daten']);
});

test('drivesUnder: ohne mountinfo bleibt die Wurzel', () => {
  const d = drivesUnder([], '/host');
  assert.deepStrictEqual(d.map((x) => [x.path, x.root]), [['/', true]]);
});

test('GET /api/files/volumes: Wurzel zuerst, mit Füllstand; Ordner sind keine Laufwerke mehr', async (t) => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { startServer } = require('./helpers/server');
  // Leere mountinfo: unter Windows gibt es keine, unter Linux soll der Test
  // nicht von den Platten der Maschine abhängen.
  const info = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-mi-')), 'mountinfo');
  fs.writeFileSync(info, '');
  const srv = await startServer({ env: { HEARTH_MOUNTINFO: info } });
  t.after(() => srv.stop());
  fs.mkdirSync(path.join(srv.dir, 'files', 'boot'), { recursive: true });
  fs.mkdirSync(path.join(srv.dir, 'files', 'etc'), { recursive: true });
  const r = await srv.request('GET', '/api/files/volumes');
  assert.strictEqual(r.status, 200, r.text);
  assert.strictEqual(r.body.volumes.length, 1);
  const [root] = r.body.volumes;
  assert.strictEqual(root.root, true);
  assert.strictEqual(root.path, '/');
  assert.ok(root.total > 0 && root.used >= 0 && root.used <= root.total, JSON.stringify(root));
});
