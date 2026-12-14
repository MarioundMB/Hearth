/* Hearth – Themes ohne GitHub teilen und ausprobieren

   Teilen per Link: Das Theme steht kompakt im Fragment (/admin#theme=1.…).
   Das Fragment schickt der Browser nie an den Server, es landet also in
   keinem Log. Beim Öffnen prüft dieses Skript den Link (gleiche Prüfung wie
   der Server, lib/theme-core.js) und zeigt eine Vorschau mit „Übernehmen“
   und „Verwerfen“. Ungültige oder veränderte Links werden abgelehnt.

   Ausprobieren: Ein Theme liegt 60 Sekunden auf dem ganzen Panel, mit
   Countdown, „Behalten“ und „Zurück“; ohne Klick geht es von selbst zurück.
   Nur im Browser, der Server merkt davon nichts.

   Farben aus Bild: liest ein Bild lokal (Canvas, kein Upload) und schlägt
   3–5 Farben vor. */
(function () {
  'use strict';
  var C = window.HearthThemeCore;
  var TRY_SECONDS = 60;

  // ── Link im Fragment auffangen ─────────────────────────────────────────
  // Sofort beim Laden, noch vor dem Router in admin.js: Das Fragment kommt
  // aus der Adresszeile (und damit aus dem Verlauf), die Ansicht bleibt die
  // Übersicht.
  var pending = null;
  function grab() {
    if (location.hash.indexOf('#theme=') !== 0) return false;
    pending = location.hash;
    history.replaceState(null, '', location.pathname + location.search);
    return true;
  }
  grab();
  window.addEventListener('hashchange', function () { if (grab()) openLink(); });
  window.addEventListener('load', function () { if (pending) setTimeout(openLink, 0); });

  function isAdmin() { return typeof _currentRole === 'undefined' || _currentRole === null || _currentRole === 'admin'; }

  function half(theme, mode) {
    var m = C.full(theme.modes && theme.modes[mode], mode);
    var vars = ['bg', 'surface', 'border', 'ink', 'accent'].map(function (n) { return '--' + n + ':' + m[n]; }).join(';');
    return '<div class="hub-half" style="' + esc(vars) + '">' +
      '<div class="hub-half-side"><span class="a"></span><span></span><span></span></div>' +
      '<div class="hub-half-card"><span class="l1"></span><span class="l2"></span><span class="btn-a"></span></div></div>';
  }
  window.hearthThemeHalf = half;

  // Dialog einmal anlegen; Inhalt je nach Link
  var dlg = null;
  function dialog() {
    if (dlg) return dlg;
    dlg = document.createElement('div');
    dlg.className = 'modal-backdrop';
    dlg.id = 'modal-theme-link';
    dlg.innerHTML = '<div class="modal tl" role="dialog" aria-modal="true" aria-labelledby="tl-title">' +
      '<div class="modal-head"><h3 id="tl-title"></h3>' +
        '<button class="iconbtn" type="button" data-tl="close">' + ico('x') + '</button></div>' +
      '<div class="modal-body" id="tl-body"></div>' +
      '<div class="modal-foot" id="tl-foot"></div></div>';
    document.body.appendChild(dlg);
    dlg.addEventListener('click', function (e) {
      if (e.target === dlg) return close();
      var b = e.target.closest('[data-tl]');
      if (!b) return;
      var a = b.getAttribute('data-tl');
      if (a === 'close' || a === 'discard') close();
      else if (a === 'apply') apply(b);
    });
    dlg.addEventListener('keydown', function (e) { if (e.key === 'Escape') { e.stopPropagation(); close(); } });
    return dlg;
  }
  var linkTheme = null;
  function close() {
    linkTheme = null;
    if (dlg) dlg.classList.remove('open');
  }

  function openLink() {
    var hash = pending;
    pending = null;
    if (!hash) return;
    var r = C.parseShare(hash);
    var d = dialog();
    d.querySelector('[data-tl="close"]').setAttribute('aria-label', t('misc.close'));
    var title = d.querySelector('#tl-title'), body = d.querySelector('#tl-body'), foot = d.querySelector('#tl-foot');
    if (r.error) {
      linkTheme = null;
      title.textContent = t('share.badTitle');
      body.innerHTML = '<div class="note danger"><span class="note-text">' +
        esc(t(r.error === 'version' ? 'share.badVersion' : r.error === 'invalid' ? 'share.badInvalid' : 'share.badFormat')) + '</span></div>' +
        (r.errors && r.errors.length ? '<ul class="tl-errors">' + r.errors.slice(0, 4).map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul>' : '');
      foot.innerHTML = '<button class="btn" type="button" data-tl="close">' + esc(t('misc.close')) + '</button>';
    } else {
      linkTheme = r.theme;
      title.textContent = t('share.title');
      var admin = isAdmin();
      body.innerHTML =
        '<div class="tl-card"><div class="hub-split" aria-hidden="true">' + half(r.theme, 'dark') + half(r.theme, 'light') + '</div>' +
          '<div class="tl-card-foot"><div class="tl-name">' + esc(r.theme.name) + '</div>' +
          '<div class="caption">' + esc(t('share.modes')) + '</div></div></div>' +
        '<ul class="tl-checks">' +
          '<li><span class="status ok"><span class="dot"></span>' + esc(t('share.checkDark')) + '</span></li>' +
          '<li><span class="status ok"><span class="dot"></span>' + esc(t('share.checkLight')) + '</span></li>' +
        '</ul>' +
        '<p class="caption">' + esc(t(admin ? 'share.applyHint' : 'share.adminOnly')) + '</p>';
      foot.innerHTML =
        '<button class="btn ghost" type="button" data-tl="discard">' + esc(t('share.discard')) + '</button>' +
        '<button class="btn primary" type="button" data-tl="apply"' + (admin ? '' : ' disabled') + '>' + esc(t('share.apply')) + '</button>';
    }
    d.classList.add('open');
    var focus = d.querySelector('[data-tl="apply"]:not([disabled])') || d.querySelector('#tl-foot [data-tl]');
    if (focus) focus.focus();
  }

  // Eigene Themes mit gleicher ID nicht überschreiben
  async function uniqueId(theme) {
    var own = await api('GET', '/api/themes/own').catch(function () { return []; });
    var same = own.find(function (x) { return x.id === theme.id; });
    if (!same || JSON.stringify(C.buildTheme(same.name, same.modes).modes) === JSON.stringify(C.buildTheme(theme.name, theme.modes).modes)) return theme.id;
    var ids = own.map(function (x) { return x.id; });
    for (var i = 2; i < 100; i++) {
      var id = theme.id.slice(0, 38) + '-' + i;
      if (ids.indexOf(id) < 0) return id;
    }
    return theme.id;
  }

  async function apply(btn) {
    if (!linkTheme) return;
    var theme = linkTheme;
    btn.disabled = true;
    try {
      var id = await uniqueId(theme);
      await api('POST', '/api/theme', { id: id, name: theme.name, modes: theme.modes, own: true });
      if (typeof _reloadThemeCss === 'function') await _reloadThemeCss();
      toast(t('share.applied', { name: theme.name }));
      close();
      if (typeof loadThemeStatus === 'function') loadThemeStatus();
      if (window.hubRefreshThemes) window.hubRefreshThemes();
    } catch (e) {
      toast(e.message, 'error');
      btn.disabled = false;
    }
  }

  // ── Link erzeugen ──────────────────────────────────────────────────────
  function shareUrl(theme) {
    var h = C.shareHash(theme);
    return h ? location.origin + '/admin' + h : null;
  }
  window.hearthShareUrl = shareUrl;
  window.hearthShareTheme = async function (theme) {
    var url = shareUrl(theme);
    if (!url) { toast(t('share.notReady'), 'error'); return false; }
    try {
      await navigator.clipboard.writeText(url);
      toast(t('share.copied'));
      return true;
    } catch (e) {
      // Ohne Zwischenablage-API (z. B. ohne HTTPS): altes execCommand, sonst
      // den Link zum Markieren zeigen
      var ta = document.createElement('textarea');
      ta.value = url; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (_) { /* nicht unterstützt */ }
      ta.remove();
      if (ok) { toast(t('share.copied')); return true; }
      window.prompt(t('share.copyManual'), url);
      return false;
    }
  };

  // ── Ausprobieren (60 Sekunden) ─────────────────────────────────────────
  var trial = null;   // { theme, left, timer, bar, prevFocus }
  function trialCss(theme) {
    // Höhere Spezifität als das gespeicherte Theme (#custom-theme)
    return C.themeToCss(theme).replace(/:root\[data-mode=/g, 'html:root[data-mode=');
  }
  function fmtLeft(s) { return String(Math.max(0, s)); }

  window.hearthTryTheme = function (theme, opts) {
    if (!theme || C.validate(theme).length) { toast(t('share.notReady'), 'error'); return; }
    opts = opts || {};
    endTrial(true);
    var style = document.createElement('style');
    style.id = 'theme-try';
    style.textContent = trialCss(theme);
    document.head.appendChild(style);
    var bar = document.createElement('div');
    bar.className = 'try-bar';
    bar.setAttribute('role', 'region');
    bar.setAttribute('aria-label', t('try.region'));
    var admin = isAdmin();
    bar.innerHTML =
      '<div class="try-main"><div class="try-title">' + esc(t('try.title', { name: theme.name })) + '</div>' +
        '<div class="caption" id="try-sub">' + esc(t('try.sub')) + '</div></div>' +
      '<div class="try-count" aria-hidden="true"><svg viewBox="0 0 36 36" class="try-ring"><circle cx="18" cy="18" r="15.5" class="bg"/><circle cx="18" cy="18" r="15.5" class="fg" id="try-ring"/></svg><span id="try-left">' + fmtLeft(TRY_SECONDS) + '</span></div>' +
      '<span class="sr-only" id="try-live" aria-live="polite"></span>' +
      '<div class="try-btns">' +
        '<button class="btn sm" type="button" data-try="back">' + esc(t('try.back')) + '</button>' +
        (admin ? '<button class="btn sm primary" type="button" data-try="keep">' + esc(t('try.keep')) + '</button>' : '') +
      '</div>';
    document.body.appendChild(bar);
    trial = { theme: theme, left: TRY_SECONDS, bar: bar, style: style, prevFocus: document.activeElement, onKeep: opts.onKeep };
    bar.addEventListener('click', function (e) {
      var b = e.target.closest('[data-try]');
      if (!b) return;
      if (b.getAttribute('data-try') === 'back') { endTrial(false); toast(t('try.reverted')); }
      else keep(b);
    });
    document.getElementById('try-live').textContent = t('try.live', { name: theme.name, n: TRY_SECONDS });
    tick();
    trial.timer = setInterval(tick, 1000);
    var first = bar.querySelector('[data-try="keep"]') || bar.querySelector('[data-try="back"]');
    if (first) first.focus();
  };

  function tick() {
    if (!trial) return;
    var left = trial.left;
    document.getElementById('try-left').textContent = fmtLeft(left);
    var ring = document.getElementById('try-ring');
    if (ring) ring.style.strokeDashoffset = String(97.4 * (1 - left / TRY_SECONDS));
    if (left === 10) document.getElementById('try-live').textContent = t('try.live10');
    if (left <= 0) { endTrial(false); toast(t('try.expired')); return; }
    trial.left--;
  }

  function endTrial(silent) {
    if (!trial) return;
    clearInterval(trial.timer);
    trial.style.remove();
    trial.bar.remove();
    var f = trial.prevFocus;
    trial = null;
    if (!silent && f && document.contains(f) && typeof f.focus === 'function') f.focus();
  }
  window.hearthEndTrial = endTrial;

  async function keep(btn) {
    if (!trial) return;
    var theme = trial.theme;
    btn.disabled = true;
    clearInterval(trial.timer);
    try {
      await api('POST', '/api/theme', { id: theme.id, name: theme.name, modes: theme.modes });
      if (typeof _reloadThemeCss === 'function') await _reloadThemeCss();
      var cb = trial.onKeep;
      endTrial(false);
      toast(t('community.themeAppliedToast', { name: theme.name }));
      if (typeof loadThemeStatus === 'function') loadThemeStatus();
      if (cb) cb();
    } catch (e) {
      toast(e.message, 'error');
      btn.disabled = false;
      trial.timer = setInterval(tick, 1000);
    }
  }

  // ── Farben aus einem Bild ──────────────────────────────────────────────
  // Nur im Browser: Bild verkleinert auf ein Canvas zeichnen, Pixel zählen.
  window.hearthImagePalette = function (file) {
    return new Promise(function (resolve, reject) {
      if (!file || !/^image\//.test(file.type)) { reject(new Error(t('te.img.notImage'))); return; }
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () {
        try {
          var max = 96, w = img.naturalWidth, h = img.naturalHeight;
          var s = Math.min(1, max / Math.max(w, h));
          var cw = Math.max(1, Math.round(w * s)), ch = Math.max(1, Math.round(h * s));
          var cv = document.createElement('canvas');
          cv.width = cw; cv.height = ch;
          var ctx = cv.getContext('2d', { willReadFrequently: true });
          ctx.drawImage(img, 0, 0, cw, ch);
          resolve({ colors: C.palette(ctx.getImageData(0, 0, cw, ch).data, 5), thumb: cv.toDataURL('image/png') });
        } catch (e) { reject(new Error(t('te.img.failed'))); }
        finally { URL.revokeObjectURL(url); }
      };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error(t('te.img.failed'))); };
      img.src = url;
    });
  };
})();
