'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { spawnSync } = require('child_process');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const b = require('../lib/backup');

const obscure = async (s) => `OBS(${s})`;

test('Zeitplan: täglich, wöchentlich, monatlich, mit Nachholfenster', () => {
  const tz = 'Europe/Berlin';
  // Sa 2026-12-12 10:00 Berlin = 09:00 UTC
  const now = new Date('2026-12-12T09:00:00Z');
  const daily = { mode: 'daily', hour: 3, minute: 0 };
  assert.strictEqual(b.lastOccurrence(daily, now, tz).toISOString(), '2026-12-12T02:00:00.000Z');
  assert.strictEqual(b.nextRun(daily, now, tz).toISOString(), '2026-12-13T02:00:00.000Z');

  const weekly = { mode: 'weekly', days: [1, 3], hour: 22, minute: 30 }; // Mo, Mi
  assert.strictEqual(b.lastOccurrence(weekly, now, tz).toISOString(), '2026-12-09T21:30:00.000Z');
  assert.strictEqual(b.nextRun(weekly, now, tz).toISOString(), '2026-12-14T21:30:00.000Z');

  // Tag 31 im Februar → letzter Tag
  const monthly = { mode: 'monthly', day: 31, hour: 1, minute: 0 };
  assert.strictEqual(b.nextRun(monthly, new Date('2027-02-10T00:00:00Z'), 'UTC').toISOString(), '2027-02-28T01:00:00.000Z');
  assert.strictEqual(b.nextRun(monthly, now, tz).toISOString(), '2026-12-31T00:00:00.000Z');

  // fällig: gerade vorbei, noch nicht gelaufen
  const at = new Date('2026-12-12T02:20:00Z');
  assert.strictEqual(b.isDue(daily, '2026-12-11T02:00:05Z', at, tz), true);
  assert.strictEqual(b.isDue(daily, '2026-12-12T02:00:05Z', at, tz), false);
  // länger als 2 h her → nicht nachholen
  assert.strictEqual(b.isDue(daily, '2026-12-11T02:00:05Z', new Date('2026-12-12T05:00:00Z'), tz), false);
  // an einem Tag ohne Lauf nichts fällig
  assert.strictEqual(b.isDue(weekly, null, new Date('2026-12-12T21:31:00Z'), tz), false);
});

test('Zeitplan wird bereinigt und geprüft', () => {
  assert.deepStrictEqual(b.normalizeSchedule({ mode: 'x', hour: 99, minute: -3, days: [9, 2, 2], day: 40 }),
    { mode: 'daily', days: [2], day: 31, hour: 23, minute: 0 });
  assert.throws(() => b.validateSchedule({ mode: 'weekly', days: [] }), /Wochentag/);
  assert.deepStrictEqual(b.validateSchedule({ mode: 'weekly', days: ['1', 5], hour: '4', minute: '15' }).days, [1, 5]);
});

test('Ziel: Pflichtangaben, Geheimnisse behalten, Fehler pro Feld', () => {
  assert.throws(() => b.validateTarget({ type: 'ftp' }), /Unbekannte/);
  assert.throws(() => b.validateTarget({ type: 'sftp', host: 'nas', user: 'me' }), (e) => e.field === 'password');
  assert.throws(() => b.validateTarget({ type: 'sftp', host: 'bad host!', user: 'me', secrets: { password: 'x' } }), (e) => e.field === 'host');
  assert.throws(() => b.validateTarget({ type: 'sftp', host: 'nas', port: '70000', user: 'me', secrets: { password: 'x' } }), (e) => e.field === 'port');
  assert.throws(() => b.validateTarget({ type: 'sftp', host: 'nas', user: 'me\nx', secrets: { password: 'x' } }), (e) => e.field === 'user');
  assert.throws(() => b.validateTarget({ type: 'smb', host: 'nas', path: '' }), (e) => e.field === 'path');
  assert.throws(() => b.validateTarget({ type: 'webdav', url: 'ftp://x' }), (e) => e.field === 'url');
  assert.throws(() => b.validateTarget({ type: 'sftp', host: 'nas', user: 'me', path: 'a/../b', secrets: { password: 'x' } }), (e) => e.field === 'path');

  const first = b.validateTarget({ type: 'sftp', host: 'nas.local', port: '2222', user: 'me', path: '/backups/hearth/', secrets: { password: 'geheim123' } });
  assert.deepStrictEqual(first.target, { type: 'sftp', path: 'backups/hearth', host: 'nas.local', port: '2222', user: 'me' });
  // leeres Passwort → altes bleibt
  const again = b.validateTarget({ type: 'sftp', host: 'nas.local', user: 'me', path: 'x', secrets: { password: '' } }, first.target, first.secrets);
  assert.strictEqual(again.secrets.password, 'geheim123');
  // anderer Typ → Geheimnisse weg
  assert.throws(() => b.validateTarget({ type: 'webdav', url: 'https://x', user: 'me' }, first.target, first.secrets).secrets.password.length, TypeError);
});

