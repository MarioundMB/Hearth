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

const RECENT_EXIT_MS = 2 * 60e3; // "crashed moments ago" for a first look

function createRestartTracker({ windowMs = WINDOW_MS, threshold = THRESHOLD, now = () => Date.now() } = {}) {
  const samples = new Map();   // id → [{ t, count, restarting, exitCode }]
  const inWindow = (id, t) => (samples.get(id) || []).filter((s) => t - s.t <= windowMs);
  // Exit code of the last crash. While the container runs again, Docker
  // reports ExitCode 0, so only samples taken while restarting count.
  const lastExit = (list) => {
    for (let i = list.length - 1; i >= 0; i--) if (list[i].exitCode != null) return list[i].exitCode;
    return null;
  };
  return {
    // Records a RestartCount sample. Only called for containers that look
    // like they just (re)started. Returns { restarts, loop, exitCode, total }:
    // restarts within the window, and Docker's RestartCount.
    //   restarting  Docker says it is waiting to be restarted
    //   exitCode    State.ExitCode (kept only while restarting)
    //   finishedAt  ms timestamp of the last exit (State.FinishedAt)
    observe(id, restartCount, { restarting = false, exitCode = null, finishedAt = null } = {}) {
      const t = now();
      const list = inWindow(id, t);
      const count = Number(restartCount) || 0;
      // Counter went down → container was recreated; start over.
      if (list.length && count < list[list.length - 1].count) list.length = 0;
      const hadRestarting = list.some((s) => s.restarting);
      const firstLook = list.length === 0;
      list.push({ t, count, restarting: !!restarting, exitCode: restarting ? exitCode : null });
      samples.set(id, list);
      const restarts = count - list[0].count;
      // Between two crashes it is "Up 1 second": still a loop when it was
      // seen restarting a moment ago, or, on the first look, when it has
      // restarted several times and the last crash was moments ago.
      const crashedJustNow = firstLook && count >= threshold && finishedAt != null && t - finishedAt <= RECENT_EXIT_MS;
      if (crashedJustNow && exitCode != null) list[list.length - 1].exitCode = exitCode;
      const loop = !!restarting || restarts >= threshold || hadRestarting || crashedJustNow;
      return { restarts, loop, exitCode: lastExit(list), total: count };
    },
    // Last known state without a new sample (for containers not inspected
    // this round): still a loop if enough restarts are in the window, or if
    // it was seen restarting and has restarted since.
    peek(id) {
      const t = now();
      const list = inWindow(id, t);
      if (!list.length) return null;
      const restarts = list[list.length - 1].count - list[0].count;
      const seenRestarting = list.some((s) => s.restarting) && restarts > 0;
      return restarts >= threshold || seenRestarting ? { restarts, loop: true, exitCode: lastExit(list), total: list[list.length - 1].count } : null;
    },
    forget(keepIds) {
      const keep = new Set(keepIds);
      for (const id of samples.keys()) if (!keep.has(id)) samples.delete(id);
    },
  };
}

module.exports = { createRestartTracker, looksRestarting, exitCodeFromStatus, WINDOW_MS, THRESHOLD, RECENT_EXIT_MS };
