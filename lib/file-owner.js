'use strict';

// Besitzer neuer Dateien und Ordner (Issue #25). Hearth läuft als root; ohne
// Zutun gehört alles, was es anlegt, root, und Container mit PUID/PGID 1000
// können dort nicht schreiben. Dieses Modul entscheidet, wem etwas gehört,
// und setzt es. Systemordner bleiben immer bei root.

const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');

const DEFAULT = { uid: 1000, gid: 1000 };
const MAX_ID = 2147483647;
const DIR_MODE = 0o775;
const FILE_MODE = 0o664;

// Auf dem Host gesehen. Was hier liegt, gehört dem System, Docker oder
// laufenden Diensten; ein falscher Besitzer kann SSH, Cron oder sudo stören.
const SYSTEM_DIRS = ['/bin', '/boot', '/dev', '/etc', '/lib', '/lib32', '/lib64', '/libx32', '/proc',
  '/root', '/run', '/sbin', '/snap', '/sys', '/usr', '/var'];
// Sammelordner: darin darf man arbeiten, sie selbst bleiben, wie sie sind.
const BASE_DIRS = ['/', '/home', '/media', '/mnt', '/opt', '/srv', '/tmp'];
// Dateisysteme, die einen Besitzer speichern
const OWNER_FS = ['ext4', 'xfs', 'btrfs'];

const id = (v) => {
  if (typeof v === 'string' && !/^\d{1,10}$/.test(v.trim())) return null;
  const n = Number(v);
  return v !== null && v !== '' && Number.isInteger(n) && n >= 0 && n <= MAX_ID ? n : null;
};

/** { uid, gid } aus der Config oder einer Anfrage; null, wenn etwas nicht stimmt. */
function parseOwner(o) {
  if (!o || typeof o !== 'object') return null;
  const uid = id(o.uid), gid = id(o.gid);
  return uid === null || gid === null ? null : { uid, gid };
}

const label = (o) => `${o.uid}:${o.gid}`;

/** Pfad, wie ihn der Host sieht: /host ist im Container die Wurzel des Hosts. */
function hostView(p) {
  const s = String(p).replace(/\\/g, '/');
  if (s === '/host') return '/';
  return s.startsWith('/host/') ? s.slice(5) : s;
}

const inside = (p, dir) => p === dir || p.startsWith(dir === '/' ? '/' : dir + '/');

/** Systemordner oder darunter; `extra`: weitere, z. B. der Docker-Ordner. */
function isSystemPath(p, extra = []) {
  const h = hostView(p);
  return [...SYSTEM_DIRS, ...extra.filter(Boolean)].some((d) => inside(h, d));
}
const isBaseDir = (p) => BASE_DIRS.includes(hostView(p));

/** Echter Pfad, auch wenn die letzten Teile noch nicht existieren. */
function realOf(p) {
  let cur = path.resolve(p);
  const rest = [];
  for (;;) {
    try { return path.join(fs.realpathSync(cur), ...rest); } catch (_) {
      const up = path.dirname(cur);
      if (up === cur) return path.resolve(p);
      rest.unshift(path.basename(cur));
      cur = up;
    }
  }
}

/**
 * Rechte einer Kopie: Besitzer darf lesen und schreiben. Nur was ohnehin jeder
 * lesen darf, bekommt die Gruppe dazu; eine private Datei (600) bleibt privat.
 */
function copyMode(mode, isDir) {
  let m = (mode & 0o777) | (isDir ? 0o700 : 0o600);
  if (m & 0o004) m |= isDir ? 0o070 : 0o060;
  return m;
}

/**
 * `deps.owner()` liefert den aktuellen Besitzer, `deps.extraSystem()` weitere
 * Systemordner, `deps.chown` ersetzt in Tests den Systemaufruf.
 */