test('Google Drive: Token aus der Ausgabe von rclone authorize', () => {
  const out = 'Paste the following into your remote machine --->\n{"access_token":"ya29.a","token_type":"Bearer","refresh_token":"1//r","expiry":"2026-12-13T10:00:00Z"}\n<---End paste';
  const { secrets } = b.validateTarget({ type: 'drive', path: 'Hearth', secrets: { token: out } });
  assert.strictEqual(JSON.parse(secrets.token).refresh_token, '1//r');
  assert.throws(() => b.validateTarget({ type: 'drive', secrets: { token: 'nope' } }), (e) => e.field === 'token');
  assert.throws(() => b.validateTarget({ type: 'drive', secrets: { token: '{"foo":1}' } }), /refresh_token/);
});

test('iCloud: neue Anmeldung nötig, sobald Konto oder Passwort sich ändern', () => {
  const a = b.validateTarget({ type: 'icloud', appleId: 'me@icloud.com', secrets: { password: 'pw-123456' } });
  assert.strictEqual(a.target.loginAt, null);
  assert.strictEqual(b.isConfigured({ target: a.target, secrets: a.secrets }), false);
  const logged = { ...a.target, loginAt: '2026-12-13T10:00:00Z' };
  assert.strictEqual(b.isConfigured({ target: logged, secrets: a.secrets }), true);
  const keep = b.validateTarget({ type: 'icloud', appleId: 'me@icloud.com', path: 'Neu' }, logged, a.secrets);
  assert.strictEqual(keep.target.loginAt, '2026-12-13T10:00:00Z');
  const pw = b.validateTarget({ type: 'icloud', appleId: 'me@icloud.com', secrets: { password: 'anders-123' } }, logged, a.secrets);
  assert.strictEqual(pw.target.loginAt, null);
  assert.throws(() => b.validateTarget({ type: 'icloud', appleId: 'kein-at', secrets: { password: 'x' } }), (e) => e.field === 'appleId');
});

test('rclone.conf: Passwörter verschleiert, Schlüssel einzeilig, eigene Konfiguration unverändert', async () => {
  const sftp = b.validateTarget({ type: 'sftp', host: 'nas', user: 'me', secrets: { keyPem: '-----BEGIN OPENSSH PRIVATE KEY-----\r\nAAA\r\nBBB\r\n-----END OPENSSH PRIVATE KEY-----', password: 'pw' } });
  const conf = await b.buildConf(sftp.target, sftp.secrets, obscure);
  assert.match(conf, /^\[hearth-backup\]\ntype = sftp\nhost = nas\nuser = me\npass = OBS\(pw\)\nkey_pem = -----BEGIN OPENSSH PRIVATE KEY-----\\nAAA\\nBBB\\n-----END OPENSSH PRIVATE KEY-----\n$/);

  const s3 = b.validateTarget({ type: 's3', provider: 'Minio', endpoint: 'http://minio:9000', accessKeyId: 'AKIA1', path: 'bucket/hearth', secrets: { secretAccessKey: 'sk' } });
  const s3conf = await b.buildConf(s3.target, s3.secrets, obscure);
  assert.match(s3conf, /secret_access_key = sk\n/);
  assert.doesNotMatch(s3conf, /OBS/);
  assert.throws(() => b.validateTarget({ type: 's3', provider: 'Minio', accessKeyId: 'A', path: 'b', secrets: { secretAccessKey: 'x' } }), (e) => e.field === 'endpoint');

  const own = '[box]\ntype = webdav\nurl = https://x\npass = abcdefabcdefabcdef\n';
  const r = b.validateTarget({ type: 'rclone', remote: 'box', path: 'Sicherung', secrets: { conf: own } });
  assert.strictEqual(await b.buildConf(r.target, r.secrets, obscure), own);
  assert.strictEqual(b.remoteSpec(r.target), 'box:Sicherung');
  assert.strictEqual(b.remoteFile({ type: 'drive', path: '' }, 'f'), 'hearth-backup:f');
  assert.throws(() => b.validateTarget({ type: 'rclone', remote: 'other', secrets: { conf: own } }), /\[other\]/);
  // Werte aus der eigenen Konfiguration werden in Logs maskiert
  assert.strictEqual(b.redact('fail abcdefabcdefabcdef', { secrets: r.secrets }), 'fail ••••');
});

test('Aufräumen: nur eigene Dateien, die neuesten bleiben', () => {
  const list = [
    { Name: 'hearth-backup-2026-12-10_030000.tar.gz.enc', Size: 5 },
    { Name: 'hearth-backup-2026-12-12_030000.tar.gz.enc', Size: 5 },
    { Name: 'hearth-backup-2026-12-11_030000.tar.gz.enc', Size: 5 },
    { Name: 'urlaub.jpg', Size: 5 },
    { Name: 'hearth-backup-x.tar.gz.enc', Size: 5 },
    { Name: 'hearth-backup-2026-12-01_030000.tar.gz.enc', IsDir: true },
  ];
  assert.deepStrictEqual(b.toDelete(list, 2), ['hearth-backup-2026-12-10_030000.tar.gz.enc']);
  assert.deepStrictEqual(b.toDelete(list, 7), []);
  assert.strictEqual(b.fileName(new Date('2026-12-13T02:00:07Z'), 'Europe/Berlin'), 'hearth-backup-2026-12-13_030007.tar.gz.enc');
});

