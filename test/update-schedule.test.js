'use strict';

// The Hearth container sets no TZ, so the process clock is UTC. Pin that
// here so the tests behave the same on every machine.
process.env.TZ = 'UTC';

const test = require('node:test');
const assert = require('node:assert/strict');
const sched = require('../lib/update-schedule');

const HOUR = 60 * 60 * 1000;

// ── Bug 1: schedule runs in container time (UTC), not the server's zone ──
test('nextRun interprets the configured time in the host timezone (winter, CET)', () => {
  const now = new Date('2026-12-12T10:00:00Z');
  const next = sched.nextRun({ hour: 3, minute: 0 }, now, 'Europe/Berlin');
  assert.equal(next.toISOString(), '2026-12-13T02:00:00.000Z');
});

test('nextRun interprets the configured time in the host timezone (summer, CEST)', () => {
  const now = new Date('2026-07-01T10:00:00Z');
  const next = sched.nextRun({ hour: 3, minute: 0 }, now, 'Europe/Berlin');
  assert.equal(next.toISOString(), '2026-07-02T01:00:00.000Z');
});

test('nextRun stays at 03:00 local across the DST switch', () => {
  // 2027-03-28 is the spring-forward day in Europe.
  const now = new Date('2027-03-27T12:00:00Z');
  const next = sched.nextRun({ hour: 3, minute: 30 }, now, 'Europe/Berlin');
  assert.equal(next.toISOString(), '2027-03-28T01:30:00.000Z');
});

test('detectHostTimezone reads /etc/timezone or the /etc/localtime link of the host', () => {
  const viaFile = sched.detectHostTimezone({
    readFile: (p) => { if (p === '/host/etc/timezone') return 'Europe/Berlin\n'; throw new Error('ENOENT'); },
    readlink: () => { throw new Error('ENOENT'); },
    env: {},
  });
  assert.equal(viaFile, 'Europe/Berlin');

  const viaLink = sched.detectHostTimezone({
    readFile: () => { throw new Error('ENOENT'); },
    readlink: (p) => { if (p === '/host/etc/localtime') return '/usr/share/zoneinfo/America/New_York'; throw new Error('ENOENT'); },
    env: {},
  });
  assert.equal(viaLink, 'America/New_York');

  const fallback = sched.detectHostTimezone({
    readFile: () => { throw new Error('ENOENT'); },
    readlink: () => { throw new Error('ENOENT'); },
    env: {},
  });
  assert.equal(fallback, 'UTC');
});

// ── Bug 4 + 8: exact-minute matching skips runs and never catches up ──
test('isDue fires even if the scheduler tick jumped over the exact minute', () => {
  // Ticks at 02:59:59.99 and 03:01:00.01 local (setInterval drift).
  const tz = 'Europe/Berlin';
  const lastRun = new Date('2026-12-11T02:00:00Z'); // yesterday's run
  assert.equal(sched.isDue({ hour: 3, minute: 0 }, lastRun, new Date('2026-12-12T01:59:59.990Z'), tz), false);
  assert.equal(sched.isDue({ hour: 3, minute: 0 }, lastRun, new Date('2026-12-12T02:01:00.010Z'), tz), true);
});

test('isDue does not fire twice for the same day', () => {
  const tz = 'Europe/Berlin';
  const ranAt = new Date('2026-12-12T02:00:05Z');
  assert.equal(sched.isDue({ hour: 3, minute: 0 }, ranAt, new Date('2026-12-12T02:00:40Z'), tz), false);
});

test('isDue catches up a missed run after a restart, within the grace window', () => {
  const tz = 'Europe/Berlin';
  const lastRun = new Date('2026-12-11T02:00:00Z');
  // Hearth was down at 03:00, comes back at 03:40 local.
  assert.equal(sched.isDue({ hour: 3, minute: 0 }, lastRun, new Date('2026-12-12T02:40:00Z'), tz, 2 * HOUR), true);
  // ...but not in the middle of the day.
  assert.equal(sched.isDue({ hour: 3, minute: 0 }, lastRun, new Date('2026-12-12T11:00:00Z'), tz, 2 * HOUR), false);
});

// ── Bug 2 + 3: Linux tied to Hearth flag, and both run in parallel ──
function recorder() {
  const events = [];
  const delay = (ms) => new Promise((r) => setTimeout(r, ms));
  return {
    events,
    runLinux: async () => { events.push('linux:start'); await delay(20); events.push('linux:end'); return { exitCode: 0 }; },
    runHearth: async () => { events.push('hearth:start'); await delay(5); events.push('hearth:end'); return { upToDate: true, version: '1.0.0' }; },
    notify: (n) => events.push(`notify:${n.type}`),
  };
}

test('runNightly runs the Linux update even if the Hearth auto-update is off', async () => {
  const r = recorder();
  await sched.runNightly({ autoUpdate: { enabled: false }, autoUpdateLinux: { enabled: true } }, r);
  assert.ok(r.events.includes('linux:start'), `events: ${r.events}`);
  assert.ok(!r.events.includes('hearth:start'));
});

test('runNightly runs Linux first and Hearth only after Linux has finished', async () => {
  const r = recorder();
  await sched.runNightly({ autoUpdate: { enabled: true }, autoUpdateLinux: { enabled: true } }, r);
  assert.deepEqual(r.events.filter((e) => !e.startsWith('notify')), ['linux:start', 'linux:end', 'hearth:start', 'hearth:end']);
});

test('runNightly still runs the Hearth update when the Linux update failed', async () => {
  const r = recorder();
  r.runLinux = async () => { r.events.push('linux:start'); throw new Error('apt broke'); };
  await sched.runNightly({ autoUpdate: { enabled: true }, autoUpdateLinux: { enabled: true } }, r);
  assert.ok(r.events.includes('hearth:start'));
  assert.ok(r.events.includes('notify:error'));
});

// ── Bug 5: failed Linux run is silent ──
test('a failed scheduled Linux update produces an error notification', () => {
  const n = sched.linuxJobNotification({ exitCode: 100, rebootRequired: false, output: ['E: dpkg was interrupted\n'] });
  assert.ok(n, 'expected a notification');
  assert.equal(n.type, 'error');
  assert.match(n.body, /100/);
});

// ── Bug 6: "updated to undefined" ──
test('the Hearth update notification names the new version', () => {
  const n = sched.hearthUpdateNotification({ upToDate: false, version: '1.6.0' });
  assert.ok(!/undefined/.test(n.body), n.body);
  assert.match(n.body, /1\.6\.0/);
});

// ── Issue #1: a broken dpkg state gets its own notification with a fix ──
test('a run stopped by dpkg --audit raises a "repair" notification', () => {
  const n = sched.linuxJobNotification({ exitCode: 90, rebootRequired: false, output: [] });
  assert.equal(n.type, 'dpkg-broken');
  assert.equal(n.action?.fix, 'dpkg-repair');
});
