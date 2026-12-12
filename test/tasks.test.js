'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createTaskStore } = require('../lib/tasks');

function tmpFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-tasks-'));
  return path.join(dir, 'tasks.json');
}

test('a task walks through its steps and ends as done', () => {
  let t = 1000;
  const store = createTaskStore({ now: () => t });
  const task = store.create({ kind: 'cert', subject: 'seerr.example.com', steps: ['dns', 'cert', 'reload'] });
  assert.equal(task.state, 'running');
  assert.equal(task.step, 0);
  store.step(task.id, 'cert');
  assert.equal(store.get(task.id).step, 1);
  t = 5000;
  store.done(task.id, 'ok');
  const done = store.get(task.id);
  assert.equal(done.state, 'done');
  assert.equal(done.step, 3, 'step = steps.length once done');
  assert.equal(done.finishedAt, 5000);
  assert.deepEqual(store.counts(), { running: 0, failed: 0 });
});

test('a failed task keeps its error and log, and counts until hidden', () => {
  const store = createTaskStore();
  const task = store.create({ kind: 'cert', subject: 'photos.example.com', steps: ['cert', 'reload'] });
  store.log(task.id, 'line one\nline two');
  store.fail(task.id, new Error('DNS-Prüfung fehlgeschlagen'));
  const f = store.get(task.id);
  assert.equal(f.state, 'failed');
  assert.equal(f.error, 'DNS-Prüfung fehlgeschlagen');
  assert.deepEqual(store.logOf(task.id), ['line one', 'line two']);
  assert.deepEqual(store.counts(), { running: 0, failed: 1 });
  store.hide(task.id);
  assert.deepEqual(store.counts(), { running: 0, failed: 0 });
  assert.equal(store.list().length, 0);
});

test('public task objects carry no log, and logs are redacted', () => {
  const store = createTaskStore({ redact: (s) => s.replace(/secret-token/g, '[redacted]') });
  const task = store.create({ kind: 'cert', subject: 'a.example.com' });
  store.log(task.id, 'using secret-token now');
  const pub = store.list()[0];
  assert.equal(pub.log, undefined);
  assert.equal(pub.logLines, 1);
  assert.deepEqual(store.logOf(task.id), ['using [redacted] now']);
  store.fail(task.id, 'acme said secret-token is bad');
  assert.equal(store.get(task.id).error, 'acme said [redacted] is bad');
});

test('running tasks are marked failed after a restart, failed ones survive', () => {
  const file = tmpFile();
  const a = createTaskStore({ file });
  const running = a.create({ kind: 'image-pull', subject: 'nginx:latest' });
  const failed = a.create({ kind: 'cert', subject: 'x.example.com' });
  a.fail(failed.id, 'nope');

  const b = createTaskStore({ file });
  const interrupted = b.load();
  assert.deepEqual(interrupted.map((x) => x.id), [running.id]);
  assert.equal(b.get(running.id).state, 'failed');
  assert.match(b.get(running.id).error, /neu gestartet/);
  assert.equal(b.get(failed.id).error, 'nope');
  // ids keep counting up
  const next = b.create({ kind: 'x' });
  assert.ok(next.id > failed.id);
});

test('hideFinished hides done tasks but keeps failed ones', () => {
  const store = createTaskStore();
  const a = store.create({ kind: 'x' }); store.done(a.id);
  const b = store.create({ kind: 'x' }); store.fail(b.id, 'err');
  store.create({ kind: 'x' });
  store.hideFinished();
  assert.deepEqual(store.list().map((x) => x.state).sort(), ['failed', 'running']);
});

test('old done tasks are pruned, failed ones are not', () => {
  let t = 0;
  const store = createTaskStore({ now: () => t });
  const old = store.create({ kind: 'x' }); store.done(old.id);
  const oldFail = store.create({ kind: 'x' }); store.fail(oldFail.id, 'e');
  t = 8 * 24 * 3600e3;
  const fresh = store.create({ kind: 'x' }); store.done(fresh.id);
  const ids = store.list().map((x) => x.id);
  assert.ok(!ids.includes(old.id));
  assert.ok(ids.includes(oldFail.id));
  assert.ok(ids.includes(fresh.id));
});

test('change events fire, progress updates are throttled', () => {
  let t = 0;
  const store = createTaskStore({ now: () => t });
  const seen = [];
  store.on('change', (task) => seen.push(task.progress ?? null));
  const task = store.create({ kind: 'image-pull' });
  store.progress(task.id, 10);
  store.progress(task.id, 20);          // same instant → swallowed
  t = 1000;
  store.progress(task.id, 30);
  store.done(task.id);                  // state changes always emit
  assert.deepEqual(seen, [null, 10, 30, null]);
});

test('retry runs the handler registered for the kind', async () => {
  const store = createTaskStore();
  const calls = [];
  store.onRetry('cert', (task) => { calls.push(task.meta); return { ok: true }; });
  const task = store.create({ kind: 'cert', meta: { list: 'proxyRules', id: 'r1' } });
  store.fail(task.id, 'x');
  await store.retry(task.id);
  assert.deepEqual(calls, [{ list: 'proxyRules', id: 'r1' }]);
  assert.equal(store.get(task.id).hidden, true, 'the failed attempt makes room for the new one');
  const noHandler = store.create({ kind: 'other' });
  store.fail(noHandler.id, 'x');
  await assert.rejects(store.retry(noHandler.id), /nicht wiederholen/);
});

test('running tasks cannot be retried or hidden', async () => {
  const store = createTaskStore();
  store.onRetry('cert', () => ({}));
  const task = store.create({ kind: 'cert' });
  await assert.rejects(store.retry(task.id), /läuft noch/);
  assert.equal(store.hide(task.id), false);
});

test('findRunning finds a running task by kind and meta', () => {
  const store = createTaskStore();
  const a = store.create({ kind: 'cert', meta: { list: 'proxyRules', id: 'r1' } });
  assert.equal(store.findRunning('cert', (m) => m.id === 'r1').id, a.id);
  store.done(a.id);
  assert.equal(store.findRunning('cert', (m) => m.id === 'r1'), null);
});

test('settle turns an interrupted task into done or back into running', () => {
  const store = createTaskStore();
  const a = store.create({ kind: 'hearth-update', steps: ['fetch', 'restart'] });
  store.fail(a.id, 'interrupted');
  store.settle(a.id, 'done', 'v2.0.0');
  assert.equal(store.get(a.id).state, 'done');
  assert.equal(store.get(a.id).error, null);
  assert.equal(store.get(a.id).detail, 'v2.0.0');
  store.settle(a.id, 'running');
  assert.equal(store.get(a.id).state, 'running');
  store.done(a.id);
  assert.equal(store.get(a.id).state, 'done');
});
