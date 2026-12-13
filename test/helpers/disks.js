'use strict';

// Beispiel-Laufwerke für Partitionsmanager-Tests, im Format des Lese-Befehls
// aus lib/disks.js (lsblk -J -b -O, /proc/swaps, /etc/fstab, mkfs, sfdisk --json).

const GiB = 1024 ** 3;
const S = 512;

function part(name, size, extra = {}) {
  return { name, path: `/dev/${name}`, type: 'part', size, 'log-sec': S, fstype: null, label: null, uuid: null, mountpoints: [null], ...extra };
}

function layout({ sdbParts, sdbTable = true } = {}) {
  const sdb1 = part('sdb1', 100 * GiB, { fstype: 'ext4', label: 'daten', uuid: '1111-aaaa-2222', mountpoints: ['/mnt/daten'], fssize: 98 * GiB, fsused: 40 * GiB, fsavail: 58 * GiB });
  const sdb2 = part('sdb2', 50 * GiB, { fstype: 'ext4', label: 'archiv', uuid: '3333-bbbb-4444' });
  const sdbKids = sdbParts || [sdb1, sdb2];
  const blockdevices = [
    { name: 'loop0', path: '/dev/loop0', type: 'loop', size: 100 * 1024 * 1024, ro: true, 'log-sec': S, mountpoints: ['/snap/core/1'] },
    { name: 'sda', path: '/dev/sda', type: 'disk', size: 256 * GiB, model: 'Samsung SSD 870', rota: false, tran: 'sata', 'log-sec': S, pttype: 'gpt', mountpoints: [null],
      children: [
        part('sda1', 512 * 1024 * 1024, { fstype: 'vfat', uuid: 'AAAA-0001', mountpoints: ['/boot/efi'] }),
        part('sda2', 200 * GiB, { fstype: 'ext4', uuid: 'aaaa-0002', mountpoints: ['/'] }),
        part('sda3', 8 * GiB, { fstype: 'swap', uuid: 'aaaa-0003', mountpoints: ['[SWAP]'] }),
      ] },
    { name: 'sdb', path: '/dev/sdb', type: 'disk', size: 500 * GiB, model: 'WDC WD5000', rota: true, tran: 'sata', 'log-sec': S, pttype: sdbTable ? 'gpt' : null, mountpoints: [null], children: sdbTable ? sdbKids : undefined },
    { name: 'sdc', path: '/dev/sdc', type: 'disk', size: 32 * GiB, model: 'USB Stick', rota: false, tran: 'usb', rm: true, 'log-sec': S, mountpoints: [null] },
    { name: 'sdd', path: '/dev/sdd', type: 'disk', size: 1000 * GiB, model: 'RAID Disk', rota: true, tran: 'sata', 'log-sec': S, fstype: 'linux_raid_member', mountpoints: [null],
      children: [{ name: 'md0', path: '/dev/md0', type: 'raid1', size: 999 * GiB, fstype: 'ext4', mountpoints: ['/mnt/raid'] }] },
    { name: 'sde', path: '/dev/sde', type: 'disk', size: 120 * GiB, model: 'Data SSD', rota: false, tran: 'sata', 'log-sec': S, pttype: 'gpt', mountpoints: [null],
      children: [part('sde1', 119 * GiB, { fstype: 'ext4', uuid: 'eeee-0001', mountpoints: ['/srv'] })] },
    { name: 'zram0', path: '/dev/zram0', type: 'disk', size: 4 * GiB, mountpoints: ['[SWAP]'] },
  ];
  const sectors = (b) => Math.floor(b / S);
  const pt = {
    '/dev/sda': { label: 'gpt', firstlba: 2048, lastlba: sectors(256 * GiB) - 34, sectorsize: S, partitions: [
      { node: '/dev/sda1', start: 2048, size: sectors(512 * 1024 * 1024) },
      { node: '/dev/sda2', start: 2048 + sectors(512 * 1024 * 1024), size: sectors(200 * GiB) },
      { node: '/dev/sda3', start: 2048 + sectors(512 * 1024 * 1024) + sectors(200 * GiB), size: sectors(8 * GiB) },
    ] },
    '/dev/sdb': sdbTable ? { label: 'gpt', firstlba: 2048, lastlba: sectors(500 * GiB) - 34, sectorsize: S, partitions: sdbKids.map((p, i) => ({
      node: p.path, start: i === 0 ? 2048 : 2048 + sectors(100 * GiB) + sectors(10 * GiB), size: sectors(p.size),
    })) } : null,
    '/dev/sdc': null,
    '/dev/sdd': null,
    '/dev/sde': { label: 'gpt', firstlba: 2048, lastlba: sectors(120 * GiB) - 34, sectorsize: S, partitions: [{ node: '/dev/sde1', start: 2048, size: sectors(119 * GiB) }] },
  };
  return { blockdevices, pt };
}

function statusText(l, { fstab = 'UUID=aaaa-0002 / ext4 defaults 0 1\nUUID=1111-aaaa-2222 /mnt/daten ext4 defaults,nofail 0 2 # hearth\n', mkfs = ['ext4', 'vfat'] } = {}) {
  let out = JSON.stringify({ blockdevices: l.blockdevices }) + '\n';
  out += '@@SWAPS\nFilename Type Size Used Priority\n/dev/sda3 partition 8388604 0 -2\n/dev/zram0 partition 4194300 0 100\n';
  out += '@@FSTAB\n' + fstab + '\n';
  out += '@@MKFS\n' + mkfs.join('\n') + '\n';
  for (const [dev, pt] of Object.entries(l.pt)) {
    out += `@@PT ${dev}\n` + (pt ? JSON.stringify({ partitiontable: pt }) + '\n' : '');
  }
  return out;
}

module.exports = { GiB, S, part, layout, statusText };
