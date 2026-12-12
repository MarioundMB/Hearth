'use strict';

const nodeFs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');

// Server-side task list ("Aufgaben"): certificates, image pulls, updates and
// stack installs report what they are doing here, so the panel can show
// progress after a dialog has closed, after a page reload and after a
// Hearth restart.
//
// Task: { id, kind, subject, steps: [stepKey], step, progress, detail,
//         state: 'running'|'done'|'failed', error, meta, hidden,
//         startedAt, finishedAt, log: [line] }
// File format: { nextId, tasks: [task] }

const DONE_TTL_MS = 7 * 24 * 3600e3;   // done tasks: a week
const MAX_FINISHED = 60;               // finished tasks kept at most
const MAX_LOG_LINES = 400;
const PROGRESS_EMIT_MS = 250;
const INTERRUPTED = 'Hearth wurde neu gestartet, bevor die Aufgabe fertig war.';

function _msg(err) {
  if (err == null) return '';
  return String(err && err.message !== undefined ? err.message : err);
}

function createTaskStore({ file = null, fs = nodeFs, now = () => Date.now(), redact = (s) => s } = {}) {
  const emitter = new EventEmitter();
  emitter.setMaxListeners(0);
  let tasks = [];
  let nextId = 1;
  const retryHandlers = new Map();
  const lastProgressEmit = new Map();

  const find = (id) => tasks.find((t) => t.id === Number(id)) || null;
  const pub = (t) => {
    if (!t) return null;
    const { log, ...rest } = t;
    return { ...rest, logLines: log.length };
  };
  const emit = (t) => emitter.emit('change', pub(t));

  function persist() {
    if (!file) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ nextId, tasks }), 'utf8');
      fs.renameSync(tmp, file);
    } catch (_) { /* best effort */ }
  }

  function prune() {
    const t0 = now();
    tasks = tasks.filter((t) => !(t.state === 'done' && t.finishedAt != null && t0 - t.finishedAt > DONE_TTL_MS));
    const finished = tasks.filter((t) => t.state !== 'running');
    if (finished.length > MAX_FINISHED) {
      // Drop hidden and done ones first, oldest first; failed ones last.
      const order = finished.slice().sort((a, b) => {
        const rank = (t) => (t.hidden ? 0 : t.state === 'done' ? 1 : 2);
        return rank(a) - rank(b) || (a.finishedAt || 0) - (b.finishedAt || 0);
      });
      const drop = new Set(order.slice(0, finished.length - MAX_FINISHED).map((t) => t.id));
      tasks = tasks.filter((t) => !drop.has(t.id));
    }
  }

  const store = {
    on: (ev, fn) => emitter.on(ev, fn),
    off: (ev, fn) => emitter.off(ev, fn),

    // Returns the tasks that were still running when Hearth stopped; they
    // are marked failed so nothing spins forever.
    load() {
      tasks = []; nextId = 1;
      if (!file) return [];
      let raw;
      try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return []; }
      tasks = (Array.isArray(raw?.tasks) ? raw.tasks : [])
        .filter((t) => t && typeof t.id === 'number' && typeof t.kind === 'string')
        .map((t) => ({ ...t, steps: Array.isArray(t.steps) ? t.steps : [], log: Array.isArray(t.log) ? t.log : [] }));
      const maxId = tasks.reduce((m, t) => Math.max(m, t.id), 0);
      nextId = Math.max(Number(raw?.nextId) || 1, maxId + 1);
      const interrupted = [];
      for (const t of tasks) {
        if (t.state !== 'running') continue;
        t.state = 'failed'; t.error = INTERRUPTED; t.finishedAt = now(); t.hidden = false;
        interrupted.push(pub(t));
      }
      if (interrupted.length) persist();
      return interrupted;
    },

    create({ kind, subject = '', steps = [], meta = {} } = {}) {
      const t = {
        id: nextId++, kind: String(kind || 'task'), subject: String(subject || ''),
        steps: steps.map(String), step: 0, progress: null, detail: '',
        state: 'running', error: null, meta, hidden: false,
        startedAt: now(), finishedAt: null, log: [],
      };
      tasks.push(t);
      prune();
      persist();
      emit(t);
      return pub(t);
    },

    get: (id) => pub(find(id)),
    logOf: (id) => (find(id) ? find(id).log.slice() : null),

    list({ includeHidden = false } = {}) {
      prune();
      return tasks.filter((t) => includeHidden || !t.hidden).map(pub);
    },

    counts() {
      const visible = tasks.filter((t) => !t.hidden);
      return {
        running: visible.filter((t) => t.state === 'running').length,
        failed: visible.filter((t) => t.state === 'failed').length,
      };
    },

    // step: index or step key. detail: optional short text.
    step(id, step, detail) {
      const t = find(id);
      if (!t || t.state !== 'running') return;
      const i = typeof step === 'number' ? step : t.steps.indexOf(String(step));
      if (i >= 0) t.step = i;
      t.progress = null;
      if (detail !== undefined) t.detail = redact(String(detail));
      persist();
      emit(t);
    },

    progress(id, pct, detail) {
      const t = find(id);
      if (!t || t.state !== 'running') return;
      t.progress = Math.max(0, Math.min(100, Math.round(Number(pct) || 0)));
      if (detail !== undefined) t.detail = redact(String(detail));
      const last = lastProgressEmit.get(t.id) ?? -Infinity;
      if (now() - last < PROGRESS_EMIT_MS) return;
      lastProgressEmit.set(t.id, now());
      emit(t);
    },

    log(id, text) {
      const t = find(id);
      if (!t || text == null) return;
      const lines = redact(String(text)).split(/\r?\n/).filter((l) => l.length);
      t.log.push(...lines);
      if (t.log.length > MAX_LOG_LINES) t.log.splice(0, t.log.length - MAX_LOG_LINES);
    },

    done(id, detail) {
      const t = find(id);
      if (!t || t.state !== 'running') return;
      t.state = 'done'; t.step = t.steps.length; t.progress = null;
      if (detail !== undefined) t.detail = redact(String(detail));
      t.finishedAt = now();
      lastProgressEmit.delete(t.id);
      prune(); persist(); emit(t);
    },

    fail(id, err) {
      const t = find(id);
      if (!t || t.state !== 'running') return;
      t.state = 'failed'; t.error = redact(_msg(err)) || 'Unbekannter Fehler'; t.progress = null;
      t.finishedAt = now();
      lastProgressEmit.delete(t.id);
      prune(); persist(); emit(t);
    },

    // Sets the outcome of a task from outside its normal flow — e.g. a
    // Hearth update that was "interrupted" by the very restart it caused,
    // or a Linux run that kept going in its own host unit.
    settle(id, state, text) {
      const t = find(id);
      if (!t || !['running', 'done', 'failed'].includes(state)) return;
      t.state = state;
      t.hidden = false;
      if (state === 'running') { t.finishedAt = null; t.error = null; }
      else t.finishedAt = now();
      if (state === 'done') { t.step = t.steps.length; t.error = null; if (text !== undefined) t.detail = redact(String(text)); }
      if (state === 'failed') t.error = redact(_msg(text)) || t.error || 'Unbekannter Fehler';
      persist(); emit(t);
    },

    hide(id) {
      const t = find(id);
      if (!t || t.state === 'running') return false;
      t.hidden = true;
      persist(); emit(t);
      return true;
    },

    hideFinished() {
      for (const t of tasks) {
        if (t.state === 'done' && !t.hidden) { t.hidden = true; emit(t); }
      }
      persist();
    },

    findRunning(kind, metaMatch = () => true) {
      const t = tasks.find((x) => x.state === 'running' && x.kind === kind && metaMatch(x.meta || {}));
      return pub(t);
    },

    onRetry(kind, fn) { retryHandlers.set(kind, fn); },

    async retry(id) {
      const t = find(id);
      if (!t) throw Object.assign(new Error('Aufgabe nicht gefunden'), { statusCode: 404 });
      if (t.state === 'running') throw Object.assign(new Error('Die Aufgabe läuft noch.'), { statusCode: 409 });
      const fn = retryHandlers.get(t.kind);
      if (!fn) throw Object.assign(new Error('Diese Aufgabe lässt sich nicht wiederholen.'), { statusCode: 400 });
      const result = await fn(pub(t));
      t.hidden = true;
      persist(); emit(t);
      return result;
    },
  };
  return store;
}

module.exports = { createTaskStore, INTERRUPTED };
