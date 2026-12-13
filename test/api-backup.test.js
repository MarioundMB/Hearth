'use strict';

// Backup-API gegen ein nachgestelltes rclone (test/helpers/fake-rclone.js):
// ein „Server“ ist ein Ordner, jeder Aufruf wird mitgeschrieben.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { startServer } = require('./helpers/server');
const backupLib = require('../lib/backup');

const FAKE = path.join(__dirname, 'helpers', 'fake-rclone.js');
const PASS = 'sftp-geheim-4711';
const PHRASE = 'verschluessel-mich-42';

function fakeRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-rclone-'));
  return {
    root,
    calls: () => { try { return fs.readFileSync(path.join(root, 'calls.log'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch (_) { return []; } },
    clear: () => { try { fs.unlinkSync(path.join(root, 'calls.log')); } catch (_) { /* */ } },
    fail: (m) => fs.writeFileSync(path.join(root, 'fail.json'), JSON.stringify(m || {})),
    dir: (p) => path.join(root, 'hearth-backup', p),
  };
}

async function waitTask(srv, id) {
  for (let i = 0; i < 200; i++) {
    const r = await srv.request('GET', '/api/tasks');
    const t = r.body.tasks.find((x) => x.id === id);
    if (t && t.state !== 'running') return t;
    await new Promise((res) => setTimeout(res, 50));
  }
  throw new Error('Aufgabe wurde nicht fertig');
}

// Minimaler tar-Leser: Name → Inhalt (pax-Pfade eingeschlossen).
function untar(buf) {
  const out = {};
  let off = 0, paxPath = null;
  while (off + 512 <= buf.length) {
    const h = buf.subarray(off, off + 512);
    if (h.every((x) => x === 0)) break;
    const name = h.subarray(0, 100).toString('utf8').replace(/\0.*$/s, '');
    const size = parseInt(h.subarray(124, 136).toString('ascii').replace(/\0.*$/s, '').trim() || '0', 8);
    const type = String.fromCharCode(h[156]);
    const data = buf.subarray(off + 512, off + 512 + size);
    off += 512 + Math.ceil(size / 512) * 512;
    if (type === 'x') { paxPath = (/\d+ path=([^\n]*)\n/.exec(data.toString('utf8')) || [])[1] || null; continue; }
    out[paxPath || name] = { type, data };
    paxPath = null;
  }
  return out;
}

function openArchive(file, pass) {
  const enc = fs.readFileSync(file);
  const salt = enc.subarray(8, 16);
  const kv = require('crypto').pbkdf2Sync(pass, salt, backupLib.PBKDF2_ITER, 48, 'sha256');
  const d = require('crypto').createDecipheriv('aes-256-cbc', kv.subarray(0, 32), kv.subarray(32));
  return untar(zlib.gunzipSync(Buffer.concat([d.update(enc.subarray(16)), d.final()])));
}

const SFTP = { type: 'sftp', host: 'nas.local', user: 'me', path: 'Hearth', secrets: { password: PASS } };

test('Backup-API', async (t) => {
  const fake = fakeRoot();
  const srv = await startServer({ env: { HEARTH_RCLONE: FAKE, FAKE_RCLONE_ROOT: fake.root } });
  t.after(() => srv.stop());
  const files = path.join(srv.dir, 'files');
  fs.mkdirSync(path.join(files, 'appdata', 'db'), { recursive: true });
  fs.writeFileSync(path.join(files, 'appdata', 'db', 'data.txt'), 'wichtig');
  const confFile = path.join(srv.dir, 'hearth.backup-rclone.conf');

  await t.test('Grundzustand: aus, kein Server, Migration gespeichert', async () => {
    const r = await srv.request('GET', '/api/backup');
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.available, true);
    assert.equal(r.body.rclone, '1.72.0');
    assert.equal(r.body.enabled, false);
    assert.equal(r.body.configured, false);
    assert.equal(r.body.target.type, '');
    assert.deepEqual(r.body.include, { hearth: true, paths: [] });
    assert.equal(srv.readConfig().backup.keep, 7);
  });

  await t.test('Falsche Angaben werden abgelehnt', async () => {
    for (const [body, re] of [
      [{ target: { type: 'sftp', host: 'nas', user: 'me' } }, /Passwort oder einen Schlüssel/],
      [{ passphrase: 'kurz' }, /mindestens 8/],
      [{ enabled: true, target: SFTP }, /Passwort für die Verschlüsselung/],
      [{ include: { hearth: true, paths: ['/'] } }, /Unterordner/],
      [{ include: { hearth: false, paths: [] } }, /was gesichert/],
      [{ schedule: { mode: 'weekly', days: [] } }, /Wochentag/],
    ]) {
      const r = await srv.request('PUT', '/api/backup', body);
      assert.equal(r.status, 400, JSON.stringify(body) + ' ' + r.text);
      assert.match(r.body.error, re);
    }
    assert.equal(fs.existsSync(confFile), false);
  });

  await t.test('Speichern: Geheimnisse bleiben auf dem Server, rclone.conf mit verschleiertem Passwort', async () => {
    const r = await srv.request('PUT', '/api/backup', {
      enabled: true, target: SFTP, passphrase: PHRASE,
      schedule: { mode: 'weekly', days: [1, 4], hour: 2, minute: 30 },
      include: { hearth: true, paths: ['appdata', '/appdata/'] }, keep: 3,
    });
    assert.equal(r.status, 200, r.text);
    assert.doesNotMatch(r.text, new RegExp(`${PASS}|${PHRASE}`));
    assert.deepEqual(r.body.set, { password: true, keyPem: false });
    assert.equal(r.body.passphraseSet, true);
    assert.equal(r.body.configured, true);
    assert.deepEqual(r.body.include.paths, ['/appdata']);
    assert.ok(r.body.nextRun);
    const conf = fs.readFileSync(confFile, 'utf8');
    assert.match(conf, /^\[hearth-backup\]\ntype = sftp\nhost = nas.local\nuser = me\npass = obs-/);
    assert.doesNotMatch(conf, new RegExp(PASS));
    // das Passwort ging über stdin an rclone obscure, nicht über die Kommandozeile
    assert.ok(!JSON.stringify(fake.calls()).includes(PASS));
    const s = await srv.request('GET', '/api/settings');
    assert.doesNotMatch(s.text, new RegExp(`${PASS}|${PHRASE}|backup`));

    // leeres Passwort beim nächsten Speichern: das alte bleibt, conf unverändert
    fake.clear();
    const again = await srv.request('PUT', '/api/backup', { target: { ...SFTP, secrets: { password: '' } }, keep: 3 });
    assert.equal(again.status, 200, again.text);
    assert.equal(again.body.set.password, true);
    assert.equal(fake.calls().length, 0);
  });

  await t.test('Verbindung testen legt den Ordner an', async () => {
    const r = await srv.request('POST', '/api/backup/test');
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.backups, 0);
    assert.ok(fs.existsSync(fake.dir('Hearth')));
  });

  await t.test('Jetzt sichern: verschlüsseltes Archiv mit Einstellungen und Ordnern, alte werden aufgeräumt', async () => {
    const dir = fake.dir('Hearth');
    for (const d of ['2026-01-01', '2026-01-02', '2026-01-03']) fs.writeFileSync(path.join(dir, `hearth-backup-${d}_030000.tar.gz.enc`), 'alt');
    fs.writeFileSync(path.join(dir, 'fremd.txt'), 'nicht anfassen');

    const r = await srv.request('POST', '/api/backup/run');
    assert.equal(r.status, 200, r.text);
    assert.ok(r.body.taskId);
    const busy = await srv.request('POST', '/api/backup/run');
    assert.equal(busy.status, 409);
    const task = await waitTask(srv, r.body.taskId);
    assert.equal(task.state, 'done', JSON.stringify(task));
    assert.equal(task.kind, 'backup');

    const names = fs.readdirSync(dir).sort();
    const mine = names.filter((n) => backupLib.FILE_RE.test(n));
    assert.equal(mine.length, 3, names.join(','));
    assert.ok(names.includes('fremd.txt'));
    assert.ok(!names.includes('hearth-backup-2026-01-01_030000.tar.gz.enc'));
    const newest = mine[mine.length - 1];
    assert.ok(newest.startsWith('hearth-backup-20'));

    const tar = openArchive(path.join(dir, newest), PHRASE);
    assert.ok(tar['README.txt']);
    assert.equal(tar['files/appdata/db/data.txt'].data.toString(), 'wichtig');
    const cfg = JSON.parse(tar['hearth/hearth.config.json'].data.toString());
    assert.equal(cfg.backup.secrets.password, PASS); // vollständige Sicherung – nur verschlüsselt
    assert.ok(tar['hearth/hearth.backup-rclone.conf']);
    assert.ok(!fs.readFileSync(path.join(dir, newest)).includes(Buffer.from(PASS)));

    const last = (await srv.request('GET', '/api/backup')).body.last;
    assert.equal(last.ok, true);
    assert.equal(last.file, newest);
    assert.equal(last.removed, 1);

    const list = await srv.request('GET', '/api/backup/list');
    assert.equal(list.body.files.length, 3);
    assert.equal(list.body.files[0].name, newest);

    const log = await srv.request('GET', `/api/tasks/${r.body.taskId}/log`);
    assert.doesNotMatch(log.text, new RegExp(`${PASS}|${PHRASE}`));
  });

  await t.test('Fehler beim Hochladen: Aufgabe schlägt fehl, Rest wird entfernt, Hinweis erscheint', async () => {
    fake.fail({ rcat: `permission denied for ${PASS}` });
    fake.clear();
    const r = await srv.request('POST', '/api/backup/run');
    const task = await waitTask(srv, r.body.taskId);
    fake.fail({});
    assert.equal(task.state, 'failed');
    assert.match(task.error, /permission denied/);
    assert.doesNotMatch(JSON.stringify(task), new RegExp(PASS));
    await new Promise((res) => setTimeout(res, 300));
    assert.ok(fake.calls().some((c) => c.args[0] === 'deletefile'));
    const v = (await srv.request('GET', '/api/backup')).body;
    assert.equal(v.last.ok, false);
    assert.doesNotMatch(v.last.error, new RegExp(PASS));
    const n = await srv.request('GET', '/api/notifications');
    assert.ok(n.body.some((x) => x.type === 'backup-failed' && x.action?.section === 'backup'));
    assert.doesNotMatch(fs.readFileSync(path.join(srv.dir, 'hearth.tasks.json'), 'utf8'), new RegExp(`${PASS}|${PHRASE}`));
  });

  await t.test('iCloud: Anmeldung mit Bestätigungscode', async () => {
    const r = await srv.request('PUT', '/api/backup', { target: { type: 'icloud', appleId: 'me@icloud.com', path: 'Hearth', secrets: { password: 'apple-pw-123' } } });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.configured, false);
    assert.equal((await srv.request('POST', '/api/backup/test')).status, 409);
    assert.equal((await srv.request('POST', '/api/backup/icloud', { code: '123456' })).status, 409);

    const a = await srv.request('POST', '/api/backup/icloud', {});
    assert.equal(a.status, 200, a.text);
    assert.equal(a.body.needCode, true);
    const wrong = await srv.request('POST', '/api/backup/icloud', { code: '000000' });
    assert.equal(wrong.status, 400);
    assert.match(wrong.body.error, /Invalid 2FA/);
    const ok = await srv.request('POST', '/api/backup/icloud', { code: '123 456' });
    assert.equal(ok.status, 200, ok.text);
    assert.equal(ok.body.needCode, false);
    assert.equal(ok.body.view.configured, true);
    assert.ok(ok.body.view.target.loginAt);
    assert.match(fs.readFileSync(confFile, 'utf8'), /type = iclouddrive\napple_id = me@icloud.com\npassword = obs-[\s\S]*trust_token/);
  });

  await t.test('Server entfernen', async () => {
    const r = await srv.request('PUT', '/api/backup', { enabled: false, target: { type: '' } });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.configured, false);
    assert.equal(fs.readFileSync(confFile, 'utf8'), '');
    assert.deepEqual(srv.readConfig().backup.secrets, {});
  });
});

