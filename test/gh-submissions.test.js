'use strict';

// Stand der Einreichungen aus der öffentlichen GitHub-API (lib/gh-submissions.js)

const test = require('node:test');
const assert = require('node:assert/strict');
const gh = require('../lib/gh-submissions');

const bot = (body, at = '2026-12-13T10:00:00Z') => ({ user: { login: 'github-actions[bot]' }, body, created_at: at });
const FAIL = '❌ **Automated validation failed.** Please edit this issue to fix the following — it gets re-checked automatically:\n\n- `--faint` auf --surface (hell) hat nur 3,9:1, nötig sind 4,5:1.\n- Theme name is missing.';
const PASS = '✅ Automated validation passed. Opened https://github.com/MarioundMB/Hearth/pull/42 for maintainer review — nothing goes live until it\'s merged.';

test('the reason comes from the action comment, without markdown', () => {
  assert.equal(gh.failureReason(FAIL), '--faint auf --surface (hell) hat nur 3,9:1, nötig sind 4,5:1. · Theme name is missing.');
  assert.equal(gh.prNumberFrom(PASS), 42);
  assert.equal(gh.prNumberFrom('see https://github.com/other/repo/pull/7'), null);
});

test('states: prepared, review, published, rejected', () => {
  assert.equal(gh.classify({ issue: null }).state, 'prepared');
  assert.equal(gh.classify({ issue: { state: 'open' } }).state, 'review');
  // offen mit Fehler: noch in Prüfung, aber mit Grund
  const f = gh.classify({ issue: { state: 'open' }, comments: [bot(FAIL)] });
  assert.equal(f.state, 'review');
  assert.equal(f.actionFailed, true);
  assert.match(f.reason, /3,9:1/);
  // bestanden, PR gemergt
  assert.equal(gh.classify({ issue: { state: 'closed' }, comments: [bot(PASS)], pr: { state: 'closed', merged_at: '2026-12-14T00:00:00Z' } }).state, 'published');
  // geschlossen mit Fehler
  const r = gh.classify({ issue: { state: 'closed' }, comments: [bot(FAIL)] });
  assert.equal(r.state, 'rejected');
  assert.match(r.reason, /Theme name is missing/);
  // geschlossen, PR ohne Merge geschlossen
  const r2 = gh.classify({ issue: { state: 'closed' }, comments: [bot(PASS)], pr: { state: 'closed', merged_at: null } });
  assert.equal(r2.state, 'rejected');
  assert.equal(r2.reason, '');
  // Fehler, dann bearbeitet und bestanden: das Neuere zählt
  const ok = gh.classify({ issue: { state: 'open' }, comments: [bot(FAIL, '2026-12-13T10:00:00Z'), bot(PASS, '2026-12-13T11:00:00Z')] });
  assert.equal(ok.state, 'review');
  assert.equal(ok.actionFailed, undefined);
  assert.equal(ok.prNumber, 42);
});

test('only the actions bot counts', () => {
  const fake = { user: { login: 'someone' }, body: PASS, created_at: '2026-12-13T12:00:00Z' };
  const c = gh.classify({ issue: { state: 'closed' }, comments: [fake] });
  assert.equal(c.state, 'rejected');
  assert.equal(c.prNumber, null);
});

test('issues are matched by title and time, each only once', () => {
  const sub = { id: 'a', name: 'Wald', submittedAt: '2026-12-13T10:00:00Z' };
  const issues = [
    { number: 1, title: '[Community Theme] Wald', created_at: '2026-12-01T10:00:00Z' }, // zu alt
    { number: 2, title: '[Community Theme] Wald', created_at: '2026-12-13T10:03:00Z', pull_request: {} }, // PR
    { number: 3, title: '[community theme] wald ', created_at: '2026-12-13T10:04:00Z' },
    { number: 4, title: '[Community Theme] Wald', created_at: '2026-12-13T10:06:00Z' },
  ];
  assert.equal(gh.matchIssue(sub, issues, new Set()).number, 3);
  assert.equal(gh.matchIssue(sub, issues, new Set([3])).number, 4);
  assert.equal(gh.matchIssue({ ...sub, name: 'Ozean' }, issues, new Set()), null);
});

