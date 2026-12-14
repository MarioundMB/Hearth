/* Hearth – Benachrichtigungen aufs Handy und an den PC (Einstellungen ›
   Benachrichtigungen), dazu der Service Worker, der Installationshinweis
   am Handy und die Sprungziele aus einer Benachrichtigung (?go=…).

   Push braucht HTTPS mit gültigem Zertifikat. Fehlt das, bleibt der Knopf
   sichtbar und der Grund steht daneben. Die Erlaubnis fragt Hearth erst
   nach einem Tippen auf „Einschalten“ ab. */
(function () {
  'use strict';
  var LEVELS = ['quiet', 'normal', 'important', 'critical'];
  var EVENTS = ['container', 'updates', 'updateDone', 'cert', 'resources', 'login', 'vpn', 'backup'];
  var ID_KEY = 'hearth-push-id';
  var HINT_KEY = 'hearth-install-hint';
  var view = null;
  var swReg = null, swError = null;
  var installEvt = null;

  function $(id) { return document.getElementById(id); }
  function standalone() { return matchMedia('(display-mode: standalone)').matches || navigator.standalone === true; }
  function ios() { return /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1); }
  function phone() { return matchMedia('(max-width: 1023px)').matches && matchMedia('(pointer: coarse)').matches; }
  function myId() { try { return localStorage.getItem(ID_KEY); } catch (e) { return null; } }
  function setMyId(v) { try { if (v) localStorage.setItem(ID_KEY, v); else localStorage.removeItem(ID_KEY); } catch (e) { /* privat */ } }
  function b64ToBytes(s) {
    var b = s.replace(/-/g, '+').replace(/_/g, '/');
    while (b.length % 4) b += '=';
    var raw = atob(b), out = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  }
  function date(iso) { return iso ? new Date(iso).toLocaleDateString(undefined, { day: '2-digit', month: '2-digit', year: 'numeric' }) : ''; }
  function sw(on, label, attrs) {
    return '<label class="switch"><input type="checkbox"' + (on ? ' checked' : '') + ' aria-label="' + esc(label) + '" ' + (attrs || '') + '><span></span></label>';
  }

  // ── Service Worker: Offline-Seite und Push ─────────────────────────────
  if ('serviceWorker' in navigator && window.isSecureContext) {
    navigator.serviceWorker.register('/sw.js').then(function (r) { swReg = r; }, function (e) { swError = e; });
  }
  window.addEventListener('beforeinstallprompt', function (e) { e.preventDefault(); installEvt = e; });

  // Warum Push hier nicht geht (oder null)
  function blocker() {
    if (!window.isSecureContext) return t('nf.why.http', { origin: location.origin });
    if (swError) return t('nf.why.cert');
    if (!('serviceWorker' in navigator)) return t('nf.why.noSw');
    if (!('PushManager' in window) || !('Notification' in window)) return ios() && !standalone() ? t('nf.why.iosInstall') : t('nf.why.noPush');
    if (Notification.permission === 'denied') return t('nf.why.denied');
    if (view && !view.pushKey) return t('nf.why.noKey');
    return null;
  }

  async function ready() {
    if (swReg) return navigator.serviceWorker.ready;
    swReg = await navigator.serviceWorker.register('/sw.js');
    return navigator.serviceWorker.ready;
  }

  async function enable(btn) {
    var why = blocker();
    if (why) { toast(why, 'error'); return; }
    btn.disabled = true;
    try {
      var perm = await Notification.requestPermission();
      if (perm !== 'granted') { toast(t(perm === 'denied' ? 'nf.why.denied' : 'nf.notAllowed'), 'error'); return; }
      var reg = await ready();
      var old = await reg.pushManager.getSubscription();
      if (old) await old.unsubscribe().catch(function () {});
      var sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(view.pushKey) });
      var r = await api('POST', '/api/push/subscriptions', { subscription: sub.toJSON(), kind: standalone() ? 'app' : 'browser' });
      setMyId(r.id);
      view = r.view;
      render();
      toast(t('nf.enabled'));
    } catch (e) {
      toast(e.message || t('nf.enableFailed'), 'error');
    } finally { btn.disabled = false; }
  }

  async function disableHere(id) {
    try {
      if (swReg || ('serviceWorker' in navigator && window.isSecureContext)) {
        var reg = await navigator.serviceWorker.getRegistration();
        var sub = reg && await reg.pushManager.getSubscription();
        if (sub) await sub.unsubscribe();
      }
    } catch (e) { /* trotzdem entfernen */ }
    view = await api('DELETE', '/api/push/subscriptions/' + encodeURIComponent(id));
    if (id === myId()) setMyId(null);
    render();
  }

  // ── Laden und Zeichnen ─────────────────────────────────────────────────
  window.loadNotifyChannels = async function () {
    var root = $('nf-root');
    if (!root) return;
    if (!view) root.innerHTML = hearthLoading();
    try { view = await api('GET', '/api/notify'); }
    catch (e) { root.innerHTML = '<div class="note danger"><span class="note-text">' + esc(e.message) + '</span></div>'; return; }
    render();
  };

  function deviceRow(d) {
    var here = d.id === myId();
    var kind = t(d.kind === 'app' ? 'nf.kindApp' : 'nf.kindBrowser');
    var sub = kind + ' · ' + t('nf.since', { date: date(d.createdAt) }) + (d.lastOkAt ? ' · ' + t('nf.lastOk', { when: relTime(Date.parse(d.lastOkAt)) }) : '');
    var id = esc(d.id);
    return '<div class="s-row nf-dev">' +
      '<div class="s-row-l"><span class="s-icon">' + ico(d.kind === 'app' ? 'wifi' : 'server', 'icon icon-md') + '</span>' +
        '<div class="nf-dev-main"><div class="s-label">' + esc(d.name) + (here ? ' <span class="badge">' + esc(t('nf.thisDevice')) + '</span>' : '') + '</div>' +
        '<div class="caption">' + esc(sub) + '</div></div></div>' +
      '<div class="nf-btns">' +
        '<button class="btn sm" type="button" data-nf-test-dev="' + id + '">' + esc(t('nf.sendTest')) + '</button>' +
        '<button class="iconbtn" type="button" data-nf-rename="' + id + '" aria-label="' + esc(t('nf.rename') + ': ' + d.name) + '" title="' + esc(t('nf.rename')) + '">' + ico('pencil') + '</button>' +
        '<button class="btn sm ghost danger" type="button" data-nf-remove="' + id + '" aria-label="' + esc(t('nf.remove') + ': ' + d.name) + '">' + esc(t('nf.remove')) + '</button>' +
      '</div></div>';
  }

  function chStatus(ch) {
    var c = (view.channels || {})[ch] || {};
    if (c.lastError && (!c.lastOk || c.lastErrorAt > c.lastOk)) return '<div class="nf-ch-state err" role="status">' + esc(t('nf.chError', { when: relTime(c.lastErrorAt), error: c.lastError })) + '</div>';
    if (c.lastOk) return '<div class="nf-ch-state ok" role="status">' + esc(t('nf.chOk', { when: relTime(c.lastOk) })) + '</div>';
    return '';
  }
  function savedPh(set, hint) { return set ? t('nf.savedHint', { hint: hint }) : ''; }

  function channelBlock(ch) {
    var s = view.settings[ch];
    var title = { ntfy: 'ntfy', telegram: 'Telegram', webhook: 'Webhook' }[ch];
    var fields = '';
    if (ch === 'ntfy') {
      fields = '<label class="field"><span class="field-label">' + esc(t('nf.ntfyUrl')) + '</span><input class="input mono" type="url" id="nf-ntfy-url" autocomplete="off" spellcheck="false" placeholder="' + esc(savedPh(s.urlSet, s.urlHint) || 'https://ntfy.sh/mein-thema') + '"></label>' +
        '<label class="field"><span class="field-label">' + esc(t('nf.ntfyToken')) + '</span><input class="input mono" type="password" id="nf-ntfy-token" autocomplete="off" placeholder="' + esc(savedPh(s.tokenSet, s.tokenHint) || 'tk_…') + '"></label>';
    } else if (ch === 'telegram') {
      fields = '<label class="field"><span class="field-label">' + esc(t('nf.tgToken')) + '</span><input class="input mono" type="password" id="nf-telegram-token" autocomplete="off" placeholder="' + esc(savedPh(s.tokenSet, s.tokenHint) || '123456789:AA…') + '"></label>' +
        '<label class="field"><span class="field-label">' + esc(t('nf.tgChat')) + '</span><span class="nf-inline"><input class="input mono" id="nf-telegram-chat" autocomplete="off" value="' + esc(s.chatId || '') + '" placeholder="123456789">' +
          '<button class="btn sm" type="button" data-nf-findchat' + (s.tokenSet ? '' : ' disabled') + '>' + esc(t('nf.tgFind')) + '</button></span></label>' +
        '<p class="caption">' + esc(t('nf.tgHelp')) + '</p>';
    } else {
      fields = '<label class="field"><span class="field-label">' + esc(t('nf.webhookUrl')) + '</span><input class="input mono" type="url" id="nf-webhook-url" autocomplete="off" spellcheck="false" placeholder="' + esc(savedPh(s.urlSet, s.urlHint) || 'https://…') + '"></label>';
    }
    var ready = ch === 'ntfy' ? s.urlSet : ch === 'telegram' ? s.tokenSet && !!s.chatId : s.urlSet;
    return '<div class="nf-ch" data-ch="' + ch + '">' +
      '<div class="nf-ch-head"><div class="nf-ch-title"><div class="s-label">' + esc(title) + '</div><div class="caption">' + esc(t('nf.' + ch + 'Sub')) + '</div></div>' +
        sw(s.on, title, 'data-nf-chon="' + ch + '"' + (ready ? '' : ' disabled')) + '</div>' +
      '<div class="nf-ch-body">' + fields +
        '<div class="nf-btns"><button class="btn sm" type="button" data-nf-chsave="' + ch + '">' + esc(t('settings.save')) + '</button>' +
          '<button class="btn sm ghost" type="button" data-nf-chtest="' + ch + '"' + (ready ? '' : ' disabled') + '>' + esc(t('nf.sendTest')) + '</button>' +
          ((ch !== 'telegram' && s.urlSet) || (ch === 'telegram' && s.tokenSet) ? '<button class="btn sm ghost danger" type="button" data-nf-chclear="' + ch + '">' + esc(t('nf.clear')) + '</button>' : '') +
        '</div>' + chStatus(ch) + '</div></div>';
  }

  function render() {
    var root = $('nf-root');
    if (!root || !view) return;
    var why = blocker();
    var mine = view.devices.find(function (d) { return d.id === myId(); });
    var st = view.settings;
    var levelSel = function (ev) {
      return '<select class="input nf-level" data-nf-level="' + ev + '" aria-label="' + esc(t('nf.levelOf', { name: t('nf.ev.' + ev) })) + '">' +
        LEVELS.map(function (l) { return '<option value="' + l + '"' + (st.events[ev].level === l ? ' selected' : '') + '>' + esc(t('nf.level.' + l)) + '</option>'; }).join('') + '</select>';
    };
    var wd = view.watchdog || {};
    var wdState = !st.watchdog.url ? '' : wd.lastError && (!wd.lastOk || wd.lastErrorAt > wd.lastOk)
      ? '<span class="nf-ch-state err">' + esc(t('nf.wdError', { error: wd.lastError })) + '</span>'
      : wd.lastOk ? '<span class="nf-ch-state ok">' + esc(t('nf.wdOk', { when: relTime(wd.lastOk) })) + '</span>' : '<span class="caption">' + esc(t('nf.wdWaiting')) + '</span>';

    root.innerHTML =
      // Geräte
      '<div class="nf-h"><h3>' + esc(t('nf.devices')) + '</h3><span class="nf-count">' + view.devices.length + '</span></div>' +
      '<div class="s-group">' + view.devices.map(deviceRow).join('') +
        '<div class="s-row nf-add">' +
          '<div class="s-row-l"><span class="s-icon">' + ico('plus', 'icon icon-md') + '</span><div class="nf-dev-main">' +
            '<div class="s-label">' + esc(t(mine ? 'nf.hereOn' : 'nf.addHere')) + '</div>' +
            '<div class="caption nf-wrap">' + esc(mine ? t('nf.hereOnSub') : t(phone() && !standalone() ? 'nf.addHereSubPhone' : 'nf.addHereSub')) + '</div></div></div>' +
          (mine
            ? '<button class="btn sm ghost" type="button" data-nf-off="' + esc(mine.id) + '">' + esc(t('nf.turnOff')) + '</button>'
            : '<button class="btn sm primary" type="button" data-nf-on' + (why ? ' aria-describedby="nf-why"' : '') + '>' + esc(t('nf.turnOn')) + '</button>') +
        '</div>' +
        (why && !mine ? '<div class="note warn nf-why" id="nf-why"><span class="note-text">' + esc(why) + '</span></div>' : '') +
      '</div>' +
      // Weitere Wege
      '<div class="nf-h"><h3>' + esc(t('nf.more')) + '</h3><span class="caption">' + esc(t('nf.moreSub')) + '</span></div>' +
      '<div class="s-group nf-chs">' + ['ntfy', 'telegram', 'webhook'].map(channelBlock).join('') + '</div>' +
      // Worüber
      '<div class="nf-h"><h3>' + esc(t('nf.what')) + '</h3></div>' +
      '<div class="s-group">' + EVENTS.map(function (ev) {
        var sub = t('nf.evSub.' + ev);
        return '<div class="s-row nf-ev"><div class="s-row-l"><div class="nf-dev-main"><div class="s-label nf-wrap">' + esc(t('nf.ev.' + ev)) + '</div>' +
          (sub && sub !== 'nf.evSub.' + ev ? '<div class="caption nf-wrap">' + esc(sub) + '</div>' : '') + '</div></div>' +
          '<div class="nf-ev-ctl">' + levelSel(ev) + sw(st.events[ev].on, t('nf.ev.' + ev), 'data-nf-evon="' + ev + '"') + '</div></div>';
      }).join('') + '</div>' +
      // Ruhezeiten
      '<div class="nf-h"><h3>' + esc(t('nf.quiet')) + '</h3></div>' +
      '<div class="s-group">' +
        '<div class="s-row nf-ev"><div class="s-row-l"><div class="nf-dev-main"><div class="s-label">' + esc(t('nf.quietOn')) + '</div><div class="caption nf-wrap">' + esc(t('nf.quietSub')) + '</div></div></div>' +
          '<div class="nf-ev-ctl"><input class="input nf-time" type="time" id="nf-q-from" value="' + esc(st.quiet.from) + '" aria-label="' + esc(t('nf.from')) + '"><span class="caption">' + esc(t('nf.until')) + '</span>' +
          '<input class="input nf-time" type="time" id="nf-q-to" value="' + esc(st.quiet.to) + '" aria-label="' + esc(t('nf.to')) + '">' + sw(st.quiet.on, t('nf.quietOn'), 'id="nf-q-on"') + '</div></div>' +
        '<div class="s-row"><label class="nf-check"><input type="checkbox" id="nf-q-urgent"' + (st.quiet.urgentThrough ? ' checked' : '') + '> ' + esc(t('nf.urgentThrough')) + '</label></div>' +
        (view.held ? '<div class="s-row"><span class="caption">' + esc(t(view.held === 1 ? 'nf.held1' : 'nf.heldN', { n: view.held })) + '</span></div>' : '') +
      '</div>' +
      // Wächter
      '<div class="nf-h"><h3>' + esc(t('nf.watchdog')) + '</h3><span class="caption">' + esc(t('nf.watchdogSub')) + '</span></div>' +
      '<div class="s-group"><div class="nf-wd">' +
        '<p class="caption nf-wrap">' + esc(t('nf.watchdogText')) + '</p>' +
        '<div class="nf-inline"><label class="sr-only" for="nf-wd-url">' + esc(t('nf.watchdogUrl')) + '</label><input class="input mono" type="url" id="nf-wd-url" autocomplete="off" spellcheck="false" placeholder="https://hc-ping.com/…" value="' + esc(st.watchdog.url || '') + '">' +
          '<button class="btn sm" type="button" data-nf-wdsave>' + esc(t('settings.save')) + '</button></div>' +
        '<div aria-live="polite">' + wdState + '</div>' +
      '</div></div>';
  }

  async function put(patch, okText) {
    try {
      view = await api('PUT', '/api/notify', patch);
      render();
      if (okText) toast(okText);
      return true;
    } catch (e) { toast(e.message, 'error'); return false; }
  }

  document.addEventListener('click', async function (e) {
    var root = $('nf-root');
    if (!root || !root.contains(e.target)) return;
    var b = e.target.closest('button');
    if (!b) return;
    if (b.hasAttribute('data-nf-on')) return enable(b);
    if (b.hasAttribute('data-nf-off')) return disableHere(b.getAttribute('data-nf-off')).then(function () { toast(t('nf.disabled')); }, function (er) { toast(er.message, 'error'); });
    var id;
    if ((id = b.getAttribute('data-nf-test-dev'))) {
      b.disabled = true;
      try { var r = await api('POST', '/api/push/subscriptions/' + encodeURIComponent(id) + '/test', {}); view = r.view; toast(t('nf.testSent')); }
      catch (er) { toast(er.message, 'error'); view = null; window.loadNotifyChannels(); }
      finally { b.disabled = false; }
      return;
    }
    if ((id = b.getAttribute('data-nf-rename'))) {
      var d = view.devices.find(function (x) { return x.id === id; });
      var name = window.prompt(t('nf.renamePrompt'), d ? d.name : '');
      if (!name || !name.trim()) return;
      try { view = await api('PATCH', '/api/push/subscriptions/' + encodeURIComponent(id), { name: name.trim() }); render(); } catch (er) { toast(er.message, 'error'); }
      return;
    }
    if ((id = b.getAttribute('data-nf-remove'))) {
      var dev = view.devices.find(function (x) { return x.id === id; });
      var ok = await hearthConfirm({ title: t('nf.removeTitle', { name: dev ? dev.name : '' }), text: t('nf.removeText'), confirm: t('nf.remove') });
      if (!ok) return;
      try { await disableHere(id); } catch (er) { toast(er.message, 'error'); }
      return;
    }
    var ch;
    if ((ch = b.getAttribute('data-nf-chsave'))) {
      var patch = {};
      if (ch === 'ntfy') patch.ntfy = { url: $('nf-ntfy-url').value.trim(), token: $('nf-ntfy-token').value.trim() };
      if (ch === 'telegram') patch.telegram = { token: $('nf-telegram-token').value.trim(), chatId: $('nf-telegram-chat').value.trim() };
      if (ch === 'webhook') patch.webhook = { url: $('nf-webhook-url').value.trim() };
      var wasReady = false;
      var s = view.settings[ch];
      wasReady = ch === 'telegram' ? s.tokenSet && !!s.chatId : s.urlSet;
      if (await put(patch, t('toast.settingsSaved'))) {
        var n = view.settings[ch];
        var nowReady = ch === 'telegram' ? n.tokenSet && !!n.chatId : n.urlSet;
        if (!wasReady && nowReady && !n.on) await put((function () { var p = {}; p[ch] = { on: true }; return p; })());
      }
      return;
    }
    if ((ch = b.getAttribute('data-nf-chtest'))) {
      b.disabled = true;
      try { await api('POST', '/api/notify/test', { channel: ch }); toast(t('nf.testSent')); }
      catch (er) { toast(er.message, 'error'); }
      finally { b.disabled = false; window.loadNotifyChannels(); }
      return;
    }
    if ((ch = b.getAttribute('data-nf-chclear'))) {
      var c = {}; c[ch] = ch === 'telegram' ? { token: null, chatId: '' } : ch === 'ntfy' ? { url: null, token: null } : { url: null };
      if (await hearthConfirm({ title: t('nf.clearTitle', { name: ch === 'ntfy' ? 'ntfy' : ch === 'telegram' ? 'Telegram' : 'Webhook' }), text: t('nf.clearText'), confirm: t('nf.clear') })) await put(c, t('toast.settingsSaved'));
      return;
    }
    if (b.hasAttribute('data-nf-findchat')) {
      b.disabled = true;
      try { var f = await api('POST', '/api/notify/telegram/find-chat', {}); view = f.view; render(); toast(t('nf.tgFound', { name: f.name || f.chatId })); }
      catch (er) { toast(er.message, 'error'); }
      finally { b.disabled = false; }
      return;
    }
    if (b.hasAttribute('data-nf-wdsave')) { await put({ watchdog: { url: $('nf-wd-url').value.trim() } }, t('toast.settingsSaved')); }
  });

  document.addEventListener('change', function (e) {
    var root = $('nf-root');
    if (!root || !root.contains(e.target)) return;
    var el = e.target, v;
    if ((v = el.getAttribute('data-nf-level'))) { var p = { events: {} }; p.events[v] = { level: el.value }; put(p); }
    else if ((v = el.getAttribute('data-nf-evon'))) { var q = { events: {} }; q.events[v] = { on: el.checked }; put(q); }
    else if ((v = el.getAttribute('data-nf-chon'))) { var r = {}; r[v] = { on: el.checked }; put(r); }
    else if (el.id === 'nf-q-on') put({ quiet: { on: el.checked } });
    else if (el.id === 'nf-q-urgent') put({ quiet: { urgentThrough: el.checked } });
    else if (el.id === 'nf-q-from' || el.id === 'nf-q-to') { if (el.value) put({ quiet: el.id === 'nf-q-from' ? { from: el.value } : { to: el.value } }); }
  });

  // ── Installationshinweis (einmal, am Handy im Browser) ─────────────────
  function installHint() {
    var done = null;
    try { done = localStorage.getItem(HINT_KEY); } catch (e) { return; }
    if (done || standalone() || !phone()) return;
    var steps = ios()
      ? [['nf.inst.ios1', 'nf.inst.ios1Sub'], ['nf.inst.ios2', 'nf.inst.ios2Sub'], ['nf.inst.ios3', 'nf.inst.ios3Sub']]
      : [['nf.inst.and1', 'nf.inst.and1Sub'], ['nf.inst.and2', 'nf.inst.and2Sub'], ['nf.inst.ios3', 'nf.inst.ios3Sub']];
    var bd = document.createElement('div');
    bd.className = 'modal-backdrop open';
    bd.id = 'modal-install';
    bd.innerHTML = '<div class="modal inst" role="dialog" aria-modal="true" aria-labelledby="inst-title">' +
      '<div class="modal-head inst-head"><img src="/icons/icon-192.png" alt="" width="44" height="44"><div><h3 id="inst-title">' + esc(t('nf.inst.title')) + '</h3><div class="caption">' + esc(t('nf.inst.sub')) + '</div></div></div>' +
      '<div class="modal-body"><ol class="inst-steps">' + steps.map(function (s, i) {
        return '<li><span class="inst-n" aria-hidden="true">' + (i + 1) + '</span><div><div class="s-label">' + esc(t(s[0])) + '</div><div class="caption">' + esc(t(s[1])) + '</div></div></li>';
      }).join('') + '</ol></div>' +
      '<div class="modal-foot"><button class="btn ghost" type="button" data-inst="later">' + esc(t('nf.inst.later')) + '</button>' +
        (installEvt && !ios() ? '<button class="btn primary" type="button" data-inst="install">' + esc(t('nf.inst.install')) + '</button>' : '<button class="btn primary" type="button" data-inst="ok">' + esc(t('nf.inst.ok')) + '</button>') +
      '</div></div>';
    document.body.appendChild(bd);
    var close = function () { try { localStorage.setItem(HINT_KEY, new Date().toISOString()); } catch (e) { /* */ } bd.remove(); };
    bd.addEventListener('click', async function (e) {
      if (e.target === bd) return close();
      var b = e.target.closest('[data-inst]');
      if (!b) return;
      if (b.getAttribute('data-inst') === 'install' && installEvt) { installEvt.prompt(); try { await installEvt.userChoice; } catch (er) { /* */ } installEvt = null; }
      close();
    });
    bd.addEventListener('keydown', function (e) { if (e.key === 'Escape') close(); });
    var f = bd.querySelector('.modal-foot .primary');
    if (f) f.focus();
  }

  // ── Sprungziele aus einer Benachrichtigung: /admin?go=…#view ───────────
  async function followGo() {
    var params = new URLSearchParams(location.search);
    var go = params.get('go');
    if (!go) return;
    params.delete('go');
    var q = params.toString();
    history.replaceState(null, '', location.pathname + (q ? '?' + q : '') + location.hash);
    var cat = { updates: 'updates', security: 'security', notifications: 'notifications', backup: 'backup' }[go];
    if (cat) { showView('settings'); if (typeof openSettingsCat === 'function') openSettingsCat(cat); return; }
    var m = /^(logs|container|vpn):(.+)$/.exec(go);
    if (!m) return;
    var name = m[2];
    if (m[1] === 'vpn') {
      showView('vpn');
      // Nur öffnen, wenn es den Client noch gibt; sonst reicht die Liste.
      try { await api('GET', '/api/vpn/peers/' + encodeURIComponent(name)); } catch (e) { return; }
      if (window.openVpnQr) window.openVpnQr(name);
      return;
    }
    showView('containers');
    try {
      var list = await api('GET', '/api/containers');
      var c = (list || []).find(function (x) { return x.name === name; });
      if (!c) return;
      if (m[1] === 'logs' && typeof openLogs === 'function') openLogs(c.id, c.name);
      else if (typeof openContainerDetail === 'function') openContainerDetail(c.id, c.name);
    } catch (e) { /* Liste reicht */ }
  }

  window.addEventListener('load', function () {
    setTimeout(function () { followGo(); }, 300);
    setTimeout(installHint, 1500);
  });
  window.hearthNotify = { blocker: blocker, render: render };
})();
