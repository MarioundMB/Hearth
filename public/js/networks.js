/* Hearth – Docker-Netze (#networks): Liste, Netz-Details, verbinden, trennen,
 * anlegen, löschen. Ändern dürfen nur Admins; der Server prüft das ebenso. */
(function () {
  'use strict';

  let data = { networks: [], interfaces: [], candidates: [] };
  let openId = null;

  const $ = (id) => document.getElementById(id);
  const isAdmin = () => typeof _currentRole === 'undefined' || _currentRole === null || _currentRole === 'admin';

  function applyRole() {
    document.querySelectorAll('#view-networks [data-admin-only]').forEach((el) => {
      el.style.display = isAdmin() ? '' : 'none';
    });
  }

  function originBadge(n) {
    const o = n.origin || {};
    if (o.kind === 'system') return `<span class="badge">${esc(t('net.origin.system'))}</span>`;
    if (o.kind === 'stack') return `<span class="badge accent" title="${esc(t('net.origin.stackTitle', { name: o.stack }))}">${esc(t('net.origin.stack'))}</span>`;
    if (o.kind === 'compose') return `<span class="badge" title="${esc(t('net.origin.composeTitle', { name: o.project }))}">Compose</span>`;
    if (o.kind === 'hearth') return `<span class="badge ok">${esc(t('net.origin.hearth'))}</span>`;
    return '';
  }

  function driverLabel(n) {
    if (n.driver === 'macvlan') return `Macvlan${n.parent ? ` · <span class="mono">${esc(n.parent)}</span>` : ''}`;
    if (n.driver === 'bridge') return 'Bridge';
    if (n.driver === 'null') return 'None';
    return esc(n.driver ? n.driver[0].toUpperCase() + n.driver.slice(1) : '–');
  }

  function subnetCell(n) {
    if (!n.subnets.length) return '<span class="faint">–</span>';
    return n.subnets.map((s) => `<span class="mono">${esc(s.subnet)}</span>`).join('<br>');
  }

  function membersCell(n) {
    if (!n.containers.length) return `<span class="faint">${esc(t('net.none'))}</span>`;
    const shown = n.containers.slice(0, 4).map((c) => `<span class="net-chip${c.state === 'running' ? ' on' : ''}" title="${esc(c.name)}"><span>${esc(c.name)}</span></span>`).join('');
    const more = n.containers.length > 4 ? ` <span class="faint">+${n.containers.length - 4}</span>` : '';
    return `<div class="net-chips">${shown}${more}</div>`;
  }

  // Wie viele Netze hat ein Container? (Warnung vor dem Trennen vom letzten)
  function netCount(id) {
    return data.networks.filter((n) => n.containers.some((c) => c.id === id)).length;
  }

  async function loadNetworks() {
    const box = $('net-list');
    applyRole();
    try {
      data = await api('GET', '/api/networks');
      data.interfaces = data.interfaces || [];
      data.candidates = data.candidates || [];
    } catch (e) {
      box.innerHTML = `<div class="empty">${esc(e.message)}</div>`;
      return;
    }
    const nets = data.networks;
    const own = nets.filter((n) => n.origin.kind !== 'system');
    const unused = nets.filter((n) => n.canDelete).length;
    $('net-sub').textContent = t('net.sub', { n: own.length, unused });
    // Aufräumen löscht nur eigene und fremde Netze (siehe lib/networks.js unused)
    $('net-prune-btn').disabled = !nets.some((n) => n.canDelete && (n.origin.kind === 'hearth' || n.origin.kind === 'other'));
    box.innerHTML = `<table class="t cards net-table"><thead><tr>
        <th scope="col">${esc(t('net.name'))}</th><th scope="col">${esc(t('net.type'))}</th>
        <th scope="col">${esc(t('net.subnet'))}</th><th scope="col">${esc(t('net.containers'))}</th>
        <th scope="col"><span class="sr-only">${esc(t('col.actions'))}</span></th>
      </tr></thead><tbody>${nets.map((n) => `<tr>
        <th scope="row"><div class="name"><div class="name-main">
          <div><button type="button" class="linklike title" data-net-open="${esc(n.id)}">${esc(n.name)}</button> ${originBadge(n)}${n.internal ? ` <span class="badge warn">${esc(t('net.internalBadge'))}</span>` : ''}</div>
          <div class="sub mono">${esc(n.id.slice(0, 12))}</div></div></div></th>
        <td data-label="${esc(t('net.type'))}">${driverLabel(n)}</td>
        <td data-label="${esc(t('net.subnet'))}">${subnetCell(n)}</td>
        <td data-label="${esc(t('net.containers'))}">${membersCell(n)}</td>
        <td><div class="actions">
          <button class="ib" type="button" data-net-open="${esc(n.id)}" aria-label="${esc(t('net.details', { name: n.name }))}" title="${esc(t('net.details', { name: n.name }))}">${ico('chevron-right')}</button>
          ${isAdmin() && n.canDelete ? `<button class="ib danger" type="button" data-net-del="${esc(n.id)}" aria-label="${esc(t('net.deleteNamed', { name: n.name }))}" title="${esc(t('net.deleteNamed', { name: n.name }))}">${ico('trash')}</button>` : ''}
        </div></td>
      </tr>`).join('')}</tbody></table>`;
    if (openId) {
      if (data.networks.some((n) => n.id === openId)) renderDetail(openId);
      else { closeModal('modal-net'); openId = null; }
    }
  }

  function originText(n) {
    const o = n.origin;
    if (o.kind === 'system') return t('net.origin.systemText');
    if (o.kind === 'stack') return t('net.origin.stackTitle', { name: o.stack });
    if (o.kind === 'compose') return t('net.origin.composeTitle', { name: o.project });
    if (o.kind === 'hearth') return t('net.origin.hearthText');
    return t('net.origin.otherText');
  }

  function renderDetail(id) {
    const n = data.networks.find((x) => x.id === id);
    if (!n) return;
    openId = id;
    $('net-d-title').textContent = n.name;
    const s = n.subnets[0] || {};
    const facts = [
      [t('net.type'), driverLabel(n)],
      [t('net.subnet'), s.subnet ? `<span class="mono">${esc(s.subnet)}</span>` : '–'],
      [t('net.gateway'), s.gateway ? `<span class="mono">${esc(s.gateway)}</span>` : '–'],
      [t('net.origin.label'), esc(originText(n))],
    ];
    if (n.internal) facts.push([t('net.internal'), esc(t('net.internalYes'))]);
    $('net-d-facts').innerHTML = facts.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${v}</dd></div>`).join('');

    const admin = isAdmin();
    $('net-d-members').innerHTML = n.containers.length
      ? `<ul class="net-members">${n.containers.map((c) => `<li>
          <span class="dot ${c.state === 'running' ? 'ok' : ''}" aria-hidden="true"></span>
          <span class="net-m-name">${esc(c.name)}${c.self ? ` <span class="badge">Hearth</span>` : ''}</span>
          <span class="mono muted">${esc(c.ipv4 || '–')}</span>
          ${admin && !c.self ? `<button class="btn sm ghost" type="button" data-net-disc="${esc(c.id)}" data-name="${esc(c.name)}">${esc(t('net.disconnect'))}</button>` : '<span></span>'}
        </li>`).join('')}</ul>`
      : `<p class="muted net-empty">${esc(t('net.noMembers'))}</p>`;

    // Verbinden: nur Container, die noch nicht drin sind
    const form = $('net-d-connect');
    const inNet = new Set(n.containers.map((c) => c.id));
    const options = data.candidates.filter((c) => !inNet.has(c.id));
    form.style.display = admin && n.canConnect ? '' : 'none';
    $('net-c-container').innerHTML = options.length
      ? options.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}${c.state === 'running' ? '' : ` (${esc(t('net.stopped'))})`}</option>`).join('')
      : `<option value="">${esc(t('net.noCandidates'))}</option>`;
    form.querySelector('[type="submit"]').disabled = !options.length;
    $('net-c-ip-field').hidden = !n.fixedIp;
    $('net-c-ip').placeholder = s.subnet ? s.subnet.replace(/\.\d+\/\d+$/, '.100') : '';
    $('net-c-alias').value = '';
    $('net-c-ip').value = '';

    const del = $('net-d-delete');
    del.style.display = admin && n.origin.kind !== 'system' ? '' : 'none';
    del.disabled = !n.canDelete;
    del.title = n.canDelete ? '' : t('net.deleteBlocked');
  }

  function openDetail(id) {
    renderDetail(id);
    openModal('modal-net');
  }

  async function deleteNetwork(id) {
    const n = data.networks.find((x) => x.id === id);
    if (!n) return;
    const text = n.origin.kind === 'stack' ? t('net.confirmDeleteStack', { name: n.origin.stack }) : '';
    if (!await hearthConfirm({ title: t('net.confirmDelete', { name: n.name }), text, confirm: t('confirm.delete') })) return;
    try {
      await api('DELETE', `/api/networks/${encodeURIComponent(id)}`);
      toast(t('net.deleted', { name: n.name }));
      if (openId === id) { closeModal('modal-net'); openId = null; }
      loadNetworks();
    } catch (e) { toast(e.message, 'error'); }
  }

  async function disconnect(btn) {
    const n = data.networks.find((x) => x.id === openId);
    const name = btn.dataset.name;
    const last = netCount(btn.dataset.netDisc) <= 1;
    if (!await hearthConfirm({
      title: t('net.confirmDisconnect', { name, net: n.name }),
      text: last ? t('net.lastNetwork') : t('net.disconnectHint'),
      confirm: t('net.disconnect'),
    })) return;
    btn.disabled = true;
    try {
      await api('POST', `/api/networks/${encodeURIComponent(openId)}/disconnect`, { container: btn.dataset.netDisc });
      toast(t('net.disconnected', { name, net: n.name }));
      loadNetworks();
    } catch (e) { toast(e.message, 'error'); btn.disabled = false; }
  }

  $('net-list').addEventListener('click', (e) => {
    const o = e.target.closest('[data-net-open]');
    if (o) { openDetail(o.dataset.netOpen); return; }
    const d = e.target.closest('[data-net-del]');
    if (d) deleteNetwork(d.dataset.netDel);
  });
  $('net-d-members').addEventListener('click', (e) => {
    const b = e.target.closest('[data-net-disc]');
    if (b) disconnect(b);
  });
  $('net-d-delete').addEventListener('click', () => openId && deleteNetwork(openId));
  document.querySelectorAll('#modal-net [data-close]').forEach((b) => b.addEventListener('click', () => { openId = null; }));

  $('net-d-connect').addEventListener('submit', async (e) => {
    e.preventDefault();
    const n = data.networks.find((x) => x.id === openId);
    const sel = $('net-c-container');
    if (!n || !sel.value) return;
    const body = { container: sel.value };
    const alias = $('net-c-alias').value.trim();
    const ip = $('net-c-ip').value.trim();
    if (alias) body.alias = alias;
    if (ip && n.fixedIp) body.ip = ip;
    const btn = e.submitter || e.target.querySelector('[type="submit"]');
    btn.disabled = true;
    try {
      await api('POST', `/api/networks/${encodeURIComponent(n.id)}/connect`, body);
      toast(t('net.connected', { name: sel.selectedOptions[0].textContent.replace(/\s*\(.*\)$/, ''), net: n.name }));
      await loadNetworks();
    } catch (err) { toast(err.message, 'error'); }
    btn.disabled = false;
  });

  // ── Anlegen ──────────────────────────────────────────────────────────────
  const driver = () => document.querySelector('input[name="net-n-driver"]:checked').value;

  function guessGateway(cidr) {
    const m = /^(\d+\.\d+\.\d+)\.\d+\/\d+$/.exec(cidr || '');
    return m ? `${m[1]}.1` : '';
  }

  function syncCreate(fromParent) {
    const mac = driver() === 'macvlan';
    $('net-n-parent-field').hidden = !mac;
    $('net-n-range-field').hidden = !mac;
    $('net-n-macvlan-note').hidden = !mac;
    $('net-n-internal-row').hidden = mac;
    $('net-n-auto').hidden = mac;
    $('net-n-gateway').required = mac;
    if (mac) {
      const iface = data.interfaces.find((i) => i.name === $('net-n-parent').value);
      if (iface && (fromParent || !$('net-n-subnet').value)) {
        $('net-n-subnet').value = iface.cidr;
        $('net-n-gateway').value = guessGateway(iface.cidr);
        $('net-n-range').placeholder = iface.cidr.replace(/\.\d+\/\d+$/, '.192/27');
      }
      $('net-n-subnet').placeholder = iface ? iface.cidr : '';
    } else {
      $('net-n-subnet').placeholder = '10.20.0.0/24';
      $('net-n-gateway').placeholder = '10.20.0.1';
    }
  }

  function openCreate() {
    const f = $('net-create-form');
    f.reset();
    const parent = $('net-n-parent');
    parent.innerHTML = data.interfaces.length
      ? data.interfaces.map((i) => `<option value="${esc(i.name)}">${esc(i.name)} · ${esc(i.address)}</option>`).join('')
      : `<option value="">${esc(t('net.noInterfaces'))}</option>`;
    f.querySelector('input[value="macvlan"]').disabled = !data.interfaces.length;
    syncCreate(false);
    openModal('modal-net-create');
    setTimeout(() => $('net-n-name').focus(), 50);
  }

  document.querySelectorAll('input[name="net-n-driver"]').forEach((r) => r.addEventListener('change', () => {
    if (driver() === 'bridge') { $('net-n-subnet').value = ''; $('net-n-gateway').value = ''; }
    syncCreate(true);
  }));
  $('net-n-parent').addEventListener('change', () => syncCreate(true));

  $('net-create-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const mac = driver() === 'macvlan';
    const body = {
      name: $('net-n-name').value.trim(),
      driver: driver(),
      subnet: $('net-n-subnet').value.trim() || undefined,
      gateway: $('net-n-gateway').value.trim() || undefined,
    };
    if (mac) {
      body.parent = $('net-n-parent').value;
      body.ipRange = $('net-n-range').value.trim() || undefined;
    } else {
      body.internal = $('net-n-internal').checked;
    }
    const btn = e.submitter || e.target.querySelector('[type="submit"]');
    btn.disabled = true;
    try {
      await api('POST', '/api/networks', body);
      closeModal('modal-net-create');
      toast(t('net.created', { name: body.name }));
      loadNetworks();
    } catch (err) { toast(err.message, 'error'); }
    btn.disabled = false;
  });

  $('net-add-btn').addEventListener('click', openCreate);

  $('net-prune-btn').addEventListener('click', async () => {
    let list;
    try { list = (await api('POST', '/api/networks/prune?dry=1')).networks; }
    catch (e) { toast(e.message, 'error'); return; }
    if (!list.length) { toast(t('net.pruneNothing')); return; }
    if (!await hearthConfirm({
      title: t('net.pruneConfirm', { n: list.length }),
      text: list.map((n) => `• ${n.name}`).join('\n'),
      confirm: t('confirm.delete'),
    })) return;
    try {
      const r = await api('POST', '/api/networks/prune');
      toast(t('net.pruned', { n: r.removed.length }));
      for (const f of r.failed || []) toast(`${f.name}: ${f.error}`, 'error');
      loadNetworks();
    } catch (e) { toast(e.message, 'error'); }
  });

  window.loadNetworks = loadNetworks;

  // ── Netzwerk-Modus im Container-Dialog (Neu und Bearbeiten) ──────────────
  // bridge/host/none plus alle eigenen Netze; ein unbekannter Wert (gelöschtes
  // Netz, container:…) bleibt wählbar, damit Speichern nichts still ändert.
  let modeNets = [];
  let modeLoaded = false;
  function modeHint(sel) {
    const el = document.getElementById(sel.dataset.netHint || '');
    if (!el) return;
    const v = sel.value;
    const n = modeNets.find((x) => x.name === v);
    let text;
    if (v === 'host') text = t('net.modeHintHost');
    else if (v === 'none') text = t('net.modeHintNone');
    else if (v === 'bridge' || !v) text = t('net.modeHintBridge');
    else if (v.startsWith('container:')) text = t('net.modeHintContainer', { name: v.slice(10) });
    else if (!n) text = modeLoaded ? t('net.modeHintMissing') : t('net.modeHintCustom');
    else if (n.driver === 'macvlan') text = t('net.modeHintMacvlan');
    else text = n.internal ? t('net.modeHintInternal') : t('net.modeHintCustom');
    el.innerHTML = `${esc(text)}${isAdmin() ? ` <a href="#networks" class="net-mode-link">${esc(t('net.modeManage'))}</a>` : ''}`;
  }

  async function fillNetworkSelect(sel, current) {
    if (!sel) return;
    const cur = current || 'bridge';
    const opt = (v, label) => `<option value="${esc(v)}">${esc(label)}</option>`;
    const build = () => {
      const own = modeNets.filter((n) => n.origin?.kind !== 'system' && n.canConnect);
      let html = `<optgroup label="Docker">${opt('bridge', t('net.modeBridge'))}${opt('host', t('net.modeHost'))}${opt('none', t('net.modeNone'))}</optgroup>`;
      if (own.length) {
        html += `<optgroup label="${esc(t('net.tab'))}">${own.map((n) => opt(n.name, n.subnets?.[0] ? `${n.name} · ${n.subnets[0].subnet}` : n.name)).join('')}</optgroup>`;
      }
      if (!['bridge', 'host', 'none', ...own.map((n) => n.name)].includes(cur)) {
        html += opt(cur, cur.startsWith('container:') || !modeLoaded ? cur : t('net.modeMissing', { name: cur }));
      }
      sel.innerHTML = html;
      sel.value = cur;
      modeHint(sel);
    };
    build();
    try { modeNets = (await api('GET', '/api/networks?brief=1')).networks || []; modeLoaded = true; } catch (_) { return; }
    // Hat jemand in der Zwischenzeit gewählt, bleibt seine Wahl.
    const picked = sel.value;
    build();
    if (picked !== cur && [...sel.options].some((o) => o.value === picked)) { sel.value = picked; modeHint(sel); }
  }

  document.addEventListener('change', (e) => {
    if (e.target.matches?.('select[data-net-hint]')) modeHint(e.target);
  });
  // „Netze verwalten“: Dialog schließen und zur Seite
  document.addEventListener('click', (e) => {
    const a = e.target.closest?.('.net-mode-link');
    if (!a) return;
    e.preventDefault();
    a.closest('.modal-backdrop')?.classList.remove('open');
    showView('networks');
  });

  window.fillNetworkSelect = fillNetworkSelect;
})();
