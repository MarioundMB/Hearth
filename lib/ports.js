'use strict';

// Nächster freier Host-Port.
//
// „Belegt“ heißt: ein Container (laufend oder gestoppt) hat den Port als Host-Port
// eingetragen, Hearth selbst nutzt ihn, oder auf dem Host hört schon etwas darauf
// (Probe-Bind; Hearth läuft mit network_mode: host). Gestoppte Container zählen
// mit, weil ihr Start sonst am Port scheitern würde.

const net = require('net');

const MAX_PORT = 65535;
const SCAN_LIMIT = 2000; // höchstens so viele Ports prüfen, dann aufgeben

function validPort(p) {
  const n = Number(p);
  return Number.isInteger(n) && n >= 1 && n <= MAX_PORT ? n : null;
}

// Host-Ports (TCP) aus einem Container: laufend aus der Liste, gestoppt aus
// HostConfig.PortBindings (aus inspect).
function containerPorts(listEntry, inspectInfo) {
  const out = new Set();
  for (const p of listEntry.Ports || []) {
    if (p.PublicPort && (p.Type || 'tcp') === 'tcp') out.add(Number(p.PublicPort));
  }
  const pb = inspectInfo && inspectInfo.HostConfig && inspectInfo.HostConfig.PortBindings;
  if (pb) {
    for (const [key, binds] of Object.entries(pb)) {
      if (!/\/tcp$/.test(key) && /\//.test(key)) continue;
      for (const b of binds || []) {
        const n = validPort(b && b.HostPort);
        if (n) out.add(n);
      }
    }
  }
  return out;
}

// Map Port → Grund. own: [{port, label}], containers: [{name, ports:Set}]
function usedMap(own, containers) {
  const used = new Map();
  for (const o of own || []) {
    const n = validPort(o.port);
    if (n && !used.has(n)) used.set(n, { by: 'hearth', name: o.label || 'Hearth' });
  }
  for (const c of containers || []) {
    for (const n of c.ports) if (!used.has(n)) used.set(n, { by: 'container', name: c.name, running: !!c.running });
  }
  return used;
}

// Probe-Bind auf allen Adressen. Nur EADDRINUSE heißt belegt; fehlende Rechte
// (Ports < 1024 ohne root) zählen nicht als belegt.
function canBind(port, host = '0.0.0.0') {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.unref();
    srv.once('error', (e) => resolve(e && e.code === 'EADDRINUSE' ? false : true));
    srv.listen({ port, host, exclusive: true }, () => srv.close(() => resolve(true)));
  });
}

// Sucht ab `from` aufwärts. Liefert { port|null, skipped:[{port, by, name}] }.
async function nextFree(from, used, opts = {}) {
  const start = validPort(from);
  if (!start) throw new Error('port');
  const bindable = opts.canBind || canBind;
  const limit = opts.limit || SCAN_LIMIT;
  const skipped = [];
  for (let p = start, n = 0; p <= MAX_PORT && n < limit; p++, n++) {
    const u = used.get(p);
    if (u) { skipped.push({ port: p, ...u }); continue; }
    if (!(await bindable(p))) { skipped.push({ port: p, by: 'system', name: '' }); continue; }
    return { port: p, skipped: skipped.slice(0, 20), skippedCount: skipped.length };
  }
  return { port: null, skipped: skipped.slice(0, 20), skippedCount: skipped.length };
}

module.exports = { validPort, containerPorts, usedMap, canBind, nextFree, MAX_PORT };
