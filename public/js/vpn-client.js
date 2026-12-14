// VPN client dialog (M5): name with pencil (Enter saves, Esc cancels), QR
// code hidden until clicked, address/endpoint/traffic/access/date, .conf
// download and copy, delete and new keys. Uses api, esc, t, toast, relTime,
// fmtBytes, hearthConfirm, openModal/closeModal and loadVpn from admin.js.
(function () {
  'use strict';

  var cur = null;          // { name: dir, label, … } from GET /api/vpn/peers/:name
  var NAME_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
  var $ = function (id) { return document.getElementById(id); };

  function clean(v) { return String(v || '').toLowerCase().replace(/\s+/g, '-'); }

  function otherLabels() {
    var peers = (typeof _vpnLastStatus !== 'undefined' && _vpnLastStatus && _vpnLastStatus.peers) || [];
    return peers.filter(function (p) { return cur && p.name !== cur.name; }).map(function (p) { return p.label || p.name; });
  }

  function nameProblem(v) {
    if (!v) return 'vpn.c.nameRules';
    if (v.length > 32 || !NAME_RE.test(v)) return 'vpn.c.nameBad';
    if (otherLabels().indexOf(v) >= 0) return 'vpn.c.nameTaken';
    return null;
  }

  function setHint() {
    var v = $('vpnc-name').value;
    var p = nameProblem(v);
    var hint = $('vpnc-hint');
    hint.hidden = false;
    hint.textContent = t(p || 'vpn.c.nameOk');
    hint.classList.toggle('bad', !!p && !!v);
    $('vpnc-name').setAttribute('aria-invalid', p && v ? 'true' : 'false');
    $('vpnc-name-save').disabled = !!p || v === (cur && cur.label);
  }

  function startEdit() {
    $('vpnc-view').hidden = true;
    $('vpnc-editrow').hidden = false;
    $('vpnc-saved').textContent = '';
    var input = $('vpnc-name');
    input.value = cur.label;
    setHint();
    input.focus();
    input.select();
  }

  function stopEdit(focusPencil) {
    $('vpnc-view').hidden = false;
    $('vpnc-editrow').hidden = true;
    $('vpnc-hint').hidden = true;
    if (focusPencil) $('vpnc-edit').focus();
  }

  async function saveName() {
    var v = $('vpnc-name').value;
    if (nameProblem(v)) { setHint(); return; }
    if (v === cur.label) { stopEdit(true); return; }
    $('vpnc-name-save').disabled = true;
    try {
      var r = await api('PATCH', '/api/vpn/peers/' + encodeURIComponent(cur.name), { name: v });
      cur.label = r.label;
      renderHead();
      stopEdit(true);
      $('vpnc-saved').textContent = t('vpn.c.saved');
      if (typeof _vpnStaleAt !== 'undefined') _vpnStaleAt = 0;
      if (typeof loadVpn === 'function') loadVpn();
    } catch (e) {
      var hint = $('vpnc-hint');
      hint.hidden = false;
      hint.textContent = e.message;
      hint.classList.add('bad');
      $('vpnc-name-save').disabled = false;
    }
  }

  function lastContact(p) {
    var recent = p.handshake && (Date.now() / 1000 - p.handshake) < 180;
    if (recent) return { cls: 'ok', text: t('vpn.c.connectedSeen', { when: relTime(p.handshake * 1000) }) };
    if (p.handshake) return { cls: p.stale ? 'warn' : 'off', text: t('vpn.c.lastSeen', { when: relTime(p.handshake * 1000) }) };
    return { cls: p.stale ? 'warn' : 'off', text: t('vpn.c.neverSeen') };
  }

  function renderHead() {
    $('vpnc-title').textContent = cur.label;
    var lc = lastContact(cur);
    $('vpnc-state').innerHTML = '<span class="status ' + lc.cls + '"><span class="dot"></span>' + esc(lc.text) + '</span>' +
      (cur.stale ? '<span class="vpnc-stale">' + esc(t('vpn.c.stale')) + '</span>' : '');
    var dl = $('vpn-qr-download');
    dl.href = '/api/vpn/peers/' + encodeURIComponent(cur.name) + '/conf';
    dl.setAttribute('download', cur.label + '.conf');
    document.querySelector('#modal-vpn-qr .vpnc').setAttribute('aria-label', t('vpn.c.dialog', { name: cur.label }));
  }

  function accessText(p) {
    if (p.access === 'all') return t('vpn.c.accessAll');
    if (p.access === 'lan') return t('vpn.c.accessLan');
    return p.allowedIps || '–';
  }

  function renderFacts() {
    var p = cur;
    var traffic = p.rx || p.tx ? '↓ ' + fmtBytes(p.rx) + ' · ↑ ' + fmtBytes(p.tx) : '–';
    var created = p.createdAt ? new Date(p.createdAt).toLocaleDateString(undefined, { day: '2-digit', month: '2-digit', year: 'numeric' }) : '–';
    var rows = [
      [t('vpn.c.address'), '<span class="mono">' + esc((p.address || '–').replace(/\/32$/, '')) + '</span>'],
      [t('vpn.c.endpoint'), '<span class="mono">' + esc(p.endpoint || '–') + '</span>'],
      [t('vpn.c.traffic'), '<span class="mono">' + esc(traffic) + '</span>'],
      [t('vpn.c.access'), '<span title="' + esc(p.allowedIps || '') + '">' + esc(accessText(p)) + '</span>' +
        (p.access !== 'custom' && p.allowedIps ? ' <span class="mono faint vpnc-ips">' + esc(p.allowedIps) + '</span>' : '')],
      [t('vpn.c.created'), esc(created)],
    ];
    $('vpnc-kv').innerHTML = rows.map(function (r) { return '<div><dt>' + esc(r[0]) + '</dt><dd>' + r[1] + '</dd></div>'; }).join('');
  }

  function hideQr() {
    var q = $('vpnc-qr');
    q.classList.add('is-hidden');
    $('vpnc-reveal').hidden = false;
    $('vpn-qr-png').alt = t('vpn.c.qrHiddenAlt');
  }

  function loadQr() {
    $('vpn-qr-png').src = '/api/vpn/peers/' + encodeURIComponent(cur.name) + '/qr?t=' + Date.now();
  }

  window.openVpnQr = async function (dir) {
    var list = (typeof _vpnLastStatus !== 'undefined' && _vpnLastStatus && _vpnLastStatus.peers) || [];
    var fromList = list.find(function (p) { return p.name === dir; }) || { name: dir, label: dir.replace(/^peer_/, '') };
    cur = Object.assign({}, fromList);
    stopEdit(false);
    $('vpnc-saved').textContent = '';
    $('vpnc-copy-label').textContent = t('vpn.c.copy');
    hideQr();
    renderHead();
    // Code und .conf enthalten den privaten Schlüssel: nur für Admins (der
    // Server antwortet Viewern mit 403). Ändern, neue Schlüssel und Löschen
    // ebenso.
    var admin = typeof _currentRole === 'undefined' || _currentRole === null || _currentRole === 'admin';
    ['#modal-vpn-qr .vpnc-qrcol', '#modal-vpn-qr .vpnc-btns', '#modal-vpn-qr .vpnc-secret',
      '#vpnc-edit', '#vpnc-rekey', '#vpn-delete-btn'].forEach(function (sel) {
      var el = document.querySelector(sel);
      if (el) el.style.display = admin ? '' : 'none';
    });
    $('vpnc-kv').innerHTML = '<div class="vpnc-loading">' + hearthSpinner(18) + '</div>';
    if (admin) loadQr();
    openModal('modal-vpn-qr');
    try {
      var d = await api('GET', '/api/vpn/peers/' + encodeURIComponent(dir));
      if (!cur || cur.name !== dir) return;
      cur = d;
      renderHead();
      renderFacts();
    } catch (e) {
      $('vpnc-kv').innerHTML = '<div class="note danger"><div class="note-text">' + esc(e.message) + '</div></div>';
    }
  };

  $('vpnc-edit').addEventListener('click', startEdit);
  $('vpnc-name-cancel').addEventListener('click', function () { stopEdit(true); });
  $('vpnc-name-save').addEventListener('click', saveName);
  $('vpnc-name').addEventListener('input', function () {
    var input = this;
    var pos = input.selectionStart;
    var v = clean(input.value);
    if (v !== input.value) { input.value = v; try { input.setSelectionRange(pos, pos); } catch (_) { /* ignore */ } }
    setHint();
  });
  $('vpnc-name').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { e.preventDefault(); saveName(); }
    // Esc only leaves editing, the dialog stays open.
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); stopEdit(true); }
  });

  $('vpnc-reveal').addEventListener('click', function () {
    $('vpnc-qr').classList.remove('is-hidden');
    this.hidden = true;
    $('vpn-qr-png').alt = t('vpn.c.qrAlt', { name: cur ? cur.label : '' });
  });

  $('vpnc-copy').addEventListener('click', async function () {
    if (!cur) return;
    var label = $('vpnc-copy-label');
    try {
      var r = await fetch('/api/vpn/peers/' + encodeURIComponent(cur.name) + '/conf', { credentials: 'same-origin' });
      if (!r.ok) throw new Error(t('vpn.c.copyFailed'));
      var text = await r.text();
      await navigator.clipboard.writeText(text);
      label.textContent = t('vpn.c.copied');
      setTimeout(function () { label.textContent = t('vpn.c.copy'); }, 2000);
    } catch (e) {
      toast(t('vpn.c.copyFailed'), 'error');
    }
  });

  $('vpn-delete-btn').addEventListener('click', async function () {
    if (!cur) return;
    var b = this;
    if (!await hearthConfirm({ title: t('vpn.deleteConfirm', { name: cur.label }), text: t('vpn.deleteConfirmText'), confirm: t('confirm.delete') })) return;
    b.disabled = true;
    try {
      await api('DELETE', '/api/vpn/peers/' + encodeURIComponent(cur.name));
      toast(t('vpn.deleted'));
      if (typeof _vpnStaleAt !== 'undefined') _vpnStaleAt = 0;
      closeModal('modal-vpn-qr');
      if (typeof loadVpn === 'function') await loadVpn();
    } catch (e) { toast(e.message, 'error'); }
    finally { b.disabled = false; }
  });

  $('vpnc-rekey').addEventListener('click', async function () {
    if (!cur) return;
    var b = this;
    if (!await hearthConfirm({ title: t('vpn.c.rekeyTitle', { name: cur.label }), text: t('vpn.c.rekeyText'), confirm: t('vpn.c.rekeyConfirm') })) return;
    b.disabled = true;
    try {
      await api('POST', '/api/vpn/peers/' + encodeURIComponent(cur.name) + '/rekey');
      toast(t('vpn.c.rekeyDone', { name: cur.label }));
      hideQr();
      loadQr();
    } catch (e) { toast(e.message, 'error'); }
    finally { b.disabled = false; }
  });
})();
