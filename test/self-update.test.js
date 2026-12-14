'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const u = require('../lib/self-update');

const A = 'c95bba65c18ca0267ce48f695ef6b4f4f50a4fa0';
const B = 'd5ba8a2aa11bb22cc33dd44ee55ff66778899aab';

test('sameSha: kurz gegen lang, Groß/klein, Unsinn', () => {
  assert.equal(u.sameSha(A, 'c95bba6'), true);
  assert.equal(u.sameSha('C95BBA6', A), true);
  assert.equal(u.sameSha(A, B), false);
  assert.equal(u.sameSha('unknown', 'unknown'), false);
  assert.equal(u.sameSha(null, A), false);
  assert.equal(u.short(A), 'c95bba6');
  assert.equal(u.short('unknown'), null);
});

test('needsRebuild: gleiche Version, anderer Commit → neu bauen (main → beta)', () => {
  assert.equal(u.needsRebuild({ runningSha: A, runningVersion: '1.6.0', targetSha: B, targetVersion: '1.6.0' }), true);
  assert.equal(u.needsRebuild({ runningSha: A, runningVersion: '1.6.0', targetSha: 'c95bba6', targetVersion: '1.6.0' }), false);
  // Der Commit entscheidet auch gegen eine andere Versionsnummer: läuft
  // schon, was kommen soll, gibt es nichts zu tun.
  assert.equal(u.needsRebuild({ runningSha: A, runningVersion: '1.6.0', targetSha: A, targetVersion: '1.7.0' }), false);
});

test('needsRebuild: laufender Commit unbekannt → Version, dann Code-Änderung', () => {
  assert.equal(u.needsRebuild({ runningSha: null, runningVersion: '1.6.0', targetSha: B, targetVersion: '1.7.0' }), true);
  assert.equal(u.needsRebuild({ runningSha: null, runningVersion: '1.6.0', targetSha: B, targetVersion: '1.6.0', codeChanged: true }), true);
  assert.equal(u.needsRebuild({ runningSha: null, runningVersion: '1.6.0', targetSha: B, targetVersion: '1.6.0', codeChanged: false }), false);
});

test('runningSha: eingebackene Kennung vor Repo-Stand, „unknown“ zählt nicht', () => {
  assert.equal(u.runningSha({ envSha: 'abc1234', repoShaAtBoot: A }), 'abc1234');
  assert.equal(u.runningSha({ envSha: 'unknown', repoShaAtBoot: A }), A);
  assert.equal(u.runningSha({ envSha: undefined, repoShaAtBoot: null }), null);
});

test('readRepoSha: lose Ref, gepackte Ref, losgelöster HEAD, kein Repo', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-git-'));
  const g = path.join(dir, '.git');
  fs.mkdirSync(path.join(g, 'refs', 'heads'), { recursive: true });
  fs.writeFileSync(path.join(g, 'HEAD'), 'ref: refs/heads/beta\n');
  fs.writeFileSync(path.join(g, 'refs', 'heads', 'beta'), A + '\n');
  assert.equal(u.readRepoSha(dir), A);
  fs.rmSync(path.join(g, 'refs', 'heads', 'beta'));
  fs.writeFileSync(path.join(g, 'packed-refs'), `# pack-refs with: peeled fully-peeled sorted\n${B} refs/heads/beta\n${A} refs/heads/main\n`);
  assert.equal(u.readRepoSha(dir), B);
  fs.writeFileSync(path.join(g, 'HEAD'), A + '\n');
  assert.equal(u.readRepoSha(dir), A);
  assert.equal(u.readRepoSha(path.join(dir, 'gibt-es-nicht')), null);
});

test('changeLabel: Version, sonst Commits', () => {
  assert.equal(u.changeLabel({ runningVersion: '1.6.0', targetVersion: '1.7.0-beta.1', runningSha: A, targetSha: B }), 'v1.6.0 → v1.7.0-beta.1');
  assert.equal(u.changeLabel({ runningVersion: '1.6.0', targetVersion: '1.6.0', runningSha: A, targetSha: B }), 'v1.6.0 (c95bba6 → d5ba8a2)');
  assert.equal(u.changeLabel({ runningVersion: '1.6.0', targetVersion: '1.6.0', runningSha: null, targetSha: B }), 'v1.6.0 → d5ba8a2');
});

test('pendingOutcome: Commit vor Version; alte Einträge ohne sha wie bisher', () => {
  assert.equal(u.pendingOutcome(null, { version: '1.6.0', sha: A }), null);
  assert.equal(u.pendingOutcome({ version: '1.6.0', sha: 'd5ba8a2' }, { version: '1.6.0', sha: B }), 'done');
  assert.equal(u.pendingOutcome({ version: '1.6.0', sha: 'd5ba8a2' }, { version: '1.6.0', sha: A }), 'failed');
  assert.equal(u.pendingOutcome({ version: '1.7.0' }, { version: '1.7.0', sha: A }), 'done');
  assert.equal(u.pendingOutcome({ version: '1.7.0' }, { version: '1.6.0', sha: A }), 'failed');
  assert.equal(u.pendingOutcome({ version: '1.6.0', sha: 'd5ba8a2' }, { version: '1.6.0', sha: null }), 'done');
});

// Nach dem Neustart: der Commit entscheidet, ob das Update gegriffen hat –
// auch bei gleicher Versionsnummer.
const { startServer } = require('./helpers/server');
const VERSION = require('../package.json').version;

for (const [name, running, expectType, expectText] of [
  ['gleicher Commit → „Hearth aktualisiert“', 'd5ba8a2', 'update-done', /läuft jetzt mit v.*d5ba8a2/],
  ['anderer Commit → „nicht abgeschlossen“', 'c95bba6', 'error', /Update auf v.*\(d5ba8a2\).*noch mit v.*\(c95bba6\)/],
]) {
  test(`pendingSelfUpdate mit gleicher Version: ${name}`, async (t) => {
    const srv = await startServer({
      config: { pendingSelfUpdate: { version: VERSION, sha: 'd5ba8a2', startedAt: Date.now() } },
      env: { HEARTH_SHA: running },
    });
    t.after(() => srv.stop());
    const s = await srv.request('GET', '/api/settings');
    assert.equal(s.body.sha, running);
    const n = await srv.request('GET', '/api/notifications');
    const hit = n.body.find((x) => x.type === expectType);
    assert.ok(hit, JSON.stringify(n.body.map((x) => x.type)));
    assert.match(hit.body, expectText);
    assert.equal(srv.readConfig().pendingSelfUpdate, null);
  });
}
