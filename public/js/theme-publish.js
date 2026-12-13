/* Hearth – Theme veröffentlichen
   Dialog aus dem Theme-Editor: Vorschau dunkel/hell, bestandene Prüfungen,
   Name, GitHub-Name (optional) und Beschreibung. „Auf GitHub einreichen“
   öffnet das Issue-Formular „community-theme“ mit allen Feldern; ist die
   Adresse zu lang, kommt das CSS in die Zwischenablage. Hearth merkt sich
   die Einreichung (Name, Zeitpunkt; Issue-Nummer, sobald bekannt). */
(function () {
  'use strict';
  var C = window.HearthThemeCore;
  var hubNames = null;

  async function loadHubNames() {
    if (hubNames) return hubNames;
    try { hubNames = (await api('GET', '/api/community/themes')).map(function (x) { return String(x.name || '').toLowerCase(); }); }
    catch (e) { hubNames = []; }
    return hubNames;
  }

  function mini(theme, mode) {
    var m = theme.modes[mode];
    var vars = ['bg', 'surface', 'border', 'ink', 'accent'].map(function (n) { return '--' + n + ':' + m[n]; }).join(';');
    return '<figure class="tp-mini-wrap"><div class="tp-mini" style="' + esc(vars) + '" aria-hidden="true">' +
      '<div class="tp-mini-side"><span class="a"></span><span></span><span></span></div>' +
      '<div class="tp-mini-card"><span class="l1"></span><span class="l2"></span><span class="l3"></span><span class="btn-a"></span></div>' +
      '</div><figcaption>' + esc(t(mode === 'light' ? 'mode.light' : 'mode.dark')) + '</figcaption></figure>';
  }

  function checkItem(ok, text, warn) {
    return '<li class="tp-check ' + (ok ? 'good' : warn ? 'warn' : 'bad') + '">' + ico(ok ? 'check' : 'alert') + '<span>' + esc(text) + '</span></li>';
  }

  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch (e) { /* ohne HTTPS */ }
    try {
      var ta = document.createElement('textarea');
      ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      var ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch (e) { return false; }
  }

  window.openThemePublish = async function (theme) {
    var names = await loadHubNames();
    var prevFocus = document.activeElement;
    var problems = C.problems(theme.modes.dark, 'dark').length + C.problems(theme.modes.light, 'light').length;
    var bd = document.createElement('div');
    bd.className = 'modal-backdrop open';
    bd.innerHTML =
      '<div class="modal tp-dialog" role="dialog" aria-modal="true" aria-labelledby="tp-title">' +
        '<div class="modal-head"><h3 id="tp-title">' + esc(t('tp.title')) + '</h3>' +
          '<button class="iconbtn" type="button" data-tp="close" aria-label="' + esc(t('misc.close')) + '">' + ico('x') + '</button></div>' +
        '<div class="modal-body tp-body">' +
          '<div class="tp-previews">' + mini(theme, 'dark') + mini(theme, 'light') + '</div>' +
          '<ul class="tp-checks" id="tp-checks"></ul>' +
          '<div class="tp-grid2">' +
            '<label class="field"><span class="field-label">' + esc(t('te.name')) + '</span><input class="input" id="tp-name" maxlength="60" required autocomplete="off"></label>' +
            '<label class="field"><span class="field-label">' + esc(t('tp.author')) + '</span><input class="input mono" id="tp-author" maxlength="40" autocomplete="off" spellcheck="false" placeholder="' + esc(t('tp.optional')) + '" aria-describedby="tp-author-err"><span class="field-hint tp-err" id="tp-author-err" hidden>' + esc(t('tp.authorInvalid')) + '</span></label>' +
          '</div>' +
          '<label class="field"><span class="field-label">' + esc(t('tp.description')) + '</span><input class="input" id="tp-desc" maxlength="200" required autocomplete="off" placeholder="' + esc(t('tp.descriptionPh')) + '"></label>' +
          '<div class="note"><span class="note-text">' + esc(t('tp.how')) + '</span></div>' +
          '<div class="note warn" id="tp-long" hidden><span class="note-text" id="tp-long-text"></span></div>' +
          '<textarea class="input mono tp-css" id="tp-css" rows="4" readonly hidden aria-label="CSS"></textarea>' +
        '</div>' +
        '<div class="modal-foot">' +
          '<div class="foot-left"><button class="btn ghost tp-export" type="button" data-tp="export">' + esc(t('tp.export')) + '</button></div>' +
          '<button class="btn" type="button" data-tp="close">' + esc(t('modal.cancel')) + '</button>' +
          '<button class="btn primary" type="button" data-tp="submit" id="tp-submit">' + esc(t('tp.submit')) + '</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(bd);
    var $ = function (id) { return bd.querySelector('#' + id); };
    $('tp-name').value = theme.name;

    var pending = null; // zu lange Adresse: zweiter Klick öffnet GitHub

    function info() {
      return { name: C.cleanName($('tp-name').value), author: $('tp-author').value.trim().replace(/^@/, ''), description: $('tp-desc').value.replace(/\s+/g, ' ').trim() };
    }
    function valid() {
      var i = info();
      var authorOk = !i.author || C.GH_USER_RE.test(i.author);
      $('tp-author').setAttribute('aria-invalid', String(!authorOk));
      $('tp-author-err').hidden = authorOk;
      return !!i.name && !!i.description && authorOk && problems === 0;
    }
    function refresh() {
      var i = info();
      var taken = !!i.name && names.indexOf(i.name.toLowerCase()) >= 0;
      $('tp-checks').innerHTML =
        checkItem(true, t('tp.checkModes')) +
        checkItem(problems === 0, t(problems === 0 ? 'tp.checkContrast' : 'tp.checkContrastBad')) +
        checkItem(true, t('tp.checkColors')) +
        checkItem(!taken, t(taken ? 'tp.checkNameTaken' : 'tp.checkNameFree'), true);
      $('tp-submit').disabled = !valid();
      if (pending) { pending = null; $('tp-long').hidden = true; $('tp-css').hidden = true; $('tp-submit').textContent = t('tp.submit'); }
    }
    ['tp-name', 'tp-author', 'tp-desc'].forEach(function (id) { $(id).addEventListener('input', refresh); });
    refresh();

    function close() {
      document.removeEventListener('keydown', onKey, true);
      bd.remove();
      if (prevFocus && prevFocus.focus) prevFocus.focus();
    }
    function onKey(e) {
      if (e.key === 'Escape') { e.stopPropagation(); close(); return; }
      if (e.key !== 'Tab') return;
      var f = [].filter.call(bd.querySelectorAll('button, input, textarea, [href]'), function (el) { return !el.disabled && !el.hidden && el.offsetParent !== null; });
      if (!f.length) return;
      var first = f[0], last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
    document.addEventListener('keydown', onKey, true);
    bd.addEventListener('click', function (e) { if (e.target === bd) close(); });

    async function record(i) {
      try {
        await api('POST', '/api/themes/submissions', { name: i.name, author: i.author, description: i.description, modes: theme.modes });
        toast(t('tp.submittedToast', { name: i.name }));
      } catch (e) { toast(e.message, 'error'); }
    }

    bd.addEventListener('click', async function (e) {
      var b = e.target.closest('[data-tp]');
      if (!b) return;
      var what = b.getAttribute('data-tp');
      if (what === 'close') return close();
      if (what === 'export') {
        var i0 = info();
        window.hearthThemeEditor.exportJson(C.buildTheme(i0.name || theme.name, theme.modes), i0);
        return;
      }
      if (what !== 'submit' || !valid()) return;
      var i = info();
      if (pending) {
        // zweiter Schritt: CSS liegt in der Zwischenablage
        window.open(pending.url, '_blank', 'noopener');
        await record(i);
        return close();
      }
      var r = C.submitUrl(C.buildTheme(i.name, theme.modes), i);
      if (r.cssInUrl) {
        window.open(r.url, '_blank', 'noopener');
        await record(i);
        return close();
      }
      // Adresse zu lang: CSS kopieren, Hinweis zeigen, dann erst öffnen
      pending = r;
      var copied = await copyText(r.css);
      $('tp-long-text').textContent = t(copied ? 'tp.tooLongCopied' : 'tp.tooLongManual');
      $('tp-long').hidden = false;
      if (!copied) { $('tp-css').value = r.css; $('tp-css').hidden = false; $('tp-css').select(); }
      $('tp-submit').textContent = t('tp.openGithub');
      $('tp-submit').focus();
    });

    setTimeout(function () { $('tp-desc').focus(); }, 0);
  };
})();