function create({ owner, extraSystem = () => [], isProtected = () => false, chown = fsp.lchown, log = () => {} }) {
  // NTFS, exFAT, SMB und manche NFS-Freigaben kennen keinen Besitzer. Das
  // Anlegen hat dann trotzdem geklappt, also nur vermerken.
  async function set(p, o, mode) {
    try {
      await chown(p, o.uid, o.gid);
      if (mode != null) await fsp.chmod(p, mode);
      return true;
    } catch (e) {
      log(`Besitzer ${label(o)} nicht gesetzt: ${p} (${e.code || e.message})`);
      return false;
    }
  }
  const system = (p) => isSystemPath(realOf(p), extraSystem()) || isProtected(realOf(p));
  const statOf = (p) => fsp.lstat(p).catch(() => null);

  /** Neu angelegte Datei. `before`: lstat von vorher, wenn sie ersetzt wurde. */
  async function file(p, before) {
    if (before && before.isFile()) return set(p, before, before.mode & 0o777);
    if (system(p)) return false;
    return set(p, owner(), FILE_MODE);
  }

  /** mkdir -p; alle dabei neu entstandenen Ordner bekommen den Besitzer. */
  async function mkdir(target) {
    const missing = [];
    for (let cur = path.resolve(target); !(await statOf(cur)); cur = path.dirname(cur)) {
      missing.push(cur);
      if (path.dirname(cur) === cur) break;
    }
    await fsp.mkdir(target, { recursive: true });
    if (!missing.length || system(target)) return;
    for (const p of missing) await set(p, owner(), DIR_MODE);
  }

  /** Kopieren; Neues gehört dem eingestellten Besitzer, Überschriebenes bleibt beim alten. */
  async function copy(from, target) {
    const entries = [];
    const walk = async (rel) => {
      const src = path.join(from, rel);
      const st = await fsp.lstat(src);
      entries.push({ rel, st, before: await statOf(path.join(target, rel)) });
      if (st.isDirectory()) for (const n of await fsp.readdir(src)) await walk(path.join(rel, n));
    };
    await walk('');
    await fsp.cp(from, target, { recursive: true });
    const sys = system(target);
    for (const { rel, st, before } of entries) {
      const p = path.join(target, rel);
      const link = st.isSymbolicLink();
      if (before) await set(p, before, link || before.isSymbolicLink() ? null : before.mode & 0o777);
      else if (!sys) await set(p, owner(), link ? null : copyMode(st.mode, st.isDirectory()));
    }
  }

  /** Grund, warum der Besitzer dieses Pfads nicht geändert wird, sonst null. */
  function refuse(p, root) {
    const real = realOf(p);
    if (real === realOf(root) || isBaseDir(real)) return 'base';
    return system(p) ? 'system' : null;
  }

  /**
   * Besitzer ändern, auf Wunsch mit allem darin. Verknüpfungen selbst, nicht
   * ihr Ziel. Rückgabe { changed, failed, skipped, error }.
   */
  async function change(p, { recursive = false, onProgress = () => {} } = {}) {
    const o = owner();
    const r = { changed: 0, failed: 0, skipped: 0, error: '' };
    const extra = extraSystem();
    const visit = async (cur, st) => {
      if (isProtected(cur) || isSystemPath(cur, extra)) { r.skipped++; return; }
      if (st.uid !== o.uid || st.gid !== o.gid) {
        try { await chown(cur, o.uid, o.gid); r.changed++; }
        catch (e) { r.failed++; r.error = r.error || e.code || e.message; }
      }
      if (!recursive || !st.isDirectory()) return;
      let names = [];
      try { names = await fsp.readdir(cur); } catch (e) { r.failed++; r.error = r.error || e.code || e.message; }
      for (const n of names) {
        const child = path.join(cur, n);
        const cst = await statOf(child); // inzwischen weg: überspringen
        if (cst) await visit(child, cst);
      }
      onProgress(r);
    };
    // Im Ordner auflösen, den Eintrag selbst nicht (er kann ein Link sein)
    const top = path.join(realOf(path.dirname(p)), path.basename(p));
    await visit(top, await fsp.lstat(top));
    return r;
  }

  return { file, mkdir, copy, refuse, change };
}

// ── Befehle auf dem Host ───────────────────────────────────────────────────
// Feste Skripte, Pfade kommen als eigene Argumente dahinter ($1, $2 …).

// Fehlende Ordner samt fehlender Elternordner anlegen; Vorhandenes bleibt.
const MKDIR_SCRIPT = 'o=$1; shift; '
  + 'mk() { [ -d "$1" ] && return 0; if [ -e "$1" ] || [ -L "$1" ]; then return 1; fi; '
  + 'mk "$(dirname "$1")" || return 1; mkdir "$1" && chown "$o" "$1" && chmod 775 "$1" && echo "$1"; }; '
  + 'for p in "$@"; do mk "$p"; done; exit 0';

// Wurzel eines frisch formatierten Laufwerks: nur, wenn sie root gehört und leer ist.
const MOUNT_SCRIPT = '[ "$(stat -c %u:%g "$2")" = 0:0 ] || exit 0; '
  + '[ -z "$(ls -A "$2" | grep -vx "lost+found")" ] || exit 0; '
  + 'chown "$1" "$2" && chmod 775 "$2"';

function mountArgv(target, fstype, o) {
  if (!OWNER_FS.includes(fstype) || (o.uid === 0 && o.gid === 0)) return null;
  return ['sh', '-c', MOUNT_SCRIPT, 'sh', label(o), target];
}

/**
 * Ordner, die Docker für einen Container sonst als root anlegen würde. Sagt der
 * Container, als wer er läuft (PUID, dazu PGID), gehören sie ihm, sonst dem
 * eingestellten Besitzer (`owner`): Ein Container, der als root läuft, kann
 * trotzdem schreiben, und andere Container kommen auch heran.
 * `known`: Binds, die der Container schon hatte. null = nichts zu tun.
 */
function bindArgv({ env = [], binds = [], known = [], extraSystem = [], owner = DEFAULT }) {
  const get = (k) => {
    const e = env.find((x) => String(x).startsWith(k + '='));
    return e === undefined ? null : id(e.slice(k.length + 1));
  };
  const puid = get('PUID');
  const { uid, gid } = puid === null ? owner : { uid: puid, gid: get('PGID') ?? puid };
  if (uid === 0 && gid === 0) return null;
  const sources = (list) => list.map((b) => String(b).split(':')[0]);
  const old = new Set(sources(known));
  const dirs = [...new Set(sources(binds))].filter((p) => p.startsWith('/') && !old.has(p)
    && !p.split('/').includes('..') && !/[\0\n\r]/.test(p)
    && !isBaseDir(p) && !isSystemPath(path.posix.normalize(p), extraSystem));
  return dirs.length ? ['sh', '-c', MKDIR_SCRIPT, 'sh', `${uid}:${gid}`, ...dirs.map((p) => path.posix.normalize(p))] : null;
}

module.exports = { DEFAULT, parseOwner, label, hostView, isSystemPath, isBaseDir, copyMode, create, mountArgv, bindArgv, MKDIR_SCRIPT, MOUNT_SCRIPT };