test('Backup nach Zeitplan', async (t) => {
  const fake = fakeRoot();
  const now = new Date(Date.now() - 60_000);
  const srv = await startServer({
    env: { HEARTH_RCLONE: FAKE, FAKE_RCLONE_ROOT: fake.root, HEARTH_BACKUP_TICK_MS: '200' },
    config: {
      timezone: 'UTC',
      schedulerState: { nightly: new Date().toISOString(), containers: {}, backup: new Date(Date.now() - 86400e3).toISOString() },
      backup: {
        ...backupLib.defaults(), enabled: true, passphrase: PHRASE,
        target: { type: 'sftp', host: 'nas', user: 'me', path: 'Plan' }, secrets: { password: PASS },
        schedule: { mode: 'daily', days: [0], day: 1, hour: now.getUTCHours(), minute: now.getUTCMinutes() },
      },
    },
  });
  t.after(() => srv.stop());
  let task;
  for (let i = 0; i < 100 && !task; i++) {
    await new Promise((res) => setTimeout(res, 100));
    task = (await srv.request('GET', '/api/tasks')).body.tasks.find((x) => x.kind === 'backup');
  }
  assert.ok(task, 'kein geplantes Backup gestartet\n' + srv.log);
  const done = await waitTask(srv, task.id);
  assert.equal(done.state, 'done', JSON.stringify(done));
  assert.equal(srv.readConfig().backup.last.trigger, 'schedule');
  assert.equal(fs.readdirSync(fake.dir('Plan')).filter((n) => backupLib.FILE_RE.test(n)).length, 1);
  // läuft nicht ein zweites Mal für denselben Termin
  await new Promise((res) => setTimeout(res, 800));
  assert.equal((await srv.request('GET', '/api/tasks')).body.tasks.filter((x) => x.kind === 'backup').length, 1);
});
