'use strict';

// Backups to a server of the user's choice (Einstellungen › Backup).
//
// The transfer runs through rclone, which speaks Google Drive, iCloud Drive,
// SFTP, WebDAV/Nextcloud, SMB, S3 and dozens more. Hearth writes one
// rclone.conf of its own (next to hearth.config.json, mode 600) and never
// touches a user's other rclone setup.
//
// What goes up is one archive per run: tar → gzip → AES-256-CBC, in the
// format of `openssl enc -aes-256-cbc -pbkdf2 -iter 200000`, so a backup can
// be opened without Hearth. It holds Hearth's own files (config with all its
// tokens, so restoring gives a working Hearth) and the folders the admin
// picked. Because the config's secrets are inside, the archive is always
// encrypted: secrets never leave the server in plain text.
//
// Everything here is pure or works on streams; server.js runs rclone.

const crypto = require('crypto');
const fsp = require('fs/promises');
const path = require('path');
const { Transform } = require('stream');
const sched = require('./update-schedule');

const REMOTE = 'hearth-backup';
const FILE_PREFIX = 'hearth-backup-';
const FILE_EXT = '.tar.gz.enc';
const FILE_RE = /^hearth-backup-(\d{4}-\d{2}-\d{2}_\d{6})\.tar\.gz\.enc$/;
const PBKDF2_ITER = 200000;
const KEEP_MAX = 365;
const PASS_MIN = 8;
const MODES = ['daily', 'weekly', 'monthly'];
const S3_PROVIDERS = ['AWS', 'Cloudflare', 'Minio', 'Wasabi', 'Other'];
const WEBDAV_VENDORS = ['nextcloud', 'owncloud', 'other'];

// Per type: the plain fields (shown in the form again), the secrets (never
// sent back, only whether they are set) and what must be there.
const TYPES = {
  drive:  { fields: [], secrets: ['token'], need: ['token'] },
  icloud: { fields: ['appleId'], secrets: ['password'], need: ['appleId', 'password'] },
  sftp:   { fields: ['host', 'port', 'user'], secrets: ['password', 'keyPem'], need: ['host', 'user'], oneOf: ['password', 'keyPem'] },
  webdav: { fields: ['url', 'vendor', 'user'], secrets: ['password'], need: ['url'] },
  smb:    { fields: ['host', 'port', 'user', 'domain'], secrets: ['password'], need: ['host'], needPath: true },
  s3:     { fields: ['provider', 'endpoint', 'region', 'accessKeyId'], secrets: ['secretAccessKey'], need: ['accessKeyId', 'secretAccessKey'], needPath: true },
  rclone: { fields: ['remote'], secrets: ['conf'], need: ['remote', 'conf'] },
};
const ALL_FIELDS = [...new Set(Object.values(TYPES).flatMap((t) => t.fields))];
const ALL_SECRETS = [...new Set(Object.values(TYPES).flatMap((t) => t.secrets))];

function bad(msg, field) {
  const e = new Error(msg);
  e.status = 400;
  e.statusCode = 400;
  if (field) e.field = field;
  return e;
}

function defaults() {
  return {
    enabled: false,
    target: { type: '', path: 'Hearth-Backups' },
    secrets: {},
    passphrase: '',
    schedule: { mode: 'daily', days: [0], day: 1, hour: 3, minute: 0 },
    include: { hearth: true, paths: [] },
    keep: 7,
    last: null,
  };
}

// Fills in what an older or hand-edited config lacks. Returns the cleaned
// object; `changed` tells the migration whether to save.
function migrate(cur) {
  const d = defaults();
  if (!cur || typeof cur !== 'object' || Array.isArray(cur)) return { value: d, changed: true };
  const out = {
    enabled: !!cur.enabled,
    target: cur.target && typeof cur.target === 'object' ? { ...d.target, ...cur.target } : d.target,
    secrets: cur.secrets && typeof cur.secrets === 'object' ? { ...cur.secrets } : {},
    passphrase: typeof cur.passphrase === 'string' ? cur.passphrase : '',
    schedule: normalizeSchedule(cur.schedule || d.schedule),
    include: {
      hearth: cur.include?.hearth !== false,
      paths: Array.isArray(cur.include?.paths) ? cur.include.paths.filter((p) => typeof p === 'string') : [],
    },
    keep: clampKeep(cur.keep),
    last: cur.last && typeof cur.last === 'object' ? cur.last : null,
  };
  return { value: out, changed: JSON.stringify(out) !== JSON.stringify(cur) };
}

