'use strict';

// Task center API: list, live updates (SSE), hide, restart behaviour.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startServer } = require('./helpers/server');

test('tasks API', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-tasks-api-'));
  const tasksPath = path.join(dir, 'tasks.json');
  fs.writeFileSync(tasksPath, JSON.stringify({
    nextId: 3,
    tasks: [
      { id: 1, kind: 'image-pull', subject: 'nginx:latest', steps: ['pull'], step: 0, state: 'running', startedAt: 1, log: [] },
      { id: 2, kind: 'cert', subject: 'a.example.com', steps: ['cert', 'reload'], step: 2, state: 'done', startedAt: Date.now(), finishedAt: Date.now(), log: ['ok'] },
    ],
  }));
  const srv = await startServer({ env: { HEARTH_TASKS_PATH: tasksPath } });
  t.after(() => srv.stop());

  await t.test('a task running at shutdown comes back as failed', async () => {
    const r = await srv.request('GET', '/api/tasks');
    assert.equal(r.status, 200);
    const pull = r.body.tasks.find((x) => x.id === 1);
    assert.equal(pull.state, 'failed');
    assert.match(pull.error, /neu gestartet/);
    assert.deepEqual(r.body.counts, { running: 0, failed: 1 });
    assert.equal(pull.log, undefined, 'logs only via /log');
  });

  await t.test('the live stream starts with a snapshot', async () => {
    const res = await srv.request('GET', '/api/tasks/stream', undefined, { raw: true });
    assert.equal(res.headers.get('content-type'), 'text/event-stream');
    const reader = res.body.getReader();
    let text = '';
    while (!text.includes('\n\n')) text += new TextDecoder().decode((await reader.read()).value);
    await reader.cancel();
    assert.match(text, /^event: snapshot\ndata: /);
    const data = JSON.parse(text.split('\n')[1].slice(6));
    assert.equal(data.tasks.length, 2);
  });

  await t.test('log, hide and hide-done', async () => {
    const log = await srv.request('GET', '/api/tasks/2/log');
    assert.deepEqual(log.body.lines, ['ok']);
    assert.equal((await srv.request('GET', '/api/tasks/99/log')).status, 404);
    assert.equal((await srv.request('POST', '/api/tasks/1/hide')).status, 200);
    let r = await srv.request('GET', '/api/tasks');
    assert.deepEqual(r.body.counts, { running: 0, failed: 0 });
    await srv.request('POST', '/api/tasks/hide-done');
    r = await srv.request('GET', '/api/tasks');
    assert.equal(r.body.tasks.length, 0);
  });

  await t.test('a task without retry handler says so', async () => {
    const r = await srv.request('POST', '/api/tasks/1/retry');
    assert.equal(r.status, 400);
  });
});
