'use strict';

// Partitionsmanager: Laufwerke lesen, Schutzregeln, Befehle bauen.
//
// Alles hier ist reine Logik ohne Ausführung. Befehle sind argv-Arrays (keine
// Shell), der Server führt sie per nsenter im Host aus. Vor jeder Änderung
// liest der Server den Zustand neu und prüft die Regeln hier gegen diesen
// frischen Stand, nie gegen das, was der Browser geschickt hat.

const MIB = 1024 * 1024;
const MIN_GAP = 16 * MIB;          // kleinere Lücken (GPT-Ende, Ausrichtung) nicht anzeigen
const ALIGN_SECTORS_BYTES = MIB;   // Partitionen auf 1 MiB ausrichten

// Mountpunkte, deren Platte Hearth nie verändert
const SYSTEM_MOUNTS = ['/', '/boot', '/boot/efi', '/boot/firmware', '/efi', '/usr', '/var', '/home', '/opt', '/var/lib/docker'];

const FS = {
  ext4:  { label: 16, mkfs: (dev, l) => ['mkfs.ext4', '-F', ...(l ? ['-L', l] : []), dev], gpt: 'linux', dos: '83' },
  xfs:   { label: 12, mkfs: (dev, l) => ['mkfs.xfs', '-f', ...(l ? ['-L', l] : []), dev], gpt: 'linux', dos: '83' },
  btrfs: { label: 32, mkfs: (dev, l) => ['mkfs.btrfs', '-f', ...(l ? ['-L', l] : []), dev], gpt: 'linux', dos: '83' },
  exfat: { label: 15, mkfs: (dev, l) => ['mkfs.exfat', ...(l ? ['-L', l] : []), dev], gpt: 'data', dos: '7' },
  vfat:  { label: 11, mkfs: (dev, l) => ['mkfs.vfat', '-F', '32', ...(l ? ['-n', l.toUpperCase()] : []), dev], gpt: 'data', dos: 'c' },
  ntfs:  { label: 32, mkfs: (dev, l) => ['mkfs.ntfs', '-Q', '-F', ...(l ? ['-L', l] : []), dev], gpt: 'data', dos: '7' },
};
const GPT_TYPES = { linux: '0FC63DAF-8483-4772-8E79-3D69D8477DE4', data: 'EBD0A0A2-B9E5-4433-87C0-68B6B72699C7' };
const MOUNTABLE = new Set(['ext4', 'ext3', 'ext2', 'xfs', 'btrfs', 'exfat', 'vfat', 'ntfs', 'f2fs']);
const DOS_EXTENDED = new Set(['5', 'f', '85']);
const FSTAB_MARK = '# hearth';

// Ein fester Lese-Befehl ohne Eingaben von außen: Baum, Swap, mkfs-Werkzeuge
// und je Platte die Partitionstabelle.
const STATUS_SCRIPT = [
  'lsblk -J -b -O 2>/dev/null',
  "echo '@@SWAPS'",
  'cat /proc/swaps 2>/dev/null',
  "echo '@@FSTAB'",
  'cat /etc/fstab 2>/dev/null',
  "echo '@@BLKID'",
  'blkid -c /dev/null -o export 2>/dev/null',
  "echo '@@MKFS'",
  'for f in ext4 xfs btrfs exfat vfat ntfs; do command -v mkfs.$f >/dev/null 2>&1 && echo $f; done',
  'lsblk -dnpo NAME,TYPE 2>/dev/null | while read n t; do case "$t" in disk|loop) echo "@@PT $n"; sfdisk --json "$n" 2>/dev/null;; esac; done',
].join('\n');
const STATUS_ARGV = ['sh', '-c', STATUS_SCRIPT];

const FSTAB_WRITE_ARGV = ['sh', '-c', 'cp /etc/fstab /etc/fstab.hearth-bak && cat > /etc/fstab.hearth-new && mv /etc/fstab.hearth-new /etc/fstab'];

