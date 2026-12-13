/* Hearth – Theme-Editor (#theme-editor)
   Links Bedienung, rechts Live-Vorschau (ein kleines Hearth). Die Tokens des
   bearbeiteten Themes gelten nur im Vorschau-Container. Gerechnet wird mit
   /js/theme-core.js, demselben Code, mit dem der Server prüft: was hier ohne
   Problem ist, nimmt der Server an.

   Der Entwurf liegt in sessionStorage („hearth-te“): Zurück, Neu laden oder
   ein Abstecher in die Einstellungen verlieren nichts. */
(function () {
  'use strict';
  var C = window.HearthThemeCore;
  var KEY = 'hearth-te';
  var GROUPS = [
    ['base', ['bg', 'surface', 'surface-raised', 'surface-hover', 'line', 'border', 'border-strong', 'backdrop']],
    ['text', ['ink', 'ink-2', 'muted', 'faint']],
    ['accent', ['accent', 'on-accent', 'accent-text']],
    ['status', ['ok', 'ok-text', 'ok-bg', 'switch-on', 'switch-off', 'warn', 'warn-bg', 'warn-border', 'danger', 'danger-bg', 'danger-border']],
  ];

  var st = null;        // { name, baseId, mode, simple, modes, dirty, saved, from, pane }
  var bases = [];       // [{ id, label, modes }]
  var activeId = 'hearth';

  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function persist() { try { sessionStorage.setItem(KEY, JSON.stringify(st)); } catch (e) { /* privat */ } }
  function restore() { try { var s = JSON.parse(sessionStorage.getItem(KEY) || 'null'); return s && s.modes ? s : null; } catch (e) { return null; } }
  function tokLabel(n) { return t('te.tok.' + n); }
  function modeLabel(m) { return t(m === 'light' ? 'mode.light' : 'mode.dark'); }
  function fullModes(modes) {
    var out = {};
    C.MODE_NAMES.forEach(function (m) { out[m] = C.buildTheme('x', modes || {}).modes[m]; });
    return out;
  }
  function problems(mode) { return C.problems(st.modes[mode], mode); }
  function allOk() { return problems('dark').length === 0 && problems('light').length === 0; }
  function currentTheme() { return C.buildTheme(st.name, st.modes); }

  // Ausgangspunkte: Hearth, eigene Themes, alle Hub-Themes
  async function loadBases() {
    var list = [{ id: 'hearth', label: 'Hearth', modes: clone(C.DEFAULT_MODES) }];
    var res = await Promise.all([
      api('GET', '/api/theme').catch(function () { return null; }),
      api('GET', '/api/themes/own').catch(function () { return []; }),
      api('GET', '/api/community/themes').catch(function () { return []; }),
    ]);
    var active = res[0], own = res[1] || [], hub = res[2] || [];
    activeId = (active && active.id) || 'hearth';
    own.forEach(function (x) { list.push({ id: x.id, label: t('te.baseOwn', { name: x.name }), name: x.name, modes: fullModes(x.modes) }); });
    hub.forEach(function (x) { if (!list.some(function (b) { return b.id === x.id; })) list.push({ id: x.id, label: x.name, modes: fullModes(x.modes) }); });
    // Aktives Theme, das in keiner Liste steht (z. B. per CSS eingefügt)
    if (active && !active.builtIn && !list.some(function (b) { return b.id === active.id; })) {
      list.splice(1, 0, { id: active.id, label: t('te.baseActive', { name: active.name }), name: active.name, modes: fullModes(active.modes) });
    }
    bases = list;
  }

  function freshState(base, opts) {
    var own = base && /^own-|^custom$/.test(base.id);
    return {
      name: (opts && opts.name) || (own && base.name) || t('te.defaultName'),
      baseId: base ? base.id : 'hearth',
      mode: document.documentElement.getAttribute('data-mode') === 'light' ? 'light' : 'dark',
      simple: true,
      modes: clone(base ? base.modes : C.DEFAULT_MODES),
      dirty: false, saved: false,
      from: (opts && opts.from) || 'settings', pane: 'colors',
    };
  }

  // opts: { from: 'settings' | 'hub', base: Theme (Anpassen), fresh: true }
  window.openThemeEditor = async function (opts) {
    opts = opts || {};
    if (opts.base) {
      var b = opts.base;
      st = freshState({ id: b.id || 'custom', name: b.name, modes: fullModes(b.modes) }, { from: opts.from, name: /^own-/.test(b.id || '') ? b.name : (b.name ? t('te.copyName', { name: b.name }) : '') });
      persist();
    } else if (opts.from) {
      var draft = restore();
      if (draft) { draft.from = opts.from; st = draft; persist(); } else st = null;
    }
    if (typeof showView === 'function') showView('theme-editor');
  };

  window.loadThemeEditor = async function () {
    document.body.classList.add('te-open');
    var root = document.getElementById('te');
    if (!st) st = restore();
    root.innerHTML = '<div class="te-panel"><div class="te-scroll">' + hearthLoading() + '</div></div>';
    await loadBases();
    if (!st) {
      var base = bases.find(function (b) { return b.id === activeId; }) || bases[0];
      st = freshState(base, {});
      persist();
    }
    render();
  };
  window.leaveThemeEditor = function () { document.body.classList.remove('te-open'); };

  // ── Aufbau ─────────────────────────────────────────────────────────────
  function render() {
    var root = document.getElementById('te');
    root.setAttribute('data-pane', st.pane || 'colors');
    var opts = bases.map(function (b) {
      return '<option value="' + esc(b.id) + '"' + (b.id === st.baseId ? ' selected' : '') + '>' + esc(b.label) + '</option>';
    }).join('');
    if (!bases.some(function (b) { return b.id === st.baseId; })) opts = '<option value="" selected>–</option>' + opts;
    root.innerHTML =
      '<div class="te-panel">' +
        '<div class="te-head">' +
          '<button class="iconbtn" type="button" id="te-back" aria-label="' + esc(t(st.from === 'hub' ? 'te.backHub' : 'te.back')) + '">' + ico('arrow-left') + '</button>' +
          '<h1 id="te-title">' + esc(t('te.title')) + '</h1>' +
          '<span class="te-state" id="te-state" aria-live="polite"></span>' +
        '</div>' +
        '<div class="seg te-mswitch" role="group" aria-label="' + esc(t('te.title')) + '">' +
          '<button type="button" data-pane="colors">' + esc(t('te.paneColors')) + '</button>' +
          '<button type="button" data-pane="preview">' + esc(t('te.panePreview')) + '</button>' +
        '</div>' +
        '<div class="te-scroll">' +
          '<div class="te-grid2">' +
            '<label class="field"><span class="field-label">' + esc(t('te.name')) + '</span><input class="input" id="te-name" maxlength="60" autocomplete="off" value="' + esc(st.name) + '"></label>' +
            '<label class="field"><span class="field-label">' + esc(t('te.base')) + '</span><select class="input" id="te-base">' + opts + '</select></label>' +
          '</div>' +
          '<div class="te-block">' +
            '<span class="te-label" id="te-mode-label">' + esc(t('te.modeEdit')) + '</span>' +
            '<div class="te-tabs" role="tablist" aria-labelledby="te-mode-label" id="te-tabs"></div>' +
            '<button class="btn sm te-derive" type="button" id="te-derive"></button>' +
          '</div>' +
          '<div class="te-block te-img">' +
            '<div class="te-block-head"><span class="te-label" id="te-img-label">' + esc(t('te.img.title')) + '</span>' +
              '<button class="btn sm" type="button" id="te-img-pick" aria-describedby="te-img-hint">' + ico('image') + '<span>' + esc(t('te.img.pick')) + '</span></button>' +
              '<input type="file" id="te-img-file" accept="image/*" hidden></div>' +
            '<p class="caption" id="te-img-hint">' + esc(t('te.img.hint')) + '</p>' +
            '<div class="te-img-out" id="te-img-out" role="group" aria-labelledby="te-img-label"></div>' +
            '<span class="sr-only" id="te-img-live" aria-live="polite"></span>' +
          '</div>' +
          '<div class="te-block">' +
            '<div class="te-block-head"><span class="te-label">' + esc(t('te.colors')) + '</span>' +
              '<div class="seg" role="group" aria-label="' + esc(t('te.detail')) + '" id="te-detail">' +
                '<button type="button" data-simple="1">' + esc(t('te.simple')) + '</button>' +
                '<button type="button" data-simple="0">' + esc(t('te.all')) + '</button>' +
              '</div></div>' +
            '<p class="caption" id="te-simple-hint">' + esc(t('te.simpleHint')) + '</p>' +
            '<div class="te-rows" id="te-rows"></div>' +
          '</div>' +
          '<div class="te-block">' +
            '<div class="te-block-head"><span class="te-label">' + esc(t('te.check')) + '</span><span class="te-sum" id="te-sum"></span></div>' +
            '<div class="te-issues" id="te-issues"></div>' +
          '</div>' +
        '</div>' +
        '<div class="te-foot">' +
          '<button class="btn" type="button" id="te-save">' + esc(t('te.save')) + '</button>' +
          '<button class="iconbtn" type="button" id="te-export" aria-label="' + esc(t('te.exportHint')) + '" title="' + esc(t('te.exportHint')) + '">' + ico('download') + '</button>' +
          '<button class="iconbtn" type="button" id="te-share" aria-label="' + esc(t('share.copyLink')) + '" title="' + esc(t('share.copyLink')) + '">' + '<svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M6.5 9.5a3 3 0 0 0 4.2 0l2.3-2.3a3 3 0 0 0-4.2-4.2l-.9.9"/><path d="M9.5 6.5a3 3 0 0 0-4.2 0L3 8.8a3 3 0 0 0 4.2 4.2l.9-.9"/></svg>' + '</button>' +
          '<span class="spacer"></span>' +
          '<button class="btn primary" type="button" id="te-publish">' + esc(t('te.publish')) + '</button>' +
        '</div>' +
      '</div>' +
      '<div class="te-main">' +
        '<div class="te-main-head"><h2 id="te-pv-title"></h2><span class="caption">' + esc(t('te.previewLive')) + '</span></div>' +
        previewHtml() +
      '</div>';
    bind();
    renderRows();
    renderImg();
    update();
  }

  function previewHtml() {
    var T = function (k) { return esc(t('te.pv.' + k)); };
    var logo = document.querySelector('.side .brand .logo-mark');
    return '<div class="te-pv" id="te-pv" inert aria-hidden="true">' +
      '<div class="te-pv-side">' +
        '<div class="te-pv-brand">' + (logo ? logo.outerHTML : '') + '<span>Hearth</span></div>' +
        '<div class="te-pv-nav"><span>' + T('overview') + '</span><span class="grp">' + T('apps') + '</span>' +
          '<span class="on">' + T('containers') + '</span><span>' + T('store') + '</span><span>' + T('images') + '</span>' +
          '<span class="grp">' + T('network') + '</span><span>' + T('proxy') + '</span><span>' + T('firewall') + '</span></div>' +
      '</div>' +
      '<div class="te-pv-body">' +
        '<div class="te-pv-head"><div><div class="te-pv-title">' + T('containers') + '</div><div class="te-pv-sub">' + T('sub') + '</div></div>' +
          '<div class="te-pv-actions"><span class="btn">' + T('import') + '</span><span class="btn primary">' + T('new') + '</span></div></div>' +
        '<div class="te-pv-sys"><div><div class="k">CPU</div><div class="v">2 %</div></div><div><div class="k">' + T('ram') + '</div><div class="v">1,3 GB</div></div><div><div class="k">' + T('temp') + '</div><div class="v">52 °C</div></div></div>' +
        '<table class="t"><thead><tr><th>' + T('name') + '</th><th>' + T('status') + '</th><th>' + T('ports') + '</th></tr></thead><tbody>' +
          '<tr><td><div class="name-main"><span class="title">jellyfin</span> <span class="status upd"><span class="dot"></span>' + T('update') + '</span><div class="sub mono">linuxserver/jellyfin</div></div></td><td><span class="status ok"><span class="dot"></span>' + T('running') + '</span></td><td class="mono">8096</td></tr>' +
          '<tr><td><span class="title">immich</span></td><td><span class="status warn"><span class="dot"></span>' + T('loop') + '</span></td><td class="mono">2283</td></tr>' +
          '<tr><td><span class="title">photos.example.org</span></td><td><span class="status err"><span class="dot"></span>' + T('certMissing') + '</span></td><td><span class="te-pv-link">' + T('retry') + '</span></td></tr>' +
        '</tbody></table>' +
        '<div class="te-pv-row2"><div class="note warn"><span class="note-text">' + T('vpnMissing') + '</span></div>' +
          '<div class="te-pv-sw"><span>WebSockets</span><label class="switch"><input type="checkbox" checked tabindex="-1"><span></span></label></div></div>' +
        '<div class="te-pv-dlg"><div class="h">' + T('dlgTitle') + '</div><div class="b">' + T('dlgText') + '</div>' +
          '<div class="f"><span class="btn sm">' + esc(t('modal.cancel')) + '</span><span class="btn sm danger">' + T('shutdown') + '</span></div></div>' +
      '</div>' +
    '</div>';
  }

  function rowHtml(n) {
    var v = n === 'backdrop' ? C.backdropHex(st.modes[st.mode][n]) : st.modes[st.mode][n];
    var id = 'te-c-' + n;
    return '<div class="te-row" data-tok="' + n + '">' +
      '<input type="color" class="te-swatch" id="' + id + '" value="' + esc(v) + '" aria-label="' + esc(tokLabel(n)) + '">' +
      '<label class="te-row-main" for="' + id + '"><span class="te-row-label">' + esc(tokLabel(n)) + '</span><span class="te-row-tok">--' + n + '</span></label>' +
      '<input class="input te-hex" type="text" spellcheck="false" autocomplete="off" maxlength="7" value="' + esc(v) + '" aria-label="' + esc(t('te.hexFor', { name: tokLabel(n) })) + '">' +
      '<span class="te-ct none" role="note"></span>' +
    '</div>';
  }

  // Vorschläge aus dem Bild: je Farbe „Akzent“ und „Grund“ (aktueller Modus)
  function renderImg(thumb) {
    var box = document.getElementById('te-img-out');
    if (!box) return;
    var list = st.img || [];
    if (!list.length) { box.innerHTML = ''; box.hidden = true; return; }
    box.hidden = false;
    box.innerHTML = (thumb ? '<img class="te-img-thumb" src="' + esc(thumb) + '" alt="">' : '') +
      '<div class="te-img-list">' + list.map(function (hex) {
        return '<div class="te-sug"><span class="te-sug-sw" style="background:' + esc(hex) + '" aria-hidden="true"></span>' +
          '<span class="mono te-sug-hex">' + esc(hex) + '</span>' +
          '<button class="btn sm" type="button" data-img="accent" data-hex="' + esc(hex) + '" aria-label="' + esc(t('te.img.asAccentAria', { hex: hex })) + '">' + esc(t('te.img.asAccent')) + '</button>' +
          '<button class="btn sm ghost" type="button" data-img="bg" data-hex="' + esc(hex) + '" aria-label="' + esc(t('te.img.asBgAria', { hex: hex })) + '">' + esc(t('te.img.asBg')) + '</button></div>';
      }).join('') + '</div>';
  }

  function renderRows() {
    var box = document.getElementById('te-rows');
    if (st.simple) box.innerHTML = C.SIMPLE.map(rowHtml).join('');
    else box.innerHTML = GROUPS.map(function (g) {
      return '<div class="te-group">' + esc(t('te.grp.' + g[0])) + '</div>' + g[1].map(rowHtml).join('');
    }).join('');
    document.getElementById('te-simple-hint').hidden = !st.simple;
  }

  // ── Werte ändern ───────────────────────────────────────────────────────
  function setColor(n, hex) {
    var m = st.modes[st.mode];
    m[n] = n === 'backdrop' ? C.backdropFrom(hex, st.mode) : hex;
    if (st.simple && C.SIMPLE.indexOf(n) >= 0) st.modes[st.mode] = C.deriveSimple(m, st.mode);
    touch();
  }
  function touch() { st.dirty = true; st.saved = false; persist(); update(); }

  function bind() {
    var root = document.getElementById('te');
    document.getElementById('te-back').addEventListener('click', function () {
      if (st.from === 'hub') { showView('community'); return; }
      showView('settings');
      if (typeof openSettingsCat === 'function') openSettingsCat('appearance');
    });
    document.getElementById('te-name').addEventListener('input', function (e) { st.name = e.target.value; touch(); });
    document.getElementById('te-base').addEventListener('change', function (e) {
      var b = bases.find(function (x) { return x.id === e.target.value; });
      if (!b) return;
      st.baseId = b.id;
      st.modes = clone(b.modes);
      if (b.name && /^own-|^custom$/.test(b.id)) st.name = b.name;
      touch(); renderRows(); update();
    });
    document.getElementById('te-tabs').addEventListener('click', function (e) {
      var b = e.target.closest('[data-mode]');
      if (!b) return;
      st.mode = b.getAttribute('data-mode'); persist(); renderRows(); update();
    });
    document.getElementById('te-tabs').addEventListener('keydown', function (e) {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      st.mode = st.mode === 'dark' ? 'light' : 'dark'; persist(); renderRows(); update();
      document.querySelector('#te-tabs [aria-selected="true"]').focus();
    });
    document.getElementById('te-derive').addEventListener('click', function () {
      var other = st.mode === 'dark' ? 'light' : 'dark';
      st.modes[other] = C.deriveOther(st.modes[st.mode], other);
      st.mode = other;
      toast(t(other === 'light' ? 'te.derivedLight' : 'te.derivedDark'));
      touch(); renderRows(); update();
    });
    document.getElementById('te-detail').addEventListener('click', function (e) {
      var b = e.target.closest('[data-simple]');
      if (!b) return;
      st.simple = b.getAttribute('data-simple') === '1'; persist(); renderRows(); update();
    });
    var rows = document.getElementById('te-rows');
    rows.addEventListener('input', function (e) {
      var row = e.target.closest('.te-row');
      if (!row) return;
      if (e.target.classList.contains('te-swatch')) setColor(row.getAttribute('data-tok'), e.target.value);
      else if (e.target.classList.contains('te-hex')) {
        var v = C.normHex(e.target.value);
        e.target.setAttribute('aria-invalid', v || e.target.value.length < 4 ? 'false' : 'true');
        if (v && e.target.value.replace('#', '').length === 6) setColor(row.getAttribute('data-tok'), v);
      }
    });
    rows.addEventListener('change', function (e) {
      if (!e.target.classList.contains('te-hex')) return;
      var row = e.target.closest('.te-row');
      var v = C.normHex(e.target.value);
      if (v) setColor(row.getAttribute('data-tok'), v);
      e.target.setAttribute('aria-invalid', 'false');
      update();
    });
    document.getElementById('te-issues').addEventListener('click', function (e) {
      var b = e.target.closest('[data-fix]');
      if (!b) return;
      var fg = b.getAttribute('data-fix');
      if (fg === '*') st.modes[st.mode] = C.fixAll(st.modes[st.mode], st.mode);
      else st.modes[st.mode][fg] = C.fixToken(st.modes[st.mode], st.mode, fg);
      touch();
      var next = document.querySelector('#te-issues [data-fix]');
      if (next) next.focus();
    });
    root.querySelector('.te-mswitch').addEventListener('click', function (e) {
      var b = e.target.closest('[data-pane]');
      if (!b) return;
      st.pane = b.getAttribute('data-pane'); persist();
      root.setAttribute('data-pane', st.pane); update();
    });
    document.getElementById('te-save').addEventListener('click', save);
    document.getElementById('te-export').addEventListener('click', function () { exportJson(); });
    document.getElementById('te-share').addEventListener('click', function () {
      if (allOk() && window.hearthShareTheme) window.hearthShareTheme(currentTheme());
    });
    var file = document.getElementById('te-img-file');
    document.getElementById('te-img-pick').addEventListener('click', function () { file.click(); });
    file.addEventListener('change', async function () {
      var f = file.files && file.files[0];
      file.value = '';
      if (!f) return;
      try {
        var r = await window.hearthImagePalette(f);
        if (!r.colors.length) throw new Error(t('te.img.none'));
        st.img = r.colors; persist();
        renderImg(r.thumb);
        document.getElementById('te-img-live').textContent = t('te.img.found', { n: r.colors.length });
      } catch (e) { toast(e.message, 'error'); }
    });
    document.getElementById('te-img-out').addEventListener('click', function (e) {
      var b = e.target.closest('[data-img]');
      if (!b) return;
      var tok = b.getAttribute('data-img'), hex = b.getAttribute('data-hex');
      setColor(tok, hex);
      if (!st.simple) renderRows();
      update();
      var n = problems(st.mode).length;
      document.getElementById('te-img-live').textContent = t(tok === 'accent' ? 'te.img.setAccent' : 'te.img.setBg', { hex: hex, mode: modeLabel(st.mode) }) +
        ' ' + (n ? t(n === 1 ? 'te.problems1' : 'te.problemsN', { n: n }) : t('te.noProblems'));
    });
    document.getElementById('te-publish').addEventListener('click', function () {
      if (!allOk()) return;
      if (typeof window.openThemePublish === 'function') window.openThemePublish(currentTheme());
    });
  }

  // Alles, was sich bei einer Farbe ändert, ohne die Zeilen neu zu bauen
  // (ein offener Farbwähler bleibt offen).
  function update() {
    var m = st.modes[st.mode];
    var pv = document.getElementById('te-pv');
    if (!pv) return;
    C.TOKENS.forEach(function (n) { pv.style.setProperty('--' + n, m[n]); });
    pv.setAttribute('data-mode', st.mode);
    document.getElementById('te-pv-title').textContent = t('te.preview', { mode: modeLabel(st.mode) });

    // Zeilen
    document.querySelectorAll('#te-rows .te-row').forEach(function (row) {
      var n = row.getAttribute('data-tok');
      var v = n === 'backdrop' ? C.backdropHex(m[n]) : m[n];
      var sw = row.querySelector('.te-swatch'), hx = row.querySelector('.te-hex'), ct = row.querySelector('.te-ct');
      if (sw.value !== v) sw.value = v;
      if (document.activeElement !== hx && hx.value !== v) hx.value = v;
      var w = C.worstFor(m, st.mode, n);
      if (!w) { ct.className = 'te-ct none'; ct.textContent = ''; ct.removeAttribute('title'); return; }
      ct.className = 'te-ct ' + (w.ok ? 'good' : 'bad');
      ct.textContent = C.fmtRatio(w.ratio) + ':1';
      ct.title = t('te.ctTitle', { bg: tokLabel(w.bg), need: String(w.need).replace('.', ',') });
      ct.setAttribute('aria-label', ct.textContent + ', ' + ct.title);
    });

    // Modus-Tabs mit Fehlerzähler
    var nDark = problems('dark').length, nLight = problems('light').length;
    document.getElementById('te-tabs').innerHTML = [['dark', nDark], ['light', nLight]].map(function (x) {
      var sel = x[0] === st.mode;
      return '<button type="button" role="tab" data-mode="' + x[0] + '" aria-selected="' + sel + '" tabindex="' + (sel ? 0 : -1) + '">' +
        esc(modeLabel(x[0])) + ' <span class="te-badge ' + (x[1] ? 'bad' : 'good') + '" aria-label="' + esc(x[1] ? t(x[1] === 1 ? 'te.problems1' : 'te.problemsN', { n: x[1] }) : t('te.noProblems')) + '">' + (x[1] ? x[1] : '✓') + '</span></button>';
    }).join('');
    document.getElementById('te-derive').textContent = t(st.mode === 'dark' ? 'te.deriveLight' : 'te.deriveDark');
    document.querySelectorAll('#te-detail [data-simple]').forEach(function (b) { b.setAttribute('aria-pressed', String((b.getAttribute('data-simple') === '1') === st.simple)); });
    document.querySelectorAll('.te-mswitch [data-pane]').forEach(function (b) { b.setAttribute('aria-pressed', String(b.getAttribute('data-pane') === (st.pane || 'colors'))); });

    // Prüfliste (aktueller Modus)
    var list = problems(st.mode);
    var total = nDark + nLight;
    var sum = document.getElementById('te-sum');
    sum.className = 'te-sum ' + (total ? 'bad' : 'good');
    sum.textContent = total ? t(total === 1 ? 'te.problems1' : 'te.problemsN', { n: total }) : t('te.ready');
    var box = document.getElementById('te-issues');
    if (!list.length) {
      box.innerHTML = '<div class="note"><span class="note-text">' + esc(t(total ? 'te.modeOk' : 'te.allOk')) + '</span></div>';
    } else {
      box.innerHTML = list.map(function (p) {
        return '<div class="te-issue"><span>' + esc(t('te.issue', { fg: tokLabel(p.fg), bg: tokLabel(p.bg), ratio: C.fmtRatio(p.ratio), need: String(p.need).replace('.', ',') })) + '</span>' +
          '<button class="btn sm" type="button" data-fix="' + p.fg + '">' + esc(t('te.fix')) + '</button></div>';
      }).join('') + (list.length > 1 ? '<button class="btn sm ghost" type="button" data-fix="*" style="align-self:flex-start">' + esc(t('te.fixAll')) + '</button>' : '');
    }

    // Fuß
    var ok = allOk();
    var save = document.getElementById('te-save'), pub = document.getElementById('te-publish');
    save.disabled = !ok;
    save.title = ok ? '' : t('te.saveBlocked');
    pub.disabled = !ok;
    pub.title = ok ? '' : t('te.publishBlocked');
    var share = document.getElementById('te-share');
    share.disabled = !ok;
    share.title = ok ? t('share.copyLink') : t('share.notReady');
    document.getElementById('te-state').textContent = st.saved ? t('te.saved') : st.dirty ? t('te.unsaved') : '';
  }

  // ── Speichern, Export ──────────────────────────────────────────────────
  async function save() {
    if (!allOk()) return;
    var theme = currentTheme();
    var btn = document.getElementById('te-save');
    btn.disabled = true;
    try {
      await api('POST', '/api/theme', { id: theme.id, name: theme.name, modes: theme.modes, own: true });
      st.saved = true; st.dirty = false; st.baseId = theme.id; persist();
      if (typeof _reloadThemeCss === 'function') await _reloadThemeCss();
      toast(t('te.savedToast', { name: theme.name }));
      await loadBases();
      var sel = document.getElementById('te-base');
      if (sel) sel.innerHTML = bases.map(function (b) { return '<option value="' + esc(b.id) + '"' + (b.id === st.baseId ? ' selected' : '') + '>' + esc(b.label) + '</option>'; }).join('');
    } catch (e) { toast(e.message, 'error'); }
    update();
  }

  // .json wie im Community-Katalog (id, name, author, description, modes)
  function exportJson(theme, info) {
    if (!theme || theme instanceof Event) theme = currentTheme();
    info = info || {};
    var out = { id: theme.id, name: theme.name, author: info.author || '', description: info.description || '', modes: theme.modes };
    var blob = new Blob([JSON.stringify(out, null, 2) + '\n'], { type: 'application/json' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = theme.id.replace(/^own-/, '') + '.theme.json';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
  }

  // Für Veröffentlichen und Tests
  window.hearthThemeEditor = { state: function () { return st; }, theme: currentTheme, allOk: function () { return !!st && allOk(); }, exportJson: exportJson };
})();
