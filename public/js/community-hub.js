/* Hearth – Community-Hub (#community)
   Reiter Themes, Stacks (Verweis auf App-Store › Stacks) und „Meine
   Einreichungen“. Theme-Karten mit geteilter Vorschau (links dunkel, rechts
   hell), „Nutzen“ und „Anpassen“; das aktive Theme ist markiert. Der Stand
   der Einreichungen kommt vom Server, der die öffentliche GitHub-API fragt
   (zwischengespeichert, ohne Token, mit Rücksicht aufs Limit). */
(function () {
  'use strict';
  var C = window.HearthThemeCore;
  var KEY = 'hearth-hub-tab';
  var tab = 'themes';
  try { tab = sessionStorage.getItem(KEY) || 'themes'; } catch (e) { /* privat */ }
  var cards = {};      // id → Theme (für Knöpfe)
  var mine = [];

  function hearthTheme() { return { id: 'hearth', name: 'Hearth', author: '', description: t('theme.builtInDesc'), modes: C.DEFAULT_MODES }; }

  function half(theme, mode) {
    var m = C.full(theme.modes && theme.modes[mode], mode);
    var vars = ['bg', 'surface', 'border', 'ink', 'accent'].map(function (n) { return '--' + n + ':' + m[n]; }).join(';');
    return '<div class="hub-half" style="' + esc(vars) + '">' +
      '<div class="hub-half-side"><span class="a"></span><span></span><span></span></div>' +
      '<div class="hub-half-card"><span class="l1"></span><span class="l2"></span><span class="btn-a"></span></div></div>';
  }

  function card(theme, activeId, kind) {
    var active = theme.id === activeId;
    var id = esc(JSON.stringify(theme.id));
    var who = kind === 'hearth' ? t('hub.builtIn') : kind === 'own' ? t('theme.ownBadge') : t('community.by', { author: theme.author || 'community' });
    return '<article class="hub-card' + (active ? ' active' : '') + '" aria-label="' + esc(theme.name) + '">' +
      '<div class="hub-split" aria-hidden="true">' + half(theme, 'dark') + half(theme, 'light') + '</div>' +
      '<div class="hub-card-foot">' +
        '<div class="hub-card-main"><div class="hub-card-name">' + esc(theme.name) + '</div>' +
          '<div class="caption hub-card-sub" title="' + esc(theme.description || '') + '">' + esc(who) + (theme.description && kind !== 'hearth' ? ' · ' + esc(theme.description) : '') + '</div></div>' +
        '<button class="btn sm ghost" type="button" onclick=\'openThemeEditor({ from: "hub", base: hubCard(' + id + ') })\'>' + esc(t('community.customize')) + '</button>' +
        (active || kind === 'hearth' ? '' : '<button class="btn sm ghost" type="button" onclick=\'hubTry(' + id + ')\' aria-label="' + esc(t('try.btnAria', { name: theme.name })) + '">' + esc(t('try.btn')) + '</button>') +
        (active
          ? '<span class="status ok"><span class="dot"></span>' + esc(t('theme.active')) + '</span>'
          : '<button class="btn sm" type="button" onclick=\'hubUse(' + id + ')\'>' + esc(t('hub.use')) + '</button>') +
      '</div></article>';
  }

  window.hubCard = function (id) { return cards[id]; };
  window.hubTry = function (id) {
    var th = cards[id];
    if (th) window.hearthTryTheme({ id: th.id, name: th.name, modes: C.buildTheme(th.name, th.modes).modes }, { onKeep: function () { renderThemes(); } });
  };
  window.hubUse = async function (id) {
    if (id === 'hearth') { await resetTheme(); }
    else await applyCommunityTheme(cards[id]);
    renderThemes();
  };

  async function renderThemes(force) {
    var box = document.getElementById('hub-themes');
    var res = await Promise.all([
      api('GET', force ? '/api/community/themes?refresh=1' : '/api/community/themes').catch(function (e) { return { error: e.message }; }),
      api('GET', '/api/themes/own').catch(function () { return []; }),
      api('GET', '/api/theme').catch(function () { return null; }),
    ]);
    var hub = Array.isArray(res[0]) ? res[0] : [], own = res[1] || [], active = res[2];
    var activeId = (active && active.id) || 'hearth';
    cards = {};
    var list = [['hearth', hearthTheme()]].concat(own.map(function (x) { return ['own', x]; }), hub.map(function (x) { return ['hub', x]; }));
    list.forEach(function (x) { cards[x[1].id] = x[1]; });
    box.innerHTML =
      '<button class="hub-build" type="button" onclick="openThemeEditor({ from: \'hub\' })">' +
        '<span class="hub-build-plus" aria-hidden="true">' + ico('plus') + '</span>' +
        '<span class="hub-build-title">' + esc(t('community.buildTheme')) + '</span>' +
        '<span class="caption">' + esc(t('hub.buildSub')) + '</span></button>' +
      list.map(function (x) { return card(x[1], activeId, x[0]); }).join('') +
      (res[0] && res[0].error ? '<div class="note warn hub-offline"><span class="note-text">' + esc(t('hub.offline')) + '</span></div>' : '');
    setCount('themes', list.length);
  }

  async function countStacks() {
    try { setCount('stacks', (await api('GET', '/api/community/stacks')).length); } catch (e) { setCount('stacks', ''); }
  }

  function setCount(which, n) {
    var el = document.getElementById('hub-count-' + which);
    if (el) el.textContent = n === '' || n == null ? '' : String(n);
  }

  // ── Meine Einreichungen ────────────────────────────────────────────────
  var STATE = {
    prepared: { cls: 'off', label: 'hub.st.prepared', sub: 'hub.st.preparedSub' },
    review: { cls: 'run', label: 'hub.st.review', sub: 'hub.st.reviewSub' },
    published: { cls: 'ok', label: 'hub.st.published', sub: 'hub.st.publishedSub' },
    rejected: { cls: 'err', label: 'hub.st.rejected', sub: 'hub.st.rejectedSub' },
  };
  function when(iso) {
    var d = new Date(iso);
    var today = new Date().toDateString() === d.toDateString();
    return today ? t('hub.today', { time: d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) })
      : d.toLocaleDateString(undefined, { day: '2-digit', month: '2-digit', year: 'numeric' });
  }
  function ghLink(path) { return 'https://github.com/MarioundMB/Hearth/' + path; }

  async function renderMine(force) {
    var box = document.getElementById('hub-mine'), meta = document.getElementById('hub-mine-meta');
    if (!box.children.length) box.innerHTML = hearthLoading();
    var r;
    try { r = await api('GET', '/api/themes/submissions/status' + (force ? '?refresh=1' : '')); }
    catch (e) { box.innerHTML = '<div class="note danger"><span class="note-text">' + esc(e.message) + '</span></div>'; return; }
    mine = r.submissions || [];
    setCount('mine', mine.length);
    var bits = [];
    if (r.checkedAt) bits.push(t('hub.checkedAt', { time: new Date(r.checkedAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) }));
    if (r.rateLimitedUntil) bits.push(t('hub.rateLimited', { time: new Date(r.rateLimitedUntil).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) }));
    if (r.error) bits.push(t('hub.ghError'));
    meta.textContent = mine.length ? bits.join(' · ') : '';
    if (!mine.length) {
      box.innerHTML = '<div class="hub-empty"><p>' + esc(t('hub.mineEmpty')) + '</p>' +
        '<button class="btn primary" type="button" onclick="openThemeEditor({ from: \'hub\' })">' + esc(t('hub.build')) + '</button></div>';
      return;
    }
    box.innerHTML = '<table class="t cards kv hub-mine-table"><thead><tr><th scope="col">' + esc(t('te.name')) + '</th><th scope="col">' + esc(t('hub.state')) + '</th><th scope="col"><span class="sr-only">' + esc(t('hub.actions')) + '</span></th></tr></thead><tbody>' +
      mine.map(function (s) {
        var st = STATE[s.state] || STATE.prepared;
        var label = s.state === 'review' && s.actionFailed ? t('hub.st.reviewFailed') : t(st.label);
        var sub = s.reason ? s.reason : t(s.state === 'review' && s.actionFailed ? 'hub.st.reviewFailedSub' : st.sub);
        var dot = st.cls === 'run' && !s.actionFailed
          ? '<svg class="hearth-spin hub-spin" width="14" height="14" viewBox="0 0 32 32" aria-hidden="true"><polygon class="hs-bg" points="16,4 29,27 3,27"/><polygon class="hs-run" points="16,4 29,27 3,27"/></svg>'
          : '<span class="dot"></span>';
        var cls = s.actionFailed ? 'warn' : st.cls === 'run' ? '' : st.cls;
        var actions = [];
        if (s.issue) actions.push('<a class="btn sm" href="' + esc(ghLink('issues/' + s.issue)) + '" target="_blank" rel="noopener">' + esc(t('hub.viewIssue')) + '</a>');
        if (s.state === 'prepared') actions.push('<button class="btn sm" type="button" onclick=\'hubReopen(' + esc(JSON.stringify(s.id)) + ')\'>' + esc(t('hub.openGithub')) + '</button>');
        if (s.state === 'published') actions.push('<button class="btn sm" type="button" onclick="hubSetTab(\'themes\')">' + esc(t('hub.viewInHub')) + '</button>');
        if (s.state === 'rejected' || s.actionFailed) actions.push('<button class="btn sm" type="button" onclick=\'hubFix(' + esc(JSON.stringify(s.id)) + ')\'>' + esc(t('hub.fixInEditor')) + '</button>');
        if (s.state !== 'review') actions.push('<button class="iconbtn danger" type="button" onclick=\'hubForget(' + esc(JSON.stringify(s.id)) + ')\' aria-label="' + esc(t('hub.forget')) + ': ' + esc(s.name) + '" title="' + esc(t('hub.forget')) + '">' + ico('trash') + '</button>');
        return '<tr><th scope="row"><div class="title">' + esc(s.name) + '</div><div class="sub">' + esc(t('hub.submittedOn', { when: when(s.submittedAt) })) + '</div></th>' +
          '<td data-label="' + esc(t('hub.state')) + '"><div><span class="status ' + cls + '">' + dot + esc(label) + '</span><div class="sub">' + esc(sub) + '</div></div></td>' +
          '<td><div class="actions">' + actions.join('') + '</div></td></tr>';
      }).join('') + '</tbody></table>';
  }

  window.hubReopen = function (id) {
    var s = mine.find(function (x) { return x.id === id; });
    if (!s) return;
    var r = C.submitUrl(C.buildTheme(s.name, s.modes), { name: s.name, author: s.author, description: s.description });
    window.open(r.url, '_blank', 'noopener');
  };
  window.hubFix = function (id) {
    var s = mine.find(function (x) { return x.id === id; });
    if (s) openThemeEditor({ from: 'hub', base: { id: s.themeId, name: s.name, modes: s.modes } });
  };
  window.hubForget = async function (id) {
    var s = mine.find(function (x) { return x.id === id; });
    if (!s) return;
    var ok = await hearthConfirm({ title: t('hub.forgetTitle', { name: s.name }), text: t('hub.forgetText'), confirm: t('hub.forget') });
    if (!ok) return;
    try { await api('DELETE', '/api/themes/submissions/' + encodeURIComponent(id)); renderMine(); }
    catch (e) { toast(e.message, 'error'); }
  };

  // ── Reiter ─────────────────────────────────────────────────────────────
  window.hubSetTab = function (next) {
    tab = ['themes', 'stacks', 'mine'].indexOf(next) >= 0 ? next : 'themes';
    try { sessionStorage.setItem(KEY, tab); } catch (e) { /* egal */ }
    document.querySelectorAll('#hub-tabs [data-hub-tab]').forEach(function (b) {
      var on = b.getAttribute('data-hub-tab') === tab;
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on ? 0 : -1;
    });
    ['themes', 'stacks', 'mine'].forEach(function (x) { document.getElementById('hub-panel-' + x).hidden = x !== tab; });
    if (tab === 'mine') renderMine();
  };

  window.loadHub = function () {
    window.hubSetTab(tab);
    renderThemes();
    countStacks();
    if (tab !== 'mine') api('GET', '/api/themes/submissions').then(function (l) { setCount('mine', l.length); }).catch(function () {});
  };
  window.hubRefreshThemes = function () { if (document.getElementById('view-community').classList.contains('active')) renderThemes(); };

  document.addEventListener('DOMContentLoaded', function () {
    var tabs = document.getElementById('hub-tabs');
    tabs.addEventListener('click', function (e) {
      var b = e.target.closest('[data-hub-tab]');
      if (b) window.hubSetTab(b.getAttribute('data-hub-tab'));
    });
    tabs.addEventListener('keydown', function (e) {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      var order = ['themes', 'stacks', 'mine'];
      var i = order.indexOf(tab) + (e.key === 'ArrowRight' ? 1 : -1);
      window.hubSetTab(order[(i + order.length) % order.length]);
      tabs.querySelector('[aria-selected="true"]').focus();
    });
    document.getElementById('hub-refresh').addEventListener('click', function () {
      if (tab === 'mine') renderMine(true); else { renderThemes(true); countStacks(); }
    });
    document.getElementById('hub-to-stacks').addEventListener('click', function (e) {
      e.preventDefault();
      showView('store');
      setTimeout(function () { document.getElementById('store-stacks').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' }); }, 150);
    });
  });
})();
