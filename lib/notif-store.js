'use strict';

// Active (unread) notifications.
//
// NOTE: this is the v1.5.64 behaviour: kept in memory only.

function createNotifStore(/* { activePath, fs } */) {
  const items = [];
  return {
    items,
    nextId: 1,
    load() {},
    save() {},
  };
}

module.exports = { createNotifStore };
