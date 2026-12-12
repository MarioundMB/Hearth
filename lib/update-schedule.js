'use strict';

// Scheduling helpers for the nightly Hearth/Linux auto-update and the
// per-container scheduled updates. Pure functions only (no Docker, no fs
// side effects) so they can be unit-tested — see test/update-schedule.test.js.
//
// Times in the config ({hour, minute}) are wall-clock times in the SERVER's
// timezone. The Hearth container itself sets no TZ (so its clock is UTC);
// the zone is read from the host instead (detectHostTimezone).

const { EXIT_DPKG_BROKEN } = require('./linux-update');

const DEFAULT_GRACE_MS = 2 * 60 * 60 * 1000; // catch up runs missed by ≤ 2 h

function clampTime(cfg) {
  return {
    hour:   Math.max(0, Math.min(23, parseInt(cfg?.hour, 10)   || 0)),
    minute: Math.max(0, Math.min(59, parseInt(cfg?.minute, 10) || 0)),
  };
}

function isValidTimezone(tz) {
  if (!tz || typeof tz !== 'string') return false;
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch (_) { return false; }
}

// Host timezone: Debian/Ubuntu keep it in /etc/timezone, everything with
// systemd has /etc/localtime → /usr/share/zoneinfo/<Zone>. The host root
// is mounted at /host (docker-compose.yml).
function detectHostTimezone({ readFile, readlink, env = process.env } = {}) {
  const candidates = [];
  try { candidates.push(String(readFile('/host/etc/timezone')).trim()); } catch (_) {}
  try {
    const link = String(readlink('/host/etc/localtime'));
    const m = link.match(/zoneinfo\/(.+)$/);
    if (m) candidates.push(m[1]);
  } catch (_) {}
  if (env.TZ) candidates.push(String(env.TZ).replace(/^:/, ''));
  return candidates.find(isValidTimezone) || 'UTC';
}

// Wall-clock parts of `date` in `tz`.
function zonedParts(date, tz) {
  const f = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23',
    year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
  });
  const p = Object.fromEntries(f.formatToParts(date).map((x) => [x.type, x.value]));
  return { year: +p.year, month: +p.month, day: +p.day, hour: +p.hour, minute: +p.minute, second: +p.second };
}

// Offset of `tz` from UTC (ms) at instant `ts`.
function tzOffset(ts, tz) {
  const p = zonedParts(new Date(ts), tz);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(ts / 1000) * 1000;
}

// UTC instant of a wall-clock time in `tz`. Times that don't exist (the
// hour skipped at the spring DST switch) resolve to the same wall time + 1 h.
function zonedTimeToUtc(year, month, day, hour, minute, tz) {
  const guess = Date.UTC(year, month - 1, day, hour, minute, 0);
  let ts = guess - tzOffset(guess, tz);
  const off2 = tzOffset(ts, tz);
  if (off2 !== tzOffset(guess, tz)) ts = guess - off2;
  return new Date(ts);
}