function fail(code, msg, status = 400) { const e = new Error(msg); e.code = code; e.statusCode = status; return e; }

// ── Lesen ───────────────────────────────────────────────────────────────────
function parseStatus(text) {
  const out = { lsblk: null, swaps: [], fstab: '', blkid: {}, mkfs: [], pt: {} };
  const s = String(text || '');
  const iSw = s.indexOf('@@SWAPS');
  const iFs = s.indexOf('@@FSTAB');
  const iMk = s.indexOf('@@MKFS');
  if (iSw < 0 || iFs < 0 || iMk < 0) throw fail('status', 'Unerwartete Ausgabe beim Lesen der Laufwerke', 502);
  try { out.lsblk = JSON.parse(s.slice(0, iSw)); } catch (_) { throw fail('status', 'lsblk lieferte kein JSON', 502); }
  const iBl = s.indexOf('@@BLKID');
  out.fstab = s.slice(iFs + 8, iBl > iFs ? iBl : iMk).replace(/\n$/, '');
  if (iBl > iFs) out.blkid = parseBlkid(s.slice(iBl + 8, iMk));
  out.swaps = s.slice(iSw + 7, iFs).split('\n').slice(1).map((l) => l.trim().split(/\s+/)[0]).filter((p) => p && p.startsWith('/'));
  const rest = s.slice(iMk + 6);
  const parts = rest.split(/^@@PT /m);
  out.mkfs = parts[0].split('\n').map((x) => x.trim()).filter((x) => FS[x]);
  for (const chunk of parts.slice(1)) {
    const nl = chunk.indexOf('\n');
    const dev = (nl < 0 ? chunk : chunk.slice(0, nl)).trim();
    const body = nl < 0 ? '' : chunk.slice(nl + 1).trim();
    let pt = null;
    if (body) { try { pt = JSON.parse(body).partitiontable || null; } catch (_) { pt = null; } }
    out.pt[dev] = pt;
  }
  return out;
}

// blkid -o export: Blöcke aus KEY=value, getrennt durch Leerzeilen
function parseBlkid(text) {
  const map = {};
  for (const block of String(text || '').split(/\n\s*\n/)) {
    const o = {};
    for (const line of block.split('\n')) {
      const m = /^([A-Z_]+)=(.*)$/.exec(line.trim());
      if (m) o[m[1]] = m[2];
    }
    if (o.DEVNAME) map[o.DEVNAME] = o;
  }
  return map;
}

// Fehlende Angaben (ohne udev, oder direkt nach mkfs) aus blkid ergänzen
function fillFromBlkid(n, blkid) {
  const b = blkid[n.path || '/dev/' + n.name];
  if (b) {
    if (!n.fstype && b.TYPE) n.fstype = b.TYPE;
    if (!n.uuid && b.UUID) n.uuid = b.UUID;
    if (!n.label && b.LABEL) n.label = b.LABEL;
    if (!n.partuuid && b.PARTUUID) n.partuuid = b.PARTUUID;
  }
  for (const c of n.children || []) fillFromBlkid(c, blkid);
}

const num = (v) => (v == null || v === '' ? null : Number(v));
const bool = (v) => v === true || v === 1 || v === '1';
function mountsOf(n) {
  const list = Array.isArray(n.mountpoints) ? n.mountpoints : n.mountpoint != null ? [n.mountpoint] : [];
  return list.filter((m) => typeof m === 'string' && m && m !== '[SWAP]');
}
function subtreeMounts(n) { return mountsOf(n).concat(...(n.children || []).map(subtreeMounts)); }
function partNumber(path) { const m = /(\d+)$/.exec(path || ''); return m ? Number(m[1]) : null; }