function clampKeep(v) {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? Math.max(1, Math.min(KEEP_MAX, n)) : 7;
}

// ── Schedule ──────────────────────────────────────────────────────────────
// Wall-clock times in the server's zone, like the update schedule.
// weekly: days 0 = Sunday … 6 = Saturday. monthly: day 1–31; months that
// are shorter run on their last day.

function normalizeSchedule(s) {
  s = s && typeof s === 'object' ? s : {};
  const { hour, minute } = sched.clampTime(s);
  const days = [...new Set((Array.isArray(s.days) ? s.days : []).map((x) => parseInt(x, 10)).filter((x) => x >= 0 && x <= 6))].sort();
  const day = Math.max(1, Math.min(31, parseInt(s.day, 10) || 1));
  return { mode: MODES.includes(s.mode) ? s.mode : 'daily', days: days.length ? days : [0], day, hour, minute };
}

function validateSchedule(s) {
  if (!s || typeof s !== 'object') throw bad('Zeitplan fehlt', 'schedule');
  if (!MODES.includes(s.mode)) throw bad('Unbekannter Zeitplan', 'schedule');
  if (s.mode === 'weekly' && !(Array.isArray(s.days) && s.days.some((x) => parseInt(x, 10) >= 0 && parseInt(x, 10) <= 6))) {
    throw bad('Wähle mindestens einen Wochentag', 'days');
  }
  return normalizeSchedule(s);
}

function daysInMonth(year, month) { return new Date(Date.UTC(year, month, 0)).getUTCDate(); }

function runsOn(s, ymd) {
  if (s.mode === 'weekly') return s.days.includes(new Date(Date.UTC(ymd.year, ymd.month - 1, ymd.day)).getUTCDay());
  if (s.mode === 'monthly') return ymd.day === Math.min(s.day, daysInMonth(ymd.year, ymd.month));
  return true;
}

function shift(ymd, n) {
  const d = new Date(Date.UTC(ymd.year, ymd.month - 1, ymd.day + n));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

// Most recent run time ≤ now (or null if none in the last two months).
function lastOccurrence(s, now = new Date(), tz = 'UTC') {
  s = normalizeSchedule(s);
  const today = sched.zonedParts(now, tz);
  for (let i = 0; i <= 62; i++) {
    const d = shift(today, -i);
    if (!runsOn(s, d)) continue;
    const at = sched.zonedTimeToUtc(d.year, d.month, d.day, s.hour, s.minute, tz);
    if (at <= now) return at;
  }
  return null;
}

// Next run time strictly after now.
function nextRun(s, now = new Date(), tz = 'UTC') {
  s = normalizeSchedule(s);
  const today = sched.zonedParts(now, tz);
  for (let i = 0; i <= 62; i++) {
    const d = shift(today, i);
    if (!runsOn(s, d)) continue;
    const at = sched.zonedTimeToUtc(d.year, d.month, d.day, s.hour, s.minute, tz);
    if (at > now) return at;
  }
  return null;
}

// Due on this tick: the latest run time has passed, nothing ran since, and
// it is at most graceMs old (a server that was off at 03:00 catches up at
// 03:40, not at noon).
function isDue(s, lastRunAt, now = new Date(), tz = 'UTC', graceMs = sched.DEFAULT_GRACE_MS) {
  const occ = lastOccurrence(s, now, tz);
  if (!occ || now - occ > graceMs) return false;
  const last = lastRunAt ? new Date(lastRunAt) : null;
  return !last || isNaN(last) || last < occ;
}

// ── Target ────────────────────────────────────────────────────────────────

const LINE_BREAK = /[\r\n\0]/;
const HOST_RE = /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,62})(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,62}))*|\[?[0-9A-Fa-f:.]{2,45}\]?)$/;
const REMOTE_RE = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/;

