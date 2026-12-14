/* Hearth – Einstellungen › Backup: Server wählen (Google Drive, iCloud,
   SFTP, WebDAV/Nextcloud, SMB, S3 oder eigene rclone-Konfiguration),
   Zeitplan, was gesichert wird, Verschlüsselung, Sicherungen auf dem Server.

   Geheimnisse (Passwörter, Tokens) kommen nie vom Server zurück, nur ob
   sie gesetzt sind. Ein leeres Feld behält das gespeicherte. */
(function () {
  'use strict';
  var TYPES = ['drive', 'icloud', 'sftp', 'webdav', 'smb', 's3', 'rclone'];
  // Felder je Art: [Name, Art des Eingabefelds, geheim?]
  var FIELDS = {
    drive: [['token', 'textarea', true]],
    icloud: [['appleId', 'email'], ['password', 'password', true]],
    sftp: [['host', 'text'], ['port', 'number'], ['user', 'text'], ['password', 'password', true], ['keyPem', 'textarea', true]],
    webdav: [['url', 'url'], ['vendor', 'vendor'], ['user', 'text'], ['password', 'password', true]],
    smb: [['host', 'text'], ['port', 'number'], ['user', 'text'], ['password', 'password', true], ['domain', 'text']],
    s3: [['provider', 'provider'], ['endpoint', 'text'], ['region', 'text'], ['accessKeyId', 'text'], ['secretAccessKey', 'password', true]],
    rclone: [['remote', 'text'], ['conf', 'textarea', true]],
  };
  var WIDE = { token: 1, keyPem: 1, conf: 1, url: 1 };
  var PROVIDERS = ['AWS', 'Cloudflare', 'Minio', 'Wasabi', 'Other'];
  var VENDORS = ['nextcloud', 'owncloud', 'other'];
  var DAYS = [1, 2, 3, 4, 5, 6, 0];
  var view = null, draft = null, poll = null, icloudCode = false, listOpen = false;

  function $(id) { return document.getElementById(id); }
  function sw(on, label, attrs) {
    return '<label class="switch"><input type="checkbox"' + (on ? ' checked' : '') + ' aria-label="' + esc(label) + '" ' + (attrs || '') + '><span></span></label>';
  }
  function pad(n) { return String(n).padStart(2, '0'); }
  // In der Zeitzone des Servers, wie der Zeitplan selbst.
  function when(iso) {
    if (!iso) return '';
    var o = { weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' };
    try { return new Date(iso).toLocaleString(undefined, Object.assign({ timeZone: view.timezone }, o)); }
    catch (e) { return new Date(iso).toLocaleString(undefined, o); }
  }
  function dayName(d) {
    // 2024-01-07 war ein Sonntag
    return new Date(Date.UTC(2024, 0, 7 + d)).toLocaleDateString(undefined, { weekday: 'short', timeZone: 'UTC' });
  }

  function fromView(v) {
    var tg = v.target || {};
    var f = {};
    Object.keys(tg).forEach(function (k) { if (k !== 'type' && k !== 'path' && k !== 'loginAt') f[k] = tg[k]; });
    return {
      type: tg.type || '', path: tg.path || '', fields: f, secrets: {},
      hearth: v.include.hearth, paths: v.include.paths.slice(),
      schedule: Object.assign({}, v.schedule, { days: v.schedule.days.slice() }),
      keep: v.keep, passphrase: '',
    };
  }

  // Was im Formular steht, in den Entwurf übernehmen (vor jedem Neuzeichnen).
  function collect() {
    var root = $('bk-root');
    if (!root || !draft) return;
    var ty = $('bk-type');
    if (ty) draft.type = ty.value;
    root.querySelectorAll('[data-bk-field]').forEach(function (el) {
      var k = el.getAttribute('data-bk-field');
      if (el.hasAttribute('data-bk-secret')) draft.secrets[k] = el.value; else draft.fields[k] = el.value.trim();
    });
    if ($('bk-path')) draft.path = $('bk-path').value.trim();
    if ($('bk-hearth')) draft.hearth = $('bk-hearth').checked;
    if ($('bk-time') && /^\d{2}:\d{2}$/.test($('bk-time').value)) {
      draft.schedule.hour = parseInt($('bk-time').value.slice(0, 2), 10);
      draft.schedule.minute = parseInt($('bk-time').value.slice(3), 10);
    }
    if ($('bk-day')) draft.schedule.day = parseInt($('bk-day').value, 10) || 1;
    if ($('bk-keep')) draft.keep = parseInt($('bk-keep').value, 10) || 7;
    if ($('bk-pass')) draft.passphrase = $('bk-pass').value;
  }

  window.loadBackupSettings = async function () {
    var root = $('bk-root');
    if (!root) return;
    if (!view) root.innerHTML = hearthLoading();
    try { view = await api('GET', '/api/backup'); }
    catch (e) { root.innerHTML = '<div class="note danger"><span class="note-text">' + esc(e.message) + '</span></div>'; return; }
    draft = fromView(view);
    render();
    watch();
  };

  function watch() {
    clearInterval(poll);
    poll = null;
    if (!view || !view.running) return;
    poll = setInterval(async function () {
      if (!$('bk-root') || $('s-cat-backup').style.display === 'none') { clearInterval(poll); poll = null; return; }
      try {
        var v = await api('GET', '/api/backup');
        var wasRunning = view.running;
        view = Object.assign(view, { running: v.running, last: v.last, nextRun: v.nextRun });
        if (wasRunning && !v.running) { collect(); render(); clearInterval(poll); poll = null; if (listOpen) loadList(); }
      } catch (e) { /* nächster Versuch */ }
    }, 3000);
  }

  function fieldHtml(type, spec) {
    var k = spec[0], kind = spec[1], secret = !!spec[2];
    var id = 'bk-f-' + k;
    var label = t('bk.f.' + k);
    var isSet = secret && view.target.type === type && view.set[k];
    var ph = isSet ? t('bk.savedKeep') : (t('bk.ph.' + k) !== 'bk.ph.' + k ? t('bk.ph.' + k) : '');
    var val = secret ? (draft.secrets[k] || '') : (draft.fields[k] || '');
    var attrs = ' id="' + id + '" data-bk-field="' + k + '"' + (secret ? ' data-bk-secret' : '') + ' autocomplete="off" spellcheck="false"';
    var input;
    if (kind === 'textarea') {
      input = '<textarea class="input mono bk-ta"' + attrs + ' rows="4" placeholder="' + esc(ph) + '">' + esc(val) + '</textarea>';
    } else if (kind === 'vendor' || kind === 'provider') {
      var opts = kind === 'vendor' ? VENDORS : PROVIDERS;
      var cur = val || (kind === 'vendor' ? 'nextcloud' : 'AWS');
      input = '<select class="input"' + attrs + '>' + opts.map(function (o) {
        return '<option value="' + o + '"' + (o === cur ? ' selected' : '') + '>' + esc(t('bk.opt.' + o) !== 'bk.opt.' + o ? t('bk.opt.' + o) : o) + '</option>';
      }).join('') + '</select>';
    } else {
      var type2 = kind === 'number' ? 'text" inputmode="numeric' : kind;
      input = '<input class="input' + (k === 'host' || k === 'url' || k === 'endpoint' || k === 'accessKeyId' || k === 'remote' ? ' mono' : '') + '" type="' + type2 + '"' + attrs + ' value="' + esc(val) + '" placeholder="' + esc(ph) + '">';
    }
    var hint = t('bk.hint.' + type + '.' + k);
    return '<label class="field' + (WIDE[k] ? ' bk-wide' : '') + '"><span class="field-label">' + esc(label) + (isSet ? ' <span class="badge">' + esc(t('bk.saved')) + '</span>' : '') + '</span>' + input +
      (hint !== 'bk.hint.' + type + '.' + k ? '<span class="field-hint">' + esc(hint) + '</span>' : '') + '</label>';
  }

  function stateHtml() {
    var l = view.last;
    var icon = 'clock', label = t('bk.never'), sub = '', cls = '';
    if (view.running) { icon = 'rotate'; label = t('bk.running'); }
    else if (l && l.ok) { icon = 'check-circle'; label = t('bk.lastOk', { when: relTime(Date.parse(l.at)) }); sub = l.file + ' · ' + fmtBytes(l.size || 0); cls = 'ok'; }
    else if (l && !l.ok) { icon = 'alert'; label = t('bk.lastFail', { when: relTime(Date.parse(l.at)) }); sub = l.error || ''; cls = 'err'; }
    var next = !view.configured ? t('bk.notReady') : !view.passphraseSet ? t('bk.needPass') : !view.enabled ? t('bk.autoOff') : view.nextRun ? t('bk.next', { when: when(view.nextRun) }) : '';
    var canRun = view.available && view.configured && view.passphraseSet && !view.running;
    return '<div class="s-row bk-state">' +
      '<div class="s-row-l"><span class="s-icon bk-ico ' + cls + '">' + ico(icon, 'icon icon-md') + '</span>' +
        '<div class="nf-dev-main"><div class="s-label nf-wrap">' + esc(label) + '</div>' +
        (sub ? '<div class="caption nf-wrap bk-sub ' + cls + '">' + esc(sub) + '</div>' : '') +
        '<div class="caption nf-wrap">' + esc(next) + '</div></div></div>' +
      '<div class="nf-btns">' +
        (view.running ? '<button class="btn sm ghost" type="button" data-bk-tasks>' + esc(t('bk.showTask')) + '</button>' : '') +
        '<button class="btn sm primary" type="button" data-bk-run' + (canRun ? '' : ' disabled') + '>' + esc(t('bk.runNow')) + '</button>' +
      '</div></div>' +
      '<div class="s-row"><div class="s-row-l"><div class="nf-dev-main"><div class="s-label">' + esc(t('bk.auto')) + '</div><div class="caption nf-wrap">' + esc(t('bk.autoSub')) + '</div></div></div>' +
        sw(view.enabled, t('bk.auto'), 'data-bk-enabled' + (view.configured && view.passphraseSet ? '' : ' disabled')) + '</div>';
  }

  function icloudHtml() {
    if (draft.type !== 'icloud' || view.target.type !== 'icloud') return '';
    var on = !!view.target.loginAt;
    return '<div class="bk-wide bk-icloud">' +
      '<div class="nf-ch-state ' + (on ? 'ok' : 'err') + '" role="status">' + esc(on ? t('bk.icloudOn', { when: relTime(Date.parse(view.target.loginAt)) }) : t('bk.icloudOff')) + '</div>' +
      (icloudCode
        ? '<div class="nf-inline"><label class="sr-only" for="bk-code">' + esc(t('bk.code')) + '</label><input class="input mono bk-code" id="bk-code" inputmode="numeric" autocomplete="one-time-code" maxlength="7" placeholder="123456">' +
          '<button class="btn sm primary" type="button" data-bk-icloud-code>' + esc(t('bk.codeConfirm')) + '</button></div><span class="caption">' + esc(t('bk.codeSub')) + '</span>'
        : '<div class="nf-btns"><button class="btn sm' + (on ? ' ghost' : ' primary') + '" type="button" data-bk-icloud>' + esc(t(on ? 'bk.icloudAgain' : 'bk.icloudLogin')) + '</button></div>') +
      '</div>';
  }

  function render() {
    var root = $('bk-root');
    if (!root || !view) return;
    var s = draft.schedule;
    var ty = draft.type;
    var typeHelp = ty ? t('bk.help.' + ty) : t('bk.help.none');
    var dirty = ty && ty !== view.target.type;

    root.innerHTML =
      (view.available ? '' : '<div class="note warn"><span class="note-text">' + esc(t('bk.noRclone')) + '</span></div>') +
      // Stand
      '<div class="s-group">' + stateHtml() + '</div>' +

      // Server
      '<div class="nf-h"><h3>' + esc(t('bk.server')) + '</h3></div>' +
      '<div class="s-group bk-box">' +
        '<label class="field"><span class="field-label">' + esc(t('bk.type')) + '</span><select class="input" id="bk-type">' +
          '<option value="">' + esc(t('bk.type.none')) + '</option>' +
          TYPES.map(function (x) { return '<option value="' + x + '"' + (x === ty ? ' selected' : '') + '>' + esc(t('bk.type.' + x)) + '</option>'; }).join('') +
        '</select></label>' +
        '<p class="caption nf-wrap bk-help">' + esc(typeHelp) + '</p>' +
        (ty ? '<div class="bk-grid">' + FIELDS[ty].map(function (f) { return fieldHtml(ty, f); }).join('') +
          '<label class="field bk-wide"><span class="field-label">' + esc(t('bk.path')) + '</span><input class="input mono" id="bk-path" autocomplete="off" spellcheck="false" value="' + esc(draft.path) + '" placeholder="' + esc(t(ty === 's3' ? 'bk.ph.pathS3' : ty === 'smb' ? 'bk.ph.pathSmb' : 'bk.ph.path')) + '">' +
            '<span class="field-hint">' + esc(t(ty === 's3' ? 'bk.hint.pathS3' : ty === 'smb' ? 'bk.hint.pathSmb' : 'bk.hint.path')) + '</span></label>' +
          icloudHtml() + '</div>' : '') +
        (ty && !dirty ? '<div class="nf-btns bk-row"><button class="btn sm" type="button" data-bk-test' + (view.configured ? '' : ' disabled') + '>' + esc(t('bk.test')) + '</button><span class="caption" id="bk-test-state" aria-live="polite"></span></div>' : '') +
        (dirty ? '<p class="caption bk-row">' + esc(t('bk.saveFirst')) + '</p>' : '') +
      '</div>' +

      // Was
      '<div class="nf-h"><h3>' + esc(t('bk.what')) + '</h3></div>' +
      '<div class="s-group bk-box">' +
        '<label class="nf-check"><input type="checkbox" id="bk-hearth"' + (draft.hearth ? ' checked' : '') + '> ' + esc(t('bk.hearth')) + '</label>' +
        '<p class="caption nf-wrap bk-indent">' + esc(t('bk.hearthSub')) + '</p>' +
        '<div class="field-label bk-gap">' + esc(t('bk.folders')) + '</div>' +
        (draft.paths.length ? '<ul class="bk-paths">' + draft.paths.map(function (p, i) {
          return '<li><span class="mono">' + esc(p) + '</span><button class="iconbtn" type="button" data-bk-rm="' + i + '" aria-label="' + esc(t('bk.removeFolder', { path: p })) + '" title="' + esc(t('bk.removeFolder', { path: p })) + '">' + ico('x') + '</button></li>';
        }).join('') + '</ul>' : '<p class="caption">' + esc(t('bk.noFolders')) + '</p>') +
        '<div class="nf-inline bk-add"><label class="sr-only" for="bk-add">' + esc(t('bk.addFolder')) + '</label><input class="input mono" id="bk-add" list="bk-dirs" autocomplete="off" spellcheck="false" placeholder="/appdata">' +
          '<button class="btn sm" type="button" data-bk-add>' + esc(t('bk.addFolder')) + '</button></div>' +
        '<datalist id="bk-dirs"></datalist>' +
        '<p class="caption nf-wrap">' + esc(t('bk.foldersSub', { root: view.filesRoot })) + '</p>' +
      '</div>' +

      // Wann
      '<div class="nf-h"><h3>' + esc(t('bk.when')) + '</h3></div>' +
      '<div class="s-group bk-box">' +
        '<div class="seg" role="group" aria-label="' + esc(t('bk.when')) + '">' + ['daily', 'weekly', 'monthly'].map(function (m) {
          return '<button type="button" data-bk-mode="' + m + '" aria-pressed="' + (s.mode === m) + '">' + esc(t('bk.mode.' + m)) + '</button>';
        }).join('') + '</div>' +
        (s.mode === 'weekly' ? '<div class="bk-days" role="group" aria-label="' + esc(t('bk.days')) + '">' + DAYS.map(function (d) {
          return '<button class="chip" type="button" data-bk-wd="' + d + '" aria-pressed="' + (s.days.indexOf(d) >= 0) + '"><span class="dot"></span>' + esc(dayName(d)) + '</button>';
        }).join('') + '</div>' : '') +
        '<div class="bk-when">' +
          (s.mode === 'monthly' ? '<label class="field"><span class="field-label">' + esc(t('bk.dayOfMonth')) + '</span><input class="input" type="number" id="bk-day" min="1" max="31" value="' + s.day + '"></label>' : '') +
          '<label class="field"><span class="field-label">' + esc(t('bk.time')) + '</span><input class="input nf-time" type="time" id="bk-time" value="' + pad(s.hour) + ':' + pad(s.minute) + '"></label>' +
          '<label class="field"><span class="field-label">' + esc(t('bk.keep')) + '</span><input class="input" type="number" id="bk-keep" min="1" max="365" value="' + draft.keep + '"></label>' +
        '</div>' +
        '<p class="caption nf-wrap">' + esc(t('bk.whenSub', { tz: view.timezone })) + (s.mode === 'monthly' && s.day > 28 ? ' ' + esc(t('bk.shortMonths')) : '') + '</p>' +
      '</div>' +

      // Verschlüsselung
      '<div class="nf-h"><h3>' + esc(t('bk.crypt')) + '</h3></div>' +
      '<div class="s-group bk-box">' +
        '<label class="field"><span class="field-label">' + esc(t('bk.passphrase')) + (view.passphraseSet ? ' <span class="badge">' + esc(t('bk.saved')) + '</span>' : '') + '</span>' +
          '<input class="input" type="password" id="bk-pass" autocomplete="new-password" minlength="8" value="' + esc(draft.passphrase) + '" placeholder="' + esc(view.passphraseSet ? t('bk.savedKeep') : t('bk.ph.passphrase')) + '"></label>' +
        '<p class="caption nf-wrap">' + esc(t('bk.passphraseSub')) + '</p>' +
        '<details class="bk-how"><summary>' + esc(t('bk.howOpen')) + '</summary>' +
          '<p class="caption nf-wrap">' + esc(t('bk.howOpenSub')) + '</p>' +
          '<pre class="mono bk-pre">openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -md sha256 \\\n  -in hearth-backup-….tar.gz.enc | tar xz</pre></details>' +
      '</div>' +

      '<div class="bk-save"><button class="btn primary" type="button" data-bk-save>' + esc(t('settings.save')) + '</button></div>' +

      // Auf dem Server
      '<div class="nf-h"><h3>' + esc(t('bk.onServer')) + '</h3>' +
        (view.configured ? '<button class="btn sm ghost" type="button" data-bk-list aria-expanded="' + listOpen + '" aria-controls="bk-list">' + esc(t(listOpen ? 'bk.hide' : 'bk.show')) + '</button>' : '') + '</div>' +
      '<div class="s-group" id="bk-list"' + (listOpen && view.configured ? '' : ' hidden') + '></div>';

    if (listOpen && view.configured) loadList();
  }

  async function loadList() {
    var box = $('bk-list');
    if (!box) return;
    box.innerHTML = hearthLoading();
    try {
      var r = await api('GET', '/api/backup/list');
      box.innerHTML = r.files.length ? r.files.map(function (f) {
        return '<div class="s-row"><div class="s-row-l"><span class="s-icon">' + ico('file-archive', 'icon icon-md') + '</span><div class="nf-dev-main">' +
          '<div class="s-label mono nf-wrap">' + esc(f.name) + '</div><div class="caption">' + esc(fmtBytes(f.size)) + (f.time ? ' · ' + esc(new Date(f.time).toLocaleString()) : '') + '</div></div></div></div>';
      }).join('') : '<div class="s-row"><span class="caption">' + esc(t('bk.noBackups')) + '</span></div>';
    } catch (e) { box.innerHTML = '<div class="s-row"><span class="nf-ch-state err">' + esc(e.message) + '</span></div>'; }
  }

  function payload() {
    collect();
    var body = {
      schedule: draft.schedule, keep: draft.keep,
      include: { hearth: draft.hearth, paths: draft.paths },
    };
    if (draft.passphrase) body.passphrase = draft.passphrase;
    var target = { type: draft.type, path: draft.path, secrets: {} };
    if (draft.type) {
      FIELDS[draft.type].forEach(function (f) {
        if (f[2]) target.secrets[f[0]] = draft.secrets[f[0]] || '';
        else target[f[0]] = f[1] === 'vendor' || f[1] === 'provider' ? (draft.fields[f[0]] || (f[1] === 'vendor' ? 'nextcloud' : 'AWS')) : (draft.fields[f[0]] || '');
      });
    }
    body.target = target;
    return body;
  }

  async function save(btn) {
    var body = payload();
    btn.disabled = true;
    try {
      view = await api('PUT', '/api/backup', body);
      draft = fromView(view);
      icloudCode = false;
      render();
      toast(view.target.type === 'icloud' && !view.target.loginAt ? t('bk.savedIcloud') : t('toast.settingsSaved'));
    } catch (e) { toast(e.message, 'error'); }
    finally { if (btn.isConnected) btn.disabled = false; }
  }

  var dirTimer = null;
  async function suggestDirs(value) {
    var dl = $('bk-dirs');
    if (!dl) return;
    var base = value.lastIndexOf('/') >= 0 ? value.slice(0, value.lastIndexOf('/') + 1) : '/';
    if (!base.startsWith('/')) base = '/' + base;
    if (dl.getAttribute('data-base') === base) return;
    dl.setAttribute('data-base', base);
    try {
      var r = await api('GET', '/api/files?path=' + encodeURIComponent(base));
      dl.innerHTML = (r.items || []).filter(function (i) { return i.isDir; }).slice(0, 200).map(function (i) {
        return '<option value="' + esc(base + i.name) + '">';
      }).join('');
    } catch (e) { dl.innerHTML = ''; }
  }

  document.addEventListener('input', function (e) {
    if (e.target && e.target.id === 'bk-add') {
      clearTimeout(dirTimer);
      var v = e.target.value;
      dirTimer = setTimeout(function () { suggestDirs(v); }, 200);
    }
  });
  document.addEventListener('focusin', function (e) {
    if (e.target && e.target.id === 'bk-add') suggestDirs(e.target.value);
  });
  document.addEventListener('change', async function (e) {
    var root = $('bk-root');
    if (!root || !root.contains(e.target)) return;
    if (e.target.id === 'bk-type') { collect(); render(); var f = root.querySelector('[data-bk-field]'); if (f) f.focus(); return; }
    if (e.target.hasAttribute('data-bk-enabled')) {
      var on = e.target.checked;
      e.target.disabled = true;
      try { view = await api('PUT', '/api/backup', { enabled: on }); collect(); render(); toast(t(on ? 'bk.autoOnToast' : 'bk.autoOffToast')); }
      catch (er) { e.target.checked = !on; e.target.disabled = false; toast(er.message, 'error'); }
    }
  });
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter' || !e.target) return;
    if (e.target.id === 'bk-add') { e.preventDefault(); var b = document.querySelector('[data-bk-add]'); if (b) b.click(); }
    if (e.target.id === 'bk-code') { e.preventDefault(); var c = document.querySelector('[data-bk-icloud-code]'); if (c) c.click(); }
  });

  document.addEventListener('click', async function (e) {
    var root = $('bk-root');
    if (!root || !root.contains(e.target)) return;
    var b = e.target.closest('button');
    if (!b) return;
    var v;
    if ((v = b.getAttribute('data-bk-mode'))) { collect(); draft.schedule.mode = v; render(); var m = root.querySelector('[data-bk-mode="' + v + '"]'); if (m) m.focus(); return; }
    if ((v = b.getAttribute('data-bk-wd')) !== null) {
      collect();
      var d = parseInt(v, 10), i = draft.schedule.days.indexOf(d);
      if (i >= 0) draft.schedule.days.splice(i, 1); else draft.schedule.days.push(d);
      b.setAttribute('aria-pressed', String(i < 0));
      return;
    }
    if ((v = b.getAttribute('data-bk-rm')) !== null) { collect(); draft.paths.splice(parseInt(v, 10), 1); render(); var a = $('bk-add'); if (a) a.focus(); return; }
    if (b.hasAttribute('data-bk-add')) {
      collect();
      var inp = $('bk-add');
      var p = '/' + inp.value.trim().replace(/\\/g, '/').split('/').filter(Boolean).join('/');
      if (p === '/') { toast(t('bk.pickSub'), 'error'); return; }
      if (draft.paths.indexOf(p) < 0) draft.paths.push(p);
      render();
      var a2 = $('bk-add'); if (a2) a2.focus();
      return;
    }
    if (b.hasAttribute('data-bk-save')) return save(b);
    if (b.hasAttribute('data-bk-tasks')) { if (typeof openTasks === 'function') openTasks(); return; }
    if (b.hasAttribute('data-bk-run')) {
      b.disabled = true;
      try {
        await api('POST', '/api/backup/run', {});
        view.running = true;
        collect(); render(); watch();
        toast(t('bk.started'));
      } catch (er) { toast(er.message, 'error'); b.disabled = false; }
      return;
    }
    if (b.hasAttribute('data-bk-test')) {
      var st = $('bk-test-state');
      b.disabled = true;
      if (st) { st.className = 'caption'; st.textContent = t('bk.testing'); }
      try {
        var r = await api('POST', '/api/backup/test', {});
        if (st) { st.className = 'nf-ch-state ok'; st.textContent = t('bk.testOk', { n: r.backups }); }
      } catch (er) {
        if (st) { st.className = 'nf-ch-state err'; st.textContent = er.message; }
      } finally { b.disabled = false; }
      return;
    }
    if (b.hasAttribute('data-bk-list')) { listOpen = !listOpen; collect(); render(); return; }
    if (b.hasAttribute('data-bk-icloud') || b.hasAttribute('data-bk-icloud-code')) {
      var code = b.hasAttribute('data-bk-icloud-code') ? ($('bk-code') || {}).value || '' : '';
      if (b.hasAttribute('data-bk-icloud-code') && !/^\d{6}$/.test(code.replace(/\s/g, ''))) { toast(t('bk.code6'), 'error'); return; }
      b.disabled = true;
      try {
        var res = await api('POST', '/api/backup/icloud', code ? { code: code } : {});
        collect();
        if (res.needCode) { icloudCode = true; render(); var c = $('bk-code'); if (c) c.focus(); toast(t('bk.codeSent')); }
        else { icloudCode = false; view = res.view; render(); toast(t('bk.icloudDone')); }
      } catch (er) { toast(er.message, 'error'); b.disabled = false; }
    }
  });
})();