// Steht die Partition in /etc/fstab? 'hearth' = eigene Zeile, 'other' = vom Nutzer
function fstabOf(fstab, n) {
  let res = null;
  for (const raw of String(fstab || '').split('\n')) {
    const l = raw.trim();
    if (!l || l.startsWith('#')) continue;
    const src = l.split(/\s+/)[0];
    const hit = (n.uuid && (src === `UUID=${n.uuid}` || src === `/dev/disk/by-uuid/${n.uuid}`)) ||
      (n.path && src === n.path) || (n.label && src === `LABEL=${n.label}`) ||
      (n.partuuid && src === `PARTUUID=${n.partuuid}`);
    if (!hit) continue;
    if (l.includes(FSTAB_MARK)) res = res || 'hearth'; else return 'other';
  }
  return res;
}

function useOf(n, swaps) {
  if (mountsOf(n).length) return 'mounted';
  if (swaps.includes(n.path)) return 'swap';
  const kids = n.children || [];
  if (n.fstype === 'linux_raid_member' || kids.some((k) => /^raid/.test(k.type || ''))) return 'raid';
  if (n.fstype === 'LVM2_member' || kids.some((k) => k.type === 'lvm')) return 'lvm';
  if (n.fstype === 'crypto_LUKS' && kids.length) return 'crypt';
  if (kids.length) return 'holder';
  return null;
}

function kindOf(d) {
  if (d.type === 'loop') return 'loop';
  if (d.tran === 'nvme' || /^nvme/.test(d.name || '')) return 'nvme';
  if (d.tran === 'usb' || bool(d.rm) || bool(d.hotplug)) return 'usb';
  if (d.rota === false || d.rota === '0' || d.rota === 0) return 'ssd';
  if (d.rota === true || d.rota === '1' || d.rota === 1) return 'hdd';
  return 'other';
}

// Welche Mountpunkte schützen eine Platte? Systempfade direkt, dazu für jeden
// geschützten Pfad (Hearth-Daten, Docker) der Mount mit dem längsten Präfix.
function protectedMounts(allMounts, protectPaths) {
  const set = new Set(SYSTEM_MOUNTS.filter((m) => allMounts.includes(m)));
  for (const p of protectPaths || []) {
    if (!p) continue;
    let best = null;
    for (const m of allMounts) {
      if (p === m || p.startsWith(m.endsWith('/') ? m : m + '/')) { if (!best || m.length > best.length) best = m; }
    }
    if (best) set.add(best);
  }
  return set;
}

function gapsOf(pt, diskSize, sectorSize) {
  if (!pt) return [];
  const ss = Number(pt.sectorsize) || sectorSize || 512;
  const total = Math.floor(diskSize / ss);
  const align = Math.max(1, Math.round(ALIGN_SECTORS_BYTES / ss));
  const first = pt.label === 'gpt' ? Number(pt.firstlba) || 2048 : align;
  const last = pt.label === 'gpt' ? Number(pt.lastlba) || total - 34 : total - 1;
  const ranges = (pt.partitions || [])
    .map((p) => ({ start: Number(p.start), end: Number(p.start) + Number(p.size) - 1 }))
    .filter((r) => Number.isFinite(r.start) && r.end >= r.start)
    .sort((a, b) => a.start - b.start);
  const gaps = [];
  let cur = first;
  const push = (a, b) => {
    const s = Math.ceil(a / align) * align;
    const e = Math.floor((b + 1) / align) * align - 1; // letzter Sektor, ausgerichtet
    if (e >= s && (e - s + 1) * ss >= MIN_GAP) gaps.push({ startSector: s, sectors: e - s + 1, start: s * ss, size: (e - s + 1) * ss });
  };
  for (const r of ranges) {
    if (r.start > cur) push(cur, Math.min(r.start - 1, last));
    cur = Math.max(cur, r.end + 1);
  }
  if (cur <= last) push(cur, last);
  return gaps;
}