function addDays(year, month, day, n) {
  const d = new Date(Date.UTC(year, month - 1, day + n));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

// Most recent instant ≤ now at which the daily schedule fired.
function lastOccurrence(cfg, now = new Date(), tz = 'UTC') {
  const { hour, minute } = clampTime(cfg);
  const today = zonedParts(now, tz);
  let occ = zonedTimeToUtc(today.year, today.month, today.day, hour, minute, tz);
  if (occ > now) {
    const y = addDays(today.year, today.month, today.day, -1);
    occ = zonedTimeToUtc(y.year, y.month, y.day, hour, minute, tz);
  }
  return occ;
}

// Next instant the daily schedule fires, strictly after `now`.
function nextRun(cfg, now = new Date(), tz = 'UTC') {
  const { hour, minute } = clampTime(cfg);
  const today = zonedParts(now, tz);
  let next = zonedTimeToUtc(today.year, today.month, today.day, hour, minute, tz);
  if (next <= now) {
    const t = addDays(today.year, today.month, today.day, 1);
    next = zonedTimeToUtc(t.year, t.month, t.day, hour, minute, tz);
  }
  return next;
}

// Whether a daily schedule should fire on this scheduler tick: the latest
// occurrence has passed, it hasn't run since, and it's not older than the
// grace window (so a server that was off at 03:00 catches up when it comes
// back at 03:40, but not at noon). Independent of tick timing.
function isDue(cfg, lastRunAt, now = new Date(), tz = 'UTC', graceMs = DEFAULT_GRACE_MS) {
  const occ = lastOccurrence(cfg, now, tz);
  if (now - occ > graceMs) return false;
  const last = lastRunAt ? new Date(lastRunAt) : null;
  return !last || isNaN(last) || last < occ;
}

function hearthUpdateNotification(result) {
  if (!result || result.upToDate) return null;
  return {
    type: 'update-done',
    title: 'Hearth wird aktualisiert',
    body: `Update auf v${result.version} wurde gestartet. Hearth startet gleich neu.`,
    action: { section: 'updates' },
  };
}

function lastLines(output, n = 3) {
  return (output || []).join('').trim().split('\n').slice(-n).join(' · ').slice(0, 300);
}

function linuxJobNotification(job) {
  if (job.exitCode === EXIT_DPKG_BROKEN) {
    return {
      type: 'dpkg-broken',
      title: 'Paketverwaltung blockiert',
      body: 'dpkg wurde bei einem früheren Update unterbrochen. Bis zur Reparatur werden keine Linux-Updates installiert, auch keine Sicherheitsupdates.',
      action: { section: 'updates', fix: 'dpkg-repair' },
    };
  }
  if (job.exitCode !== 0) {
    const tail = lastLines(job.output);
    return {
      type: 'error',
      title: 'Linux-Update fehlgeschlagen',
      body: `Das automatische Linux-Update ist mit Code ${job.exitCode} abgebrochen.${tail ? ` ${tail}` : ''}`,
      action: { section: 'updates' },
    };
  }
  if (job.rebootRequired) {
    return { type: 'linux-reboot', title: 'Neustart erforderlich', body: 'Ein Linux-Update erfordert einen Server-Neustart.', action: { section: 'updates' } };
  }
  return { type: 'linux-update-done', title: 'Linux aktualisiert', body: 'Alle Systempakete wurden erfolgreich aktualisiert.' };
}

// Runs the nightly jobs in a fixed order: Linux first, then Hearth, never
// at the same time (a Hearth rebuild must not race an apt run, and the
// Hearth restart must not orphan the Linux job). Each part is independent:
// Linux off → only Hearth; Hearth off → only Linux; a failed Linux run
// is reported and does not stop the Hearth update.
async function runNightly(config, { runHearth, runLinux, notify }) {
  const hearthOn = (config.autoUpdate ?? { enabled: true }).enabled !== false;
  const linuxOn  = !!config.autoUpdateLinux?.enabled;

  if (linuxOn) {
    try {
      const job = await runLinux();
      if (job) notify(linuxJobNotification(job));
    } catch (e) {
      notify({ type: 'error', title: 'Linux-Update fehlgeschlagen', body: e.message, action: { section: 'updates' } });
    }
  }
  if (hearthOn) {
    try {
      const n = hearthUpdateNotification(await runHearth());
      if (n) notify(n);
    } catch (e) {
      notify({ type: 'error', title: 'Hearth-Update fehlgeschlagen', body: e.message, action: { section: 'updates' } });
    }
  }
}

module.exports = {
  DEFAULT_GRACE_MS,
  clampTime,
  isValidTimezone,
  detectHostTimezone,
  zonedParts,
  zonedTimeToUtc,
  lastOccurrence,
  nextRun,
  isDue,
  hearthUpdateNotification,
  linuxJobNotification,
  runNightly,
};