function cleanPath(p, { need = false } = {}) {
  const raw = String(p ?? '').trim().replace(/\\/g, '/');
  if (LINE_BREAK.test(raw) || /[\x00-\x1f]/.test(raw)) throw bad('Ungültiger Ordner', 'path');
  const parts = raw.split('/').filter(Boolean);
  if (parts.some((x) => x === '.' || x === '..')) throw bad('Ungültiger Ordner', 'path');
  const out = parts.join('/');
  if (out.length > 256) throw bad('Ordnername zu lang', 'path');
  if (need && !out) throw bad('Gib einen Ordner an', 'path');
  return out;
}

function oneLine(v, field, max = 256) {
  const s = String(v ?? '').trim();
  if (LINE_BREAK.test(s) || s.length > max) throw bad(`Ungültige Angabe: ${field}`, field);
  return s;
}

// The token `rclone authorize "drive"` prints, with or without the text
// around it.
function parseDriveToken(raw) {
  const s = String(raw || '');
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a < 0 || b < a) throw bad('Kein Token gefunden. Füge die Ausgabe von rclone authorize "drive" ein.', 'token');
  let tok;
  try { tok = JSON.parse(s.slice(a, b + 1)); } catch (_) { throw bad('Das Token ist kein gültiges JSON', 'token'); }
  if (!tok || typeof tok !== 'object' || !(tok.refresh_token || tok.access_token)) throw bad('Dem Token fehlt refresh_token', 'token');
  return JSON.stringify(tok);
}

// [name] sections of an rclone.conf.
function parseConfSections(text) {
  const out = {};
  let cur = null;
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = /^\s*\[([^\]]+)\]\s*$/.exec(line);
    if (m) { cur = m[1].trim(); out[cur] = out[cur] || {}; continue; }
    const kv = /^\s*([^#;=\s][^=]*?)\s*=\s*(.*)$/.exec(line);
    if (cur && kv) out[cur][kv[1]] = kv[2];
  }
  return out;
}

