'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createRestartTracker, looksRestarting, exitCodeFromStatus } = require('../lib/restart-loop');

// restarts and loop only (exitCode is checked separately)
const rl = (r) => r && { restarts: r.restarts, loop: r.loop };

test('Docker states that hint at a restart', () => {
  assert.ok(looksRestarting({ State: 'restarting', Status: 'Restarting (1) 3 seconds ago' }));
  assert.ok(looksRestarting({ State: 'running', Status: 'Up 2 seconds' }));
  assert.ok(looksRestarting({ State: 'running', Status: 'Up Less than a second' }));
  assert.ok(!looksRestarting({ State: 'running', Status: 'Up 3 hours' }));
  assert.ok(!looksRestarting({ State: 'running', Status: 'Up About a minute' }));
  assert.ok(!looksRestarting({ State: 'exited', Status: 'Exited (0) 2 days ago' }));
});

test('exit code from the status text', () => {
  assert.equal(exitCodeFromStatus('Restarting (137) 4 seconds ago'), 137);
  assert.equal(exitCodeFromStatus('Up 2 seconds'), null);
});

test('a container restarting is a loop right away', () => {
  const tr = createRestartTracker({ now: () => 0 });
  assert.deepEqual(rl(tr.observe('a', 5, { restarting: true })), { restarts: 0, loop: true });
});

test('three restarts within ten minutes make a loop, older ones fall out', () => {
  let t = 0;
  const tr = createRestartTracker({ now: () => t });
  assert.equal(tr.observe('a', 10).loop, false);
  t = 60e3; assert.deepEqual(rl(tr.observe('a', 12)), { restarts: 2, loop: false });
  t = 120e3; assert.deepEqual(rl(tr.observe('a', 13)), { restarts: 3, loop: true });
  assert.deepEqual(rl(tr.peek('a')), { restarts: 3, loop: true });
  // 11 minutes later nothing new happened
  t = 120e3 + 11 * 60e3;
  assert.equal(tr.peek('a'), null);
  assert.deepEqual(rl(tr.observe('a', 13)), { restarts: 0, loop: false });
});

test('a recreated container (counter reset) starts over', () => {
  let t = 0;
  const tr = createRestartTracker({ now: () => t });
  tr.observe('a', 40);
  t = 1000;
  assert.deepEqual(rl(tr.observe('a', 0)), { restarts: 0, loop: false });
});

test('forget drops containers that are gone', () => {
  const tr = createRestartTracker({ now: () => 0 });
  tr.observe('a', 1); tr.observe('a', 9);
  tr.forget(['b']);
  assert.equal(tr.peek('a'), null);
});

// Seen in the Docker test: between two crashes the container is "Up 1 second"
// and fewer than three restarts were sampled, so the row flipped between
// "Startet ständig neu" and "Läuft" from one refresh to the next.
test('just restarted after a restarting sample in the window is still a loop', () => {
  let t = 0;
  const tr = createRestartTracker({ now: () => t });
  assert.equal(tr.observe('a', 4, { restarting: true, exitCode: 3 }).loop, true);
  t = 20e3;
  const r = tr.observe('a', 5, { restarting: false, exitCode: 0 });
  assert.equal(r.loop, true);
  assert.equal(r.exitCode, 3, 'exit code of the crash, not of the running process');
  assert.deepEqual(rl(tr.peek('a')), { restarts: 1, loop: true });
  assert.equal(tr.peek('a').exitCode, 3);
  assert.equal(tr.peek('a').total, 5, "Docker's RestartCount");
  // stable for longer than the window: over
  t = 20e3 + 11 * 60e3;
  assert.equal(tr.peek('a'), null);
});

test('first look at a container that crashed moments ago with many restarts', () => {
  const tr = createRestartTracker({ now: () => 100e3 });
  // Up 1 second, RestartCount 8, last exit 30 seconds ago
  assert.equal(tr.observe('a', 8, { finishedAt: 70e3, exitCode: 3 }).loop, true);
  // a container restarted once a day ago is not a loop
  const tr2 = createRestartTracker({ now: () => 100e3 });
  assert.equal(tr2.observe('b', 1, { finishedAt: 70e3 }).loop, false);
  assert.equal(tr2.observe('c', 8, { finishedAt: 100e3 - 3 * 3600e3 }).loop, false);
});
