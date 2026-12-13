'use strict';

// Notifications outside the panel: Web Push to the user's devices plus
// optional ntfy, Telegram and a webhook.
//
// Every event has an importance (Leise, Normal, Wichtig, Kritisch) and can
// be switched off. Identical messages within 30 minutes are combined: the
// first goes out at once, repeats are counted and sent as one summary when
// the 30 minutes are over. During quiet hours (default 23–07) Leise and
// Normal wait and arrive in the morning as one digest; Wichtig and Kritisch
// come at once unless that is switched off. Every message has a target in
// the panel; tapping it opens that place.
//
// The in-panel bell and archive are not affected: they keep every message.
//
// Secrets (ntfy URL and token, Telegram bot token, webhook URL) are only
// ever returned masked; they are never logged. Errors from the channels are
// scrubbed of them before they are stored.

const nodeFs = require('fs');
const path = require('path');
const webpush = require('./webpush');

const LEVELS = ['quiet', 'normal', 'important', 'critical'];
const EVENTS = {
  container: { level: 'important', on: true },
  updates: { level: 'quiet', on: true },
  updateDone: { level: 'normal', on: true },
  cert: { level: 'important', on: true },
  resources: { level: 'important', on: true },
  login: { level: 'critical', on: true },
  vpn: { level: 'quiet', on: false },
  backup: { level: 'important', on: true },
};
const WINDOW_MS = 30 * 60e3;
const HOLD_MAX = 100;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const TOKEN_TG_RE = /^\d{5,12}:[A-Za-z0-9_-]{30,60}$/;
const TOKEN_NTFY_RE = /^[A-Za-z0-9_.-]{1,200}$/;
const CHAT_RE = /^(-?\d{1,20}|@[A-Za-z][A-Za-z0-9_]{4,31})$/;

function defaults() {
  const events = {};
  for (const [id, e] of Object.entries(EVENTS)) events[id] = { on: e.on, level: e.level };
  return {
    events,
    quiet: { on: true, from: '23:00', to: '07:00', urgentThrough: true },
    ntfy: { on: false, url: '', token: '' },
    telegram: { on: false, token: '', chatId: '' },
    webhook: { on: false, url: '' },
    watchdog: { url: '' },
    panelUrl: '',
  };
}

function httpUrl(v, { https = false } = {}) {
  try {
    const u = new URL(String(v));
    if (u.protocol !== 'https:' && (https || u.protocol !== 'http:')) return null;
    if (u.username || u.password) return null;
    return u.toString().length <= 500 ? u.toString() : null;
  } catch (_) { return null; }
}

// Fills missing fields of a stored config (migration and reads).
function fill(cfg) {
  const d = defaults();
  const c = cfg && typeof cfg === 'object' ? cfg : {};
  const out = { ...d, ...c };
  out.events = {};
  for (const id of Object.keys(EVENTS)) {
    const e = (c.events && c.events[id]) || {};
    out.events[id] = { on: typeof e.on === 'boolean' ? e.on : d.events[id].on, level: LEVELS.includes(e.level) ? e.level : d.events[id].level };
  }
  for (const k of ['quiet', 'ntfy', 'telegram', 'webhook', 'watchdog']) out[k] = { ...d[k], ...(c[k] || {}) };
  return out;
}

function migrate(config) {
  let changed = false;
  if (!config.notify || typeof config.notify !== 'object') { config.notify = defaults(); changed = true; }
  else {
    const f = fill(config.notify);
    if (JSON.stringify(f) !== JSON.stringify(config.notify)) { config.notify = f; changed = true; }
  }
  if (!Array.isArray(config.pushSubs)) { config.pushSubs = []; changed = true; }
  if (!Array.isArray(config.knownDevices)) { config.knownDevices = []; changed = true; }
  return changed;
}