// Checks what the form sent for the target. Empty secrets keep the saved
// ones (as long as the type stays the same). Returns { target, secrets }.
function validateTarget(input, prev = {}, prevSecrets = {}) {
  input = input && typeof input === 'object' ? input : {};
  const type = String(input.type || '');
  if (!type) return { target: { type: '', path: cleanPath(input.path ?? prev.path ?? 'Hearth-Backups') }, secrets: {} };
  const spec = TYPES[type];
  if (!spec) throw bad('Unbekannte Art von Backup-Server', 'type');
  const sameType = prev.type === type;
  const target = { type, path: cleanPath(input.path, { need: !!spec.needPath }) };
  for (const f of spec.fields) target[f] = oneLine(input[f], f, f === 'url' || f === 'endpoint' ? 512 : 256);
  const given = input.secrets && typeof input.secrets === 'object' ? input.secrets : {};
  const secrets = {};
  for (const k of spec.secrets) {
    const v = given[k];
    if (typeof v === 'string' && v.trim()) secrets[k] = v;
    else if (sameType && prevSecrets[k]) secrets[k] = prevSecrets[k];
  }

  if (type === 'drive' && given.token && String(given.token).trim()) secrets.token = parseDriveToken(given.token);
  if (type === 'icloud' && target.appleId && !/^[^\s@]+@[^\s@]+$/.test(target.appleId)) throw bad('Gib deine Apple-ID (E-Mail-Adresse) an', 'appleId');
  if ((type === 'sftp' || type === 'smb')) {
    if (target.host && !HOST_RE.test(target.host)) throw bad('Ungültiger Server-Name', 'host');
    if (target.port) {
      const p = parseInt(target.port, 10);
      if (!(p >= 1 && p <= 65535) || String(p) !== target.port) throw bad('Ungültiger Port', 'port');
    }
  }
  if (type === 'sftp' && secrets.keyPem) {
    const k = String(secrets.keyPem).trim();
    if (!/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(k) || !/-----END [A-Z ]*PRIVATE KEY-----/.test(k) || k.length > 16384) {
      throw bad('Der Schlüssel muss ein privater Schlüssel im PEM-Format sein', 'keyPem');
    }
    secrets.keyPem = k.replace(/\r\n/g, '\n');
  }
  if (type === 'smb' && target.domain && !/^[A-Za-z0-9.-]{1,64}$/.test(target.domain)) throw bad('Ungültige Domäne', 'domain');
  if (type === 'webdav') {
    let u;
    try { u = new URL(target.url); } catch (_) { throw bad('Gib die WebDAV-Adresse an, z. B. https://cloud.example.de/remote.php/dav/files/name', 'url'); }
    if (!['http:', 'https:'].includes(u.protocol)) throw bad('Die WebDAV-Adresse muss mit http:// oder https:// beginnen', 'url');
    target.vendor = WEBDAV_VENDORS.includes(target.vendor) ? target.vendor : 'other';
  }
  if (type === 's3') {
    target.provider = S3_PROVIDERS.includes(target.provider) ? target.provider : 'Other';
    if (target.region && !/^[a-z0-9-]{1,40}$/.test(target.region)) throw bad('Ungültige Region', 'region');
    if (!/^[A-Za-z0-9+/=_-]{1,128}$/.test(target.accessKeyId || '')) throw bad('Ungültige Access-Key-ID', 'accessKeyId');
    if (target.endpoint && !/^(https?:\/\/)?[A-Za-z0-9.-]+(:\d{1,5})?\/?$/.test(target.endpoint)) throw bad('Ungültiger Endpunkt', 'endpoint');
    if (target.provider !== 'AWS' && !target.endpoint) throw bad('Gib den Endpunkt deines Anbieters an', 'endpoint');
  }
  if (type === 'rclone') {
    if (!REMOTE_RE.test(target.remote)) throw bad('Ungültiger Remote-Name', 'remote');
    if (secrets.conf) {
      if (String(secrets.conf).length > 65536) throw bad('Die Konfiguration ist zu groß', 'conf');
      const sections = parseConfSections(secrets.conf);
      if (!sections[target.remote]) throw bad(`In der Konfiguration fehlt der Abschnitt [${target.remote}]`, 'conf');
      if (!sections[target.remote].type) throw bad(`Dem Abschnitt [${target.remote}] fehlt type =`, 'conf');
      secrets.conf = String(secrets.conf).replace(/\r\n/g, '\n');
    }
  }
  for (const k of ['password', 'secretAccessKey']) {
    if (secrets[k] && (LINE_BREAK.test(secrets[k]) || secrets[k].length > 256)) throw bad('Ungültiges Passwort', k);
  }

  for (const f of spec.need) {
    if (!target[f] && !secrets[f]) throw bad(spec.secrets.includes(f) ? `Gib ${label(f)} ein` : `Gib ${label(f)} an`, f);
  }
  if (spec.oneOf && !spec.oneOf.some((k) => secrets[k])) throw bad('Gib ein Passwort oder einen Schlüssel ein', 'password');
  // iCloud needs a new sign-in whenever the account or password changes.
  if (type === 'icloud') {
    const same = sameType && prev.appleId === target.appleId && !(given.password && String(given.password).trim());
    target.loginAt = same ? prev.loginAt || null : null;
  }
  return { target, secrets };
}

function label(f) {
  return {
    token: 'das Token', appleId: 'deine Apple-ID', password: 'das Passwort', host: 'den Server', user: 'den Benutzer',
    url: 'die Adresse', accessKeyId: 'die Access-Key-ID', secretAccessKey: 'den Secret-Key', remote: 'den Remote-Namen', conf: 'die Konfiguration',
  }[f] || f;
}

// Whether a saved target can be used for a backup.
function isConfigured(b) {
  const t = b?.target || {};
  const spec = TYPES[t.type];
  if (!spec) return false;
  const s = b.secrets || {};
  if (spec.need.some((f) => !t[f] && !s[f])) return false;
  if (spec.oneOf && !spec.oneOf.some((k) => s[k])) return false;
  if (spec.needPath && !t.path) return false;
  if (t.type === 'icloud' && !t.loginAt) return false;
  return true;
}