// Kleiner GitHub-Ersatz: zählt Anfragen, kennt ETags und das Limit
function fakeGitHub(routes, { remaining = 60 } = {}) {
  const calls = [];
  let left = remaining;
  const fetch = async (url, opts) => {
    const path = url.replace('https://api.github.com', '').split('?')[0];
    calls.push({ path, etag: opts.headers['If-None-Match'] || null });
    const h = new Map([['x-ratelimit-reset', '2000000000']]);
    const res = (status, body, etag) => {
      if (etag) h.set('etag', etag);
      h.set('x-ratelimit-remaining', String(left));
      return { status, ok: status < 300, headers: { get: (k) => h.get(k.toLowerCase()) ?? null }, json: async () => body };
    };
    if (left <= 0) return res(403, { message: 'rate limit' });
    const r = routes[path];
    if (!r) return res(404, {});
    const etag = '"' + path + '"';
    if (opts.headers['If-None-Match'] === etag) return res(304); // zählt nicht
    left--;
    return res(200, typeof r === 'function' ? r() : r, etag);
  };
  return { fetch, calls, setLeft: (n) => { left = n; } };
}

test('check finds the issue, follows it and uses ETags', async () => {
  const routes = {
    '/repos/MarioundMB/Hearth/issues': [{ number: 9, title: '[Community Theme] Wald', created_at: '2026-12-13T10:01:00Z' }],
    '/repos/MarioundMB/Hearth/issues/9': { number: 9, state: 'closed' },
    '/repos/MarioundMB/Hearth/issues/9/comments': [bot(PASS)],
    '/repos/MarioundMB/Hearth/pulls/42': { number: 42, state: 'closed', merged_at: '2026-12-14T00:00:00Z' },
  };
  const f = fakeGitHub(routes);
  const client = gh.createClient({ fetch: f.fetch });
  const subs = [{ id: 'a', name: 'Wald', submittedAt: '2026-12-13T10:00:00Z' }];
  const r = await client.check(subs);
  assert.deepEqual({ issue: r.updates.a.issue, state: r.updates.a.state, pr: r.updates.a.prNumber }, { issue: 9, state: 'published', pr: 42 });
  assert.equal(f.calls.length, 4);
  // fertig: keine Anfragen mehr
  await client.check([{ ...subs[0], ...r.updates.a }]);
  assert.equal(f.calls.length, 4);
  // offene Einreichung: zweiter Lauf fragt mit ETag (304)
  const open = [{ id: 'b', name: 'Wald', submittedAt: '2026-12-13T10:00:00Z', issue: 9, state: 'review' }];
  routes['/repos/MarioundMB/Hearth/issues/9'] = { number: 9, state: 'open' };
  routes['/repos/MarioundMB/Hearth/issues/9/comments'] = [];
  const c2 = gh.createClient({ fetch: f.fetch });
  await c2.check(open);
  const before = f.calls.length;
  await c2.check(open);
  assert.ok(f.calls.slice(before).every((c) => c.etag), 'second run sends If-None-Match');
});

test('rate limit: no requests until reset, last answer stays', async () => {
  const f = fakeGitHub({ '/repos/MarioundMB/Hearth/issues': [] }, { remaining: 0 });
  let t = 1000;
  const client = gh.createClient({ fetch: f.fetch, now: () => t });
  const r = await client.check([{ id: 'a', name: 'Wald', submittedAt: '2026-12-13T10:00:00Z' }]);
  assert.equal(r.rateLimitedUntil, 2000000000 * 1000);
  const n = f.calls.length;
  await client.check([{ id: 'a', name: 'Wald', submittedAt: '2026-12-13T10:00:00Z' }]);
  assert.equal(f.calls.length, n, 'blocked until reset');
  t = 2000000000 * 1000 + 1;
  f.setLeft(10);
  await client.check([{ id: 'a', name: 'Wald', submittedAt: '2026-12-13T10:00:00Z' }]);
  assert.ok(f.calls.length > n, 'asks again after reset');
});
