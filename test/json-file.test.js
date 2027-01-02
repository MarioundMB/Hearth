'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const jf = require('../lib/json-file');
const { startServer } = require('./helpers/server');

const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-json-')), 'hearth.config.json');
const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const posix = { skip: process.platform === 'win32' };

test('Speichern behält den vorherigen Stand als .bak und lässt nichts liegen', () => {
  const f = tmp();
  jf.write(f, { n: 1 });
  jf.write(f, { n: 2 });
  assert.deepEqual([read(f).n, read(jf.bakPath(f)).n], [2, 1]);
  assert.deepEqual(fs.readdirSync(path.dirname(f)).sort(), ['hearth.config.json', 'hearth.config.json.bak']);
});

test('Rechte bleiben, ein Link bleibt ein Link', posix, () => {
  const f = tmp();
  jf.write(f, { n: 1 });
  fs.chmodSync(f, 0o600);
  const link = path.join(path.dirname(f), 'link.json');
  fs.symlinkSync(f, link);
  jf.write(link, { n: 2 });
  assert.ok(fs.lstatSync(link).isSymbolicLink());
  assert.equal(read(f).n, 2);
  assert.equal(fs.statSync(f).mode & 0o777, 0o600);
  assert.equal(fs.statSync(jf.bakPath(f)).mode & 0o777, 0o600, 'die Sicherung ist nicht offener als das Original');
});

test('beschädigt: .bak übernimmt, die kaputte Datei bleibt erhalten', () => {
  for (const bad of ['', '{"users":[{"na', 'null', '[]']) {
    const f = tmp();
    jf.write(f, { n: 1 });
    jf.write(f, { n: 2 });
    fs.writeFileSync(f, bad);
    const r = jf.load(f);
    assert.deepEqual([r.status, r.data.n, read(f).n], ['restored', 1, 1]);
    assert.equal(fs.readFileSync(r.broken, 'utf8'), bad);
  }
});

test('fehlt die Datei, zählt .bak nicht; ohne Sicherung: broken', () => {
  const f = tmp();
  jf.write(f, { n: 1 });
  jf.write(f, { n: 2 });
  fs.unlinkSync(f);
  assert.equal(jf.load(f).status, 'missing');
  const g = tmp();
  fs.writeFileSync(g, 'kaputt');
  assert.equal(jf.load(g).status, 'broken');
});

test('der erste Start legt eine Sicherung an', () => {
  const f = tmp();
  fs.writeFileSync(f, '{"n":7}');
  assert.equal(jf.load(f).status, 'ok');
  assert.equal(read(jf.bakPath(f)).n, 7);
});

test('hart beendet beim Schreiben: die Datei ist immer vollständig', posix, async () => {
  const f = tmp();
  jf.write(f, { n: 0 });
  const code = `const j=require(${JSON.stringify(path.join(__dirname, '..', 'lib', 'json-file'))});for(let n=1;;n++)j.write(${JSON.stringify(f)},{n,pad:'x'.repeat(200000)})`;
  for (let i = 0; i < 8; i++) {
    const p = spawn(process.execPath, ['-e', code]);
    const exited = new Promise((r) => p.on('exit', r));
    const end = Date.now() + 200 + i * 17;
    while (Date.now() < end) { assert.ok(read(f).n >= 0); await new Promise((r) => setImmediate(r)); }
    p.kill('SIGKILL');
    await exited;
    assert.equal(jf.load(f).status, 'ok');
  }
});

test('Server mit beschädigter Konfiguration: Benutzer bleiben, Meldung erscheint', posix, async (t) => {
  const srv = await startServer({ config: { serverName: 'Mein Server' } });
  const cfg = srv.readConfig();
  await srv.stop();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-json-'));
  const f = path.join(dir, 'hearth.config.json');
  fs.writeFileSync(f, '');
  fs.writeFileSync(jf.bakPath(f), JSON.stringify(cfg));
  const again = await startServer({ env: { CONFIG_PATH: f } });
  t.after(() => again.stop());
  assert.equal(read(f).serverName, 'Mein Server');
  assert.equal(read(f).users[0].username, 'admin');
  const n = await again.request('GET', '/api/notifications');
  assert.match(n.text, /Einstellungen wiederhergestellt/);
});
