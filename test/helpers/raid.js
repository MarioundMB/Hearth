'use strict';
// Beispielausgaben für den RAID-Lese-Befehl aus lib/raid.js.

const GiB = 1024 ** 3;
const UUID0 = '8a5e1c2d:4f3b2a19:0c7d6e5f:11223344';
const UUID1 = '99aa88bb:77cc66dd:55ee44ff:00112233';

const MDSTAT_SYNC = `Personalities : [raid1] [linear] [multipath] [raid0] [raid6] [raid5] [raid4] [raid10]
md0 : active raid1 sdc[1] sdb[0]
      976630464 blocks super 1.2 [2/2] [UU]
      [==>..................]  resync = 12.6% (123456789/976630464) finish=81.7min speed=175432K/sec
      bitmap: 7/8 pages [28KB], 65536KB chunk

unused devices: <none>
`;

const MDSTAT_CLEAN = `Personalities : [raid1]
md0 : active raid1 sdc[1] sdb[0]
      976630464 blocks super 1.2 [2/2] [UU]
      bitmap: 0/8 pages [0KB], 65536KB chunk

unused devices: <none>
`;

const DETAIL0 = `/dev/md0:
           Version : 1.2
     Creation Time : Sun Dec 13 15:00:00 2026
        Raid Level : raid1
        Array Size : 976630464 (931.39 GiB 1000.07 GB)
      Raid Devices : 2
     Total Devices : 2
             State : clean, resyncing
    Active Devices : 2
   Working Devices : 2
    Failed Devices : 0
     Spare Devices : 0
              Name : srv:0  (local to host srv)
              UUID : ${UUID0}

    Number   Major   Minor   RaidDevice State
       0       8       16        0      active sync   /dev/sdb
       1       8       32        1      active sync   /dev/sdc
`;

function raidStatus({ arrays = true, sync = false, tools = ['mdadm', 'update-initramfs', 'mkfs.ext4', 'mkfs.xfs'], conf, fstab } = {}) {
  const mdstat = arrays ? (sync ? MDSTAT_SYNC : MDSTAT_CLEAN) : 'Personalities : [raid1]\nunused devices: <none>\n';
  const md0 = { name: 'md0', path: '/dev/md0', type: 'raid1', fstype: 'ext4', uuid: 'f5e1-aaaa', mountpoints: ['/mnt/md0'], fssize: 900 * GiB, fsused: 200 * GiB };
  const lsblk = { blockdevices: [
    { name: 'sdb', path: '/dev/sdb', type: 'disk', fstype: 'linux_raid_member', mountpoints: [null], children: arrays ? [md0] : [] },
    { name: 'sdc', path: '/dev/sdc', type: 'disk', fstype: 'linux_raid_member', mountpoints: [null], children: arrays ? [md0] : [] },
  ] };
  let out = mdstat;
  out += '@@TOOLS\n' + tools.join('\n') + '\n';
  out += '@@CONFPATH\n/etc/mdadm/mdadm.conf\n';
  out += '@@CONF\n' + (conf != null ? conf : `HOMEHOST <system>\n${arrays ? `ARRAY /dev/md0 metadata=1.2 name=srv:0 UUID=${UUID0}\n` : ''}`) + '\n';
  out += '@@FSTAB\n' + (fstab != null ? fstab : `UUID=aaaa-0002 / ext4 defaults 0 1\n${arrays ? 'UUID=f5e1-aaaa /mnt/md0 ext4 defaults,nofail 0 2 # hearth\n' : ''}`) + '\n';
  out += '@@LSBLK\n' + JSON.stringify(lsblk) + '\n';
  if (arrays) out += `@@DETAIL md0\n${DETAIL0}@@BRIEF md0\nARRAY /dev/md0 metadata=1.2 name=srv:0 UUID=${UUID0}\n`;
  return out;
}

module.exports = { raidStatus, MDSTAT_SYNC, MDSTAT_CLEAN, DETAIL0, UUID0, UUID1 };
