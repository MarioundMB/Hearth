'use strict';
/**
 * Software-RAID (mdadm): Lesen, Prüfen und Pläne ohne Ausführung.
 * Die Befehle laufen als argv im Host (server.js, wie der Partitionsmanager).
 *
 *  - mdadm.conf: nur die ARRAY-Zeile des neuen Arrays ergänzen (per UUID),
 *    Duplikate entfernen, beim Löschen die Zeile wieder austragen.
 *  - initramfs passend zur Distribution erneuern, damit das Array nach dem
 *    Neustart nicht als md127 auftaucht.
 *  - fstab über lib/disks.js (eigene Zeilen mit „# hearth“, UUID, nofail).
 */
const disksLib = require('./disks');

const LEVELS = { 0: 2, 1: 2, 4: 3, 5: 3, 6: 4, 10: 4 };
const RAID_FS = ['ext4', 'xfs'];
const CONF_PATHS = ['/etc/mdadm/mdadm.conf', '/etc/mdadm.conf'];

function fail(msg, status = 400) { const e = new Error(msg); e.statusCode = status; return e; }

// Ein Lese-Befehl ohne Eingaben von außen: mdstat, Werkzeuge, mdadm.conf,
// fstab, Dateisysteme der Arrays und je Array mdadm --detail.
const STATUS_SCRIPT = [
  'cat /proc/mdstat 2>/dev/null',
  "echo '@@TOOLS'",
  'for c in mdadm update-initramfs dracut mkinitcpio mkfs.ext4 mkfs.xfs; do command -v $c >/dev/null 2>&1 && echo $c; done',
  "echo '@@CONFPATH'",
  'if [ -d /etc/mdadm ]; then f=/etc/mdadm/mdadm.conf; else f=/etc/mdadm.conf; fi; echo $f',
  "echo '@@CONF'",
  'cat "$f" 2>/dev/null',
  "echo '@@FSTAB'",
  'cat /etc/fstab 2>/dev/null',
  "echo '@@LSBLK'",
  'lsblk -J -b -o NAME,PATH,TYPE,FSTYPE,UUID,MOUNTPOINTS,FSSIZE,FSUSED 2>/dev/null',
  "for n in $(awk '/^md[0-9]+ :/ {print $1}' /proc/mdstat 2>/dev/null); do echo \"@@DETAIL $n\"; mdadm --detail /dev/$n 2>/dev/null; echo \"@@BRIEF $n\"; mdadm --detail --brief /dev/$n 2>/dev/null; done",
].join('\n');
const STATUS_ARGV = ['sh', '-c', STATUS_SCRIPT];

// mdadm.conf schreiben, vorher Sicherung <datei>.bak; der Pfad ist einer der
// beiden festen Pfade (kein Wert von außen in der Shell).
function confWriteArgv(confPath) {
  if (!CONF_PATHS.includes(confPath)) throw fail('Unbekannter Pfad für mdadm.conf', 500);
  return ['sh', '-c', 'f="$1"; mkdir -p "$(dirname "$f")" && { [ ! -f "$f" ] || cp "$f" "$f.bak"; } && cat > "$f.hearth-new" && mv "$f.hearth-new" "$f"', 'sh', confPath];
}

// ── mdstat und mdadm --detail ──────────────────────────────────────────────
function parseMdstat(text) {
  const arrays = [];
  const lines = String(text || '').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^(md\d+)\s*:\s*(active|inactive)(?:\s*\([^)]*\))?\s+(?:(raid\d+|linear|multipath|faulty)\s+)?(.*)/);
    if (!m) continue;
    const [, name, activity, levelRaw = '', devStr] = m;
    const devices = (devStr.match(/[a-z][a-z0-9]*\[\d+\](\([FSWR]\))?/g) || []).map((s) => s.replace(/\[\d+\](\(.\))?$/, ''));
    let blocks = 0;
    let statusStr = '';
    let sync = null;
    // Folgezeilen bis zur nächsten Leerzeile oder dem nächsten Array
    for (let j = i + 1; j < lines.length && lines[j].trim() && !/^md\d+\s*:/.test(lines[j]); j++) {
      const l = lines[j];
      const b = l.match(/(\d+) blocks/);
      if (b && !blocks) blocks = Number(b[1]);
      const st = l.match(/\[([U_]+)\]\s*$/);
      if (st) statusStr = st[1];
      const s = l.match(/(resync|recovery|reshape|check|repair)\s*=\s*([\d.]+)%(?:.*?finish=([\d.]+)min)?(?:.*?speed=(\d+)K\/sec)?/);
      if (s) sync = { kind: s[1], percent: Number(s[2]), finishMin: s[3] != null ? Number(s[3]) : null, speedKBs: s[4] != null ? Number(s[4]) : null };
      else if (/resync\s*=\s*(DELAYED|PENDING)/.test(l)) sync = { kind: 'resync', percent: 0, finishMin: null, speedKBs: null, pending: true };
    }
    const active = (statusStr.match(/U/g) || []).length;
    arrays.push({
      name, activity, levelRaw,
      level: levelRaw ? 'RAID ' + levelRaw.replace('raid', '') : '–',
      devices, blocks, size: blocks * 1024, statusStr,
      degraded: !!statusStr && active < statusStr.length,
      rebuilding: !!sync, sync,
      // alter Name für die Oberfläche
      syncProgress: sync ? { percent: sync.percent, finish: sync.finishMin != null ? String(sync.finishMin) : '?' } : null,
    });
  }
  return arrays;
}