// Das Modell für Browser und Prüfungen.
function buildModel(status, opts = {}) {
  const { showLoop = false, protectPaths = [] } = opts;
  const devs = (status.lsblk && status.lsblk.blockdevices) || [];
  if (status.blkid) for (const d of devs) fillFromBlkid(d, status.blkid);
  const allMounts = [].concat(...devs.map(subtreeMounts));
  const prot = protectedMounts(allMounts, protectPaths);
  const disks = [];
  for (const d of devs) {
    if (!(d.type === 'disk' || (showLoop && d.type === 'loop'))) continue;
    if (/^(zram|ram)\d/.test(d.name || '')) continue;
    const size = num(d.size) || 0;
    if (!size) continue;
    if (d.type === 'loop' && bool(d.ro)) continue; // schreibgeschützte Images (Snaps …)
    const path = d.path || '/dev/' + d.name;
    const sectorSize = num(d['log-sec']) || 512;
    const pt = status.pt[path] || null;
    const ptParts = new Map(((pt && pt.partitions) || []).map((p) => [p.node, p]));
    const sysWhy = [...new Set(subtreeMounts(d).filter((m) => prot.has(m)))];
    const children = d.children || [];
    const table = pt ? pt.label : (d.pttype || null);

    const toPart = (n, whole) => {
      const ptp = ptParts.get(n.path) || null;
      const use = useOf(n, status.swaps);
      return {
        name: n.name, path: n.path || '/dev/' + n.name, whole: !!whole,
        number: whole ? null : partNumber(n.path || n.name),
        size: num(n.size) || 0,
        startSector: ptp ? Number(ptp.start) : null,
        fstype: n.fstype || null, fsver: n.fsver || null, label: n.label || null, uuid: n.uuid || null,
        partlabel: n.partlabel || null, parttype: n.parttypename || null,
        extended: !!(ptp && pt.label === 'dos' && DOS_EXTENDED.has(String(ptp.type).toLowerCase())),
        mountpoints: mountsOf(n), fssize: num(n.fssize), fsused: num(n.fsused), fsavail: num(n.fsavail),
        use, system: sysWhy.length > 0 && subtreeMounts(n).some((m) => prot.has(m)),
        mountable: MOUNTABLE.has(n.fstype || ''),
        fstab: fstabOf(status.fstab, n),
      };
    };

    let parts;
    if (!table && (d.fstype || children.length === 0 && mountsOf(d).length)) parts = [toPart({ ...d, path }, true)];
    else parts = children.filter((c) => c.type === 'part').map((c) => toPart(c, false));
    const flat = (n) => [n].concat(...(n.children || []).map(flat));
    // Logische Partitionen liegen in der erweiterten; sie kommen trotzdem in die Liste
    parts.sort((a, b) => (a.startSector ?? 0) - (b.startSector ?? 0));
    const gaps = table ? gapsOf(pt, size, sectorSize) : [];
    const segments = [];
    for (const p of parts.filter((x) => !x.extended)) segments.push({ kind: 'part', ...p });
    for (const g of gaps) segments.push({ kind: 'free', ...g });
    segments.sort((a, b) => (a.kind === 'part' ? (a.startSector ?? 0) : a.startSector) - (b.kind === 'part' ? (b.startSector ?? 0) : b.startSector));

    const inUse = parts.some((p) => p.use) || !!useOf({ ...d, path, children: [] }, status.swaps) || flat(d).slice(1).some((n) => n.type !== 'part');
    const primaries = ((pt && pt.partitions) || []).length;
    disks.push({
      name: d.name, path, size, sectorSize, model: (d.model || '').trim() || null, serial: d.serial || null,
      tran: d.tran || null, kind: kindOf(d), removable: bool(d.rm) || bool(d.hotplug), readOnly: bool(d.ro),
      table, system: sysWhy.length > 0, systemWhy: sysWhy, inUse,
      parts, segments,
      canNewTable: !sysWhy.length && !inUse && !bool(d.ro) && !parts.some((p) => p.fstab === 'other'),
      canCreate: !sysWhy.length && !bool(d.ro) && !!table && gaps.length > 0 && !(table === 'dos' && primaries >= 4),
    });
  }
  return { disks, mkfs: status.mkfs || [] };
}

