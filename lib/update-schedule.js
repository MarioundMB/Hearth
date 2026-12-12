'use strict';

// Scheduling helpers for the nightly Hearth/Linux auto-update and the
// per-container scheduled updates. Pure functions only (no Docker, no fs
// side effects) so they can be unit-tested — see test/update-schedule.test.js.
//
// NOTE: this is the v1.5.64 behaviour, extracted verbatim from server.js.

function clampTime(cfg) {
  return {
    hour:   Math.max(0, Math.min(23, cfg?.hour   ?? 0)),
    minute: Math.max(0, Math.min(59, cfg?.minute ?? 0)),
  };
}

// Timezone the schedule is interpreted in. v1.5.64 had no detection at all:
// times were whatever the container's own clock said (UTC unless TZ is set).
function detectHostTimezone(/* io */) {
  return undefined;
}

// Next instant the daily {hour, minute} schedule fires, strictly after `now`.
function nextRun(cfg, now = new Date() /* , tz */) {
  const { hour, minute } = clampTime(cfg);
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, minute, 0);
  if (next <= now) next.setDate(next.getDate() + 1);
  return next;
}

// Whether a daily schedule should fire on this scheduler tick.
// v1.5.64 (container updates): exact hour/minute match of the current tick.
function isDue(cfg, lastRunAt, now = new Date() /* , tz, graceMs */) {
  const { hour, minute } = clampTime(cfg);
  return now.getHours() === hour && now.getMinutes() === minute;
}

function hearthUpdateNotification(result) {
  if (result.upToDate) return null;
  return { type: 'update-done', title: 'Hearth updated', body: `Successfully updated to ${result.sha}.` };
}

function linuxJobNotification(job) {
  if (job.rebootRequired) {
    return { type: 'linux-reboot', title: 'Neustart erforderlich', body: 'Ein Linux-Update erfordert einen Server-Neustart.', action: { section: 'updates' } };
  }
  if (job.exitCode === 0) {
    return { type: 'linux-update-done', title: 'Linux aktualisiert', body: 'Alle Systempakete wurden erfolgreich aktualisiert.' };
  }
  return null;
}

// Runs the nightly jobs. v1.5.64: only when the Hearth auto-update is
// enabled, and both jobs are started in the same tick without waiting.
function runNightly(config, { runHearth, runLinux, notify }) {
  const cfg = config.autoUpdate ?? { enabled: true };
  if (!cfg.enabled) return Promise.resolve();
  runHearth()
    .then((r) => { const n = hearthUpdateNotification(r); if (n) notify(n); })
    .catch((e) => notify({ type: 'error', title: 'Auto-update failed', body: e.message }));
  if (config.autoUpdateLinux?.enabled) runLinux();
  return Promise.resolve();
}

module.exports = {
  clampTime,
  detectHostTimezone,
  nextRun,
  isDue,
  hearthUpdateNotification,
  linuxJobNotification,
  runNightly,
};
