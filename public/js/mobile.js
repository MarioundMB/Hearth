/* Hearth – Handy-Ansicht: Blatt mit allen Werten und Aktionen einer Zeile,
 * Reiter für die Seiten eines Tabs, Zurück-Geste. Aussehen: css/mobile.css.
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

  // ── Reiter oben: die Seiten des aktiven Tabs ──
  const tabs = document.createElement('nav');
  tabs.className = 'subtabs';
  tabs.hidden = true;
  main.querySelector('.main-inner').prepend(tabs);
  let shown = null;
  window.renderSubtabs = function (view, views, tab) {
    shown = [view, views, tab];
    tabs.hidden = !views;
    if (!views) return;
    // Der Community-Hub gehört zum App-Store
    const active = view === 'community' ? 'store' : view;
    tabs.setAttribute('aria-label', document.querySelector(`#mtabs [data-mtab="${tab}"] span`).textContent);
    // Nur neu zeichnen, wenn andere Reiter kommen: sonst kann die Pille nicht gleiten
    const key = `${tab}|${document.documentElement.lang}`;
    if (tabs.dataset.key === key) {
      tabs.querySelectorAll('a').forEach((a) => { if (a.dataset.view === active) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
    } else tabs.innerHTML = views.map((v) => `<a href="#${v}" data-view="${v}"${v === active ? ' aria-current="page"' : ''}>${esc(document.querySelector(`#nav [data-view="${v}"] span`).textContent)}</a>`).join('');
    tabs.dataset.key = key;
    const on = tabs.querySelector('[aria-current]');
    if (on) tabs.scrollTo({ left: on.offsetLeft - (tabs.clientWidth - on.offsetWidth) / 2, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  };
  document.addEventListener('hearth:lang', () => { if (shown) window.renderSubtabs(...shown); });

  // ── Zurück: alte Scrollposition, sobald die Seite lang genug geladen ist ──
  window.restoreScroll = function (view, y) {
    if (!y || !phone.matches) return;
    const end = Date.now() + 1500;
    let stop = false;
    addEventListener('touchstart', () => { stop = true; }, { once: true, passive: true });
    (function step() {
      if (stop || !document.getElementById('view-' + view).classList.contains('active')) return;
      const ready = document.documentElement.scrollHeight - innerHeight >= y;
      if (ready || Date.now() > end) { requestAnimationFrame(() => scrollTo(0, y)); return; }
      setTimeout(step, 60);
    })();
  };

  // Den Dialog so schließen, wie es sein eigener Knopf tut
  window.dismissDialog = function (el) {
    if (el.hasAttribute('data-locked')) return;
    if (el.id === 'qs') return closeQuickSearch();
    const btn = el.querySelector('[data-row-close], [data-hc=cancel], [data-close]');
    if (btn && !btn.disabled) btn.click(); else if (!btn) el.classList.remove('open');
  };

  // ── Zurück-Geste schließt den obersten Dialog statt die Seite zu wechseln ──
  // (Chrome auf Android; andere Browser kennen CloseWatcher noch nicht)
  if ('CloseWatcher' in window) {
    const watchers = new Map();
    const sync = () => {
      const open = new Set(phone.matches ? document.querySelectorAll('.modal-backdrop.open:not([data-locked]), .qs-backdrop.open') : []);
      for (const [el, w] of watchers) if (!open.has(el)) { watchers.delete(el); w.destroy(); }
      for (const el of open) {
        if (watchers.has(el)) continue;
        const w = new CloseWatcher();
        watchers.set(el, w);
        w.onclose = () => { watchers.delete(el); if (el.isConnected && el.classList.contains('open')) window.dismissDialog(el); };
      }
    };
    new MutationObserver(sync).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
  }
})();