// ── Finden und prüfen ──────────────────────────────────────────────────────
function findDisk(model, name) {
  const d = model.disks.find((x) => x.name === name);
  if (!d) throw fail('notFound', 'Laufwerk nicht gefunden', 404);
  return d;
}
function findPart(model, name) {
  for (const d of model.disks) {
    const p = d.parts.find((x) => x.name === name);
    if (p) return { disk: d, part: p };
  }
  throw fail('notFound', 'Partition nicht gefunden', 404);
}
const USE_TEXT = { mounted: 'ist eingehängt', swap: 'wird als Swap benutzt', raid: 'gehört zu einem RAID', lvm: 'gehört zu LVM', crypt: 'ist verschlüsselt geöffnet', holder: 'wird von einem anderen Gerät benutzt' };
function assertWritable(disk) {
  if (disk.system) throw fail('system', `${disk.path} ist die Systemplatte (${disk.systemWhy.join(', ')}). Hearth ändert sie nicht.`, 403);
  if (disk.readOnly) throw fail('readOnly', `${disk.path} ist schreibgeschützt.`, 403);
}
function assertPartFree(part) {
  if (part.system) throw fail('system', `${part.path} gehört zum System. Hearth ändert sie nicht.`, 403);
  if (part.use) throw fail('inUse', `${part.path} ${USE_TEXT[part.use]}.`, 409);
  if (part.fstab === 'other') throw fail('fstab', `${part.path} steht in /etc/fstab (nicht von Hearth). Entferne den Eintrag zuerst.`, 409);
}
function assertConfirm(confirm, expected) {
  if (String(confirm || '').trim() !== expected) throw fail('confirm', `Zur Bestätigung „${expected}“ eingeben.`);
}

function validFs(fs, mkfs) {
  if (fs == null || fs === '' || fs === 'none') return null;
  if (!FS[fs]) throw fail('fs', 'Unbekanntes Dateisystem');
  if (mkfs && !mkfs.includes(fs)) throw fail('fs', `mkfs.${fs} ist auf dem Server nicht installiert`);
  return fs;
}
function validLabel(label, fs) {
  const l = String(label == null ? '' : label).trim();
  if (!l) return '';
  if (!/^[A-Za-z0-9_-]+$/.test(l)) throw fail('label', 'Bezeichnung: nur Buchstaben, Ziffern, - und _');
  const max = fs && FS[fs] ? FS[fs].label : 16;
  if (l.length > max) throw fail('label', `Bezeichnung: höchstens ${max} Zeichen für ${fs}`);
  return l;
}

// Mountziel unter /mnt, ohne Kollision mit bestehenden Mounts
function mountTarget(part, model) {
  const base = (part.label || part.name).replace(/[^A-Za-z0-9._-]/g, '-').replace(/^[.-]+/, '') || part.name;
  const used = new Set([].concat(...model.disks.map((d) => [].concat(...d.parts.map((p) => p.mountpoints)))));
  let t = `/mnt/${base}`;
  for (let i = 2; used.has(t); i++) t = `/mnt/${base}-${i}`;
  return t;
}

// ── Befehle ────────────────────────────────────────────────────────────────
function planNewTable(disk) {
  return [
    { argv: ['wipefs', '-a', disk.path] },
    { argv: ['sfdisk', '--wipe', 'always', disk.path], input: 'label: gpt\n' },
  ];
}

