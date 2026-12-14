'use strict';

// "Meine Einreichungen": the state of themes submitted to the Community Hub,
// read from the public GitHub API without a token.
//
//   no issue found yet        → prepared   (issue not sent on GitHub yet)
//   issue open                → review     (the action runs, a maintainer looks)
//   PR merged                 → published
//   closed with the action's
//   error comment             → rejected   (reason from that comment)
//   closed otherwise          → rejected   (no reason given)
//
// Only comments by the GitHub Actions bot count: anyone can comment on an
// issue, and "validation passed" from a stranger must not mark it published.
//
// Requests: one issue list for all submissions without a number, then per
// open submission the issue, its comments and (once known) the PR. Answers
// are kept with their ETag; GitHub does not count a 304 against the limit
// of 60 requests an hour. When the limit is used up, nothing is asked until
// GitHub's reset time.

const REPO = 'MarioundMB/Hearth';
const API = 'https://api.github.com';
const BOT = 'github-actions[bot]';
const TITLE_PREFIX = '[Community Theme] ';
const FAIL_MARK = 'Automated validation failed';
const PASS_MARK = 'Automated validation passed';

// The action writes: "❌ **Automated validation failed.** Please edit … :\n\n<errors>"
// with the errors as a list. The reason is the list, without markdown.
function failureReason(body) {
  const text = String(body || '');
  const i = text.indexOf('\n\n');
  const rest = (i >= 0 ? text.slice(i + 2) : '').trim();
  const lines = rest.split('\n').map((l) => l.replace(/^\s*[-*]\s+/, '').replace(/[*_`]/g, '').trim()).filter(Boolean);
  const reason = lines.join(' · ');
  return reason.length > 300 ? reason.slice(0, 297) + '…' : reason;
}

function prNumberFrom(body) {
  const m = new RegExp(`github\\.com/${REPO.replace('/', '\\/')}/pull/(\\d+)`).exec(String(body || ''));
  return m ? Number(m[1]) : null;
}

// issue: GitHub issue object (or null), comments: list, pr: PR object (or null)
function classify({ issue, comments = [], pr = null, publishedNames = [], name = '' }) {
  const bot = comments.filter((c) => c && c.user && c.user.login === BOT);
  const lastFail = [...bot].reverse().find((c) => String(c.body).includes(FAIL_MARK));
  const lastPass = [...bot].reverse().find((c) => String(c.body).includes(PASS_MARK));
  // the newer of the two bot verdicts counts (an edited issue is re-checked)
  const failIsNewer = lastFail && (!lastPass || Date.parse(lastFail.created_at) > Date.parse(lastPass.created_at));
  const prNumber = lastPass ? prNumberFrom(lastPass.body) : null;
  const inHub = !!name && publishedNames.map((n) => String(n).toLowerCase()).includes(String(name).toLowerCase());

  if (pr && pr.merged_at) return { state: 'published', prNumber };
  if (!issue) return { state: inHub ? 'published' : 'prepared', prNumber: null };
  if (issue.state === 'open') {
    return failIsNewer
      ? { state: 'review', reason: failureReason(lastFail.body), actionFailed: true, prNumber }
      : { state: 'review', prNumber };
  }
  // closed
  if (prNumber && pr && pr.state === 'open') return { state: 'review', prNumber };
  if (failIsNewer) return { state: 'rejected', reason: failureReason(lastFail.body), prNumber };
  if (!pr && inHub && lastPass) return { state: 'published', prNumber };
  return { state: 'rejected', reason: '', prNumber };
}

// Finds the issue for a submission: same title, opened after it was
// prepared (a little slack for clocks), not claimed by another submission.
function matchIssue(sub, issues, claimed) {
  const want = (TITLE_PREFIX + sub.name).trim().toLowerCase();
  const after = Date.parse(sub.submittedAt) - 5 * 60 * 1000;
  return issues
    .filter((i) => !i.pull_request && String(i.title || '').trim().toLowerCase() === want)
    .filter((i) => Date.parse(i.created_at) >= after && !claimed.has(i.number))
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))[0] || null;
}

function createClient({ fetch: fetchImpl = globalThis.fetch, now = () => Date.now(), userAgent = 'Hearth-Panel', api = API } = {}) {
  const cache = new Map(); // url → { etag, body, at }
  let blockedUntil = 0;

  async function get(url) {
    const hit = cache.get(url);
    if (now() < blockedUntil) {
      if (hit) return hit.body;
      const e = new Error('rate-limited'); e.rateLimited = true; e.resetAt = blockedUntil; throw e;
    }
    const headers = { 'User-Agent': userAgent, Accept: 'application/vnd.github+json' };
    if (hit && hit.etag) headers['If-None-Match'] = hit.etag;
    const r = await fetchImpl(url, { headers });
    const remaining = Number(r.headers.get('x-ratelimit-remaining'));
    const reset = Number(r.headers.get('x-ratelimit-reset'));
    if (r.headers.get('x-ratelimit-remaining') != null && remaining <= 0 && reset) blockedUntil = reset * 1000;
    if (r.status === 304 && hit) { hit.at = now(); return hit.body; }
    if ((r.status === 403 || r.status === 429) && remaining <= 0) {
      if (reset) blockedUntil = reset * 1000;
      if (hit) return hit.body;
      const e = new Error('rate-limited'); e.rateLimited = true; e.resetAt = blockedUntil; throw e;
    }
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`GitHub ${r.status}`);
    const body = await r.json();
    cache.set(url, { etag: r.headers.get('etag'), body, at: now() });
    return body;
  }

  // subs: stored submissions; returns { updates: { id → fields }, rateLimitedUntil }
  async function check(subs, { publishedNames = [] } = {}) {
    const updates = {};
    let limited = 0;
    const final = (s) => s.state === 'published' || s.state === 'rejected';
    const open = subs.filter((s) => !final(s));
    try {
      const missing = open.filter((s) => !s.issue);
      if (missing.length) {
        const since = new Date(Math.min(...missing.map((s) => Date.parse(s.submittedAt))) - 5 * 60 * 1000).toISOString();
        const list = await get(`${api}/repos/${REPO}/issues?labels=community-theme&state=all&per_page=100&sort=created&direction=asc&since=${encodeURIComponent(since)}`) || [];
        const claimed = new Set(subs.map((s) => s.issue).filter(Boolean));
        for (const s of missing) {
          const m = matchIssue(s, list, claimed);
          if (m) { claimed.add(m.number); updates[s.id] = { issue: m.number }; }
        }
      }
      for (const s of open) {
        const issueNo = (updates[s.id] && updates[s.id].issue) || s.issue;
        let issue = null, comments = [], pr = null;
        if (issueNo) {
          issue = await get(`${api}/repos/${REPO}/issues/${issueNo}`);
          comments = (await get(`${api}/repos/${REPO}/issues/${issueNo}/comments?per_page=100`)) || [];
          const pass = classify({ issue, comments }).prNumber || s.prNumber;
          if (pass) pr = await get(`${api}/repos/${REPO}/pulls/${pass}`);
        }
        const c = classify({ issue, comments, pr, publishedNames, name: s.name });
        updates[s.id] = { ...(updates[s.id] || {}), state: c.state, reason: c.reason || '', actionFailed: !!c.actionFailed, prNumber: c.prNumber || s.prNumber || null, checkedAt: new Date(now()).toISOString() };
      }
    } catch (e) {
      if (!e.rateLimited) throw e;
      limited = e.resetAt;
    }
    return { updates, rateLimitedUntil: limited || (now() < blockedUntil ? blockedUntil : 0) };
  }

  return { check, get, _cache: cache };
}

module.exports = { REPO, BOT, TITLE_PREFIX, failureReason, prNumberFrom, classify, matchIssue, createClient };