// Whether the rclone.conf must be written again after a save.
function targetChanged(a, aSecrets, b, bSecrets) {
  const pick = (t, s) => JSON.stringify({ t: { ...t, loginAt: undefined }, s });
  return pick(a || {}, aSecrets || {}) !== pick(b || {}, bSecrets || {});
}

// The rclone.conf Hearth writes. `obscure` is rclone's own password
// scrambling (async: it runs `rclone obscure -`); rclone wants that for
// password fields, not for tokens or S3 keys.
async function buildConf(target, secrets, obscure) {
  const t = target || {};
  const s = secrets || {};
  if (t.type === 'rclone') return String(s.conf || '').trim() + '\n';
  const lines = [`[${REMOTE}]`];
  const kv = (k, v) => { if (v !== undefined && v !== null && v !== '') lines.push(`${k} = ${v}`); };
  switch (t.type) {
    case 'drive':
      kv('type', 'drive'); kv('scope', 'drive'); kv('token', s.token);
      break;
    case 'icloud':
      kv('type', 'iclouddrive'); kv('apple_id', t.appleId); kv('password', await obscure(s.password));
      break;
    case 'sftp':
      kv('type', 'sftp'); kv('host', t.host); kv('port', t.port); kv('user', t.user);
      if (s.password) kv('pass', await obscure(s.password));
      if (s.keyPem) kv('key_pem', s.keyPem.trim().split('\n').join('\\n'));
      break;
    case 'webdav':
      kv('type', 'webdav'); kv('url', t.url); kv('vendor', t.vendor); kv('user', t.user);
      if (s.password) kv('pass', await obscure(s.password));
      break;
    case 'smb':
      kv('type', 'smb'); kv('host', t.host); kv('port', t.port); kv('user', t.user); kv('domain', t.domain);
      if (s.password) kv('pass', await obscure(s.password));
      break;
    case 's3':
      kv('type', 's3'); kv('provider', t.provider); kv('access_key_id', t.accessKeyId); kv('secret_access_key', s.secretAccessKey);
      kv('region', t.region); kv('endpoint', t.endpoint);
      break;
    default:
      throw bad('Kein Backup-Server eingerichtet', 'type');
  }
  return lines.join('\n') + '\n';
}

// remote:path for rclone, without a trailing slash.
function remoteSpec(target) {
  const name = target?.type === 'rclone' ? target.remote : REMOTE;
  return `${name}:${target?.path || ''}`;
}
function remoteFile(target, file) {
  const base = remoteSpec(target);
  return base.endsWith(':') ? base + file : `${base}/${file}`;
}

// ── Files on the server ───────────────────────────────────────────────────

function pad(n, w = 2) { return String(n).padStart(w, '0'); }

// hearth-backup-2026-12-13_030000.tar.gz.enc, in the server's local time.
function fileName(now = new Date(), tz = 'UTC') {
  const p = sched.zonedParts(now, tz);
  return `${FILE_PREFIX}${p.year}-${pad(p.month)}-${pad(p.day)}_${pad(p.hour)}${pad(p.minute)}${pad(p.second)}${FILE_EXT}`;
}

// Backups on the server, newest first. `list` is rclone lsjson output.
function backupsOf(list) {
  return (Array.isArray(list) ? list : [])
    .filter((f) => f && !f.IsDir && FILE_RE.test(f.Name || ''))
    .map((f) => ({ name: f.Name, size: Number(f.Size) || 0, time: f.ModTime || null }))
    .sort((a, b) => (a.name < b.name ? 1 : a.name > b.name ? -1 : 0));
}

// The ones beyond `keep`, oldest last. Other files are never touched.
function toDelete(list, keep) {
  return backupsOf(list).slice(clampKeep(keep)).map((f) => f.name);
}

// ── Archive ───────────────────────────────────────────────────────────────
// A small ustar writer (with pax headers for long or non-ASCII names and
// files over 8 GiB). Symlinks are stored as links, never followed; sockets,
// FIFOs and devices are skipped.

const BLOCK = 512;