function parseDetail(text) {
  if (!text || !text.trim()) return null;
  const get = (key) => {
    const m = text.match(new RegExp(`^\\s*${key}\\s*:\\s*(.+)`, 'm'));
    return m ? m[1].trim() : null;
  };
  const diskLines = text.split('\n').filter((l) => /\/dev\//.test(l) && /active|faulty|spare|sync|rebuilding|removed/.test(l) && !/:\s*\/dev\//.test(l));
  return {
    state: get('State'),
    activeDevices: get('Active Devices'),
    workingDevices: get('Working Devices'),
    failedDevices: get('Failed Devices'),
    spareDevices: get('Spare Devices'),
    arraySize: get('Array Size'),
    raidDevices: get('Raid Devices'),
    uuid: get('UUID'),
    disks: diskLines.map((l) => {
      const parts = l.trim().split(/\s+/);
      const devPath = (l.match(/\/dev\/\S+/) || [])[0];
      return devPath ? { number: parts[0], raidDevice: parts[3], state: parts.slice(4, -1).join(' '), path: devPath } : null;
    }).filter(Boolean),
  };
}

// lsblk-Baum: md-Knoten (stehen als Kinder jeder Mitgliedsplatte darunter)
function mdNodes(lsblk) {
  const out = new Map();
  const walk = (n) => {
    if (/^md\d+$/.test(n.name || '') && !out.has(n.name)) out.set(n.name, n);
    for (const c of n.children || []) walk(c);
  };
  for (const d of (lsblk && lsblk.blockdevices) || []) walk(d);
  return out;
}

function parseStatus(text) {
  const s = String(text || '');
  const idx = (k) => s.indexOf(k);
  const iTools = idx('@@TOOLS');
  const iPath = idx('@@CONFPATH');
  const iConf = idx('@@CONF\n');
  const iFstab = idx('@@FSTAB');
  const iLsblk = idx('@@LSBLK');
  if ([iTools, iPath, iConf, iFstab, iLsblk].some((i) => i < 0)) throw fail('Unerwartete Ausgabe beim Lesen der RAID-Arrays', 502);
  const tools = s.slice(iTools + 8, iPath).split('\n').map((x) => x.trim()).filter(Boolean);
  const confPath = s.slice(iPath + 11, iConf).trim();
  const conf = s.slice(iConf + 7, iFstab).replace(/\n$/, '');
  const fstab = s.slice(iFstab + 8, iLsblk).replace(/\n$/, '');
  const rest = s.slice(iLsblk + 8);
  const chunks = rest.split(/^@@(DETAIL|BRIEF) /m);
  let lsblk = null;
  try { lsblk = JSON.parse(chunks[0] || '{}'); } catch (_) { lsblk = { blockdevices: [] }; }
  const details = {};
  const briefs = {};
  for (let i = 1; i < chunks.length; i += 2) {
    const kind = chunks[i];
    const body = chunks[i + 1] || '';
    const nl = body.indexOf('\n');
    const name = (nl < 0 ? body : body.slice(0, nl)).trim();
    const val = nl < 0 ? '' : body.slice(nl + 1);
    if (kind === 'DETAIL') details[name] = parseDetail(val);
    else briefs[name] = val.split('\n').find((l) => l.startsWith('ARRAY ')) || null;
  }
  const nodes = mdNodes(lsblk);
  const arrays = parseMdstat(s.slice(0, iTools)).map((a) => {
    const n = nodes.get(a.name) || {};
    const mounts = (n.mountpoints || []).filter((m) => typeof m === 'string' && m);
    return {
      ...a,
      detail: details[a.name] || null,
      uuid: (details[a.name] && details[a.name].uuid) || uuidOf(briefs[a.name]),
      brief: briefs[a.name] || null,
      fstype: n.fstype || null,
      fsUuid: n.uuid || null,
      mountpoints: mounts,
      fssize: n.fssize != null ? Number(n.fssize) : null,
      fsused: n.fsused != null ? Number(n.fsused) : null,
      inConf: !!uuidOf(briefs[a.name]) && confHas(conf, uuidOf(briefs[a.name])),
      fstab: fstabState(fstab, n.uuid, `/dev/${a.name}`),
    };
  });
  return {
    arrays,
    tools,
    mdadm: tools.includes('mdadm'),
    mkfs: RAID_FS.filter((f) => tools.includes(`mkfs.${f}`)),
    initramfs: initramfsPlan(tools),
    confPath: CONF_PATHS.includes(confPath) ? confPath : CONF_PATHS[0],
    conf,
    fstab,
  };
}

// ── mdadm.conf ─────────────────────────────────────────────────────────────
function uuidOf(line) {
  const m = /UUID=([0-9a-fA-F:]+)/.exec(line || '');
  return m ? m[1].toLowerCase() : null;
}

// ARRAY-Einträge samt eingerückter Folgezeilen („  devices=…“)
function confEntries(text) {
  const lines = String(text || '').split('\n');
  const entries = [];
  let cur = null;
  lines.forEach((l, i) => {
    if (/^ARRAY\s/.test(l)) { cur = { start: i, end: i, uuid: null }; entries.push(cur); }
    else if (cur && /^\s+\S/.test(l) && !/^\s*#/.test(l)) cur.end = i;
    else cur = null;
  });
  for (const e of entries) e.uuid = uuidOf(lines.slice(e.start, e.end + 1).join(' '));
  return { lines, entries };
}

function confHas(text, uuid) {
  const u = String(uuid || '').toLowerCase();
  return !!u && confEntries(text).entries.some((e) => e.uuid === u);
}

function dropLines(lines, drop) {
  return lines.filter((_, i) => !drop.has(i)).join('\n');
}

/** Doppelte ARRAY-Einträge (gleiche UUID) entfernen; der erste bleibt. */
function confDedupe(text) {
  const { lines, entries } = confEntries(text);
  const seen = new Set();
  const drop = new Set();
  let removed = 0;
  for (const e of entries) {
    if (!e.uuid) continue;
    if (seen.has(e.uuid)) { removed++; for (let i = e.start; i <= e.end; i++) drop.add(i); } else seen.add(e.uuid);
  }
  return { text: removed ? dropLines(lines, drop) : String(text || ''), removed };
}

/** ARRAY-Zeile ergänzen, wenn die UUID noch nicht drinsteht. */
function confAdd(text, briefLine) {
  const line = String(briefLine || '').split('\n').find((l) => l.startsWith('ARRAY ')) || '';
  const uuid = uuidOf(line);
  if (!uuid || !/^ARRAY \/dev\/md[\w/]*\s[\w=.:/ -]+$/.test(line)) throw fail('mdadm lieferte keine gültige ARRAY-Zeile', 500);
  const base = confDedupe(text).text;
  if (confHas(base, uuid)) return { text: base, changed: base !== String(text || '') };
  const body = base.replace(/\n*$/, '');
  return { text: (body ? body + '\n' : '') + line + '\n', changed: true };
}

/** ARRAY-Einträge einer UUID entfernen. */
function confRemove(text, uuid) {
  const u = String(uuid || '').toLowerCase();
  const { lines, entries } = confEntries(text);
  const drop = new Set();
  for (const e of entries) if (e.uuid === u) for (let i = e.start; i <= e.end; i++) drop.add(i);
  return { text: drop.size ? dropLines(lines, drop) : String(text || ''), changed: drop.size > 0 };
}

// ── initramfs ──────────────────────────────────────────────────────────────
function initramfsPlan(tools) {
  const t = new Set(tools || []);
  if (t.has('update-initramfs')) return { tool: 'update-initramfs', argv: ['update-initramfs', '-u'] };
  if (t.has('dracut')) return { tool: 'dracut', argv: ['dracut', '-f'] };
  if (t.has('mkinitcpio')) return { tool: 'mkinitcpio', argv: ['mkinitcpio', '-P'] };
  return null;
}

// ── fstab ──────────────────────────────────────────────────────────────────
// 'hearth' = eigene Zeile, 'other' = vom Nutzer, null = nicht drin
function fstabState(fstab, fsUuid, devPath) {
  let res = null;
  for (const raw of String(fstab || '').split('\n')) {
    const l = raw.trim();
    if (!l || l.startsWith('#')) continue;
    const src = l.split(/\s+/)[0];
    const hit = (fsUuid && (src === `UUID=${fsUuid}` || src === `/dev/disk/by-uuid/${fsUuid}`)) || src === devPath || (devPath && src === devPath.replace('/dev/md', '/dev/md/'));
    if (!hit) continue;
    if (l.includes('# hearth')) res = res || 'hearth'; else return 'other';
  }
  return res;
}

// ── Pläne ──────────────────────────────────────────────────────────────────
function suggestTarget(md, usedMounts = []) {
  const used = new Set(usedMounts);
  if (!used.has(`/mnt/${md}`)) return `/mnt/${md}`;
  for (let i = 2; ; i++) if (!used.has(`/mnt/${md}-${i}`)) return `/mnt/${md}-${i}`;
}

/**
 * Anlegen prüfen. model: Laufwerksmodell aus lib/disks.js, status: parseStatus.
 * Liefert die Schritte bis einschließlich mdadm --create und was danach kommt.
 */
function planCreate(body, { model, status }) {
  const b = body || {};
  if (!status.mdadm) throw fail('mdadm ist auf dem Server nicht installiert.', 409);
  const level = String(b.level);
  if (!(level in LEVELS)) throw fail('Ungültiger RAID-Level');
  const md = String(b.mddev || b.md || '').replace(/^\/dev\//, '');
  if (!/^md\d{1,3}$/.test(md) || Number(md.slice(2)) > 126) throw fail('Ungültiger Array-Name (md0 bis md126)');
  if (status.arrays.some((a) => a.name === md)) throw fail(`/dev/${md} gibt es schon.`, 409);
  const names = Array.isArray(b.devices) ? b.devices.map((d) => String(d).replace(/^\/dev\//, '')) : [];
  if (new Set(names).size !== names.length) throw fail('Ein Laufwerk ist doppelt gewählt.');
  if (names.length < LEVELS[level]) throw fail(`RAID ${level} braucht mindestens ${LEVELS[level]} Laufwerke.`);
  const disks = names.map((n) => disksLib.findDisk(model, n));
  for (const d of disks) {
    disksLib.assertWritable(d);
    for (const p of d.parts) disksLib.assertPartFree(p);
    if (d.inUse) throw fail(`${d.path} wird gerade benutzt.`, 409);
    if (!d.canNewTable) throw fail(`${d.path} lässt sich nicht für ein RAID verwenden.`, 409);
  }
  disksLib.assertConfirm(b.confirm, md);

  let format = null;
  if (b.format !== false && b.format !== 'false') {
    const fs = String(b.fs || 'ext4');
    if (!RAID_FS.includes(fs)) throw fail('Dateisystem: ext4 oder xfs');
    if (!status.mkfs.includes(fs)) throw fail(`mkfs.${fs} ist auf dem Server nicht installiert.`, 409);
    const used = [].concat(...model.disks.map((d) => [].concat(...d.parts.map((p) => p.mountpoints))), ...status.arrays.map((a) => a.mountpoints));
    const target = String(b.target || suggestTarget(md, used)).trim();
    if (!/^\/mnt\/[A-Za-z0-9._-]+$/.test(target) || /\/\.\.?$/.test(target)) throw fail('Mountpunkt: /mnt/<name> mit Buchstaben, Ziffern, Punkt, - und _');
    if (used.includes(target)) throw fail(`${target} ist schon belegt.`, 409);
    format = { fs, target };
  }

  const mdPath = `/dev/${md}`;
  const paths = disks.map((d) => d.path);
  return {
    md, mdPath, level, devices: paths, format,
    steps: [
      ...paths.map((p) => ({ argv: ['wipefs', '-a', p] })),
      { argv: ['mdadm', '--create', mdPath, '--run', `--level=${level}`, '--metadata=1.2', `--raid-devices=${paths.length}`, ...paths], input: 'y\n', timeout: 120_000 },
    ],
  };
}

/** Löschen prüfen: nicht das System, keine fremde fstab-Zeile. */
function planDelete(array, { model, confirm }) {
  if (!array) throw fail('Array nicht gefunden', 404);
  disksLib.assertConfirm(confirm, array.name);
  const sys = array.mountpoints.filter((m) => disksLib.SYSTEM_MOUNTS.includes(m));
  if (sys.length) throw fail(`/dev/${array.name} ist unter ${sys.join(', ')} eingehängt und gehört zum System.`, 403);
  for (const dev of array.devices) {
    const disk = model.disks.find((d) => d.name === dev || d.parts.some((p) => p.name === dev));
    if (disk && disk.system) throw fail(`/dev/${array.name} enthält Daten des Systems oder von Hearth (${disk.systemWhy.join(', ')}).`, 403);
  }
  if (array.fstab === 'other') throw fail(`/dev/${array.name} steht in /etc/fstab (nicht von Hearth). Entferne den Eintrag zuerst, sonst hängt der Start.`, 409);
  const members = (array.detail && array.detail.disks.length ? array.detail.disks.map((d) => d.path) : array.devices.map((d) => `/dev/${d}`))
    .filter((p) => /^\/dev\/[a-z][a-z0-9]+$/.test(p) && !p.startsWith('/dev/md'));
  return {
    unmount: array.mountpoints.map((m) => ({ argv: ['umount', m] })),
    stop: { argv: ['mdadm', '--stop', `/dev/${array.name}`] },
    zero: [...new Set(members)].map((p) => ({ argv: ['mdadm', '--zero-superblock', p] })),
  };
}

/**
 * Array verwalten: stoppen, Laufwerk hinzufügen, als defekt markieren,
 * entfernen. Prüft gegen den frischen Stand der Laufwerke; gibt die
 * mdadm-Schritte (Argumentlisten) zurück.
 */
function planManage(action, array, diskArg, { model }) {
  if (!array) throw fail('Array nicht gefunden', 404);
  const mdPath = `/dev/${array.name}`;
  const sys = array.mountpoints.filter((m) => disksLib.SYSTEM_MOUNTS.includes(m));
  if (sys.length) throw fail(`/dev/${array.name} ist unter ${sys.join(', ')} eingehängt und gehört zum System.`, 403);
  if (action === 'stop') {
    if (array.mountpoints.length) throw fail(`/dev/${array.name} ist unter ${array.mountpoints.join(', ')} eingehängt. Hänge es zuerst aus.`, 409);
    return { steps: [{ argv: ['mdadm', '--stop', mdPath] }] };
  }
  const name = String(diskArg || '').replace(/^\/dev\//, '');
  if (!/^[a-z][a-z0-9]+$/.test(name)) throw fail('Ungültiges Laufwerk');
  const path = `/dev/${name}`;
  const members = (array.detail && array.detail.disks.length ? array.detail.disks : array.devices.map((d) => ({ path: `/dev/${d}`, state: '' })));
  const member = members.find((d) => d.path === path);
  if (action === 'add') {
    if (member) throw fail(`${path} gehört schon zu /dev/${array.name}.`, 409);
    const disk = disksLib.findDisk(model, name);
    disksLib.assertWritable(disk);
    for (const p of disk.parts) disksLib.assertPartFree(p);
    if (disk.inUse) throw fail(`${disk.path} wird gerade benutzt.`, 409);
    if (!disk.canNewTable) throw fail(`${disk.path} lässt sich nicht für ein RAID verwenden.`, 409);
    return { steps: [{ argv: ['wipefs', '-a', disk.path] }, { argv: ['mdadm', mdPath, '--add', disk.path], timeout: 60_000 }] };
  }
  if (!member) throw fail(`${path} gehört nicht zu /dev/${array.name}.`, 404);
  if (action === 'fail') {
    if (/faulty/.test(member.state)) throw fail(`${path} ist schon als defekt markiert.`, 409);
    return { steps: [{ argv: ['mdadm', mdPath, '--fail', path] }] };
  }
  if (action === 'remove') {
    if (member.state && !/faulty|spare/.test(member.state)) throw fail(`Markiere ${path} zuerst als defekt.`, 409);
    return { steps: [{ argv: ['mdadm', mdPath, '--remove', path] }] };
  }
  throw fail('Unbekannte Aktion');
}

module.exports = {
  LEVELS, RAID_FS, CONF_PATHS, STATUS_ARGV, confWriteArgv,
  parseMdstat, parseDetail, parseStatus, uuidOf, confEntries, confHas, confDedupe, confAdd, confRemove,
  initramfsPlan, fstabState, suggestTarget, planCreate, planDelete, planManage,
};
