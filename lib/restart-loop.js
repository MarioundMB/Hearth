'use strict';

// "Neustart-Schleife": a container that keeps crashing and being restarted
// by its restart policy. Docker's list only says "Restarting (1) 3 seconds
// ago" or, between two crashes, "Up 2 seconds" — which used to show up as
// a plain running or stopped container. The tracker remembers RestartCount
// samples per container and reports how many restarts fell into the last
// window.

const WINDOW_MS = 10 * 60e3;
const THRESHOLD = 3;           // restarts within the window that count as a loop

// Docker "Status" texts that mean the container just (re)started or is
// waiting to be restarted; only those are worth an inspect call.
function looksRestarting(c) {
  if (!c) return false;
  if (c.State === 'restarting') return true;
  return c.State === 'running' && /^Up (Less than a second|\d+ seconds?)\b/i.test(String(c.Status || ''));
}

// "Restarting (137) 4 seconds ago" → 137
function exitCodeFromStatus(status) {
  const m = String(status || '').match(/\((-?\d+)\)/);
  return m ? Number(m[1]) : null;
}

function createRestartTracker({ windowMs = WINDOW_MS, threshold = THRESHOLD, now = () => Date.now() } = {}) {
  const samples = new Map();   // id → [{ t, count }]
  return {
    // Records a RestartCount sample. Returns { restarts, loop } for the window.
    observe(id, restartCount, { restarting = false } = {}) {
      const t = now();
      const list = (samples.get(id) || []).filter((s) => t - s.t <= windowMs);
      const count = Number(restartCount) || 0;
      // Counter went down → container was recreated; start over.
      if (list.length && count < list[list.length - 1].count) list.length = 0;
      list.push({ t, count });
      samples.set(id, list);
      const restarts = count - list[0].count;
      return { restarts, loop: restarting || restarts >= threshold };
    },
    // Last known state without a new sample (for containers not inspected
    // this round): still a loop if enough restarts are in the window.
    peek(id) {
      const t = now();
      const list = (samples.get(id) || []).filter((s) => t - s.t <= windowMs);
      if (!list.length) return null;
      const restarts = list[list.length - 1].count - list[0].count;
      return restarts >= threshold ? { restarts, loop: true } : null;
    },
    forget(keepIds) {
      const keep = new Set(keepIds);
      for (const id of samples.keys()) if (!keep.has(id)) samples.delete(id);
    },
  };
}

module.exports = { createRestartTracker, looksRestarting, exitCodeFromStatus, WINDOW_MS, THRESHOLD };