function octal(n, len) {
  return n.toString(8).padStart(len - 1, '0') + '\0';
}

function paxRecord(key, value) {
  const body = ` ${key}=${value}\n`;
  let len = Buffer.byteLength(body) + 1;
  while (String(len).length + Buffer.byteLength(body) !== len) len = String(len).length + Buffer.byteLength(body);
  return `${len}${body}`;
}

function padTo512(n) { return (BLOCK - (n % BLOCK)) % BLOCK; }

function rawHeader({ name, mode, size, mtime, type, linkname = '' }) {
  const h = Buffer.alloc(BLOCK);
  h.write(name, 0, 100, 'utf8');
  h.write(octal(mode & 0o7777, 8), 100, 'ascii');
  h.write(octal(0, 8), 108, 'ascii');
  h.write(octal(0, 8), 116, 'ascii');
  h.write(octal(size, 12), 124, 'ascii');
  h.write(octal(Math.max(0, Math.floor(mtime)), 12), 136, 'ascii');
  h.write('        ', 148, 'ascii');
  h.write(type, 156, 'ascii');
  h.write(linkname, 157, 100, 'utf8');
  h.write('ustar\0', 257, 'ascii');
  h.write('00', 263, 'ascii');
  h.write('root', 265, 'ascii');
  h.write('root', 297, 'ascii');
  let sum = 0;
  for (const b of h) sum += b;
  h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 'ascii');
  return h;
}

// Header block(s) for one entry: a pax header first when the name, link or
// size does not fit ustar.
function header(e) {
  const ascii = (s) => /^[\x20-\x7e]*$/.test(s);
  const pax = [];
  if (Buffer.byteLength(e.name) > 99 || !ascii(e.name)) pax.push(paxRecord('path', e.name));
  if (e.linkname && (Buffer.byteLength(e.linkname) > 99 || !ascii(e.linkname))) pax.push(paxRecord('linkpath', e.linkname));
  if (e.size > 0o77777777777) pax.push(paxRecord('size', String(e.size)));
  const main = rawHeader({
    ...e,
    name: pax.length ? e.name.replace(/[^\x20-\x7e]/g, '_').slice(-99) : e.name,
    linkname: e.linkname && pax.length ? e.linkname.replace(/[^\x20-\x7e]/g, '_').slice(0, 99) : (e.linkname || ''),
    size: e.size > 0o77777777777 ? 0 : e.size,
  });
  if (!pax.length) return [main];
  const data = Buffer.from(pax.join(''), 'utf8');
  const ph = rawHeader({ name: 'PaxHeaders/' + e.name.replace(/[^\x20-\x7e]/g, '_').slice(-80), mode: 0o644, size: data.length, mtime: e.mtime, type: 'x' });
  return [ph, data, Buffer.alloc(padTo512(data.length)), main];
}

const CHUNK = 1 << 20;

// items: [{ name, data }] (in memory) or [{ name, abs }] (file or folder on
// disk). opts.onBytes(n) for each file chunk read, opts.onSkip(name, err),
// opts.exclude(abs) → true to leave something out.
async function* tarChunks(items, opts = {}) {
  for (const it of items) {
    if (it.data != null) {
      const data = Buffer.isBuffer(it.data) ? it.data : Buffer.from(String(it.data), 'utf8');
      yield* header({ name: it.name, mode: it.mode || 0o600, size: data.length, mtime: (it.mtime || Date.now()) / 1000, type: '0' });
      yield data;
      opts.onBytes?.(data.length);
      yield Buffer.alloc(padTo512(data.length));
      continue;
    }
    yield* walk(it.abs, it.name, opts);
  }
  yield Buffer.alloc(BLOCK * 2);
}