test('Ansicht für das Panel enthält keine Geheimnisse', () => {
  const cfg = { ...b.defaults(), target: { type: 'sftp', host: 'nas', user: 'me', path: 'x' }, secrets: { password: 'supergeheim' }, passphrase: 'auch-geheim' };
  const v = b.publicView(cfg);
  assert.deepStrictEqual(v.set, { password: true, keyPem: false });
  assert.strictEqual(v.passphraseSet, true);
  assert.doesNotMatch(JSON.stringify(v), /supergeheim|auch-geheim/);
  assert.strictEqual(b.redact('pw supergeheim / auch-geheim', cfg), 'pw •••• / ••••');
});

test('Migration ergänzt Fehlendes und lässt Gültiges stehen', () => {
  const a = b.migrate(undefined);
  assert.strictEqual(a.changed, true);
  assert.strictEqual(a.value.enabled, false);
  const c = b.migrate(a.value);
  assert.strictEqual(c.changed, false);
});

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-bk-')); }
function has(cmd, args) { try { return spawnSync(cmd, args, { stdio: 'ignore' }).status === 0; } catch (_) { return false; } }

async function makeArchive(dir, pass) {
  const src = path.join(dir, 'src');
  fs.mkdirSync(path.join(src, 'sub', 'tief'), { recursive: true });
  fs.writeFileSync(path.join(src, 'a.txt'), 'hallo');
  const longName = 'ü-' + 'x'.repeat(120) + '.txt';
  fs.writeFileSync(path.join(src, 'sub', 'tief', longName), Buffer.alloc(70000, 7));
  fs.writeFileSync(path.join(src, 'leer.bin'), '');
  const out = path.join(dir, 'out.tar.gz.enc');
  let bytes = 0;
  const items = [{ name: 'README.txt', data: 'lies mich' }, { name: 'files/src', abs: src }];
  const total = await b.measure(items);
  await pipeline(Readable.from(b.tarChunks(items, { onBytes: (n) => { bytes += n; } })), zlib.createGzip(), b.encryptStream(pass, 1000), fs.createWriteStream(out));
  return { out, longName, bytes, total };
}

test('Archiv: tar + gzip + Verschlüsselung, wieder lesbar', async () => {
  const dir = tmp();
  const { out, longName, bytes, total } = await makeArchive(dir, 'mein-passwort');
  assert.strictEqual(bytes, total.bytes);
  assert.strictEqual(total.files, 4);
  assert.strictEqual(fs.readFileSync(out).subarray(0, 8).toString(), 'Salted__');

  const tarFile = path.join(dir, 'plain.tar');
  await pipeline(fs.createReadStream(out), b.decryptStream('mein-passwort', 1000), zlib.createGunzip(), fs.createWriteStream(tarFile));
  await assert.rejects(pipeline(fs.createReadStream(out), b.decryptStream('falsch!!', 1000), fs.createWriteStream(path.join(dir, 'wrong'))), /Falsches Passwort|bad decrypt/);

  if (!has('tar', ['--version'])) return;
  const x = path.join(dir, 'x');
  fs.mkdirSync(x);
  const r = spawnSync('tar', ['-xf', path.basename(tarFile), '-C', 'x'], { cwd: dir });
  assert.strictEqual(r.status, 0, String(r.stderr));
  assert.strictEqual(fs.readFileSync(path.join(x, 'README.txt'), 'utf8'), 'lies mich');
  assert.strictEqual(fs.readFileSync(path.join(x, 'files', 'src', 'a.txt'), 'utf8'), 'hallo');
  assert.strictEqual(fs.statSync(path.join(x, 'files', 'src', 'sub', 'tief', longName)).size, 70000);
  assert.strictEqual(fs.statSync(path.join(x, 'files', 'src', 'leer.bin')).size, 0);
});

test('Archiv lässt sich mit openssl öffnen (wie im README beschrieben)', async (t) => {
  if (!has('openssl', ['version'])) return t.skip('openssl fehlt');
  const dir = tmp();
  const { out } = await makeArchive(dir, 'pw-fuer-openssl');
  const r = spawnSync('openssl', ['enc', '-d', '-aes-256-cbc', '-pbkdf2', '-iter', '1000', '-md', 'sha256', '-in', out, '-pass', 'pass:pw-fuer-openssl']);
  assert.strictEqual(r.status, 0, String(r.stderr));
  const tarBuf = zlib.gunzipSync(r.stdout);
  assert.ok(tarBuf.includes(Buffer.from('lies mich')));
  assert.strictEqual(tarBuf.length % 512, 0);
});

test('pax-Datensatz: Länge zählt sich selbst mit', () => {
  for (const v of ['a', 'x'.repeat(5), 'y'.repeat(95), 'z'.repeat(996)]) {
    const r = b.paxRecord('path', v);
    assert.strictEqual(parseInt(r, 10), Buffer.byteLength(r));
  }
});