function planCreate(disk, { startSector, size, fs }) {
  const ss = disk.sectorSize;
  const gaps = disk.segments.filter((s) => s.kind === 'free');
  const g = gaps.find((x) => x.startSector === Number(startSector));
  if (!g) throw fail('gap', 'Dieser freie Bereich existiert nicht mehr. Lade neu.', 409);
  const align = Math.max(1, Math.round(ALIGN_SECTORS_BYTES / ss));
  let sectors = g.sectors;
  if (size != null && size !== '') {
    const want = Number(size);
    if (!Number.isFinite(want) || want < MIB) throw fail('size', 'Größe: mindestens 1 MiB');
    sectors = Math.floor(want / ss / align) * align;
    if (sectors > g.sectors) throw fail('size', 'Größer als der freie Bereich');
    if (sectors < align) throw fail('size', 'Größe: mindestens 1 MiB');
  }
  const kind = fs ? FS[fs][disk.table === 'gpt' ? 'gpt' : 'dos'] : (disk.table === 'gpt' ? 'linux' : '83');
  const type = disk.table === 'gpt' ? (GPT_TYPES[kind] || kind) : kind;
  return {
    startSector: g.startSector,
    sectors,
    steps: [{ argv: ['sfdisk', '--append', '--wipe-partitions', 'always', disk.path], input: `start=${g.startSector}, size=${sectors}, type=${type}\n` }],
  };
}

function planDelete(disk, part) {
  if (part.whole || part.number == null) throw fail('whole', 'Diese Partition lässt sich nicht einzeln löschen.');
  return [{ argv: ['sfdisk', '--delete', disk.path, String(part.number)] }];
}

function planFormat(part, fs, label) {
  return [
    { argv: ['wipefs', '-a', part.path] },
    { argv: FS[fs].mkfs(part.path, label), timeout: 10 * 60_000 },
  ];
}

function planMount(part, target) {
  if (!/^\/mnt\/[A-Za-z0-9._-]+$/.test(target)) throw fail('target', 'Ungültiges Ziel');
  return [{ argv: ['mkdir', '-p', target] }, { argv: ['mount', part.path, target] }];
}

function planUnmount(part) {
  return part.mountpoints.map((m) => ({ argv: ['umount', m] }));
}

// fstab: nur eigene Zeilen (Kommentar „# hearth“) anfassen
function fstabLine(uuid, target, fstype) {
  const pass = ['vfat', 'exfat', 'ntfs'].includes(fstype) ? 0 : 2;
  return `UUID=${uuid} ${target} ${fstype} defaults,nofail 0 ${pass} ${FSTAB_MARK}`;
}
function fstabAdd(text, uuid, target, fstype) {
  if (!/^[0-9A-Fa-f-]{4,64}$/.test(uuid || '')) throw fail('uuid', 'Partition hat keine UUID');
  if (!/^\/[^\s#]+$/.test(target || '')) throw fail('target', 'Dieser Mountpunkt passt nicht in /etc/fstab');
  if (!/^[a-z0-9]+$/.test(fstype || '')) throw fail('fs', 'Unbekanntes Dateisystem');
  const lines = fstabRemove(text, { uuid, target }).replace(/\n*$/, '').split('\n');
  lines.push(fstabLine(uuid, target, fstype));
  return lines.join('\n').replace(/^\n+/, '') + '\n';
}
function fstabRemove(text, { uuid, target }) {
  return String(text || '').split('\n').filter((l) => {
    if (!l.includes(FSTAB_MARK)) return true;
    const f = l.trim().split(/\s+/);
    return !((uuid && f[0] === `UUID=${uuid}`) || (target && f[1] === target));
  }).join('\n');
}
function fstabHas(text, uuid) {
  return String(text || '').split('\n').some((l) => l.includes(FSTAB_MARK) && l.trim().split(/\s+/)[0] === `UUID=${uuid}`);
}

module.exports = {
  STATUS_ARGV, FSTAB_WRITE_ARGV, FS, MOUNTABLE, MIB, SYSTEM_MOUNTS,
  parseStatus, buildModel, gapsOf, findDisk, findPart, assertWritable, assertPartFree, assertConfirm,
  validFs, validLabel, mountTarget, planNewTable, planCreate, planDelete, planFormat, planMount, planUnmount,
  fstabAdd, fstabRemove, fstabHas, fstabLine,
};
