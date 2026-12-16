'use strict';

// Dateimanager-API: Neues gehört dem eingestellten Besitzer (Issue #25).
// HEARTH_CHOWN_LOG schreibt die Aufrufe mit, statt sie auszuführen.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startServer } = require('./helpers/server');

test('file manager sets the owner', async (t) => {
  const logFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-chown-')), 'log');
  const srv = await startServer({ env: { HEARTH_CHOWN_LOG: logFile } });
  t.after(() => srv.stop());
  const root = fs.realpathSync(path.join(srv.dir, 'files'));
  const take = () => {
    let l = [];
    try { l = fs.readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean).map((x) => JSON.parse(x)); fs.unlinkSync(logFile); } catch (_) { /* leer */ }
    return l.map((c) => `${path.basename(c.path)} ${c.uid}:${c.gid}`);
  };

  await t.test('migration: 1000:1000', async () => {
    assert.deepEqual(srv.readConfig().fileOwner, { uid: 1000, gid: 1000 });
    assert.deepEqual((await srv.request('GET', '/api/settings')).body.fileOwner, { uid: 1000, gid: 1000 });
  });

  await t.test('new folder, new file, upload, copy', async () => {
    let r = await srv.request('POST', '/api/files/mkdir', { path: '/', name: 'serien' });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(take(), ['serien 1000:1000']);
    r = await srv.request('PUT', '/api/files/content', { path: '/serien/a.txt', content: 'a' });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(take(), ['a.txt 1000:1000']);
    r = await srv.request('PUT', '/api/files/content', { path: '/serien/a.txt', content: 'b' });
    assert.deepEqual(take(), [], 'Bearbeiten ändert den Besitzer nicht');
    const fd = new FormData();
    fd.append('path', '/serien');
    fd.append('files', new Blob(['x']), 'film.mkv');
    r = await srv.upload('/api/files/upload', fd);
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(take(), ['film.mkv 1000:1000']);
    r = await srv.request('POST', '/api/files/copy', { from: '/serien', toDir: '/', name: 'kopie' });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(take().sort(), ['a.txt 1000:1000', 'film.mkv 1000:1000', 'kopie 1000:1000']);
    r = await srv.request('POST', '/api/files/rename', { from: '/kopie', to: '/umbenannt' });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(take(), []);
  });

  await t.test('another owner from the settings, bad values refused', async () => {
    let r = await srv.request('POST', '/api/settings', { fileOwner: { uid: 'root', gid: 0 } });
    assert.equal(r.status, 400);
    r = await srv.request('POST', '/api/settings', { fileOwner: { uid: 1001, gid: 100 } });
    assert.equal(r.status, 200, r.text);
    await srv.request('POST', '/api/files/mkdir', { path: '/', name: 'neu' });
    assert.deepEqual(take(), ['neu 1001:100']);
    r = await srv.request('GET', '/api/files?path=/');
    assert.deepEqual(r.body.owner, { uid: 1001, gid: 100 });
    assert.equal(typeof r.body.items[0].uid, 'number');
  });

  await t.test('change the owner of existing entries', async () => {
    let r = await srv.request('POST', '/api/files/owner', { paths: ['/serien'] });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(take(), ['serien 1001:100']);
    r = await srv.request('POST', '/api/files/owner', { paths: ['/serien'], recursive: true });
    assert.equal(r.status, 200, r.text);
    assert.ok(r.body.taskId);
    let task;
    for (let i = 0; i < 50; i++) {
      const list = (await srv.request('GET', '/api/tasks')).body;
      task = (list.tasks || list).find((x) => x.id === r.body.taskId);
      if (task && task.state !== 'running') break;
      await new Promise((res) => setTimeout(res, 50));
    }
    assert.equal(task.state, 'done', JSON.stringify(task));
    assert.deepEqual(take().sort(), ['a.txt 1001:100', 'film.mkv 1001:100', 'serien 1001:100']);
  });

  await t.test('refused: the root folder, nothing, missing, outside', async () => {
    for (const [body, status] of [[{ paths: ['/'] }, 403], [{ paths: [] }, 400], [{}, 400], [{ paths: ['/gibtsnicht'] }, 404]]) {
      const r = await srv.request('POST', '/api/files/owner', body);
      assert.equal(r.status, status, `${JSON.stringify(body)}: ${r.text}`);
    }
    await srv.request('POST', '/api/files/owner', { paths: ['/../../etc'] });
    assert.deepEqual(take(), []);
    assert.ok(fs.existsSync(root));
  });
});
