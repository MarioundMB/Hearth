/* Hearth – Handy-Ansicht: Blatt mit allen Werten und Aktionen einer Zeile,
 * Reiter im Netzwerk-Bereich, „Mehr“ als Raster. Aussehen: css/mobile.css.
 *
 * Die Zeilen selbst zeichnen die einzelnen Seiten. Hier kommt nur „⋯“ dazu;
 * die Aktionen im Blatt klicken die echten Knöpfe der Zeile. */
(function () {
  'use strict';

  const phone = matchMedia('(max-width: 1023px)');
  const main = document.getElementById('main');
  const icon = (d) => `<svg class="icon" viewBox="0 0 16 16" aria-hidden="true">${d}</svg>`;
  const DOTS = icon('<circle cx="3.5" cy="8" r="1"/><circle cx="8" cy="8" r="1"/><circle cx="12.5" cy="8" r="1"/>');

  const OPEN = icon('<path d="M6 3.5H3.5v9h9V10M9 3h4v4M13 3L7.5 8.5"/>');

  // ── „⋯“ in jede Zeile mit mehreren Aktionen ──
  function addMore(root) {
    root.querySelectorAll('.t.cards .actions').forEach((box) => {
      if (box.querySelector('.row-more, [data-act=more]') || box.querySelectorAll('.ib').length < 2) return;
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'ib row-more';
      b.innerHTML = DOTS;
      b.title = t('containers.more');
      b.setAttribute('aria-label', t('containers.more'));
      b.setAttribute('aria-haspopup', 'dialog');
      box.appendChild(b);
    });
  }
  let queued = false;
  new MutationObserver(() => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; addMore(main); });
  }).observe(main, { childList: true, subtree: true });
  addMore(main);

  // ── Blatt ──
  const sheet = document.createElement('div');
  sheet.className = 'modal-backdrop';
  sheet.id = 'modal-row';
  sheet.innerHTML = `<div class="modal" role="dialog" aria-modal="true" aria-labelledby="row-title">
    <div class="modal-head"><h3 id="row-title"></h3><button class="iconbtn" type="button" data-row-close><svg class="icon" aria-hidden="true"><use href="#icon-x"/></svg></button></div>
    <div class="modal-body"><dl class="row-kv"></dl><div class="row-acts"></div></div></div>`;
  document.body.appendChild(sheet);
  let opener = null;
  const close = () => { sheet.classList.remove('open'); if (opener?.isConnected) opener.focus({ preventScroll: true }); opener = null; };
  sheet.addEventListener('click', (e) => { if (e.target === sheet || e.target.closest('[data-row-close]')) close(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && sheet.classList.contains('open')) { e.stopPropagation(); close(); } }, true);

  function openRow(row) {
    opener = row.querySelector('.row-more');
    const th = row.querySelector('th');
    sheet.querySelector('#row-title').textContent = (th.querySelector('.title a, .title') || th).textContent.trim();
    sheet.querySelector('[data-row-close]').setAttribute('aria-label', t('misc.close'));

    const kv = sheet.querySelector('.row-kv');
    const acts = sheet.querySelector('.row-acts');
    kv.textContent = '';
    acts.textContent = '';
    const addAct = (el, label) => {
      const isLink = el.tagName === 'A';
      const b = document.createElement(isLink ? 'a' : 'button');
      if (isLink) { b.href = el.href; b.target = '_blank'; b.rel = 'noopener'; } else b.type = 'button';
      if (el.classList.contains('danger')) b.className = 'danger';
      const svg = el.querySelector('svg');
      if (svg) b.appendChild(svg.cloneNode(true)).setAttribute('class', 'icon');
      else if (isLink) b.innerHTML = OPEN;
      b.append(label);
      b.addEventListener('click', () => { close(); if (!isLink) el.click(); });
      acts.appendChild(b);
    };
    row.querySelectorAll('td[data-label]').forEach((td) => {
      if (td.querySelector('.switch')) return;
      const text = td.innerText.trim() || td.textContent.replace(/\s+/g, ' ').trim();
      if (!text) return;
      const line = document.createElement('div');
      line.innerHTML = '<dt></dt><dd></dd>';
      line.firstChild.textContent = td.dataset.label;
      line.lastChild.textContent = text;
      if (td.querySelector('.mono')) line.lastChild.className = 'mono';
      kv.appendChild(line);
      const btn = td.querySelector('button[title]');
      if (btn) addAct(btn, btn.title);
    });
    const link = th.querySelector('a[href^=http]');
    if (link) addAct(link, t('containers.open'));
    row.querySelectorAll('.actions > .ib:not(.row-more)').forEach((b) => addAct(b, b.getAttribute('aria-label') || b.title));
    // Löschen immer zuletzt
    acts.querySelectorAll('.danger').forEach((b) => acts.appendChild(b));
    sheet.classList.add('open');
    sheet.querySelector('[data-row-close]').focus({ preventScroll: true });
  }

  main.addEventListener('click', (e) => {
    const more = e.target.closest('.row-more');
    if (more) { e.preventDefault(); openRow(more.closest('tr')); return; }
    if (!phone.matches || e.target.closest('a, button, input, label, select')) return;
    const row = e.target.closest('.t.cards tbody tr');
    if (row?.querySelector('.row-more')) openRow(row);
  });

  // ── Netzwerk-Reiter ──
  const tabs = document.createElement('nav');
  tabs.className = 'net-tabs';
  tabs.hidden = true;
  main.querySelector('.main-inner').prepend(tabs);
  window.renderNetTabs = function (view, views) {
    tabs.hidden = !views.includes(view);
    if (tabs.hidden) return;
    tabs.setAttribute('aria-label', t('nav.groupNetwork'));
    tabs.innerHTML = views.map((v) => `<a href="#${v}" data-view="${v}"${v === view ? ' aria-current="page"' : ''}>${esc(document.querySelector(`#nav [data-view="${v}"] span`).textContent)}</a>`).join('');
    const on = tabs.querySelector('[aria-current]');
    tabs.scrollLeft = on.offsetLeft - (tabs.clientWidth - on.offsetWidth) / 2;
  };
  document.addEventListener('hearth:lang', () => {
    const cur = tabs.querySelector('[aria-current]');
    if (cur && !tabs.hidden) window.renderNetTabs(cur.dataset.view, [...tabs.children].map((a) => a.dataset.view));
  });

  // ── „Mehr“: Seiten als Raster mit den Icons der Seitenleiste ──
  window.renderMoreList = function (list, current) {
    const tile = (v) => {
      const src = document.querySelector(`#nav [data-view="${v}"]`);
      return `<a class="nav-item${v === current ? ' active' : ''}" href="#${v}" data-view="${v}">${src.querySelector('svg').outerHTML}<span>${esc(src.querySelector('span').textContent)}</span></a>`;
    };
    const group = (key, views) => `<div class="more-label">${esc(t(key))}</div><div class="more-grid">${views.map(tile).join('')}</div>`;
    const row = (label, attrs) => `<button class="nav-item" type="button" ${attrs}>${esc(label)}</button>`;
    list.innerHTML = group('nav.groupApps', ['store', 'images', 'files'])
      + group('nav.groupNetwork', ['proxy', 'firewall', 'vpn', 'dns', 'networks'])
      + group('nav.groupSystem', ['setup-assistant', 'settings'])
      + `<div class="more-rows">${row(t('nav.notifications'), 'onclick="closeModal(\'modal-more\');toggleNotifPanel()"')}
        <a class="nav-item" href="/" target="_blank" rel="noopener">${esc(t('nav.guestView'))}</a>
        ${row(t('nav.logout'), 'onclick="document.getElementById(\'logout\').click()"')}</div>`;
  };
})();
