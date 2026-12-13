'use strict';

// Container stopped or stuck in a restart loop, from Docker's event stream.
//
// `docker stop`, `docker kill`, an update or a recreate first send a "kill"
// or "stop" event; a crash only sends "die". So a "die" without a kill or
// stop shortly before counts as unexpected. After a grace period the
// container is checked again: running again (restart policy) is not
// "stopped", but three or more crashes within 10 minutes are a loop.

const LOOP_WINDOW_MS = 10 * 60e3;
const LOOP_THRESHOLD = 3;
const GRACE_MS = 20e3;
const INTENT_MS = 60e3;

function createContainerWatch({ isRunning, onStopped, onLoop, now = () => Date.now(), setTimer = setTimeout, graceMs = GRACE_MS }) {
  const intent = new Map();   // id → time of the last kill/stop
  const dies = new Map();     // id → [time of unexpected exits]
  const looping = new Map();  // id → time the loop was reported

  function handle(e) {
    if (!e || e.Type !== 'container') return;
    const id = e.id || (e.Actor && e.Actor.ID);
    if (!id) return;
    const attrs = (e.Actor && e.Actor.Attributes) || {};
    const name = String(attrs.name || id.slice(0, 12));
    const action = String(e.Action || e.status || '');
    const t = now();
    if (action === 'kill' || action === 'stop' || action === 'destroy') { intent.set(id, t); return; }
    if (action !== 'die') return;
    if (attrs['hearth.self'] === 'true') return;
    const last = intent.get(id);
    if (last != null && t - last < INTENT_MS) return;
    const exitCode = attrs.exitCode != null ? Number(attrs.exitCode) : null;
    const list = (dies.get(id) || []).filter((x) => t - x < LOOP_WINDOW_MS);
    list.push(t);
    dies.set(id, list);
    if (list.length >= LOOP_THRESHOLD) {
      const rep = looping.get(id);
      if (!rep || t - rep >= LOOP_WINDOW_MS) {
        looping.set(id, t);
        onLoop({ id, name, restarts: list.length, exitCode });
      }
      return;
    }
    setTimer(async () => {
      const again = intent.get(id);
      if (again != null && again > t) return;
      let running = false;
      try { running = await isRunning(id); } catch (_) { running = false; }
      if (!running && (dies.get(id) || []).length < LOOP_THRESHOLD) onStopped({ id, name, exitCode });
    }, graceMs);
  }

  return { handle };
}

module.exports = { createContainerWatch, LOOP_WINDOW_MS, LOOP_THRESHOLD };