// Applies a change from the settings page. Secrets: a missing field or ''
// keeps the stored value, null removes it. → { notify } or { error }
function applyPatch(prev, patch) {
  const cur = fill(prev);
  const p = patch && typeof patch === 'object' ? patch : {};
  const err = (e) => ({ error: e });
  if (p.events && typeof p.events === 'object') {
    for (const [id, e] of Object.entries(p.events)) {
      if (!EVENTS[id] || !e || typeof e !== 'object') continue;
      if (e.on != null) cur.events[id].on = !!e.on;
      if (e.level != null) {
        if (!LEVELS.includes(e.level)) return err('level');
        cur.events[id].level = e.level;
      }
    }
  }
  if (p.quiet && typeof p.quiet === 'object') {
    for (const k of ['from', 'to']) if (p.quiet[k] != null) {
      if (!TIME_RE.test(String(p.quiet[k]))) return err('time');
      cur.quiet[k] = String(p.quiet[k]);
    }
    if (p.quiet.on != null) cur.quiet.on = !!p.quiet.on;
    if (p.quiet.urgentThrough != null) cur.quiet.urgentThrough = !!p.quiet.urgentThrough;
  }
  const secret = (obj, key, check) => {
    if (!obj || !(key in obj) || obj[key] === undefined || obj[key] === '') return null;
    if (obj[key] === null) return { value: '' };
    const v = check(String(obj[key]).trim());
    return v ? { value: v } : { bad: true };
  };
  if (p.ntfy) {
    const u = secret(p.ntfy, 'url', (v) => { const x = httpUrl(v); return x && new URL(x).pathname.replace(/\//g, '') ? x.replace(/\/+$/, '') : null; });
    if (u?.bad) return err('ntfyUrl');
    if (u) cur.ntfy.url = u.value;
    const tk = secret(p.ntfy, 'token', (v) => (TOKEN_NTFY_RE.test(v) ? v : null));
    if (tk?.bad) return err('ntfyToken');
    if (tk) cur.ntfy.token = tk.value;
    if (p.ntfy.on != null) cur.ntfy.on = !!p.ntfy.on;
  }
  if (p.telegram) {
    const tk = secret(p.telegram, 'token', (v) => (TOKEN_TG_RE.test(v) ? v : null));
    if (tk?.bad) return err('tgToken');
    if (tk) cur.telegram.token = tk.value;
    if (p.telegram.chatId != null) {
      const c = String(p.telegram.chatId).trim();
      if (c && !CHAT_RE.test(c)) return err('tgChat');
      cur.telegram.chatId = c;
    }
    if (p.telegram.on != null) cur.telegram.on = !!p.telegram.on;
  }
  if (p.webhook) {
    const u = secret(p.webhook, 'url', (v) => httpUrl(v));
    if (u?.bad) return err('webhookUrl');
    if (u) cur.webhook.url = u.value;
    if (p.webhook.on != null) cur.webhook.on = !!p.webhook.on;
  }
  if (p.watchdog && 'url' in p.watchdog) {
    const v = String(p.watchdog.url || '').trim();
    if (v && !httpUrl(v)) return err('watchdogUrl');
    cur.watchdog.url = v ? httpUrl(v) : '';
  }
  // A channel without its address cannot be on.
  if (!cur.ntfy.url) cur.ntfy.on = false;
  if (!cur.telegram.token || !cur.telegram.chatId) cur.telegram.on = false;
  if (!cur.webhook.url) cur.webhook.on = false;
  return { notify: cur };
}

function maskUrl(u) {
  if (!u) return '';
  try {
    const x = new URL(u);
    const tail = (x.pathname + x.search).replace(/\/+$/, '');
    return x.host + (tail ? '/••••' + tail.slice(-4) : '');
  } catch (_) { return '••••'; }
}
const maskToken = (t) => (t ? '••••' + String(t).slice(-4) : '');

// What the settings page sees: no secret in clear.
function publicView(cfg) {
  const c = fill(cfg);
  return {
    events: c.events,
    quiet: c.quiet,
    ntfy: { on: c.ntfy.on, urlSet: !!c.ntfy.url, urlHint: maskUrl(c.ntfy.url), tokenSet: !!c.ntfy.token, tokenHint: maskToken(c.ntfy.token) },
    telegram: { on: c.telegram.on, tokenSet: !!c.telegram.token, tokenHint: maskToken(c.telegram.token), chatId: c.telegram.chatId },
    webhook: { on: c.webhook.on, urlSet: !!c.webhook.url, urlHint: maskUrl(c.webhook.url) },
    watchdog: { url: c.watchdog.url },
  };
}

// Every secret of the config, for scrubbing error texts.
function secretsOf(cfg) {
  const c = fill(cfg);
  const list = [c.ntfy.url, c.ntfy.token, c.telegram.token, c.webhook.url];
  for (const u of [c.ntfy.url, c.webhook.url]) {
    try {
      if (!u) continue;
      const x = new URL(u);
      list.push(x.pathname.replace(/^\/+/, ''), x.pathname + x.search, x.host + x.pathname);
    } catch (_) { /* */ }
  }
  return list.filter((s) => s && s.length >= 4);
}
function scrub(text, secrets) {
  let s = String(text || '');
  for (const x of secrets) s = s.split(x).join('••••');
  return s.slice(0, 300);
}

// ── Quiet hours ───────────────────────────────────────────────────────────
const toMin = (hhmm) => { const m = TIME_RE.exec(hhmm); return m ? +m[1] * 60 + +m[2] : null; };
function inQuiet(q, date) {
  if (!q || !q.on) return false;
  const a = toMin(q.from), b = toMin(q.to);
  if (a == null || b == null || a === b) return false;
  const x = date.getHours() * 60 + date.getMinutes();
  return a < b ? x >= a && x < b : x >= a || x < b;
}
// 'now' or 'hold' (wait for the end of the quiet hours)
function decide(level, q, date) {
  if (!inQuiet(q, date)) return 'now';
  if ((level === 'important' || level === 'critical') && q.urgentThrough) return 'now';
  return 'hold';
}

// ── Channels ──────────────────────────────────────────────────────────────
const NTFY_PRIO = { quiet: 2, normal: 3, important: 4, critical: 5 };
const PUSH_URGENCY = { quiet: 'low', normal: 'normal', important: 'high', critical: 'high' };
const TELEGRAM_API = process.env.HEARTH_TELEGRAM_API || 'https://api.telegram.org';

function absUrl(base, target) {
  if (!base) return '';
  try { return new URL(target || '/admin', base).toString(); } catch (_) { return ''; }
}

async function post(fetchImpl, url, { headers = {}, body, timeoutMs = 10000 }) {
  const r = await fetchImpl(url, { method: 'POST', headers, body, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
  if (r.status < 200 || r.status >= 300) {
    let detail = '';
    try { detail = (await r.text()).slice(0, 200); } catch (_) { /* */ }
    throw new Error(`HTTP ${r.status}${detail ? ': ' + detail : ''}`);
  }
  return r;
}

const channels = {
  async ntfy(cfg, msg, { fetchImpl, base }) {
    const u = new URL(cfg.ntfy.url);
    const topic = u.pathname.replace(/^\/+|\/+$/g, '');
    const root = u.origin + '/';
    const headers = { 'Content-Type': 'application/json' };
    if (cfg.ntfy.token) headers.Authorization = 'Bearer ' + cfg.ntfy.token;
    const click = absUrl(base, msg.url);
    await post(fetchImpl, root, { headers, body: JSON.stringify({ topic, title: msg.title, message: msg.body || msg.title, priority: NTFY_PRIO[msg.level] || 3, tags: ['hearth'], ...(click ? { click } : {}) }) });
  },
  async telegram(cfg, msg, { fetchImpl, base }) {
    const link = absUrl(base, msg.url);
    const text = [msg.title, msg.body, link].filter(Boolean).join('\n');
    await post(fetchImpl, `${TELEGRAM_API}/bot${cfg.telegram.token}/sendMessage`, {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: cfg.telegram.chatId, text, disable_web_page_preview: true, disable_notification: msg.level === 'quiet' }),
    });
  },
  async webhook(cfg, msg, { fetchImpl, base }) {
    await post(fetchImpl, cfg.webhook.url, {
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'Hearth' },
      body: JSON.stringify({ source: 'hearth', event: msg.event, level: msg.level, title: msg.title, body: msg.body || '', url: absUrl(base, msg.url) || null, count: msg.count || 1, ts: new Date(msg.ts || Date.now()).toISOString() }),
    });
  },
};

// Telegram: the chat of the last message sent to the bot (after /start).
async function telegramFindChat(token, { fetchImpl = fetch } = {}) {
  const r = await fetchImpl(`${TELEGRAM_API}/bot${token}/getUpdates`, { signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const j = await r.json();
  const list = Array.isArray(j.result) ? j.result : [];
  for (let i = list.length - 1; i >= 0; i--) {
    const m = list[i].message || list[i].channel_post || list[i].my_chat_member;
    const chat = m && m.chat;
    if (chat && chat.id != null) return { chatId: String(chat.id), name: chat.title || [chat.first_name, chat.last_name].filter(Boolean).join(' ') || chat.username || '' };
  }
  return null;
}

// ── Center ────────────────────────────────────────────────────────────────
// getConfig() → { notify, pushSubs }. saveSubs(list) stores changed
// subscriptions (last success, removed ones). State (dedupe windows, held
// messages, channel results) lives in statePath.
function createCenter({ getConfig, saveSubs, statePath, vapid, subject = 'mailto:hearth@localhost', fetchImpl = fetch, now = () => Date.now(), fs = nodeFs, log = () => {} }) {
  let state = { windows: {}, held: [], channels: {}, digestAt: 0 };
  try {
    const s = statePath && JSON.parse(fs.readFileSync(statePath, 'utf8'));
    if (s && typeof s === 'object') state = { ...state, ...s };
  } catch (_) { /* fresh */ }
  let saveTimer = null;
  function persist() {
    if (!statePath || saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = null;
      try {
        fs.mkdirSync(path.dirname(statePath), { recursive: true });
        fs.writeFileSync(statePath + '.tmp', JSON.stringify(state));
        fs.renameSync(statePath + '.tmp', statePath);
      } catch (_) { /* best effort */ }
    }, 200);
    if (saveTimer.unref) saveTimer.unref();
  }

  function mark(channel, ok, error, cfg) {
    const c = state.channels[channel] || {};
    if (ok) { c.lastOk = now(); c.lastError = null; } else { c.lastError = scrub(error, secretsOf(cfg)); c.lastErrorAt = now(); }
    state.channels[channel] = c;
    persist();
  }

  // Sends one message on every active channel (or only `only`).
  async function deliver(msg, only) {
    const { notify, pushSubs = [] } = getConfig();
    const cfg = fill(notify);
    const base = cfg.panelUrl;
    const results = {};
    const jobs = [];
    const want = (ch) => !only || only === ch || (only.sub && ch === 'push');
    if (want('push') && vapid) {
      const subs = only && only.sub ? pushSubs.filter((s) => s.id === only.sub) : pushSubs;
      const payload = { title: msg.title, body: msg.body || '', url: msg.url || '/admin', tag: msg.key || msg.event, level: msg.level, ts: msg.ts || now() };
      for (const s of subs) {
        jobs.push(webpush.send(s, payload, { vapid, subject: typeof subject === 'function' ? subject() : subject, urgency: PUSH_URGENCY[msg.level] || 'normal', topic: msg.key, fetchImpl }).then((r) => {
          results['push:' + s.id] = r.ok ? 'ok' : (r.gone ? 'gone' : 'error');
          s.lastStatus = r.ok ? 'ok' : r.gone ? 'gone' : 'error';
          if (r.ok) s.lastOkAt = new Date(now()).toISOString();
          return r;
        }));
      }
    }
    for (const ch of ['ntfy', 'telegram', 'webhook']) {
      if (!want(ch)) continue;
      const on = only === ch ? (ch === 'ntfy' ? !!cfg.ntfy.url : ch === 'telegram' ? !!(cfg.telegram.token && cfg.telegram.chatId) : !!cfg.webhook.url) : cfg[ch].on;
      if (!on) continue;
      jobs.push(channels[ch](cfg, msg, { fetchImpl, base }).then(() => { results[ch] = 'ok'; mark(ch, true, null, cfg); }, (e) => {
        const why = e.name === 'TimeoutError' ? 'timeout' : e.message;
        results[ch] = 'error'; mark(ch, false, why, cfg);
        log(`[NOTIFY] ${ch} failed: ${scrub(why, secretsOf(cfg))}`);
      }));
    }
    await Promise.all(jobs);
    if (pushSubs.some((s) => s.lastStatus)) {
      const keep = pushSubs.filter((s) => s.lastStatus !== 'gone');
      pushSubs.forEach((s) => { if (s.lastStatus !== 'gone') delete s.lastStatus; });
      saveSubs(keep);
    }
    return results;
  }

  function holdMsg(msg) {
    state.held.push(msg);
    if (state.held.length > HOLD_MAX) state.held.splice(0, state.held.length - HOLD_MAX);
    persist();
  }

  async function route(msg) {
    const { notify } = getConfig();
    const cfg = fill(notify);
    if (decide(msg.level, cfg.quiet, new Date(now())) === 'hold') { holdMsg(msg); return 'held'; }
    await deliver(msg);
    return 'sent';
  }

  // msg: { event, key?, title, body?, url? }. Level and on/off come from
  // the settings. → 'off' | 'grouped' | 'held' | 'sent'
  async function emit(msg) {
    const { notify } = getConfig();
    const cfg = fill(notify);
    const ev = cfg.events[msg.event];
    if (!ev || !ev.on) return 'off';
    const m = { ...msg, key: String(msg.key || msg.event).slice(0, 200), level: ev.level, ts: now() };
    const w = state.windows[m.key];
    if (w && now() - w.sentAt < WINDOW_MS) {
      w.extra = (w.extra || 0) + 1;
      w.last = m;
      persist();
      return 'grouped';
    }
    state.windows[m.key] = { sentAt: now(), extra: 0 };
    persist();
    return route(m);
  }

  // Every minute: summaries of grouped messages, the morning digest.
  async function tick() {
    const t = now();
    for (const [key, w] of Object.entries(state.windows)) {
      if (t - w.sentAt < WINDOW_MS) continue;
      if (w.extra > 0 && w.last) {
        const n = w.extra + 1;
        const m = { ...w.last, count: n, body: (w.last.body ? w.last.body + ' ' : '') + `(${n}× in 30 Min.)`, ts: t };
        state.windows[key] = { sentAt: t, extra: 0 };
        await route(m);
      } else delete state.windows[key];
    }
    const { notify } = getConfig();
    const cfg = fill(notify);
    if (state.held.length && !inQuiet(cfg.quiet, new Date(t))) {
      const held = state.held.splice(0);
      persist();
      if (held.length === 1) await deliver(held[0]);
      else {
        const lvl = held.reduce((a, m) => Math.max(a, LEVELS.indexOf(m.level)), 0);
        const titles = held.slice(-5).reverse().map((m) => '· ' + m.title + (m.count > 1 ? ` (${m.count}×)` : ''));
        if (held.length > 5) titles.push(`· … und ${held.length - 5} weitere`);
        await deliver({ event: 'digest', key: 'digest', level: LEVELS[lvl], title: `Über Nacht: ${held.length} Meldungen`, body: titles.join('\n'), url: '/admin?go=notifications#overview', ts: t });
      }
      state.digestAt = t;
      persist();
    }
  }

  return {
    emit, tick, deliver,
    test: (target) => deliver({ event: 'test', key: 'test', level: 'normal', title: 'Test von Hearth', body: 'So sehen Benachrichtigungen aus. Tippen öffnet die Einstellungen.', url: '/admin?go=notifications#settings', ts: now() }, target),
    channelState: () => JSON.parse(JSON.stringify(state.channels)),
    heldCount: () => state.held.length,
    _state: () => state,
  };
}

module.exports = {
  LEVELS, EVENTS, WINDOW_MS, defaults, fill, migrate, applyPatch, publicView, secretsOf, scrub, maskUrl,
  inQuiet, decide, absUrl, channels, telegramFindChat, createCenter,
};