async function* walk(abs, name, opts) {
  if (opts.exclude?.(abs)) return;
  let st;
  try { st = await fsp.lstat(abs); } catch (e) { opts.onSkip?.(name, e); return; }
  const mtime = st.mtimeMs / 1000;
  if (st.isSymbolicLink()) {
    let target;
    try { target = await fsp.readlink(abs); } catch (e) { opts.onSkip?.(name, e); return; }
    yield* header({ name, mode: 0o777, size: 0, mtime, type: '2', linkname: target });
    return;
  }
  if (st.isDirectory()) {
    let list;
    try { list = await fsp.readdir(abs); } catch (e) { opts.onSkip?.(name, e); return; }
    yield* header({ name: name + '/', mode: st.mode, size: 0, mtime, type: '5' });
    list.sort();
    for (const n of list) yield* walk(path.join(abs, n), `${name}/${n}`, opts);
    return;
  }
  if (!st.isFile()) { opts.onSkip?.(name, Object.assign(new Error('kein normaler Ordner oder Datei'), { code: 'ESPECIAL' })); return; }
  let fh;
  try { fh = await fsp.open(abs, 'r'); } catch (e) { opts.onSkip?.(name, e); return; }
  try {
    const size = st.size;
    yield* header({ name, mode: st.mode, size, mtime, type: '0' });
    let done = 0;
    while (done < size) {
      const buf = Buffer.alloc(Math.min(CHUNK, size - done));
      const { bytesRead } = await fh.read(buf, 0, buf.length, done);
      if (!bytesRead) break; // the file shrank while we read it
      done += bytesRead;
      opts.onBytes?.(bytesRead);
      yield bytesRead === buf.length ? buf : buf.subarray(0, bytesRead);
    }
    if (done < size) { opts.onSkip?.(name, Object.assign(new Error('Datei wurde beim Lesen kürzer'), { code: 'ESHRUNK' })); yield Buffer.alloc(size - done); }
    yield Buffer.alloc(padTo512(size));
  } finally {
    await fh.close().catch(() => {});
  }
}

// Bytes and files below the items, for the progress bar.
async function measure(items, opts = {}) {
  let bytes = 0, files = 0;
  async function go(abs) {
    if (opts.exclude?.(abs)) return;
    let st;
    try { st = await fsp.lstat(abs); } catch (_) { return; }
    if (st.isDirectory()) {
      let list = [];
      try { list = await fsp.readdir(abs); } catch (_) { return; }
      for (const n of list) await go(path.join(abs, n));
    } else if (st.isFile()) { bytes += st.size; files++; }
  }
  for (const it of items) {
    if (it.data != null) { bytes += Buffer.byteLength(it.data); files++; } else await go(it.abs);
  }
  return { bytes, files };
}

// ── Encryption (openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -md sha256) ─

function encryptStream(pass, iter = PBKDF2_ITER) {
  const salt = crypto.randomBytes(8);
  const kv = crypto.pbkdf2Sync(String(pass), salt, iter, 48, 'sha256');
  const c = crypto.createCipheriv('aes-256-cbc', kv.subarray(0, 32), kv.subarray(32));
  let head = Buffer.concat([Buffer.from('Salted__'), salt]);
  const lead = (buf) => { if (!head) return buf; const out = Buffer.concat([head, buf]); head = null; return out; };
  return new Transform({
    transform(chunk, _enc, cb) { try { cb(null, lead(c.update(chunk))); } catch (e) { cb(e); } },
    flush(cb) { try { cb(null, lead(c.final())); } catch (e) { cb(e); } },
  });
}

function decryptStream(pass, iter = PBKDF2_ITER) {
  let pre = Buffer.alloc(0);
  let d = null;
  return new Transform({
    transform(chunk, _enc, cb) {
      try {
        if (!d) {
          pre = Buffer.concat([pre, chunk]);
          if (pre.length < 16) return cb();
          if (pre.subarray(0, 8).toString('latin1') !== 'Salted__') return cb(new Error('Keine Hearth-Sicherung'));
          const kv = crypto.pbkdf2Sync(String(pass), pre.subarray(8, 16), iter, 48, 'sha256');
          d = crypto.createDecipheriv('aes-256-cbc', kv.subarray(0, 32), kv.subarray(32));
          chunk = pre.subarray(16);
        }
        cb(null, d.update(chunk));
      } catch (e) { cb(e); }
    },
    flush(cb) {
      try { cb(null, d ? d.final() : Buffer.alloc(0)); } catch (_) { cb(new Error('Falsches Passwort oder beschädigte Sicherung')); }
    },
  });
}

