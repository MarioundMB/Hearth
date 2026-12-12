'use strict';

const nodeFs = require('fs');
const path = require('path');

// Active (unread) notifications, persisted to a small JSON file next to the
// archive. They used to live in memory only, so anything raised right
// before a restart (the "Hearth updated" notice is raised seconds before
// Hearth restarts itself) was always lost.
//
// File format: { nextId: number, items: [{ id, type, title, body, action, version, ts }] }

const MAX_ITEMS = 30;

function createNotifStore({ activePath, fs = nodeFs } = {}) {
  const store = {
    items: [],
    nextId: 1,
    load() {
      store.items.length = 0;
      if (!activePath) return;
      try {
        const raw = JSON.parse(fs.readFileSync(activePath, 'utf8'));
        const list = Array.isArray(raw?.items) ? raw.items : [];
        for (const n of list.slice(0, MAX_ITEMS)) {
          if (n && typeof n.id === 'number' && typeof n.type === 'string') store.items.push(n);
        }
        const maxId = store.items.reduce((m, n) => Math.max(m, n.id), 0);
        store.nextId = Math.max(Number(raw?.nextId) || 1, maxId + 1);
      } catch (_) { /* missing or corrupt → start empty */ }
    },
    save() {
      if (!activePath) return;
      if (store.items.length > MAX_ITEMS) store.items.length = MAX_ITEMS;
      try {
        fs.mkdirSync(path.dirname(activePath), { recursive: true });
        const tmp = `${activePath}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify({ nextId: store.nextId, items: store.items }), 'utf8');
        fs.renameSync(tmp, activePath);
      } catch (_) { /* best effort, never break a request over it */ }
    },
  };
  return store;
}

module.exports = { createNotifStore, MAX_ITEMS };
