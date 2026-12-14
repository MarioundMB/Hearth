// VPN checks (M4): Cloudflare proxy on the VPN address, DS-Lite/CGNAT,
// colliding home subnets, and the built-in DynDNS in the proxy settings.
// Uses api, esc, t, toast and relTime from common.js / admin.js.
(function () {
  'use strict';

  var lastChecks = null;
  var isAdmin = function () { return typeof _currentRole === 'undefined' || _currentRole === 'admin'; };

  function note(kind, title, text, actions, extra) {
    return '<div class="note ' + kind + ' vpn-check" role="status"><div class="note-text">' +
      '<strong>' + esc(title) + '</strong><div>' + text + '</div>' + (extra || '') + '</div>' +
      (actions && isAdmin() ? '<div class="vpn-check-actions">' + actions + '</div>' : '') + '</div>';
  }
  function btn(action, label, extra) {
    return '<button class="btn sm" type="button" data-vpn-check="' + action + '"' + (extra || '') + '>' + esc(label) + '</button>';
  }

  function renderNotes(c, port) {
    var out = [];
    var host = c.host;
    var cf = c.cf;
    if (cf && cf.error) {
      out.push(note('warn', t('vpn.cf.errorTitle'), esc(cf.error)));
    } else if (cf) {
      if (cf.proxied) {
        out.push(note('warn', t('vpn.cf.proxiedTitle', { host: host }), esc(t('vpn.cf.proxiedText')), btn('dns-only', t('vpn.cf.dnsOnly'))));
      } else if (cf.missing) {
        out.push(note('', t('vpn.cf.missingTitle', { host: host }), esc(t('vpn.cf.missingText', { zone: cf.zone })), btn('record-A', t('vpn.cf.createA'))));
      } else if (cf.stale) {
        var a = (cf.records || []).find(function (r) { return r.type === 'A'; });
        out.push(note('warn', t('vpn.cf.staleTitle', { host: host, ip: a ? a.content : '?' }), esc(t('vpn.cf.staleText', { ip: cf.publicIp4 })),
          btn('record-A', t('vpn.cf.setIp', { ip: cf.publicIp4 }))));
      }
      if (!cf.proxied && cf.managed && cf.managed.length && c.dyndns && !c.dyndns.enabled && !c.dyndns.fixedIp) {
        out.push(note('', t('vpn.cf.dynOffTitle'), esc(t('vpn.cf.dynOffText', { host: host })), btn('dyndns-on', t('vpn.cf.dynOn'))));
      }
    }
    var w = c.wan;
    if (w && w.state === 'shared') {
      var why = t('vpn.wan.' + w.kind, { router: w.routerWanIp || '?', ip: w.publicIp4 || '?' });
      var v6 = '';
      var v6btn = '';
      if (w.ipv6) {
        if (cf && !cf.error && cf.hasAAAA) v6 = esc(t('vpn.wan.v6Has', { host: host }));
        else if (cf && !cf.error) { v6 = esc(t('vpn.wan.v6Create', { ip: w.ipv6 })); v6btn = btn('record-AAAA', t('vpn.wan.v6Btn')); }
        else v6 = esc(t('vpn.wan.v6Manual', { ip: w.ipv6 }));
      } else v6 = esc(t('vpn.wan.v6None'));
      var list = '<ul class="vpn-check-list">' +
        '<li><strong>' + esc(t('vpn.wan.optDual')) + '</strong> ' + esc(t('vpn.wan.optDualText')) + '</li>' +
        '<li><strong>' + esc(t('vpn.wan.optV6')) + '</strong> ' + v6 + '</li></ul>';
      out.push(note('warn', t('vpn.wan.sharedTitle'), esc(why), v6btn, list));
    } else if (w && w.state === 'doubleNat') {
      out.push(note('', t('vpn.wan.doubleTitle'), esc(t('vpn.wan.doubleText', { router: w.routerWanIp, port: port || 51820 }))));
    }
    return out.join('');
  }

  function hostTag(c) {
    if (!c || !c.cf || c.cf.error || c.cf.missing) return '';
    return c.cf.proxied ? ' <span class="vpn-host-tag warn">' + esc(t('vpn.cf.tagProxied')) + '</span>'
      : ' <span class="vpn-host-tag ok">' + esc(t('vpn.cf.tagDnsOnly')) + '</span>';
  }

  // Called by loadVpn() once the page shows the WireGuard data.
  window.vpnLoadChecks = async function (status, refresh) {
    var box = document.getElementById('vpn-checks');
    if (!box) return;
    var c;
    try { c = await api('GET', '/api/vpn/checks' + (refresh ? '?refresh=1' : '')); }
    catch (_) { box.innerHTML = ''; return; }
    lastChecks = c;
    box.innerHTML = renderNotes(c, status && status.port);
    var server = document.getElementById('vpn-server');
    if (server && status && status.host && !server.querySelector('.vpn-host-tag')) server.insertAdjacentHTML('beforeend', hostTag(c));
  };

  async function runAction(action, b) {
    var host = lastChecks && lastChecks.host;
    b.disabled = true;
    try {
      if (action === 'dns-only') {
        await api('POST', '/api/vpn/dns-only', {});
        toast(t('vpn.cf.dnsOnlyDone', { host: host }));
      } else if (action === 'record-A' || action === 'record-AAAA') {
        var type = action === 'record-AAAA' ? 'AAAA' : 'A';
        var r = await api('POST', '/api/vpn/dns-record', { type: type });
        toast(t(r.action === 'created' ? 'vpn.cf.recordCreated' : 'vpn.cf.recordUpdated', { type: type, host: r.name, ip: r.ip }));
      } else if (action === 'dyndns-on') {
        await api('POST', '/api/dyndns', { enabled: true });
        toast(t('dyndns.onToast'));
      }
      if (typeof loadVpn === 'function') await loadVpn();
    } catch (e) {
      toast(e.message, 'error');
      b.disabled = false;
    }
  }

  document.addEventListener('click', function (e) {
    var b = e.target.closest('[data-vpn-check]');
    if (b) runAction(b.dataset.vpnCheck, b);
  });

  // ── VPN settings dialog ──────────────────────────────────────────────
  var hostTimer = null;
  var hostSeq = 0;

  function lanNote(lan) {
    var el = document.getElementById('vpn-set-lan');
    if (!el) return;
    var clashes = (lan && lan.clashes) || [];
    var nets = (lan && lan.subnets) || [];
    el.className = 'note vpn-set-lan' + (clashes.length ? ' warn' : '');
    el.innerHTML = '<div class="note-text"><strong>' + esc(t(clashes.length ? 'vpn.lan.clashTitle' : 'vpn.lan.title')) + '</strong><div>' +
      esc(clashes.length ? t('vpn.lan.clashText', { nets: clashes.join(', ') })
        : nets.length ? t('vpn.lan.okText', { nets: nets.join(', ') }) : t('vpn.lan.text')) + '</div></div>';
  }

  function renderCfOption(c) {
    var el = document.getElementById('vpn-set-cf');
    if (!el) return;
    var cf = c && c.cf;
    if (!cf) { el.hidden = true; el.innerHTML = ''; return; }
    el.hidden = false;
    if (cf.error) { el.innerHTML = '<span class="vpn-set-cf-msg warn">' + esc(cf.error) + '</span>'; return; }
    var label = null;
    if (cf.proxied) label = t('vpn.set.cfProxied', { zone: cf.zone });
    else if (cf.missing) label = t('vpn.set.cfCreate', { zone: cf.zone });
    else if (cf.stale) label = t('vpn.set.cfStale', { ip: cf.publicIp4 });
    if (!label) { el.innerHTML = '<span class="vpn-set-cf-msg ok">' + esc(t('vpn.set.cfOk', { zone: cf.zone })) + '</span>'; return; }
    el.innerHTML = '<label class="vpn-set-check"><input type="checkbox" id="vpn-set-cfrecord" checked> <span>' + esc(label) + '</span></label>' +
      (cf.proxied ? '<div class="s-sub">' + esc(t('vpn.cf.proxiedText')) + '</div>' : '');
  }

  async function checkTypedHost() {
    var input = document.getElementById('vpn-settings-host');
    var host = input ? input.value.trim() : '';
    var seq = ++hostSeq;
    if (!host) { renderCfOption(null); return; }
    try {
      var c = await api('GET', '/api/vpn/checks?host=' + encodeURIComponent(host));
      if (seq !== hostSeq) return;
      renderCfOption(c);
      lanNote(c.lan);
    } catch (_) { if (seq === hostSeq) renderCfOption(null); }
  }

  window.vpnSettingsOpened = function () {
    renderCfOption(null);
    lanNote(lastChecks && lastChecks.lan);
    checkTypedHost();
  };
  window.vpnSettingsExtra = function () {
    var cb = document.getElementById('vpn-set-cfrecord');
    return { cfRecord: !!(cb && cb.checked && !document.getElementById('vpn-set-cf').hidden) };
  };
  document.getElementById('vpn-settings-host')?.addEventListener('input', function () {
    clearTimeout(hostTimer);
    hostTimer = setTimeout(checkTypedHost, 450);
  });

  // ── DynDNS (proxy settings › Cloudflare) ─────────────────────────────
  var dyn = null;

  function fmtWhen(iso) {
    if (!iso) return '';
    try { return typeof relTime === 'function' ? relTime(Date.parse(iso)) : new Date(iso).toLocaleString(); } catch (_) { return ''; }
  }

  function renderDyn() {
    var box = document.getElementById('dyndns-box');
    if (!box || !dyn) return;
    var status;
    if (dyn.fixedIp) status = '<div class="note"><div class="note-text">' + esc(t('dyndns.fixedIp')) + '</div></div>';
    else if (dyn.enabled && dyn.lastError) status = '<div class="dyndns-status warn">' + esc(t('dyndns.error', { when: fmtWhen(dyn.lastRun), error: dyn.lastError })) + '</div>';
    else if (dyn.enabled && dyn.lastRun) status = '<div class="dyndns-status ok">' + esc(t('dyndns.lastRun', { when: fmtWhen(dyn.lastRun), ip: dyn.lastIp4 || '?' })) +
      (dyn.lastChange ? ' · ' + esc(t('dyndns.lastChange', { when: fmtWhen(dyn.lastChange) })) : '') + '</div>';
    else status = '';
    var recs = dyn.records || [];
    var list = recs.length ? '<ul class="dyndns-list">' + recs.map(function (r) {
      return '<li><span class="mono">' + esc(r.name) + '</span> <span class="faint">' + esc(r.type) + ' · ' + esc(t(r.proxied ? 'dyndns.viaProxy' : 'dyndns.dnsOnly')) + '</span>' +
        (r.source === 'managed' ? ' <button class="iconbtn sm" type="button" data-dyn-untrack="' + esc(r.id) + '" title="' + esc(t('dyndns.untrack')) + '" aria-label="' + esc(t('dyndns.untrack')) + ': ' + esc(r.name) + '">' + ico('x', 'icon icon-sm') + '</button>' : '') +
        '</li>';
    }).join('') + '</ul>' : '<p class="dyndns-empty">' + esc(t('dyndns.none')) + '</p>';
    box.innerHTML =
      '<div class="dyndns-row">' +
        '<div class="dyndns-main"><div class="cf-field-label" id="dyndns-label">' + esc(t('dyndns.title')) + '</div><div class="cf-field-sub">' + esc(t('dyndns.sub')) + '</div></div>' +
        '<label class="switch"><input type="checkbox" id="dyndns-on" aria-labelledby="dyndns-label"' + (dyn.enabled ? ' checked' : '') + (dyn.fixedIp ? ' disabled' : '') + '><span></span></label>' +
      '</div>' +
      '<div class="dyndns-row">' +
        '<label for="dyndns-interval" class="dyndns-main">' + esc(t('dyndns.interval')) + '</label>' +
        '<select class="input dyndns-select" id="dyndns-interval"' + (dyn.fixedIp ? ' disabled' : '') + '>' + (dyn.intervals || [1, 5, 15, 30, 60]).map(function (m) {
          return '<option value="' + m + '"' + (m === dyn.intervalMin ? ' selected' : '') + '>' + esc(t(m === 1 ? 'dyndns.everyMin' : 'dyndns.everyMins', { n: m })) + '</option>';
        }).join('') + '</select>' +
      '</div>' + status +
      '<div class="dyndns-records-head"><span>' + esc(t('dyndns.records', { n: recs.length })) + '</span>' +
        '<button class="btn sm ghost" type="button" id="dyndns-run"' + (dyn.fixedIp || !recs.length ? ' disabled' : '') + '>' + esc(t('dyndns.runNow')) + '</button></div>' + list;
  }

  window.dynDnsLoad = async function () {
    var box = document.getElementById('dyndns-box');
    if (!box) return;
    try { dyn = await api('GET', '/api/dyndns'); renderDyn(); }
    catch (e) { box.innerHTML = '<div class="s-sub">' + esc(e.message) + '</div>'; }
  };

  async function saveDyn(patch) {
    try { dyn = await api('POST', '/api/dyndns', patch); }
    catch (e) { toast(e.message, 'error'); }
    renderDyn();
  }

  document.addEventListener('change', function (e) {
    if (e.target.id === 'dyndns-on') saveDyn({ enabled: e.target.checked });
    if (e.target.id === 'dyndns-interval') saveDyn({ intervalMin: Number(e.target.value) });
  });
  document.addEventListener('click', async function (e) {
    var run = e.target.closest('#dyndns-run');
    if (run) {
      run.disabled = true;
      run.textContent = t('dyndns.running');
      try {
        dyn = await api('POST', '/api/dyndns/run');
        toast(dyn.lastError ? t('dyndns.runFailed') : t('dyndns.runDone', { ip: dyn.lastIp4 }), dyn.lastError ? 'error' : undefined);
      } catch (err) { toast(err.message, 'error'); }
      renderDyn();
      return;
    }
    var un = e.target.closest('[data-dyn-untrack]');
    if (un) {
      try { dyn = await api('DELETE', '/api/dyndns/records/' + encodeURIComponent(un.dataset.dynUntrack)); renderDyn(); }
      catch (err) { toast(err.message, 'error'); }
    }
  });
})();
