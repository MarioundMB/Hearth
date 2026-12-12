'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createRestartTracker, looksRestarting, exitCodeFromStatus } = require('../lib/restart-loop');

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
  assert.deepEqual(tr.observe('a', 5, { restarting: true }), { restarts: 0, loop: true });
});

test('three restarts within ten minutes make a loop, older ones fall out', () => {
  let t = 0;
  const tr = createRestartTracker({ now: () => t });
  assert.equal(tr.observe('a', 10).loop, false);
  t = 60e3; assert.deepEqual(tr.observe('a', 12), { restarts: 2, loop: false });
  t = 120e3; assert.deepEqual(tr.observe('a', 13), { restarts: 3, loop: true });
  assert.deepEqual(tr.peek('a'), { restarts: 3, loop: true });
  // 11 minutes later nothing new happened
  t = 120e3 + 11 * 60e3;
  assert.equal(tr.peek('a'), null);
  assert.deepEqual(tr.observe('a', 13), { restarts: 0, loop: false });
});

test('a recreated container (counter reset) starts over', () => {
  let t = 0;
  const tr = createRestartTracker({ now: () => t });
  tr.observe('a', 40);
  t = 1000;
  assert.deepEqual(tr.observe('a', 0), { restarts: 0, loop: false });
});

test('forget drops containers that are gone', () => {
  const tr = createRestartTracker({ now: () => 0 });
  tr.observe('a', 1); tr.observe('a', 9);
  tr.forget(['b']);
  assert.equal(tr.peek('a'), null);
});
