/* Hearth – Admin-Logik */

// Sprache sofort aus localStorage anwenden (verhindert Flackern)
if (typeof applyLang === 'function') applyLang(localStorage.getItem('hearth-lang') || 'de');

// ---------- Navigation ----------
// Seitenleiste (ab 1024 px) und fünf Tabs unten (Handy). Jede Seite hat eine
// Adresse (#containers …), damit Zurück und Neu laden funktionieren.
if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
const VIEWS = ['overview', 'containers', 'store', 'images', 'proxy', 'firewall', 'vpn', 'dns', 'networks', 'files', 'setup-assistant', 'settings', 'theme-editor', 'community'];
// Tabs unten am Handy: dieselben Gruppen wie in der Seitenleiste. Jede Seite
// gehört zu genau einem Tab; Reiter oben gibt es für die in SUBTABS.
const MOBILE_TABS = {
  overview: ['overview'],
  apps:     ['containers', 'store', 'images', 'community'],
  network:  ['proxy', 'firewall', 'vpn', 'dns', 'networks'],
  files:    ['files'],
  settings: ['settings', 'setup-assistant', 'theme-editor'],
};
const SUBTABS = { apps: ['containers', 'store', 'images'], network: MOBILE_TABS.network };
const _lastInTab = {};
const _scrollPos = {};
// #settings/backup → Seite „settings“, Bereich „backup“
const hashView = () => location.hash.slice(1).split('/')[0];
const hashCat = () => (hashView() === 'settings' ? location.hash.split('/')[1] || '' : '');
const isPhone = () => matchMedia('(max-width: 1023px)').matches;
const VIEW_LOADERS = {
  overview:   () => { renderOverview(); loadVpnStale(); },
  containers: () => { loadContainers(); loadStackGroups(); },
  store:      () => { renderStore(); loadCommunityStacks(); },
  images:     () => loadImages(),
  files:      () => { loadVolumes(); loadFiles(currentPath); },
  proxy:      () => loadProxyAllViews(),
  firewall:   () => loadFirewall(),
  vpn:        () => loadVpn(),
  dns:        () => loadDns(),
  networks:   () => loadNetworks(),
  settings:   () => openSettings(),
  'theme-editor': () => loadThemeEditor(),
  community:  () => loadHub(),
};
let _currentView = null;
// Am Handy nach unten ziehen: lädt die offene Seite neu (js/motion.js)
window.reloadView = () => { if (_currentView === 'overview') loadContainers(); return VIEW_LOADERS[_currentView]?.(); };

// Aktive Markierung gleitet zum Eintrag (0,38 s); ohne Bewegung springt sie.
function moveNavMarker(nav, item, animate) {
  const marker = nav && nav.querySelector(':scope > .nav-marker');
  if (!marker) return;
  if (!item || !item.offsetParent) { marker.style.opacity = '0'; return; }
  if (window.glideMarker) return window.glideMarker(marker, item, animate);
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!animate || reduce || marker.style.opacity !== '1') {
    marker.style.transition = 'none';
    requestAnimationFrame(() => { marker.style.transition = ''; });
  }
  marker.style.transform = `translateY(${item.offsetTop}px)`;
  marker.style.height = item.offsetHeight + 'px';
  marker.style.opacity = '1';
}

function showView(name, { push = true } = {}) {
  if (!VIEWS.includes(name)) name = 'overview';
  const changed = name !== _currentView;
  const before = _currentView;
  if (changed && _currentView === 'theme-editor') window.leaveThemeEditor?.();
  if (changed && _currentView) _scrollPos[_currentView] = window.scrollY;
  _currentView = name;
  document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === 'view-' + name));
  document.querySelectorAll('#nav .nav-item').forEach((a) => {
    const on = a.dataset.view === name;
    a.classList.toggle('active', on);
    if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  const nav = document.getElementById('nav');
  moveNavMarker(nav, nav.querySelector('.nav-item.active'), true);
  const tab = Object.keys(MOBILE_TABS).find((k) => MOBILE_TABS[k].includes(name));
  if (SUBTABS[tab]?.includes(name)) _lastInTab[tab] = name;
  document.querySelectorAll('#mtabs [data-mtab]').forEach((b) => {
    const on = b.dataset.mtab === tab;
    b.classList.toggle('active', on);
    if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
  updateFab(name);
  renderSubtabs(name, SUBTABS[tab], tab);
  placeSysbar(name);
  if (push && hashView() !== name) history.pushState(null, '', '#' + name);
  if (changed) {
    if (before) {
      const order = Object.values(MOBILE_TABS).flat();
      window.animateView?.(document.getElementById('view-' + name), isPhone() ? Math.sign(order.indexOf(name) - order.indexOf(before)) : 0);
    }
    window.scrollTo(0, 0);
    // Ein Hash wie #containers trifft auch ein Element mit dieser ID; der
    // Browser springt sonst nach dem Laden dorthin.
    requestAnimationFrame(() => window.scrollTo(0, 0));
    try { VIEW_LOADERS[name]?.(); } catch (e) { console.error(e); }
    // Zurück: dorthin, wo man auf der Seite war
    if (!push) window.restoreScroll?.(name, _scrollPos[name]);
  }
}

document.addEventListener('click', (e) => {
  const link = e.target.closest('a[data-view], button[data-view]');
  if (!link || e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return;
  e.preventDefault();
  showView(link.dataset.view);
});
window.addEventListener('popstate', () => {
  const same = _currentView === 'settings' && hashView() === 'settings';
  showView(hashView(), { push: false });
  if (same) { if (hashCat()) openSettingsCat(hashCat()); else showSettingsList(); }
});
window.addEventListener('resize', () => {
  const nav = document.getElementById('nav');
  moveNavMarker(nav, nav.querySelector('.nav-item.active'), false);
  const sm = document.getElementById('s-overview');
  moveNavMarker(sm, sm?.querySelector('.s-nav-item.active'), false);
});

// Handy: Der Tab führt zur zuletzt besuchten Seite seiner Gruppe. Ist er schon
// aktiv, geht es erst nach oben, dann zur ersten Seite der Gruppe.
document.getElementById('mtabs').addEventListener('click', (e) => {
  const b = e.target.closest('[data-mtab]');
  if (!b) return;
  const tab = b.dataset.mtab;
  const first = MOBILE_TABS[tab][0];
  if (!b.classList.contains('active')) return showView(_lastInTab[tab] || first);
  if (window.scrollY > 40) return window.scrollTo({ top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  if (tab === 'settings' && _currentView === 'settings') return closeSettingsCat();
  showView(first);
});

// "+" unten rechts (Handy): löst den Primärknopf der Seite aus
const FAB_TARGET = { containers: 'new-container', images: 'pull-image', files: 'fm-upload-btn', proxy: 'add-proxy-btn', firewall: 'fw-add-rule-btn', vpn: 'vpn-add-peer-btn', networks: 'net-add-btn' };
function updateFab(name) {
  const fab = document.getElementById('fab');
  const id = FAB_TARGET[name];
  const target = id && document.getElementById(id);
  fab.hidden = !target || target.style.display === 'none';
  fab.onclick = () => target && target.click();
  if (target) fab.setAttribute('aria-label', target.textContent.trim());
}

// ── Community-Hub ist eine eigene Seite (#community, public/js/community-hub.js)
function openCommunityHub(tab) { if (tab) window.hubSetTab?.(tab); showView('community'); }

document.getElementById('logout').addEventListener('click', async () => {
  await api('POST', '/api/logout');
  location.href = '/login';
});

// ---------- Systemleiste ----------
// CPU, RAM, Speicher, Netzwerk, Temperatur als eine flache Leiste, nur auf
// Übersicht und Container. Ein Element, das zwischen den Seiten wandert.
const MON_HISTORY = 40;
const netRxHistory = Array(MON_HISTORY).fill(0);
const netTxHistory = Array(MON_HISTORY).fill(0);
let _lastMonitor = null;

// "20 T 7 h", "3 h 12 min"
function fmtUptime(secs) {
  const d = Math.floor(secs / 86400);
  const h = Math.floor((secs % 86400) / 3600);
  const m = Math.floor((secs % 3600) / 60);
  if (d > 0) return t('mon.uptimeDH', { d, h });
  if (h > 0) return t('mon.uptimeHM', { h, m });
  return t('mon.uptimeM', { m });
}

function fmtNum(n, digits = 1) {
  return Number(n).toLocaleString(document.documentElement.lang || 'de', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

function sysbarEl() {
  let el = document.getElementById('sysbar');
  if (!el) {
    el = document.createElement('section');
    el.id = 'sysbar';
    el.className = 'sysbar';
    el.setAttribute('aria-label', t('mon.title'));
    el.innerHTML = `
      <div><div class="k" id="sb-cpu-k"></div><div class="v"><b id="sb-cpu">–</b><span id="sb-cpu-sub"></span></div><div class="bar"><i id="sb-cpu-bar"></i></div></div>
      <div><div class="k" id="sb-ram-k"></div><div class="v"><b id="sb-ram">–</b><span id="sb-ram-sub"></span></div><div class="bar"><i id="sb-ram-bar"></i></div></div>
      <div><div class="k" id="sb-disk-k"></div><div class="v"><b id="sb-disk">–</b><span id="sb-disk-sub"></span></div><div class="bar"><i id="sb-disk-bar"></i></div></div>
      <div><div class="k" id="sb-net-k"></div><div class="v"><b id="sb-net">–</b><span id="sb-net-sub"></span></div>
        <svg class="spark" viewBox="0 0 120 16" preserveAspectRatio="none" aria-hidden="true"><polyline id="sb-rx-line" fill="none" stroke="var(--muted)" stroke-width="1.2"/><polyline id="sb-tx-line" fill="none" stroke="var(--accent)" stroke-width="1.2"/></svg></div>
      <div><div class="k" id="sb-temp-k"></div><div class="v"><b id="sb-temp">–</b><span id="sb-temp-sub"></span></div></div>`;
    // Immer im Dokument halten (versteckt, bis eine Seite einen Platz dafür hat),
    // damit updateMonitor die Felder per ID findet.
    el.hidden = true;
    (document.querySelector('.main-inner') || document.body).appendChild(el);
  }
  return el;
}

function placeSysbar(view) {
  const slot = document.querySelector(`#view-${view} [data-sysbar]`);
  const el = sysbarEl();
  if (slot) { if (el.parentNode !== slot) slot.appendChild(el); el.hidden = false; }
  else el.hidden = true;
}

function sparkPoints(data, W, H, maxVal) {
  if (maxVal <= 0) maxVal = 1;
  const step = W / (data.length - 1);
  return data.map((v, i) => `${(i * step).toFixed(1)},${(H - 1 - (v / maxVal) * (H - 2)).toFixed(1)}`).join(' ');
}

function setBar(id, pct) {
  const el = document.getElementById(id);
  if (!el) return;
  el.style.width = Math.max(0, Math.min(100, pct)) + '%';
  el.className = pct > 90 ? 'crit' : pct > 75 ? 'warn' : '';
}

// Haupt-Monitoring-Update (alle 2 s)
async function updateMonitor() {
  let m;
  try { m = await api('GET', '/api/monitor'); } catch (_) { return; }
  _lastMonitor = m;
  sysbarEl();
  const $ = (id) => document.getElementById(id);
  const sys = m.system || {};

  const cpuPct = m.cpu.percent ?? 0;
  $('sb-cpu-k').textContent = t('mon.cpuCores', { n: m.cpu.cores });
  $('sb-cpu').textContent = cpuPct + ' %';
  const la = sys.loadavg || [];
  $('sb-cpu-sub').textContent = la.length ? t('mon.load', { v: fmtNum(la[0], 2) }) : '';
  setBar('sb-cpu-bar', cpuPct);

  const ramPct = m.mem.total ? Math.round((m.mem.used / m.mem.total) * 100) : 0;
  $('sb-ram-k').textContent = t('mon.ram');
  $('sb-ram').textContent = fmtBytes(m.mem.used);
  $('sb-ram-sub').textContent = t('mon.of', { v: fmtBytes(m.mem.total) });
  setBar('sb-ram-bar', ramPct);

  const disks = m.disks || [];
  const dTotal = disks.reduce((a, d) => a + d.total, 0);
  const dUsed = disks.reduce((a, d) => a + d.used, 0);
  $('sb-disk-k').textContent = t('mon.storageAll');
  $('sb-disk').textContent = dTotal ? fmtBytes(dUsed) : '–';
  $('sb-disk-sub').textContent = dTotal ? t('mon.of', { v: fmtBytes(dTotal) }) : t('mon.noDisks');
  setBar('sb-disk-bar', dTotal ? (dUsed / dTotal) * 100 : 0);
  $('sb-disk-k').parentNode.title = disks.map((d) => `${d.mount}: ${fmtBytes(d.used)} / ${fmtBytes(d.total)}`).join('\n');

  const rx = m.net.rxMbps, tx = m.net.txMbps;
  netRxHistory.push(rx); netRxHistory.shift();
  netTxHistory.push(tx); netTxHistory.shift();
  $('sb-net-k').textContent = t('mon.network');
  $('sb-net').textContent = '↓ ' + fmtNum(rx, 2);
  $('sb-net-sub').textContent = '↑ ' + fmtNum(tx, 2) + ' Mbit/s';
  const max = Math.max(...netRxHistory, ...netTxHistory, 0.01);
  $('sb-rx-line').setAttribute('points', sparkPoints(netRxHistory, 120, 16, max));
  $('sb-tx-line').setAttribute('points', sparkPoints(netTxHistory, 120, 16, max));

  const temp = (m.temps || []).slice().sort((a, b) => b.value - a.value)[0];
  $('sb-temp-k').textContent = temp ? t('mon.tempOf', { label: temp.label }) : t('mon.temperature');
  $('sb-temp').textContent = temp ? temp.value + ' °C' : '–';
  $('sb-temp-sub').textContent = sys.uptime ? t('mon.uptimeLabel', { v: fmtUptime(sys.uptime) }) : '';
  const tb = $('sb-temp');
  tb.style.color = temp && temp.value > 80 ? 'var(--danger)' : temp && temp.value > 65 ? 'var(--warn)' : '';

  // Seitenleiste: Servername und Adresse
  if (sys.hostname) $('side-hostname').textContent = sys.hostname;
  if (!$('side-hostip').textContent) $('side-hostip').textContent = location.hostname;
  if (_currentView === 'overview') renderOverviewHead();
}

// hearth.icon is an attacker-controlled Docker label (any image can set it) — only
// allow http(s) URLs or same-origin paths before using it as an <img src>, mirroring
// safeUrl() / appIcon()'s allowlist in guest.js. Anything else falls back to the
// Docker Hub logo lookup instead of being trusted directly.
function safeIconLabel(ic) {
  return (/^https?:\/\//.test(ic) || ic.startsWith('/')) ? ic : null;
}

// ---------- Container ----------
// Tabelle, gruppiert nach Compose-Stack: Name links, Status, Ports, seit
// wann, Aktionen rechts. Am Handy werden die Zeilen zu Karten.
let _containerFilter = '';

async function loadContainers() {
  const box = document.getElementById('containers');
  try {
    const list = await api('GET', '/api/containers');
    _cdListData = list;
    renderContainers();
    renderContainersHead();
    if (_currentView === 'overview') renderOverview();
  } catch (e) {
    // Keine Verbindung: alte Liste bleibt stehen (das Banner graut sie aus).
    if (window.hearthConnection?.isOffline()) return;
    box.innerHTML = `<div class="note danger"><span class="note-text">${esc(e.message)}</span></div>`;
  }
}

function renderContainersHead() {
  const list = _cdListData || [];
  // Wer ständig neu startet, zählt nur dort (zwischendurch meldet Docker „running“)
  const running = list.filter((c) => c.state === 'running' && !c.restartLoop).length;
  const loops = list.filter((c) => c.restartLoop).length;
  const updates = list.filter((c) => _updateMap[c.id]?.hasUpdate).length;
  const parts = [t('containers.subRunning', { n: running }), t('containers.subStopped', { n: list.length - running - loops })];
  if (loops) parts.push(t('containers.subLoop', { n: loops }));
  if (updates) parts.push(t('containers.subUpdates', { n: updates }));
  const sub = document.getElementById('containers-sub');
  if (sub) sub.textContent = list.length ? parts.join(' · ') : '';
  const cnt = document.getElementById('nav-count-containers');
  if (cnt) cnt.textContent = list.length ? String(list.length) : '';
}

function containerStack(c) {
  const l = c.labels || {};
  return l['com.docker.compose.project'] || '';
}

// Die Liste nur neu zeichnen, wenn sich etwas Sichtbares geändert hat (der
// Poll alle 15 s baute sonst jedes Mal alle Zeilen samt Icons neu auf).
let _containersRenderSig = null;
function renderContainers() {
  const box = document.getElementById('containers');
  const all = _cdListData || [];
  const sig = JSON.stringify([_lang, _containerFilter, all, all.map((c) => _updateMap[c.id]?.hasUpdate || false)]);
  if (sig === _containersRenderSig && box.childElementCount) return;
  _containersRenderSig = sig;
  if (!all.length) {
    box.innerHTML = `<div class="empty"><span class="empty-title">${esc(t('containers.empty'))}</span><span>${esc(t('containers.emptyHint'))}</span>
      <button class="btn primary" type="button" onclick="document.getElementById('new-container').click()">${esc(t('containers.new'))}</button></div>`;
    return;
  }
  const q = _containerFilter.trim().toLowerCase();
  const list = q ? all.filter((c) => `${c.name} ${c.image} ${containerStack(c)}`.toLowerCase().includes(q)) : all;
  if (!list.length) { box.innerHTML = `<div class="empty">${esc(t('containers.noMatch', { q: _containerFilter }))}</div>`; return; }
  const groups = new Map();
  for (const c of list) {
    const k = containerStack(c);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(c);
  }
  const keys = [...groups.keys()].sort((a, b) => (a === '') - (b === '') || a.localeCompare(b));
  box.innerHTML = keys.map((k) => {
    const rows = groups.get(k).sort((a, b) => a.name.localeCompare(b.name)).map(containerRow).join('');
    const title = k ? esc(k) : esc(t('containers.noStack'));
    const count = groups.get(k).length;
    return `<section class="page-section">
      <div class="section-head"><h2 class="section-title">${title}</h2><span class="caption">${esc(t('containers.count', { n: count }))}</span></div>
      <table class="t cards"><thead><tr>
        <th scope="col">${esc(t('col.name'))}</th><th scope="col">${esc(t('col.status'))}</th><th scope="col">${esc(t('col.ports'))}</th>
        <th scope="col" class="hide-sm">${esc(t('col.started'))}</th><th scope="col"><span class="sr-only">${esc(t('col.actions'))}</span></th>
      </tr></thead><tbody>${rows}</tbody></table>
    </section>`;
  }).join('');
}

// "Up 2 days (healthy)" → "vor 2 Tagen"
// "vor 3 Wochen" aus einem Zeitpunkt (ms)
function relTime(ms) {
  const secs = (ms - Date.now()) / 1000;
  const units = [['year', 31536000], ['month', 2592000], ['week', 604800], ['day', 86400], ['hour', 3600], ['minute', 60]];
  try {
    const f = new Intl.RelativeTimeFormat(document.documentElement.lang || 'de', { numeric: 'auto' });
    for (const [u, s] of units) if (Math.abs(secs) >= s) return f.format(Math.round(secs / s), u);
    return f.format(0, 'minute');
  } catch (_) { return new Date(ms).toLocaleDateString(); }
}

function containerSince(c) {
  const m = String(c.status || '').match(/^Up (?:(About )?(an?|\d+|Less than a) (second|minute|hour|day|week|month|year)s?)/i);
  if (!m) return c.state === 'running' ? '' : '–';
  const n = /^an?$/i.test(m[2]) ? 1 : /less/i.test(m[2]) ? 1 : Number(m[2]);
  const unit = m[3].toLowerCase();
  try {
    return new Intl.RelativeTimeFormat(document.documentElement.lang || 'de', { numeric: 'auto' }).format(-n, unit);
  } catch (_) { return c.status; }
}

// "Startet ständig neu · 14 Neustarts in 10 Minuten · beendet mit Code 1"
function restartLoopText(loop) {
  const parts = [];
  if (loop.restarts > 1) parts.push(loop.windowMinutes ? t('containers.loopRestartsWindow', { n: loop.restarts, m: loop.windowMinutes }) : t('containers.loopRestarts', { n: loop.restarts }));
  if (loop.exitCode != null) parts.push(t('containers.loopExit', { code: loop.exitCode }));
  return parts.join(' · ');
}

// Update-Cache: { containerId → { hasUpdate, image } }
let _updateMap = {};

const ICON_OPEN = '<svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M9 3h4v4M13 3L7 9"/><path d="M11 9.5V12a1 1 0 01-1 1H4a1 1 0 01-1-1V6a1 1 0 011-1h2.5"/></svg>';
const ICON_LOGS = '<svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 4h10M3 7h10M3 10h7M3 13h5"/></svg>';
const ICON_RESTART = '<svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M13 8a5 5 0 11-1.5-3.6M13 2.5v3h-3"/></svg>';
const ICON_START = '<svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M5 3.5v9l7-4.5z"/></svg>';
const ICON_WHALE = '<svg class="icon icon-lg" aria-hidden="true"><use href="#icon-whale"/></svg>';
const ico = (name, cls = 'icon') => `<svg class="${cls}" aria-hidden="true"><use href="#icon-${name}"/></svg>`;
const ICON_MORE = '<svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><circle cx="3.5" cy="8" r="1"/><circle cx="8" cy="8" r="1"/><circle cx="12.5" cy="8" r="1"/></svg>';

function containerStateText(state) {
  const key = { exited: 'containers.stopped', created: 'containers.stateCreated', paused: 'containers.statePaused', restarting: 'containers.stateRestarting', dead: 'containers.stateDead', removing: 'containers.stateRemoving' }[state];
  return key ? t(key) : state;
}

function containerRow(c) {
  const running = c.state === 'running';
  const seen = new Set();
  const ports = c.ports.filter((p) => {
    if (!p.publicPort) return false;
    const key = `${p.publicPort}→${p.privatePort}`;
    if (seen.has(key)) return false;
    seen.add(key); return true;
  });
  const portText = ports.slice(0, 3).map((p) => `${p.publicPort} → ${p.privatePort}`).join('<span class="m-sep">, </span><br>') +
    (ports.length > 3 ? `<span class="m-sep"> </span><br><span class="faint">+${ports.length - 3}</span>` : '');
  const webUrl = getContainerWebUrl(c);
  const upd = _updateMap[c.id];
  const isSelf = String((c.labels || {})['hearth.self']).toLowerCase() === 'true';
  const badges = (upd?.hasUpdate ? `<button class="badge accent" type="button" data-update-id="${esc(c.id)}" data-update-name="${esc(c.name)}" title="${esc(t('containers.updateNow'))}">${esc(t('containers.update'))}</button>` : '');
  const iconSrc = safeIconLabel((c.labels || {})['hearth.icon'] || '')
    || `/api/dockerhub/logo?image=${encodeURIComponent(c.image.split(':')[0])}`;
  const initial = esc((c.name[0] || '?').toUpperCase());
  let status;
  if (c.restartLoop) {
    status = `<span class="status warn"><svg class="icon icon-sm loop-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M13 8a5 5 0 11-1.5-3.6M13 2.5v3h-3"/></svg>${esc(t('containers.restartLoop'))}</span>
      <div class="sub c-loop-sub">${esc(restartLoopText(c.restartLoop))}</div>`;
  } else if (running) {
    status = `<span class="status ok"><span class="dot"></span>${esc(t('containers.running'))}</span>`;
  } else {
    status = `<span class="status off"><span class="dot"></span>${esc(containerStateText(c.state))}</span>`;
  }
  const actions = [
    webUrl && running ? `<a class="ib" href="${esc(safeUrl(webUrl))}" target="_blank" rel="noopener" data-noopen title="${esc(t('containers.open'))}" aria-label="${esc(t('containers.open'))}">${ICON_OPEN}</a>` : '',
    `<button class="ib" type="button" data-act="logs" title="${esc(t('containers.logs'))}" aria-label="${esc(t('containers.logs'))}">${ICON_LOGS}</button>`,
    !isSelf ? (running
      ? `<button class="ib" type="button" data-act="restart" title="${esc(t('containers.restart'))}" aria-label="${esc(t('containers.restart'))}">${ICON_RESTART}</button>`
      : `<button class="ib" type="button" data-act="start" title="${esc(t('containers.start'))}" aria-label="${esc(t('containers.start'))}">${ICON_START}</button>`) : '',
    `<button class="ib" type="button" data-act="more" title="${esc(t('containers.more'))}" aria-label="${esc(t('containers.more'))}">${ICON_MORE}</button>`,
  ].join('');
  return `
    <tr class="clickable${c.restartLoop ? ' is-loop' : ''}" data-cid="${esc(c.id)}" data-cname="${esc(c.name)}">
      <th scope="row"><div class="name">
        <span class="avatar" data-cid-icon="${esc(c.id)}"><img src="${esc(iconSrc)}" alt="" loading="lazy" onload="this.parentNode.classList.add('has-img')" onerror="this.remove()">${initial}</span>
        <div class="name-main"><div><span class="title">${esc(c.name)}</span> ${badges}${isSelf ? ` <span class="badge">${esc(t('containers.system'))}</span>` : ''}</div>
        <div class="sub mono" title="${esc(c.image)}">${esc(c.image)}</div></div></div></th>
      <td data-label="${esc(t('col.status'))}">${status}</td>
      <td data-label="${esc(t('col.ports'))}" class="mono c-ports${portText ? '' : ' none'}">${portText || '<span class="faint">–</span>'}</td>
      <td class="hide-sm">${esc(containerSince(c))}</td>
      <td><div class="actions">${actions}</div></td>
    </tr>`;
}

document.getElementById('containers-search').addEventListener('input', (e) => { _containerFilter = e.target.value; renderContainers(); });

document.getElementById('containers').addEventListener('click', async (e) => {
  if (e.target.closest('[data-noopen]')) return;
  const upd = e.target.closest('[data-update-id]');
  if (upd) { e.stopPropagation(); updateContainer(upd.dataset.updateId, upd.dataset.updateName); return; }
  const row = e.target.closest('[data-cid]');
  if (!row) return;
  const act = e.target.closest('[data-act]')?.dataset.act;
  const { cid, cname } = row.dataset;
  if (act === 'logs') return openLogs(cid, cname);
  if (act === 'restart' || act === 'start') {
    const btn = e.target.closest('[data-act]');
    btn.disabled = true;
    try {
      await api('POST', `/api/containers/${cid}/${act}`);
      toast(t(act === 'restart' ? 'toast.restarted' : 'toast.started', { name: cname }));
    } catch (err) { showDockerError(err.message); }
    btn.disabled = false;
    return loadContainers();
  }
  openContainerDetail(cid, cname);
});

// ---------- Container-Detail-Modal ----------
let _cdCurrentId = null;
let _cdListData  = null;

function getContainerWebUrl(c) {
  const l = c.labels || {};
  if (l['hearth.url']) return l['hearth.url'];
  const pub = (c.ports || []).filter((p) => p.publicPort);
  if (!pub.length) return null;
  const tcpPub = pub.filter((p) => p.type !== 'udp');
  let port = (tcpPub[0] || pub[0]).publicPort;
  if (l['hearth.port']) {
    const m = pub.find((p) => String(p.privatePort) === l['hearth.port']);
    if (m) port = m.publicPort;
  }
  const scheme = l['hearth.scheme'] || 'http';
  return `${scheme}://${location.hostname}:${port}`;
}

function openContainerDetail(id, name) {
  _cdCurrentId = id;
  // Info aus der Liste nehmen (schnell, kein Extra-Request)
  const c = (_cdListData || []).find((x) => x.id === id) || { id, name, state: '?', image: '?', status: '?', ports: [], labels: {} };
  const running = c.state === 'running';

  document.getElementById('cd-title').textContent = c.name;
  document.getElementById('cd-name-label').textContent = c.name;

  const pill = document.getElementById('cd-pill');
  pill.className = `pill ${running ? 'running' : 'stopped'}`;
  pill.innerHTML = `<span class="dot"></span>${running ? 'running' : c.state}`;

  // Guest visibility toggle
  document.getElementById('cd-guest-visible').checked = c.guestVisible !== false;

  document.getElementById('cd-m-image').textContent  = c.image;
  document.getElementById('cd-m-status').textContent = c.status;
  document.getElementById('cd-m-id').textContent     = c.shortId || id.slice(0, 12);
  const portText = (c.ports || []).filter((p) => p.publicPort).map((p) => `${p.publicPort}→${p.privatePort}`).join(', ') || '–';
  document.getElementById('cd-m-ports').textContent  = portText;

  // Stop/Start-Button
  const toggleBtn = document.getElementById('cd-toggle-btn');
  if (running) { toggleBtn.textContent = t('cd.stop'); toggleBtn.className = 'btn sm'; }
  else         { toggleBtn.textContent = t('cd.start'); toggleBtn.className = 'btn sm primary'; }

  // Öffnen-Button
  const openBtn = document.getElementById('cd-open-btn');
  const webUrl  = getContainerWebUrl(c);
  openBtn.style.display = webUrl ? '' : 'none';
  openBtn.onclick = () => window.open(safeUrl(webUrl), '_blank');

  // Edit-View ausblenden
  document.getElementById('cd-info-view').style.display  = '';
  document.getElementById('cd-edit-view').style.display  = 'none';

  openModal('modal-cd');
}

// Helfer für Edit-Form-Zeilen (mit Pre-fill)
function edPortRow(host = '', container = '', proto = 'tcp') {
  const d = document.createElement('div');
  d.style.cssText = 'display:grid;grid-template-columns:1fr 1fr auto auto;gap:8px;margin-bottom:8px';
  d.innerHTML = `
    <input class="input" placeholder="Host Port" data-k="host" value="${esc(String(host))}" />
    <input class="input" placeholder="Container Port" data-k="container" value="${esc(String(container))}" />
    <select class="input" data-k="proto" style="padding:10px 6px">
      <option value="tcp" ${proto === 'tcp' ? 'selected' : ''}>TCP</option>
      <option value="udp" ${proto === 'udp' ? 'selected' : ''}>UDP</option>
    </select>
    <button class="iconbtn danger" type="button" onclick="this.parentNode.remove()" aria-label="Entfernen" title="Entfernen"><svg class="icon" aria-hidden="true"><use href="#icon-x"/></svg></button>`;
  return d;
}

function edVolRow(host = '', container = '') {
  const d = document.createElement('div');
  d.className = 'pair'; d.style.marginBottom = '8px';
  d.innerHTML = `
    <input class="input" placeholder="/host/path" data-k="host" value="${esc(host)}" />
    <input class="input" placeholder="/container/path" data-k="container" value="${esc(container)}" />
    <button class="iconbtn danger" type="button" onclick="this.parentNode.remove()" aria-label="Entfernen" title="Entfernen"><svg class="icon" aria-hidden="true"><use href="#icon-x"/></svg></button>`;
  return d;
}

function edKvRow(k = '', v = '', kPh = 'KEY', vPh = 'value') {
  const d = document.createElement('div');
  d.className = 'pair'; d.style.marginBottom = '8px';
  d.innerHTML = `
    <input class="input" placeholder="${kPh}" data-k="key" value="${esc(k)}" />
    <input class="input" placeholder="${vPh}" data-k="value" value="${esc(v)}" />
    <button class="iconbtn danger" type="button" onclick="this.parentNode.remove()" aria-label="Entfernen" title="Entfernen"><svg class="icon" aria-hidden="true"><use href="#icon-x"/></svg></button>`;
  return d;
}

function collectEdit(builderId, mapper) {
  return [...document.getElementById(builderId).children]
    .map((row) => { const o = {}; row.querySelectorAll('[data-k]').forEach((i) => (o[i.dataset.k] = i.value.trim())); return mapper(o); })
    .filter(Boolean);
}

// "Bearbeiten" — lädt vollständige Container-Inspektion und füllt Formular
document.getElementById('cd-edit-btn').addEventListener('click', async () => {
  const btn = document.getElementById('cd-edit-btn');
  btn.textContent = t('mon.loading'); btn.disabled = true;
  try {
    const inspect = await api('GET', `/api/containers/${_cdCurrentId}`);
    populateEditForm(inspect);
    document.getElementById('cd-info-view').style.display = 'none';
    document.getElementById('cd-edit-view').style.display = '';
  } catch (e) {
    showDockerError(e.message);
  } finally {
    btn.textContent = t('cd.edit'); btn.disabled = false;
  }
});

function populateEditForm(ins) {
  const [imgName, imgTag] = (ins.Config?.Image || '').split(':');
  document.getElementById('cd-image').value    = imgName || '';
  document.getElementById('cd-tag').value      = imgTag  || 'latest';
  document.getElementById('cd-cname').value    = (ins.Name || '').replace(/^\//, '');
  document.getElementById('cd-hostname').value = ins.Config?.Hostname || '';
  document.getElementById('cd-restart').value  = ins.HostConfig?.RestartPolicy?.Name || 'unless-stopped';
  document.getElementById('cd-privileged').checked = !!ins.HostConfig?.Privileged;

  // Network mode (strip leading / for custom networks)
  const nm = ins.HostConfig?.NetworkMode || 'bridge';
  // bridge/host/none und alle eigenen Docker-Netze (public/js/networks.js)
  fillNetworkSelect(document.getElementById('cd-network'), nm);

  // Hearth-Labels
  const l = ins.Config?.Labels || {};
  document.getElementById('cd-hearth-name').value = l['hearth.name'] || '';
  document.getElementById('cd-hearth-icon').value = l['hearth.icon'] || '';
  document.getElementById('cd-hearth-url').value  = l['hearth.url']  || '';

  // Web UI port dropdown — one option per published TCP port, auto-detected
  // port pre-selected unless hearth.port already pins a specific one.
  const portSel = document.getElementById('cd-hearth-port');
  portSel.innerHTML = `<option value="">${t('cd.webPortAuto')}</option>`;
  const bindings = Object.entries(ins.HostConfig?.PortBindings || {});
  for (const [key, binds] of bindings) {
    const [containerPort, proto] = key.split('/');
    const hostPort = binds?.[0]?.HostPort;
    if (!hostPort || proto === 'udp') continue;
    const opt = document.createElement('option');
    opt.value = containerPort;
    opt.textContent = `${hostPort} → ${containerPort}`;
    portSel.appendChild(opt);
  }
  portSel.value = l['hearth.port'] || '';

  // Ports
  const portsBox = document.getElementById('cd-ports');
  portsBox.innerHTML = '';
  for (const [key, bindings] of Object.entries(ins.HostConfig?.PortBindings || {})) {
    const [cp, proto] = key.split('/');
    const hp = bindings?.[0]?.HostPort || '';
    portsBox.appendChild(edPortRow(hp, cp, proto || 'tcp'));
  }

  // Volumes — read from the normalized Mounts view, not HostConfig.Binds:
  // Binds only reflects mounts declared with the legacy `-v` syntax, and
  // misses anything set up via Compose's long-form `volumes:` (source/
  // target), which is how CasaOS and most Compose stacks declare them.
  // Building this list from Binds meant submitting the edit form (even
  // just to bump an image tag) silently dropped every such mount.
  const volsBox = document.getElementById('cd-vols');
  volsBox.innerHTML = '';
  for (const m of ins.Mounts || []) {
    const host = m.Type === 'volume' ? m.Name : m.Source;
    volsBox.appendChild(edVolRow(host, m.Destination));
  }

  // Env
  const envBox = document.getElementById('cd-envs');
  envBox.innerHTML = '';
  for (const e of ins.Config?.Env || []) {
    const idx = e.indexOf('=');
    envBox.appendChild(edKvRow(idx >= 0 ? e.slice(0, idx) : e, idx >= 0 ? e.slice(idx + 1) : ''));
  }

  // Custom labels (skip internal Docker/hearth ones)
  const labelsBox = document.getElementById('cd-labels');
  labelsBox.innerHTML = '';
  const skipPrefixes = ['org.opencontainers', 'hearth.', 'maintainer', 'com.docker'];
  for (const [k, v] of Object.entries(l)) {
    if (skipPrefixes.some((p) => k.startsWith(p))) continue;
    labelsBox.appendChild(edKvRow(k, v, 'label key', 'value'));
  }
}

// Add-Buttons im Edit-Formular
document.getElementById('cd-add-port').onclick  = () => document.getElementById('cd-ports').appendChild(edPortRow());
document.getElementById('cd-add-vol').onclick   = () => document.getElementById('cd-vols').appendChild(edVolRow());
document.getElementById('cd-add-env').onclick   = () => document.getElementById('cd-envs').appendChild(edKvRow());
document.getElementById('cd-add-label').onclick = () => document.getElementById('cd-labels').appendChild(edKvRow('', '', 'label key', 'value'));

// Cancel Edit → zurück zur Info-View
document.getElementById('cd-edit-cancel').addEventListener('click', () => {
  document.getElementById('cd-info-view').style.display = '';
  document.getElementById('cd-edit-view').style.display = 'none';
});

// Speichern & neu starten
document.getElementById('cd-save-btn').addEventListener('click', async () => {
  const imgName = document.getElementById('cd-image').value.trim();
  const imgTag  = document.getElementById('cd-tag').value.trim() || 'latest';
  if (!imgName) { toast(t('cd.imageRequired'), 'error'); return; }

  // Hearth-Labels aus den Form-Feldern + custom labels
  const hearthLabels = [];
  const hn = document.getElementById('cd-hearth-name').value.trim();
  const hi = document.getElementById('cd-hearth-icon').value.trim();
  const hp = document.getElementById('cd-hearth-port').value.trim();
  const hu = document.getElementById('cd-hearth-url').value.trim();
  if (hn) hearthLabels.push({ key: 'hearth.name', value: hn });
  if (hi) hearthLabels.push({ key: 'hearth.icon', value: hi });
  if (hp) hearthLabels.push({ key: 'hearth.port', value: hp });
  if (hu) hearthLabels.push({ key: 'hearth.url',  value: hu });

  const customLabels = collectEdit('cd-labels', (l) => l.key ? l : null);
  const allLabels = [...hearthLabels, ...customLabels];

  const payload = {
    image:      `${imgName}:${imgTag}`,
    name:       document.getElementById('cd-cname').value.trim() || undefined,
    hostname:   document.getElementById('cd-hostname').value.trim() || undefined,
    network:    document.getElementById('cd-network').value,
    restart:    document.getElementById('cd-restart').value,
    privileged: document.getElementById('cd-privileged').checked,
    ports:   collectEdit('cd-ports',  (p) => p.container ? p : null),
    volumes: collectEdit('cd-vols',   (v) => v.host && v.container ? v : null),
    env:     collectEdit('cd-envs',   (e) => e.key ? e : null),
    labels:  allLabels,
  };

  const btn = document.getElementById('cd-save-btn');
  btn.disabled = true; btn.textContent = 'Saving…';
  try {
    await api('PUT', `/api/containers/${_cdCurrentId}`, payload);
    toast(t('cd.saved'));
    closeModal('modal-cd');
    loadContainers();
  } catch (e) {
    showDockerError(e.message);
  } finally {
    btn.disabled = false; btn.textContent = t('cd.save');
  }
});

// Stop/Start/Restart/Delete aus dem Info-Footer
async function cdContainerAction(act) {
  try {
    if (act === 'delete') {
      const name = document.getElementById('cd-name-label').textContent;
      if (!await hearthConfirm({ title: t('containers.confirmRemove', { name }), confirm: t('confirm.delete') })) return;
      await api('DELETE', `/api/containers/${_cdCurrentId}?force=true`);
      toast(t('toast.containerDeleted'));
      closeModal('modal-cd');
    } else {
      await api('POST', `/api/containers/${_cdCurrentId}/${act}`);
      toast(t('toast.actionDone', { act }));
      closeModal('modal-cd');
    }
    loadContainers();
  } catch (e) { showDockerError(e.message); }
}

document.getElementById('cd-guest-visible').addEventListener('change', async function () {
  try {
    await api('POST', `/api/containers/${_cdCurrentId}/guest-visibility`, { visible: this.checked });
    toast(this.checked ? 'Visible on guest page' : 'Hidden from guest page');
  } catch (e) { toast(e.message, 'error'); this.checked = !this.checked; }
});

document.getElementById('cd-toggle-btn').addEventListener('click', () => {
  const running = document.getElementById('cd-pill').classList.contains('running');
  cdContainerAction(running ? 'stop' : 'start');
});
document.getElementById('cd-restart-btn').addEventListener('click', () => cdContainerAction('restart'));
document.getElementById('cd-logs-btn').addEventListener('click', () => {
  const name = document.getElementById('cd-name-label').textContent;
  closeModal('modal-cd');
  openLogs(_cdCurrentId, name);
});
document.getElementById('cd-delete-btn').addEventListener('click', () => cdContainerAction('delete'));

document.getElementById('refresh-containers').addEventListener('click', () => {
  loadContainers();
  updateMonitor();
});

// ---------- ANSI → HTML ----------
function ansiToHtml(text) {
  const FG = { 30:'#555',31:'#e06c75',32:'#98c379',33:'#e5c07b',34:'#61afef',35:'#c678dd',36:'#56b6c2',37:'#abb2bf',
                90:'#666',91:'#ff6b6b',92:'#a9ff68',93:'#ffe168',94:'#74b9ff',95:'#fd79a8',96:'#81ecec',97:'#fff' };
  const BG = { 40:'#000',41:'#800',42:'#080',43:'#880',44:'#008',45:'#808',46:'#088',47:'#ccc' };
  const parts = text.split(/\x1b\[([0-9;]*)m/);
  let out = '', bold = false, fg = null, bg = null;
  for (let i = 0; i < parts.length; i++) {
    if (i % 2 === 0) { out += esc(parts[i]); continue; }
    for (const code of parts[i].split(';').map(Number)) {
      if (code === 0) { bold = false; fg = bg = null; }
      else if (code === 1) bold = true;
      else if (FG[code]) fg = FG[code];
      else if (BG[code]) bg = BG[code];
      else if (code === 39) fg = null;
      else if (code === 49) bg = null;
    }
    const style = [fg ? `color:${fg}` : '', bg ? `background:${bg}` : '', bold ? 'font-weight:bold' : ''].filter(Boolean).join(';');
    out += `</span><span style="${style}">`;
  }
  return `<span>${out}</span>`;
}

// ---------- Logs-Modal ----------
let _logsInterval = null;
let _logsCurrentId = null;

function _stopLogsPolling() {
  if (_logsInterval) { clearInterval(_logsInterval); _logsInterval = null; }
}

async function _fetchAndRenderLogs(id) {
  try {
    const txt = await api('GET', `/api/containers/${id}/logs?tail=300`);
    const pre = document.getElementById('logs-body');
    const atBottom = pre.scrollHeight - pre.scrollTop - pre.clientHeight < 40;
    pre.innerHTML = ansiToHtml(txt || '(keine Ausgabe)');
    if (atBottom) pre.scrollTop = pre.scrollHeight;
  } catch (e) {
    document.getElementById('logs-body').textContent = 'Fehler: ' + e.message;
  }
}

async function openLogs(id, name) {
  _stopLogsPolling();
  _logsCurrentId = id;
  document.getElementById('logs-title').textContent = 'Logs · ' + name;
  document.getElementById('logs-body').innerHTML = '<span style="opacity:.5">Lade…</span>';
  document.getElementById('logs-live').checked = false;
  openModal('modal-logs');
  await _fetchAndRenderLogs(id);
}

document.getElementById('logs-live').addEventListener('change', (e) => {
  _stopLogsPolling();
  if (e.target.checked && _logsCurrentId) {
    _logsInterval = setInterval(() => {
      if (!document.getElementById('modal-logs').classList.contains('open')) {
        _stopLogsPolling();
        document.getElementById('logs-live').checked = false;
        return;
      }
      _fetchAndRenderLogs(_logsCurrentId);
    }, 2000);
  }
});

// ---------- Images ----------
async function pruneImages() {
  if (!await hearthConfirm({ title: 'Ungenutzte Images (<none>:<none>) löschen? Das spart Speicherplatz.', confirm: t('confirm.delete') })) return;
  const btn = document.getElementById('prune-images');
  if (btn) { btn.disabled = true; btn.textContent = 'Räume auf…'; }
  try {
    const r = await api('POST', '/api/images/prune');
    toast(`${r.deleted} Image(s) gelöscht · ${fmtBytes(r.freed)} freigegeben`);
    loadImages();
  } catch (e) { toast(e.message, 'error'); }
  finally { if (btn) { btn.disabled = false; btn.textContent = t('images.prune'); } }
}

async function loadImages() {
  const box = document.getElementById('images');
  try {
    const [list, containers] = await Promise.all([
      api('GET', '/api/images'),
      _cdListData ? Promise.resolve(_cdListData) : api('GET', '/api/containers').catch(() => []),
    ]);
    if (!_cdListData) _cdListData = containers;
    if (!list.length) {
      box.innerHTML = `<div class="empty">${t('images.empty')}</div>`;
      return;
    }
    const used = new Map();
    for (const c of _cdListData || []) {
      if (!c.imageId) continue;
      if (!used.has(c.imageId)) used.set(c.imageId, []);
      used.get(c.imageId).push(c);
    }
    const total = list.reduce((a, i) => a + (i.size || 0), 0);
    const unused = list.filter((i) => !used.has(i.id)).length;
    const sub = document.getElementById('images-sub');
    if (sub) sub.textContent = t('images.sub', { n: list.length, size: fmtBytes(total), unused });
    box.innerHTML = `<table class="t cards"><thead><tr>
        <th scope="col">${esc(t('images.colImage'))}</th><th scope="col">${esc(t('images.colTag'))}</th>
        <th scope="col">${esc(t('images.colSize'))}</th><th scope="col">${esc(t('col.created'))}</th>
        <th scope="col">${esc(t('images.colUsedBy'))}</th><th scope="col"><span class="sr-only">${esc(t('col.actions'))}</span></th>
      </tr></thead><tbody>${list.map((img) => {
        const ref = img.tags[0] || '';
        const colon = ref.lastIndexOf(':');
        const repo = ref ? ref.slice(0, colon > 0 ? colon : undefined) : t('images.untagged');
        const tag = colon > 0 ? ref.slice(colon + 1) : '';
        const more = img.tags.length > 1 ? ` <span class="faint">+${img.tags.length - 1}</span>` : '';
        const users = used.get(img.id) || [];
        const usedHtml = users.length
          ? users.map((c) => `<a href="#" data-img-container="${esc(c.id)}">${esc(c.name)}</a>`).join(', ')
          : `<span class="faint">${esc(t('images.unused'))}</span>`;
        const created = img.created ? relTime(img.created * 1000) : '–';
        return `<tr>
          <th scope="row"><div class="name"><div class="name-main"><div class="title">${esc(repo)}</div><div class="sub mono">${esc(img.id.slice(0, 19))}…</div></div></div></th>
          <td data-label="${esc(t('images.colTag'))}"><span class="mono">${esc(tag || '–')}</span>${more}</td>
          <td data-label="${esc(t('images.colSize'))}"><span class="mono">${fmtBytes(img.size)}</span></td>
          <td data-label="${esc(t('col.created'))}"><span class="muted">${esc(created)}</span></td>
          <td data-label="${esc(t('images.colUsedBy'))}">${usedHtml}</td>
          <td><div class="actions"><button class="ib danger" type="button" data-img="${esc(img.id)}" aria-label="${esc(t('images.delete'))}" title="${esc(t('images.delete'))}">${ico('trash')}</button></div></td>
        </tr>`;
      }).join('')}</tbody></table>`;
  } catch (e) {
    box.innerHTML = `<div class="empty">${esc(e.message)}</div>`;
  }
}

document.getElementById('images').addEventListener('click', async (e) => {
  const link = e.target.closest('[data-img-container]');
  if (link) { e.preventDefault(); openContainerDetail(link.dataset.imgContainer); return; }
  const btn = e.target.closest('[data-img]');
  if (!btn) return;
  if (!await hearthConfirm({ title: t('images.confirmRemove'), confirm: t('confirm.delete') })) return;
  try {
    await api('DELETE', `/api/images/${encodeURIComponent(btn.dataset.img)}?force=true`);
    toast(t('toast.imageDeleted'));
    loadImages();
  } catch (err) {
    showDockerError(err.message);
  }
});

document.getElementById('pull-image').addEventListener('click', async () => {
  const image = prompt(t('images.pullPrompt'));
  if (!image) return;
  const btn = document.getElementById('pull-image');
  btn.disabled = true;
  btn.textContent = t('images.pulling');
  toast(t('toast.imagePulling', { image }), 'info');
  try {
    await api('POST', '/api/images/pull', { image });
    toast(t('toast.imagePulled', { image }));
    loadImages();
  } catch (err) {
    showDockerError(err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = t('images.pull');
  }
});

// ---------- Dateimanager ----------
let currentPath = '/';
let fileClipboard = null; // { action: 'copy'|'cut', items: [{ path, name }] }
// Auswahl im aktuellen Ordner (Pfade); fileItems in Anzeigereihenfolge
const fileSel = new Set();
let fileItems = [];
let fileSelAnchor = null;
const fileNav = { history: ['/'], idx: 0 };

function navigate(p) {
  if (p === currentPath) return;
  fileNav.history = fileNav.history.slice(0, fileNav.idx + 1);
  fileNav.history.push(p);
  fileNav.idx = fileNav.history.length - 1;
  loadFiles(p);
}

function navigateBack() {
  if (fileNav.idx <= 0) return;
  fileNav.idx--;
  loadFiles(fileNav.history[fileNav.idx]);
}

function navigateForward() {
  if (fileNav.idx >= fileNav.history.length - 1) return;
  fileNav.idx++;
  loadFiles(fileNav.history[fileNav.idx]);
}

function navigateUp() {
  if (currentPath === '/') return;
  const parent = currentPath.split('/').slice(0, -1).join('/') || '/';
  navigate(parent);
}

document.addEventListener('mousedown', (e) => {
  if (!document.getElementById('view-files').classList.contains('active')) return;
  if (e.button === 3 || e.button === 4) e.preventDefault();
});
document.addEventListener('mouseup', (e) => {
  if (!document.getElementById('view-files').classList.contains('active')) return;
  if (e.button === 3) { e.preventDefault(); navigateBack(); }
  if (e.button === 4) { e.preventDefault(); navigateForward(); }
});

document.getElementById('fm-back').addEventListener('click', navigateBack);
document.getElementById('fm-forward').addEventListener('click', navigateForward);
document.getElementById('fm-up').addEventListener('click', navigateUp);

function renderCrumbs() {
  const parts = currentPath.split('/').filter(Boolean);
  let acc = '';
  let html = `<a href="#" class="crumb-home" data-path="/" title="${esc(t('files.home'))}" aria-label="${esc(t('files.home'))}">${ico('home')}</a>`;
  parts.forEach((p) => {
    acc += '/' + p;
    html += ` <span class="crumb-sep">/</span> <a href="#" data-path="${esc(acc)}">${esc(p)}</a>`;
  });
  document.getElementById('crumbs').innerHTML = html;
}

document.getElementById('crumbs').addEventListener('click', (e) => {
  const a = e.target.closest('[data-path]');
  if (!a) return;
  e.preventDefault();
  navigate(a.dataset.path);
});

function updateSidebarActive() {
  const items = [...document.querySelectorAll('.fm-vol-item')];
  const inside = (vp) => currentPath === vp || currentPath.startsWith(vp + '/');
  // Die Wurzel ist nur aktiv, wenn man in keinem anderen Laufwerk steckt.
  const inDrive = items.some((i) => !i.dataset.volRoot && inside(i.dataset.volPath));
  items.forEach((item) => {
    const vp = item.dataset.volPath;
    item.classList.toggle('active', item.dataset.volRoot ? !inDrive : !!vp && inside(vp));
  });
}

async function loadVolumes() {
  const box = document.getElementById('fm-volumes');
  try {
    const data = await api('GET', '/api/files/volumes');
    if (!data.volumes || !data.volumes.length) {
      box.innerHTML = '';
      return;
    }
    box.innerHTML = data.volumes.map((v) => {
      const pct = v.total > 0 ? Math.min(100, Math.round((v.used / v.total) * 100)) : 0;
      const usedStr = v.total > 0 ? fmtBytes(v.used) + ' / ' + fmtBytes(v.total) : '';
      const bar = v.total > 0
        ? `<div class="fm-vol-bar"><div class="fm-vol-bar-fill" style="width:${pct}%"></div></div>`
        : '';
      // Die Wurzel ist bei FILES_ROOT=/host die Systemplatte, sonst einfach „Alle Dateien“.
      const name = v.root
        ? t(data.filesRoot === '/host' ? 'files.vol.system' : 'files.vol.root')
        : v.name;
      const isActive = v.root
        ? !data.volumes.some((o) => !o.root && (currentPath === o.path || currentPath.startsWith(o.path + '/')))
        : currentPath === v.path || currentPath.startsWith(v.path + '/');
      const tip = v.root ? data.filesRoot : v.path + (v.fstype ? ' · ' + v.fstype : '');
      return `<div class="fm-vol-item${isActive ? ' active' : ''}" data-vol-path="${esc(v.path)}" data-vol-root="${v.root ? '1' : ''}" title="${esc(tip)}">
        ${ico('hdd', 'icon fm-vol-icon')}
        <div class="fm-vol-info">
          <div class="fm-vol-name">${esc(name)}</div>
          ${usedStr ? `<div class="fm-vol-usage">${usedStr}</div>` : ''}
          ${bar}
        </div>
      </div>`;
    }).join('');
  } catch (_) {
    document.getElementById('fm-volumes').innerHTML = '';
  }
}

document.getElementById('fm-volumes').addEventListener('click', (e) => {
  const item = e.target.closest('[data-vol-path]');
  if (!item) return;
  navigate(item.dataset.volPath);
});

function getFileIconClass(name, isDir) {
  if (isDir) return 'dir';
  const ext = (name.includes('.') ? name.split('.').pop() : '').toLowerCase();
  if (['jpg','jpeg','png','gif','svg','webp','bmp','ico','tiff','avif','heic'].includes(ext)) return 'img';
  if (['mp4','mkv','avi','mov','webm','flv','wmv','m4v','ts'].includes(ext)) return 'vid';
  if (['mp3','flac','wav','ogg','m4a','aac','opus','wma'].includes(ext)) return 'aud';
  if (['zip','tar','gz','bz2','7z','rar','xz','zst','lz4','tgz'].includes(ext)) return 'arc';
  if (['js','ts','jsx','tsx','py','go','sh','bash','zsh','json','yaml','yml','toml','php','rb','c','cpp','h','hpp','html','css','java','rs','lua','r','swift','kt','cs','vue','xml','env','conf','cfg'].includes(ext)) return 'code';
  if (['pdf','doc','docx','xls','xlsx','ppt','pptx','txt','md','csv','rtf','odt','ods'].includes(ext)) return 'doc';
  return '';
}

const FILE_ICONS = { dir: 'folder-solid', img: 'file-image', vid: 'file-video', aud: 'file-audio', arc: 'file-archive', code: 'file-code', doc: 'file-text', '': 'file-blank' };

// Besitzer, den Hearth neuen Dateien gibt („uid:gid“)
let _fileOwner = '1000:1000';

// Wem ein Eintrag gehört, wenn es nicht der eingestellte Besitzer ist
function foreignOwner(f) {
  if (f.uid == null || `${f.uid}:${f.gid}` === _fileOwner) return '';
  return f.uid === 0 && f.gid === 0 ? 'root' : `${f.uid}:${f.gid}`;
}

async function loadFiles(p) {
  const next = p || '/';
  if (next !== currentPath) { fileSel.clear(); fileSelAnchor = null; }
  currentPath = next;
  fileItems = [];
  updateFileNavBtns();
  renderCrumbs();
  updateSidebarActive();
  const box = document.getElementById('files');
  box.innerHTML = `<div class="empty" style="padding:24px 20px">${hearthSpinner(28)}</div>`;
  try {
    const data = await api('GET', '/api/files?path=' + encodeURIComponent(currentPath));
    if (data.owner) _fileOwner = `${data.owner.uid}:${data.owner.gid}`;
    if (!data.items.length) {
      box.innerHTML = `<div class="empty">${t('files.empty')}</div>`;
      return;
    }
    fileItems = data.items.map((f) => ({ ...f, path: (currentPath === '/' ? '' : currentPath) + '/' + f.name }));
    const present = new Set(fileItems.map((f) => f.path));
    [...fileSel].forEach((x) => { if (!present.has(x)) fileSel.delete(x); });
    box.innerHTML = fileListHead() + data.items.map(fileRow).join('');
    updateFileSel();
  } catch (e) {
    box.innerHTML = `<div class="empty">${esc(e.message)}</div>`;
  }
}

function fileListHead() {
  const b = (act, icon, key, cls = 'ib') => { const l = esc(t(key, { owner: _fileOwner })); return `<button class="${cls}" type="button" data-bulk="${act}" title="${l}" aria-label="${l}">${ico(icon)}</button>`; };
  return `<div class="fm-list-head" id="fm-list-head">
    <label class="fm-check"><input type="checkbox" id="fm-sel-all" aria-label="${esc(t('files.selectAll'))}"></label>
    <div class="fm-sel-info" id="fm-sel-info" aria-live="polite"></div>
    <div class="fm-sel-actions" id="fm-sel-actions" hidden>
      ${b('edit', 'file-pen', 'files.edit')}${b('rn', 'pencil', 'files.rename')}${b('dl', 'download', 'files.downloadSelection')}${b('cp', 'copy', 'files.copy')}${b('cut', 'scissors', 'files.cut')}${b('own', 'user', 'files.own')}${b('del', 'trash', 'files.delete', 'ib danger')}
      <span class="fm-sel-sep" aria-hidden="true"></span>${b('clear', 'x', 'files.clearSelection')}
    </div>
  </div>`;
}

function updateFileSel() {
  const n = fileSel.size;
  document.querySelectorAll('#files .fm-file-row').forEach((row) => {
    const on = fileSel.has(row.dataset.path);
    row.classList.toggle('selected', on);
    row.setAttribute('aria-selected', on ? 'true' : 'false');
    const cb = row.querySelector('.fm-check input');
    if (cb) cb.checked = on;
  });
  const all = document.getElementById('fm-sel-all');
  if (all) { all.checked = n > 0 && n === fileItems.length; all.indeterminate = n > 0 && n < fileItems.length; }
  const head = document.getElementById('fm-list-head');
  if (head) head.classList.toggle('has-sel', n > 0);
  const info = document.getElementById('fm-sel-info');
  if (info) info.textContent = n ? t('files.selected', { n }) : t('files.itemCount', { n: fileItems.length });
  const acts = document.getElementById('fm-sel-actions');
  if (acts) {
    acts.hidden = !n;
    const one = n === 1 ? fileItems.find((f) => fileSel.has(f.path)) : null;
    acts.querySelector('[data-bulk="rn"]').hidden = !one;
    acts.querySelector('[data-bulk="edit"]').hidden = !(one && isEditable(one.name, one.isDir));
  }
}

function updateFileNavBtns() {
  document.getElementById('fm-back').disabled = fileNav.idx <= 0;
  document.getElementById('fm-forward').disabled = fileNav.idx >= fileNav.history.length - 1;
  document.getElementById('fm-up').disabled = currentPath === '/';
}

function setFileSel(paths, on) {
  paths.forEach((p) => (on ? fileSel.add(p) : fileSel.delete(p)));
  updateFileSel();
}

// Umschalt+Klick: alles zwischen dem letzten Klick und diesem
function selectFileRange(toPath) {
  const order = fileItems.map((f) => f.path);
  const a = order.indexOf(fileSelAnchor), b = order.indexOf(toPath);
  if (a < 0 || b < 0) return setFileSel([toPath], !fileSel.has(toPath));
  setFileSel(order.slice(Math.min(a, b), Math.max(a, b) + 1), true);
}

function selectedFileItems() {
  return fileItems.filter((f) => fileSel.has(f.path)).map((f) => ({ path: f.path, name: f.name }));
}

function setFileClipboard(action, items) {
  if (!items.length) return;
  fileClipboard = { action, items };
  const btn = document.getElementById('fm-paste-btn');
  btn.style.display = '';
  btn.textContent = items.length > 1 ? t('files.pasteN', { n: items.length }) : t('files.paste');
  const what = items.length > 1 ? t('files.nItems', { n: items.length }) : items[0].name;
  toast(t(action === 'copy' ? 'toast.copied' : 'toast.cut') + ': ' + what);
}

async function deleteFileItems(items) {
  if (!items.length) return;
  const one = items.length === 1;
  const names = items.slice(0, 5).map((i) => i.name).join(', ') + (items.length > 5 ? ', …' : '');
  if (!await hearthConfirm({
    title: one ? t('files.confirmRemove', { name: items[0].name }) : t('files.confirmRemoveN', { n: items.length }),
    text: one ? undefined : names,
    confirm: t('confirm.delete'),
  })) return;
  let failed = 0;
  for (const it of items) {
    try { await api('DELETE', '/api/files?path=' + encodeURIComponent(it.path)); } catch (_) { failed++; }
  }
  if (failed) toast(t('files.bulkFailed', { n: failed }), 'error');
  else toast(one ? t('toast.fileDeleted') : t('files.deletedN', { n: items.length }));
  loadFiles(currentPath);
}

async function ownFileItems(items) {
  if (!items.length) return;
  const owner = _fileOwner;
  const names = items.slice(0, 5).map((i) => i.name).join(', ') + (items.length > 5 ? ', …' : '');
  const hasDir = items.some((i) => fileItems.find((f) => f.path === i.path)?.isDir);
  const r = await hearthConfirm({
    title: t('files.ownTitle', { owner }),
    text: t('files.ownText', { owner, names }),
    confirm: t('files.ownConfirm'),
    danger: false,
    checkbox: hasDir ? t('files.ownRecursive') : '',
  });
  if (!r) return;
  try {
    const res = await api('POST', '/api/files/owner', { paths: items.map((i) => i.path), recursive: !!r.checked });
    toast(res.taskId ? t('files.ownTask') : t('files.ownDone', { owner }));
  } catch (e) { toast(e.message, 'error'); }
  loadFiles(currentPath);
}

function downloadFileItems(items) {
  if (!items.length) return;
  window.location = '/api/files/download?' + items.map((i) => 'path=' + encodeURIComponent(i.path)).join('&');
}

document.getElementById('files').addEventListener('change', (e) => {
  if (e.target.id === 'fm-sel-all') {
    setFileSel(fileItems.map((f) => f.path), e.target.checked);
    fileSelAnchor = null;
  }
});

// Strg/⌘ A, Esc und Entf im Dateimanager
document.addEventListener('keydown', (e) => {
  if (!document.getElementById('view-files')?.classList.contains('active')) return;
  if (e.target instanceof Element && e.target.closest('input, textarea, select, [contenteditable], dialog, .modal, .overlay')) return;
  if (document.querySelector('.hc-dialog')) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a' && fileItems.length) {
    e.preventDefault();
    setFileSel(fileItems.map((f) => f.path), true);
  } else if (e.key === 'Escape' && fileSel.size) {
    setFileSel([...fileSel], false);
  } else if (e.key === 'Delete' && fileSel.size) {
    e.preventDefault();
    deleteFileItems(selectedFileItems());
  }
});

const _EDITABLE_EXT = new Set([
  'txt','md','json','yaml','yml','env','conf','cfg','ini','sh','bash','py','js','ts',
  'html','css','xml','toml','nginx','gitignore','dockerfile','log','properties','htaccess',
]);

function isEditable(name, isDir) {
  if (isDir) return false;
  const ext = name.split('.').pop().toLowerCase();
  return _EDITABLE_EXT.has(ext) || !name.includes('.');
}

function fileRow(f) {
  const full = (currentPath === '/' ? '' : currentPath) + '/' + f.name;
  const ic = getFileIconClass(f.name, f.isDir);
  const meta = f.isDir ? t('files.folder') : fmtBytes(f.size);
  const own = foreignOwner(f);
  const editBtn = isEditable(f.name, f.isDir)
    ? `<button class="ib" type="button" title="${esc(t('files.edit'))}" aria-label="${esc(t('files.edit'))}" data-edit="${esc(full)}" data-name="${esc(f.name)}">${ico('file-pen')}</button>`
    : '';
  return `
    <div class="fm-file-row" data-path="${esc(full)}" data-isdir="${f.isDir}" data-name="${esc(f.name)}">
      <label class="fm-check"><input type="checkbox" aria-label="${esc(t('files.select', { name: f.name }))}"></label>
      <div class="fm-file-icon ${ic}">${ico(FILE_ICONS[ic] || FILE_ICONS[''], 'icon icon-lg')}</div>
      <div class="fm-file-name" title="${esc(f.name)}">${esc(f.name)}</div>
      <div class="fm-file-meta">${own ? `<span title="${esc(t('files.ownerIs', { owner: own }))}">${esc(own)}</span>&nbsp;· ` : ''}${esc(meta)}&nbsp;·&nbsp;${fmtTime(f.mtime)}</div>
      <div class="fm-file-actions">
        <button class="ib" type="button" title="${esc(t(f.isDir ? 'files.downloadDir' : 'files.download'))}" aria-label="${esc(t(f.isDir ? 'files.downloadDir' : 'files.download'))}" data-dl="${esc(full)}">${ico('download')}</button>
        ${editBtn}
        <button class="ib" type="button" title="${esc(t('files.copy'))}" aria-label="${esc(t('files.copy'))}" data-cp="${esc(full)}" data-name="${esc(f.name)}">${ico('copy')}</button>
        <button class="ib" type="button" title="${esc(t('files.cut'))}" aria-label="${esc(t('files.cut'))}" data-cut="${esc(full)}" data-name="${esc(f.name)}">${ico('scissors')}</button>
        <button class="ib" type="button" title="${esc(t('files.rename'))}" aria-label="${esc(t('files.rename'))}" data-rn="${esc(full)}" data-name="${esc(f.name)}">${ico('pencil')}</button>
        <button class="ib danger" type="button" title="${esc(t('files.delete'))}" aria-label="${esc(t('files.delete'))}" data-del="${esc(full)}" data-name="${esc(f.name)}">${ico('trash')}</button>
      </div>
    </div>`;
}

document.getElementById('files').addEventListener('click', async (e) => {
  const bulk = e.target.closest('[data-bulk]');
  if (bulk) {
    const items = selectedFileItems();
    const act = bulk.dataset.bulk;
    if (act === 'dl') downloadFileItems(items);
    else if (act === 'cp') setFileClipboard('copy', items);
    else if (act === 'cut') setFileClipboard('cut', items);
    else if (act === 'own') ownFileItems(items);
    else if (act === 'del') deleteFileItems(items);
    else if (act === 'clear') setFileSel([...fileSel], false);
    else if ((act === 'rn' || act === 'edit') && items.length === 1) {
      const btn = [...document.querySelectorAll('#files .fm-file-row')].find((r) => r.dataset.path === items[0].path)?.querySelector(act === 'rn' ? '[data-rn]' : '[data-edit]');
      if (btn) btn.click();
    }
    return;
  }
  const row = e.target.closest('.fm-file-row');
  if (!row) return;
  const rp = row.dataset.path;

  // Checkbox: an/aus, mit Umschalt ein Bereich
  if (e.target.closest('.fm-check')) {
    if (e.target.tagName !== 'INPUT') return; // Klick aufs Label löst den Input-Klick aus
    if (e.shiftKey && fileSelAnchor) selectFileRange(rp);
    else setFileSel([rp], e.target.checked);
    fileSelAnchor = rp;
    return;
  }

  if (!e.target.closest('button')) {
    if (e.shiftKey && fileSelAnchor) { e.preventDefault(); selectFileRange(rp); fileSelAnchor = rp; return; }
    if (e.ctrlKey || e.metaKey) { setFileSel([rp], !fileSel.has(rp)); fileSelAnchor = rp; return; }
    if (row.dataset.isdir === 'true') return navigate(rp);
    // Klick auf eine Datei wählt sie aus
    setFileSel([rp], !fileSel.has(rp));
    fileSelAnchor = rp;
    return;
  }

  const dl = e.target.closest('[data-dl]');
  if (dl) {
    window.location = '/api/files/download?path=' + encodeURIComponent(dl.dataset.dl);
    return;
  }

  const ed = e.target.closest('[data-edit]');
  if (ed) {
    openFileEditor(ed.dataset.edit, ed.dataset.name);
    return;
  }

  const cp = e.target.closest('[data-cp]');
  if (cp) {
    setFileClipboard('copy', [{ path: cp.dataset.cp, name: cp.dataset.name }]);
    return;
  }

  const cut = e.target.closest('[data-cut]');
  if (cut) {
    setFileClipboard('cut', [{ path: cut.dataset.cut, name: cut.dataset.name }]);
    return;
  }

  const rn = e.target.closest('[data-rn]');
  if (rn) {
    const newName = prompt(t('files.renamePrompt'), rn.dataset.name);
    if (!newName || newName === rn.dataset.name) return;
    const to = (currentPath === '/' ? '' : currentPath) + '/' + newName;
    try {
      await api('POST', '/api/files/rename', { from: rn.dataset.rn, to });
      toast(t('toast.renamed'));
      loadFiles(currentPath);
    } catch (err) {
      toast(err.message, 'error');
    }
    return;
  }

  const del = e.target.closest('[data-del]');
  if (del) deleteFileItems([{ path: del.dataset.del, name: del.dataset.name }]);
});

document.getElementById('fm-paste-btn').addEventListener('click', async () => {
  if (!fileClipboard) return;
  const { action, items } = fileClipboard;
  let failed = 0, lastErr = '';
  for (const it of items) {
    try {
      if (action === 'copy') {
        await api('POST', '/api/files/copy', { from: it.path, toDir: currentPath, name: it.name });
      } else {
        await api('POST', '/api/files/rename', { from: it.path, to: (currentPath === '/' ? '' : currentPath) + '/' + it.name });
      }
    } catch (err) { failed++; lastErr = err.message; }
  }
  if (failed) toast(items.length > 1 ? t('files.bulkFailed', { n: failed }) : lastErr, 'error');
  else toast(t(action === 'copy' ? 'toast.pasted' : 'toast.moved'));
  if (action === 'cut') {
    fileClipboard = null;
    document.getElementById('fm-paste-btn').style.display = 'none';
  }
  loadFiles(currentPath);
});

document.getElementById('mkdir').addEventListener('click', async () => {
  const name = prompt(t('files.newFolderPrompt'));
  if (!name) return;
  try {
    await api('POST', '/api/files/mkdir', { path: currentPath, name });
    toast(t('toast.folderCreated'));
    loadFiles(currentPath);
  } catch (err) {
    toast(err.message, 'error');
  }
});

// Upload
const dz = document.getElementById('dropzone');
const fileInput = document.getElementById('fileinput');
document.getElementById('fm-upload-btn').addEventListener('click', () => fileInput.click());
dz.addEventListener('click', (e) => { if (e.target !== fileInput) fileInput.click(); });
fileInput.addEventListener('change', () => uploadFiles(fileInput.files));
['dragover', 'dragenter'].forEach((ev) =>
  dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add('drag'); })
);
['dragleave', 'drop'].forEach((ev) =>
  dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove('drag'); })
);
dz.addEventListener('drop', (e) => uploadFiles(e.dataTransfer.files));

async function uploadFiles(fileList) {
  if (!fileList || !fileList.length) return;
  const fd = new FormData();
  fd.append('path', currentPath);
  [...fileList].forEach((f) => fd.append('files', f));
  toast(t('files.uploading', { count: fileList.length }), 'info');
  try {
    const r = await api('POST', '/api/files/upload', fd, true);
    toast(t('toast.filesUploaded', { count: r.count }));
    loadFiles(currentPath);
  } catch (err) {
    toast(err.message, 'error');
  }
  fileInput.value = '';
}

// ---------- Container-Erstellen-Modal ----------
// Bestätigung für Aktionen, die etwas löschen, ersetzen oder abschalten.
// Ersetzt confirm(): Titel als Frage, Erklärung, Knopf sagt, was passiert.
// opts: Text (erste Zeile = Titel, Rest = Erklärung) oder
//       { title, text, confirm, danger = true, typeToConfirm, checkbox }
// Mit checkbox (Beschriftung) kommt { checked } statt true zurück.
function hearthConfirm(opts) {
  if (typeof opts === 'string') {
    const [first, ...rest] = opts.split('\n');
    opts = { title: first, text: rest.join('\n').trim() };
  }
  if (!opts.text && String(opts.title).includes('\n')) {
    const [first, ...rest] = String(opts.title).split('\n');
    opts = { ...opts, title: first, text: rest.join('\n').trim() };
  }
  const { title, text = '', confirm: label = t('confirm.continue'), danger = true, typeToConfirm = '', password = '', checkbox = '' } = opts;
  return new Promise((resolve) => {
    const prevFocus = document.activeElement;
    const bd = document.createElement('div');
    bd.className = 'modal-backdrop open hc-backdrop';
    bd.innerHTML = `<div class="modal hc-dialog" role="alertdialog" aria-modal="true" aria-labelledby="hc-title">
      <div class="modal-head"><h3 id="hc-title"></h3><button class="iconbtn" type="button" data-hc="cancel" aria-label="${esc(t('misc.close'))}">${ico('x')}</button></div>
      ${text || typeToConfirm || password ? `<div class="modal-body"><p class="hc-text"></p>${typeToConfirm ? `<label class="field"><span class="hc-type-label"></span><input class="input mono" autocomplete="off" spellcheck="false"></label>` : ''}${password ? `<label class="field"><span class="hc-type-label"></span><input class="input" type="password" autocomplete="current-password"></label>` : ''}${checkbox ? '<label class="hc-check"><input type="checkbox"><span></span></label>' : ''}</div>` : ''}
      <div class="modal-foot"><button class="btn" type="button" data-hc="cancel"></button><button class="btn ${danger ? 'danger solid' : 'primary'}" type="button" data-hc="ok"></button></div>
    </div>`;
    bd.querySelector('#hc-title').textContent = title;
    const p = bd.querySelector('.hc-text');
    if (p) p.textContent = text;
    bd.querySelector('.modal-foot [data-hc="cancel"]').textContent = t('modal.cancel');
    const ok = bd.querySelector('[data-hc="ok"]');
    ok.textContent = label;
    const check = bd.querySelector('.hc-check input');
    if (check) bd.querySelector('.hc-check span').textContent = checkbox;
    const input = typeToConfirm || password ? bd.querySelector('.hc-dialog .field input') : null;
    if (input && password) {
      // Passwort abfragen: aufgelöst wird mit dem eingegebenen Wert
      bd.querySelector('.hc-type-label').textContent = password;
      ok.disabled = true;
      input.addEventListener('input', () => { ok.disabled = !input.value; });
    } else if (input) {
      bd.querySelector('.hc-type-label').textContent = t('confirm.typeName', { name: typeToConfirm });
      input.placeholder = typeToConfirm;
      ok.disabled = true;
      input.addEventListener('input', () => { ok.disabled = input.value.trim() !== typeToConfirm; });
    }
    const done = (val) => {
      if (val === true && password) val = input.value;
      else if (val === true && check) val = { checked: check.checked };
      document.removeEventListener('keydown', onKey, true);
      bd.remove();
      try { prevFocus?.focus(); } catch (_) {}
      resolve(val);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); done(false); }
      if (e.key === 'Enter' && input && document.activeElement === input && !ok.disabled) { e.preventDefault(); done(true); }
    };
    document.addEventListener('keydown', onKey, true);
    bd.addEventListener('click', (e) => {
      if (e.target === bd) return done(false);
      const b = e.target.closest('[data-hc]');
      if (b) done(b.dataset.hc === 'ok');
    });
    document.body.appendChild(bd);
    (input || bd.querySelector('.modal-foot [data-hc="cancel"]')).focus();
  });
}

function openModal(id) {
  // Einstellungen sind eine eigene Seite, kein Dialog mehr.
  if (id === 'modal-settings') { showView('settings'); return; }
  document.getElementById(id).classList.add('open');
}
function closeModal(id) {
  if (id === 'modal-settings') return;
  document.getElementById(id)?.classList.remove('open');
}
document.querySelectorAll('[data-close]').forEach((b) =>
  b.addEventListener('click', () => b.closest('.modal-backdrop').classList.remove('open'))
);
document.querySelectorAll('.modal-backdrop').forEach((m) =>
  m.addEventListener('click', (e) => {
    if (e.target === m && !m.hasAttribute('data-locked')) m.classList.remove('open');
  })
);


// ── Entwicklermodus ─────────────────────────────────────────────────────
// Einschalten: 7× auf die Versionsnummer (Einstellungen › System) tippen,
// dann mit dem eigenen Passwort bestätigen. Erst dann gibt es die Auswahl
// des Update-Branches. Ausschalten setzt den Branch auf main zurück.
let _devMode = false;
const DEV_TAPS = 7;
let _devTaps = 0, _devTapTimer = null, _devToast = null;
function applyDevMode(on) {
  _devMode = on;
  const row = document.getElementById('s-branch-row');
  if (row) row.hidden = !on;
  const dev = document.getElementById('s-devmode-row');
  if (dev) dev.hidden = !on;
  const v = document.getElementById('s-version');
  if (v) v.setAttribute('aria-label', `${t('settings.version')} ${v.textContent}` + (on ? ` · ${t('devmode.label')}` : ''));
  if (!on) {
    const sel = document.getElementById('s-update-branch');
    if (sel) sel.innerHTML = '<option value="main" selected>main</option>';
  }
}
document.getElementById('s-version')?.addEventListener('click', async () => {
  if (_currentRole && _currentRole !== 'admin') return;
  if (_devMode) { toast(t('devmode.already')); return; }
  clearTimeout(_devTapTimer);
  _devTapTimer = setTimeout(() => { _devTaps = 0; }, 3000);
  _devTaps++;
  const left = DEV_TAPS - _devTaps;
  _devToast?.remove(); _devToast = null;
  if (left > 0) { if (left <= 3) _devToast = toast(t(left === 1 ? 'devmode.left1' : 'devmode.left', { n: left })); return; }
  _devTaps = 0;
  const pw = await hearthConfirm({ title: t('devmode.title'), text: t('devmode.text'), password: t('devmode.password'), confirm: t('devmode.on'), danger: false });
  if (!pw) return;
  try {
    await api('POST', '/api/devmode', { on: true, password: pw });
    toast(t('devmode.onToast'));
    loadSettings();
  } catch (e) { toast(e.message, 'error'); }
});
document.getElementById('s-devmode-off')?.addEventListener('click', async () => {
  if (!await hearthConfirm({ title: t('devmode.offTitle'), text: t('devmode.offText'), confirm: t('devmode.off'), danger: false })) return;
  try {
    await api('POST', '/api/devmode', { on: false });
    applyDevMode(false);
    toast(t('devmode.offToast'));
    setUpdateRowState(null);
  } catch (e) { toast(e.message, 'error'); }
});

// Branch-Wechsel → Update-Zeile auf "Jetzt prüfen" zurücksetzen
document.getElementById('s-update-branch').addEventListener('change', () => setUpdateRowState(null));

function portRow(host = '', container = '', proto = 'tcp') {
  const d = document.createElement('div');
  d.style.cssText = 'display:grid;grid-template-columns:1fr 1fr 80px auto;gap:8px;margin-bottom:8px';
  d.innerHTML = `
    <input class="input" placeholder="Host Port" data-k="host" value="${host}" />
    <input class="input" placeholder="Container Port" data-k="container" value="${container}" />
    <select class="input" data-k="proto" style="padding:10px 6px">
      <option value="tcp" ${proto === 'tcp' ? 'selected' : ''}>TCP</option>
      <option value="udp" ${proto === 'udp' ? 'selected' : ''}>UDP</option>
    </select>
    <button class="iconbtn danger" type="button" onclick="this.parentNode.remove()" aria-label="Entfernen" title="Entfernen"><svg class="icon" aria-hidden="true"><use href="#icon-x"/></svg></button>`;
  return d;
}
function volRow(host = '', container = '') {
  const d = document.createElement('div');
  d.style.cssText = 'display:grid;grid-template-columns:1fr 1fr auto;gap:8px;margin-bottom:8px';
  d.innerHTML = `
    <input class="input" placeholder="/host/path" data-k="host" value="${host}" />
    <input class="input" placeholder="/container/path" data-k="container" value="${container}" />
    <button class="iconbtn danger" type="button" onclick="this.parentNode.remove()" aria-label="Entfernen" title="Entfernen"><svg class="icon" aria-hidden="true"><use href="#icon-x"/></svg></button>`;
  return d;
}
function kvRow(kPh, vPh) {
  const d = document.createElement('div');
  d.style.cssText = 'display:grid;grid-template-columns:1fr 1fr auto;gap:8px;margin-bottom:8px';
  d.innerHTML = `
    <input class="input" placeholder="${kPh}" data-k="key" />
    <input class="input" placeholder="${vPh}" data-k="value" />
    <button class="iconbtn danger" type="button" onclick="this.parentNode.remove()" aria-label="Entfernen" title="Entfernen"><svg class="icon" aria-hidden="true"><use href="#icon-x"/></svg></button>`;
  return d;
}

document.getElementById('add-port').onclick = () =>
  document.getElementById('c-ports').appendChild(portRow());
document.getElementById('add-vol').onclick = () =>
  document.getElementById('c-vols').appendChild(volRow());
document.getElementById('add-env').onclick = () =>
  document.getElementById('c-envs').appendChild(kvRow('KEY', 'wert'));
document.getElementById('add-label').onclick = () =>
  document.getElementById('c-labels').appendChild(kvRow('hearth.name', 'Mein Dienst'));

document.getElementById('new-container').addEventListener('click', () => {
  // Formular zurücksetzen
  ['c-image', 'c-name', 'c-display-name', 'c-icon-field', 'c-web-url'].forEach((id) => {
    const el = document.getElementById(id); if (el) el.value = '';
  });
  ['c-ports', 'c-vols', 'c-envs', 'c-labels'].forEach(
    (id) => (document.getElementById(id).innerHTML = '')
  );
  document.getElementById('c-ports').appendChild(portRow());
  document.getElementById('c-pull').checked = true;
  fillNetworkSelect(document.getElementById('c-network'), 'bridge');
  // Icon-Vorschau zurücksetzen
  ['c-icon-preview', 'c-icon-preview-sm'].forEach((id) => {
    const el = document.getElementById(id); if (el) el.innerHTML = ICON_WHALE;
  });
  // Auf Form-Tab wechseln
  switchCreateTab('form');
  ['docker-run-input', 'compose-input'].forEach((id) => {
    const el = document.getElementById(id); if (el) el.value = '';
  });
  openModal('modal-create');
});

function collect(builderId, mapper) {
  return [...document.getElementById(builderId).children]
    .map((row) => {
      const o = {};
      row.querySelectorAll('[data-k]').forEach((inp) => (o[inp.dataset.k] = inp.value.trim()));
      return o;
    })
    .map(mapper)
    .filter(Boolean);
}

document.getElementById('c-submit').addEventListener('click', async () => {
  const image = document.getElementById('c-image').value.trim();
  if (!image) return toast('Image ist erforderlich', 'error');

  // App-Settings → Hearth-Labels
  const appLabels = [];
  const dispName = document.getElementById('c-display-name')?.value.trim();
  const iconVal  = document.getElementById('c-icon-field')?.value.trim();
  const webUrl   = document.getElementById('c-web-url')?.value.trim();
  if (dispName) appLabels.push({ key: 'hearth.name', value: dispName });
  if (iconVal)  appLabels.push({ key: 'hearth.icon', value: iconVal });
  if (webUrl)   appLabels.push({ key: 'hearth.url',  value: webUrl });

  const payload = {
    image,
    name: document.getElementById('c-name').value.trim(),
    restart: document.getElementById('c-restart').value,
    network: document.getElementById('c-network').value || 'bridge',
    pull: document.getElementById('c-pull').checked,
    ports: collect('c-ports', (p) => (p.container ? { host: p.host, container: p.container, proto: p.proto || 'tcp' } : null)),
    volumes: collect('c-vols', (v) =>
      v.host && v.container ? { host: v.host, container: v.container } : null
    ),
    env: collect('c-envs', (e) => (e.key ? { key: e.key, value: e.value } : null)),
    labels: [
      ...appLabels,
      ...collect('c-labels', (l) => (l.key ? { key: l.key, value: l.value } : null)),
    ],
  };

  const btn = document.getElementById('c-submit');
  btn.disabled = true;
  btn.textContent = t('modal.creating');
  try {
    const r = await api('POST', '/api/containers', payload);
    toast(t('toast.containerCreated'));
    if (r?.autoAssigned?.length) toast(`Port conflict resolved: ${r.autoAssigned.map(p => `→ ${p.host}`).join(', ')}`, 'info');
    closeModal('modal-create');
    loadContainers();
  } catch (err) {
    showDockerError(err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = t('modal.createStart');
  }
});

// ---------- Settings ----------
let _currentRole = null;

let _settingsCat = 'general';
let _settingsGoto = '';
function openSettings(cat) {
  if (_currentView !== 'settings') { _settingsGoto = cat || ''; showView('settings'); return; }
  cat = cat || _settingsGoto;
  _settingsGoto = '';
  setUpdateRowState(null);
  loadSettings();
  if (cat || hashCat()) return openSettingsCat(cat || hashCat());
  openSettingsCat(_settingsCat, { enter: false });
  showSettingsList();
}
document.getElementById('s-lang').addEventListener('change', function () { applyLang(this.value); });

// The nightly time applies to both the Hearth and the Linux auto-update,
// so the time fields stay visible while either of them is on.
function syncAutoUpdateTimeVisibility() {
  const on = document.getElementById('s-autoupdate-enabled').checked
          || document.getElementById('s-autoupdate-linux').checked;
  document.getElementById('s-autoupdate-time').style.display = on ? 'flex' : 'none';
}
document.getElementById('s-autoupdate-enabled').addEventListener('change', syncAutoUpdateTimeVisibility);
document.getElementById('s-autoupdate-linux').addEventListener('change', syncAutoUpdateTimeVisibility);

// Ein Abschnitt zur Zeit; die Markierung im Menü gleitet mit.
// Am Handy ist das Menü eine eigene Liste; ein Bereich öffnet sich darüber und
// hat eine Adresse (#settings/backup), damit Zurück zur Liste führt.
function openSettingsCat(cat, { enter = true } = {}) {
  if (!document.getElementById('s-cat-' + cat)) cat = 'general';
  if (enter && isPhone()) {
    const settingsView = document.getElementById('view-settings');
    if (!settingsView.classList.contains('s-open')) window.slideIn?.(document.getElementById('settings-content'), 1);
    settingsView.classList.add('s-open');
    if (_currentView === 'settings' && hashCat() !== cat) history.pushState({ fromList: !hashCat() }, '', '#settings/' + cat);
    window.scrollTo(0, 0);
  }
  _settingsCat = cat;
  document.querySelectorAll('.s-detail').forEach(el => el.style.display = 'none');
  const panel = document.getElementById('s-cat-' + cat);
  if (panel) panel.style.display = 'block';
  const menu = document.getElementById('s-overview');
  let activeItem = null;
  menu.querySelectorAll('.s-nav-item').forEach((it) => {
    const on = (it.getAttribute('onclick') || '').includes(`'${cat}'`);
    it.classList.toggle('active', on);
    if (on) { it.setAttribute('aria-current', 'true'); activeItem = it; } else it.removeAttribute('aria-current');
  });
  moveNavMarker(menu, activeItem, true);
  // Sicherheit und System speichern selbst; dort kein "Speichern"-Knopf
  document.getElementById('settings-save').hidden = ['security', 'news', 'system', 'storage', 'backup'].includes(cat);
  if (cat === 'appearance')      { loadThemeStatus(); loadSettingsThemePicker(); }
  if (cat === 'news')            loadChangelog();
  if (cat === 'notifications')   loadNotifSettings();
  if (cat === 'storage')         { window.loadDiskManager?.(); loadRaidStatus(); }
  if (cat === 'backup')          window.loadBackupSettings?.();
  if (cat === 'containerUpdates') loadContainerAutoUpdateSettings();
}

function showSettingsList() {
  const view = document.getElementById('view-settings');
  if (view.classList.contains('s-open')) { window.slideIn?.(document.getElementById('s-overview'), -1); window.slideIn?.(view.querySelector('.settings-extra'), -1); }
  view.classList.remove('s-open');
}

function closeSettingsCat() {
  if (history.state?.fromList) return history.back();
  if (hashCat()) history.replaceState(null, '', '#settings');
  showSettingsList();
}

async function loadSettings() {
  try {
    const s = await api('GET', '/api/settings');
    applyLang(s.lang || 'en');
    document.getElementById('s-servername').value       = s.hostname || s.serverName || '';
    document.getElementById('s-lang').value             = s.lang || 'en';
    document.getElementById('s-showoffline').checked    = !!s.showOfflineApps;
    document.getElementById('s-refresh').value          = String(s.refreshInterval ?? 15);
    renderStackSuggestionSettings(s);
    document.getElementById('s-port').value       = s.configPort      || s.port;
    document.getElementById('s-guest-port').value = s.configGuestPort || s.guestPort;
    const portSub = document.getElementById('s-ports-sub');
    if (portSub) portSub.textContent = `Admin :${s.port} · Gäste :${s.guestPort}`;
    document.getElementById('s-docker-socket').textContent = s.dockerSocket;
    document.getElementById('s-filesroot').textContent  = s.filesRoot;
    document.getElementById('s-filesroot-full').checked = !!s.filesRootFull;
    setFileOwner(s.fileOwner);
    document.getElementById('s-version').textContent    = `v${s.version}` + (s.sha ? ` · ${s.sha}` : '');
    applyDevMode(!!s.devMode);

    const au = s.autoUpdate ?? { enabled: true, hour: 0, minute: 0 };
    document.getElementById('s-autoupdate-enabled').checked = !!au.enabled;
    document.getElementById('s-autoupdate-hour').value   = au.hour   ?? 0;
    document.getElementById('s-autoupdate-minute').value = String(au.minute ?? 0).padStart(2, '0');
    const al = s.autoUpdateLinux ?? { enabled: false };
    document.getElementById('s-autoupdate-linux').checked = !!al.enabled;
    document.getElementById('s-autoupdate-linux-exclude-docker').checked = al.excludeDocker !== false;
    syncAutoUpdateTimeVisibility();
    // Zone names are language-neutral; shown so "03:00" is unambiguous.
    document.getElementById('s-autoupdate-tz').textContent = s.timezone ? `(${s.timezone})` : t('settings.serverTime');

    // Branch-Selector befüllen
    const branchSel = document.getElementById('s-update-branch');
    const currentBranch = s.updateBranch || 'main';
    branchSel.innerHTML = '<option value="main">main</option>';
    try {
      const { branches } = await api('GET', '/api/updates/branches');
      branchSel.innerHTML = branches.map(b =>
        `<option value="${esc(b)}"${b === currentBranch ? ' selected' : ''}>${esc(b)}</option>`
      ).join('');
    } catch (_) {
      branchSel.value = currentBranch;
    }
  } catch (e) {
    toast(e.message, 'error');
  }
}

// System hat keinen „Speichern“-Knopf: Besitzer und voller Zugriff speichern sofort.
function setFileOwner(o) {
  if (!o) return;
  _fileOwner = `${o.uid}:${o.gid}`;
  document.getElementById('s-fileowner').value = _fileOwner;
}
document.getElementById('s-fileowner').addEventListener('change', async (e) => {
  const m = /^\s*(\d{1,10})\s*:\s*(\d{1,10})\s*$/.exec(e.target.value);
  if (!m) { toast(t('settings.fileOwnerBad'), 'error'); e.target.value = _fileOwner; return; }
  const fileOwner = { uid: Number(m[1]), gid: Number(m[2]) };
  try {
    await api('POST', '/api/settings', { fileOwner });
    setFileOwner(fileOwner);
    toast(t('toast.settingsSaved'));
  } catch (err) { e.target.value = _fileOwner; toast(err.message, 'error'); }
});
document.getElementById('s-filesroot-full').addEventListener('change', async (e) => {
  try {
    await api('POST', '/api/settings', { filesRootFull: e.target.checked });
    toast(t('toast.settingsSaved'));
  } catch (err) { e.target.checked = !e.target.checked; toast(err.message, 'error'); }
});

document.getElementById('s-save').addEventListener('click', async () => {
  const serverName      = document.getElementById('s-servername').value.trim();
  const lang            = document.getElementById('s-lang').value;
  const showOfflineApps = document.getElementById('s-showoffline').checked;
  const refreshInterval = Number(document.getElementById('s-refresh').value);
  const autoUpdate = {
    enabled: document.getElementById('s-autoupdate-enabled').checked,
    hour:    parseInt(document.getElementById('s-autoupdate-hour').value)   || 0,
    minute:  parseInt(document.getElementById('s-autoupdate-minute').value) || 0,
  };

  const btn = document.getElementById('s-save');
  btn.disabled = true;
  try {
    const updateBranch    = document.getElementById('s-update-branch').value || 'main';
    const configPort      = parseInt(document.getElementById('s-port').value, 10) || null;
    const configGuestPort = parseInt(document.getElementById('s-guest-port').value, 10) || null;
    const autoUpdateLinux = {
      enabled:       document.getElementById('s-autoupdate-linux').checked,
      excludeDocker: document.getElementById('s-autoupdate-linux-exclude-docker').checked,
    };
    const filesRootFull   = document.getElementById('s-filesroot-full').checked;
    await api('POST', '/api/settings', { serverName, lang, showOfflineApps, refreshInterval, autoUpdate, autoUpdateLinux, updateBranch, configPort, configGuestPort, filesRootFull });
    closeModal('modal-settings');
    toast(t('toast.settingsSaved'));
    applyRefreshInterval(refreshInterval);
  } catch (e) {
    toast(e.message, 'error');
  } finally {
    btn.disabled = false;
  }
});

// ---------- Container Auto-Update Settings ----------
async function loadContainerAutoUpdateSettings() {
  const wrap = document.getElementById('container-autoupdate-table-wrap');
  if (!wrap) return;
  wrap.innerHTML = '<div style="padding:16px;color:var(--text-faint);font-size:13px">Lade…</div>';
  try {
    const [containers, settings] = await Promise.all([
      api('GET', '/api/containers'),
      api('GET', '/api/settings'),
    ]);
    const savedUpdates = settings.containerAutoUpdates || {};

    if (!containers.length) {
      wrap.innerHTML = '<div style="padding:16px;color:var(--text-faint);font-size:13px" data-i18n="containers.empty">Keine Container</div>';
      return;
    }

    const rows = containers.map(c => {
      const name = c.name || c.shortId || '';
      const image = c.image || '';
      const cfg = savedUpdates[name] || { enabled: false, hour: 0, minute: 0 };
      const h = String(cfg.hour ?? 0);
      const m = String(cfg.minute ?? 0).padStart(2, '0');
      return `<tr data-name="${esc(name)}">
        <td><label class="fw-toggle">
          <input type="checkbox" ${cfg.enabled ? 'checked' : ''} onchange="cuToggle('${esc(name)}',this)">
          <span class="fw-toggle-track"></span>
        </label></td>
        <td style="font-weight:500">${esc(name)}</td>
        <td style="color:var(--text-faint);font-size:12px;max-width:220px;overflow:hidden;text-overflow:ellipsis">${esc(image)}</td>
        <td>
          <div class="cu-time${cfg.enabled ? '' : ' cu-time-disabled'}" id="cu-time-${esc(name)}">
            <input type="number" class="input cu-hour" min="0" max="23" value="${esc(h)}" style="width:50px;text-align:center;padding:4px 6px">
            <span style="color:var(--text-faint)">:</span>
            <input type="number" class="input cu-minute" min="0" max="59" value="${esc(m)}" style="width:50px;text-align:center;padding:4px 6px">
          </div>
        </td>
      </tr>`;
    }).join('');

    wrap.innerHTML = `<table class="fw-table" style="width:100%;table-layout:auto">
      <thead><tr>
        <th style="width:44px"><label class="fw-toggle" title="${t('settings.selectAll')}">
          <input type="checkbox" id="cu-all" onchange="cuToggleAll(this)">
          <span class="fw-toggle-track"></span>
        </label></th>
        <th data-i18n="containers.name">Name</th>
        <th>Image</th>
        <th data-i18n="settings.autoUpdateAt">Zeit</th>
      </tr></thead>
      <tbody>${rows}</tbody>
    </table>`;
    applyTranslations(wrap);

    // Sync master checkbox state
    const allEnabled = Object.values(savedUpdates).length > 0 && containers.every(c => {
      const name = c.name || c.shortId || '';
      return savedUpdates[name]?.enabled;
    });
    const cuAll = document.getElementById('cu-all');
    if (cuAll) cuAll.checked = allEnabled;
  } catch (e) {
    wrap.innerHTML = `<div style="padding:16px;color:var(--danger);font-size:13px">${esc(e.message)}</div>`;
  }
}

function cuToggle(name, checkbox) {
  const timeDiv = document.getElementById(`cu-time-${name}`);
  if (timeDiv) timeDiv.classList.toggle('cu-time-disabled', !checkbox.checked);
}

function cuToggleAll(checkbox) {
  document.querySelectorAll('#container-autoupdate-table-wrap tbody tr').forEach(row => {
    const cb = row.querySelector('input[type=checkbox]');
    if (cb && cb !== checkbox) {
      cb.checked = checkbox.checked;
      cuToggle(row.dataset.name, cb);
    }
  });
}

async function saveContainerAutoUpdates() {
  const containerAutoUpdates = {};
  document.querySelectorAll('#container-autoupdate-table-wrap tbody tr').forEach(row => {
    const name = row.dataset.name;
    if (!name) return;
    const cb     = row.querySelector('input[type=checkbox]');
    const hour   = Math.max(0, Math.min(23, parseInt(row.querySelector('.cu-hour')?.value,   10) || 0));
    const minute = Math.max(0, Math.min(59, parseInt(row.querySelector('.cu-minute')?.value, 10) || 0));
    containerAutoUpdates[name] = { enabled: !!cb?.checked, hour, minute };
  });
  try {
    await api('POST', '/api/settings', { containerAutoUpdates });
    toast(t('toast.settingsSaved'));
  } catch (e) {
    toast(e.message, 'error');
  }
}

// ---------- Notifications ----------
function toggleNotifPanel() {
  const panel = document.getElementById('notif-panel');
  const open  = panel.style.display !== 'none';
  if (open) {
    panel.style.display = 'none';
    return;
  }
  // Position the panel below the bell button
  const phoneBell = document.getElementById('btn-bell-m');
  const btn  = phoneBell.offsetParent ? phoneBell : document.getElementById('btn-bell');
  const rect = btn.getBoundingClientRect();
  panel.style.top   = (rect.bottom + 8) + 'px';
  panel.style.right = (window.innerWidth - rect.right) + 'px';
  panel.style.display = 'flex';
  closeNotifArchive();
}

document.addEventListener('click', (e) => {
  if (!e.target.isConnected) return; // element was removed from DOM before event bubbled (e.g. innerHTML replace)
  const wrap  = document.getElementById('notif-wrap');
  const panel = document.getElementById('notif-panel');
  if (panel && panel.style.display !== 'none' &&
      wrap  && !wrap.contains(e.target) &&
      !document.getElementById('btn-bell-m').contains(e.target) &&
      !panel.contains(e.target)) {
    panel.style.display = 'none';
  }
});

async function loadNotifications() {
  try {
    const list = await api('GET', '/api/notifications');
    renderNotifications(list);
  } catch (_) {}
}

// Zähler in der Seitenleiste und im Handy-Kopf
let _notifCount = null;
function setNotifBadge(n) {
  if (_notifCount !== null && n > _notifCount) window.ringBell?.();
  _notifCount = n;
  for (const id of ['notif-badge', 'notif-badge-m']) {
    const el = document.getElementById(id);
    el.textContent = n > 99 ? '99+' : n;
    el.style.display = n ? '' : 'none';
  }
}

function renderNotifications(list) {
  const el    = document.getElementById('notif-list');

  setNotifBadge(list.length);

  if (!list.length) {
    el.innerHTML = `<div class="notif-empty">${t('notif.empty')}</div>`;
    return;
  }
  const icons = { update: ico('arrow-up'), 'update-done': ico('check-circle'), error: ico('alert'), 'dpkg-broken': ico('alert'), 'backup-failed': ico('alert'), info: ico('info') };
  el.innerHTML = list.map(n => {
    const actionLabel = n.action?.fix === 'dpkg-repair' ? t('settings.dpkgRepairBtn') : n.action?.label;
    const actionBtn = actionLabel
      ? `<button class="btn sm primary" style="margin-top:8px;font-size:12px;padding:4px 10px"
           onclick="event.stopPropagation();_notifAction(${esc(JSON.stringify(n.action))})">${esc(actionLabel)}</button>`
      : '';
    return `
      <div class="notif-item unread" data-id="${n.id}" data-action='${JSON.stringify(n.action || {})}'>
        <div class="notif-item-icon">${icons[n.type] || ico('info')}</div>
        <div class="notif-item-body">
          <div class="notif-item-title">${esc(n.title)}</div>
          <div class="notif-item-msg">${esc(n.body)}</div>
          <div class="notif-item-time">${new Date(n.ts).toLocaleString()}</div>
          ${actionBtn}
        </div>
      </div>`;
  }).join('');

  el.querySelectorAll('.notif-item').forEach(item => {
    item.addEventListener('click', () => {
      const id     = Number(item.dataset.id);
      const action = JSON.parse(item.dataset.action || '{}');
      api('POST', `/api/notifications/${id}/read`).catch(() => {});
      item.style.transition = 'opacity 0.18s, max-height 0.2s';
      item.style.opacity = '0';
      item.style.overflow = 'hidden';
      item.style.maxHeight = item.offsetHeight + 'px';
      requestAnimationFrame(() => { item.style.maxHeight = '0'; item.style.padding = '0'; });
      setTimeout(() => {
        item.remove();
        const remaining = el.querySelectorAll('.notif-item').length;
        setNotifBadge(remaining);
        if (!remaining) el.innerHTML = `<div class="notif-empty">${t('notif.empty')}</div>`;
      }, 220);

      if (action.section === 'updates' || action.section === 'backup') {
        document.getElementById('notif-panel').style.display = 'none';
        openSettings(); openSettingsCat(action.section);
      }
    });
  });
}

async function markAllRead() {
  await api('POST', '/api/notifications/read-all').catch(() => {});
  const el = document.getElementById('notif-list');
  el.innerHTML = `<div class="notif-empty">${t('notif.empty')}</div>`;
  setNotifBadge(0);
}

function _notifAction(action) {
  document.getElementById('notif-panel').style.display = 'none';
  if (action.fix === 'dpkg-repair') {
    openSettings(); openSettingsCat('updates');
    checkLinuxUpdates();
    repairDpkg();
    return;
  }
  if (action.section === 'updates') updateHearth();
}

// Archive — switches the panel to archive view in-place (no second popup)
async function openNotifArchive() {
  const panel  = document.getElementById('notif-panel');
  const head   = panel.querySelector('.notif-head');
  const listEl = document.getElementById('notif-list');
  const footer = panel.querySelector('.notif-footer');

  head.innerHTML = `
    <button class="btn ghost sm" onclick="closeNotifArchive()" style="gap:4px;padding:4px 10px;font-size:12px;display:flex;align-items:center">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>
      ${t('notif.back')}
    </button>
    <span style="font-size:12px;font-weight:700;letter-spacing:.05em;text-transform:uppercase;color:var(--text-dim)">${t('notif.archiveTitle')}</span>`;
  if (footer) footer.style.display = 'none';

  listEl.innerHTML = `<div class="notif-empty">${t('notif.archiveLoading')}</div>`;
  try {
    const data  = await api('GET', '/api/notifications/archive?limit=200');
    const items = data.items || [];
    if (!items.length) {
      listEl.innerHTML = `<div class="notif-empty">${t('notif.archiveEmpty')}</div>`;
      return;
    }
    const icons = { update: ico('arrow-up'), 'update-done': ico('check-circle'), error: ico('alert'), 'dpkg-broken': ico('alert'), 'backup-failed': ico('alert'), info: ico('info') };
    listEl.innerHTML = items.map(n => `
      <div class="notif-item notif-archive-item">
        <div class="notif-item-icon">${icons[n.type] || ico('info')}</div>
        <div class="notif-item-body">
          <div class="notif-item-title">${esc(n.title)}</div>
          <div class="notif-item-msg">${esc(n.body)}</div>
          <div class="notif-item-time">${new Date(n.ts).toLocaleString()}</div>
        </div>
      </div>`).join('');
  } catch (_) {
    listEl.innerHTML = `<div class="notif-empty">${t('notif.archiveError')}</div>`;
  }
}

function closeNotifArchive() {
  const panel  = document.getElementById('notif-panel');
  const head   = panel.querySelector('.notif-head');
  const footer = panel.querySelector('.notif-footer');
  head.innerHTML = `
    <span>${t('notif.title')}</span>
    <button class="btn ghost sm" onclick="markAllRead()">${t('notif.markAllRead')}</button>`;
  if (footer) footer.style.display = '';
  loadNotifications();
}

// Settings: load archive stats
async function loadNotifSettings() {
  window.loadNotifyChannels?.();
  try {
    const data  = await api('GET', '/api/notifications/archive?limit=0');
    const count = data.total ?? 0;
    const el    = document.getElementById('s-notif-archive-count');
    if (el) el.textContent = `${count} ${t('settings.notif.archivedItems')}`;
    const maxEl = document.getElementById('s-notif-max');
    const cfg   = await api('GET', '/api/settings');
    if (maxEl && cfg.notifArchiveMax) maxEl.value = cfg.notifArchiveMax;
  } catch (_) {}
}

async function clearNotifArchive() {
  if (!await hearthConfirm({ title: t('settings.notif.clearConfirm'), confirm: t('confirm.delete') })) return;
  await api('DELETE', '/api/notifications/archive').catch(() => {});
  toast(t('settings.notif.clearDone'), 'ok');
  loadNotifSettings();
}

async function saveNotifMax() {
  const val = parseInt(document.getElementById('s-notif-max')?.value, 10);
  if (!val || val < 50) { toast(t('settings.notif.maxError'), 'error'); return; }
  await api('POST', '/api/notifications/archive/max', { max: val });
  toast(t('toast.settingsSaved'), 'ok');
}

// Poll for notifications every 30s
setInterval(async () => {
  try { const list = await api('GET', '/api/notifications'); renderNotifications(list); } catch (_) {}
}, 30000);
loadNotifications();

// ---------- Security modal ----------
document.getElementById('sec-save-own').addEventListener('click', async () => {
  const newUsername = document.getElementById('sec-new-username').value.trim();
  const newPassword = document.getElementById('sec-new-password').value;
  const currentPassword = document.getElementById('sec-cur-password').value;

  if (!newUsername && !newPassword) { toast(t('security.nothingToChange'), 'error'); return; }
  if (!currentPassword) { toast(t('security.currentRequired'), 'error'); return; }
  if (newPassword && newPassword.length < 8) { toast(t('security.pwTooShort'), 'error'); return; }

  const me = await api('GET', '/api/me');
  const payload = { currentPassword };
  if (newUsername) payload.newUsername = newUsername;
  if (newPassword) payload.newPassword = newPassword;

  try {
    await api('PATCH', `/api/users/${me.user}`, payload);
    toast(t('security.saved'));
    ['sec-new-username', 'sec-new-password', 'sec-cur-password'].forEach(id => document.getElementById(id).value = '');
    if (newUsername) toast(t('security.usernameChanged'));
  } catch (e) { toast(e.message, 'error'); }
});

async function loadUserList() {
  const section = document.getElementById('sec-users-section');
  if (_currentRole !== 'admin') { section.style.display = 'none'; return; }
  section.style.display = '';
  try {
    const users = await api('GET', '/api/users');
    const me    = (await api('GET', '/api/me')).user;
    const list  = document.getElementById('sec-user-list');
    list.innerHTML = users.map(u => `
      <div style="display:flex;align-items:center;gap:10px;padding:6px 0;border-bottom:1px solid var(--border)">
        <span style="flex:1;font-size:13px">${esc(u.username)}${u.username===me?' <span style="color:var(--text-dim)">(you)</span>':''}</span>
        <span class="s-badge" style="font-size:11px">${esc(u.role)}</span>
        ${u.username !== me ? `<button class="btn sm danger" data-del="${esc(u.username)}" aria-label="Entfernen" title="Entfernen"><svg class="icon" aria-hidden="true"><use href="#icon-x"/></svg></button>` : ''}
      </div>`).join('');
    list.querySelectorAll('[data-del]').forEach(btn => {
      btn.addEventListener('click', async () => {
        if (!await hearthConfirm({ title: `Delete user "${btn.dataset.del}"?`, confirm: t('confirm.delete') })) return;
        try { await api('DELETE', `/api/users/${btn.dataset.del}`); loadUserList(); } catch (e) { toast(e.message, 'error'); }
      });
    });
  } catch (e) { toast(e.message, 'error'); }
}

document.getElementById('sec-add-btn').addEventListener('click', async () => {
  const username = document.getElementById('sec-add-username').value.trim();
  const password = document.getElementById('sec-add-password').value;
  const role     = document.getElementById('sec-add-role').value;
  if (!username || !password) { toast(t('security.fillAll'), 'error'); return; }
  try {
    await api('POST', '/api/users', { username, password, role });
    document.getElementById('sec-add-username').value = '';
    document.getElementById('sec-add-password').value = '';
    toast(t('security.userAdded'));
    loadUserList();
  } catch (e) { toast(e.message, 'error'); }
});

// Load user list whenever security modal opens
document.getElementById('modal-security').addEventListener('click', e => {
  if (e.target.closest('.modal') && !document.getElementById('sec-user-list').children.length) loadUserList();
});
// Also load when first opened
document.querySelectorAll('[onclick*="modal-security"]').forEach(el => {
  el.addEventListener('click', () => { loadUserList(); loadTotpStatus(); loadPasskeys(); });
});
document.querySelectorAll('[onclick*="modal-local-https"]').forEach(el => {
  el.addEventListener('click', () => loadLocalHttpsStatus());
});
document.querySelectorAll('[onclick*="modal-tap-key"]').forEach(el => {
  el.addEventListener('click', () => loadTapKeyStatus());
});

// ── TAP-Key (setup-access bootstrap code) ──────────────────────────────────
async function loadTapKeyStatus() {
  document.getElementById('tapkey-code-area').style.display = 'none';
  const status = document.getElementById('tapkey-status');
  const revokeBtn = document.getElementById('tapkey-revoke-btn');
  try {
    const s = await api('GET', '/api/security/tap-key');
    if (s.active) {
      const mins = Math.max(0, Math.round((s.expiresAt - Date.now()) / 60000));
      const h = Math.floor(mins / 60), m = mins % 60;
      status.textContent = `Aktiver Code für "${s.forUsername}" — noch gültig für ${h}h ${m}min. Der Code selbst wird aus Sicherheitsgründen nicht erneut angezeigt.`;
      revokeBtn.style.display = '';
    } else {
      status.textContent = 'Kein aktiver Code.';
      revokeBtn.style.display = 'none';
    }
  } catch (e) {
    status.textContent = e.message;
  }
}

document.getElementById('tapkey-generate-btn').addEventListener('click', async () => {
  const btn = document.getElementById('tapkey-generate-btn');
  btn.disabled = true;
  try {
    const r = await api('POST', '/api/security/tap-key', {});
    const mins = Math.max(0, Math.round((r.expiresAt - Date.now()) / 60000));
    const h = Math.floor(mins / 60), m = mins % 60;
    // Don't call loadTapKeyStatus() here — it hides tapkey-code-area as its
    // very first action (to not leak a *previous* code on a fresh open),
    // which immediately wiped out the code this same click just displayed.
    document.getElementById('tapkey-status').textContent = `Aktiver Code — noch gültig für ${h}h ${m}min. Der Code selbst wird aus Sicherheitsgründen nicht erneut angezeigt.`;
    document.getElementById('tapkey-revoke-btn').style.display = '';
    document.getElementById('tapkey-code-display').value = r.token;
    document.getElementById('tapkey-code-area').style.display = 'flex';
    toast('Code erstellt — jetzt kopieren, er wird nicht erneut angezeigt');
  } catch (e) {
    toast(e.message, 'error');
  } finally {
    btn.disabled = false;
  }
});

document.getElementById('tapkey-copy-btn').addEventListener('click', () => {
  const input = document.getElementById('tapkey-code-display');
  const val = input.value;
  if (!val) return;
  navigator.clipboard.writeText(val).then(() => {
    toast('Code kopiert');
  }).catch(() => {
    // navigator.clipboard can silently reject in Safari depending on
    // context — the click still registered, but nothing actually ends up
    // on the clipboard, which is why pasting elsewhere then does nothing.
    // Fall back to the older selection-based copy, which works more broadly.
    input.removeAttribute('readonly');
    input.focus();
    input.setSelectionRange(0, val.length);
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (_) {}
    input.setAttribute('readonly', 'readonly');
    toast(ok ? 'Code kopiert' : 'Kopieren fehlgeschlagen — Code ist markiert, bitte manuell mit Cmd/Strg+C kopieren', ok ? undefined : 'error');
  });
});

document.getElementById('tapkey-revoke-btn').addEventListener('click', async () => {
  try {
    await api('DELETE', '/api/security/tap-key');
    toast('Code widerrufen');
    loadTapKeyStatus();
  } catch (e) {
    toast(e.message, 'error');
  }
});

// ── WebAuthn helpers ────────────────────────────────────────────────────────
function _b64uToBuffer(b64u) {
  const base64 = b64u.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64.padEnd(base64.length + (4 - base64.length % 4) % 4, '=');
  const bin = atob(padded);
  const buf = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
  return buf.buffer;
}
function _bufToB64u(buf) {
  const bytes = new Uint8Array(buf);
  let str = '';
  for (const b of bytes) str += String.fromCharCode(b);
  return btoa(str).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
}

// ── 2FA / TOTP ──────────────────────────────────────────────────────────────
async function loadTotpStatus() {
  try {
    const { enabled } = await api('GET', '/api/2fa/status');
    const badge   = document.getElementById('totp-status-badge');
    const actions = document.getElementById('totp-actions');
    badge.textContent   = enabled ? 'Aktiviert' : 'Deaktiviert';
    badge.style.cssText = enabled
      ? 'font-size:11px;font-weight:700;padding:3px 9px;border-radius:20px;white-space:nowrap;background:rgba(52,199,89,.15);color:#34c759;border:1px solid rgba(52,199,89,.3)'
      : 'font-size:11px;font-weight:700;padding:3px 9px;border-radius:20px;white-space:nowrap;background:var(--panel-2);color:var(--text-faint);border:1px solid var(--border)';
    actions.innerHTML = enabled
      ? `<button class="btn sm ghost" id="totp-disable-open-btn" style="color:var(--danger,#e74c3c);border-color:var(--danger,#e74c3c)">2FA deaktivieren</button>`
      : `<button class="btn sm ghost" id="totp-setup-open-btn">2FA einrichten</button>`;
    document.getElementById('totp-setup-open-btn')?.addEventListener('click', startTotpSetup);
    document.getElementById('totp-disable-open-btn')?.addEventListener('click', () => {
      document.getElementById('totp-disable-area').style.display = 'flex';
      document.getElementById('totp-actions').style.display = 'none';
      document.getElementById('totp-disable-code').focus();
    });
  } catch (_) {}
}

async function startTotpSetup() {
  try {
    const { secret, qrDataUrl } = await api('POST', '/api/2fa/setup');
    document.getElementById('totp-qr').src           = qrDataUrl;
    document.getElementById('totp-secret-text').textContent = secret;
    document.getElementById('totp-setup-area').style.display  = 'flex';
    document.getElementById('totp-actions').style.display     = 'none';
    document.getElementById('totp-verify-code').focus();
  } catch (e) { toast(e.message, 'error'); }
}

document.getElementById('totp-confirm-btn').addEventListener('click', async () => {
  const token = document.getElementById('totp-verify-code').value.trim();
  if (!token) { toast('Bitte Code eingeben', 'error'); return; }
  try {
    await api('POST', '/api/2fa/enable', { token });
    toast('2FA aktiviert');
    document.getElementById('totp-setup-area').style.display = 'none';
    document.getElementById('totp-verify-code').value = '';
    loadTotpStatus();
  } catch (e) {
    toast(e.message, 'error');
    document.getElementById('totp-verify-code').value = '';
    document.getElementById('totp-verify-code').focus();
  }
});

document.getElementById('totp-cancel-btn').addEventListener('click', () => {
  document.getElementById('totp-setup-area').style.display = 'none';
  document.getElementById('totp-verify-code').value = '';
  loadTotpStatus();
});

document.getElementById('totp-disable-confirm-btn').addEventListener('click', async () => {
  const token = document.getElementById('totp-disable-code').value.trim();
  if (!token) { toast('Bitte Code eingeben', 'error'); return; }
  try {
    await api('POST', '/api/2fa/disable', { token });
    toast('2FA deaktiviert');
    document.getElementById('totp-disable-area').style.display = 'none';
    document.getElementById('totp-disable-code').value = '';
    document.getElementById('totp-actions').style.display = '';
    loadTotpStatus();
  } catch (e) {
    toast(e.message, 'error');
    document.getElementById('totp-disable-code').value = '';
    document.getElementById('totp-disable-code').focus();
  }
});

document.getElementById('totp-disable-cancel-btn').addEventListener('click', () => {
  document.getElementById('totp-disable-area').style.display = 'none';
  document.getElementById('totp-disable-code').value = '';
  document.getElementById('totp-actions').style.display = '';
});

// ── Local HTTPS (Passkey prerequisite) ────────────────────────────────────
async function loadLocalHttpsStatus() {
  const hostInput = document.getElementById('local-https-host');
  try {
    const s = await api('GET', '/api/security/local-https');
    document.getElementById('local-https-explain').innerHTML =
      t('security.localHttpsExplain', { port: `<span class="mono">${s.port}</span>` });
    if (!hostInput.value) hostInput.value = s.host || s.suggestedHost || '';
    const result = document.getElementById('local-https-result');
    const downloadArea = document.getElementById('local-https-download-area');
    if (s.enabled) {
      result.style.display = '';
      const url = `https://${s.host}:${s.port}/admin`;
      result.innerHTML = `Aktiv: <a href="${esc(url)}" target="_blank" style="color:var(--accent)">${esc(url)}</a>`;
      downloadArea.style.display = 'flex';
    } else {
      result.style.display = 'none';
      downloadArea.style.display = 'none';
    }
  } catch (_) {}
}

document.getElementById('local-https-btn').addEventListener('click', async () => {
  const host = document.getElementById('local-https-host').value.trim();
  if (!host) { toast('Bitte Hostname eingeben', 'error'); return; }
  const btn = document.getElementById('local-https-btn');
  btn.disabled = true;
  try {
    const r = await api('POST', '/api/security/local-https', { host });
    const result = document.getElementById('local-https-result');
    result.style.display = '';
    result.innerHTML = `Zertifikat erstellt: <a href="${esc(r.url)}" target="_blank" style="color:var(--accent)">${esc(r.url)}</a> — dort öffnen, Zertifikatswarnung bestätigen, dann hier den Passkey einrichten. Falls eine Firewall aktiv ist: Port ${r.port}/tcp im LAN freigeben, sonst ist die Seite nicht erreichbar (unter Firewall → Regeln, gleiches Muster wie beim Admin-Port).`;
    document.getElementById('local-https-download-area').style.display = 'flex';
    toast('Zertifikat erstellt');
  } catch (e) {
    toast(e.message, 'error');
  } finally {
    btn.disabled = false;
  }
});

document.getElementById('passkey-goto-https-btn').addEventListener('click', () => {
  closeModal('modal-security');
  openModal('modal-local-https');
  loadLocalHttpsStatus();
});

// ── Passkeys ────────────────────────────────────────────────────────────────
async function loadPasskeys() {
  const isSecure = window.isSecureContext && window.PublicKeyCredential;
  const hint = document.getElementById('passkey-unavail-hint');
  const addArea = document.getElementById('passkey-add-area');
  if (!isSecure) {
    hint.style.display = 'flex';
    addArea.style.display = 'none';
    document.getElementById('passkey-list').innerHTML = '';
    return;
  }
  hint.style.display = 'none';
  addArea.style.display = '';
  try {
    const keys = await api('GET', '/api/passkeys');
    const list = document.getElementById('passkey-list');
    if (!keys.length) {
      list.innerHTML = '<div style="font-size:12px;color:var(--text-faint)">Noch keine Passkeys registriert.</div>';
      return;
    }
    list.innerHTML = keys.map(k => `
      <div style="display:flex;align-items:center;gap:10px;padding:8px 10px;background:var(--panel);border:1px solid var(--border);border-radius:6px">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;color:var(--accent)"><circle cx="8" cy="8" r="3"/><path d="M13 8h8M18 5v6"/><path d="M11 13.5A4 4 0 1 0 7 17h13l3-3-1-1-2 2-1-1 2-2-1-1-2 2-1.5-1.5"/></svg>
        <div style="flex:1;min-width:0">
          <div style="font-size:13px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(k.name)}</div>
          <div style="font-size:11px;color:var(--text-faint)">${new Date(k.createdAt).toLocaleDateString()}</div>
        </div>
        <button class="iconbtn" onclick="deletePasskey('${esc(k.id)}')" title="Passkey löschen" style="flex-shrink:0" aria-label="Entfernen"><svg class="icon" aria-hidden="true"><use href="#icon-x"/></svg></button>
      </div>
    `).join('');
  } catch (e) { toast(e.message, 'error'); }
}

async function deletePasskey(id) {
  if (!await hearthConfirm({ title: 'Diesen Passkey wirklich löschen?', confirm: t('confirm.delete') })) return;
  try {
    await api('DELETE', `/api/passkey/${encodeURIComponent(id)}`);
    toast('Passkey gelöscht');
    loadPasskeys();
  } catch (e) { toast(e.message, 'error'); }
}

document.getElementById('passkey-add-btn').addEventListener('click', async () => {
  const btn  = document.getElementById('passkey-add-btn');
  const name = document.getElementById('passkey-name-input').value.trim() || 'Passkey';
  btn.disabled = true;
  btn.textContent = 'Warte auf Authenticator…';
  try {
    const options = await api('POST', '/api/passkey/register-options');
    const publicKey = {
      ...options,
      challenge: _b64uToBuffer(options.challenge),
      user: { ...options.user, id: _b64uToBuffer(options.user.id) },
      excludeCredentials: (options.excludeCredentials || []).map(c => ({ ...c, id: _b64uToBuffer(c.id) })),
    };
    const credential = await navigator.credentials.create({ publicKey });
    const regJSON = {
      name,
      id:    credential.id,
      rawId: _bufToB64u(credential.rawId),
      type:  credential.type,
      response: {
        clientDataJSON:    _bufToB64u(credential.response.clientDataJSON),
        attestationObject: _bufToB64u(credential.response.attestationObject),
      },
      transports: credential.response.getTransports?.() || [],
      clientExtensionResults: credential.getClientExtensionResults?.() || {},
    };
    await api('POST', '/api/passkey/register-verify', regJSON);
    toast('Passkey erfolgreich registriert');
    document.getElementById('passkey-name-input').value = '';
    loadPasskeys();
  } catch (err) {
    if (err?.name !== 'NotAllowedError') toast(err.message || 'Passkey-Registrierung fehlgeschlagen', 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = '+ Passkey hinzufügen';
  }
});

// Fetch own role on page load
api('GET', '/api/me').then(me => { _currentRole = me.role; }).catch(() => {});

document.getElementById('s-restart').addEventListener('click', async () => {
  if (!await hearthConfirm({ title: t('settings.restart') + '?', confirm: t('settings.restart'), danger: false })) return;
  try {
    await api('POST', '/api/system/restart');
    toast(t('toast.restarting'), 'info');
    setTimeout(() => location.reload(), 4000);
  } catch (e) {
    // Verbindungsfehler ist erwartet, da der Server neu startet
    toast(t('toast.restarting'), 'info');
    setTimeout(() => location.reload(), 4000);
  }
});

// ---------- Quick Install (Drag & Drop / Paste) ----------

function parseDockerInput(text) {
  text = (text || '').trim();
  // Docker Hub URL: hub.docker.com/_/nginx oder hub.docker.com/r/ns/name
  try {
    const u = new URL(text);
    if (u.hostname === 'hub.docker.com') {
      const m1 = u.pathname.match(/^\/_\/([a-z0-9_.-]+)/i);
      if (m1) return m1[1];
      const m2 = u.pathname.match(/^\/r\/([a-z0-9_.-]+\/[a-z0-9_.-]+)/i);
      if (m2) return m2[1];
    }
  } catch (_) {}
  // Einfacher Image-Name (nginx, nginx:latest, ns/name, ns/name:tag)
  if (/^[a-z0-9._/-]+(:[a-z0-9._-]+)?$/i.test(text) && !text.includes('://')) {
    return text.replace(/^docker\.io\//, '').replace(/^library\//, '');
  }
  return null;
}

function imageToName(image) {
  return image.split(':')[0].split('/').pop().toLowerCase().replace(/[^a-z0-9-]/g, '-');
}

function fmtPulls(n) {
  if (n >= 1e9) return (n / 1e9).toFixed(0) + 'B+';
  if (n >= 1e6) return (n / 1e6).toFixed(0) + 'M+';
  if (n >= 1e3) return (n / 1e3).toFixed(0) + 'K+';
  return String(n);
}

// Erkannte Konfiguration für den aktuellen Quick-Install-Dialog
let _qiConfig  = { ports: [], volumes: [], env: [] };
let _qiSnippet = { compose: null, run: null };
let _dataDir   = '/srv/hearth-data';

// dataDir beim ersten Öffnen laden
api('GET', '/api/settings').then(s => { if (s.dataDir) _dataDir = s.dataDir; }).catch(() => {});

function renderQiChips(cfg) {
  const el = document.getElementById('qi-detected-chips');
  const detected = document.getElementById('qi-detected');
  el.innerHTML = '';
  const chips = [];
  cfg.ports.forEach(p => {
    const s = document.createElement('span');
    s.className = 'pill';
    s.style.cssText = 'background:var(--accent-dim);color:var(--accent);font-size:12px';
    s.textContent = p.container;
    chips.push(s);
  });
  if (cfg.volumes.length) {
    const s = document.createElement('span');
    s.className = 'pill';
    s.style.cssText = 'font-size:12px';
    s.textContent = `${cfg.volumes.length} volume${cfg.volumes.length > 1 ? 's' : ''}`;
    chips.push(s);
  }
  cfg.env.forEach(e => {
    const s = document.createElement('span');
    s.className = 'pill';
    s.style.cssText = 'font-size:12px';
    s.textContent = '$ ' + e.key;
    chips.push(s);
  });
  if (chips.length) {
    chips.forEach(c => el.appendChild(c));
    detected.style.display = '';
  } else {
    detected.style.display = 'none';
  }
}

async function openQuickInstall(image, storeApp) {
  document.getElementById('drop-overlay').classList.remove('active');
  _qiConfig  = storeApp
    ? { ports: storeApp.ports || [], volumes: (storeApp.volumes || []).map(v => ({ ...v, host: v.host.replace('{data}', _dataDir) })), env: storeApp.env || [], 
        // Images außerhalb von Docker Hub liefern unten keine Infos, das Icon kennt der Katalog trotzdem
        logoUrl: storeApp.icon ? `/api/dockerhub/logo?image=${encodeURIComponent(image.split(':')[0])}&slug=${encodeURIComponent(storeApp.icon)}` : null,
        displayName: storeApp.name || null, icon: storeApp.icon || null }
    : { ports: [], volumes: [], env: [], logoUrl: null, displayName: null, icon: null };
  _qiSnippet = { compose: null, run: null };

  // Ordner, die nur der Nutzer kennt (`ask` im Katalog), direkt im Fenster abfragen
  document.getElementById('qi-folders').innerHTML = _qiConfig.volumes.map((v, i) => (v.ask ? `
    <div class="field" style="margin-top:16px">
      <label for="qi-folder-${i}">${esc(t(v.ask))}</label>
      <input class="input" id="qi-folder-${i}" data-volume="${esc(v.container)}" value="${esc(v.host)}" autocomplete="off" spellcheck="false" />
      <p class="qi-hint" style="margin:4px 0 0">${esc(t(v.ask + 'Hint'))}</p>
    </div>` : '')).join('');

  document.getElementById('qi-loading').style.display  = 'flex';
  document.getElementById('qi-info').style.display     = 'none';
  document.getElementById('qi-detected').style.display = 'none';
  document.getElementById('qi-image').value            = image;
  document.getElementById('qi-name').value             = imageToName(image);
  document.getElementById('qi-install').disabled       = false;
  document.getElementById('qi-install').textContent    = t('qi.install');
  openModal('modal-qi');

  try {
    const info = await api('GET', `/api/dockerhub/info?image=${encodeURIComponent(image)}`);
    document.getElementById('qi-loading').style.display = 'none';
    if (!info.found) return;

    document.getElementById('qi-info').style.display    = 'flex';
    document.getElementById('qi-meta-name').textContent  = info.image;
    document.getElementById('qi-meta-desc').textContent  = info.description || '';
    document.getElementById('qi-official').style.display = info.isOfficial ? '' : 'none';
    document.getElementById('qi-stats').textContent =
      `${fmtPulls(info.pullCount)} Pulls · ${fmtPulls(info.starCount)} Stars`;
    const logoEl = document.getElementById('qi-logo');
    const logoUrl = info.logoUrl || _qiConfig.logoUrl;
    logoEl.innerHTML = logoUrl
      ? `<img src="${esc(logoUrl)}" alt="" onerror="this.parentNode.innerHTML=ICON_WHALE">`
      : ICON_WHALE;
    // Store logo URL so the install handler can set hearth.icon automatically.
    // Include the icon slug if available (from store catalog entry).
    const imgBase  = encodeURIComponent(image.split(':')[0]);
    const slugPart = _qiConfig.icon ? `&slug=${encodeURIComponent(_qiConfig.icon)}` : '';
    _qiConfig.logoUrl = `/api/dockerhub/logo?image=${imgBase}${slugPart}`;
    _qiConfig.displayName = _qiConfig.displayName || info.image || null;

    if (!document.getElementById('qi-image').value.includes(':')) {
      document.getElementById('qi-image').value = info.image;
      document.getElementById('qi-name').value  = imageToName(info.image);
    }

    // Fragt der Katalog selbst nach einem Ordner, gelten seine Vorgaben. Das Image kennt diesen Ordner nicht,
    // und mit den Angaben aus dem Image ginge die Eingabe verloren.
    if (_qiConfig.volumes.some(v => v.ask)) {
      renderQiChips(_qiConfig);
      return;
    }

    // Konfiguration aus Registry-Manifest aufbauen
    const cname = document.getElementById('qi-name').value || imageToName(info.image);
    _qiConfig.ports = (info.ports || []).map(p => {
      const [port, proto = 'tcp'] = p.split('/');
      return { host: port, container: port, proto };
    });
    _qiConfig.volumes = (info.volumes || []).map(v => {
      const basename = v.replace(/\/$/, '').split('/').pop() || 'data';
      return { host: `${_dataDir}/${cname}/${basename}`, container: v };
    });
    _qiConfig.env = (info.env || []).map(e => {
      const idx = e.indexOf('=');
      return idx >= 0 ? { key: e.slice(0, idx), value: e.slice(idx + 1) } : { key: e, value: '' };
    });

    // Compose-Snippet als Fallback / für Full-Editor
    _qiSnippet.compose = info.composeSnippet  || null;
    _qiSnippet.run     = info.dockerRunSnippet || null;

    // Falls Manifest keine Ports/Volumes lieferte, Compose-Snippet parsen
    if (!_qiConfig.ports.length && !_qiConfig.volumes.length && _qiSnippet.compose) {
      const parsed = parseDockerCompose(_qiSnippet.compose);
      if (parsed.ports?.length)   _qiConfig.ports   = parsed.ports;
      if (parsed.volumes?.length) _qiConfig.volumes  = parsed.volumes;
      if (parsed.env?.length && !_qiConfig.env.length) _qiConfig.env = parsed.env;
    }

    renderQiChips(_qiConfig);

    const hint = document.getElementById('qi-hint');
    if (_qiConfig.ports.length || _qiConfig.volumes.length) {
      hint.setAttribute('data-i18n', '');
      hint.textContent = `Configuration detected. Install will set up ${_qiConfig.ports.length} port(s) and ${_qiConfig.volumes.length} volume(s) automatically.`;
    }
  } catch (_) {
    document.getElementById('qi-loading').style.display = 'none';
  }
}

document.getElementById('qi-install').addEventListener('click', async () => {
  const image = document.getElementById('qi-image').value.trim();
  if (!image) { toast(t('cd.imageRequired'), 'error'); return; }
  const name  = document.getElementById('qi-name').value.trim();
  const btn   = document.getElementById('qi-install');
  for (const input of document.querySelectorAll('#qi-folders input')) {
    const host = input.value.trim().replace(/(.)\/+$/, '$1');
    if (!/^\/[^:]*$/.test(host)) { toast(t('qi.folderInvalid'), 'error'); input.focus(); return; }
    const volume = _qiConfig.volumes.find(v => v.container === input.dataset.volume);
    if (volume) volume.host = host;
  }
  btn.disabled = true;
  btn.textContent = t('qi.installing');
  try {
    // Build hearth.* labels for icon + display name automatically
    const hearthLabels = [];
    const displayName = _qiConfig.displayName || name || null;
    if (displayName) hearthLabels.push({ key: 'hearth.name', value: displayName });
    if (_qiConfig.logoUrl) hearthLabels.push({ key: 'hearth.icon', value: _qiConfig.logoUrl });
    // Set hearth.port to the first mapped TCP port so the guest view builds a URL
    const firstTcpPort = (_qiConfig.ports || []).find(p => (p.proto || 'tcp') === 'tcp' && p.host);
    if (firstTcpPort) hearthLabels.push({ key: 'hearth.port', value: String(firstTcpPort.container) });

    const qiResult = await api('POST', '/api/containers', {
      image, name: name || undefined,
      pull: true, restart: 'unless-stopped',
      ports:   _qiConfig.ports,
      volumes: _qiConfig.volumes.filter(v => v.host && v.container),
      env:     _qiConfig.env.filter(e => e.key),
      labels:  hearthLabels,
    });
    toast(t('qi.installed').replace('{name}', name || image));
    if (qiResult?.autoAssigned?.length) toast(`Port conflict resolved: ${qiResult.autoAssigned.map(p => `→ ${p.host}`).join(', ')}`, 'info');
    closeModal('modal-qi');
    loadContainers();
  } catch (err) {
    showDockerError(err.message);
    btn.disabled = false;
    btn.textContent = t('qi.install');
  }
});

document.getElementById('qi-open-full').addEventListener('click', () => {
  const image = document.getElementById('qi-image').value.trim();
  const name  = document.getElementById('qi-name').value.trim();
  closeModal('modal-qi');

  // Wenn Compose-Snippet vorhanden → direkt in Compose-Tab einfügen
  if (_qiSnippet.compose) {
    document.getElementById('c-image').value = image;
    document.getElementById('c-name').value  = name;
    document.getElementById('compose-input').value = _qiSnippet.compose;
    const parsed = parseDockerCompose(_qiSnippet.compose);
    // Image + Name aus QI behalten (ist genauer als was im Snippet steht)
    parsed.image = image;
    parsed.name  = name;
    fillCreateForm(parsed);
    openModal('modal-create');
    return;
  }

  // Sonst: erkannte Registry-Daten vorausfüllen (Host-Pfade leer lassen)
  fillCreateForm({
    image,
    name,
    ports:   _qiConfig.ports,
    volumes: _qiConfig.volumes.map(v => ({ host: '', container: v.container })),
    env:     _qiConfig.env,
    labels:  [],
  });
  document.getElementById('c-pull').checked = true;
  openModal('modal-create');
});

// Live-Update des Container-Namens wenn Image geändert wird
document.getElementById('qi-image').addEventListener('input', function () {
  const parsed = parseDockerInput(this.value);
  if (parsed) document.getElementById('qi-name').value = imageToName(parsed);
});

// ── Drag & Drop ──────────────────────────────────────────────────────────────
let _dragActive = false;

document.addEventListener('dragover', (e) => {
  const types = Array.from(e.dataTransfer?.types || []);
  if (types.includes('text/uri-list') || types.includes('text/plain')) {
    e.preventDefault();
    if (!_dragActive) {
      _dragActive = true;
      document.getElementById('drop-overlay').classList.add('active');
    }
  }
});

document.addEventListener('dragleave', (e) => {
  if (!e.relatedTarget) {
    _dragActive = false;
    document.getElementById('drop-overlay').classList.remove('active');
  }
});

document.addEventListener('drop', (e) => {
  e.preventDefault();
  _dragActive = false;
  document.getElementById('drop-overlay').classList.remove('active');
  const raw = e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/plain') || '';
  const image = parseDockerInput(raw.split('\n')[0].trim());
  if (image) {
    openQuickInstall(image);
  } else {
    toast(t('misc.noDockerInDrop'), 'error');
  }
});

// ── Paste (Ctrl+V außerhalb von Inputs) ──────────────────────────────────────
document.addEventListener('paste', (e) => {
  const tag = document.activeElement?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA') return;
  const text = e.clipboardData?.getData('text') || '';
  const image = parseDockerInput(text.split('\n')[0].trim());
  if (image) openQuickInstall(image);
});

// ---------- Fehler-Klassifizierung & Modal ----------
const DOCKER_ERRORS = [
  {
    pattern: /port.*already.*allocated|address already in use|bind.*address.*already/i,
    code: 'PORT_CONFLICT',
    title: 'Port already in use',
    desc: 'Another container or process is already listening on the requested port. Two services cannot share the same host port.',
    steps: [
      'Choose a different host port in the port mapping (e.g. <code>8081:80</code> instead of <code>8080:80</code>)',
      'Find what is using the port: <code>lsof -i :PORT</code> (Linux/Mac) or <code>netstat -ano | findstr :PORT</code> (Windows)',
      'Stop the conflicting container or service first',
    ],
    link: 'https://docs.docker.com/config/containers/container-networking/',
  },
  {
    pattern: /no such image|manifest.*unknown|repository.*does not exist|name.*not known|not found in registry/i,
    code: 'IMAGE_NOT_FOUND',
    title: 'Image not found',
    desc: 'The Docker image could not be found — either it does not exist on Docker Hub, the name is misspelled, or the tag is wrong.',
    steps: [
      'Double-check the image name and tag on <code>hub.docker.com</code>',
      'Enable "Pull image before start" so Docker fetches it automatically',
      'If it is a private image, log in first: <code>docker login</code>',
    ],
    link: 'https://hub.docker.com',
  },
  {
    pattern: /conflict.*name.*already.*use|container.*already.*exists/i,
    code: 'NAME_CONFLICT',
    title: 'Container name already in use',
    desc: 'A container with this exact name already exists on this Docker host (even if it is stopped).',
    steps: [
      'Choose a different container name',
      'Or delete the existing container with the same name first',
    ],
    link: null,
  },
  {
    pattern: /permission denied.*docker|cannot connect.*daemon|dial unix.*docker\.sock|no such file.*docker\.sock/i,
    code: 'DOCKER_UNREACHABLE',
    title: 'Cannot connect to Docker',
    desc: 'Hearth cannot communicate with the Docker daemon. The socket is either missing, inaccessible, or Docker is not running.',
    steps: [
      'Make sure Docker is running on the host',
      'Verify the Docker socket is mounted: <code>/var/run/docker.sock:/var/run/docker.sock</code>',
      'On Linux, the user may need to be in the docker group: <code>sudo usermod -aG docker $USER</code>',
    ],
    link: 'https://docs.docker.com/engine/install/linux-postinstall/',
  },
  {
    pattern: /no space left|out of.*space|disk.*quota/i,
    code: 'DISK_FULL',
    title: 'Disk full',
    desc: 'Docker ran out of disk space. This can happen when pulling large images or creating volumes.',
    steps: [
      'Remove unused images: <code>docker image prune -a</code>',
      'Remove stopped containers: <code>docker container prune</code>',
      'Full cleanup: <code>docker system prune --volumes</code>',
    ],
    link: 'https://docs.docker.com/config/pruning/',
  },
  {
    pattern: /pull access denied|unauthorized|authentication required|403 forbidden/i,
    code: 'AUTH_REQUIRED',
    title: 'Authentication required',
    desc: 'The image is from a private registry or requires a Docker Hub login. Pulling was denied.',
    steps: [
      'Log into Docker Hub on the host: <code>docker login</code>',
      'For private registries: <code>docker login registry.example.com</code>',
      'Make sure the image name and credentials are correct',
    ],
    link: 'https://docs.docker.com/engine/reference/commandline/login/',
  },
  {
    pattern: /invalid.*reference|invalid.*image.*name|invalid.*tag|repository name.*invalid/i,
    code: 'INVALID_IMAGE_NAME',
    title: 'Invalid image name or tag',
    desc: 'The image name or tag contains invalid characters or does not follow Docker naming conventions.',
    steps: [
      'Image names must be lowercase and can contain letters, digits, dots, hyphens and slashes',
      'Tags can contain letters, digits, underscores, hyphens and dots',
      'Valid example: <code>my-registry.io/myapp:1.0.0</code>',
    ],
    link: null,
  },
  {
    pattern: /path.*must be absolute|bind.*source.*invalid|invalid.*bind.*mount|no.*such.*file.*directory/i,
    code: 'INVALID_VOLUME_PATH',
    title: 'Invalid volume path',
    desc: 'A volume mount path is invalid. Host paths must exist and be absolute (starting with /).',
    steps: [
      'Use absolute paths: <code>/data/myapp</code> not <code>./data</code>',
      'Make sure the host directory exists before starting the container',
      'Check for typos in the path',
    ],
    link: null,
  },
  {
    pattern: /network.*not found|network.*does not exist/i,
    code: 'NETWORK_NOT_FOUND',
    title: 'Docker network not found',
    desc: 'The specified Docker network does not exist on this host.',
    steps: [
      'Create the network first: <code>docker network create my-network</code>',
      'Or use the default <code>bridge</code> network mode',
      'List existing networks: <code>docker network ls</code>',
    ],
    link: 'https://docs.docker.com/network/',
  },
  {
    pattern: /oci runtime.*error|failed.*start.*container|container.*start.*failed|exec.*format error/i,
    code: 'RUNTIME_START_FAILED',
    title: 'Container failed to start',
    desc: 'The container process could not be started. This is often caused by a wrong entrypoint, missing files, or an architecture mismatch.',
    steps: [
      'Check container logs for the actual error message',
      'Verify the image supports your platform (arm64 vs amd64)',
      'Make sure all required environment variables and volumes are set',
    ],
    link: null,
  },
  {
    pattern: /cannot.*stop.*container|container.*already.*stopped|no.*such.*container/i,
    code: 'CONTAINER_NOT_RUNNING',
    title: 'Container not running',
    desc: 'The operation requires the container to be running, but it is already stopped or does not exist.',
    steps: [
      'Refresh the container list and try again',
      'The container may have already stopped or been removed',
    ],
    link: null,
  },
  {
    pattern: /image.*used.*by.*stopped|conflict.*unable.*delete/i,
    code: 'IMAGE_IN_USE',
    title: 'Image is in use',
    desc: 'The image cannot be deleted because one or more containers (even stopped ones) are still using it.',
    steps: [
      'Remove all containers that use this image first',
      'Use "force delete" if you want to remove it regardless: this will also remove dependent containers',
    ],
    link: null,
  },
];

function classifyDockerError(message) {
  for (const e of DOCKER_ERRORS) {
    if (e.pattern.test(message)) return e;
  }
  return {
    code: 'DOCKER_ERROR',
    title: 'Docker operation failed',
    desc: 'An unexpected error occurred while communicating with Docker.',
    steps: [
      'Check the raw error message below for details',
      'Consult the Docker documentation or community forums',
    ],
    link: 'https://docs.docker.com',
  };
}

function renderStep(html) {
  // Backtick → <code>, danach plain text
  return html.replace(/`([^`]+)`/g, '<code>$1</code>');
}

function showDockerError(rawMessage) {
  const info = classifyDockerError(rawMessage || '');

  document.getElementById('err-code').textContent        = info.code;
  document.getElementById('err-title').textContent       = info.title;
  document.getElementById('err-description').textContent = info.desc;
  document.getElementById('err-raw').textContent         = rawMessage || '–';

  // Fix-Schritte
  const stepsBox  = document.getElementById('err-steps-box');
  const stepsDiv  = document.getElementById('err-steps');
  if (info.steps?.length) {
    stepsDiv.innerHTML = info.steps.map((s) =>
      `<div class="err-step"><span class="err-step-arrow">→</span><span>${renderStep(esc(s).replace(/&lt;code&gt;/g, '<code>').replace(/&lt;\/code&gt;/g, '</code>'))}</span></div>`
    ).join('');
    stepsBox.style.display = '';
  } else {
    stepsBox.style.display = 'none';
  }

  // Docs-Link
  const linkEl = document.getElementById('err-link');
  if (info.link) { linkEl.href = info.link; linkEl.style.display = ''; }
  else           { linkEl.style.display = 'none'; }

  // "Search fix"-Link → Google/DuckDuckGo
  document.getElementById('err-search-link').href =
    `https://duckduckgo.com/?q=docker+${encodeURIComponent(info.code.toLowerCase().replace(/_/g, '+'))}+fix`;

  openModal('modal-error');
}

// ---------- Create-Modal: Methoden-Tabs ----------
function switchCreateTab(tab) {
  ['form', 'run', 'compose'].forEach((t) => {
    document.getElementById(`ctab-${t}`).style.display = t === tab ? '' : 'none';
  });
  document.querySelectorAll('.cm-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.ctab === tab);
  });
  // Foot nur bei Form-Tab zeigen
  document.getElementById('create-modal-foot').style.display = tab === 'form' ? '' : 'none';
}

document.querySelectorAll('.cm-tab').forEach((btn) => {
  btn.addEventListener('click', () => switchCreateTab(btn.dataset.ctab));
});

// ---------- docker run Parser ----------
function tokenizeRun(str) {
  const tokens = [];
  let buf = '', inQ = false, qChar = '';
  for (const ch of str.replace(/\\\s*\n/g, ' ').replace(/\\\s+/g, ' ')) {
    if (!inQ && (ch === '"' || ch === "'")) { inQ = true; qChar = ch; }
    else if (inQ && ch === qChar) { inQ = false; }
    else if (!inQ && ch === ' ') { if (buf) { tokens.push(buf); buf = ''; } }
    else buf += ch;
  }
  if (buf) tokens.push(buf);
  return tokens;
}

function parseDockerRun(cmd) {
  // --name=x, --net=host, --env=K=V … wie „--flag wert“ behandeln
  const tokens = tokenizeRun(
    cmd.replace(/^(?:sudo\s+)?docker\s+(?:container\s+)?run\s+/, '').trim()
  ).flatMap((tok) => (/^--[a-z-]+=/.test(tok) ? [tok.slice(0, tok.indexOf('=')), tok.slice(tok.indexOf('=') + 1)] : [tok]));
  const r = { image: '', name: '', ports: [], volumes: [], env: [], restart: 'unless-stopped', privileged: false, labels: [], hostname: '', network: 'bridge' };
  const NEEDS_VAL = { '-p': 'port', '--publish': 'port', '-v': 'vol', '--volume': 'vol', '-e': 'env', '--env': 'env', '--name': 'name', '--restart': 'restart', '-h': 'hn', '--hostname': 'hn', '--network': 'net', '--net': 'net', '-l': 'label', '--label': 'label', '--memory': 'skip', '-m': 'skip', '--cpus': 'skip' };
  const IGNORE   = new Set(['-d', '--detach', '-it', '-i', '-t', '--rm', '-P', '--read-only', '--init']);

  let i = 0;
  while (i < tokens.length) {
    const t = tokens[i];
    const kind = NEEDS_VAL[t];
    if (IGNORE.has(t)) { i++; continue; }

    if (kind) {
      const v = tokens[++i] || '';
      if (kind === 'port') {
        const pts = v.split(':');
        const host = pts.length >= 2 ? pts[pts.length - 2] : pts[0];
        const contProto = pts[pts.length - 1];
        const [cp, proto = 'tcp'] = contProto.split('/');
        r.ports.push({ host, container: cp, proto });
      } else if (kind === 'vol') {
        const [h, c] = v.split(':');
        if (h && c) r.volumes.push({ host: h, container: c });
      } else if (kind === 'env') {
        const idx = v.indexOf('=');
        if (idx >= 0) r.env.push({ key: v.slice(0, idx), value: v.slice(idx + 1) });
      } else if (kind === 'label') {
        const idx = v.indexOf('=');
        if (idx >= 0) r.labels.push({ key: v.slice(0, idx), value: v.slice(idx + 1) });
      } else if (kind === 'name')    r.name     = v;
        else if (kind === 'restart') r.restart  = v;
        else if (kind === 'hn')      r.hostname = v;
        else if (kind === 'net')     r.network  = v;
    } else if (t === '--privileged') {
      r.privileged = true;
    } else if (!t.startsWith('-') && !r.image) {
      r.image = t;
    }
    i++;
  }
  return r;
}

// ---------- docker-compose Parser ----------
function parseDockerCompose(yaml) {
  const r = { image: '', name: '', ports: [], volumes: [], env: [], restart: 'unless-stopped', privileged: false, labels: [] };
  const lines = yaml.split('\n');
  let inSvc = false, serviceIndent = -1, curSec = '';

  for (const raw of lines) {
    const trimmed = raw.trimStart();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const indent = raw.length - trimmed.length;

    if (!inSvc) {
      // Find first service name (indent 2, ends with :, follows 'services:' block)
      if (trimmed === 'services:') continue;
      if (indent === 2 && trimmed.endsWith(':')) {
        r.name = trimmed.slice(0, -1);
        serviceIndent = 2;
        inSvc = true;
      }
      continue;
    }

    // End of service block
    if (indent <= serviceIndent && trimmed !== '' && !trimmed.startsWith('-')) break;

    if (indent === serviceIndent + 2 && !trimmed.startsWith('-')) {
      const colon = trimmed.indexOf(':');
      const key = colon >= 0 ? trimmed.slice(0, colon).trim() : trimmed;
      const val = colon >= 0 ? trimmed.slice(colon + 1).trim().replace(/^["']|["']$/g, '') : '';
      curSec = key;
      if (key === 'image')      r.image     = val;
      if (key === 'restart')    r.restart   = val;
      if (key === 'privileged') r.privileged = val === 'true';
      if (key === 'network_mode' && val) r.network = val.replace(/^service:/, 'container:');
      // networks: [a, b] in einer Zeile
      if (key === 'networks' && /^\[.+\]$/.test(val) && !r.network) r.network = val.slice(1, -1).split(',')[0].trim().replace(/^["']|["']$/g, '');
    } else if (trimmed.startsWith('- ')) {
      const val = trimmed.slice(2).trim().replace(/^["']|["']$/g, '');
      if (curSec === 'ports') {
        const [h, c] = val.split(':');
        if (h && c) r.ports.push({ host: h, container: c.split('/')[0], proto: c.includes('/udp') ? 'udp' : 'tcp' });
      } else if (curSec === 'volumes') {
        const [h, c] = val.split(':');
        if (h && c) r.volumes.push({ host: h, container: c });
      } else if (curSec === 'environment') {
        const idx = val.indexOf('=');
        if (idx >= 0) r.env.push({ key: val.slice(0, idx), value: val.slice(idx + 1) });
      } else if (curSec === 'labels') {
        const idx = val.indexOf('=');
        if (idx >= 0) r.labels.push({ key: val.slice(0, idx), value: val.slice(idx + 1) });
      } else if (curSec === 'networks' && !r.network) {
        r.network = val;
      }
    } else if (indent === serviceIndent + 4 && !trimmed.startsWith('-')) {
      // key: value map format (e.g. under environment:)
      const colon = trimmed.indexOf(':');
      if (colon >= 0) {
        const k = trimmed.slice(0, colon).trim();
        const v = trimmed.slice(colon + 1).trim().replace(/^["']|["']$/g, '');
        if (curSec === 'environment') r.env.push({ key: k, value: v });
        if (curSec === 'labels')      r.labels.push({ key: k, value: v });
        if (curSec === 'networks' && !r.network) r.network = k;
      }
    }
  }
  return r;
}

// Formular aus geparsten Daten befüllen und zu "Form"-Tab wechseln
function fillCreateForm(data) {
  document.getElementById('c-image').value = data.image || '';
  document.getElementById('c-name').value  = data.name  || '';

  // Restart
  const rs = document.getElementById('c-restart');
  if (data.restart && [...rs.options].some((o) => o.value === data.restart)) rs.value = data.restart;
  fillNetworkSelect(document.getElementById('c-network'), data.network || 'bridge');

  // Ports
  const pb = document.getElementById('c-ports'); pb.innerHTML = '';
  (data.ports?.length ? data.ports : [{}]).forEach((p) => {
    const row = portRow();
    if (p.host)      row.querySelector('[data-k="host"]').value      = p.host;
    if (p.container) row.querySelector('[data-k="container"]').value = p.container;
    pb.appendChild(row);
  });

  // Volumes
  const vb = document.getElementById('c-vols'); vb.innerHTML = '';
  data.volumes?.forEach((v) => {
    const row = volRow();
    row.querySelector('[data-k="host"]').value      = v.host      || '';
    row.querySelector('[data-k="container"]').value = v.container || '';
    vb.appendChild(row);
  });

  // Env
  const eb = document.getElementById('c-envs'); eb.innerHTML = '';
  data.env?.forEach((e) => {
    const row = kvRow('KEY', 'wert');
    row.querySelector('[data-k="key"]').value   = e.key   || '';
    row.querySelector('[data-k="value"]').value = e.value || '';
    eb.appendChild(row);
  });

  // Labels
  const lb = document.getElementById('c-labels'); lb.innerHTML = '';
  data.labels?.filter(l => !l.key?.startsWith('hearth.')).forEach((l) => {
    const row = kvRow('key', 'value');
    row.querySelector('[data-k="key"]').value   = l.key   || '';
    row.querySelector('[data-k="value"]').value = l.value || '';
    lb.appendChild(row);
  });

  switchCreateTab('form');
  if (data.image) autoFetchIcon(data.image);
}

document.getElementById('parse-run-btn').addEventListener('click', () => {
  const cmd = document.getElementById('docker-run-input').value.trim();
  if (!cmd) { toast(t('parse.runRequired'), 'error'); return; }
  try { fillCreateForm(parseDockerRun(cmd)); toast(t('parse.runSuccess')); }
  catch (e) { toast(t('parse.error') + e.message, 'error'); }
});

document.getElementById('parse-compose-btn').addEventListener('click', () => {
  const yaml = document.getElementById('compose-input').value.trim();
  if (!yaml) { toast(t('parse.composeRequired'), 'error'); return; }
  try { fillCreateForm(parseDockerCompose(yaml)); toast(t('parse.composeSuccess')); }
  catch (e) { toast(t('parse.error') + e.message, 'error'); }
});

// ---------- Auto-Icon-Fetch ----------
let _iconTimer = null;

async function autoFetchIcon(image) {
  clearTimeout(_iconTimer);
  _iconTimer = setTimeout(async () => {
    const baseImg = image.split(':')[0];
    if (!baseImg) return;
    const previews = [
      document.getElementById('c-icon-preview'),
      document.getElementById('c-icon-preview-sm'),
    ].filter(Boolean);

    previews.forEach((el) => el.classList.add('loading'));

    try {
      const r = await fetch(`/api/dockerhub/logo?image=${encodeURIComponent(baseImg)}`, { credentials: 'same-origin' });
      if (!r.ok) { previews.forEach((el) => { el.classList.remove('loading'); el.innerHTML = ICON_WHALE; }); return; }

      const url = `/api/dockerhub/logo?image=${encodeURIComponent(baseImg)}`;
      previews.forEach((el) => {
        el.classList.remove('loading');
        el.innerHTML = `<img src="${esc(url)}" onerror="this.parentNode.innerHTML=ICON_WHALE">`;
      });

      // Icon-Feld nur füllen wenn leer
      const iconField = document.getElementById('c-icon-field');
      if (iconField && !iconField.value) iconField.value = url;

    } catch (_) {
      previews.forEach((el) => { el.classList.remove('loading'); el.innerHTML = ICON_WHALE; });
    }
  }, 700);
}

// Auto-fetch wenn Image-Feld verändert wird
document.getElementById('c-image').addEventListener('input', function () {
  autoFetchIcon(this.value.trim());
});

// Icon-Feld Vorschau bei manueller Eingabe
document.getElementById('c-icon-field').addEventListener('input', function () {
  const val = this.value.trim();
  const prev = document.getElementById('c-icon-preview-sm');
  if (!prev) return;
  if (val.startsWith('http')) {
    prev.innerHTML = `<img src="${esc(val)}" onerror="this.parentNode.innerHTML=ICON_WHALE">`;
  } else {
    if (val) prev.textContent = val; else prev.innerHTML = ICON_WHALE;
  }
});

// Edit-Formular: Auto-fetch wenn Image-Feld geändert
document.getElementById('cd-image')?.addEventListener('input', function () {
  const img = this.value.trim() + ':' + (document.getElementById('cd-tag')?.value || 'latest');
  autoFetchCdIcon(img);
});
document.getElementById('cd-tag')?.addEventListener('input', function () {
  autoFetchCdIcon(document.getElementById('cd-image')?.value.trim());
});

async function autoFetchCdIcon(image) {
  if (!image) return;
  const iconField = document.getElementById('cd-hearth-icon');
  if (!iconField || iconField.value) return; // nur wenn leer
  try {
    const r = await fetch(`/api/dockerhub/logo?image=${encodeURIComponent(image.split(':')[0])}`, { credentials: 'same-origin' });
    if (r.ok && !iconField.value) iconField.value = `/api/dockerhub/logo?image=${encodeURIComponent(image.split(':')[0])}`;
  } catch (_) {}
}

// ---------- Update-Checker ----------
function setUpdateRowState(hi) {
  const icon  = document.getElementById('upd-check-icon');
  const label = document.getElementById('upd-check-label');
  const hint  = document.getElementById('hearth-update-hint');
  const btn   = document.getElementById('btn-check-updates');
  if (!icon || !label || !hint || !btn) return;

  if (hi?.hasUpdate) {
    // Update verfügbar — Zeile wird grün und zeigt Update-Button
    icon.innerHTML = '<svg class="icon icon-md" style="color:var(--accent)"><use href="#icon-arrow-up"/></svg>';
    label.textContent = t('settings.updateAvailable') || 'Update verfügbar';
    label.style.color = 'var(--accent)';
    // Gleiche Versionsnummer, anderer Code (z. B. Branch gewechselt): die Commits zeigen.
    const sameVer = hi.localVersion === hi.remoteVersion && hi.remoteSha;
    hint.innerHTML = sameVer
      ? `v${esc(hi.localVersion)} · <span class="mono">${esc(hi.localSha || '?')} → ${esc(hi.remoteSha)}</span> · ${esc(hi.message)}`
      : `v${esc(hi.localVersion)} → <span class="mono">v${esc(hi.remoteVersion)}</span> · ${esc(hi.message)}`;
    hint.style.display = '';
    btn.className = 'btn sm primary';
    btn.textContent = t('settings.updateBtn') || 'Update';
    btn.onclick = updateHearth;
  } else {
    // Aktuell oder noch nicht geprüft — normale Such-Zeile
    icon.innerHTML = '<svg class="icon icon-md"><use href="#icon-search"/></svg>';
    label.textContent = t('settings.checkUpdates') || 'Nach Updates suchen';
    label.style.color = '';
    hint.style.display = 'none';
    btn.className = 'btn sm ghost';
    btn.textContent = t('settings.checkUpdatesBtn') || 'Jetzt prüfen';
    btn.onclick = checkUpdatesManual;
  }
}

async function checkUpdatesManual() {
  const btn  = document.getElementById('btn-check-updates');
  const icon = document.getElementById('upd-check-icon');
  const branch = document.getElementById('s-update-branch')?.value || null;
  if (btn) { btn.disabled = true; btn.innerHTML = hearthSpinner(16); }
  await checkUpdates(true, branch);
  if (btn) btn.disabled = false;
  // setUpdateRowState (called inside checkUpdates) already restores the correct button state
}

async function checkUpdates(force = false, branch = null) {
  const badge = document.getElementById('topbar-updates');
  if (badge) badge.innerHTML = hearthSpinner(14);
  try {
    const params = new URLSearchParams();
    if (force)  params.set('force', 'true');
    if (branch) params.set('branch', branch);
    const qs = params.toString();
    const data = await api('GET', `/api/updates/check${qs ? '?' + qs : ''}`);
    // Map aufbauen
    _updateMap = {};
    let pending = 0;
    for (const c of data.containers || []) {
      _updateMap[c.containerId] = c;
      if (c.hasUpdate) pending++;
    }
    // Update-Indikator in Topbar
    if (badge) {
      if (pending > 0) {
        badge.textContent  = t('containers.subUpdates', { n: pending });
        badge.className    = 'btn sm update-available';
        badge.style.display = '';
      } else {
        badge.style.display = 'none';
      }
    }
    // Container-Liste neu rendern damit Badges sichtbar werden
    if (_cdListData) loadContainers();
    // Hearth-Update-Zeile transformieren
    const hi = data.hearth;
    setUpdateRowState(hi);
  } catch (_) {
    if (badge) badge.style.display = 'none';
  }
}

async function updateContainer(id, name) {
  if (!await hearthConfirm({ title: t('update.confirm').replace('{name}', name), confirm: t('confirm.update'), danger: false })) return;
  const btn = document.querySelector(`[data-cid="${id}"] .update-dot`);
  if (btn) btn.innerHTML = hearthSpinner(14);
  toast(t('update.pulling').replace('{name}', name), 'info');
  try {
    await api('POST', `/api/updates/container/${id}`);
    toast(t('update.done').replace('{name}', name));
    _updateMap[id] = { hasUpdate: false };
    loadContainers();
    checkUpdates(true);
  } catch (e) { showDockerError(e.message); }
}

async function updateAllContainers() {
  const pending = Object.entries(_updateMap).filter(([, v]) => v.hasUpdate);
  if (!pending.length) return;
  if (!await hearthConfirm({ title: `${pending.length} Container updaten?\n\n${pending.map(([, v]) => v.name).join(', ')}`, confirm: t('confirm.update'), danger: false })) return;

  const badge = document.getElementById('topbar-updates');
  if (badge) { badge.innerHTML = hearthSpinner(14); badge.onclick = null; }

  let done = 0, failed = 0;
  for (const [id, info] of pending) {
    const dot = document.querySelector(`[data-cid="${id}"] .update-dot`);
    if (dot) dot.innerHTML = hearthSpinner(12);
    try {
      await api('POST', `/api/updates/container/${id}`);
      _updateMap[id] = { hasUpdate: false };
      done++;
    } catch (e) {
      failed++;
      toast(`${info.name}: ${e.message}`, 'error');
    }
    loadContainers();
  }

  toast(failed ? `${done} updated, ${failed} fehlgeschlagen` : `${done} Container erfolgreich aktualisiert`);
  checkUpdates(true);
  if (badge) badge.onclick = updateAllContainers;
}

async function updateHearth() {
  if (!await hearthConfirm({ title: t('settings.updateConfirm'), confirm: t('confirm.update'), danger: false })) return;
  const selectedBranch = document.getElementById('s-update-branch')?.value;
  if (selectedBranch) {
    await api('POST', '/api/settings', { updateBranch: selectedBranch }).catch(() => {});
  }
  closeModal('modal-settings');
  showUpdateProgress();
}

function showUpdateProgress() {
  // Gesperrt (data-locked), solange das Update läuft: weder Tippen daneben noch
  // Wischen oder Zurück schließt es. Nach einem Fehler geht es wieder zu.
  const modal = document.getElementById('modal-update-progress');
  const lock = (on) => { modal.toggleAttribute('data-locked', on); document.getElementById('upd-close').hidden = on; };
  lock(true);
  openModal('modal-update-progress');

  const bar    = document.getElementById('upd-bar');
  const status = document.getElementById('upd-status');
  const logEl  = document.getElementById('upd-log');
  const icon   = document.getElementById('upd-head-icon');
  const title  = document.getElementById('upd-head-title');

  let fakePct      = 5;
  let isRestarting = false;

  bar.style.width = '5%';
  bar.style.background = '';
  status.textContent = 'Verbindung wird hergestellt…';
  if (logEl) { logEl.textContent = ''; logEl.style.display = 'none'; }

  const addLog = msg => {
    if (!logEl) return;
    logEl.style.display = 'block';
    logEl.textContent += msg + '\n';
    logEl.scrollTop = logEl.scrollHeight;
  };

  const es = new EventSource('/api/updates/hearth/stream');

  es.onmessage = ({ data }) => {
    const { type, msg } = JSON.parse(data);
    if (type === 'log') {
      addLog(msg);
      status.textContent = msg;
      if (fakePct < 65) { fakePct = Math.min(65, fakePct + 13); bar.style.width = fakePct + '%'; }
    } else if (type === 'upToDate') {
      es.close();
      lock(false);
      bar.style.width = '100%';
      icon.innerHTML = '<span style="font-size:18px;line-height:1;color:var(--ok)">✓</span>';
      title.childNodes[title.childNodes.length - 1].textContent = ' Bereits aktuell';
      status.textContent = `v${msg} ist bereits die neueste Version.`;
    } else if (type === 'restarting') {
      isRestarting = true;
      es.close();
      fakePct = 72;
      bar.style.width = '72%';
      status.textContent = 'Docker-Build läuft…';
      addLog('Docker-Build gestartet — Hearth startet neu…');
      startPolling();
    } else if (type === 'error') {
      es.close();
      lock(false);
      status.textContent = `Fehler: ${msg}`;
      addLog(`Fehler: ${msg}`);
      bar.style.background = 'var(--danger)';
    }
  };

  es.onerror = () => {
    es.close();
    if (isRestarting) return; // already handled
    // SSE dropped unexpectedly — Hearth likely restarting mid-update
    fakePct = Math.max(fakePct, 72);
    bar.style.width = fakePct + '%';
    status.textContent = 'Hearth startet neu…';
    startPolling();
  };

  function startPolling() {
    const fakeTimer = setInterval(() => {
      if (fakePct < 90) { fakePct += 0.3; bar.style.width = fakePct + '%'; }
    }, 500);

    let wentOffline = false;
    let failStreak  = 0;
    let elapsed     = 0;
    const TIMEOUT   = 5 * 60 * 1000;

    status.textContent = 'Docker-Build läuft — bitte warten…';
    addLog('Warte auf Server-Neustart…');

    async function poll() {
      elapsed += 2500;
      if (elapsed > TIMEOUT) {
        clearInterval(fakeTimer);
        lock(false);
        bar.style.background = 'var(--warn)';
        status.textContent = 'Timeout — bitte Seite manuell neu laden.';
        return;
      }
      try {
        await fetch('/api/public/apps', { signal: AbortSignal.timeout(2000) });
        failStreak = 0;
        if (wentOffline) {
          // Server war weg und ist jetzt wieder da → Update abgeschlossen
          clearInterval(fakeTimer);
          bar.style.width = '100%';
          icon.innerHTML = '<span style="font-size:18px;line-height:1;color:var(--ok)">✓</span>';
          title.childNodes[title.childNodes.length - 1].textContent = ' Fertig!';
          status.textContent = 'Seite wird neu geladen…';
          setTimeout(() => location.reload(), 1500);
        } else {
          // Server noch erreichbar — Build läuft noch, weiter warten
          setTimeout(poll, 2500);
        }
      } catch (_) {
        failStreak++;
        if (failStreak >= 2 && !wentOffline) {
          // 2 aufeinanderfolgende Fehler → Server ist jetzt offline (Build/Neustart)
          wentOffline = true;
          fakePct = Math.max(fakePct, 86);
          bar.style.width = fakePct + '%';
          status.textContent = 'Server startet neu…';
          addLog('Server-Neustart erkannt — warte auf Rückkehr…');
        }
        setTimeout(poll, 2500);
      }
    }
    setTimeout(poll, 5000);
  }
}

// ---------- Reverse Proxy ----------
let _cfConfigured = false;

function _cfUpdateStatus() {
  const statusEl = document.getElementById('cf-settings-status');
  if (!statusEl) return;
  statusEl.textContent   = _cfConfigured ? t('cf.configured') : t('cf.notConfigured');
  statusEl.className     = `cf-settings-status ${_cfConfigured ? 'configured' : 'unconfigured'}`;
}

// Secrets are write-only (Issue #2): the server only says whether one is
// set plus a masked hint. An empty input means "keep".
function _cfSecretInput(id, isSet, hint) {
  const el = document.getElementById(id);
  el.value = '';
  el.placeholder = isSet ? `${t('cf.stored')} ${hint || ''}`.trim() : '';
  const clearBtn = document.getElementById(`${id}-clear`);
  if (clearBtn) clearBtn.style.display = isSet ? '' : 'none';
}

function _cfApplySettings(s) {
  _cfSecretInput('s-cf-token', s.cfApiTokenSet, s.cfApiTokenHint);
  _cfSecretInput('s-cf-tunnel', s.cfTunnelTokenSet, s.cfTunnelTokenHint);
  document.getElementById('s-cf-ip').value = s.serverPublicIp || '';
  _cfConfigured = !!s.cfConfigured;
  _cfGlobalTokenSet = !!s.cfApiTokenSet;
  renderCfZones(s.cfZones || []);
}

async function openProxySettingsModal() {
  try {
    const s = await api('GET', '/api/settings');
    document.getElementById('prxs-http-port').value  = s.configHttpPort  || s.httpPort;
    document.getElementById('prxs-proxy-port').value = s.configProxyPort || s.proxyPort;
    document.getElementById('prxs-log-days').value   = s.proxyLogRetentionDays || 7;
    _cfApplySettings(s);
    cfZoneFormClose();
  } catch (e) { toast(e.message, 'error'); }
  openModal('modal-proxy-settings');
  window.dynDnsLoad?.();
}

// ── Cloudflare zones ──────────────────────────────────────────────────────
let _cfZones = [];
let _cfGlobalTokenSet = false;
let _cfEditingZoneId = null;

function renderCfZones(zones) {
  _cfZones = zones;
  const box = document.getElementById('cf-zones-list');
  if (!box) return;
  if (!zones.length) { box.innerHTML = `<div class="cf-zone-empty">${t('cf.noZones')}</div>`; return; }
  box.innerHTML = zones.map((z) => {
    const tokenText = z.usesGlobalToken ? t('cf.usesGlobalToken')
      : z.hasToken ? `${t('cf.ownToken')} ${esc(z.tokenHint)}` : t('cf.noToken');
    return `<div class="cf-zone-row" data-zone="${esc(z.id)}">
      <div class="cf-zone-main">
        <div class="cf-zone-name">${esc(z.name || t('cf.nameUnknown'))}</div>
        <div class="cf-zone-meta">${esc(z.zoneId)} · ${tokenText}</div>
      </div>
      <button class="btn sm ghost" type="button" data-cfz-verify="${esc(z.id)}">${t('cf.verify')}</button>
      <button class="btn sm ghost" type="button" data-cfz-edit="${esc(z.id)}">${t('cf.edit')}</button>
      <button class="btn sm ghost" type="button" data-cfz-del="${esc(z.id)}">${t('cf.remove')}</button>
    </div>`;
  }).join('');
}

document.getElementById('cf-zones-list')?.addEventListener('click', async (e) => {
  const v = e.target.closest('[data-cfz-verify]');
  const ed = e.target.closest('[data-cfz-edit]');
  const del = e.target.closest('[data-cfz-del]');
  if (v) {
    v.disabled = true;
    try {
      const r = await api('POST', '/api/cloudflare/verify', { id: v.dataset.cfzVerify });
      toast(`${t('cf.verifyOk')}${r.name ? ` (${r.name})` : ''}`);
    } catch (err) { toast(err.message, 'error'); }
    finally { v.disabled = false; }
  } else if (ed) {
    cfZoneFormOpen(ed.dataset.cfzEdit);
  } else if (del) {
    const z = _cfZones.find((x) => x.id === del.dataset.cfzDel);
    if (!await hearthConfirm({ title: t('cf.zoneDeleteConfirm', { name: z?.name || z?.zoneId || '' }), confirm: t('confirm.delete') })) return;
    try {
      await api('DELETE', `/api/cloudflare/zones/${encodeURIComponent(del.dataset.cfzDel)}`);
      const r = await api('GET', '/api/cloudflare/zones');
      renderCfZones(r.zones);
    } catch (err) { toast(err.message, 'error'); }
  }
});

function cfZoneFormOpen(id = null) {
  _cfEditingZoneId = id;
  const z = id ? _cfZones.find((x) => x.id === id) : null;
  document.getElementById('cf-zone-id').value = z?.zoneId || '';
  document.getElementById('cf-zone-name').value = z?.name || '';
  const tok = document.getElementById('cf-zone-token');
  tok.value = '';
  tok.placeholder = z && z.hasToken && !z.usesGlobalToken ? `${t('cf.stored')} ${z.tokenHint}` : '';
  document.getElementById('cf-zone-token-hint').textContent = _cfGlobalTokenSet ? t('cf.zoneTokenHint') : t('cf.zoneTokenRequired');
  document.getElementById('cf-zone-form').style.display = '';
  document.getElementById('cf-zone-add').style.display = 'none';
  document.getElementById('cf-zone-id').focus();
}

function cfZoneFormClose() {
  _cfEditingZoneId = null;
  const f = document.getElementById('cf-zone-form');
  if (f) f.style.display = 'none';
  const add = document.getElementById('cf-zone-add');
  if (add) add.style.display = '';
}

function _cfZoneFormBody() {
  return {
    zoneId: document.getElementById('cf-zone-id').value.trim(),
    apiToken: document.getElementById('cf-zone-token').value.trim(),
    name: document.getElementById('cf-zone-name').value.trim(),
  };
}

async function cfZoneFormTest() {
  const btn = document.getElementById('cf-zone-test');
  btn.disabled = true;
  try {
    const body = _cfZoneFormBody();
    // Editing without typing a new token → verify the stored one.
    const r = (!body.apiToken && _cfEditingZoneId)
      ? await api('POST', '/api/cloudflare/verify', { id: _cfEditingZoneId })
      : await api('POST', '/api/cloudflare/verify', { zoneId: body.zoneId, apiToken: body.apiToken });
    if (r.name && !document.getElementById('cf-zone-name').value) document.getElementById('cf-zone-name').value = r.name;
    toast(`${t('cf.verifyOk')}${r.name ? ` (${r.name})` : ''}`);
  } catch (e) { toast(e.message, 'error'); }
  finally { btn.disabled = false; }
}

async function cfZoneFormSave() {
  const btn = document.getElementById('cf-zone-save');
  btn.disabled = true;
  try {
    const body = _cfZoneFormBody();
    if (_cfEditingZoneId) await api('PUT', `/api/cloudflare/zones/${encodeURIComponent(_cfEditingZoneId)}`, body);
    else await api('POST', '/api/cloudflare/zones', body);
    const r = await api('GET', '/api/cloudflare/zones');
    renderCfZones(r.zones);
    _cfConfigured = r.zones.some((z) => z.hasToken);
    _cfUpdateStatus();
    cfZoneFormClose();
    toast(t('cf.zoneSaved'));
  } catch (e) { toast(e.message, 'error'); }
  finally { btn.disabled = false; }
}

async function cfClearSecret(field) {
  if (!await hearthConfirm({ title: t('cf.removeConfirm'), confirm: t('confirm.delete') })) return;
  try {
    await api('POST', '/api/settings', { [`${field}Clear`]: true });
    _cfApplySettings(await api('GET', '/api/settings'));
    _cfUpdateStatus();
  } catch (e) { toast(e.message, 'error'); }
}

document.getElementById('proxy-settings-btn').addEventListener('click', openProxySettingsModal);

document.getElementById('prxs-save').addEventListener('click', async () => {
  const configHttpPort  = parseInt(document.getElementById('prxs-http-port').value, 10) || null;
  const configProxyPort = parseInt(document.getElementById('prxs-proxy-port').value, 10) || null;
  const proxyLogRetentionDays = parseInt(document.getElementById('prxs-log-days').value, 10) || null;
  const serverPublicIp = document.getElementById('s-cf-ip').value.trim();
  // Only typed secrets are sent; empty = keep the stored one.
  const secrets = {};
  const cfApiToken    = document.getElementById('s-cf-token').value.trim();
  const cfTunnelToken = document.getElementById('s-cf-tunnel').value.trim();
  if (cfApiToken) secrets.cfApiToken = cfApiToken;
  if (cfTunnelToken) secrets.cfTunnelToken = cfTunnelToken;
  const btn = document.getElementById('prxs-save');
  btn.disabled = true;
  try {
    await api('POST', '/api/settings', { configHttpPort, configProxyPort, proxyLogRetentionDays, serverPublicIp, ...secrets });
    _cfApplySettings(await api('GET', '/api/settings'));
    _cfUpdateStatus();
    toast(t('proxy.saved'));
    closeModal('modal-proxy-settings');
    loadProxyRules();
  } catch (e) { toast(e.message, 'error'); }
  finally { btn.disabled = false; }
});

async function loadProxyRules() {
  const [status, rules] = await Promise.all([
    api('GET', '/api/proxy/status').catch(() => ({ running: false, port: 80, rules: 0 })),
    api('GET', '/api/proxy/rules').catch(() => null),
  ]);
  if (!rules) {
    if (window.hearthConnection?.isOffline()) return;   // keep the old rows
    return;
  }
  window._proxyRulesCache = rules;

  // Load CF settings into the panel on first load
  api('GET', '/api/settings').then(s => {
    _cfConfigured = !!s.cfConfigured;
    _cfUpdateStatus();
    if (_cfConfigured) {
      const body    = document.getElementById('cf-settings-body');
      const chevron = document.getElementById('cf-settings-chevron');
      if (body && body.style.display === 'none') {
        // keep collapsed but show tunnel card
      }
    }
  }).catch(() => {});

  const sub = document.getElementById('proxy-sub');
  if (sub) {
    sub.innerHTML = `<span class="status ${status.running ? 'ok' : 'off'}"><span class="dot"></span>${esc(status.running ? t('proxy.subRunning', { port: status.port }) : t('proxy.subStopped'))}</span>`;
  }

  // Load CF tunnel status if token is configured
  if (_cfConfigured) loadCfTunnelStatus();

  renderProxyStats(rules);

  const box = document.getElementById('proxy-rules-list');
  if (!rules.length) {
    box.innerHTML = `<div class="empty">${t('proxy.empty')}<br><span class="muted" style="font-size:13px">${t('proxy.emptyHint')}</span></div>`;
    return;
  }
  box.innerHTML = `<table class="t cards proxy-table">
    <thead><tr>
      <th scope="col">${esc(t('proxy.colDomain'))}</th>
      <th scope="col">${esc(t('proxy.colTarget'))}</th>
      <th scope="col">${esc(t('proxy.colCert'))}</th>
      <th scope="col" class="p-access">${esc(t('proxy.access'))}</th>
      <th scope="col">${esc(t('col.status'))}</th>
      <th scope="col">${esc(t('proxy.colActive'))}</th>
      <th scope="col"><span class="sr-only">${esc(t('col.actions'))}</span></th>
    </tr></thead>
    <tbody>${rules.map(proxyRuleRow).join('')}</tbody></table>`;

  // Live reachability check per host (parallel, non-blocking)
  rules.forEach((r) => {
    const el = document.getElementById(`proxy-status-${r.id}`);
    if (!el) return;
    const setState = (cls, text) => {
      el.className = `status ${cls}`;
      const txt = document.getElementById(`proxy-status-text-${r.id}`);
      if (txt) txt.textContent = text;
    };
    if (r.awaitingCert && r.certState === 'failed') return setState('off', t('proxy.disabled'));
    if (r.awaitingCert) return setState('off', t('proxy.waitingCert'));
    if (!r.enabled) return setState('off', t('proxy.disabled'));
    api('GET', `/api/proxy/test/${r.id}`).then((res) => {
      if (!document.getElementById(`proxy-status-${r.id}`)) return; // list re-rendered meanwhile
      setState(res.ok ? 'ok' : 'err', res.ok ? t('proxy.online') : t('proxy.offline'));
    }).catch(() => setState('err', t('proxy.offline')));
  });
}

// Zertifikat als Name + Ablaufdatum, Klick öffnet die Verwaltung (Weiterleitungen, 404-Hosts)
function simpleCertCell(r, prefix) {
  const type = r.certType || 'self-signed';
  const name = type === 'letsencrypt' ? ((r.cert?.names || [])[0] || "Let's Encrypt")
    : type === 'custom' ? ((r.cert?.names || [])[0] || t('proxy.certCustom'))
    : type === 'none' ? t('proxy.certNone') : t('proxy.certSelf');
  const until = r.cert?.notAfter ? t('proxy.certUntil', { date: new Date(r.cert.notAfter).toLocaleDateString() }) : '';
  const icon = type === 'letsencrypt' || type === 'custom' ? 'lock' : 'alert';
  return `<button class="cert-cell" type="button" data-${prefix}-cert="${esc(r.id)}" title="${esc(t('proxy.manageCert'))}">
    <span class="cert-name">${ico(icon, 'icon icon-sm')}<span>${esc(name)}</span></span>${until ? `<span class="sub">${esc(until)}</span>` : ''}</button>`;
}

function proxyRuleRow(r) {
  const certType = r.certType || 'self-signed';
  const certName = r.awaitingCert ? t('proxy.certPendingShort')
    : certType === 'shared' ? ((r.cert?.names || [])[0] || r.certRef || '')
    : certType === 'none' ? t('proxy.certNone')
    : certType === 'letsencrypt' ? ((r.cert?.names || [])[0] || "Let's Encrypt")
    : certType === 'custom' ? ((r.cert?.names || [])[0] || t('proxy.certCustom'))
    : t('proxy.certSelf');
  const certUntil = r.cert?.notAfter ? t('proxy.certUntil', { date: new Date(r.cert.notAfter).toLocaleDateString() }) : '';
  const certIcon = certType === 'none' || certType === 'self-signed' ? 'alert' : 'lock';
  const certCell = r.awaitingCert && r.certState === 'failed' ? ''
    : `<button class="cert-cell" type="button" data-proxy-cert="${esc(r.id)}" title="${esc(t('proxy.manageCert'))}">
        <span class="cert-name">${ico(certIcon, 'icon icon-sm')}<span>${esc(certName)}</span></span>
        ${certUntil ? `<span class="sub">${esc(certUntil)}</span>` : ''}</button>`;

  const restricted = (r.ipAllowlist || '').trim() ? t('proxy.accessAllow') : (r.ipDenylist || '').trim() ? t('proxy.accessDeny') : '';
  const accessText = restricted || t('proxy.accessPublic');
  const subs = [];
  if (r.cfZoneName) subs.push(t('proxy.zoneSub', { zone: r.cfZoneName }));
  if ((r.extraDomains || []).length) subs.push(t('proxy.moreDomains', { n: r.extraDomains.length }));
  if ((r.locations || []).length) subs.push(t('proxy.locationsCount', { n: r.locations.length }));
  if (r.basicAuth?.enabled) subs.push(t('proxy.baTitle'));
  const cfBadge = _cfConfigured
    ? ` <button type="button" class="badge cf-badge ${r.cfZoneName && r.cfSync && r.cfDnsId ? 'synced' : 'unsynced'}" data-proxy-cf="${esc(r.id)}" title="${esc(!r.cfZoneName ? t('cf.noZoneForDomain') : `${t('cf.zoneLabel')}: ${r.cfZoneName}`)}">${r.cfZoneName ? 'DNS' : 'DNS ?'}</button>`
    : '';
  const failed = r.certState === 'failed' && r.awaitingCert;
  return `
    <tr${failed ? ' class="is-failed"' : ''}>
      <th scope="row"><div class="name"><div class="name-main">
        <div class="title"><a href="https://${esc(r.domain)}" target="_blank" rel="noopener">${esc(r.domain)}</a>${cfBadge}</div>
        ${subs.length ? `<div class="sub">${esc(subs.join(' · '))}</div>` : ''}
        ${restricted ? `<div class="sub p-access-sub">${esc(restricted)}</div>` : ''}
      </div></div></th>
      <td data-label="${esc(t('proxy.colTarget'))}"><span class="mono">${esc(r.target)}</span></td>
      <td data-label="${esc(t('proxy.colCert'))}">${certCell}</td>
      <td class="p-access" data-label="${esc(t('proxy.access'))}"><span class="${restricted ? '' : 'muted'}">${esc(accessText)}</span></td>
      <td data-label="${esc(t('col.status'))}">
        <span class="status off" id="proxy-status-${esc(r.id)}"><span class="dot"></span><span id="proxy-status-text-${esc(r.id)}">${esc(t('proxy.checking'))}</span></span>
        <div class="proxy-cert-state" id="proxy-cert-state-${esc(r.id)}">${proxyCertStateHtml(r)}</div>
      </td>
      <td data-label="${esc(t('proxy.colActive'))}">
        <label class="switch" title="${esc(t('proxy.colActive'))}"><input type="checkbox" ${r.enabled ? 'checked' : ''} ${r.awaitingCert ? 'disabled' : ''} data-proxy-toggle="${esc(r.id)}" aria-label="${esc(t('proxy.hostActive', { domain: r.domain }))}"><span></span></label>
      </td>
      <td><div class="actions">
        <button class="ib proxy-test-btn" type="button" data-proxy-test="${esc(r.id)}" title="${esc(t('proxy.testConn'))}" aria-label="${esc(t('proxy.testConn'))}">${ico('zap')}</button>
        <button class="ib" type="button" data-proxy-logs="${esc(r.id)}" title="${esc(t('proxy.trafficLogs'))}" aria-label="${esc(t('proxy.trafficLogs'))}">${ico('activity')}</button>
        <button class="ib" type="button" data-proxy-edit="${esc(r.id)}" title="${esc(t('proxy.editHost'))}" aria-label="${esc(t('proxy.editHost'))}">${ico('edit')}</button>
        <button class="ib danger" type="button" data-proxy-del="${esc(r.id)}" title="${esc(t('proxy.deleteHost'))}" aria-label="${esc(t('proxy.deleteHost'))}">${ico('trash')}</button>
      </div></td>
    </tr>`;
}

function renderProxyStats(rules) {
  const row = document.getElementById('proxy-stats-row');
  if (!row) return;
  row.hidden = true;
  return;
  const total = rules.length;
  const enabled = rules.filter((r) => r.enabled).length;
  const withLocations = rules.reduce((sum, r) => sum + (r.locations || []).length, 0);
  const restricted = rules.filter((r) => (r.ipAllowlist || '').trim() || (r.ipDenylist || '').trim() || r.basicAuth?.enabled).length;
  row.innerHTML = `
    <div class="proxy-stat-tile"><div class="proxy-stat-icon">⇌</div><div><div class="proxy-stat-num">${total}</div><div class="proxy-stat-label">${t('proxy.statHosts')}</div></div></div>
    <div class="proxy-stat-tile"><div class="proxy-stat-icon info">✓</div><div><div class="proxy-stat-num">${enabled}</div><div class="proxy-stat-label">${t('proxy.statEnabled')}</div></div></div>
    <div class="proxy-stat-tile"><div class="proxy-stat-icon neutral">⛓</div><div><div class="proxy-stat-num">${withLocations}</div><div class="proxy-stat-label">${t('proxy.statLocations')}</div></div></div>
    <div class="proxy-stat-tile"><div class="proxy-stat-icon warn">🔒</div><div><div class="proxy-stat-num">${restricted}</div><div class="proxy-stat-label">${t('proxy.statRestricted')}</div></div></div>
  `;
}

async function loadCfTunnelStatus() {
  const card = document.getElementById('cf-tunnel-card');
  if (!card) return;
  card.style.display = 'flex';
  try {
    const s = await api('GET', '/api/cloudflare/tunnel/status');
    const dot = document.getElementById('cf-tunnel-dot');
    const sub = document.getElementById('cf-tunnel-sub');
    const btn = document.getElementById('cf-tunnel-btn');
    dot.className = `tunnel-status-dot ${s.running ? 'running' : ''}`;
    sub.textContent = s.running ? 'Running — routing via Cloudflare' : (s.status === 'not_found' ? 'Not started' : 'Stopped');
    btn.textContent = s.running ? 'Stop' : 'Start';
    btn.dataset.tunnelRunning = s.running ? '1' : '0';
  } catch(_) {}
}

async function cfTunnelToggle() {
  const btn = document.getElementById('cf-tunnel-btn');
  const running = btn.dataset.tunnelRunning === '1';
  btn.disabled = true;
  try {
    await api('POST', `/api/cloudflare/tunnel/${running ? 'stop' : 'start'}`);
    toast(running ? 'Tunnel stopped' : 'Tunnel starting…');
    setTimeout(loadCfTunnelStatus, 1500);
  } catch(e) { toast(e.message, 'error'); }
  finally { btn.disabled = false; }
}

// Proxy-Tab Events
document.getElementById('proxy-rules-list').addEventListener('click', async (e) => {
  const delBtn = e.target.closest('[data-proxy-del]');
  if (delBtn) {
    if (!await hearthConfirm({ title: t('proxy.deleteConfirm'), confirm: t('confirm.delete') })) return;
    await api('DELETE', `/api/proxy/rules/${delBtn.dataset.proxyDel}`).catch((err) => toast(err.message, 'error'));
    loadProxyRules();
    return;
  }
  const editBtn = e.target.closest('[data-proxy-edit]');
  if (editBtn) { openProxyModal(editBtn.dataset.proxyEdit); return; }

  const testBtn = e.target.closest('[data-proxy-test]');
  if (testBtn) {
    testBtn.textContent = '…';
    testBtn.disabled = true;
    try {
      const r = await api('GET', `/api/proxy/test/${testBtn.dataset.proxyTest}`);
      testBtn.textContent = r.ok ? `${r.latency}ms` : '✗';
      testBtn.classList.toggle('proxy-test-ok', r.ok);
      testBtn.classList.toggle('proxy-test-err', !r.ok);
      if (!r.ok) toast(r.error || 'Unreachable', 'error');
    } catch(e) { testBtn.textContent = '✗'; testBtn.classList.add('proxy-test-err'); }
    finally { testBtn.disabled = false; setTimeout(() => { testBtn.innerHTML = ico('zap'); testBtn.classList.remove('proxy-test-ok','proxy-test-err'); }, 4000); }
    return;
  }

  const copyBtn = e.target.closest('[data-proxy-copy]');
  if (copyBtn) {
    navigator.clipboard.writeText(copyBtn.dataset.proxyCopy).then(() => toast('Domain copied'));
    return;
  }

  const cfBadge = e.target.closest('[data-proxy-cf]');
  if (cfBadge) {
    const id = cfBadge.dataset.proxyCf;
    const synced = cfBadge.classList.contains('synced');
    if (synced) {
      if (!await hearthConfirm({ title: 'Remove DNS record from Cloudflare?', confirm: t('confirm.delete') })) return;
      await api('DELETE', `/api/cloudflare/dns-sync/${id}`).catch(e => toast(e.message, 'error'));
    } else {
      try {
        const r = await api('POST', `/api/cloudflare/dns-sync/${id}`);
        toast(`DNS record created → ${r.ip}`);
      } catch(e) { toast(e.message, 'error'); }
    }
    loadProxyRules();
    return;
  }

  const certBadge = e.target.closest('[data-proxy-cert]');
  if (certBadge) { openProxyModal(certBadge.dataset.proxyCert, 'cert'); return; }

  const logsBtn = e.target.closest('[data-proxy-logs]');
  if (logsBtn) { loadProxyLogs(logsBtn.dataset.proxyLogs); return; }
});

document.getElementById('proxy-rules-list').addEventListener('change', async (e) => {
  const toggle = e.target.closest('[data-proxy-toggle]');
  if (!toggle) return;
  await api('PUT', `/api/proxy/rules/${toggle.dataset.proxyToggle}`, { enabled: toggle.checked })
    .catch((err) => { toast(err.message, 'error'); toggle.checked = !toggle.checked; });
  loadProxyRules();
});

let _editingProxyId = null;

// Tab switching in proxy modal
document.querySelectorAll('.prl-tab').forEach(tab => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.prl-tab').forEach(t => t.classList.remove('active'));
    document.querySelectorAll('.prl-tab-panel').forEach(p => p.classList.remove('active'));
    tab.classList.add('active');
    document.getElementById(`prl-panel-${tab.dataset.tab}`)?.classList.add('active');
  });
});

// Basic Auth toggle
document.getElementById('prl-ba-enabled').addEventListener('change', function() {
  document.getElementById('prl-ba-fields').style.display = this.checked ? 'flex' : 'none';
});

function prlLocationRow(loc = {}) {
  const d = document.createElement('div');
  d.className = 'prl-loc-row';
  d.innerHTML = `
    <input class="input" placeholder="/api" data-k="path" value="${esc(loc.path || '')}" />
    <select class="input" data-k="forwardScheme">
      <option value="http" ${loc.forwardScheme !== 'https' ? 'selected' : ''}>http</option>
      <option value="https" ${loc.forwardScheme === 'https' ? 'selected' : ''}>https</option>
    </select>
    <input class="input" placeholder="192.168.1.51" data-k="forwardHost" value="${esc(loc.forwardHost || '')}" />
    <input class="input" placeholder="8080" data-k="forwardPort" value="${esc(String(loc.forwardPort || ''))}" inputmode="numeric" />
    <span class="rm-btn" onclick="this.parentNode.remove()">✕</span>`;
  return d;
}

document.getElementById('prl-add-location').addEventListener('click', () => {
  document.getElementById('prl-locations').appendChild(prlLocationRow());
});

document.getElementById('prl-access-mode').addEventListener('change', function () {
  document.getElementById('prl-ip-allow').style.display = this.value === 'allow' ? '' : 'none';
  document.getElementById('prl-ip-deny').style.display  = this.value === 'deny'  ? '' : 'none';
});

// Shows which Cloudflare zone the domain in the proxy dialog belongs to.
let _prlZoneTimer = null;
function _prlShowCfZone(domain) {
  const el = document.getElementById('prl-cf-zone');
  if (!el) return;
  clearTimeout(_prlZoneTimer);
  if (!domain) { el.textContent = t('cf.syncSub'); el.style.color = ''; return; }
  _prlZoneTimer = setTimeout(async () => {
    try {
      const { zone } = await api('GET', `/api/cloudflare/zone-for?domain=${encodeURIComponent(domain)}`);
      el.textContent = zone ? `${t('cf.zoneLabel')}: ${zone.name}` : t('cf.noZoneForDomain');
      el.style.color = zone ? '' : 'var(--warn, #d29922)';
    } catch (_) { el.textContent = t('cf.syncSub'); }
  }, 250);
}
document.getElementById('prl-domain')?.addEventListener('input', (e) => { _prlShowCfZone(e.target.value.trim()); prlScheduleCertChoice(); });
document.getElementById('prl-extra-domains')?.addEventListener('input', () => prlScheduleCertChoice());

async function openProxyModal(id, tab = 'general') {
  _editingProxyId = id || null;
  document.getElementById('prl-title').textContent = id ? t('proxy.editTitle') : t('proxy.addTitle');

  // Reset tabs
  document.querySelectorAll('.prl-tab').forEach(t => t.classList.toggle('active', t.dataset.tab === tab));
  document.querySelectorAll('.prl-tab-panel').forEach(p => p.classList.toggle('active', p.id === `prl-panel-${tab}`));

  const cfRow = document.getElementById('prl-cf-row');
  if (cfRow) cfRow.style.display = _cfConfigured ? 'flex' : 'none';
  _prlShowCfZone('');

  // Reset fields
  document.getElementById('prl-domain').value = '';
  document.getElementById('prl-extra-domains').value = '';
  document.getElementById('prl-fwd-scheme').value = 'http';
  document.getElementById('prl-fwd-host').value = '';
  document.getElementById('prl-fwd-port').value = '';
  document.getElementById('prl-access-mode').value = 'public';
  document.getElementById('prl-ip-allow').value = '';
  document.getElementById('prl-ip-deny').value = '';
  document.getElementById('prl-ip-allow').style.display = 'none';
  document.getElementById('prl-ip-deny').style.display = 'none';
  document.getElementById('prl-enabled').checked = true;
  document.getElementById('prl-cf-sync').checked = false;
  document.getElementById('prl-ba-enabled').checked = false;
  document.getElementById('prl-ba-fields').style.display = 'none';
  document.getElementById('prl-ba-user').value = '';
  document.getElementById('prl-ba-pass').value = '';
  document.getElementById('prl-cache-static').checked = false;
  document.getElementById('prl-block-exploits').checked = false;
  document.getElementById('prl-websockets').checked = true;
  document.getElementById('prl-force-ssl').checked = true;
  document.getElementById('prl-http2').checked = false;
  document.getElementById('prl-hsts-enabled').checked = false;
  document.getElementById('prl-hsts-subdomains').checked = false;
  document.getElementById('prl-sec-headers').checked = false;
  document.getElementById('prl-max-body').value = '';
  document.getElementById('prl-snippet').value = '';
  document.getElementById('prl-locations').innerHTML = '';
  document.getElementById('prl-cert-info').textContent = id ? 'Loading…' : 'Save rule first to manage certificate.';
  document.getElementById('prl-cert-status').textContent = '';
  prlResetCertChoice(!id);

  if (id) {
    api('GET', '/api/proxy/rules').then(rules => {
      const r = rules.find(x => x.id === id);
      if (!r) return;
      document.getElementById('prl-domain').value = r.domain;
      document.getElementById('prl-extra-domains').value = (r.extraDomains || []).join(', ');
      document.getElementById('prl-fwd-scheme').value = r.forwardScheme || 'http';
      document.getElementById('prl-fwd-host').value = r.forwardHost || '';
      document.getElementById('prl-fwd-port').value = r.forwardPort || '';
      document.getElementById('prl-enabled').checked = r.enabled;
      document.getElementById('prl-cf-sync').checked = !!r.cfSync;
      _prlShowCfZone(r.domain);
      prlRefreshCertChoice();
      const accessMode = (r.ipAllowlist || '').trim() ? 'allow' : (r.ipDenylist || '').trim() ? 'deny' : 'public';
      document.getElementById('prl-access-mode').value = accessMode;
      document.getElementById('prl-ip-allow').value  = r.ipAllowlist || '';
      document.getElementById('prl-ip-deny').value   = r.ipDenylist || '';
      document.getElementById('prl-ip-allow').style.display = accessMode === 'allow' ? '' : 'none';
      document.getElementById('prl-ip-deny').style.display  = accessMode === 'deny'  ? '' : 'none';
      document.getElementById('prl-sec-headers').checked  = !!r.securityHeaders;
      document.getElementById('prl-cache-static').checked = !!r.cacheStatic;
      document.getElementById('prl-block-exploits').checked = !!r.blockExploits;
      document.getElementById('prl-websockets').checked = r.websockets !== false;
      document.getElementById('prl-force-ssl').checked = r.forceSsl !== false;
      document.getElementById('prl-http2').checked = !!r.http2;
      document.getElementById('prl-hsts-enabled').checked = !!r.hstsEnabled;
      document.getElementById('prl-hsts-subdomains').checked = !!r.hstsSubdomains;
      document.getElementById('prl-max-body').value   = r.maxBodySize || '';
      document.getElementById('prl-snippet').value    = r.customSnippet || '';
      const locBox = document.getElementById('prl-locations');
      (r.locations || []).forEach((loc) => locBox.appendChild(prlLocationRow(loc)));
      if (r.basicAuth?.enabled) {
        document.getElementById('prl-ba-enabled').checked = true;
        document.getElementById('prl-ba-fields').style.display = 'flex';
        document.getElementById('prl-ba-user').value = r.basicAuth.user || '';
      }
    });
    // Load cert info
    api('GET', `/api/proxy/rules/${id}/cert`).then(c => {
      const el = document.getElementById('prl-cert-info');
      if (c.expires) {
        const d = new Date(c.expires);
        const days = c.daysLeft;
        const typeLabel = c.certType === 'letsencrypt' ? "Let's Encrypt" : c.certType === 'custom' ? 'Custom' : 'Self-signed';
        el.innerHTML = `<strong>${typeLabel}</strong> — expires ${d.toLocaleDateString()} <span style="color:${days < 30 ? 'var(--danger)' : 'var(--text-faint)'}">(${days} days)</span>`;
      } else {
        el.textContent = 'Self-signed (no expiry info)';
      }
    }).catch(() => { document.getElementById('prl-cert-info').textContent = 'Could not load cert info.'; });
  }

  // Load running containers for picker
  const picker = document.getElementById('prl-picker');
  const sel = document.getElementById('prl-container-select');
  if (picker && sel) {
    picker.style.display = 'none';
    api('GET', '/api/containers').then(containers => {
      const running = (containers || []).filter(c => c.state === 'running');
      sel.innerHTML = `<option value="">– Pick a container –</option>`;
      let any = false;
      running.forEach(c => {
        // nginx runs inside the hearth container, which usually isn't on the
        // same Docker network as the target — reaching it by container name
        // only works if they happen to share a network. The host's own IP +
        // the container's *published* port always works instead (same
        // reasoning as pointing an external reverse proxy at published
        // ports), so that's what we offer here.
        const ports = (c.ports || []).filter(p => p.publicPort);
        ports.forEach(p => {
          const opt = document.createElement('option');
          opt.value = `${location.hostname}::${p.publicPort}`;
          opt.textContent = `${c.name} :${p.publicPort}`;
          sel.appendChild(opt);
          any = true;
        });
      });
      if (any) picker.style.display = 'flex';
    }).catch(() => {});
  }

  openModal('modal-proxy-rule');
}

document.getElementById('prl-pick-btn').addEventListener('click', () => {
  const val = document.getElementById('prl-container-select').value;
  if (!val) return;
  const [host, , port] = val.split(':');
  document.getElementById('prl-fwd-host').value = host;
  if (port) document.getElementById('prl-fwd-port').value = port;
});

document.getElementById('prl-save').addEventListener('click', async () => {
  const domain      = document.getElementById('prl-domain').value.trim();
  const extraDomains = document.getElementById('prl-extra-domains').value.split(',').map((s) => s.trim()).filter(Boolean);
  const forwardScheme = document.getElementById('prl-fwd-scheme').value;
  const forwardHost  = document.getElementById('prl-fwd-host').value.trim();
  const forwardPort  = document.getElementById('prl-fwd-port').value.trim();
  const enabled = document.getElementById('prl-enabled').checked;
  const cfSync  = document.getElementById('prl-cf-sync')?.checked || false;
  const baEnabled = document.getElementById('prl-ba-enabled').checked;
  const baUser    = document.getElementById('prl-ba-user').value.trim();
  const baPass    = document.getElementById('prl-ba-pass').value;
  if (!domain || !forwardHost || !forwardPort) { toast(t('proxy.requiredFields'), 'error'); return; }

  // Certificate choice (new hosts only; existing ones use the HTTPS tab).
  const certMode = _editingProxyId ? null : prlCertMode();
  const newCertFile = document.getElementById('prl-new-cert-file').files[0];
  const newKeyFile = document.getElementById('prl-new-key-file').files[0];
  if (certMode === 'upload' && (!newCertFile || !newKeyFile)) {
    toast(t('proxy.certUploadMissing'), 'error');
    prlShowTab('cert');
    return;
  }
  if (certMode === 'existing' && !document.getElementById('prl-cert-existing').value) {
    toast(t('proxy.certNoMatch'), 'error');
    prlShowTab('cert');
    return;
  }

  const accessMode = document.getElementById('prl-access-mode').value;
  const locations = collectEdit('prl-locations', (l) => (l.path && l.forwardHost && l.forwardPort) ? l : null);

  const payload = {
    domain, extraDomains, forwardScheme, forwardHost, forwardPort, locations,
    enabled, cfSync,
    basicAuth: { enabled: baEnabled, user: baUser, ...(baPass ? { password: baPass } : {}) },
    ipAllowlist: accessMode === 'allow' ? document.getElementById('prl-ip-allow').value.trim() : '',
    ipDenylist:  accessMode === 'deny'  ? document.getElementById('prl-ip-deny').value.trim()  : '',
    securityHeaders: document.getElementById('prl-sec-headers').checked,
    hstsEnabled:     document.getElementById('prl-hsts-enabled').checked,
    hstsSubdomains:  document.getElementById('prl-hsts-subdomains').checked,
    forceSsl:        document.getElementById('prl-force-ssl').checked,
    http2:           document.getElementById('prl-http2').checked,
    blockExploits:   document.getElementById('prl-block-exploits').checked,
    websockets:      document.getElementById('prl-websockets').checked,
    cacheStatic:     document.getElementById('prl-cache-static').checked,
    maxBodySize:     document.getElementById('prl-max-body').value.trim(),
    customSnippet:   document.getElementById('prl-snippet').value,
  };
  if (certMode) {
    payload.cert = certMode === 'existing'
      ? { mode: 'existing', ref: document.getElementById('prl-cert-existing').value }
      : { mode: certMode };
  }

  const btn = document.getElementById('prl-save');
  btn.disabled = true;
  try {
    if (_editingProxyId) {
      await api('PUT', `/api/proxy/rules/${_editingProxyId}`, payload);
    } else {
      const created = await api('POST', '/api/proxy/rules', payload);
      if (certMode === 'upload') {
        const fd = new FormData();
        fd.append('cert', newCertFile);
        fd.append('key', newKeyFile);
        const up = await fetch(`/api/proxy/rules/${created.id}/cert/upload`, { method: 'POST', body: fd, credentials: 'same-origin' });
        const upBody = await up.json().catch(() => ({}));
        if (!up.ok || !upBody.ok) toast(t('proxy.certUploadFailed', { error: upBody.error || up.status }), 'error');
      }
    }
    // The dialog closes right away; a certificate being fetched shows its
    // steps in the list row.
    toast(certMode === 'letsencrypt' ? t('proxy.savedFetching') : t('proxy.saved'));
    closeModal('modal-proxy-rule');
    loadProxyRules();
  } catch (err) { toast(err.message, 'error'); }
  finally { btn.disabled = false; }
});

// ---------- Cert management ----------
let _currentCertRuleId = null;

async function prlRequestLE() {
  if (!_editingProxyId) return;
  const btn = document.getElementById('prl-le-btn');
  const status = document.getElementById('prl-cert-status');
  btn.disabled = true; btn.innerHTML = `${hearthSpinner(14)} Requesting…`;
  status.textContent = 'Contacting Let\'s Encrypt… this may take up to 60s';
  status.style.color = 'var(--text-faint)';
  try {
    const r = await api('POST', `/api/proxy/rules/${_editingProxyId}/cert/letsencrypt`);
    status.textContent = `✓ Certificate issued! Expires ${new Date(r.expires).toLocaleDateString()} (${r.daysLeft} days)`;
    status.style.color = 'var(--ok)';
    document.getElementById('prl-cert-info').textContent = `Let's Encrypt — expires ${new Date(r.expires).toLocaleDateString()}`;
    loadProxyRules();
  } catch(e) {
    status.textContent = `✗ ${e.message}`;
    status.style.color = 'var(--danger)';
  }
  finally { btn.disabled = false; btn.textContent = t('proxy.requestLE'); }
}

async function prlUploadCert() {
  if (!_editingProxyId) { toast('Save rule first', 'error'); return; }
  const certFile = document.getElementById('prl-cert-file').files[0];
  const keyFile  = document.getElementById('prl-key-file').files[0];
  if (!certFile || !keyFile) { toast('Select both cert and key files', 'error'); return; }
  const fd = new FormData();
  fd.append('cert', certFile);
  fd.append('key', keyFile);
  const btn = document.getElementById('prl-upload-btn');
  btn.disabled = true; btn.textContent = 'Uploading…';
  try {
    const res = await fetch(`/api/proxy/rules/${_editingProxyId}/cert/upload`, {
      method: 'POST', body: fd,
    });
    const r = await res.json();
    if (!r.ok) throw new Error(r.error || 'Upload failed');
    toast('Certificate uploaded');
    document.getElementById('prl-cert-status').textContent = '✓ Custom certificate applied';
    document.getElementById('prl-cert-status').style.color = 'var(--ok)';
    loadProxyRules();
  } catch(e) { toast(e.message, 'error'); }
  finally { btn.disabled = false; btn.textContent = 'Apply Upload'; }
}

async function prlDeleteCert() {
  if (!_editingProxyId) { toast('Save rule first', 'error'); return; }
  if (!await hearthConfirm({ title: t('proxy.deleteCertConfirm'), confirm: t('confirm.delete') })) return;
  const btn = document.getElementById('prl-delete-cert-btn');
  btn.disabled = true;
  try {
    const r = await api('DELETE', `/api/proxy/rules/${_editingProxyId}/cert`);
    toast('Certificate reset to self-signed');
    document.getElementById('prl-cert-info').textContent = 'Self-signed (no expiry info)';
    document.getElementById('prl-cert-status').textContent = '';
    loadProxyRules();
  } catch(e) { toast(e.message, 'error'); }
  finally { btn.disabled = false; }
}

// ---------- Reverse Proxy sub-navigation ----------
function loadProxyAllViews() {
  loadProxyRules();
  loadRedirectRules();
  loadStreamRules();
  loadNotFoundHosts();
}

const _proxyAddHandlers = {
  hosts: () => openProxyModal(null),
  redirects: () => openRedirectModal(null),
  streams: () => openStreamModal(null),
  '404hosts': () => open404Modal(null),
};

document.querySelectorAll('.proxy-subnav-tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.proxy-subnav-tab').forEach((x) => x.classList.remove('active'));
    document.querySelectorAll('.proxy-subview').forEach((x) => x.classList.remove('active'));
    tab.classList.add('active');
    tab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    document.getElementById(`proxy-subview-${tab.dataset.proxyView}`)?.classList.add('active');
    const add = document.getElementById('add-proxy-btn');
    const key = { hosts: 'proxy.addRule', redirects: 'proxy.addRedirect', streams: 'proxy.addStream', '404hosts': 'proxy.add404' }[tab.dataset.proxyView];
    if (add && key) { add.setAttribute('data-i18n', key); add.textContent = t(key); }
  });
});

document.getElementById('add-proxy-btn').addEventListener('click', () => {
  const activeView = document.querySelector('.proxy-subnav-tab.active')?.dataset.proxyView || 'hosts';
  (_proxyAddHandlers[activeView] || _proxyAddHandlers.hosts)();
});

// ---------- Redirection Hosts ----------
async function loadRedirectRules() {
  const rules = await api('GET', '/api/proxy/redirects').catch(() => []);
  const box = document.getElementById('redirect-rules-list');
  if (!box) return;
  if (!rules.length) {
    box.innerHTML = `<div class="empty">${t('proxy.redirectEmpty')}</div>`;
    return;
  }
  box.innerHTML = `<table class="t cards kv proxy-table"><thead><tr><th scope="col">${esc(t('proxy.colDomain'))}</th><th scope="col">${esc(t('proxy.colRedirectTo'))}</th><th scope="col">${esc(t('proxy.colCert'))}</th><th scope="col">${esc(t('proxy.colActive'))}</th><th scope="col"><span class="sr-only">${esc(t('col.actions'))}</span></th></tr></thead><tbody>${rules.map((r) => `
    <tr>
      <th scope="row"><div class="name"><div class="name-main"><div class="title">${esc(r.domain)}</div>${(r.extraDomains || []).length ? `<div class="sub">${esc(t('proxy.moreDomains', { n: r.extraDomains.length }))}</div>` : ''}</div></div></th>
      <td data-label="${esc(t('proxy.colRedirectTo'))}"><div><span class="mono">${esc(r.targetUrl)}</span><div class="sub">${esc(t('proxy.statusCode', { code: r.statusCode }))}${r.preservePath ? ' · ' + esc(t('proxy.redirectPreservePath')) : ''}</div></div></td>
      <td data-label="${esc(t('proxy.colCert'))}">${simpleCertCell(r, 'rdl')}</td>
      <td data-label="${esc(t('proxy.colActive'))}"><label class="switch" title="${esc(t('proxy.colActive'))}"><input type="checkbox" ${r.enabled ? 'checked' : ''} data-rdl-toggle="${esc(r.id)}" aria-label="${esc(t('proxy.hostActive', { domain: r.domain }))}"><span></span></label></td>
      <td><div class="actions">
        <button class="ib" type="button" data-rdl-edit="${esc(r.id)}" title="${esc(t('proxy.editEntry'))}" aria-label="${esc(t('proxy.editEntry'))}">${ico('edit')}</button>
        <button class="ib danger" type="button" data-rdl-del="${esc(r.id)}" title="${esc(t('proxy.deleteEntry'))}" aria-label="${esc(t('proxy.deleteEntry'))}">${ico('trash')}</button>
      </div></td>
    </tr>`).join('')}</tbody></table>`;
}

document.getElementById('redirect-rules-list').addEventListener('click', async (e) => {
  const delBtn = e.target.closest('[data-rdl-del]');
  if (delBtn) {
    if (!await hearthConfirm({ title: t('proxy.deleteConfirm'), confirm: t('confirm.delete') })) return;
    await api('DELETE', `/api/proxy/redirects/${delBtn.dataset.rdlDel}`).catch((err) => toast(err.message, 'error'));
    loadRedirectRules();
    return;
  }
  const editBtn = e.target.closest('[data-rdl-edit]');
  if (editBtn) { openRedirectModal(editBtn.dataset.rdlEdit); return; }
  const certBadge = e.target.closest('[data-rdl-cert]');
  if (certBadge) { openRedirectModal(certBadge.dataset.rdlCert, 'cert'); return; }
});

document.getElementById('redirect-rules-list').addEventListener('change', async (e) => {
  const toggle = e.target.closest('[data-rdl-toggle]');
  if (!toggle) return;
  await api('PUT', `/api/proxy/redirects/${toggle.dataset.rdlToggle}`, { enabled: toggle.checked })
    .catch((err) => { toast(err.message, 'error'); toggle.checked = !toggle.checked; });
  loadRedirectRules();
});

let _editingRedirectId = null;

document.querySelectorAll('[data-rdl-tab]').forEach(tab => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('#modal-redirect-rule .prl-tab').forEach(t => t.classList.remove('active'));
    document.querySelectorAll('#modal-redirect-rule .prl-tab-panel').forEach(p => p.classList.remove('active'));
    tab.classList.add('active');
    document.getElementById(`rdl-panel-${tab.dataset.rdlTab}`)?.classList.add('active');
  });
});

async function openRedirectModal(id, tab = 'general') {
  _editingRedirectId = id || null;
  document.getElementById('rdl-title').textContent = id ? t('proxy.redirectEditTitle') : t('proxy.redirectAddTitle');

  document.querySelectorAll('[data-rdl-tab]').forEach(t => t.classList.toggle('active', t.dataset.rdlTab === tab));
  document.querySelectorAll('#modal-redirect-rule .prl-tab-panel').forEach(p => p.classList.toggle('active', p.id === `rdl-panel-${tab}`));

  document.getElementById('rdl-domain').value = '';
  document.getElementById('rdl-extra-domains').value = '';
  document.getElementById('rdl-target-url').value = '';
  document.getElementById('rdl-status-code').value = '301';
  document.getElementById('rdl-preserve-path').checked = false;
  document.getElementById('rdl-enabled').checked = true;
  document.getElementById('rdl-force-ssl').checked = true;
  document.getElementById('rdl-http2').checked = false;
  document.getElementById('rdl-hsts-enabled').checked = false;
  document.getElementById('rdl-hsts-subdomains').checked = false;
  document.getElementById('rdl-cert-info').textContent = id ? 'Loading…' : t('proxy.certSaveFirst');
  document.getElementById('rdl-cert-status').textContent = '';

  if (id) {
    api('GET', '/api/proxy/redirects').then(rules => {
      const r = rules.find(x => x.id === id);
      if (!r) return;
      document.getElementById('rdl-domain').value = r.domain;
      document.getElementById('rdl-extra-domains').value = (r.extraDomains || []).join(', ');
      document.getElementById('rdl-target-url').value = r.targetUrl || '';
      document.getElementById('rdl-status-code').value = String(r.statusCode || 301);
      document.getElementById('rdl-preserve-path').checked = !!r.preservePath;
      document.getElementById('rdl-enabled').checked = r.enabled;
      document.getElementById('rdl-force-ssl').checked = r.forceSsl !== false;
      document.getElementById('rdl-http2').checked = !!r.http2;
      document.getElementById('rdl-hsts-enabled').checked = !!r.hstsEnabled;
      document.getElementById('rdl-hsts-subdomains').checked = !!r.hstsSubdomains;
    });
    api('GET', `/api/proxy/redirects/${id}/cert`).then(c => {
      const el = document.getElementById('rdl-cert-info');
      if (c.expires) {
        const d = new Date(c.expires);
        const typeLabel = c.certType === 'letsencrypt' ? "Let's Encrypt" : 'Self-signed';
        el.innerHTML = `<strong>${typeLabel}</strong> — expires ${d.toLocaleDateString()} <span style="color:${c.daysLeft < 30 ? 'var(--danger)' : 'var(--text-faint)'}">(${c.daysLeft} days)</span>`;
      } else {
        el.textContent = 'Self-signed (no expiry info)';
      }
    }).catch(() => { document.getElementById('rdl-cert-info').textContent = 'Could not load cert info.'; });
  }

  openModal('modal-redirect-rule');
}

document.getElementById('rdl-save').addEventListener('click', async () => {
  const domain = document.getElementById('rdl-domain').value.trim();
  const extraDomains = document.getElementById('rdl-extra-domains').value.split(',').map((s) => s.trim()).filter(Boolean);
  const targetUrl = document.getElementById('rdl-target-url').value.trim();
  if (!domain || !targetUrl) { toast(t('proxy.requiredFields'), 'error'); return; }

  const payload = {
    domain, extraDomains, targetUrl,
    statusCode: parseInt(document.getElementById('rdl-status-code').value, 10),
    preservePath: document.getElementById('rdl-preserve-path').checked,
    enabled: document.getElementById('rdl-enabled').checked,
    forceSsl: document.getElementById('rdl-force-ssl').checked,
    http2: document.getElementById('rdl-http2').checked,
    hstsEnabled: document.getElementById('rdl-hsts-enabled').checked,
    hstsSubdomains: document.getElementById('rdl-hsts-subdomains').checked,
  };

  const btn = document.getElementById('rdl-save');
  btn.disabled = true;
  try {
    if (_editingRedirectId) {
      await api('PUT', `/api/proxy/redirects/${_editingRedirectId}`, payload);
    } else {
      await api('POST', '/api/proxy/redirects', payload);
    }
    toast(t('proxy.saved'));
    closeModal('modal-redirect-rule');
    loadRedirectRules();
  } catch (err) { toast(err.message, 'error'); }
  finally { btn.disabled = false; }
});

async function rdlRequestLE() {
  if (!_editingRedirectId) return;
  const btn = document.getElementById('rdl-le-btn');
  const status = document.getElementById('rdl-cert-status');
  btn.disabled = true; btn.innerHTML = `${hearthSpinner(14)} Requesting…`;
  status.textContent = 'Contacting Let\'s Encrypt… this may take up to 60s';
  status.style.color = 'var(--text-faint)';
  try {
    const r = await api('POST', `/api/proxy/redirects/${_editingRedirectId}/cert/letsencrypt`);
    status.textContent = `✓ Certificate issued! Expires ${new Date(r.expires).toLocaleDateString()} (${r.daysLeft} days)`;
    status.style.color = 'var(--ok)';
    document.getElementById('rdl-cert-info').textContent = `Let's Encrypt — expires ${new Date(r.expires).toLocaleDateString()}`;
    loadRedirectRules();
  } catch(e) {
    status.textContent = `✗ ${e.message}`;
    status.style.color = 'var(--danger)';
  }
  finally { btn.disabled = false; btn.innerHTML = `<span>${esc(t('proxy.requestLE'))}</span>`; }
}

async function rdlDeleteCert() {
  if (!_editingRedirectId) { toast('Save rule first', 'error'); return; }
  if (!await hearthConfirm({ title: t('proxy.deleteCertConfirm'), confirm: t('confirm.delete') })) return;
  const btn = document.getElementById('rdl-delete-cert-btn');
  btn.disabled = true;
  try {
    await api('DELETE', `/api/proxy/redirects/${_editingRedirectId}/cert`);
    toast('Certificate reset to self-signed');
    document.getElementById('rdl-cert-info').textContent = 'Self-signed (no expiry info)';
    document.getElementById('rdl-cert-status').textContent = '';
    loadRedirectRules();
  } catch(e) { toast(e.message, 'error'); }
  finally { btn.disabled = false; }
}

// ---------- 404 Hosts ----------
async function loadNotFoundHosts() {
  const rules = await api('GET', '/api/proxy/404hosts').catch(() => []);
  const box = document.getElementById('notfound-rules-list');
  if (!box) return;
  if (!rules.length) {
    box.innerHTML = `<div class="empty">${t('proxy.notFoundEmpty')}</div>`;
    return;
  }
  box.innerHTML = `<table class="t cards kv proxy-table"><thead><tr><th scope="col">${esc(t('proxy.colDomain'))}</th><th scope="col">${esc(t('proxy.colCert'))}</th><th scope="col">${esc(t('proxy.colActive'))}</th><th scope="col"><span class="sr-only">${esc(t('col.actions'))}</span></th></tr></thead><tbody>${rules.map((r) => `
    <tr>
      <th scope="row"><div class="name"><div class="name-main"><div class="title">${esc(r.domain)}</div>${(r.extraDomains || []).length ? `<div class="sub">${esc(t('proxy.moreDomains', { n: r.extraDomains.length }))}</div>` : ''}</div></div></th>
      <td data-label="${esc(t('proxy.colCert'))}">${simpleCertCell(r, 'nfh')}</td>
      <td data-label="${esc(t('proxy.colActive'))}"><label class="switch" title="${esc(t('proxy.colActive'))}"><input type="checkbox" ${r.enabled ? 'checked' : ''} data-nfh-toggle="${esc(r.id)}" aria-label="${esc(t('proxy.hostActive', { domain: r.domain }))}"><span></span></label></td>
      <td><div class="actions">
        <button class="ib" type="button" data-nfh-edit="${esc(r.id)}" title="${esc(t('proxy.editEntry'))}" aria-label="${esc(t('proxy.editEntry'))}">${ico('edit')}</button>
        <button class="ib danger" type="button" data-nfh-del="${esc(r.id)}" title="${esc(t('proxy.deleteEntry'))}" aria-label="${esc(t('proxy.deleteEntry'))}">${ico('trash')}</button>
      </div></td>
    </tr>`).join('')}</tbody></table>`;
}

document.getElementById('notfound-rules-list').addEventListener('click', async (e) => {
  const delBtn = e.target.closest('[data-nfh-del]');
  if (delBtn) {
    if (!await hearthConfirm({ title: t('proxy.deleteConfirm'), confirm: t('confirm.delete') })) return;
    await api('DELETE', `/api/proxy/404hosts/${delBtn.dataset.nfhDel}`).catch((err) => toast(err.message, 'error'));
    loadNotFoundHosts();
    return;
  }
  const editBtn = e.target.closest('[data-nfh-edit]');
  if (editBtn) { open404Modal(editBtn.dataset.nfhEdit); return; }
  const certBadge = e.target.closest('[data-nfh-cert]');
  if (certBadge) { open404Modal(certBadge.dataset.nfhCert, 'cert'); return; }
});

document.getElementById('notfound-rules-list').addEventListener('change', async (e) => {
  const toggle = e.target.closest('[data-nfh-toggle]');
  if (!toggle) return;
  await api('PUT', `/api/proxy/404hosts/${toggle.dataset.nfhToggle}`, { enabled: toggle.checked })
    .catch((err) => { toast(err.message, 'error'); toggle.checked = !toggle.checked; });
  loadNotFoundHosts();
});

let _editing404Id = null;

document.querySelectorAll('[data-nfh-tab]').forEach(tab => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('#modal-404host .prl-tab').forEach(t => t.classList.remove('active'));
    document.querySelectorAll('#modal-404host .prl-tab-panel').forEach(p => p.classList.remove('active'));
    tab.classList.add('active');
    document.getElementById(`nfh-panel-${tab.dataset.nfhTab}`)?.classList.add('active');
  });
});

async function open404Modal(id, tab = 'general') {
  _editing404Id = id || null;
  document.getElementById('nfh-title').textContent = id ? t('proxy.notFoundEditTitle') : t('proxy.notFoundAddTitle');

  document.querySelectorAll('[data-nfh-tab]').forEach(t => t.classList.toggle('active', t.dataset.nfhTab === tab));
  document.querySelectorAll('#modal-404host .prl-tab-panel').forEach(p => p.classList.toggle('active', p.id === `nfh-panel-${tab}`));

  document.getElementById('nfh-domain').value = '';
  document.getElementById('nfh-extra-domains').value = '';
  document.getElementById('nfh-enabled').checked = true;
  document.getElementById('nfh-http2').checked = false;
  document.getElementById('nfh-hsts-enabled').checked = false;
  document.getElementById('nfh-hsts-subdomains').checked = false;
  document.getElementById('nfh-cert-info').textContent = id ? 'Loading…' : t('proxy.certSaveFirst');
  document.getElementById('nfh-cert-status').textContent = '';

  if (id) {
    api('GET', '/api/proxy/404hosts').then(rules => {
      const r = rules.find(x => x.id === id);
      if (!r) return;
      document.getElementById('nfh-domain').value = r.domain;
      document.getElementById('nfh-extra-domains').value = (r.extraDomains || []).join(', ');
      document.getElementById('nfh-enabled').checked = r.enabled;
      document.getElementById('nfh-http2').checked = !!r.http2;
      document.getElementById('nfh-hsts-enabled').checked = !!r.hstsEnabled;
      document.getElementById('nfh-hsts-subdomains').checked = !!r.hstsSubdomains;
    });
    api('GET', `/api/proxy/404hosts/${id}/cert`).then(c => {
      const el = document.getElementById('nfh-cert-info');
      if (c.expires) {
        const d = new Date(c.expires);
        const typeLabel = c.certType === 'letsencrypt' ? "Let's Encrypt" : 'Self-signed';
        el.innerHTML = `<strong>${typeLabel}</strong> — expires ${d.toLocaleDateString()} <span style="color:${c.daysLeft < 30 ? 'var(--danger)' : 'var(--text-faint)'}">(${c.daysLeft} days)</span>`;
      } else {
        el.textContent = 'Self-signed (no expiry info)';
      }
    }).catch(() => { document.getElementById('nfh-cert-info').textContent = 'Could not load cert info.'; });
  }

  openModal('modal-404host');
}

document.getElementById('nfh-save').addEventListener('click', async () => {
  const domain = document.getElementById('nfh-domain').value.trim();
  const extraDomains = document.getElementById('nfh-extra-domains').value.split(',').map((s) => s.trim()).filter(Boolean);
  if (!domain) { toast(t('proxy.requiredFields'), 'error'); return; }

  const payload = {
    domain, extraDomains,
    enabled: document.getElementById('nfh-enabled').checked,
    http2: document.getElementById('nfh-http2').checked,
    hstsEnabled: document.getElementById('nfh-hsts-enabled').checked,
    hstsSubdomains: document.getElementById('nfh-hsts-subdomains').checked,
  };

  const btn = document.getElementById('nfh-save');
  btn.disabled = true;
  try {
    if (_editing404Id) {
      await api('PUT', `/api/proxy/404hosts/${_editing404Id}`, payload);
    } else {
      await api('POST', '/api/proxy/404hosts', payload);
    }
    toast(t('proxy.saved'));
    closeModal('modal-404host');
    loadNotFoundHosts();
  } catch (err) { toast(err.message, 'error'); }
  finally { btn.disabled = false; }
});

async function nfhRequestLE() {
  if (!_editing404Id) return;
  const btn = document.getElementById('nfh-le-btn');
  const status = document.getElementById('nfh-cert-status');
  btn.disabled = true; btn.innerHTML = `${hearthSpinner(14)} Requesting…`;
  status.textContent = 'Contacting Let\'s Encrypt… this may take up to 60s';
  status.style.color = 'var(--text-faint)';
  try {
    const r = await api('POST', `/api/proxy/404hosts/${_editing404Id}/cert/letsencrypt`);
    status.textContent = `✓ Certificate issued! Expires ${new Date(r.expires).toLocaleDateString()} (${r.daysLeft} days)`;
    status.style.color = 'var(--ok)';
    document.getElementById('nfh-cert-info').textContent = `Let's Encrypt — expires ${new Date(r.expires).toLocaleDateString()}`;
    loadNotFoundHosts();
  } catch(e) {
    status.textContent = `✗ ${e.message}`;
    status.style.color = 'var(--danger)';
  }
  finally { btn.disabled = false; btn.innerHTML = `<span>${esc(t('proxy.requestLE'))}</span>`; }
}

async function nfhDeleteCert() {
  if (!_editing404Id) { toast('Save rule first', 'error'); return; }
  if (!await hearthConfirm({ title: t('proxy.deleteCertConfirm'), confirm: t('confirm.delete') })) return;
  const btn = document.getElementById('nfh-delete-cert-btn');
  btn.disabled = true;
  try {
    await api('DELETE', `/api/proxy/404hosts/${_editing404Id}/cert`);
    toast('Certificate reset to self-signed');
    document.getElementById('nfh-cert-info').textContent = 'Self-signed (no expiry info)';
    document.getElementById('nfh-cert-status').textContent = '';
    loadNotFoundHosts();
  } catch(e) { toast(e.message, 'error'); }
  finally { btn.disabled = false; }
}

// ---------- Streams ----------
async function loadStreamRules() {
  const rules = await api('GET', '/api/proxy/streams').catch(() => []);
  const box = document.getElementById('stream-rules-list');
  if (!box) return;
  if (!rules.length) {
    box.innerHTML = `<div class="empty">${t('proxy.streamEmpty')}</div>`;
    return;
  }
  box.innerHTML = `<table class="t cards kv proxy-table"><thead><tr><th scope="col">${esc(t('col.name'))}</th><th scope="col">${esc(t('proxy.colListen'))}</th><th scope="col">${esc(t('proxy.streamForwardTo'))}</th><th scope="col">${esc(t('proxy.colActive'))}</th><th scope="col"><span class="sr-only">${esc(t('col.actions'))}</span></th></tr></thead><tbody>${rules.map((r) => `
    <tr>
      <th scope="row"><div class="name"><div class="name-main"><div class="title">${esc(r.name || t('proxy.streamPort', { port: r.listenPort }))}</div></div></div></th>
      <td data-label="${esc(t('proxy.colListen'))}"><span class="mono">${r.listenPort}/${esc(r.protocol)}</span></td>
      <td data-label="${esc(t('proxy.streamForwardTo'))}"><span class="mono">${esc(r.forwardHost)}:${r.forwardPort}</span></td>
      <td data-label="${esc(t('proxy.colActive'))}"><label class="switch" title="${esc(t('proxy.colActive'))}"><input type="checkbox" ${r.enabled ? 'checked' : ''} data-strm-toggle="${esc(r.id)}" aria-label="${esc(t('proxy.hostActive', { domain: r.name || r.listenPort }))}"><span></span></label></td>
      <td><div class="actions">
        <button class="ib" type="button" data-strm-edit="${esc(r.id)}" title="${esc(t('proxy.editEntry'))}" aria-label="${esc(t('proxy.editEntry'))}">${ico('edit')}</button>
        <button class="ib danger" type="button" data-strm-del="${esc(r.id)}" title="${esc(t('proxy.deleteEntry'))}" aria-label="${esc(t('proxy.deleteEntry'))}">${ico('trash')}</button>
      </div></td>
    </tr>`).join('')}</tbody></table>`;
}

document.getElementById('stream-rules-list').addEventListener('click', async (e) => {
  const delBtn = e.target.closest('[data-strm-del]');
  if (delBtn) {
    if (!await hearthConfirm({ title: t('proxy.deleteConfirm'), confirm: t('confirm.delete') })) return;
    await api('DELETE', `/api/proxy/streams/${delBtn.dataset.strmDel}`).catch((err) => toast(err.message, 'error'));
    loadStreamRules();
    return;
  }
  const editBtn = e.target.closest('[data-strm-edit]');
  if (editBtn) { openStreamModal(editBtn.dataset.strmEdit); return; }
});

document.getElementById('stream-rules-list').addEventListener('change', async (e) => {
  const toggle = e.target.closest('[data-strm-toggle]');
  if (!toggle) return;
  await api('PUT', `/api/proxy/streams/${toggle.dataset.strmToggle}`, { enabled: toggle.checked })
    .catch((err) => { toast(err.message, 'error'); toggle.checked = !toggle.checked; });
  loadStreamRules();
});

let _editingStreamId = null;

async function openStreamModal(id) {
  _editingStreamId = id || null;
  document.getElementById('strm-title').textContent = id ? t('proxy.streamEditTitle') : t('proxy.streamAddTitle');

  document.getElementById('strm-name').value = '';
  document.getElementById('strm-listen-port').value = '';
  document.getElementById('strm-protocol').value = 'tcp';
  document.getElementById('strm-forward-host').value = '';
  document.getElementById('strm-forward-port').value = '';
  document.getElementById('strm-enabled').checked = true;

  if (id) {
    const rules = await api('GET', '/api/proxy/streams').catch(() => []);
    const r = rules.find(x => x.id === id);
    if (r) {
      document.getElementById('strm-name').value = r.name || '';
      document.getElementById('strm-listen-port').value = r.listenPort;
      document.getElementById('strm-protocol').value = r.protocol;
      document.getElementById('strm-forward-host').value = r.forwardHost;
      document.getElementById('strm-forward-port').value = r.forwardPort;
      document.getElementById('strm-enabled').checked = r.enabled;
    }
  }

  openModal('modal-stream');
}

document.getElementById('strm-save').addEventListener('click', async () => {
  const name = document.getElementById('strm-name').value.trim();
  const listenPort = document.getElementById('strm-listen-port').value.trim();
  const protocol = document.getElementById('strm-protocol').value;
  const forwardHost = document.getElementById('strm-forward-host').value.trim();
  const forwardPort = document.getElementById('strm-forward-port').value.trim();
  if (!listenPort || !forwardHost || !forwardPort) { toast(t('proxy.requiredFields'), 'error'); return; }

  const payload = { name, listenPort, protocol, forwardHost, forwardPort, enabled: document.getElementById('strm-enabled').checked };

  const btn = document.getElementById('strm-save');
  btn.disabled = true;
  try {
    if (_editingStreamId) {
      await api('PUT', `/api/proxy/streams/${_editingStreamId}`, payload);
    } else {
      await api('POST', '/api/proxy/streams', payload);
    }
    toast(t('proxy.saved'));
    closeModal('modal-stream');
    loadStreamRules();
  } catch (err) { toast(err.message, 'error'); }
  finally { btn.disabled = false; }
});

// ---------- Traffic Logs ----------
let _currentLogRuleId = null;

async function loadProxyLogs(ruleId) {
  _currentLogRuleId = ruleId;
  const rules = await api('GET', '/api/proxy/rules').catch(() => []);
  const rule = (rules || []).find(r => r.id === ruleId);
  document.getElementById('pll-title').textContent = `Traffic Logs — ${rule?.domain || ruleId}`;

  const [logs, stats] = await Promise.all([
    api('GET', `/api/proxy/rules/${ruleId}/logs`).catch(() => ({ entries: [] })),
    api('GET', `/api/proxy/rules/${ruleId}/stats`).catch(() => ({ total: 0, s2xx: 0, s3xx: 0, s4xx: 0, s5xx: 0 })),
  ]);

  document.getElementById('pll-stats').innerHTML = `
    <div class="log-stat-card"><div class="log-stat-num">${stats.total}</div><div class="log-stat-label">Total</div></div>
    <div class="log-stat-card"><div class="log-stat-num s2xx">${stats.s2xx}</div><div class="log-stat-label">2xx OK</div></div>
    <div class="log-stat-card"><div class="log-stat-num s3xx">${stats.s3xx}</div><div class="log-stat-label">3xx Redirect</div></div>
    <div class="log-stat-card"><div class="log-stat-num s4xx">${stats.s4xx}</div><div class="log-stat-label">4xx Client</div></div>
    <div class="log-stat-card"><div class="log-stat-num s5xx">${stats.s5xx}</div><div class="log-stat-label">5xx Error</div></div>
  `;

  const tbody = document.getElementById('pll-body');
  if (!logs.entries.length) {
    tbody.innerHTML = `<tr><td colspan="6" style="text-align:center;color:var(--text-faint);padding:20px">No log entries yet</td></tr>`;
  } else {
    tbody.innerHTML = logs.entries.map(e => {
      const cls = e.status >= 500 ? 's5' : e.status >= 400 ? 's4' : e.status >= 300 ? 's3' : 's2';
      const time = e.time ? new Date(e.time).toLocaleTimeString() : '–';
      const uri = esc((e.uri || '').slice(0, 60));
      return `<tr>
        <td><span class="log-status ${cls}"></span>${e.status}</td>
        <td>${esc(e.method || '–')}</td>
        <td title="${esc(e.uri || '')}">${uri}</td>
        <td>${e.bytes > 1024 ? (e.bytes/1024).toFixed(1)+'k' : e.bytes+'b'}</td>
        <td>${esc(e.ip || '–')}</td>
        <td>${time}</td>
      </tr>`;
    }).join('');
  }

  openModal('modal-proxy-logs');
}

// ---------- Cloudflare Settings helpers ----------
async function cfDetectPublicIp(btn) {
  if (!btn) btn = document.getElementById('s-cf-detect-ip');
  if (!btn) return;
  btn.disabled = true; btn.textContent = '…';
  try {
    const r = await api('GET', '/api/system/public-ip');
    if (r.ok) { document.getElementById('s-cf-ip').value = r.ip; toast(t('cf.publicIpFound', { ip: r.ip })); }
    else toast(r.error, 'error');
  } catch(e) { toast(e.message, 'error'); }
  finally { btn.disabled = false; btn.textContent = t('cf.detect'); }
}

// ---------- Firewall ----------
const FW_QUICK_PORTS = [
  { name: 'SSH',      port: 22,    proto: 'tcp' },
  { name: 'HTTP',     port: 80,    proto: 'tcp' },
  { name: 'HTTPS',    port: 443,   proto: 'tcp' },
  { name: 'DNS',      port: 53,    proto: 'udp' },
  { name: 'SMB',      port: 445,   proto: 'tcp' },
  { name: 'Plex',     port: 32400, proto: 'tcp' },
  { name: 'Hearth',   port: 4500,  proto: 'tcp' },
];

let _fwAvailable    = false;
let _fwLiveInterval = null;
let _fwStoredRules  = [];
let _fwAliases      = [];
let _fwAllLogs      = [];
let _fwEditId       = null;
let _fwAliasEditId  = null;
let _fwImportData   = null;

// Surfaces per-rule sync failures (e.g. a rule referencing a since-renamed alias)
// that the backend reports as ok:true alongside — those must not go unnoticed.
function fwShowWarnings(result) {
  if (result?.warnings?.length) {
    toast(result.warnings.map(w => w.error).join(' · '), 'error');
  }
}

async function loadFirewall() {
  const info = await api('GET', '/api/firewall/status').catch(() => ({ available: false }));
  _fwAvailable = !!info.available;

  const unavailEl   = document.getElementById('fw-unavail');
  const contentEl   = document.getElementById('fw-normal-content');
  const toggleBtn   = document.getElementById('fw-toggle-btn');
  const addBtn      = document.getElementById('fw-add-rule-btn');
  const exportBtn   = document.getElementById('fw-export-btn');
  const importBtn   = document.getElementById('fw-import-btn');

  unavailEl.style.display = _fwAvailable ? 'none' : '';
  contentEl.style.display = _fwAvailable ? '' : 'none';
  if (toggleBtn)  toggleBtn.style.display  = _fwAvailable ? '' : 'none';
  if (addBtn)     addBtn.style.display     = _fwAvailable ? '' : 'none';
  if (exportBtn)  exportBtn.style.display  = _fwAvailable ? '' : 'none';
  if (importBtn)  importBtn.style.display  = _fwAvailable ? '' : 'none';
  document.getElementById('fw-sub').hidden = !_fwAvailable;
  if (_currentView === 'firewall') updateFab('firewall');

  const badge = document.getElementById('fw-status-badge');
  if (badge) {
    badge.className = `status ${info.active ? 'ok' : 'off'}`;
    document.getElementById('fw-status-text').textContent = info.active ? t('firewall.activeUfw') : t('firewall.inactive');
  }
  if (toggleBtn) {
    const isActive = !!info.active;
    toggleBtn.textContent = isActive ? t('firewall.disable') : t('firewall.enable');
    toggleBtn.className   = isActive ? 'btn danger' : 'btn primary';
    document.getElementById('fw-toggle-title').textContent = isActive ? t('firewall.disableTitle') : t('firewall.enableTitle');
    document.getElementById('fw-toggle-text').textContent  = isActive ? t('firewall.disableText') : t('firewall.enableText');
    document.getElementById('fw-danger').classList.toggle('is-off', !isActive);
  }

  if (!_fwAvailable) return;

  _fwStoredRules    = info.stored  || [];
  _fwAliases        = info.aliases || [];
  const ufwRules    = info.rules   || [];
  const unmanaged   = ufwRules.filter(r => !r.hearthId);

  const txt = document.getElementById('fw-status-text');
  if (txt) {
    const parts = [info.active ? t('firewall.activeUfw') : t('firewall.inactive'), t('firewall.ownRules', { n: _fwStoredRules.length })];
    if (unmanaged.length) parts.push(t('firewall.extRules', { n: unmanaged.length }));
    txt.textContent = parts.join(' · ');
  }

  const rawEl = document.getElementById('fw-raw-output');
  if (rawEl) rawEl.textContent = info.raw || '–';

  // Quick preset pills (port active = any ALLOW rule for that port exists in UFW)
  const allowedPorts = new Set(
    ufwRules.filter(r => r.action === 'ALLOW').map(r => {
      const m = r.to.match(/^(\d+)/); return m ? parseInt(m[1]) : null;
    }).filter(Boolean)
  );
  document.getElementById('fw-quick-ports').innerHTML = FW_QUICK_PORTS.map(p => {
    const on = allowedPorts.has(p.port);
    return `<button type="button" class="chip fw-chip" aria-pressed="${on}" onclick="fwTogglePreset(${p.port},'${p.proto}',${on})">
      <span class="dot"></span>${esc(p.name)}<span class="mono">${p.port}/${p.proto}</span>
    </button>`;
  }).join('');

  // Managed rules table, Aliases panel + datalists
  fwRenderRulesTable();
  fwRenderAliases();
  fwPopulateAliasDatalists();

  // External rules table
  const extWrap  = document.getElementById('fw-external-wrap');
  const extTbody = document.getElementById('fw-ext-tbody');
  if (unmanaged.length) {
    extWrap.style.display = '';
    document.getElementById('fw-ext-count').textContent = t('firewall.extCount', { n: unmanaged.length });
    extTbody.innerHTML = unmanaged.map(r => `
      <tr>
        <td data-label="${esc(t('firewall.colNum'))}"><span class="faint mono">${r.num}</span></td>
        <th scope="row"><span class="mono">${esc(r.to)}</span></th>
        <td data-label="${esc(t('firewall.colAction'))}">${fwActionCell(r.action)}</td>
        <td data-label="${esc(t('firewall.colDir'))}">${esc(fwDirText(r.dir))}</td>
        <td data-label="${esc(t('firewall.colFrom'))}">${fwEndpointCell(/^anywhere/i.test(r.from) ? 'any' : r.from)}</td>
        <td><div class="actions"><button class="ib danger" type="button" onclick="fwDeleteExtRule(${r.num})" title="${esc(t('firewall.deleteRule'))}" aria-label="${esc(t('firewall.deleteRule'))}">${ico('trash')}</button></div></td>
      </tr>`).join('');
  } else {
    extWrap.style.display = 'none';
  }
}

function fwActionCell(a) {
  const v = String(a || '').toLowerCase();
  const key = { allow: 'firewall.actAllow', deny: 'firewall.actDeny', reject: 'firewall.actReject', limit: 'firewall.actLimit' }[v];
  return `<span class="fw-act ${esc(v)}">${esc(key ? t(key) : a)}</span>`;
}

function fwDirText(d) {
  const v = String(d || 'in').toLowerCase();
  return v.startsWith('out') ? t('firewall.dirOut') : t('firewall.dirIn');
}

// Von/Nach: Alias als eigenes Kennzeichen, sonst Adresse in Mono
function fwEndpointCell(v) {
  if (!v || v === 'any') return `<span class="faint">${esc(t('firewall.anywhere'))}</span>`;
  if (String(v).startsWith('@')) return `<span class="badge accent" title="Alias">${esc(v)}</span>`;
  return `<span class="mono">${esc(v)}</span>`;
}

function fwPortCell(v, proto) {
  if (!v) return `<span class="faint">${esc(t('firewall.allPorts'))}</span>`;
  if (String(v).startsWith('@')) return `<span class="badge accent" title="Alias">${esc(v)}</span>`;
  const pr = proto && proto !== 'any' ? `/${proto}` : '';
  return `<span class="mono">${esc(v)}${esc(pr)}</span>`;
}

// Managed rules table — filterable; drag-reorder is disabled while a filter is active
// (reordering only reorders the visible subset, which would drop hidden rules on save)
function fwRenderRulesTable() {
  const tbody   = document.getElementById('fw-rules-tbody');
  const emptyEl = document.getElementById('fw-rules-empty');
  if (!tbody) return;
  const filter = (document.getElementById('fw-rule-filter')?.value || '').trim().toLowerCase();
  const rows = filter
    ? _fwStoredRules.filter(r => [r.action, r.direction, r.proto, r.from, r.to, r.port, r.comment, r.iface]
        .some(v => String(v || '').toLowerCase().includes(filter)))
    : _fwStoredRules;

  if (!_fwStoredRules.length) {
    tbody.innerHTML       = '';
    emptyEl.textContent   = t('firewall.empty');
    emptyEl.style.display = '';
    return;
  }
  if (!rows.length) {
    tbody.innerHTML       = '';
    emptyEl.textContent   = t('firewall.noMatch');
    emptyEl.style.display = '';
    return;
  }
  emptyEl.style.display = 'none';
  tbody.innerHTML = rows.map(r => {
    const enabled = r.enabled !== false;
    const label = r.comment || r.port || r.id;
    return `<tr draggable="${filter ? 'false' : 'true'}" data-fw-id="${esc(r.id)}" class="${enabled ? '' : 'fw-row-disabled'}">
      <td class="fw-col-drag"><span class="fw-drag-handle${filter ? ' off' : ''}" title="${filter ? '' : esc(t('firewall.dragHint'))}" aria-hidden="true">${ico('dots')}</span></td>
      <td data-label="${esc(t('proxy.colActive'))}">
        <label class="switch" title="${esc(t('proxy.colActive'))}"><input type="checkbox" ${enabled ? 'checked' : ''} onchange="fwToggleRule('${esc(r.id)}',this)" aria-label="${esc(t('firewall.ruleActive', { name: label }))}"><span></span></label>
      </td>
      <th scope="row">${fwPortCell(r.port, r.proto)}${r.iface ? ` <span class="badge">${esc(r.iface)}</span>` : ''}</th>
      <td data-label="${esc(t('firewall.colAction'))}">${fwActionCell(r.action)}<div class="sub fw-dir-sub">${esc(fwDirText(r.direction))}</div></td>
      <td class="fw-dir" data-label="${esc(t('firewall.colDir'))}">${esc(fwDirText(r.direction))}</td>
      <td data-label="${esc(t('firewall.colFrom'))}">${fwEndpointCell(r.from)}</td>
      <td data-label="${esc(t('firewall.colTo'))}">${fwEndpointCell(r.to)}</td>
      <td data-label="${esc(t('firewall.colComment'))}"><span class="muted fw-comment">${r.comment ? esc(r.comment) : '–'}</span></td>
      <td><div class="actions">
        <button class="ib" type="button" onclick="fwEditRule('${esc(r.id)}')" title="${esc(t('firewall.editRule'))}" aria-label="${esc(t('firewall.editRule'))}">${ico('edit')}</button>
        <button class="ib danger" type="button" onclick="fwDeleteRule('${esc(r.id)}')" title="${esc(t('firewall.deleteRule'))}" aria-label="${esc(t('firewall.deleteRule'))}">${ico('trash')}</button>
      </div></td>
    </tr>`;
  }).join('');
  if (!filter) fwInitDragDrop();
}

// ---------- Firewall Aliases ----------
function fwRenderAliases() {
  const tbody   = document.getElementById('fw-aliases-tbody');
  const emptyEl = document.getElementById('fw-aliases-empty');
  if (!tbody) return;
  const table = document.getElementById('fw-aliases-table');
  if (!_fwAliases.length) {
    tbody.innerHTML       = '';
    emptyEl.style.display = '';
    if (table) table.hidden = true;
    return;
  }
  emptyEl.style.display = 'none';
  if (table) table.hidden = false;
  tbody.innerHTML = _fwAliases.map(a => `
    <tr>
      <th scope="row"><span class="mono">@${esc(a.name)}</span></th>
      <td data-label="${esc(t('firewall.aliasKind'))}">${esc(a.kind === 'port' ? t('firewall.aliasKindPort') : t('firewall.aliasKindNetwork'))}</td>
      <td data-label="${esc(t('firewall.aliasMembers'))}"><span class="mono muted">${esc(a.members.join(', '))}</span></td>
      <td><div class="actions">
        <button class="ib" type="button" onclick="fwOpenAliasModal('${esc(a.id)}')" title="${esc(t('firewall.editAlias'))}" aria-label="${esc(t('firewall.editAlias'))}">${ico('edit')}</button>
        <button class="ib danger" type="button" onclick="fwDeleteAlias('${esc(a.id)}')" title="${esc(t('firewall.deleteAlias'))}" aria-label="${esc(t('firewall.deleteAlias'))}">${ico('trash')}</button>
      </div></td>
    </tr>`).join('');
}

function fwToggleExternal(btn) {
  const body = document.getElementById('fw-ext-body');
  const open = btn.getAttribute('aria-expanded') !== 'true';
  btn.setAttribute('aria-expanded', String(open));
  body.hidden = !open;
}

function fwPopulateAliasDatalists() {
  const netList  = document.getElementById('fw-network-aliases');
  const portList = document.getElementById('fw-port-aliases');
  if (netList)  netList.innerHTML  = _fwAliases.filter(a => a.kind === 'network').map(a => `<option value="@${esc(a.name)}">`).join('');
  if (portList) portList.innerHTML = _fwAliases.filter(a => a.kind === 'port').map(a => `<option value="@${esc(a.name)}">`).join('');
}

function fwUpdateAliasKindHint() {
  const kind  = document.getElementById('fw-alias-kind').value;
  const hint  = document.getElementById('fw-alias-members-hint');
  const input = document.getElementById('fw-alias-members');
  if (kind === 'port') {
    hint.textContent  = t('firewall.aliasMembersHintPort') || 'Comma-separated ports or ranges (e.g. 80, 443, 8000:9000).';
    input.placeholder = '80, 443, 8000:9000';
  } else {
    hint.textContent  = t('firewall.aliasMembersHintNetwork') || 'Comma-separated IPs or CIDR ranges (IPv4 or IPv6).';
    input.placeholder = '192.168.1.0/24, 10.0.0.5';
  }
}

function fwOpenAliasModal(id) {
  const alias = id ? _fwAliases.find(a => a.id === id) : null;
  _fwAliasEditId = id || null;
  document.getElementById('fw-alias-name').value    = alias?.name || '';
  document.getElementById('fw-alias-kind').value     = alias?.kind || 'network';
  document.getElementById('fw-alias-kind').disabled  = !!alias;
  document.getElementById('fw-alias-members').value  = alias?.members?.join(', ') || '';
  fwUpdateAliasKindHint();
  document.getElementById('fw-alias-modal-title').textContent = alias ? (t('firewall.editAliasTitle') || 'Edit Alias') : t('firewall.addAliasTitle');
  document.getElementById('fw-alias-save').textContent        = alias ? (t('firewall.saveChanges') || 'Save Changes') : t('firewall.saveAlias');
  openModal('modal-fw-alias');
}

async function fwDeleteAlias(id) {
  const alias = _fwAliases.find(a => a.id === id);
  if (!await hearthConfirm({ title: t('firewall.deleteAliasConfirm', { name: alias?.name || '' }) || `Delete alias @${alias?.name}?`, confirm: t('confirm.delete') })) return;
  try {
    await api('DELETE', `/api/firewall/aliases/${id}`);
    loadFirewall();
  } catch (e) { toast(e.message, 'error'); }
}

document.getElementById('fw-alias-kind').addEventListener('change', fwUpdateAliasKindHint);
document.getElementById('fw-add-alias-btn').addEventListener('click', () => fwOpenAliasModal(null));

document.getElementById('fw-alias-save').addEventListener('click', async () => {
  const btn = document.getElementById('fw-alias-save');
  btn.disabled = true;
  const payload = {
    name:    document.getElementById('fw-alias-name').value.trim(),
    kind:    document.getElementById('fw-alias-kind').value,
    members: document.getElementById('fw-alias-members').value.split(',').map(m => m.trim()).filter(Boolean),
  };
  try {
    if (_fwAliasEditId) {
      fwShowWarnings(await api('PUT', `/api/firewall/aliases/${_fwAliasEditId}`, payload));
      toast(t('firewall.aliasUpdated') || 'Alias updated');
    } else {
      await api('POST', '/api/firewall/aliases', payload);
      toast(t('firewall.aliasAdded') || 'Alias added');
    }
    closeModal('modal-fw-alias');
    loadFirewall();
  } catch (err) { toast(err.message, 'error'); }
  finally { btn.disabled = false; }
});

// ---------- Firewall Export/Import ----------
async function fwExportRules() {
  try {
    const data = await api('GET', '/api/firewall/export');
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url  = URL.createObjectURL(blob);
    const a    = document.createElement('a');
    a.href     = url;
    a.download = `hearth-firewall-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  } catch (e) { toast(e.message, 'error'); }
}

// Reads the selected file and opens the mode-confirmation modal — the actual
// import only happens once the user picks Merge/Replace and confirms there,
// so a misclick on the file picker can never silently overwrite the ruleset.
async function fwImportRules(file) {
  const fileInput = document.getElementById('fw-import-file');
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    _fwImportData = data;
    document.getElementById('fw-import-summary').textContent = t('firewall.importSummary', {
      rules: (data.rules || []).length, aliases: (data.aliases || []).length,
    }) || `File contains ${(data.rules || []).length} rule(s) and ${(data.aliases || []).length} alias(es).`;
    document.getElementById('fw-import-mode').value = 'merge';
    document.getElementById('fw-import-replace-warning').style.display = 'none';
    openModal('modal-fw-import');
  } catch (e) {
    toast(t('firewall.importParseError') || 'Could not read file — is it a valid Hearth firewall export?', 'error');
  } finally {
    if (fileInput) fileInput.value = '';
  }
}

document.getElementById('fw-import-mode').addEventListener('change', function () {
  document.getElementById('fw-import-replace-warning').style.display = this.value === 'replace' ? '' : 'none';
});

document.getElementById('fw-import-confirm-btn').addEventListener('click', async () => {
  if (!_fwImportData) return;
  const btn  = document.getElementById('fw-import-confirm-btn');
  const mode = document.getElementById('fw-import-mode').value;
  btn.disabled = true;
  try {
    fwShowWarnings(await api('POST', '/api/firewall/import', { mode, rules: _fwImportData.rules || [], aliases: _fwImportData.aliases || [] }));
    toast(t('firewall.importDone') || 'Firewall ruleset imported');
    closeModal('modal-fw-import');
    loadFirewall();
  } catch (e) { toast(e.message, 'error'); }
  finally { btn.disabled = false; }
});

// Toggle UFW on/off
async function fwToggleFirewall() {
  const isActive = document.getElementById('fw-status-badge')?.classList.contains('ok');
  if (isActive && !await hearthConfirm({ title: t('firewall.disableConfirm'), text: t('firewall.disableText'), confirm: t('firewall.disable') })) return;
  try {
    await api('POST', '/api/firewall/toggle', { enable: !isActive });
    loadFirewall();
  } catch (e) { toast(e.message, 'error'); }
}

// Enable/disable a single rule — optimistic UI (slider moves immediately, reverts on error)
async function fwToggleRule(id, checkbox) {
  const row     = checkbox?.closest('tr');
  const nowOn   = checkbox?.checked;
  if (row) row.classList.toggle('fw-row-disabled', !nowOn);
  const rule = _fwStoredRules.find(r => r.id === id);
  if (rule) rule.enabled = nowOn;
  try {
    fwShowWarnings(await api('PATCH', `/api/firewall/rules/${id}/toggle`, {}));
  } catch (e) {
    // Revert on error
    if (checkbox) checkbox.checked = !nowOn;
    if (row) row.classList.toggle('fw-row-disabled', nowOn);
    if (rule) rule.enabled = !nowOn;
    toast(e.message, 'error');
  }
}

// Open modal in edit mode
function fwEditRule(id) {
  const rule = _fwStoredRules.find(r => r.id === id);
  if (!rule) return;
  _fwEditId = id;
  document.getElementById('fw-action').value    = rule.action;
  document.getElementById('fw-direction').value = rule.direction || 'in';
  document.getElementById('fw-port').value      = rule.port || '';
  document.getElementById('fw-proto').value     = rule.proto || 'any';
  document.getElementById('fw-from').value      = rule.from && rule.from !== 'any' ? rule.from : '';
  document.getElementById('fw-to').value        = rule.to   && rule.to   !== 'any' ? rule.to   : '';
  document.getElementById('fw-iface').value     = rule.iface || '';
  document.getElementById('fw-comment').value   = rule.comment || '';
  document.getElementById('fw-limit-hint').style.display  = rule.action === 'limit' ? '' : 'none';
  document.getElementById('fw-modal-title').textContent   = t('firewall.editTitle') || 'Edit Firewall Rule';
  document.getElementById('fw-rule-save').textContent     = t('firewall.saveChanges') || 'Save Changes';
  openModal('modal-fw-rule');
}

// Delete a managed rule
async function fwDeleteRule(id) {
  if (!await hearthConfirm({ title: t('firewall.deleteConfirm').replace('#{n}', ''), confirm: t('confirm.delete') })) return;
  try {
    fwShowWarnings(await api('DELETE', `/api/firewall/rules/${id}`));
  } catch (e) { toast(e.message, 'error'); }
  loadFirewall();
}

// Delete an external (unmanaged) UFW rule
async function fwDeleteExtRule(num) {
  if (!await hearthConfirm({ title: t('firewall.deleteConfirm').replace('#{n}', num), confirm: t('confirm.delete') })) return;
  await api('DELETE', `/api/firewall/rules/num/${num}`).catch(e => toast(e.message, 'error'));
  loadFirewall();
}

// Toggle a quick preset port on/off
async function fwTogglePreset(port, proto, isActive) {
  try {
    if (isActive) {
      const toDelete = _fwStoredRules.filter(r => String(r.port) === String(port));
      for (const r of toDelete) await api('DELETE', `/api/firewall/rules/${r.id}`);
    } else {
      await api('POST', '/api/firewall/rules', { action: 'allow', port: String(port), proto, direction: 'in', from: 'any' });
    }
    loadFirewall();
  } catch (e) { toast(e.message, 'error'); }
}

// ---------- Drag & Drop ----------
let _fwDragId = null;

function fwInitDragDrop() {
  const rows = document.querySelectorAll('#fw-rules-tbody [data-fw-id]');
  rows.forEach(row => {
    row.addEventListener('dragstart', () => { _fwDragId = row.dataset.fwId; row.classList.add('dragging'); });
    row.addEventListener('dragend',   () => { row.classList.remove('dragging'); document.querySelectorAll('#fw-rules-tbody tr').forEach(r => r.classList.remove('drag-over')); });
    row.addEventListener('dragover',  e => { e.preventDefault(); row.classList.add('drag-over'); });
    row.addEventListener('dragleave', () => row.classList.remove('drag-over'));
    row.addEventListener('drop', async e => {
      e.preventDefault();
      row.classList.remove('drag-over');
      if (!_fwDragId || _fwDragId === row.dataset.fwId) return;
      const allRows = [...document.querySelectorAll('#fw-rules-tbody [data-fw-id]')];
      const ids = allRows.map(r => r.dataset.fwId);
      const fromIdx = ids.indexOf(_fwDragId);
      const toIdx   = ids.indexOf(row.dataset.fwId);
      ids.splice(fromIdx, 1);
      ids.splice(toIdx, 0, _fwDragId);
      try {
        fwShowWarnings(await api('PUT', '/api/firewall/rules/reorder', { ids }));
      } catch (e) { toast(e.message, 'error'); }
      loadFirewall();
    });
  });
}

// Limit hint
document.getElementById('fw-action').addEventListener('change', function() {
  document.getElementById('fw-limit-hint').style.display = this.value === 'limit' ? '' : 'none';
});

// Add rule button — reset to add mode
document.getElementById('fw-add-rule-btn').addEventListener('click', () => {
  _fwEditId = null;
  ['fw-port','fw-from','fw-to','fw-iface','fw-comment'].forEach(id => { document.getElementById(id).value = ''; });
  document.getElementById('fw-action').value    = 'allow';
  document.getElementById('fw-proto').value     = 'tcp';
  document.getElementById('fw-direction').value = 'in';
  document.getElementById('fw-limit-hint').style.display = 'none';
  document.getElementById('fw-modal-title').textContent  = t('firewall.addTitle');
  document.getElementById('fw-rule-save').textContent    = t('firewall.saveRule');
  openModal('modal-fw-rule');
});

// Save rule — add or edit
document.getElementById('fw-rule-save').addEventListener('click', async () => {
  const btn = document.getElementById('fw-rule-save');
  btn.disabled = true;
  const payload = {
    action:    document.getElementById('fw-action').value,
    port:      document.getElementById('fw-port').value.trim(),
    proto:     document.getElementById('fw-proto').value,
    from:      document.getElementById('fw-from').value.trim() || 'any',
    to:        document.getElementById('fw-to').value.trim()   || 'any',
    direction: document.getElementById('fw-direction').value,
    iface:     document.getElementById('fw-iface').value.trim(),
    comment:   document.getElementById('fw-comment').value.trim(),
  };
  try {
    if (_fwEditId) {
      fwShowWarnings(await api('PUT', `/api/firewall/rules/${_fwEditId}`, payload));
      toast(t('firewall.ruleUpdated') || 'Rule updated');
    } else {
      await api('POST', '/api/firewall/rules', payload);
      toast(t('firewall.ruleAdded'));
    }
    closeModal('modal-fw-rule');
    loadFirewall();
  } catch (err) { toast(err.message, 'error'); }
  finally { btn.disabled = false; }
});

// ---------- Live Firewall Logs ----------
function fwToggleLiveLog() {
  const btn = document.getElementById('fw-log-toggle-btn');
  const dot = document.getElementById('fw-log-dot');
  if (_fwLiveInterval) {
    clearInterval(_fwLiveInterval);
    _fwLiveInterval = null;
    btn.textContent = t('firewall.logStart') || 'Start';
    dot.classList.remove('live');
  } else {
    btn.textContent = t('firewall.logStop') || 'Stop';
    dot.classList.add('live');
    fwFetchLogs();
    _fwLiveInterval = setInterval(fwFetchLogs, 3000);
  }
}

async function fwFetchLogs() {
  const data = await api('GET', '/api/firewall/logs?lines=100').catch(() => null);
  if (!data) return;
  _fwAllLogs = data.entries || [];
  fwRenderLogs();
}

function fwRenderLogs() {
  const body   = document.getElementById('fw-log-body');
  const filter = (document.getElementById('fw-log-filter')?.value || '').trim().toLowerCase();
  const entries = filter
    ? _fwAllLogs.filter(e => e.src.toLowerCase().includes(filter) || e.dst.toLowerCase().includes(filter))
    : _fwAllLogs;
  if (!entries.length) {
    body.innerHTML = `<div style="padding:12px 14px;color:var(--text-faint);font-size:12px">${filter ? 'No matching entries.' : (t('firewall.logHint') || 'Press "Start" to begin monitoring.')}</div>`;
    return;
  }
  body.innerHTML = entries.slice(0, 80).map(e => {
    const cls = e.action === 'BLOCK' ? 'BLOCK' : 'ALLOW';
    return `<div class="fw-log-entry">
      <span class="fw-log-action ${cls}">${e.action}</span>
      <span style="font-family:var(--font-mono);font-size:11px;overflow:hidden;text-overflow:ellipsis">${esc(e.src)}${e.spt?':'+e.spt:''}</span>
      <span class="fw-log-meta">→ :${esc(e.dpt)} ${esc(e.proto)} ${esc(e.iface)}</span>
      <span class="fw-log-meta" style="text-align:right">${esc(e.time)}</span>
    </div>`;
  }).join('');
}

// ---------- VPN ----------
let _vpnLastStatus = null;

async function loadVpn() {
  const data = await api('GET', '/api/vpn/status').catch(() => ({ available: false }));
  _vpnLastStatus = data;

  document.getElementById('vpn-unavail').style.display  = data.available ? 'none' : '';
  document.getElementById('vpn-content').style.display  = data.available ? '' : 'none';
  document.getElementById('vpn-add-peer-btn').style.display = data.available ? '' : 'none';
  if (_currentView === 'vpn') updateFab('vpn');

  const sub = document.getElementById('vpn-sub');
  if (sub) {
    const n = (data.peers || []).filter((p) => p.handshake && (Date.now() / 1000 - p.handshake) < 180).length;
    sub.innerHTML = !data.available ? ''
      : `<span class="status ${data.running ? 'ok' : 'off'}"><span class="dot"></span>${esc(data.running ? t('vpn.subRunning', { n }) : t('vpn.subStopped'))}</span>`;
  }

  if (!data.available) return;

  const peers = data.peers || [];
  const server = document.getElementById('vpn-server');
  server.innerHTML = data.host ? `<span class="mono">${esc(data.host)}</span>` : `<span class="faint">${esc(t('vpn.hostNotSet'))}</span>`;
  document.getElementById('vpn-host-missing').hidden = !!data.host;
  document.getElementById('vpn-port').textContent = data.port || '–';
  document.getElementById('vpn-peer-count').textContent = String(peers.length);
  window.vpnLoadChecks?.(data);

  const list = document.getElementById('vpn-peers-list');
  if (!peers.length) {
    list.innerHTML = `<div class="empty"><strong>${esc(t('vpn.emptyTitle'))}</strong><br><span class="muted">${esc(t('vpn.emptyText'))}</span></div>`;
    return;
  }
  list.innerHTML = `<table class="t cards kv vpn-peers"><thead><tr>
      <th scope="col">${esc(t('col.name'))}</th><th scope="col">${esc(t('vpn.colAddress'))}</th>
      <th scope="col">${esc(t('vpn.colLastSeen'))}</th><th scope="col">${esc(t('vpn.colTraffic'))}</th>
      <th scope="col"><span class="sr-only">${esc(t('col.actions'))}</span></th>
    </tr></thead><tbody>${peers.map((p) => {
      const recent = p.handshake && (Date.now() / 1000 - p.handshake) < 180;
      const seen = recent ? t('vpn.connected') : p.handshake ? relTime(p.handshake * 1000) : t('vpn.never');
      const cls = recent ? 'ok' : p.stale ? 'warn' : 'off';
      const traffic = p.rx || p.tx ? `↓ ${fmtBytes(p.rx)} · ↑ ${fmtBytes(p.tx)}` : '–';
      const own = !p.pubkey;
      const label = p.label || p.name;
      return `<tr${own ? ` class="vpn-row" data-vpn-open="${esc(p.name)}"` : ''}>
        <th scope="row"><div class="name"><span class="avatar">${ico('user', 'icon icon-sm')}</span><div class="name-main">
          ${own ? `<button class="vpn-name-btn title" type="button" data-vpn-open="${esc(p.name)}">${esc(label)}</button>` : `<div class="title">${esc(label)}</div>`}
          ${p.stale ? `<div class="sub vpn-stale">${esc(t('vpn.c.stale'))}</div>` : ''}</div></div></th>
        <td data-label="${esc(t('vpn.colAddress'))}"><span class="mono">${esc((p.address || '–').replace(/\/32$/, ''))}</span></td>
        <td data-label="${esc(t('vpn.colLastSeen'))}"><span class="status ${cls}"><span class="dot"></span>${esc(seen)}</span></td>
        <td data-label="${esc(t('vpn.colTraffic'))}"><span class="mono muted">${esc(traffic)}</span></td>
        <td>${own ? `<div class="actions"><button class="btn sm" type="button" data-vpn-open="${esc(p.name)}" aria-label="${esc(t('vpn.c.openAria', { name: label }))}">${esc(t('vpn.c.open'))}</button></div>` : ''}</td>
      </tr>`;
    }).join('')}</tbody></table>`;
}

// A click anywhere on a client's row opens its dialog; the name and
// "Öffnen" are real buttons for keyboard and screen reader users.
document.getElementById('vpn-peers-list').addEventListener('click', (e) => {
  const el = e.target.closest('[data-vpn-open]');
  if (el && !e.target.closest('a')) openVpnQr(el.dataset.vpnOpen);
});

document.getElementById('vpn-add-peer-btn')?.addEventListener('click', async function () {
  const name = prompt(t('vpn.addClientPrompt'));
  if (!name) return;
  const btn = this;
  btn.disabled = true;
  btn.textContent = t('vpn.restarting');
  try {
    const { name: dirName } = await api('POST', '/api/vpn/peers', { name });
    toast(t('vpn.added', { name }));
    await loadVpn();
    openVpnQr(dirName);
  } catch (e) {
    toast(e.message, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = t('vpn.addClient');
  }
});

document.getElementById('vpn-settings-btn')?.addEventListener('click', () => {
  document.getElementById('vpn-settings-host').value = _vpnLastStatus?.host || '';
  document.getElementById('vpn-settings-port').value = _vpnLastStatus?.port || 51820;
  openModal('modal-vpn-settings');
  window.vpnSettingsOpened?.();
});

document.getElementById('vpn-settings-save-btn')?.addEventListener('click', async function () {
  const host = document.getElementById('vpn-settings-host').value.trim();
  const port = parseInt(document.getElementById('vpn-settings-port').value, 10);
  if (!host) return toast('Server-Adresse darf nicht leer sein', 'error');
  if (!Number.isInteger(port) || port < 1 || port > 65535) return toast('Ungültiger Port', 'error');

  const btn = this;
  btn.disabled = true;
  btn.textContent = t('vpn.restarting');
  try {
    const r = await api('POST', '/api/vpn/settings', { host, port, ...(window.vpnSettingsExtra?.() || {}) });
    if (r.dns && !r.dns.ok) toast(t('vpn.set.cfFailed', { error: r.dns.error }), 'error');
    else if (r.dns) toast(t(r.dns.action === 'created' ? 'vpn.cf.recordCreated' : 'vpn.cf.recordUpdated', { type: 'A', host: r.dns.name, ip: r.dns.ip }));
    toast(t('vpn.set.saved'));
    closeModal('modal-vpn-settings');
    await loadVpn();
  } catch (e) {
    toast(e.message, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Speichern';
  }
});

// ---------- Setup Assistant ----------
const SETUP_ICONS = { ok: ico('check', 'icon icon-sm'), warn: ico('alert', 'icon icon-sm'), error: ico('x', 'icon icon-sm'), info: ico('info', 'icon icon-sm'), checking: '…' };

function renderSetupChecks(box, checks) {
  box.innerHTML = checks.map((c) => {
    const hint = c.status !== 'ok' ? t(`setup.check.${c.id}.hint`, c.data || {}) : '';
    return `
    <div class="check-item ${c.status}">
      <span class="check-icon">${SETUP_ICONS[c.status] || '?'}</span>
      <div>
        <div class="check-label">${t(`setup.check.${c.id}.label`)}</div>
        ${hint ? `<div class="check-hint">${esc(hint)}</div>` : ''}
      </div>
    </div>`;
  }).join('');
}

async function runSetupCheck(section) {
  const box = document.getElementById(`setup-checks-${section}`);
  const btn = document.querySelector(`[data-setup-run="${section}"]`);
  if (btn) btn.disabled = true;
  box.innerHTML = `<div class="check-item checking"><span class="check-icon">…</span><div class="check-label">${t('setup.checking')}</div></div>`;
  try {
    const { checks } = await api('GET', `/api/setup-assistant/${section}`);
    renderSetupChecks(box, checks);
  } catch (e) {
    box.innerHTML = `<div class="check-item error"><span class="check-icon">✗</span><div class="check-label">${esc(e.message)}</div></div>`;
  } finally {
    if (btn) btn.disabled = false;
  }
}

document.querySelectorAll('[data-setup-run]').forEach((btn) => {
  btn.addEventListener('click', () => runSetupCheck(btn.dataset.setupRun));
});

document.getElementById('setup-run-all-btn').addEventListener('click', async () => {
  const allBtn = document.getElementById('setup-run-all-btn');
  allBtn.disabled = true;
  try {
    await Promise.all(['proxy', 'firewall', 'vpn'].map(runSetupCheck));
  } finally {
    allBtn.disabled = false;
  }
});

// ---------- Init ----------

// Container-Liste: interval aus Einstellungen (Standard 15s)
let containerTimer = null;
function applyRefreshInterval(seconds) {
  clearInterval(containerTimer);
  if (seconds > 0) containerTimer = setInterval(loadContainers, seconds * 1000);
}
api('GET', '/api/settings').then((s) => applyRefreshInterval(s.refreshInterval ?? 15)).catch(() => {});

// Monitoring: alle 2 s (Echtzeitgraphen), aber nicht, solange der Tab im
// Hintergrund ist – das spart Anfragen und Docker-Aufrufe.
let monitorTimer = null;
function startMonitorTimer() {
  if (monitorTimer) return;
  updateMonitor();
  monitorTimer = setInterval(updateMonitor, 2000);
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { clearInterval(monitorTimer); monitorTimer = null; } else startMonitorTimer();
});
startMonitorTimer();

// ── App Store ─────────────────────────────────────────────────────────────────

// icon: slug for selfhst/dashboard-icons CDN. Only needed when the image
// name doesn't auto-resolve (e.g. portainer-ce → portainer, server → vaultwarden).
const STORE_CATALOG = [
  // Media
  { cat: 'media', name: 'Jellyfin',        icon: 'jellyfin',       image: 'linuxserver/jellyfin',            desc: 'Free open-source media server. Stream movies, TV, music & photos.',     ports: [{host:'8096',container:'8096',proto:'tcp'}], env: [{key:'PUID',value:'1000'},{key:'PGID',value:'1000'},{key:'TZ',value:'Europe/Berlin'}], volumes: [{host:'{data}/jellyfin/config',container:'/config'},{host:'/media',container:'/data'}] },
  { cat: 'media', name: 'Plex',            icon: 'plex',           image: 'linuxserver/plex',                desc: 'Organise and stream your personal media collection.',                   ports: [{host:'32400',container:'32400',proto:'tcp'}], env: [{key:'PUID',value:'1000'},{key:'PGID',value:'1000'},{key:'TZ',value:'Europe/Berlin'},{key:'VERSION',value:'docker'}], volumes: [{host:'{data}/plex/config',container:'/config'},{host:'/media',container:'/media'}] },
  { cat: 'media', name: 'Navidrome',       icon: 'navidrome',      image: 'deluan/navidrome',                desc: 'Modern music server. Compatible with Subsonic/Airsonic apps.',           ports: [{host:'4533',container:'4533',proto:'tcp'}], env: [{key:'ND_SCANSCHEDULE',value:'1h'},{key:'ND_LOGLEVEL',value:'info'}], volumes: [{host:'{data}/navidrome',container:'/data'},{host:'/music',container:'/music:ro'}] },
  { cat: 'media', name: 'Sonocrate',       icon: 'sonocrate',      image: 'marioundmb/sonocrate:latest', desc: 'Your own music server with web player, equalizer and Lidarr requests.',  ports: [{host:'4600',container:'4600',proto:'tcp'}], env: [], volumes: [{host:'{data}/sonocrate',container:'/data'},{host:'/mnt',container:'/media',ro:true,ask:'qi.musicFolder'}] },
  { cat: 'media', name: 'Immich',          icon: 'immich',         image: 'ghcr.io/immich-app/immich-server', desc: 'High-performance self-hosted photo and video management.',             ports: [{host:'2283',container:'3001',proto:'tcp'}], env: [{key:'DB_PASSWORD',value:'postgres'},{key:'DB_USERNAME',value:'postgres'},{key:'DB_DATABASE_NAME',value:'immich'}], volumes: [{host:'{data}/immich/upload',container:'/usr/src/app/upload'}] },

  // Arr-Stack
  { cat: 'arr',   name: 'Sonarr',          icon: 'sonarr',         image: 'linuxserver/sonarr',              desc: 'Automatic TV show downloader — tracks, grabs and sorts episodes.',       ports: [{host:'8989',container:'8989',proto:'tcp'}], env: [{key:'PUID',value:'1000'},{key:'PGID',value:'1000'},{key:'TZ',value:'Europe/Berlin'}], volumes: [{host:'{data}/sonarr/config',container:'/config'},{host:'/media',container:'/media'}] },
  { cat: 'arr',   name: 'Radarr',          icon: 'radarr',         image: 'linuxserver/radarr',              desc: 'Automatic movie downloader — finds, grabs and manages your films.',      ports: [{host:'7878',container:'7878',proto:'tcp'}], env: [{key:'PUID',value:'1000'},{key:'PGID',value:'1000'},{key:'TZ',value:'Europe/Berlin'}], volumes: [{host:'{data}/radarr/config',container:'/config'},{host:'/media',container:'/media'}] },
  { cat: 'arr',   name: 'Prowlarr',        icon: 'prowlarr',       image: 'linuxserver/prowlarr',            desc: 'Indexer manager & proxy for the *arr stack.',                            ports: [{host:'9696',container:'9696',proto:'tcp'}], env: [{key:'PUID',value:'1000'},{key:'PGID',value:'1000'},{key:'TZ',value:'Europe/Berlin'}], volumes: [{host:'{data}/prowlarr/config',container:'/config'}] },
  { cat: 'arr',   name: 'Lidarr',          icon: 'lidarr',         image: 'linuxserver/lidarr',              desc: 'Music collection manager — automatically downloads missing albums.',      ports: [{host:'8686',container:'8686',proto:'tcp'}], env: [{key:'PUID',value:'1000'},{key:'PGID',value:'1000'},{key:'TZ',value:'Europe/Berlin'}], volumes: [{host:'{data}/lidarr/config',container:'/config'},{host:'/music',container:'/music'}] },

  // Downloads
  { cat: 'download', name: 'qBittorrent',  icon: 'qbittorrent',    image: 'linuxserver/qbittorrent',         desc: 'Lightweight torrent client with a clean web UI.',                        ports: [{host:'8080',container:'8080',proto:'tcp'},{host:'6881',container:'6881',proto:'tcp'}], env: [{key:'PUID',value:'1000'},{key:'PGID',value:'1000'},{key:'TZ',value:'Europe/Berlin'},{key:'WEBUI_PORT',value:'8080'}], volumes: [{host:'{data}/qbittorrent/config',container:'/config'},{host:'/downloads',container:'/downloads'}] },
  { cat: 'download', name: 'Transmission', icon: 'transmission',   image: 'linuxserver/transmission',        desc: 'Simple, lightweight torrent client.',                                    ports: [{host:'9091',container:'9091',proto:'tcp'}], env: [{key:'PUID',value:'1000'},{key:'PGID',value:'1000'},{key:'TZ',value:'Europe/Berlin'}], volumes: [{host:'{data}/transmission/config',container:'/config'},{host:'/downloads',container:'/downloads'}] },

  // Tools
  { cat: 'tools',  name: 'Portainer',      icon: 'portainer',      image: 'portainer/portainer-ce',          desc: 'Visual Docker management UI — manage containers, images, volumes.',     ports: [{host:'9000',container:'9000',proto:'tcp'},{host:'9443',container:'9443',proto:'tcp'}], env: [], volumes: [{host:'/var/run/docker.sock',container:'/var/run/docker.sock'},{host:'{data}/portainer',container:'/data'}] },
  { cat: 'tools',  name: 'Uptime Kuma',    icon: 'uptime-kuma',    image: 'louislam/uptime-kuma',            desc: 'Self-hosted uptime monitoring tool with a fancy dashboard.',             ports: [{host:'3001',container:'3001',proto:'tcp'}], env: [], volumes: [{host:'{data}/uptime-kuma',container:'/app/data'}] },
  { cat: 'tools',  name: 'Watchtower',     icon: 'watchtower',     image: 'containrrr/watchtower',           desc: 'Automatically updates running Docker containers.',                       ports: [], env: [{key:'WATCHTOWER_CLEANUP',value:'true'},{key:'TZ',value:'Europe/Berlin'}], volumes: [{host:'/var/run/docker.sock',container:'/var/run/docker.sock'}] },
  { cat: 'tools',  name: 'Dozzle',         icon: 'dozzle',         image: 'amir20/dozzle',                   desc: 'Real-time Docker log viewer — simple, lightweight, no storage.',         ports: [{host:'8888',container:'8080',proto:'tcp'}], env: [], volumes: [{host:'/var/run/docker.sock',container:'/var/run/docker.sock:ro'}] },

  // Security
  { cat: 'security', name: 'Vaultwarden',  icon: 'vaultwarden',    image: 'vaultwarden/server',              desc: 'Lightweight Bitwarden-compatible password manager server.',              ports: [{host:'3012',container:'80',proto:'tcp'}], env: [{key:'WEBSOCKET_ENABLED',value:'true'}], volumes: [{host:'{data}/vaultwarden',container:'/data'}] },
  { cat: 'security', name: 'AdGuard Home', icon: 'adguard-home',   image: 'adguard/adguardhome',             desc: 'Network-wide ad & tracker blocking DNS server.',                        ports: [{host:'3000',container:'3000',proto:'tcp'},{host:'53',container:'53',proto:'udp'}], env: [], volumes: [{host:'{data}/adguard/workdir',container:'/opt/adguardhome/work'},{host:'{data}/adguard/confdir',container:'/opt/adguardhome/conf'}] },
  { cat: 'security', name: 'Pi-hole',      icon: 'pi-hole',        image: 'pihole/pihole',                   desc: 'DNS sinkhole that blocks ads for all devices on your network.',          ports: [{host:'8053',container:'80',proto:'tcp'},{host:'53',container:'53',proto:'udp'}], env: [{key:'TZ',value:'Europe/Berlin'},{key:'WEBPASSWORD',value:'changeme'}], volumes: [{host:'{data}/pihole/etc',container:'/etc/pihole'},{host:'{data}/pihole/dnsmasq',container:'/etc/dnsmasq.d'}] },

  // Cloud & Home
  { cat: 'cloud',  name: 'Nextcloud',      icon: 'nextcloud',      image: 'nextcloud',                       desc: 'Self-hosted cloud — files, calendars, contacts and collaboration.',      ports: [{host:'8081',container:'80',proto:'tcp'}], env: [], volumes: [{host:'{data}/nextcloud',container:'/var/www/html'}] },
  { cat: 'cloud',  name: 'Home Assistant', icon: 'home-assistant', image: 'homeassistant/home-assistant',    desc: 'Open-source home automation platform.',                                 ports: [{host:'8123',container:'8123',proto:'tcp'}], env: [{key:'TZ',value:'Europe/Berlin'}], volumes: [{host:'{data}/homeassistant/config',container:'/config'}] },
  { cat: 'cloud',  name: 'Gitea',          icon: 'gitea',          image: 'gitea/gitea',                     desc: 'Lightweight self-hosted Git service — like GitHub at home.',             ports: [{host:'3030',container:'3000',proto:'tcp'},{host:'222',container:'22',proto:'tcp'}], env: [{key:'USER_UID',value:'1000'},{key:'USER_GID',value:'1000'}], volumes: [{host:'{data}/gitea',container:'/data'}] },
  { cat: 'cloud',  name: 'Grafana',        icon: 'grafana',        image: 'grafana/grafana',                 desc: 'Open-source metrics dashboard and monitoring platform.',                 ports: [{host:'3030',container:'3000',proto:'tcp'}], env: [], volumes: [{host:'{data}/grafana',container:'/var/lib/grafana'}] },
]

const STORE_CATEGORIES = {
  media:    'Media',
  arr:      'Download Management',
  download: 'Download Clients',
  tools:    'Tools & Management',
  security: 'Security & Privacy',
  cloud:    'Cloud & Home',
};

let _storeRendered = false;

function filterStore(query) {
  const q = (query || '').toLowerCase();
  document.querySelectorAll('.store-card').forEach((card) => {
    const match = !q || card.dataset.search.includes(q);
    card.style.display = match ? '' : 'none';
  });
  document.querySelectorAll('.store-category').forEach((cat) => {
    const hasVisible = [...cat.querySelectorAll('.store-card')].some(c => c.style.display !== 'none');
    cat.style.display = hasVisible ? '' : 'none';
  });
}

async function renderStore() {
  if (_storeRendered) return;
  _storeRendered = true;

  const container = document.getElementById('store-categories');
  const bycat = {};
  STORE_CATALOG.forEach((app) => {
    (bycat[app.cat] = bycat[app.cat] || []).push(app);
  });

  // Category jump bar (mobile)
  const catKeys = Object.keys(bycat);
  let html = `<div class="store-cat-bar" id="store-cat-bar">${catKeys.map(k =>
    `<button class="store-cat-chip" onclick="document.getElementById('store-cat-${k}')?.scrollIntoView({behavior:'smooth',block:'start'})">${STORE_CATEGORIES[k] || k}</button>`
  ).join('')}</div>`;

  for (const [catKey, apps] of Object.entries(bycat)) {
    html += `<div class="store-category" data-cat="${catKey}" id="store-cat-${catKey}">
      <div class="store-category-title">${STORE_CATEGORIES[catKey] || catKey}</div>
      <div class="store-grid">`;
    for (const app of apps) {
      const imgKey = encodeURIComponent(app.image.split(':')[0]);
      html += `<div class="store-card" data-search="${(app.name + ' ' + app.desc + ' ' + app.image).toLowerCase()}" data-image="${esc(app.image)}">
        <div class="store-card-head">
          <div class="store-icon" id="si-${esc(app.name.replace(/\s/g,''))}">${ICON_WHALE}</div>
          <div class="store-name">${esc(app.name)}</div>
        </div>
        <div class="store-desc">${esc(app.desc)}</div>
        <button class="btn sm primary" onclick="storeInstall(${esc(JSON.stringify(app.image))})">
          <svg class="icon icon-sm"><use href="#icon-zap"/></svg> Install
        </button>
      </div>`;
    }
    html += `</div></div>`;
  }
  container.innerHTML = html;

  // Lazy-load icons — pass explicit icon slug so the backend skips Docker Hub
  // (rarely has logos for community images) and goes straight to selfhst/icons.
  STORE_CATALOG.forEach((app) => {
    const el = document.getElementById('si-' + app.name.replace(/\s/g, ''));
    if (!el) return;
    const imgKey   = encodeURIComponent(app.image.split(':')[0]);
    const slugPart = app.icon ? `&slug=${encodeURIComponent(app.icon)}` : '';
    const url = `/api/dockerhub/logo?image=${imgKey}${slugPart}`;
    const img = new Image();
    img.onload = () => { el.innerHTML = `<img src="${url}" alt="">`; };
    img.src = url;
  });
}

function storeInstall(image) {
  const app = STORE_CATALOG.find(a => a.image === image);
  openQuickInstall(image, app);
}

// ── Stacks ──────────────────────────────────────────────────────────────────

let _stacksData = [];
let _stackModalId = null;

async function loadStackGroups() {
  try {
    _stacksData = await api('GET', '/api/stacks');
    renderStackGroups();
  } catch (_) {}
}

let _showStackSuggestions = true;

// Respects the master switch and the stacks hidden in the settings.
// Vorschlag als ruhige Hinweiszeile: "Passt zum Stack: Medien · 3 von 5"
function renderStackGroups() {
  const box = document.getElementById('stack-groups');
  const detected = _showStackSuggestions ? _stacksData.filter(s => s.detected && !s.suggestionHidden) : [];
  if (!detected.length) { box.innerHTML = ''; return; }
  const ICON_HINT = '<svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2.5a4 4 0 00-2.5 7.1V11h5V9.6A4 4 0 008 2.5zM6 13.5h4"/></svg>';
  box.innerHTML = detected.map(stack => {
    const missing = stack.services.filter(s => s.status === 'missing' && !s.optional).map(s => s.name);
    const text = missing.length
      ? t('suggest.fitsMissing', { stack: stack.name, list: missing.join(', ') })
      : t('suggest.fits', { stack: stack.name, n: stack.runningCount, total: stack.totalCount });
    return `
      <div class="note stack-hint">
        ${ICON_HINT}
        <span class="note-text">${esc(text)}</span>
        <button class="textbtn" type="button" onclick="openStackModal('${esc(stack.id)}')">${esc(t('suggest.view'))}</button>
        <button class="stack-hide-btn" type="button" onclick="hideStackSuggestion('${esc(stack.id)}')" title="${esc(t('suggest.hideHint'))}">${esc(t('suggest.hide'))}</button>
      </div>`;
  }).join('');
}

function stackStatusBadge(stack) {
  const req = stack.services.filter(s => !s.optional);
  const reqRunning = req.filter(s => s.status === 'running').length;
  if (reqRunning === req.length) return { cls: 'ok', label: `${stack.runningCount}/${stack.totalCount} ✓` };
  if (reqRunning > 0) return { cls: 'partial', label: `${stack.runningCount}/${stack.totalCount}` };
  return { cls: 'missing', label: `${stack.runningCount}/${stack.totalCount}` };
}

function openStackModal(stackId) {
  const stack = _stacksData.find(s => s.id === stackId);
  if (!stack) return;
  _stackModalId = stackId;

  document.getElementById('stack-modal-title').textContent = stack.name;
  document.getElementById('stack-modal-desc').textContent = stack.description;

  // Path inputs
  const pathsDiv = document.getElementById('stack-modal-paths');
  pathsDiv.innerHTML = Object.entries(stack.paths || {}).map(([key, p]) => `
    <div class="field" style="margin:0 0 10px">
      <label style="font-size:12px;font-weight:600">${esc(p.label)}</label>
      <div style="font-size:11px;color:var(--text-faint);margin-bottom:4px">${esc(p.description || '')}</div>
      <input class="input" id="stack-path-${esc(key)}" value="${esc(p.default)}" placeholder="${esc(p.default)}">
    </div>`).join('');

  // Service rows
  const svcsDiv = document.getElementById('stack-modal-services');
  svcsDiv.innerHTML = stack.services.map(svc => {
    const dotCls = svc.status === 'running' ? 'running' : svc.status === 'exited' ? 'stopped' : 'missing';
    const statusText = svc.status === 'running' ? t('stack.svc.running') : svc.status === 'exited' ? t('stack.svc.stopped') : t('stack.svc.missing');
    const portBadge = svc.hostPort ? `<span class="port">:${svc.hostPort}</span>` : '';
    let actionBtn = '';
    if (svc.status === 'missing') {
      actionBtn = `<button class="btn sm ghost" onclick="deployStackService('${esc(stack.id)}','${esc(svc.key)}')">${esc(t('stack.svc.install'))}</button>`;
    } else if (svc.status === 'exited' && svc.containerId) {
      actionBtn = `<button class="btn sm ghost" onclick="startStackContainer('${esc(svc.containerId)}')">${esc(t('stack.svc.start'))}</button>`;
    } else if (svc.status === 'running' && svc.hostPort) {
      actionBtn = `<a class="btn sm ghost" href="http://${location.hostname}:${esc(String(svc.hostPort))}" target="_blank" rel="noopener">${esc(t('stack.svc.open'))} ↗</a>`;
    }
    const optBadge = svc.optional ? `<span style="font-size:10px;color:var(--text-faint);margin-left:4px">(${esc(t('stack.svc.optional'))})</span>` : '';
    return `
      <div class="stack-svc-row">
        <span class="stack-svc-dot ${dotCls}"></span>
        <div class="stack-svc-info">
          <div class="stack-svc-name">${esc(svc.name)}${optBadge}</div>
          <div class="stack-svc-meta">${esc(svc.description)} · ${esc(svc.image)} ${portBadge}</div>
        </div>
        <span style="font-size:11px;color:var(--text-faint)">${statusText}</span>
        ${actionBtn}
      </div>`;
  }).join('');

  const hasMissing = stack.services.some(s => s.status === 'missing' && !s.optional);
  document.getElementById('stack-deploy-missing-btn').style.display = hasMissing ? '' : 'none';
  openModal('modal-stack');
}

function getStackPaths(stackId) {
  const stack = _stacksData.find(s => s.id === stackId);
  if (!stack) return {};
  const paths = {};
  Object.keys(stack.paths || {}).forEach(key => {
    const el = document.getElementById(`stack-path-${key}`);
    paths[key] = el ? el.value.trim() : (stack.paths[key]?.default || '');
  });
  return paths;
}

// Nach der Installation: verschobene Ports und der Hinweis des Dienstes
// (z. B. wo das erzeugte Passwort steht).
function stackDeployToasts(name, r) {
  for (const m of (r && r.moved) || []) toast(t('stack.portMoved', { name, from: m.from, to: m.to }), 'info');
  if (r && r.note) toast(t(r.note), 'info');
}

async function deployStackService(stackId, serviceKey) {
  const paths = getStackPaths(stackId);
  const svc = (_stacksData.find(s => s.id === stackId)?.services || []).find(s => s.key === serviceKey);
  const name = svc?.name || serviceKey;
  try {
    toast(t('stack.installing', { name }), 'info');
    const r = await api('POST', `/api/stacks/${encodeURIComponent(stackId)}/services/${encodeURIComponent(serviceKey)}/deploy`, { paths });
    toast(t('stack.installed', { name }));
    stackDeployToasts(name, r);
    _stacksData = await api('GET', '/api/stacks');
    renderStackGroups();
    openStackModal(stackId);
  } catch (e) { toast(e.message, 'error'); }
}

async function startStackContainer(containerId) {
  try {
    await api('POST', `/api/containers/${containerId}/start`);
    toast(t('stack.started'));
    _stacksData = await api('GET', '/api/stacks');
    renderStackGroups();
    openStackModal(_stackModalId);
  } catch (e) { toast(e.message, 'error'); }
}

document.getElementById('stack-export-btn').addEventListener('click', () => {
  if (_stackModalId) exportStack(_stackModalId);
});

document.getElementById('stack-deploy-missing-btn').addEventListener('click', async () => {
  if (!_stackModalId) return;
  const stack = _stacksData.find(s => s.id === _stackModalId);
  if (!stack) return;
  // Datenbank, Redis, MQTT … zuerst, damit die App sie beim Start findet.
  const order = stack.installOrder || stack.services.map(s => s.key);
  const missing = stack.services.filter(s => s.status === 'missing' && !s.optional)
    .sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
  if (!missing.length) return;
  const paths = getStackPaths(_stackModalId);
  for (const svc of missing) {
    try {
      toast(t('stack.installing', { name: svc.name }), 'info');
      const r = await api('POST', `/api/stacks/${encodeURIComponent(_stackModalId)}/services/${encodeURIComponent(svc.key)}/deploy`, { paths });
      toast(t('stack.installed', { name: svc.name }));
      stackDeployToasts(svc.name, r);
    } catch (e) { toast(`${svc.name}: ${e.message}`, 'error'); }
  }
  _stacksData = await api('GET', '/api/stacks');
  renderStackGroups();
  openStackModal(_stackModalId);
});

// ── Custom Stack Import ──────────────────────────────────────────────────────

function openStackImport(existingId = null) {
  const title = document.getElementById('stack-import-title');
  const jsonTA = document.getElementById('stack-import-json');
  const urlIn  = document.getElementById('stack-import-url');
  const errDiv = document.getElementById('stack-import-error');

  title.textContent = existingId ? 'Eigenen Stack bearbeiten' : t('stack.importTitle');
  urlIn.value  = '';
  errDiv.style.display = 'none';

  if (existingId) {
    const stack = _stacksData.find(s => s.id === existingId);
    const raw   = (runtimeConfig_customStacks || []).find(s => s.id === existingId);
    jsonTA.value = JSON.stringify(raw || { id: existingId }, null, 2);
    document.getElementById('stack-import-save-btn').dataset.editId = existingId;
  } else {
    jsonTA.value = '';
    delete document.getElementById('stack-import-save-btn').dataset.editId;
  }
  openModal('modal-stack-import');
}

let runtimeConfig_customStacks = [];

async function refreshCustomStacksCache() {
  try { runtimeConfig_customStacks = await api('GET', '/api/stacks/custom'); } catch (_) {}
}

document.getElementById('stack-import-fetch-btn').addEventListener('click', async () => {
  const url = document.getElementById('stack-import-url').value.trim();
  if (!url) return;
  const btn = document.getElementById('stack-import-fetch-btn');
  btn.disabled = true; btn.textContent = '…';
  const errDiv = document.getElementById('stack-import-error');
  errDiv.style.display = 'none';
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    document.getElementById('stack-import-json').value = JSON.stringify(json, null, 2);
  } catch (e) {
    errDiv.textContent = `Fehler beim Laden: ${e.message}`;
    errDiv.style.display = '';
  } finally { btn.disabled = false; btn.textContent = 'Laden'; }
});

document.getElementById('stack-import-save-btn').addEventListener('click', async () => {
  const jsonText = document.getElementById('stack-import-json').value.trim();
  const editId   = document.getElementById('stack-import-save-btn').dataset.editId;
  const errDiv   = document.getElementById('stack-import-error');
  errDiv.style.display = 'none';
  try {
    const parsed = JSON.parse(jsonText);
    if (editId) {
      await api('PUT', `/api/stacks/custom/${editId}`, { json: parsed });
      toast('Stack aktualisiert');
    } else {
      await api('POST', '/api/stacks/custom', { json: parsed });
      toast('Stack importiert');
    }
    closeModal('modal-stack-import');
    await refreshCustomStacksCache();
    _stacksData = await api('GET', '/api/stacks');
    renderStackGroups();
    _storeRendered = false;
    if (document.getElementById('view-store').classList.contains('active')) renderStore();
  } catch (e) {
    errDiv.textContent = e.message;
    errDiv.style.display = '';
  }
});

async function deleteCustomStack(id) {
  if (!await hearthConfirm({ title: `Custom Stack "${id}" wirklich löschen?`, confirm: t('confirm.delete') })) return;
  try {
    await api('DELETE', `/api/stacks/custom/${id}`);
    toast('Stack gelöscht');
    await refreshCustomStacksCache();
    _stacksData = await api('GET', '/api/stacks');
    renderStackGroups();
    _storeRendered = false;
    if (document.getElementById('view-store').classList.contains('active')) renderStore();
  } catch (e) { toast(e.message, 'error'); }
}

// Stacks-Sektion im Store
const _origRenderStore = renderStore;
renderStore = async function () {
  await _origRenderStore();
  // Prepend stacks section
  const container = document.getElementById('store-categories');
  if (document.getElementById('store-stacks-section') || !_stacksData.length) {
    if (!_stacksData.length) {
      try { _stacksData = await api('GET', '/api/stacks'); } catch (_) { return; }
    }
    if (document.getElementById('store-stacks-section')) return;
  }
  if (!_stacksData.length) {
    try { _stacksData = await api('GET', '/api/stacks'); } catch (_) { return; }
  }

  const cards = _stacksData.map(stack => {
    const svcChips = stack.services.map(svc =>
      `<span class="stack-svc-chip${svc.optional ? ' optional' : ''}">${esc(svc.name)}</span>`
    ).join('');
    const customBadge = stack.custom
      ? `<span style="font-size:10px;font-weight:700;padding:2px 6px;border-radius:4px;background:rgba(249,130,52,.15);color:#f98234;border:1px solid rgba(249,130,52,.3);margin-left:6px">Custom</span>`
      : '';
    const customActions = stack.custom ? `
      <div style="display:flex;gap:6px;margin-top:6px" onclick="event.stopPropagation()">
        <button class="btn sm ghost" style="font-size:11px;padding:3px 8px" onclick="openStackImport('${esc(stack.id)}')">Bearbeiten</button>
        <button class="btn sm ghost" style="font-size:11px;padding:3px 8px;color:var(--danger,#e74c3c);border-color:var(--danger,#e74c3c)" onclick="deleteCustomStack('${esc(stack.id)}')">Löschen</button>
      </div>` : '';
    return `
      <div class="stack-store-card" onclick="openStackModal('${esc(stack.id)}')">
        <div class="stack-store-head">
          <div class="stack-store-icon">${esc(stack.icon)}</div>
          <div class="stack-store-title">${esc(stack.name)}${customBadge}</div>
        </div>
        <div class="stack-store-desc">${esc(stack.description)}</div>
        <div class="stack-store-services">${svcChips}</div>
        ${customActions}
      </div>`;
  }).join('');

  const section = document.createElement('div');
  section.id = 'store-stacks-section';
  section.innerHTML = `
    <div class="store-category-title" style="margin-top:0;display:flex;align-items:center;gap:10px">
      Stacks
      <button class="btn sm ghost" style="margin-left:auto;font-size:12px" onclick="openStackImport()">+ Custom Stack</button>
    </div>
    <div class="stack-store-grid">${cards}</div>`;
  container.insertBefore(section, container.firstChild);
};

// Stacks beim Öffnen des Container-Tabs laden
document.querySelectorAll('[data-view]').forEach(btn => {
  if (btn.dataset.view === 'containers') {
    btn.addEventListener('click', () => loadStackGroups());
  }
});

// ── Community-Stacks (App-Store › Stacks) ─────────────────────────────────────

async function loadCommunityStacks(force = false) {
  const grid = document.getElementById('community-stacks-grid');
  grid.innerHTML = hearthLoading();
  try {
    const url = force ? '/api/community/stacks?refresh=1' : '/api/community/stacks';
    const stacks = await api('GET', url);
    const existingIds = new Set(_stacksData.map(s => s.id));
    if (!stacks.length) { grid.innerHTML = `<span style="font-size:13px;color:var(--text-faint)">${t('community.noStacks')}</span>`; return; }
    grid.innerHTML = stacks.map(stack => {
      const already = existingIds.has(stack.id);
      const chips = (stack.services || []).map(s =>
        `<span class="stack-svc-chip${s.optional ? ' optional' : ''}">${esc(s.name)}</span>`
      ).join('');
      const tagBadges = (stack.tags || []).map(tag =>
        `<span style="font-size:10px;padding:2px 6px;border-radius:4px;background:var(--panel-2);border:1px solid var(--border);color:var(--text-faint)">${esc(tag)}</span>`
      ).join('');
      return `
        <div class="stack-store-card">
          <div class="stack-store-head">
            <div class="stack-store-icon">${esc(stack.icon) || ico('package', 'icon icon-lg')}</div>
            <div>
              <div class="stack-store-title">${esc(stack.name)}</div>
              <div style="font-size:11px;color:var(--text-faint);margin-top:2px">${esc(t('community.by', { author: stack.author || 'community' }))}</div>
            </div>
          </div>
          <div class="stack-store-desc">${esc(stack.description || '')}</div>
          <div style="display:flex;gap:4px;flex-wrap:wrap">${tagBadges}</div>
          <div class="stack-store-services">${chips}</div>
          <div style="margin-top:6px">
            ${already
              ? `<span style="font-size:12px;color:var(--text-faint)">${t('community.alreadyImported')}</span>`
              : `<button class="btn sm primary" onclick="importCommunityStack(${esc(JSON.stringify(stack))})">${t('community.import')}</button>`}
          </div>
        </div>`;
    }).join('');
  } catch (e) {
    grid.innerHTML = `<span style="font-size:13px;color:var(--danger,#e74c3c)">${esc(e.message)}</span>`;
  }
}

async function importCommunityStack(stackDef) {
  try {
    await api('POST', '/api/stacks/custom', { json: stackDef });
    toast(t('community.stackImportedToast', { name: stackDef.name }));
    await refreshCustomStacksCache();
    _stacksData = await api('GET', '/api/stacks');
    renderStackGroups();
    _storeRendered = false;
    loadCommunityStacks();
  } catch (e) { toast(e.message, 'error'); }
}

// Vorschau: links dunkel, rechts hell (jedes Theme hat beide Modi)
function _themePreviewHtml(theme) {
  const half = (m) => {
    const c = { ...(theme.modes?.[m] || {}) };
    const bg = esc(c.bg || '#888'), sf = esc(c.surface || c.bg || '#999'), ac = esc(c.accent || '#f0883e'), ink = esc(c.ink || '#000'), bd = esc(c.border || '#777');
    return `<div style="flex:1;background:${bg};padding:6px 5px;display:flex;flex-direction:column;gap:4px">
      <div style="background:${ink};height:3px;border-radius:2px;width:70%;opacity:.8"></div>
      <div style="background:${sf};height:14px;border-radius:3px;border:1px solid ${bd}"></div>
      <div style="background:${ac};height:4px;border-radius:2px;width:45%"></div></div>`;
  };
  return `<div class="theme-preview" aria-hidden="true">${half('dark')}${half('light')}</div>`;
}

function _applyThemeCss(css) {
  let el = document.getElementById('custom-theme');
  if (!el) {
    el = document.createElement('style');
    el.id = 'custom-theme';
    document.head.appendChild(el);
  }
  el.textContent = css || '';
}

async function _reloadThemeCss() {
  try { _applyThemeCss(await (await fetch('/custom.css?_=' + Date.now())).text()); } catch (_) {}
}

async function applyCommunityTheme(theme) {
  try {
    await api('POST', '/api/theme', { id: theme.id, name: theme.name, modes: theme.modes });
    toast(t('community.themeAppliedToast', { name: theme.name }));
    await _reloadThemeCss();
    loadThemeStatus();
    window.hubRefreshThemes?.();
  } catch (e) { toast(e.message, 'error'); }
}


// ── Contribute Modal ──────────────────────────────────────────────────────────

let _contribType = 'stack';

function setContribType(type) {
  _contribType = type;
  document.getElementById('contrib-stack-form').style.display = type === 'stack' ? '' : 'none';
  document.getElementById('contrib-theme-form').style.display = type === 'theme' ? '' : 'none';
  document.getElementById('contrib-type-stack').className = type === 'stack' ? 'btn sm' : 'btn sm ghost';
  document.getElementById('contrib-type-theme').className = type === 'theme' ? 'btn sm' : 'btn sm ghost';
}

document.getElementById('btn-contribute').addEventListener('click', () => {
  _contribType = 'stack';
  setContribType('stack');
  const sel = document.getElementById('contrib-stack-select');
  sel.innerHTML = `<option value="">${esc(t('community.selectOwnStack'))}</option>`;
  (runtimeConfig_customStacks || []).forEach(s => {
    const opt = document.createElement('option');
    opt.value = s.id;
    opt.textContent = s.name;
    sel.appendChild(opt);
  });
  ['contrib-stack-name','contrib-stack-desc','contrib-stack-json',
   'contrib-theme-name','contrib-theme-desc','contrib-theme-author','contrib-theme-css'
  ].forEach(id => { document.getElementById(id).value = ''; });
  openModal('modal-contribute');
});

document.getElementById('contrib-stack-select').addEventListener('change', () => {
  const id = document.getElementById('contrib-stack-select').value;
  if (!id) return;
  const stack = (runtimeConfig_customStacks || []).find(s => s.id === id);
  if (!stack) return;
  document.getElementById('contrib-stack-name').value = stack.name || '';
  document.getElementById('contrib-stack-desc').value = stack.description || '';
  document.getElementById('contrib-stack-json').value = JSON.stringify(stack, null, 2);
});

document.getElementById('btn-contrib-submit').addEventListener('click', () => {
  if (_contribType === 'stack') {
    const name = document.getElementById('contrib-stack-name').value.trim();
    const desc = document.getElementById('contrib-stack-desc').value.trim();
    const json = document.getElementById('contrib-stack-json').value.trim();
    if (!name || !json) { toast(t('community.fillNameJson'), 'error'); return; }
    let parsed;
    try { parsed = JSON.parse(json); } catch { toast(t('community.invalidJson'), 'error'); return; }
    const params = new URLSearchParams({
      template: 'community-stack.yml',
      title: `[Community Stack] ${name}`,
      'stack-name': name,
      'stack-description': desc,
      'stack-json': JSON.stringify(parsed, null, 2),
    });
    window.open(`https://github.com/MarioundMB/Hearth/issues/new?${params.toString()}`, '_blank');
  } else {
    const name   = document.getElementById('contrib-theme-name').value.trim();
    const desc   = document.getElementById('contrib-theme-desc').value.trim();
    const author = document.getElementById('contrib-theme-author').value.trim();
    const css    = document.getElementById('contrib-theme-css').value.trim();
    if (!name || !css) { toast(t('community.fillNameCss'), 'error'); return; }
    const params = new URLSearchParams({
      template: 'community-theme.yml',
      title: `[Community Theme] ${name}`,
      'theme-name': name,
      'theme-description': desc,
      'theme-css': css,
    });
    if (author) params.set('theme-author', author);
    window.open(`https://github.com/MarioundMB/Hearth/issues/new?${params.toString()}`, '_blank');
  }
});

// ── Theme Management (in Settings) ───────────────────────────────────────────

// Erscheinungsbild: Modus (am Konto), Theme-Liste (Hearth + Community),
// eigenes Theme. Ein Theme mit nur einem Modus wird nicht angenommen.
let _activeThemeId = 'hearth';

function syncModeButtons() {
  const pref = window.hearthMode ? window.hearthMode.pref() : 'system';
  document.querySelectorAll('#s-mode [data-mode]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mode === pref)));
}
document.getElementById('s-mode').addEventListener('click', (e) => {
  const b = e.target.closest('[data-mode]');
  if (!b || !window.hearthMode) return;
  window.hearthMode.set(b.dataset.mode);
  syncModeButtons();
});
window.hearthMode?.onChange(syncModeButtons);

async function loadThemeStatus() {
  syncModeButtons();
  try {
    const theme = await api('GET', '/api/theme');
    _activeThemeId = theme?.id || 'hearth';
    const note = document.getElementById('theme-legacy-note');
    if (theme?.legacy) {
      document.getElementById('theme-legacy-text').textContent = t('theme.legacyNote', { name: theme.legacy.name });
      note.hidden = false;
    } else note.hidden = true;
    const sub = document.getElementById('s-theme-overview-sub');
    if (sub) sub.textContent = theme?.name || 'Hearth';
  } catch (_) {}
}

let _themeListCache = {};
async function loadSettingsThemePicker() {
  const list = document.getElementById('theme-list');
  let themes = [], own = [];
  [themes, own] = await Promise.all([
    api('GET', '/api/community/themes').catch(() => []), // offline: nur Hearth
    api('GET', '/api/themes/own').catch(() => []),
  ]);
  await loadThemeStatus();
  const builtIn = { id: 'hearth', name: 'Hearth', description: t('theme.builtInDesc'), modes: HEARTH_THEME_PREVIEW };
  const ownItems = own.map((x) => ({ ...x, own: true, description: t('theme.ownBadge') }));
  _themeListCache = {};
  [builtIn, ...ownItems, ...themes].forEach((th) => { _themeListCache[th.id] = th; });
  list.innerHTML = [builtIn, ...ownItems, ...themes].map((th) => {
    const active = th.id === _activeThemeId;
    const id = esc(JSON.stringify(th.id));
    const use = active ? `<span class="status ok"><span class="dot"></span>${esc(t('theme.active'))}</span>`
      : th.id === 'hearth' ? `<button class="btn sm" type="button" onclick="resetTheme()">${esc(t('theme.use'))}</button>`
      : `<button class="btn sm" type="button" onclick='applyCommunityTheme(_themeListCache[${id}])'>${esc(t('theme.use'))}</button>`;
    const edit = `<button class="iconbtn" type="button" onclick='openThemeEditor({ from: "settings", base: _themeListCache[${id}] })' aria-label="${esc(t(th.own ? 'theme.edit' : 'community.customize'))}: ${esc(th.name)}" title="${esc(t(th.own ? 'theme.edit' : 'community.customize'))}">${ico('pencil')}</button>`;
    const share = th.own ? `<button class="iconbtn" type="button" onclick='hearthShareTheme(_themeListCache[${id}])' aria-label="${esc(t('share.copyLink'))}: ${esc(th.name)}" title="${esc(t('share.copyLink'))}"><svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M6.5 9.5a3 3 0 0 0 4.2 0l2.3-2.3a3 3 0 0 0-4.2-4.2l-.9.9"/><path d="M9.5 6.5a3 3 0 0 0-4.2 0L3 8.8a3 3 0 0 0 4.2 4.2l.9-.9"/></svg></button>` : '';
    const del = th.own ? `<button class="iconbtn danger" type="button" onclick='deleteOwnTheme(_themeListCache[${id}])' aria-label="${esc(t('theme.deleteOwn'))}: ${esc(th.name)}" title="${esc(t('theme.deleteOwn'))}">${ico('trash')}</button>` : '';
    return `<div class="theme-item${active ? ' active' : ''}">
      ${_themePreviewHtml(th)}
      <div class="theme-item-main"><div class="theme-item-name">${esc(th.name)}</div><div class="caption">${esc(th.description || '')}</div></div>
      <div class="theme-item-actions">${edit}${share}${del}${use}</div>
    </div>`;
  }).join('');
}

async function deleteOwnTheme(th) {
  if (!th) return;
  const ok = await hearthConfirm({ title: t('theme.deleteOwnTitle', { name: th.name }), text: t('theme.deleteOwnText'), confirm: t('theme.deleteOwn') });
  if (!ok) return;
  try {
    await api('DELETE', '/api/themes/own/' + encodeURIComponent(th.id));
    toast(t('theme.deletedOwn', { name: th.name }));
    loadSettingsThemePicker();
  } catch (e) { toast(e.message, 'error'); }
}

// Nur für die Vorschau des eingebauten Themes
const HEARTH_THEME_PREVIEW = {
  dark: { bg: '#0f1012', surface: '#131417', border: '#26292e', ink: '#e7e8ea', accent: '#f0883e' },
  light: { bg: '#f6f5f3', surface: '#ffffff', border: '#e1ddd7', ink: '#1c1b1a', accent: '#d4701f' },
};

async function resetTheme() {
  try {
    await api('DELETE', '/api/theme');
    toast(t('theme.resetToast'));
    _applyThemeCss('');
    loadSettingsThemePicker();
  } catch (e) { toast(e.message, 'error'); }
}

document.getElementById('theme-apply-btn').addEventListener('click', async () => {
  const css = document.getElementById('theme-css-input').value.trim();
  const url = document.getElementById('theme-url-input').value.trim();
  const errBox = document.getElementById('theme-errors');
  errBox.hidden = true;
  if (!css && !url) { toast(t('theme.needInput'), 'error'); return; }
  const btn = document.getElementById('theme-apply-btn');
  btn.disabled = true;
  try {
    const r = await fetch('/api/theme', { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin',
      body: JSON.stringify(url ? { url, name: t('theme.ownName') } : { css, name: t('theme.ownName') }) });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) {
      document.getElementById('theme-errors-text').innerHTML = (body.errors || [body.error || r.statusText]).map(esc).join('<br>');
      errBox.hidden = false;
      return;
    }
    toast(t('theme.applied'));
    await _reloadThemeCss();
    loadSettingsThemePicker();
  } catch (e) { toast(e.message, 'error'); }
  finally { btn.disabled = false; }
});


// ── Changelog ────────────────────────────────────────────────────────────────

async function loadChangelog(force = false) {
  const list = document.getElementById('changelog-list');
  list.innerHTML = hearthLoading();
  try {
    const url = force ? '/api/changelog?refresh=1' : '/api/changelog';
    const releases = await api('GET', url);
    if (!releases.length) { list.innerHTML = '<span style="font-size:12px;color:var(--text-faint)">Keine Releases gefunden.</span>'; return; }
    list.innerHTML = releases.map((rel, i) => {
      const date = new Date(rel.date).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' });
      const preTag = rel.prerelease ? `<span style="font-size:10px;padding:1px 5px;border-radius:3px;background:rgba(255,159,10,.15);color:#ff9f0a;border:1px solid rgba(255,159,10,.3)">pre</span> ` : '';
      const bodyHtml = rel.body
        ? rel.body
            .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
            .replace(/^## (.+)$/gm, '<strong style="font-size:12px;display:block;margin:6px 0 2px">$1</strong>')
            .replace(/^### (.+)$/gm, '<strong style="font-size:11px;display:block;margin:4px 0 2px;color:var(--text-dim)">$1</strong>')
            .replace(/^- (.+)$/gm, '<span style="display:block;padding-left:10px">· $1</span>')
            .replace(/\n/g, '')
        : '';
      const isFirst = i === 0;
      return `
        <div style="padding:10px 0;border-bottom:1px solid var(--border)">
          <div style="display:flex;align-items:center;gap:8px;margin-bottom:${bodyHtml ? '6px' : '0'}">
            <span style="font-size:13px;font-weight:700">${preTag}${esc(rel.name)}</span>
            ${isFirst ? `<span style="font-size:10px;font-weight:700;padding:1px 5px;border-radius:3px;background:rgba(52,199,89,.15);color:#34c759;border:1px solid rgba(52,199,89,.3)">Aktuell</span>` : ''}
            <span style="margin-left:auto;font-size:11px;color:var(--text-faint)">${date}</span>
            <a href="${esc(rel.url)}" target="_blank" rel="noopener" style="font-size:11px;color:var(--accent)" onclick="event.stopPropagation()">↗</a>
          </div>
          ${bodyHtml ? `<div style="font-size:12px;color:var(--text-dim);line-height:1.6;max-height:120px;overflow:hidden;position:relative" id="cl-body-${i}">
            ${bodyHtml}
            <button onclick="document.getElementById('cl-body-${i}').style.maxHeight='none';this.remove()" style="position:absolute;bottom:0;right:0;background:var(--panel);border:none;color:var(--accent);font-size:11px;cursor:pointer;padding:0 4px">mehr…</button>
          </div>` : ''}
        </div>`;
    }).join('');
  } catch (e) {
    list.innerHTML = `<span style="font-size:12px;color:var(--danger,#e74c3c)">${esc(e.message)}</span>`;
  }
}

document.getElementById('changelog-refresh-btn').addEventListener('click', () => loadChangelog(true));

// ── Stack Export ──────────────────────────────────────────────────────────────

function exportStack(stackId) {
  window.open(`/api/stacks/${encodeURIComponent(stackId)}/export`, '_blank');
}

loadContainers();
loadStackGroups();
refreshCustomStacksCache();
applyRefreshInterval(15);

// Update-Check: beim Start und dann alle 30 Minuten
checkUpdates();
setInterval(checkUpdates, 30 * 60 * 1000);

// ---------- Text-Datei-Editor ----------
let _editorPath = null;
let _editorLoadToken = 0;

async function openFileEditor(filePath, name) {
  const token = ++_editorLoadToken;
  _editorPath = filePath;
  document.getElementById('editor-title').textContent = t('files.editing') + ' · ' + name;
  const body = document.getElementById('editor-body');
  body.value = 'Lade…';
  body.disabled = true;
  openModal('modal-editor');
  try {
    const txt = await fetch('/api/files/content?path=' + encodeURIComponent(filePath), { credentials: 'same-origin' });
    if (!txt.ok) { const e = await txt.json(); throw new Error(e.error || txt.statusText); }
    const content = await txt.text();
    if (token !== _editorLoadToken) return; // a newer openFileEditor() call has superseded this load — discard
    body.value = content;
    body.disabled = false;
    body.focus();
  } catch (e) {
    if (token !== _editorLoadToken) return;
    body.value = 'Fehler: ' + e.message;
  }
}

document.getElementById('editor-save-btn').addEventListener('click', async () => {
  if (!_editorPath) return;
  const btn = document.getElementById('editor-save-btn');
  btn.disabled = true;
  btn.textContent = 'Speichern…';
  try {
    const r = await fetch('/api/files/content', {
      method: 'PUT',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: _editorPath, content: document.getElementById('editor-body').value }),
    });
    if (!r.ok) { const e = await r.json(); throw new Error(e.error || r.statusText); }
    toast('Datei gespeichert');
    closeModal('modal-editor');
  } catch (e) {
    toast(e.message, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Speichern';
  }
});

// ─── Linux System Updates ────────────────────────────────────────────────────

async function checkLinuxUpdates() {
  const btn   = document.getElementById('btn-linux-check');
  const label = document.getElementById('linux-upd-label');
  const hint  = document.getElementById('linux-upd-hint');
  if (btn) { btn.disabled = true; btn.innerHTML = hearthSpinner(14); }
  try {
    const d = await api('GET', '/api/system-updates/check');
    if (d.pkgMgr) {
      if (label) label.textContent = `${t('settings.linuxPackages')} (${d.pkgMgr})`;
      let hintText = '';
      if (d.pending === 0 || d.pending === '0') {
        hintText = t('settings.linuxAllGood');
        const ir = document.getElementById('linux-install-row');
        if (ir) ir.style.display = 'none';
      } else {
        const n = d.pending;
        hintText = typeof n === 'number' ? `${n} ${t('settings.linuxUpdatesAvail')}` : t('settings.linuxUpdatesAvail');
        const ir = document.getElementById('linux-install-row');
        const ih = document.getElementById('linux-install-hint');
        if (ir) ir.style.display = '';
        if (ih) ih.textContent = typeof n === 'number' ? `${n} ${t('settings.linuxInstallLabel')}` : t('settings.linuxInstallLabel');
      }
      if (d.rebootRequired) hintText += ' · ' + t('settings.serverRebootLabel');
      if (hint) hint.textContent = hintText;

      // Docker packages are excluded from the automatic run (Issue #1) —
      // offer them separately.
      const dockerRow = document.getElementById('linux-docker-row');
      const dockerPkgs = d.dockerPackages || [];
      if (dockerRow) dockerRow.style.display = dockerPkgs.length ? '' : 'none';
      const dockerHint = document.getElementById('linux-docker-hint');
      if (dockerHint) dockerHint.textContent = dockerPkgs.length
        ? `${dockerPkgs.join(', ')} · ${t('settings.linuxDockerHint')}` : '';

      const dpkgRow = document.getElementById('linux-dpkg-row');
      if (dpkgRow) dpkgRow.style.display = d.dpkgBroken ? '' : 'none';
      const dpkgHint = document.getElementById('linux-dpkg-hint');
      if (dpkgHint) {
        dpkgHint.textContent = t('settings.dpkgBrokenSub');
        if (d.audit) dpkgHint.title = d.audit;
      }
    } else {
      if (hint) hint.textContent = d.error || t('settings.linuxNotChecked');
    }
  } catch (e) {
    if (hint) hint.textContent = e.message || t('settings.linuxNotChecked');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = t('settings.linuxCheckBtn'); }
  }
}

let _linuxUpdatePollTimer = null;

async function installLinuxUpdates(kind = 'upgrade') {
  const confirmKey = { upgrade: 'settings.linuxConfirmInstall', docker: 'settings.linuxDockerConfirm', repair: 'settings.dpkgRepairConfirm' }[kind];
  if (!await hearthConfirm({ title: t(confirmKey), confirm: t('confirm.install'), danger: false })) return;
  const btnId   = { upgrade: 'btn-linux-install', docker: 'btn-linux-docker', repair: 'btn-dpkg-repair' }[kind];
  const btnText = { upgrade: 'settings.linuxInstallBtn', docker: 'settings.linuxDockerBtn', repair: 'settings.dpkgRepairBtn' }[kind];
  const btn     = document.getElementById(btnId);
  const logWrap = document.getElementById('linux-log-wrap');
  const log     = document.getElementById('linux-log');
  if (btn) { btn.disabled = true; btn.innerHTML = hearthSpinner(14); }
  if (logWrap) logWrap.style.display = '';
  if (log) log.textContent = t('settings.linuxStarting');

  try {
    const { jobId } = kind === 'repair'
      ? await api('POST', '/api/system-updates/repair')
      : await api('POST', '/api/system-updates/install', { kind });

    const poll = async () => {
      try {
        const job = await api('GET', `/api/system-updates/job/${jobId}`);
        if (log) { log.textContent = job.output.join(''); log.scrollTop = log.scrollHeight; }
        if (!job.done) {
          _linuxUpdatePollTimer = setTimeout(poll, 1500);
          return;
        }
        if (btn) { btn.disabled = false; btn.textContent = job.status === 'done' ? t('settings.linuxDone') : t('settings.linuxFailed'); }
        if (job.rebootRequired) {
          if (await hearthConfirm({ title: t('settings.linuxRebootRequired'), confirm: t('confirm.reboot') })) systemReboot();
        } else {
          checkLinuxUpdates();
        }
      } catch (e) {
        // A Docker update restarts Hearth too: keep polling until it's back,
        // then show the result from the journal.
        if (kind === 'docker') {
          if (log) log.textContent += `\n${t('settings.linuxDockerRestarting')}\n`;
          const waitForHearth = async () => {
            try { await api('GET', '/api/system-updates/check'); showLinuxLog('docker'); if (btn) { btn.disabled = false; btn.textContent = t(btnText); } }
            catch (_) { _linuxUpdatePollTimer = setTimeout(waitForHearth, 5000); }
          };
          _linuxUpdatePollTimer = setTimeout(waitForHearth, 5000);
          return;
        }
        if (btn) { btn.disabled = false; btn.textContent = t(btnText); }
        toast(e.message, 'error');
      }
    };
    _linuxUpdatePollTimer = setTimeout(poll, 1500);
  } catch (e) {
    toast(e.message, 'error');
    if (btn) { btn.disabled = false; btn.textContent = t(btnText); }
  }
}

function repairDpkg() { return installLinuxUpdates('repair'); }

// journalctl -u hearth-apt-<kind>: the full log of the last runs, also
// after Hearth itself was restarted.
async function showLinuxLog(kind = 'upgrade') {
  const logWrap = document.getElementById('linux-log-wrap');
  const log     = document.getElementById('linux-log');
  if (logWrap) logWrap.style.display = '';
  if (log) log.textContent = t('settings.linuxLogLoading');
  try {
    const d = await api('GET', `/api/system-updates/log?kind=${encodeURIComponent(kind)}`);
    const text = (d.log || '').trim();
    if (log) {
      log.textContent = text && !/^-- No entries --$/m.test(text) ? text : t('settings.linuxLogEmpty');
      log.scrollTop = log.scrollHeight;
    }
  } catch (e) {
    if (log) log.textContent = e.message;
  }
}

// ─── System: Reboot / Shutdown ────────────────────────────────────────────────

async function systemReboot() {
  if (!await hearthConfirm({ title: t('settings.rebootConfirm'), confirm: t('confirm.reboot') })) return;
  const btn = document.getElementById('s-reboot');
  if (btn) { btn.disabled = true; btn.textContent = '...'; }
  try {
    await api('POST', '/api/system/reboot');
    toast(t('settings.serverRebootLabel') + '…', 'info');
  } catch (_) {
    toast(t('settings.serverRebootLabel'), 'info');
  }
}

async function systemShutdown() {
  if (!await hearthConfirm({ title: t('settings.shutdownConfirm'), confirm: t('confirm.shutdown'), typeToConfirm: (_lastMonitor?.system?.hostname || location.hostname) })) return;
  const btn = document.getElementById('s-shutdown');
  if (btn) { btn.disabled = true; btn.textContent = '...'; }
  try {
    await api('POST', '/api/system/shutdown');
    toast(t('settings.serverShutdownLabel') + '…', 'info');
  } catch (_) {
    toast(t('settings.serverShutdownLabel'), 'info');
  }
}

// ─── Terminal ────────────────────────────────────────────────────────────────

let _term = null, _termWs = null, _termFit = null;

function openTerminalLogin() {
  closeModal('modal-settings');
  const el = document.getElementById('modal-terminal-login');
  openModal('modal-terminal-login');
  setTimeout(() => document.getElementById('terminal-username').focus(), 50);
  document.getElementById('terminal-username').onkeydown = e => { if (e.key === 'Enter') connectTerminal(); };
}

function closeTerminalLogin() {
  closeModal('modal-terminal-login');
}

async function connectTerminal() {
  const usernameEl = document.getElementById('terminal-username');
  const username = (usernameEl.value || 'root').trim();
  if (!username) { usernameEl.focus(); return; }

  closeTerminalLogin();

  let token;
  try {
    const data = await api('POST', '/api/terminal/token', { username });
    token = data.token;
  } catch (e) {
    toast(e.message || 'Terminal nicht verfügbar', 'error');
    return;
  }

  // Show overlay
  const overlay = document.getElementById('modal-terminal');
  overlay.classList.add('open');
  document.getElementById('term-title').textContent = username + '@hearth';

  // Init xterm if not ready
  if (!_term) {
    _term = new Terminal({
      theme: { background: '#0c0c0c', foreground: '#e0e0e0', cursor: '#39ff6d', selectionBackground: '#ffffff33' },
      fontFamily: 'Menlo, "DejaVu Sans Mono", monospace',
      fontSize: 14,
      lineHeight: 1.3,
      cursorBlink: true,
      allowTransparency: true,
      scrollback: 2000,
    });
    _termFit = new FitAddon.FitAddon();
    _term.loadAddon(_termFit);
    _term.open(document.getElementById('term-container'));
    _termFit.fit();
    window.addEventListener('resize', () => { if (_termFit) { _termFit.fit(); _sendTermResize(); } });
  } else {
    _term.reset();
    _termFit.fit();
  }

  const cols = _term.cols || 80;
  const rows = _term.rows || 24;
  const wsProto = location.protocol === 'https:' ? 'wss' : 'ws';
  const wsUrl = `${wsProto}://${location.host}/ws/terminal?token=${token}&cols=${cols}&rows=${rows}`;
  _termWs = new WebSocket(wsUrl);

  _termWs.onopen = () => { _sendTermResize(); };
  _termWs.onmessage = e => {
    try {
      const msg = JSON.parse(e.data);
      if (msg.type === 'output') _term.write(msg.data);
      if (msg.type === 'exit') { _term.write('\r\n\x1b[2m[Session beendet]\x1b[0m\r\n'); }
    } catch (_) {}
  };
  _termWs.onclose = () => {};
  _termWs.onerror = () => { toast('WebSocket-Fehler', 'error'); };

  _term.onData(data => {
    if (_termWs && _termWs.readyState === WebSocket.OPEN) {
      _termWs.send(JSON.stringify({ type: 'input', data }));
    }
  });

  _term.focus();
}

function _sendTermResize() {
  if (_termWs && _termWs.readyState === WebSocket.OPEN && _term) {
    _termWs.send(JSON.stringify({ type: 'resize', cols: _term.cols, rows: _term.rows }));
  }
}

function closeTerminal() {
  document.getElementById('modal-terminal').classList.remove('open');
  if (_termWs) { _termWs.close(); _termWs = null; }
}

// ─── Software-RAID ────────────────────────────────────────────────────────────

let _raidData = { arrays: [], mkfs: [] };
let _raidPoll = null;

async function loadRaidStatus() {
  _raidData = await api('GET', '/api/raid/status').catch(() => ({ available: false, arrays: [], mkfs: [] }));
  document.getElementById('raid-unavailable').style.display = _raidData.available ? 'none' : '';
  document.getElementById('raid-main').style.display        = _raidData.available ? ''    : 'none';
  if (!_raidData.available) return;
  _renderRaidArrays(_raidData.arrays || []);
  // Während einer Synchronisation alle 15 s neu laden, solange die Seite offen ist
  clearTimeout(_raidPoll);
  if ((_raidData.arrays || []).some((a) => a.sync)) {
    _raidPoll = setTimeout(() => {
      if (document.getElementById('s-cat-storage')?.offsetParent) loadRaidStatus();
    }, 15000);
  }
}

function _raidStateColor(arr) {
  if (arr.rebuilding)           return 'var(--warn)';
  if (arr.degraded)             return 'var(--danger)';
  if (arr.activity === 'inactive') return 'var(--faint)';
  return 'var(--ok)';
}
function _raidStateLabel(arr) {
  if (arr.sync) return t(`raid.sync.${arr.sync.kind}`) || t('raid.state.sync');
  if (arr.degraded)                return t('raid.state.degraded');
  if (arr.activity === 'inactive') return t('raid.state.inactive');
  return t('raid.state.active');
}
function _raidEta(min) {
  if (min == null) return '';
  return min >= 90 ? t('raid.etaH', { n: Math.round(min / 60) }) : t('raid.etaMin', { n: Math.max(1, Math.round(min)) });
}

function _renderRaidArrays(arrays) {
  const el = document.getElementById('raid-arrays');
  if (!arrays.length) {
    el.innerHTML = `<div class="s-group"><div class="raid-empty">${esc(t('raid.empty'))}<br><span>${esc(t('raid.emptyHint'))}</span></div></div>`;
    return;
  }

  el.innerHTML = arrays.map(arr => {
    const stateColor = _raidStateColor(arr);
    const stateLabel = _raidStateLabel(arr);
    const devTags    = arr.devices.map(d => `<span class="raid-dev mono">${esc(d)}</span>`).join(' ');

    // Dateisystem, Mountpunkt, Belegung
    let fsLine;
    if (arr.mountpoints?.length) {
      const used = arr.fssize ? ` · ${esc(t('raid.used', { used: fmtBytes(arr.fsused || 0), size: fmtBytes(arr.fssize) }))}` : '';
      const pct = arr.fssize ? Math.round((arr.fsused || 0) / arr.fssize * 100) : null;
      fsLine = `<div class="raid-fs"><span class="mono">${esc(arr.mountpoints[0])}</span> · ${esc(arr.fstype || '?')}${used}${arr.fstab === 'hearth' ? ` · ${esc(t('raid.atBoot'))}` : ''}</div>` +
        (pct != null ? `<div class="raid-bar" role="img" aria-label="${pct}%"><div style="width:${pct}%"></div></div>` : '');
    } else if (arr.fstype) {
      fsLine = `<div class="raid-fs">${esc(arr.fstype)} · ${esc(t('raid.notMounted'))}</div>`;
    } else {
      fsLine = `<div class="raid-fs">${esc(t('raid.noFs'))}</div>`;
    }

    let syncBar = '';
    if (arr.sync) {
      const pct = arr.sync.percent.toFixed(1);
      syncBar = `
        <div class="raid-sync">
          <div class="raid-sync-head"><span>${esc(t(`raid.sync.${arr.sync.kind}`))}${arr.sync.kind === 'resync' ? ` · ${esc(t('raid.usable'))}` : ''}</span><span>${pct} %${arr.sync.finishMin != null ? ' · ' + esc(_raidEta(arr.sync.finishMin)) : ''}</span></div>
          <div class="raid-bar warn"><div style="width:${pct}%"></div></div>
        </div>`;
    }

    const diskDetail = (arr.detail?.disks || []).map(d => {
      const isFaulty = d.state.includes('faulty');
      const isSpare  = d.state.includes('spare');
      const dotColor = isFaulty ? 'var(--danger)' : isSpare ? 'var(--warn)' : 'var(--ok)';
      const faultBtn = !isFaulty && !isSpare
        ? `<button class="btn ghost sm" onclick="raidFailDisk('${esc(arr.name)}','${esc(d.path)}')" aria-label="${esc(t('raid.failDiskAria', { disk: d.path }))}">${esc(t('raid.failDisk'))}</button>` : '';
      const removeBtn = isFaulty
        ? `<button class="btn ghost sm" onclick="raidRemoveDisk('${esc(arr.name)}','${esc(d.path)}')">${esc(t('raid.removeDisk'))}</button>` : '';
      return `
        <div class="raid-disk-row">
          <span style="color:${dotColor}" aria-hidden="true">●</span>
          <span class="mono" style="flex:1">${esc(d.path)}</span>
          <span class="muted">${esc(d.state)}</span>
          ${faultBtn}${removeBtn}
        </div>`;
    }).join('');

    return `
    <div class="s-group raid-card">
      <div class="raid-card-in">
        <div class="raid-card-head">
          <div class="raid-card-title">
            <span class="mono raid-name">/dev/${esc(arr.name)}</span>
            <span class="badge">${esc(arr.level)}</span>
            <span class="raid-state" style="color:${stateColor}">${esc(stateLabel)}</span>
            <span class="muted raid-size">${arr.size ? fmtBytes(arr.size) : ''}${arr.statusStr ? ` · [${esc(arr.statusStr)}]` : ''}</span>
          </div>
          <div class="raid-card-acts">
            <button class="btn ghost sm" onclick="raidAddDiskShow('${esc(arr.name)}')">${esc(t('raid.addDiskBtn'))}</button>
            <button class="btn ghost sm" onclick="raidStop('${esc(arr.name)}')">${esc(t('raid.stop'))}</button>
            <button class="btn ghost sm danger" onclick="raidDestroy('${esc(arr.name)}')">${esc(t('raid.delete'))}</button>
          </div>
        </div>
        <div class="raid-devs-line">${devTags}</div>
        ${fsLine}
        ${syncBar}
        ${diskDetail ? `<div class="raid-disks">${diskDetail}</div>` : ''}
        <div id="raid-add-disk-${esc(arr.name)}" class="raid-add" style="display:none">
          <div class="muted" style="font-size:12px;margin-bottom:6px">${esc(t('raid.addDisk'))}</div>
          <div style="display:flex;gap:8px">
            <select class="s-select" id="raid-add-dev-${esc(arr.name)}" style="flex:1"></select>
            <button class="btn primary sm" onclick="raidAddDisk('${esc(arr.name)}')">${esc(t('raid.add'))}</button>
            <button class="btn ghost sm" onclick="document.getElementById('raid-add-disk-${esc(arr.name)}').style.display='none'" aria-label="${esc(t('misc.close'))}" title="${esc(t('misc.close'))}"><svg class="icon" aria-hidden="true"><use href="#icon-x"/></svg></button>
          </div>
        </div>
      </div>
    </div>`;
  }).join('');
}

// ── Anlegen ──────────────────────────────────────────────────────────────
let _raidTargetTouched = false;

async function raidToggleCreate() {
  const form = document.getElementById('raid-create-form');
  const showing = form.style.display !== 'none';
  form.style.display = showing ? 'none' : '';
  if (!showing) await _raidPrepareCreate();
}

async function _raidPrepareCreate() {
  // freie md-Namen
  const used = new Set((_raidData.arrays || []).map((a) => a.name));
  const md = document.getElementById('raid-mddev');
  const free = [];
  for (let i = 0; free.length < 8 && i < 127; i++) if (!used.has(`md${i}`)) free.push(`md${i}`);
  md.innerHTML = free.map((n) => `<option>${n}</option>`).join('');
  // Dateisysteme, die auf dem Server da sind
  const fsSel = document.getElementById('raid-fs');
  const mkfs = _raidData.mkfs || [];
  [...fsSel.options].forEach((o) => { o.disabled = mkfs.length > 0 && !mkfs.includes(o.value); });
  if (fsSel.selectedOptions[0]?.disabled) fsSel.value = mkfs[0] || 'ext4';
  document.getElementById('raid-format').checked = true;
  _raidTargetTouched = false;
  document.getElementById('raid-confirm').value = '';
  _raidSyncCreate();
  await _raidLoadCreateDisks();
}

function _raidSyncCreate() {
  const md = document.getElementById('raid-mddev').value || 'md0';
  const fmt = document.getElementById('raid-format').checked;
  document.getElementById('raid-fmt-fields').hidden = !fmt;
  const target = document.getElementById('raid-target');
  if (!_raidTargetTouched) target.value = `/mnt/${md}`;
  target.placeholder = `/mnt/${md}`;
  const confirm = document.getElementById('raid-confirm');
  confirm.placeholder = md;
  document.getElementById('raid-confirm-label').textContent = t('raid.confirmLabelNamed', { name: md });
  const level = document.getElementById('raid-level').value;
  const n = document.querySelectorAll('.raid-disk-cb:checked').length;
  const min = { 0: 2, 1: 2, 4: 3, 5: 3, 6: 4, 10: 4 }[level] || 2;
  document.getElementById('raid-create-btn').disabled = confirm.value.trim() !== md || n < min;
}

async function _raidLoadCreateDisks() {
  const listEl = document.getElementById('raid-disk-list');
  listEl.textContent = t('raid.loadingDisks');
  const data  = await api('GET', '/api/disks').catch(() => ({ disks: [] }));
  const disks = (data.disks || []).filter((d) => d.kind !== 'loop' || d.size > 0);
  if (!disks.length) { listEl.textContent = t('raid.noDisks'); return; }
  listEl.innerHTML = disks.map(d => {
    const why = d.system ? t('raid.why.system') : d.inUse ? t('raid.why.inUse') : !d.canNewTable ? t('raid.why.blocked') : '';
    return `<label class="raid-disk${why ? ' off' : ''}">
      <input type="checkbox" class="raid-disk-cb" value="${esc(d.path)}" ${why ? 'disabled' : ''}>
      <span class="mono">${esc(d.path)}</span>
      <span class="muted">${fmtBytes(d.size)}${d.model ? ' · ' + esc(d.model) : ''}${why ? ' · ' + esc(why) : ''}</span>
    </label>`;
  }).join('');
  _raidSyncCreate();
}

['raid-mddev', 'raid-level', 'raid-format'].forEach((id) => document.getElementById(id)?.addEventListener('change', _raidSyncCreate));
document.getElementById('raid-confirm')?.addEventListener('input', _raidSyncCreate);
document.getElementById('raid-target')?.addEventListener('input', () => { _raidTargetTouched = true; });
document.getElementById('raid-disk-list')?.addEventListener('change', _raidSyncCreate);

async function raidCreate() {
  const md = document.getElementById('raid-mddev').value;
  const body = {
    level: document.getElementById('raid-level').value,
    mddev: md,
    devices: [...document.querySelectorAll('.raid-disk-cb:checked')].map(cb => cb.value),
    confirm: document.getElementById('raid-confirm').value.trim(),
    format: document.getElementById('raid-format').checked,
  };
  if (body.format) {
    body.fs = document.getElementById('raid-fs').value;
    body.target = document.getElementById('raid-target').value.trim();
  }
  const btn = document.getElementById('raid-create-btn');
  btn.disabled = true; btn.textContent = t('raid.creating');
  try {
    const r = await api('POST', '/api/raid/create', body);
    toast(t('raid.created', { name: md }));
    raidToggleCreate();
    await loadRaidStatus();
    if (r.taskId && typeof openTasks === 'function') openTasks();
  } catch (e) {
    toast(e.message, 'error');
  } finally {
    btn.textContent = t('raid.createArray');
    _raidSyncCreate();
  }
}

async function raidStop(name) {
  if (!await hearthConfirm({ title: t('raid.stopTitle', { name }), text: t('raid.stopText'), confirm: t('confirm.stop') })) return;
  try {
    await api('POST', `/api/raid/array/${encodeURIComponent(name)}/stop`);
    toast(t('raid.stopped', { name }));
    loadRaidStatus();
  } catch (e) { toast(e.message, 'error'); }
}

async function raidDestroy(name) {
  const arr = (_raidData.arrays || []).find((a) => a.name === name);
  const text = [t('raid.deleteText'), arr?.mountpoints?.length ? t('raid.deleteMounted', { target: arr.mountpoints[0] }) : ''].filter(Boolean).join('\n\n');
  if (!await hearthConfirm({ title: t('raid.deleteTitle', { name }), text, confirm: t('confirm.delete'), typeToConfirm: name })) return;
  try {
    const r = await api('DELETE', `/api/raid/array/${encodeURIComponent(name)}`, { confirm: name });
    toast(t('raid.deleted', { name }));
    for (const w of r.warnings || []) toast(w, 'error');
    loadRaidStatus();
  } catch (e) { toast(e.message, 'error'); }
}

async function raidAddDiskShow(name) {
  const panel   = document.getElementById(`raid-add-disk-${name}`);
  const showing = panel.style.display !== 'none';
  panel.style.display = showing ? 'none' : '';
  if (!showing) {
    // Nur Laufwerke, die auch beim Anlegen wählbar wären
    const data = await api('GET', '/api/disks').catch(() => ({ disks: [] }));
    const sel  = document.getElementById(`raid-add-dev-${name}`);
    const free = (data.disks || []).filter((d) => !d.system && !d.inUse && d.canNewTable && (d.kind !== 'loop' || d.size > 0));
    sel.innerHTML = free.map((d) => `<option value="${esc(d.path)}">${esc(d.path)} · ${fmtBytes(d.size)}${d.model ? ' · ' + esc(d.model) : ''}</option>`).join('')
      || `<option value="" disabled selected>${esc(t('raid.noFreeDisks'))}</option>`;
  }
}

async function raidAddDisk(name) {
  const disk = document.getElementById(`raid-add-dev-${name}`).value;
  if (!disk) return;
  try {
    await api('POST', `/api/raid/array/${encodeURIComponent(name)}/add-disk`, { disk });
    toast(t('raid.diskAdded', { disk, name }));
    document.getElementById(`raid-add-disk-${name}`).style.display = 'none';
    loadRaidStatus();
  } catch (e) { toast(e.message, 'error'); }
}

async function raidFailDisk(name, disk) {
  if (!await hearthConfirm({ title: t('raid.failTitle', { disk }), text: t('raid.failText'), confirm: t('confirm.markFailed') })) return;
  try {
    await api('POST', `/api/raid/array/${encodeURIComponent(name)}/fail-disk`, { disk });
    toast(t('raid.diskFailed', { disk }));
    loadRaidStatus();
  } catch (e) { toast(e.message, 'error'); }
}

async function raidRemoveDisk(name, disk) {
  if (!await hearthConfirm({ title: t('raid.removeTitle', { disk, name }), text: t('raid.removeText'), confirm: t('raid.removeDisk') })) return;
  try {
    await api('POST', `/api/raid/array/${encodeURIComponent(name)}/remove-disk`, { disk });
    toast(t('raid.diskRemoved', { disk }));
    loadRaidStatus();
  } catch (e) { toast(e.message, 'error'); }
}

// ═══ Aufgaben (task center) ════════════════════════════════════════════════
// Server-side task list (/api/tasks) with live updates over SSE. Fed by
// certificates, image pulls, container/Hearth/Linux updates and stack
// installs.
const _tasksById = new Map();
let _taskCounts = { running: 0, failed: 0 };
const _RETRYABLE_TASKS = new Set(['cert']);

function taskTitle(task) {
  const key = `tasks.kind.${task.kind}`;
  const str = t(key, { subject: task.subject || '' });
  return str === key ? (task.subject || task.kind) : str;
}
function taskStepLabel(task) {
  const key = (task.steps || [])[task.step];
  return key ? t(`tasks.step.${key}`) : '';
}
function _fmtClock(ms) {
  return ms ? new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
}
// Progress ring: one-step tasks with a percentage fill by percent, others
// by step ("Schritt 2 von 3" = half way into the second third).
function taskRingSvg(task, size = 22) {
  const n = Math.max(1, (task.steps || []).length);
  const frac = task.progress != null && n === 1
    ? task.progress / 100
    : (Math.min(task.step || 0, n - 1) + 0.5) / n;
  const C = 56.5;
  return `<svg class="task-ring" width="${size}" height="${size}" viewBox="0 0 22 22" aria-hidden="true"><circle cx="11" cy="11" r="9" fill="none" stroke="var(--border)" stroke-width="2.5"/><circle class="ring-fg" cx="11" cy="11" r="9" fill="none" stroke="var(--accent)" stroke-width="2.5" stroke-linecap="round" stroke-dasharray="${C}" stroke-dashoffset="${(C - C * frac).toFixed(1)}"/></svg>`;
}
function taskStepOf(task) {
  const n = (task.steps || []).length;
  return n > 1 ? t('tasks.stepOf', { n: Math.min((task.step || 0) + 1, n), m: n }) : '';
}
function taskRunningSub(task) {
  const parts = [];
  const of = taskStepOf(task), label = taskStepLabel(task);
  if (of) parts.push(label ? `${of}: ${label}` : of);
  else if (label) parts.push(label);
  if (task.progress != null) parts.push(`${task.progress} %`);
  if (task.detail) parts.push(task.detail);
  return parts.join(' · ');
}

function renderTasksButton() {
  const spin = document.getElementById('tasks-spin');
  const label = document.getElementById('tasks-label');
  const badge = document.getElementById('tasks-fail-badge');
  if (!label) return;
  const { running, failed } = _taskCounts;
  spin.hidden = running === 0;
  label.textContent = running === 0 ? t('tasks.title') : running === 1 ? t('tasks.runningOne') : t('tasks.running', { n: running });
  badge.hidden = failed === 0;
  badge.textContent = String(failed);
  badge.title = t('tasks.failedCount', { n: failed });
  badge.setAttribute('aria-label', t('tasks.failedCount', { n: failed }));
}

function taskRowHtml(task) {
  const title = esc(taskTitle(task));
  if (task.state === 'running') {
    const bar = task.progress != null && (task.steps || []).length <= 1
      ? `<div class="task-bar"><span style="width:${task.progress}%"></span></div>` : '';
    return `<div class="task-row">${taskRingSvg(task)}<div class="task-main"><div>${title}</div><div class="task-sub">${esc(taskRunningSub(task))}</div>${bar}</div></div>`;
  }
  if (task.state === 'failed') {
    const retry = _RETRYABLE_TASKS.has(task.kind) ? `<button class="btn sm ghost" type="button" data-task-retry="${task.id}">${t('tasks.retry')}</button>` : '';
    const log = task.logLines ? `<button class="btn sm ghost" type="button" data-task-log="${task.id}">${t('tasks.log')}</button>` : '';
    return `<div class="task-row"><span class="task-icon failed" aria-hidden="true">!</span><div class="task-main"><div>${title}</div><div class="task-sub">${esc(task.error || '')} · ${_fmtClock(task.finishedAt)}</div><div class="task-actions">${retry}${log}<button class="btn sm ghost" type="button" data-task-hide="${task.id}">${t('tasks.hide')}</button></div></div></div>`;
  }
  const sub = [_fmtClock(task.finishedAt), task.detail].filter(Boolean).join(' · ');
  const log = task.logLines ? ` <button class="btn sm ghost" type="button" data-task-log="${task.id}">${t('tasks.log')}</button>` : '';
  return `<div class="task-row"><span class="task-icon done" aria-hidden="true">✓</span><div class="task-main"><div>${title}</div><div class="task-sub">${esc(sub)}${log}</div></div></div>`;
}

function renderTasksList() {
  const modal = document.getElementById('modal-tasks');
  const box = document.getElementById('tasks-list');
  if (!box || !modal.classList.contains('open')) return;
  const all = [..._tasksById.values()].filter((x) => !x.hidden).sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0));
  const running = all.filter((x) => x.state === 'running');
  const failed = all.filter((x) => x.state === 'failed');
  const today = new Date().toDateString();
  const doneToday = all.filter((x) => x.state === 'done' && new Date(x.finishedAt).toDateString() === today);
  const doneEarlier = all.filter((x) => x.state === 'done' && new Date(x.finishedAt).toDateString() !== today);
  document.getElementById('tasks-summary').textContent = t('tasks.summary', { running: running.length, failed: failed.length });
  if (!all.length) { box.innerHTML = `<div class="tasks-empty">${t('tasks.empty')}</div>`; return; }
  const group = (label, list) => (list.length ? `<div class="tasks-group">${label}</div>${list.map(taskRowHtml).join('')}` : '');
  box.innerHTML = group(t('tasks.groupRunning'), running) + group(t('tasks.groupFailed'), failed)
    + group(t('tasks.groupDoneToday'), doneToday) + group(t('tasks.groupDoneEarlier'), doneEarlier);
}

function openTasks() {
  openModal('modal-tasks');
  renderTasksList();
  if (!_taskStream) api('GET', '/api/tasks').then(_applyTaskSnapshot).catch(() => {});
}

async function openTaskLog(id) {
  try {
    const r = await api('GET', `/api/tasks/${id}/log`);
    document.getElementById('task-log-title').textContent = `${t('tasks.log')}: ${taskTitle(r.task)}`;
    document.getElementById('task-log-body').textContent = (r.lines || []).join('\n') || t('tasks.logEmpty');
    openModal('modal-task-log');
  } catch (e) { toast(e.message, 'error'); }
}

async function retryTask(id) {
  try { await api('POST', `/api/tasks/${id}/retry`); } catch (e) { toast(e.message, 'error'); }
}
async function hideTask(id) {
  try { await api('POST', `/api/tasks/${id}/hide`); } catch (e) { toast(e.message, 'error'); }
}

document.getElementById('tasks-hide-done')?.addEventListener('click', () => {
  api('POST', '/api/tasks/hide-done').catch((e) => toast(e.message, 'error'));
});

// Buttons in the task list, the proxy rows and anywhere else.
document.addEventListener('click', (e) => {
  const log = e.target.closest('[data-task-log]');
  if (log) { e.preventDefault(); e.stopPropagation(); openTaskLog(log.dataset.taskLog); return; }
  const retry = e.target.closest('[data-task-retry]');
  if (retry) { e.preventDefault(); retry.disabled = true; retryTask(retry.dataset.taskRetry); return; }
  const hide = e.target.closest('[data-task-hide]');
  if (hide) { e.preventDefault(); hideTask(hide.dataset.taskHide); return; }
  const certRetry = e.target.closest('[data-proxy-cert-retry]');
  if (certRetry) {
    e.preventDefault(); e.stopPropagation();
    certRetry.disabled = true;
    api('POST', `/api/proxy/rules/${certRetry.dataset.proxyCertRetry}/cert/retry`)
      .then(() => loadProxyRules())
      .catch((err) => { certRetry.disabled = false; toast(err.message, 'error'); });
  }
});

function _applyTaskSnapshot(d) {
  _tasksById.clear();
  (d.tasks || []).forEach((x) => _tasksById.set(x.id, x));
  _taskCounts = d.counts || _taskCounts;
  renderTasksButton();
  renderTasksList();
}

function onTaskChanged(task, prev) {
  if (task.kind === 'cert' && task.meta?.list === 'proxyRules') {
    if (task.state === 'running') {
      const el = document.getElementById(`proxy-cert-state-${task.meta.id}`);
      if (el) el.innerHTML = proxyCertStateHtml({ id: task.meta.id, certState: 'pending', certTaskId: task.id });
    } else if (prev && prev.state === 'running') {
      toast(task.state === 'done' ? t('tasks.certDone', { subject: task.subject }) : t('tasks.certFailed', { subject: task.subject }),
        task.state === 'done' ? 'ok' : 'error');
      if (document.getElementById(`proxy-cert-state-${task.meta.id}`)) loadProxyRules();
    }
  }
}

let _taskStream = null;
function startTaskStream() {
  if (_taskStream || typeof EventSource === 'undefined') {
    if (!_taskStream) api('GET', '/api/tasks').then(_applyTaskSnapshot).catch(() => {});
    return;
  }
  _taskStream = new EventSource('/api/tasks/stream');
  _taskStream.addEventListener('snapshot', (e) => _applyTaskSnapshot(JSON.parse(e.data)));
  _taskStream.addEventListener('task', (e) => {
    const d = JSON.parse(e.data);
    const prev = _tasksById.get(d.task.id);
    if (d.task.hidden) _tasksById.delete(d.task.id); else _tasksById.set(d.task.id, d.task);
    _taskCounts = d.counts || _taskCounts;
    onTaskChanged(d.task, prev);
    renderTasksButton();
    renderTasksList();
  });
  // EventSource reconnects by itself; the snapshot on reconnect resyncs.
}

// ═══ Proxy hosts: certificate state per row ════════════════════════════════
function proxyCertStateHtml(r) {
  if (r.certState === 'pending') {
    const task = _tasksById.get(r.certTaskId) || { steps: ['cert', 'reload'], step: 0 };
    return `<div class="proxy-cert-pending" role="status">${taskRingSvg(task)}<div><div>${esc(taskStepLabel(task) || t('tasks.step.cert'))}</div><div class="task-sub">${esc(taskStepOf(task))}</div></div></div>`;
  }
  if (r.certState === 'failed') {
    const log = r.certTaskId ? `<button class="btn sm ghost" type="button" data-task-log="${esc(String(r.certTaskId))}">${t('tasks.log')}</button>` : '';
    return `<div class="proxy-cert-failed"><div class="head">${t('proxy.certFailed')}</div><div class="reason">${esc(r.certError || '')}${r.awaitingCert ? ` ${esc(t('proxy.certHostOff'))}` : ''}</div><div class="acts"><button class="btn sm ghost" type="button" data-proxy-cert-retry="${esc(r.id)}">${t('tasks.retry')}</button>${log}</div></div>`;
  }
  return '';
}

// ═══ Proxy dialog: certificate choice ══════════════════════════════════════
let _prlCertTimer = null;
let _prlCertTouched = false;
let _prlCertMatches = [];
let _prlLeBlocked = false;
let _prlZoneName = null;

function prlShowTab(tab) {
  document.querySelectorAll('.prl-tab').forEach((x) => x.classList.toggle('active', x.dataset.tab === tab));
  document.querySelectorAll('.prl-tab-panel').forEach((p) => p.classList.toggle('active', p.id === `prl-panel-${tab}`));
}
function prlDomains() {
  const main = document.getElementById('prl-domain').value.trim();
  const extra = document.getElementById('prl-extra-domains').value.split(',').map((x) => x.trim()).filter(Boolean);
  return [main, ...extra].filter(Boolean);
}
function prlCertMode() {
  return document.querySelector('input[name="prl-cert-mode"]:checked')?.value || null;
}
function prlSetCertMode(mode) {
  document.querySelectorAll('input[name="prl-cert-mode"]').forEach((r) => { r.checked = r.value === mode; });
  prlCertModeChanged();
}
function certOptionLabel(c) {
  const names = c.names.slice(0, 2).join(', ') + (c.names.length > 2 ? ` +${c.names.length - 2}` : '');
  return `${names} · ${t('proxy.certUntil', { date: new Date(c.notAfter).toLocaleDateString() })}`;
}

function prlResetCertChoice(creating) {
  _prlCertTouched = false;
  _prlCertMatches = [];
  document.getElementById('prl-cert-choice').hidden = !creating;
  document.getElementById('prl-cert-current').hidden = creating;
  document.getElementById('prl-cert-replace').hidden = creating;
  document.getElementById('prl-cert-use-panel').hidden = true;
  document.getElementById('prl-new-cert-file').value = '';
  document.getElementById('prl-new-key-file').value = '';
  document.querySelectorAll('input[name="prl-cert-mode"]').forEach((r) => { r.checked = false; });
  prlCertModeChanged();
  prlRefreshCertChoice();
}

function prlScheduleCertChoice() {
  clearTimeout(_prlCertTimer);
  _prlCertTimer = setTimeout(prlRefreshCertChoice, 300);
}

async function prlRefreshCertChoice() {
  const domains = prlDomains();
  let matches = [];
  let zone = null;
  if (domains.length) {
    [matches, zone] = await Promise.all([
      api('GET', `/api/certs/match?domains=${encodeURIComponent(domains.join(','))}`).catch(() => []),
      _cfConfigured
        ? api('GET', `/api/cloudflare/zone-for?domain=${encodeURIComponent(domains[0])}`).then((r) => r.zone).catch(() => null)
        : Promise.resolve(null),
    ]);
  }
  _prlCertMatches = matches || [];
  _prlZoneName = zone ? zone.name : null;
  const options = _prlCertMatches.map((c) => `<option value="${esc(c.ref)}">${esc(certOptionLabel(c))}</option>`).join('');

  // existing
  const sel = document.getElementById('prl-cert-existing');
  const prevRef = sel.value;
  sel.innerHTML = options || `<option value="">${esc(t('proxy.certNoMatch'))}</option>`;
  if (prevRef && _prlCertMatches.some((c) => c.ref === prevRef)) sel.value = prevRef;
  const has = _prlCertMatches.length > 0;
  const optEx = document.getElementById('prl-cert-opt-existing');
  optEx.classList.toggle('disabled', !has);
  optEx.querySelector('input').disabled = !has;
  sel.disabled = !has;
  sel.hidden = !has;
  document.getElementById('prl-cert-fit').hidden = !has;
  document.getElementById('prl-cert-existing-sub').textContent = has
    ? t('proxy.certExistingSub')
    : (domains.length ? t('proxy.certNoMatch') : t('proxy.certEnterDomain'));

  // Let's Encrypt: needs the domain's Cloudflare zone once zones are set up.
  _prlLeBlocked = !!(_cfConfigured && domains.length && !zone);
  const optLe = document.getElementById('prl-cert-opt-le');
  optLe.classList.toggle('disabled', _prlLeBlocked);
  optLe.querySelector('input').disabled = _prlLeBlocked;
  document.getElementById('prl-cert-le-sub').textContent = !domains.length ? ''
    : _cfConfigured ? (zone ? t('proxy.certLEZone', { zone: zone.name }) : t('proxy.certLENoZone'))
    : t('proxy.certLEHttp');
  document.getElementById('prl-cert-add-zone').hidden = !_prlLeBlocked;

  // Editing: offer to switch to an existing certificate.
  if (_editingProxyId) {
    const usePanel = document.getElementById('prl-cert-use-panel');
    usePanel.hidden = !has;
    document.getElementById('prl-cert-use-select').innerHTML = options;
  }

  // Default for a new host: an existing certificate that fits, else a new
  // one from Let's Encrypt, else plain HTTP. A choice the user made sticks
  // unless it is no longer possible.
  if (!_editingProxyId) {
    const cur = prlCertMode();
    const curOk = cur && !(cur === 'existing' && !has) && !(cur === 'letsencrypt' && _prlLeBlocked);
    if (!_prlCertTouched || !curOk) prlSetCertMode(has ? 'existing' : !_prlLeBlocked ? 'letsencrypt' : 'none');
    else prlCertModeChanged();
  }
}

function prlCertModeChanged() {
  const mode = prlCertMode();
  document.getElementById('prl-new-upload').hidden = mode !== 'upload';
  const save = document.getElementById('prl-save');
  if (!_editingProxyId) save.textContent = mode === 'letsencrypt' ? t('proxy.saveAndFetch') : t('proxy.saveHost');
  else save.textContent = t('proxy.save');
  const sum = document.getElementById('prl-cert-summary');
  if (_editingProxyId || !mode) { sum.hidden = true; return; }
  const ref = document.getElementById('prl-cert-existing').value;
  const c = _prlCertMatches.find((x) => x.ref === ref);
  const text = mode === 'existing' ? t('proxy.certSumExisting', { name: c ? c.names[0] : ref })
    : mode === 'letsencrypt' ? t('proxy.certSumLE')
    : mode === 'upload' ? t('proxy.certSumUpload') : t('proxy.certSumNone');
  sum.innerHTML = `${esc(text)} · <button type="button" data-prl-cert-change>${t('proxy.certChange')}</button>`;
  sum.hidden = false;
}

document.querySelectorAll('input[name="prl-cert-mode"]').forEach((r) => r.addEventListener('change', () => { _prlCertTouched = true; prlCertModeChanged(); }));
document.getElementById('prl-cert-existing')?.addEventListener('change', () => { _prlCertTouched = true; prlSetCertMode('existing'); });
document.getElementById('prl-cert-summary')?.addEventListener('click', (e) => { if (e.target.closest('[data-prl-cert-change]')) prlShowTab('cert'); });
document.querySelector('.prl-tab[data-tab="cert"]')?.addEventListener('click', () => prlRefreshCertChoice());
document.getElementById('prl-cert-add-zone')?.addEventListener('click', (e) => {
  e.preventDefault();
  openModal('modal-proxy-settings');
  window.dynDnsLoad?.();
  if (typeof cfZoneFormOpen === 'function') cfZoneFormOpen();
});
document.getElementById('prl-cert-use-btn')?.addEventListener('click', async () => {
  const ref = document.getElementById('prl-cert-use-select').value;
  if (!_editingProxyId || !ref) return;
  try {
    await api('POST', `/api/proxy/rules/${_editingProxyId}/cert/use`, { ref });
    toast(t('proxy.certUsed'));
    document.getElementById('prl-cert-info').textContent = certOptionLabel(_prlCertMatches.find((c) => c.ref === ref) || { names: [ref], notAfter: Date.now() });
    loadProxyRules();
  } catch (e) { toast(e.message, 'error'); }
});

// ═══ Stack suggestions ═════════════════════════════════════════════════════
async function hideStackSuggestion(id) {
  try {
    await api('POST', `/api/stacks/${encodeURIComponent(id)}/suggestion/hide`);
    const st = _stacksData.find((x) => x.id === id);
    if (st) st.suggestionHidden = true;
    renderStackGroups();
    toast(t('suggest.hiddenToast'));
  } catch (e) { toast(e.message, 'error'); }
}

async function showStackSuggestion(id) {
  try {
    await api('POST', `/api/stacks/${encodeURIComponent(id)}/suggestion/show`);
    const st = _stacksData.find((x) => x.id === id);
    if (st) st.suggestionHidden = false;
    renderStackGroups();
    renderStackSuggestionSettings(await api('GET', '/api/settings'));
  } catch (e) { toast(e.message, 'error'); }
}

function _relTime(iso) {
  if (!iso) return '';
  const days = Math.floor((Date.now() - Date.parse(iso)) / 86400e3);
  if (days < 1) return t('suggest.today');
  if (days < 14) return t('suggest.daysAgo', { n: days });
  return t('suggest.weeksAgo', { n: Math.floor(days / 7) });
}

function renderStackSuggestionSettings(s) {
  _showStackSuggestions = s.showStackSuggestions !== false;
  const tg = document.getElementById('s-show-stack-suggestions');
  if (tg) tg.checked = _showStackSuggestions;
  const list = s.hiddenStackSuggestions || [];
  const box = document.getElementById('s-hidden-stacks');
  const count = document.getElementById('s-hidden-stacks-count');
  if (count) count.textContent = t('suggest.count', { n: list.length });
  if (!box) return;
  box.innerHTML = list.length
    ? list.map((h) => `<div class="suggest-row"><div class="main"><div class="s-label">${esc(h.name)}</div><div class="s-sub">${esc((h.services || []).join(', '))}</div></div><span class="s-sub">${esc(_relTime(h.hiddenAt))}</span><button class="btn sm" type="button" onclick="showStackSuggestion('${esc(h.id)}')">${t('suggest.restore')}</button></div>`).join('')
    : `<div class="suggest-empty">${t('suggest.none')}</div>`;
  renderStackGroups();
}

document.getElementById('s-show-stack-suggestions')?.addEventListener('change', async (e) => {
  try {
    await api('POST', '/api/settings', { showStackSuggestions: e.target.checked });
    _showStackSuggestions = e.target.checked;
    renderStackGroups();
  } catch (err) { e.target.checked = !e.target.checked; toast(err.message, 'error'); }
});

// ═══ Connection lost banner ════════════════════════════════════════════════
// common.js api() reports network failures here. The page keeps its last
// values, greyed out, and retries every 5 seconds.
window.hearthConnection = (() => {
  let offline = false;
  let lastOk = Date.now();
  let timer = null;
  let left = 0;
  const el = (id) => document.getElementById(id);

  function render() {
    const banner = el('offline-banner');
    if (!banner) return;
    banner.hidden = !offline;
    document.body.classList.toggle('is-offline', offline);
    if (!offline) return;
    el('offline-text').textContent = t('offline.text', { server: location.hostname, time: _fmtClock(lastOk) });
    el('offline-retry').textContent = left > 0 ? t('offline.retryIn', { n: left }) : t('offline.retrying');
  }
  function schedule() {
    clearInterval(timer);
    left = 5;
    render();
    timer = setInterval(() => {
      left -= 1;
      render();
      if (left <= 0) { clearInterval(timer); probe(); }
    }, 1000);
  }
  async function probe() {
    left = 0; render();
    try {
      const r = await fetch('/api/me', { credentials: 'same-origin', cache: 'no-store' });
      if (r.ok || r.status === 401) { api_ok(); return; }
    } catch (_) { /* still down */ }
    schedule();
  }
  function api_ok() {
    lastOk = Date.now();
    if (!offline) return;
    offline = false;
    clearInterval(timer);
    render();
    // Fill the page again.
    try { loadContainers(); } catch (_) {}
    try { if (document.getElementById('proxy-rules-list')) loadProxyRules(); } catch (_) {}
  }
  function lost() {
    if (offline) return;
    offline = true;
    schedule();
  }
  el('offline-retry-btn')?.addEventListener('click', () => { clearInterval(timer); probe(); });
  return { lost, ok: api_ok, isOffline: () => offline };
})();

startTaskStream();
renderTasksButton();

// ── Übersicht ────────────────────────────────────────────────────────────────
// Kopfzeile mit Zustand, Systemleiste, was Aufmerksamkeit braucht, erreichbare
// Dienste und Systemwerte. Ohne Container zeigt sie "Erster Start".
const _FIRST_APPS = ['Jellyfin', 'Nextcloud', 'Home Assistant', 'Vaultwarden', 'Uptime Kuma', 'AdGuard Home'];

function renderOverviewHead() {
  const sub = document.getElementById('overview-sub');
  if (!sub) return;
  const list = _cdListData || [];
  const sys = _lastMonitor?.system || {};
  const host = sys.hostname || location.hostname;
  const running = list.filter((c) => c.state === 'running').length;
  const parts = [];
  parts.push(sys.uptime ? t('overview.hostUp', { host, v: fmtUptime(sys.uptime) }) : host);
  if (list.length) parts.push(t('overview.active', { n: running, total: list.length }));
  sub.textContent = parts.join(' · ');
}

// VPN clients with no contact for more than 14 days (server caches 5 min).
let _vpnStale = [];
let _vpnStaleAt = 0;
async function loadVpnStale(force) {
  if (!force && Date.now() - _vpnStaleAt < 5 * 60e3) return;
  _vpnStaleAt = Date.now();
  try { _vpnStale = await api('GET', '/api/vpn/stale'); } catch (_) { _vpnStale = []; }
  if (_currentView === 'overview') renderOverview();
}

function _attentionItems() {
  const items = [];
  for (const v of _vpnStale || []) {
    items.push({
      title: t('overview.vpnStale', { name: v.label || v.name }),
      sub: v.handshake ? t('overview.vpnStaleSub', { when: relTime(v.handshake * 1000) })
        : t('overview.vpnStaleNever', { when: v.createdAt ? relTime(Date.parse(v.createdAt)) : '' }),
      warn: true, action: t('vpn.c.open'),
      run: () => { showView('vpn'); openVpnQr(v.name); },
    });
  }
  for (const c of _cdListData || []) {
    if (_updateMap[c.id]?.hasUpdate) {
      items.push({ title: t('overview.updateFor', { name: c.name }), sub: c.image, mono: true,
        action: t('containers.updateNow'), run: () => updateContainer(c.id, c.name) });
    }
    if (c.restartLoop) {
      items.push({ title: t('overview.loopFor', { name: c.name }), sub: restartLoopText(c.restartLoop), warn: true,
        action: t('containers.logs'), run: () => openLogs(c.id, c.name) });
    }
  }
  for (const task of _tasksById.values()) {
    if (task.state === 'failed' && !task.hidden) {
      items.push({ title: taskTitle(task), sub: task.error || '', danger: true,
        action: t('tasks.log'), run: () => openTaskLog(task.id) });
    }
  }
  // Fehler zuerst, dann Neustart-Schleifen, dann Updates
  const rank = (a) => (a.danger ? 0 : a.warn ? 1 : 2);
  return items.sort((a, b) => rank(a) - rank(b));
}

let _overviewShowAll = false;
const OVERVIEW_ATTENTION_MAX = 5;

function renderOverview() {
  renderOverviewHead();
  const body = document.getElementById('overview-body');
  if (!body) return;
  const list = _cdListData;
  if (list == null) { body.innerHTML = hearthLoading(); return; }
  if (!list.length) { body.innerHTML = firstRunHtml(); return; }

  const attAll = _attentionItems();
  const att = _overviewShowAll ? attAll : attAll.slice(0, OVERVIEW_ATTENTION_MAX);
  const attMore = attAll.length - att.length;
  window._overviewActions = att.map((a) => a.run);
  const attHtml = att.length
    ? `<table class="t cards"><tbody>${att.map((a, i) => `
        <tr${a.danger ? ' class="is-failed"' : ''}><th scope="row"><div class="name">
          <span class="status ${a.danger ? 'err' : a.warn ? 'warn' : 'upd'}"><span class="dot"></span></span>
          <div class="name-main"><div class="title">${esc(a.title)}</div>${a.sub ? `<div class="sub${a.mono ? ' mono' : ''}">${esc(a.sub)}</div>` : ''}</div></div></th>
          <td><div class="actions"><button class="btn sm" type="button" onclick="window._overviewActions[${i}]()">${esc(a.action)}</button></div></td></tr>`).join('')}</tbody></table>
      ${attMore > 0 ? `<button class="btn ghost sm overview-more" type="button" onclick="_overviewShowAll=true;renderOverview()">${esc(t('overview.showMore', { n: attMore }))}</button>` : ''}`
    : `<div class="empty">${esc(t('overview.allGood'))}</div>`;

  const reachable = list.filter((c) => c.state === 'running' && getContainerWebUrl(c));
  const reachHtml = reachable.length
    ? `<table class="t cards ov-services"><thead><tr><th scope="col">${esc(t('col.name'))}</th><th scope="col">${esc(t('col.address'))}</th><th scope="col">${esc(t('col.status'))}</th></tr></thead><tbody>
        ${reachable.map((c) => {
          const url = getContainerWebUrl(c);
          return `<tr><th scope="row"><div class="name"><span class="avatar">${esc((c.name[0] || '?').toUpperCase())}</span><span class="title">${esc(c.name)}</span></div></th>
            <td data-label="${esc(t('col.address'))}"><a class="link mono" href="${esc(safeUrl(url))}" target="_blank" rel="noopener">${esc(url.replace(/^https?:\/\//, ''))}</a></td>
            <td data-label="${esc(t('col.status'))}"><span class="status ok"><span class="dot"></span>${esc(t('containers.running'))}</span></td></tr>`;
        }).join('')}</tbody></table>`
    : `<div class="empty">${esc(t('overview.noReachable'))}</div>`;

  const sys = _lastMonitor?.system || {};
  const la = sys.loadavg || [];
  const rows = [
    [t('mon.host'), sys.hostname || '–'],
    [t('overview.address'), location.hostname],
    [t('mon.uptime'), sys.uptime ? fmtUptime(sys.uptime) : '–'],
    [t('overview.load'), la.length ? la.map((v) => fmtNum(v, 2)).join('  ') : '–'],
    [t('mon.docker'), sys.dockerVersion || '–'],
    [t('mon.containers'), sys.running != null ? t('overview.containersRunning', { n: sys.running, total: sys.containers }) : '–'],
  ];
  const sysHtml = `<table class="t"><tbody>${rows.map(([k, v]) => `<tr><th scope="row" class="faint" style="width:40%">${esc(k)}</th><td class="mono">${esc(String(v))}</td></tr>`).join('')}</tbody></table>`;

  body.innerHTML = `
    <section class="page-section">
      <div class="section-head"><h2 class="section-title">${esc(t('overview.attention'))}</h2>${attAll.length ? `<span class="caption">${attAll.length}</span>` : ''}</div>
      ${attHtml}
    </section>
    <div class="overview-cols">
      <section class="page-section">
        <div class="section-head"><h2 class="section-title">${esc(t('overview.reachable'))}</h2><a class="link caption" href="#containers" data-view="containers">${esc(t('overview.allContainers'))}</a></div>
        ${reachHtml}
      </section>
      <section class="page-section">
        <div class="section-head"><h2 class="section-title">${esc(t('mon.system'))}</h2></div>
        ${sysHtml}
      </section>
    </div>`;
}

function firstRunHtml() {
  const host = _lastMonitor?.system?.hostname || location.hostname;
  const step = (n, title, text, label, onclick) => `
    <li class="fr-step"><span class="fr-num">${n}</span><div class="fr-text"><div class="section-title">${esc(title)}</div><p class="muted">${esc(text)}</p></div>
    <button class="btn${n === 1 ? ' primary' : ''}" type="button" onclick="${onclick}">${esc(label)}</button></li>`;
  const apps = _FIRST_APPS.map((name) => STORE_CATALOG.find((a) => a.name === name)).filter(Boolean);
  return `
    <section class="page-section first-run">
      <h2 class="page-title">${esc(t('first.title'))}</h2>
      <p class="muted" style="margin-top:4px">${esc(t('first.sub', { host }))}</p>
      <ol class="fr-steps">
        ${step(1, t('first.s1'), t('first.s1Text'), t('first.s1Btn'), "showView('store')")}
        ${step(2, t('first.s2'), t('first.s2Text'), t('first.s2Btn'), "showView('proxy');setTimeout(()=>document.getElementById('proxy-settings-btn').click(),50)")}
        ${step(3, t('first.s3'), t('first.s3Text'), t('first.s3Btn'), "showView('setup-assistant')")}
      </ol>
    </section>
    <section class="page-section">
      <div class="section-head"><h2 class="section-title">${esc(t('first.popular'))}</h2><a class="link caption" href="#store" data-view="store">${esc(t('first.allApps'))}</a></div>
      <table class="t cards"><tbody>${apps.map((a) => `
        <tr><th scope="row"><div class="name"><span class="avatar">${esc(a.name[0])}</span><div class="name-main"><div class="title">${esc(a.name)}</div><div class="sub">${esc(a.desc)}</div></div></div></th>
        <td><div class="actions"><button class="btn sm" type="button" onclick='storeInstall(${esc(JSON.stringify(a.image))})'>${esc(t('first.install'))}</button></div></td></tr>`).join('')}
      </tbody></table>
    </section>
    <div class="note"><span class="note-text"><strong>${esc(t('first.existingTitle'))}</strong> ${esc(t('first.existingText'))}</span>
      <button class="btn sm" type="button" onclick="document.getElementById('new-container').click();setTimeout(()=>document.querySelector('[data-ctab=compose],[data-tab=compose]')?.click(),50)">${esc(t('first.importCompose'))}</button></div>`;
}

// ── Schnellsuche (Strg K oder /) ─────────────────────────────────────────────
let _qsItems = [];
let _qsSel = 0;

function openQuickSearch() {
  const qs = document.getElementById('qs');
  qs.classList.add('open');
  const input = document.getElementById('qs-input');
  input.value = '';
  renderQuickSearch('');
  setTimeout(() => input.focus(), 10);
  if (!_cdListData) loadContainers();
}
function closeQuickSearch() { document.getElementById('qs').classList.remove('open'); }

function _qsCollect(q) {
  const ql = q.trim().toLowerCase();
  const hit = (...xs) => !ql || xs.some((x) => String(x || '').toLowerCase().includes(ql));
  const out = [];
  const pages = [
    ['overview', t('nav.overview')], ['containers', t('tab.containers')], ['store', t('tab.store')], ['images', t('tab.images')],
    ['proxy', t('proxy.tab')], ['firewall', t('firewall.tab')], ['vpn', 'VPN'], ['dns', t('dns.title')], ['files', t('tab.files')],
    ['setup-assistant', t('setup.tab')], ['settings', t('nav.settings')],
  ];
  for (const c of _cdListData || []) {
    if (!hit(c.name, c.image)) continue;
    out.push({ group: t('tab.containers'), label: c.name, sub: c.image, run: () => { showView('containers'); openContainerDetail(c.id, c.name); } });
    if (ql) {
      out.push({ group: t('search.actions'), label: t('search.restartX', { name: c.name }), run: async () => { try { await api('POST', `/api/containers/${c.id}/restart`); toast(t('toast.restarted', { name: c.name })); loadContainers(); } catch (e) { showDockerError(e.message); } } });
      out.push({ group: t('search.actions'), label: t('search.logsX', { name: c.name }), run: () => openLogs(c.id, c.name) });
    }
  }
  for (const r of window._proxyRulesCache || []) {
    if (!hit(r.domain, r.target)) continue;
    out.push({ group: t('proxy.tab'), label: r.domain, sub: r.target || '', run: () => showView('proxy') });
  }
  if (ql) for (const a of STORE_CATALOG) {
    if (!hit(a.name, a.image)) continue;
    out.push({ group: t('tab.store'), label: a.name, sub: a.image, run: () => storeInstall(a.image) });
  }
  for (const [v, label] of pages) if (hit(label)) out.push({ group: t('search.pages'), label, run: () => showView(v) });
  return out.slice(0, 40);
}

function renderQuickSearch(q) {
  _qsItems = _qsCollect(q);
  _qsSel = 0;
  const box = document.getElementById('qs-list');
  if (!_qsItems.length) { box.innerHTML = `<div class="qs-empty">${esc(t('search.none', { q }))}</div>`; return; }
  let html = '', group = null;
  _qsItems.forEach((it, i) => {
    if (it.group !== group) { group = it.group; html += `<div class="qs-group">${esc(group)}</div>`; }
    html += `<button class="qs-item${i === 0 ? ' sel' : ''}" type="button" role="option" data-qs="${i}">${esc(it.label)}${it.sub ? `<span class="qs-sub">${esc(it.sub)}</span>` : ''}</button>`;
  });
  box.innerHTML = html;
}

function _qsMove(d) {
  if (!_qsItems.length) return;
  _qsSel = (_qsSel + d + _qsItems.length) % _qsItems.length;
  document.querySelectorAll('#qs-list .qs-item').forEach((b, i) => {
    b.classList.toggle('sel', i === _qsSel);
    if (i === _qsSel) b.scrollIntoView({ block: 'nearest' });
  });
}
function _qsRun(i) { const it = _qsItems[i]; if (!it) return; closeQuickSearch(); it.run(); }

document.getElementById('qs-input').addEventListener('input', (e) => renderQuickSearch(e.target.value));
document.getElementById('qs-input').addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown') { e.preventDefault(); _qsMove(1); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); _qsMove(-1); }
  else if (e.key === 'Enter') { e.preventDefault(); _qsRun(_qsSel); }
  else if (e.key === 'Escape') { e.preventDefault(); closeQuickSearch(); }
});
document.getElementById('qs-list').addEventListener('click', (e) => { const b = e.target.closest('[data-qs]'); if (b) _qsRun(Number(b.dataset.qs)); });
document.getElementById('qs').addEventListener('click', (e) => { if (e.target.id === 'qs') closeQuickSearch(); });
document.addEventListener('keydown', (e) => {
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openQuickSearch(); return; }
  if (e.key === '/' && !typing && !document.querySelector('.modal-backdrop.open')) {
    e.preventDefault();
    // Auf der Container-Seite springt "/" ins Suchfeld der Seite.
    if (_currentView === 'containers') document.getElementById('containers-search').focus();
    else openQuickSearch();
  }
});

// ── Konto in der Seitenleiste, Hinweise, Start ───────────────────────────────
api('GET', '/api/me').then((me) => {
  if (!me?.user) return;
  document.getElementById('side-user').textContent = me.user;
  document.getElementById('side-avatar').textContent = me.user[0].toUpperCase();
}).catch(() => {});

// Aufgaben-Knopf: auch das Handy-Symbol und das Ruhe-Symbol mitführen
const _renderTasksButtonBase = renderTasksButton;
renderTasksButton = function () {
  _renderTasksButtonBase();
  const { running, failed } = _taskCounts;
  const idle = document.getElementById('tasks-idle-icon');
  if (idle) idle.hidden = running > 0;
  const mb = document.getElementById('tasks-fail-badge-m');
  if (mb) { mb.hidden = failed === 0; mb.textContent = String(failed); }
  if (_currentView === 'overview' && _cdListData) renderOverview();
};

// Benachrichtigungen: Panel neben der Seitenleiste (PC) oder unter dem Kopf (Handy)
toggleNotifPanel = function () {
  const panel = document.getElementById('notif-panel');
  if (panel.style.display !== 'none') { panel.style.display = 'none'; return; }
  const btn = document.getElementById('btn-bell');
  const desktop = btn.offsetParent && window.innerWidth >= 1024;
  panel.style.top = panel.style.bottom = panel.style.left = panel.style.right = '';
  if (desktop) {
    const r = btn.getBoundingClientRect();
    panel.style.left = (r.right + 12) + 'px';
    panel.style.bottom = Math.max(12, window.innerHeight - r.bottom) + 'px';
  } else {
    panel.style.top = '64px'; panel.style.left = '8px'; panel.style.right = '8px';
  }
  panel.style.display = 'flex';
  closeNotifArchive();
};

if (window.hearthMode) {
  window.hearthMode.mountOrbits();
  document.addEventListener('hearth:lang', () => window.hearthMode.relabel());
}

showView(hashView() || 'overview', { push: false });
