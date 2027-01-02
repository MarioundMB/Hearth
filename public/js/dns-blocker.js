/* Hearth – Werbeblocker (#dns): einrichten, pausieren, Filterlisten, eigene
 * Regeln, Protokoll. Ändern dürfen nur Admins; der Server prüft das ebenso. */
(function () {
  'use strict';

  let d = { state: 'off' };
  let logBlocked = false;
  let logEntries = [];
  let logTimer = null;
  let poll = null;

  const $ = (id) => document.getElementById(id);
  const isAdmin = () => typeof _currentRole === 'undefined' || _currentRole === null || _currentRole === 'admin';
  // Nicht über _currentView: applyLang() läuft, bevor admin.js es anlegt.
  const isOpen = () => $('view-dns').classList.contains('active');
  const num = (n) => Number(n || 0).toLocaleString(document.documentElement.lang || 'de');
  const time = (v) => new Date(v).toLocaleTimeString(document.documentElement.lang || 'de', { hour: '2-digit', minute: '2-digit' });

  function setHtml(id, html) { const el = $(id); if (el.innerHTML !== html) el.innerHTML = html; }

  async function loadDns() {
    clearTimeout(poll);
    try { d = await api('GET', '/api/dns'); }
    catch (e) { d = { state: 'error', error: e.message }; }
    render();
    if (d.state === 'ready' && isAdmin() && d.settings.log) loadLog();
    // Nur nachfragen, solange die Seite offen ist und sich etwas tut.
    if (['busy', 'starting'].includes(d.state)) poll = setTimeout(() => { if (isOpen()) loadDns(); }, 2500);
    else if (d.pausedUntil) poll = setTimeout(() => { if (isOpen()) loadDns(); }, Math.max(1000, d.pausedUntil - Date.now() + 1000));
  }

  function render() {
    const ready = d.state === 'ready';
    const admin = isAdmin();
    document.querySelectorAll('#view-dns [data-admin-only]').forEach((el) => { el.style.display = admin ? '' : 'none'; });
    $('dns-ready').hidden = !ready;
    $('dns-state').hidden = ready;
    $('dns-settings-btn').hidden = !ready;
    $('dns-remove-row').hidden = !d.ip;
    renderSub();
    if (!ready) renderState();
    else { renderFacts(); renderConnect(); renderLists(); renderRules(); $('dns-log-section').hidden = !admin; $('dns-log-off').hidden = d.settings.log; $('dns-log-body').hidden = !d.settings.log; }
    const moved = $('dns-moved');
    moved.hidden = !d.moved;
    if (d.moved) $('dns-moved-text').textContent = t('dns.movedText', d.moved);
  }

  function renderSub() {
    const el = $('dns-sub');
    if (d.state !== 'ready') { el.textContent = t('dns.sub'); return; }
    const text = d.protection ? t('dns.on') : d.pausedUntil ? t('dns.pausedUntil', { time: time(d.pausedUntil) }) : t('dns.paused');
    el.innerHTML = `<span class="status ${d.protection ? 'ok' : 'warn'}"><span class="dot"></span>${esc(text)}</span>`;
    $('dns-pause').hidden = !d.protection;
    $('dns-resume').hidden = d.protection;
  }

  function renderState() {
    const admin = isAdmin();
    const btn = (action, key) => (admin ? `<button class="btn primary" type="button" data-dns="${action}">${esc(t(key))}</button>` : '');
    let html = '';
    if (d.state === 'off') {
      html = `<div class="dns-intro">
        <h2>${esc(t('dns.introTitle'))}</h2>
        <p>${esc(t('dns.introText'))}</p>
        <ul><li>${esc(t('dns.intro1'))}</li><li>${esc(t('dns.intro2'))}</li><li>${esc(t('dns.intro3'))}</li></ul>
        <p class="caption">${esc(t('dns.introLimits'))}</p>
        ${btn('setup', 'dns.setup')}</div>`;
    } else if (d.state === 'busy' || d.state === 'starting') {
      html = `<div class="empty">${hearthLoading(esc(t(d.state === 'busy' ? 'dns.busy' : 'dns.starting')))}</div>`;
    } else {
      const map = { missing: ['dns.missing', 'dns.missingText', 'setup', 'dns.setupAgain'], stopped: ['dns.stopped', 'dns.stoppedText', 'start', 'dns.start'], failed: ['dns.failed', 'dns.stoppedText', 'start', 'dns.start'] };
      const m = map[d.state];
      html = m ? `<div class="empty"><strong>${esc(t(m[0]))}</strong><span class="muted">${esc(t(m[1]))}</span>${d.error ? `<span class="caption">${esc(d.error)}</span>` : ''}${btn(m[2], m[3])}</div>`
        : `<div class="empty">${esc(d.error || '')}</div>`;
    }
    setHtml('dns-state', html);
  }

  function renderFacts() {
    const s = d.stats;
    $('dns-f-total').textContent = num(s.total);
    $('dns-f-blocked').textContent = num(s.blocked);
    $('dns-f-percent').textContent = `${num(s.percent)} %`;
    $('dns-f-ip').textContent = d.ip;
    const top = s.topBlocked || [];
    $('dns-top').hidden = !top.length;
    const max = top[0]?.count || 1;
    setHtml('dns-top-list', top.map((x) => `<li><span class="mono dns-dom">${esc(x.name)}</span><span class="dns-bar" aria-hidden="true"><i style="width:${Math.max(2, Math.round((100 * x.count) / max))}%"></i></span><span class="dns-n">${num(x.count)}</span></li>`).join(''));
  }

  function renderConnect() {
    $('dns-c-ip').textContent = d.ip;
    $('dns-c-ip6').textContent = d.ip6 || '';
    $('dns-c-v6').hidden = !d.ip6;
    $('dns-c-nov6').hidden = !!d.ip6;
    const box = $('dns-connect');
    // Beim ersten Mal offen, bis genug Anfragen ankommen
    if (box.dataset.init !== '1') { box.open = d.stats.total < 200; box.dataset.init = '1'; }
  }

  function renderLists() {
    const admin = isAdmin();
    setHtml('dns-lists', `<table class="t cards kv dns-lists"><thead><tr>
        <th scope="col">${esc(t('dns.list'))}</th><th scope="col">${esc(t('dns.rulesCount'))}</th>
        <th scope="col"><span class="sr-only">${esc(t('col.actions'))}</span></th></tr></thead><tbody>${d.lists.map((l) => `<tr>
        <th scope="row"><div class="name"><div class="name-main"><div class="title">${esc(l.name)}</div>
          <div class="sub">${esc(l.suggested ? t(`dns.l.${l.suggested}`) : l.url)}</div></div></div></th>
        <td data-label="${esc(t('dns.rulesCount'))}">${l.rules ? num(l.rules) : '<span class="faint">–</span>'}</td>
        <td><div class="actions">
          ${admin && l.added && !l.suggested ? `<button class="ib danger" type="button" data-dns-del="${esc(l.url)}" aria-label="${esc(t('dns.listRemove', { name: l.name }))}" title="${esc(t('dns.listRemove', { name: l.name }))}">${ico('trash')}</button>` : ''}
          <label class="switch"><input type="checkbox" data-dns-list="${esc(l.url)}" ${l.enabled ? 'checked' : ''} ${admin ? '' : 'disabled'} aria-label="${esc(l.name)}"><span></span></label>
        </div></td></tr>`).join('')}</tbody></table>`);
  }

  function renderRules() {
    const chip = (domain, kind) => `<li class="dns-rule ${kind}"><span class="badge ${kind === 'block' ? 'danger' : 'ok'}">${esc(t(kind === 'block' ? 'dns.blocked' : 'dns.allowed'))}</span>
      <span class="mono dns-dom">${esc(domain)}</span>${isAdmin() ? `<button class="ib" type="button" data-dns-rule="${esc(domain)}" data-act="remove" aria-label="${esc(t('dns.ruleRemove', { domain }))}" title="${esc(t('dns.ruleRemove', { domain }))}">${ico('x')}</button>` : ''}</li>`;
    const items = [...d.rules.allow.map((x) => chip(x, 'allow')), ...d.rules.block.map((x) => chip(x, 'block'))];
    setHtml('dns-rules', items.length ? `<ul class="dns-rules">${items.join('')}</ul>` : `<p class="muted">${esc(t('dns.noRules'))}</p>`);
  }

  // Dieselbe Domain mehrmals hintereinander: eine Zeile mit Anzahl
  function groupLog(entries) {
    const out = [];
    for (const e of entries) {
      const p = out[out.length - 1];
      if (p && p.domain === e.domain && p.client === e.client && p.blocked === e.blocked) p.count++;
      else out.push({ ...e, count: 1 });
    }
    return out.slice(0, 40);
  }

  async function loadLog() {
    const q = new URLSearchParams();
    if (logBlocked) q.set('blocked', '1');
    const search = $('dns-log-search').value.trim();
    if (search) q.set('search', search);
    try { logEntries = groupLog((await api('GET', `/api/dns/log?${q}`)).entries); }
    catch (e) { setHtml('dns-log', `<div class="empty">${esc(e.message)}</div>`); return; }
    if (!logEntries.length) { setHtml('dns-log', `<div class="empty">${esc(t(search || logBlocked ? 'dns.logNoHit' : 'dns.logEmpty'))}</div>`); return; }
    setHtml('dns-log', `<table class="t cards kv dns-logt"><thead><tr>
      <th scope="col">${esc(t('dns.domain'))}</th><th scope="col">${esc(t('dns.time'))}</th><th scope="col">${esc(t('dns.device'))}</th>
      <th scope="col"><span class="sr-only">${esc(t('col.actions'))}</span></th></tr></thead><tbody>${logEntries.map((e) => `<tr>
      <th scope="row"><span class="status ${e.blocked ? 'err' : 'ok'}"><span class="dot"></span><span class="mono dns-dom">${esc(e.domain)}</span>${e.count > 1 ? `<span class="faint">× ${e.count}</span>` : ''}</span><span class="sr-only">${esc(t(e.blocked ? 'dns.blocked' : 'dns.allowed'))}</span></th>
      <td data-label="${esc(t('dns.time'))}">${esc(time(e.time))}</td>
      <td data-label="${esc(t('dns.device'))}"><span class="mono">${esc(e.client)}</span></td>
      <td><div class="actions"><button class="btn sm" type="button" data-dns-rule="${esc(e.domain)}" data-act="${e.blocked ? 'allow' : 'block'}">${esc(t(e.blocked ? 'dns.allow' : 'dns.block'))}</button></div></td>
    </tr>`).join('')}</tbody></table>`);
  }

  // Knopf sperren, ausführen, neu laden; Fehler als Meldung.
  async function act(btn, fn, okText) {
    if (btn) btn.disabled = true;
    try {
      const r = await fn();
      if (okText) toast(typeof okText === 'function' ? okText(r) : okText);
      return true;
    } catch (e) { toast(e.message, 'error'); return false; }
    finally { if (btn) btn.disabled = false; await loadDns(); }
  }

  const setRule = (btn, domain, action) => act(btn, () => api('POST', '/api/dns/rules', { domain, action }),
    (r) => t({ block: 'dns.ruleBlocked', allow: 'dns.ruleAllowed', remove: 'dns.ruleRemoved' }[action], { domain: r.domain }));

  async function setup(btn) {
    btn.disabled = true;
    const p = api('POST', '/api/dns/setup');
    d = { state: 'busy' };
    render();
    try {
      await p;
      $('dns-connect').dataset.init = '';
      toast(t('dns.setupDone'));
    } catch (e) { toast(e.message, 'error'); }
    loadDns();
  }

  $('view-dns').addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.dns === 'setup') return setup(b);
    if (b.dataset.dns === 'start') return act(b, () => api('POST', '/api/dns/start'));
    if (b.dataset.dns === 'rebind') return act(b, () => api('POST', '/api/dns/rebind'), t('dns.rebound'));
    if (b.dataset.dnsPause !== undefined) return act(b, () => api('POST', '/api/dns/protection', { enabled: false, minutes: Number(b.dataset.dnsPause) }));
    if (b.dataset.dns === 'resume') return act(b, () => api('POST', '/api/dns/protection', { enabled: true }));
    if (b.dataset.dnsRule) return setRule(b, b.dataset.dnsRule, b.dataset.act);
    if (b.dataset.dnsCopy) {
      try { await navigator.clipboard.writeText($(b.dataset.dnsCopy).textContent); toast(t('dns.copied')); }
      catch (_) { toast(t('dns.copyFailed'), 'error'); }
      return;
    }
    if (b.dataset.dnsDel) {
      const name = d.lists.find((l) => l.url === b.dataset.dnsDel)?.name || '';
      if (await hearthConfirm({ title: t('dns.listRemove', { name }), confirm: t('dns.remove') })) act(b, () => api('DELETE', '/api/dns/lists', { url: b.dataset.dnsDel }));
      return;
    }
    if (b.dataset.dnsLog !== undefined) {
      logBlocked = b.dataset.dnsLog === 'blocked';
      document.querySelectorAll('[data-dns-log]').forEach((x) => x.setAttribute('aria-pressed', String((x.dataset.dnsLog === 'blocked') === logBlocked)));
      loadLog();
    }
  });

  $('view-dns').addEventListener('change', (e) => {
    const url = e.target.dataset.dnsList;
    if (!url) return;
    const l = d.lists.find((x) => x.url === url);
    const on = e.target.checked;
    act(e.target, () => (l.added ? api('PUT', '/api/dns/lists', { url, enabled: on }) : api('POST', '/api/dns/lists', { url })), t(on ? 'dns.listOn' : 'dns.listOff', { name: l.name }));
  });

  $('dns-rule-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = $('dns-rule-input');
    if (await setRule(e.submitter, input.value, e.submitter?.value === 'allow' ? 'allow' : 'block')) input.value = '';
  });
  $('dns-list-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (await act(e.submitter, () => api('POST', '/api/dns/lists', { url: $('dns-list-url').value }), t('dns.listAdded'))) $('dns-list-url').value = '';
  });
  $('dns-refresh').addEventListener('click', (e) => act(e.currentTarget, () => api('POST', '/api/dns/lists/refresh'), (r) => t('dns.refreshed', { n: r.updated })));
  $('dns-log-search').addEventListener('input', () => { clearTimeout(logTimer); logTimer = setTimeout(loadLog, 350); });
  $('dns-log-reload').addEventListener('click', loadDns);

  $('dns-test').addEventListener('click', async (e) => {
    const b = e.currentTarget;
    const out = $('dns-test-result');
    b.disabled = true;
    out.textContent = '';
    try {
      const r = await api('POST', '/api/dns/test');
      const key = !r.resolves ? 'dns.testDead' : r.blocks ? 'dns.testOk' : d.protection ? 'dns.testNoBlock' : 'dns.testPaused';
      out.innerHTML = `<span class="status ${key === 'dns.testOk' ? 'ok' : r.resolves ? 'warn' : 'err'}"><span class="dot"></span>${esc(t(key))}</span>`;
    } catch (err) { out.textContent = err.message; }
    b.disabled = false;
  });

  // ── Einstellungen ──
  const customField = () => { $('dns-s-custom-field').hidden = $('dns-s-upstream').value !== 'custom'; };
  const logFields = () => { $('dns-s-log-more').hidden = !$('dns-s-log').checked; };
  $('dns-s-upstream').addEventListener('change', customField);
  $('dns-s-log').addEventListener('change', logFields);
  $('dns-settings-btn').addEventListener('click', () => {
    const s = d.settings;
    $('dns-s-upstream').value = s.upstream;
    $('dns-s-custom').value = s.customUpstreams.join('\n');
    $('dns-s-safe').checked = s.safeBrowsing;
    $('dns-s-log').checked = s.log;
    $('dns-s-days').value = String([1, 7, 30].reduce((a, b) => (Math.abs(b - s.logDays) < Math.abs(a - s.logDays) ? b : a)));
    $('dns-s-anon').checked = s.anonymize;
    customField(); logFields();
    openModal('modal-dns-settings');
  });
  $('dns-settings-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const upstream = $('dns-s-upstream').value;
    const body = {
      log: $('dns-s-log').checked, logDays: Number($('dns-s-days').value), anonymize: $('dns-s-anon').checked, safeBrowsing: $('dns-s-safe').checked,
      upstream, ...(upstream === 'custom' ? { customUpstreams: $('dns-s-custom').value } : {}),
    };
    if (await act(e.submitter, () => api('PUT', '/api/dns/settings', body), t('dns.saved'))) closeModal('modal-dns-settings');
  });
  $('dns-remove-btn').addEventListener('click', async (e) => {
    const b = e.currentTarget;
    if (!await hearthConfirm({ title: t('dns.removeTitle'), text: t('dns.removeText'), confirm: t('dns.remove') })) return;
    act(b, () => api('DELETE', '/api/dns'), t('dns.removed'));
  });

  document.addEventListener('hearth:lang', () => { if (isOpen()) { render(); if (d.state === 'ready' && d.settings.log && isAdmin()) loadLog(); } });
  window.loadDns = loadDns;
})();
