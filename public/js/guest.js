/* Hearth – Guest View */

// Map Docker container state to a display label and pill class
function stateInfo(state) {
  switch (state) {
    case 'running':    return { label: t('status.running'),    cls: 'running' };
    case 'paused':     return { label: t('status.paused'),     cls: 'paused'  };
    case 'restarting': return { label: t('status.restarting'), cls: 'restarting' };
    case 'created':    return { label: t('status.starting'),   cls: 'starting' };
    case 'dead':       return { label: t('status.error'),      cls: 'error'   };
    default:           return { label: t('status.stopped'),    cls: 'stopped' };
  }
}

function appIcon(app) {
  const ic = app.icon || '';
  const letter = esc((app.name || '?').trim().charAt(0).toUpperCase());
  if (/^https?:\/\//.test(ic) || ic.startsWith('/')) {
    return `<span class="svc-icon"><img src="${esc(ic)}" alt="" onerror="this.parentNode.textContent='${letter}'"></span>`;
  }
  return `<span class="svc-icon">${esc(ic) || letter}</span>`;
}

const ICON_EXTERNAL = '<svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M9 3h4v4M13 3L7 9"/><path d="M11 9.5V12a1 1 0 01-1 1H4a1 1 0 01-1-1V6a1 1 0 011-1h2.5"/></svg>';

function appCard(app) {
  const si        = stateInfo(app.state || (app.running ? 'running' : 'exited'));
  const isRunning = app.running;
  return `
    <a class="svc${isRunning ? '' : ' offline'}" href="${esc(safeUrl(app.url))}" target="_blank" rel="noopener"
       ${!isRunning ? 'tabindex="-1" aria-disabled="true"' : ''}>
      ${appIcon(app)}
      <span class="svc-main">
        <span class="svc-name">${esc(app.name)}</span>
        <span class="svc-state">${esc(isRunning ? (app.description || si.label) : si.label)}</span>
      </span>
      ${isRunning ? ICON_EXTERNAL : ''}
    </a>`;
}

async function load() {
  const grid  = document.getElementById('grid');
  const stats = document.getElementById('stats');
  try {
    const data = await api('GET', '/api/public/apps');
    if (!data.apps.length) {
      grid.innerHTML = `<div class="empty"><strong>${t('guest.empty')}</strong><br>
        <span class="muted">${t('guest.emptyHint')}</span></div>`;
      stats.innerHTML = '';
      return;
    }

    const nameEl = document.getElementById('guest-server-name');
    if (nameEl && data.serverName) nameEl.textContent = data.serverName;

    grid.innerHTML = data.apps.map(appCard).join('');

    // Staggered fade-in
    [...grid.children].forEach((el, i) => {
      el.style.opacity = '0';
      el.style.transform = 'translateY(8px)';
      el.style.transition = 'opacity .35s ease, transform .35s ease';
      setTimeout(() => { el.style.opacity = '1'; el.style.transform = 'none'; }, 40 * i);
    });

    // Count only running ones for the online badge; show total if some are offline
    const running = data.apps.filter(a => a.running).length;
    const total   = data.apps.length;
    const onlineLabel = running === 1
      ? t('guest.onlineSingle')
      : t('guest.online', { n: running });
    stats.innerHTML = `<span class="status ok"><span class="dot"></span>${onlineLabel}</span>` +
      (total > running
        ? `<span class="status off"><span class="dot"></span>${esc(t('guest.offlineCount', { n: total - running }))}</span>`
        : '');

  } catch (e) {
    grid.innerHTML = `<div class="empty"><strong>${t('guest.error')}</strong><br><span class="muted">${esc(e.message)}</span></div>`;
  }
}

document.getElementById('reload').addEventListener('click', (e) => {
  const b = e.currentTarget;
  b.classList.add('spin');
  setTimeout(() => b.classList.remove('spin'), 800);
  load();
});

load();
setInterval(load, 30000);
