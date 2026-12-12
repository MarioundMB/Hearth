'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createNotifStore } = require('../lib/notif-store');

// Bug 7: the "Hearth updated" notification is created right before Hearth
// restarts itself, so an in-memory list always loses it.
test('active notifications survive a restart', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-notif-'));
  const activePath = path.join(dir, 'active.json');

  const a = createNotifStore({ activePath });
  a.load();
  a.items.unshift({ id: a.nextId++, type: 'update-done', title: 'Hearth', body: 'ok', ts: 1 });
  a.save();

  const b = createNotifStore({ activePath });
  b.load();
  assert.equal(b.items.length, 1);
  assert.equal(b.items[0].type, 'update-done');
  assert.ok(b.nextId > 1, 'ids must not restart at 1');
});

test('a missing or corrupt file yields an empty list', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-notif-'));
  const activePath = path.join(dir, 'active.json');
  fs.writeFileSync(activePath, '{not json');
  const s = createNotifStore({ activePath });
  s.load();
  assert.deepEqual(s.items, []);
});
