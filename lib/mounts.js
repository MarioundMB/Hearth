'use strict';
/**
 * Laufwerke für die Seitenleiste des Dateimanagers.
 *
 * Früher war jeder Ordner der obersten Ebene ein „Volume“ und bekam den
 * Füllstand des Dateisystems, auf dem er liegt. Mit FILES_ROOT=/host zeigte
 * so /boot, /etc, /proc … alle dieselbe Systemplatte, und Platten, die tiefer
 * eingehängt sind (/mnt/daten, /media/usb), fehlten ganz.
 *
 * Jetzt kommen die Einträge aus /proc/self/mountinfo: FILES_ROOT selbst plus
 * jedes echte Dateisystem darunter, je Gerät einmal.
 */
const path = require('path');

// Dateisysteme, auf denen Nutzerdaten liegen. Alles andere (proc, sysfs,
// tmpfs, overlay, squashfs, cgroup …) ist Systemkram.
const DATA_FS = new Set([
  'ext2', 'ext3', 'ext4', 'xfs', 'btrfs', 'zfs', 'bcachefs', 'f2fs', 'jfs', 'reiserfs',
  'vfat', 'exfat', 'ntfs', 'ntfs3', 'fuseblk', 'hfsplus',
  'nfs', 'nfs4', 'cifs', 'smb3',
  'fuse.mergerfs', 'fuse.sshfs', 'fuse.rclone', 'fuse.gocryptfs',
]);

// Unter FILES_ROOT nie als Laufwerk zeigen: Boot-Partitionen und alles, was
// Docker, Snap und Co. selbst einhängen.
const SKIP_PREFIXES = ['/boot', '/efi', '/proc', '/sys', '/dev', '/run', '/snap',
  '/var/lib/docker', '/var/lib/containers', '/var/snap'];

// mountinfo kodiert Leerzeichen, Tab, Zeilenumbruch und Backslash oktal (\040).
function unescape(s) {
  return s.replace(/\\([0-7]{3})/g, (_, o) => String.fromCharCode(parseInt(o, 8)));
}

/** Zerlegt /proc/self/mountinfo in { dev, root, mount, fstype, source }. */
function parseMountinfo(text) {
  const out = [];
  for (const line of String(text || '').split('\n')) {
    if (!line.trim()) continue;
    const sep = line.indexOf(' - ');
    if (sep < 0) continue;
    const a = line.slice(0, sep).split(' ');
    const b = line.slice(sep + 3).split(' ');
    if (a.length < 5 || b.length < 2) continue;
    out.push({
      dev: a[2],
      root: unescape(a[3]),
      mount: unescape(a[4]),
      fstype: b[0],
      source: unescape(b[1]),
    });
  }
  return out;
}

function under(p, base) {
  return p === base || p.startsWith(base === '/' ? '/' : base + '/');
}

/**
 * Wählt die Laufwerke unter filesRoot aus.
 * Rückgabe: [{ mount, path, name, fstype, source, root: bool }], die Wurzel zuerst,
 * danach nach Pfad sortiert. `path` ist relativ zu filesRoot ('/' für die Wurzel).
 */
function drivesUnder(entries, filesRoot) {
  const base = path.posix.normalize(filesRoot || '/').replace(/\/+$/, '') || '/';
  const rel = (m) => (m === base ? '/' : '/' + path.posix.relative(base, m));
  const byDev = new Map();
  for (const e of entries) {
    if (!DATA_FS.has(e.fstype)) continue;
    if (!under(e.mount, base) || e.mount === base) continue;
    const r = rel(e.mount);
    if (SKIP_PREFIXES.some((p) => under(r, p))) continue;
    const prev = byDev.get(e.dev);
    // Pro Gerät einmal. Bevorzugt die Einhängung der Dateisystem-Wurzel
    // (root '/'), sonst den kürzesten Pfad – Bind-Mounts desselben Geräts
    // sollen nicht als eigene Platten auftauchen.
    const score = (x) => [x.root === '/' ? 0 : 1, x.mount.split('/').length, x.mount];
    if (!prev || cmp(score(e), score(prev)) < 0) byDev.set(e.dev, e);
  }
  // Ein Laufwerk, dessen Gerät auch die Wurzel trägt, ist nur ein Bind-Mount
  // der Wurzel – kein eigenes Laufwerk.
  const rootDev = (rootEntry(entries, base) || {}).dev;
  const drives = [...byDev.values()]
    .filter((e) => e.dev !== rootDev)
    .map((e) => ({
      mount: e.mount,
      path: rel(e.mount),
      name: path.posix.basename(e.mount),
      fstype: e.fstype,
      source: e.source,
      root: false,
    }))
    .sort((x, y) => x.path.localeCompare(y.path));
  const r = rootEntry(entries, base) || {};
  return [{ mount: base, path: '/', name: path.posix.basename(base) || '/', fstype: r.fstype || '', source: r.source || '', root: true }, ...drives];
}

// Der Eintrag, auf dem filesRoot liegt: die längste Einhängung, die es enthält.
function rootEntry(entries, base) {
  let best = null;
  for (const e of entries) {
    if (under(base, e.mount) && (!best || e.mount.length >= best.mount.length)) best = e;
  }
  return best;
}

function cmp(a, b) {
  for (let i = 0; i < a.length; i++) {
    if (a[i] < b[i]) return -1;
    if (a[i] > b[i]) return 1;
  }
  return 0;
}

module.exports = { parseMountinfo, drivesUnder, DATA_FS };
