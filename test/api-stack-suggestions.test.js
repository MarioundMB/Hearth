'use strict';

// Hideable stack suggestions, stored in the config (v1.5.68).

const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer } = require('./helpers/server');

test('stack suggestions: migration, hide, show, master switch', async (t) => {
  const srv = await startServer();
  t.after(() => srv.stop());

  await t.test('an old config gets both fields', () => {
    const cfg = srv.readConfig();
    assert.deepEqual(cfg.hiddenStackSuggestions, []);
    assert.equal(cfg.showStackSuggestions, true);
  });

  await t.test('hiding a stack is stored and reported', async () => {
    const r = await srv.request('POST', '/api/stacks/monitoring/suggestion/hide');
    assert.equal(r.status, 200, r.text);
    const cfg = srv.readConfig();
    assert.equal(cfg.hiddenStackSuggestions.length, 1);
    assert.equal(cfg.hiddenStackSuggestions[0].id, 'monitoring');
    assert.ok(Date.parse(cfg.hiddenStackSuggestions[0].hiddenAt));
    const stacks = (await srv.request('GET', '/api/stacks')).body;
    assert.equal(stacks.find((s) => s.id === 'monitoring').suggestionHidden, true);
    assert.equal(stacks.find((s) => s.id === 'media').suggestionHidden, false);
    const settings = (await srv.request('GET', '/api/settings')).body;
    assert.equal(settings.hiddenStackSuggestions[0].id, 'monitoring');
    assert.ok(settings.hiddenStackSuggestions[0].name);
    assert.ok(settings.hiddenStackSuggestions[0].services.length > 0);
  });

  await t.test('hiding twice keeps one entry; showing removes it', async () => {
    await srv.request('POST', '/api/stacks/monitoring/suggestion/hide');
    assert.equal(srv.readConfig().hiddenStackSuggestions.length, 1);
    const r = await srv.request('POST', '/api/stacks/monitoring/suggestion/show');
    assert.equal(r.status, 200);
    assert.deepEqual(srv.readConfig().hiddenStackSuggestions, []);
  });

  await t.test('unknown stacks are a 404', async () => {
    const r = await srv.request('POST', '/api/stacks/nope/suggestion/hide');
    assert.equal(r.status, 404);
  });

  await t.test('the master switch is saved', async () => {
    const r = await srv.request('POST', '/api/settings', { showStackSuggestions: false });
    assert.equal(r.status, 200, r.text);
    assert.equal(srv.readConfig().showStackSuggestions, false);
    assert.equal((await srv.request('GET', '/api/settings')).body.showStackSuggestions, false);
  });
});

test('stack suggestions: a list of plain ids keeps working', async (t) => {
  const srv = await startServer({ config: { hiddenStackSuggestions: ['media'], showStackSuggestions: true } });
  t.after(() => srv.stop());
  const stacks = (await srv.request('GET', '/api/stacks')).body;
  assert.equal(stacks.find((s) => s.id === 'media').suggestionHidden, true);
  await srv.request('POST', '/api/stacks/media/suggestion/show');
  assert.deepEqual(srv.readConfig().hiddenStackSuggestions, []);
});