function checkPassphrase(p) {
  const s = String(p || '');
  if (s.length < PASS_MIN) throw bad(`Das Passwort für die Verschlüsselung braucht mindestens ${PASS_MIN} Zeichen`, 'passphrase');
  if (s.length > 256 || LINE_BREAK.test(s)) throw bad('Ungültiges Passwort', 'passphrase');
  return s;
}

const README = (iter) => [
  'Hearth-Sicherung',
  '================',
  '',
  'Entschlüsseln und entpacken (Linux, macOS oder Git Bash):',
  '',
  `  openssl enc -d -aes-256-cbc -pbkdf2 -iter ${iter} -md sha256 -in hearth-backup-….tar.gz.enc | tar xz`,
  '',
  'hearth/  Einstellungen von Hearth (hearth.config.json usw.) und, falls',
  '         vorhanden, Zertifikate und Zugangsdaten des Reverse-Proxys.',
  'files/   Die Ordner, die du zum Sichern ausgewählt hast, mit ihrem Pfad.',
  '',
  'Wiederherstellen: Hearth anhalten, die Dateien aus hearth/ in den',
  'Datenordner von Hearth kopieren (Standard /srv/hearth-data), Hearth starten.',
  '',
].join('\n');

// Everything that lives in the config folder and belongs to Hearth.
function isHearthFile(name) {
  return /^hearth[.-][A-Za-z0-9._-]+\.(json|conf)$/.test(name);
}

// Secrets to mask in task logs and errors.
function secretsOf(b) {
  if (!b || typeof b !== 'object') return [];
  const out = [b.passphrase, ...Object.values(b.secrets || {})];
  // The values inside a pasted rclone.conf too, line by line.
  if (b.secrets?.conf) {
    for (const sec of Object.values(parseConfSections(b.secrets.conf))) out.push(...Object.values(sec).filter((v) => String(v).length >= 12));
  }
  return out.filter((s) => s && String(s).length >= 6).map(String);
}

function redact(text, b) {
  let out = String(text ?? '');
  for (const s of secretsOf(b)) out = out.split(s).join('••••');
  return out;
}

// What the panel may see: no secrets, only whether they are set.
function publicView(b) {
  const t = { ...(b?.target || {}) };
  const spec = TYPES[t.type];
  const set = {};
  for (const k of (spec ? spec.secrets : [])) set[k] = !!b.secrets?.[k];
  return {
    enabled: !!b?.enabled,
    target: t,
    set,
    passphraseSet: !!b?.passphrase,
    schedule: normalizeSchedule(b?.schedule),
    include: { hearth: b?.include?.hearth !== false, paths: [...(b?.include?.paths || [])] },
    keep: clampKeep(b?.keep),
    last: b?.last || null,
    configured: isConfigured(b),
  };
}

// rclone's answer to `config update … --non-interactive`: the next question
// (State) or an error. Older and newer versions print the JSON slightly
// differently; anything that is not JSON counts as "done".
function parseConfigOut(stdout) {
  const s = String(stdout || '');
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a < 0 || b < a) return { state: '', error: '' };
  try {
    const j = JSON.parse(s.slice(a, b + 1));
    return { state: String(j.State || ''), error: String(j.Error || ''), option: j.Option?.Name || '' };
  } catch (_) { return { state: '', error: '' }; }
}

module.exports = {
  REMOTE, FILE_RE, PBKDF2_ITER, TYPES, ALL_FIELDS, ALL_SECRETS, MODES, S3_PROVIDERS, WEBDAV_VENDORS, KEEP_MAX, PASS_MIN,
  defaults, migrate, clampKeep,
  normalizeSchedule, validateSchedule, lastOccurrence, nextRun, isDue,
  cleanPath, parseDriveToken, parseConfSections, validateTarget, isConfigured, targetChanged, buildConf, remoteSpec, remoteFile,
  fileName, backupsOf, toDelete,
  tarChunks, measure, header, paxRecord,
  encryptStream, decryptStream, checkPassphrase, README, isHearthFile,
  secretsOf, redact, publicView, parseConfigOut,
};
