/* Hearth – Bewegung: gleitende Pillen, magnetische Knöpfe, Seitenwechsel,
 * Wischen zum Schließen. Aussehen und Zeiten: css/motion.css. */
(function () {
  'use strict';

  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const phone = matchMedia('(max-width: 1023px)');
  const GLIDE = 'cubic-bezier(.3, .9, .25, 1)';
  const SPRING = 'cubic-bezier(.34, 1.56, .64, 1)';
  // Widerstand hinter der Kante: je weiter, desto zäher (höchstens etwa max px)
  const rubber = (d, max = 60) => max * (1 - 1 / (d / max * 0.55 + 1));
  const clamp = (v, m) => Math.max(-m, Math.min(m, v));

  // ── Pille von a nach b: unterwegs wird sie länger und flacher ──
  // a, b: { x, y, w, h }. Läuft noch eine Bewegung, geht es von dort weiter.
  function glide(el, a, b) {
    Object.assign(el.style, { translate: `${b.x}px ${b.y}px`, width: `${b.w}px`, height: `${b.h}px` });
    if (!a || reduce.matches) return;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 1 && Math.abs(a.w - b.w) < 1) return;
    const flat = Math.abs(dx) >= Math.abs(dy);
    const more = Math.min(dist * 0.45, 46);
    const w = (a.w + b.w) / 2 + (flat ? more : 0);
    const h = (a.h + b.h) / 2 + (flat ? -Math.min(6, b.h * 0.16) : Math.min(more, 26));
    const cx = (a.x + a.w / 2 + b.x + b.w / 2) / 2;
    const cy = (a.y + a.h / 2 + b.y + b.h / 2) / 2;
    const frame = (x, y, ww, hh, rest) => ({ translate: `${x}px ${y}px`, width: `${ww}px`, height: `${hh}px`, ...rest });
    el.getAnimations().forEach((n) => n.cancel());
    el.animate([
      frame(a.x, a.y, a.w, a.h, { easing: 'ease-in' }),
      frame(cx - w / 2, cy - h / 2, w, h, { offset: 0.34, easing: GLIDE }),
      frame(b.x, b.y, b.w, b.h),
    ], { duration: 320 + Math.min(dist, 300) * 0.4 });
  }

  // Lage eines Elements, wie man es gerade sieht, bezogen auf box
  function rectIn(el, box) {
    const r = el.getBoundingClientRect();
    const o = box.getBoundingClientRect();
    return { x: r.left - o.left - box.clientLeft + box.scrollLeft, y: r.top - o.top - box.clientTop + box.scrollTop, w: r.width, h: r.height };
  }

  const KINDS = {
    '#mtabs': { on: '.active', rect: (i, box) => { const r = rectIn(i, box); return { x: r.x + r.w / 2 - 29, y: r.y + 7, w: 58, h: 32 }; } },
    '.subtabs': { on: '[aria-current]' },
    '.proxy-subnav': { on: '.active', rect: (i, box) => { const r = rectIn(i, box); return { x: r.x, y: r.y + r.h - 2, w: r.w, h: 2 }; } },
    '.seg': { on: '[aria-pressed="true"], .active' },
  };

  function attachGlide(box, kind) {
    if (box.glideSync) return;
    const pill = document.createElement('span');
    pill.className = 'glide';
    pill.setAttribute('aria-hidden', 'true');
    box.classList.add('has-glide');
    let last = null;
    // Nur bei echter Änderung: Auch ein wirkungsloses classList.remove() meldet
    // der Beobachter unten, und das liefe endlos.
    const show = (v) => { if (pill.classList.contains('on') !== v) pill.classList.toggle('on', v); };
    box.glideSync = () => {
      if (pill.parentNode !== box) box.prepend(pill);
      const item = [...box.children].find((c) => c !== pill && c.matches(kind.on));
      if (!item || !item.offsetWidth) { show(false); last = null; return; }
      if (item === last && !pill.dataset.resize) return;
      const to = (kind.rect || rectIn)(item, box);
      const from = last && last !== item && pill.classList.contains('on') ? rectIn(pill, box) : null;
      delete pill.dataset.resize;
      show(true);
      glide(pill, from, to);
      last = item;
    };
    const again = () => { pill.dataset.resize = '1'; box.glideSync(); };
    new MutationObserver(() => box.glideSync()).observe(box, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'aria-current', 'aria-pressed'] });
    new ResizeObserver(again).observe(box);
    document.addEventListener('hearth:lang', () => requestAnimationFrame(again));
    document.fonts?.ready.then(again);
    box.glideSync();
  }
  function scan(root) {
    for (const [sel, kind] of Object.entries(KINDS)) root.querySelectorAll(sel).forEach((b) => attachGlide(b, kind));
  }
  scan(document);
  let queued = false;
  new MutationObserver(() => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; scan(document); });
  }).observe(document.body, { childList: true, subtree: true });

  // ── Seitenleiste: die Markierung gleitet, ein Schatten folgt der Maus ──
  window.glideMarker = function (marker, item, animate) {
    const nav = marker.parentNode;
    marker.style.transition = 'none';
    marker.style.transform = 'none';
    const to = { x: marker.offsetLeft, y: item.offsetTop, w: marker.offsetWidth, h: item.offsetHeight };
    const from = animate && marker.style.opacity === '1' ? { ...rectIn(marker, nav), x: 0, w: to.w } : null;
    marker.style.opacity = '1';
    glide(marker, from, { ...to, x: 0 });
    marker.style.width = '';
  };
  for (const nav of document.querySelectorAll('#nav, #s-overview')) {
    const ghost = document.createElement('span');
    ghost.className = 'nav-hover';
    ghost.setAttribute('aria-hidden', 'true');
    nav.prepend(ghost);
    nav.classList.add('has-hover');
    const hide = () => { ghost.style.opacity = '0'; };
    nav.addEventListener('pointerover', (e) => {
      if (e.pointerType !== 'mouse' || phone.matches) return;
      const item = e.target.closest('.nav-item, .s-nav-item');
      if (!item) return;
      if (ghost.style.opacity !== '1') ghost.style.transition = 'opacity .18s';
      ghost.style.translate = `0 ${item.offsetTop}px`;
      ghost.style.height = item.offsetHeight + 'px';
      ghost.getBoundingClientRect();
      ghost.style.transition = '';
      ghost.style.opacity = item.classList.contains('active') ? '0' : '1';
    });
    nav.addEventListener('pointerleave', hide);
    nav.addEventListener('click', hide);
  }

  // ── Magnetische Knöpfe (nur mit Maus) ──
  // Der Knopf rückt ein paar Pixel zum Zeiger, ein Licht im Hintergrund folgt
  // ihm. Beim Verlassen federt er zurück.
  const MAGNET = '.btn, .ib, .iconbtn, .fab, .chip, .side-tasks, .side-link, .seg button';
  let mag = null; // { el, x, y }
  let pointer = null;
  let frame = 0;
  function release() {
    if (!mag) return;
    const { el, x, y } = mag;
    mag = null;
    el.classList.remove('mag');
    el.style.translate = '';
    if (!reduce.matches && (x || y)) el.animate([{ translate: `${x}px ${y}px` }, { translate: '0 0' }], { duration: 420, easing: SPRING });
  }
  function pull() {
    frame = 0;
    if (!mag || !pointer) return;
    if (!mag.el.isConnected || mag.el.disabled) return release();
    const r = mag.el.getBoundingClientRect();
    const left = r.left - mag.x;
    const top = r.top - mag.y;
    mag.el.style.setProperty('--mx', `${pointer.x - r.left}px`);
    mag.el.style.setProperty('--my', `${pointer.y - r.top}px`);
    if (reduce.matches) return;
    const tx = clamp((pointer.x - left - r.width / 2) * 0.22, 7);
    const ty = clamp((pointer.y - top - r.height / 2) * 0.28, 5);
    mag.x += (tx - mag.x) * 0.28;
    mag.y += (ty - mag.y) * 0.28;
    mag.el.style.translate = `${mag.x.toFixed(2)}px ${mag.y.toFixed(2)}px`;
    if (Math.abs(tx - mag.x) + Math.abs(ty - mag.y) > 0.1) frame = requestAnimationFrame(pull);
  }
  document.addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'mouse') return;
    const el = e.target.closest?.(MAGNET);
    if (el !== mag?.el) {
      release();
      if (el && !el.disabled) { el.getAnimations().forEach((a) => { if (!(a instanceof CSSAnimation)) a.cancel(); }); el.classList.add('mag'); mag = { el, x: 0, y: 0 }; }
    }
    pointer = { x: e.clientX, y: e.clientY };
    if (mag && !frame) frame = requestAnimationFrame(pull);
  }, { passive: true });
  document.documentElement.addEventListener('pointerleave', release);

  // ── Seitenwechsel ──
  // dir: -1 | 1 = seitlich (Handy, in Richtung des Tabs), 0 = von unten (PC)
  let enterTimer = null;
  const visited = new Set();
  window.animateView = function (view, dir) {
    document.querySelectorAll('.view.enter').forEach((v) => v.classList.remove('enter'));
    if (reduce.matches) return;
    // Je öfter man etwas benutzt, desto weniger bewegt es sich: Die Zeilen
    // erscheinen nur beim ersten Besuch nacheinander, danach gleitet die Seite nur.
    if (!visited.has(view.id)) {
      visited.add(view.id);
      view.classList.add('enter');
      clearTimeout(enterTimer);
      enterTimer = setTimeout(() => view.classList.remove('enter'), 650);
    }
    slide(view, dir);
  };
  function slide(el, dir) {
    if (reduce.matches) return;
    el.animate([{ opacity: 0, translate: dir ? `${dir * 28}px 0` : '0 6px' }, { opacity: 1, translate: '0 0' }], { duration: dir ? 260 : 220, easing: GLIDE });
  }
  window.slideIn = (el, dir) => { if (el && phone.matches) slide(el, dir); };

  // ── Kleine Gesten ──
  const once = (el, cls) => {
    el.classList.remove(cls);
    void el.offsetWidth;
    el.classList.add(cls);
    setTimeout(() => el.classList.remove(cls), 900);
  };
  document.getElementById('mtabs').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) once(b, 'hop'); });
  window.ringBell = () => { once(document.getElementById('btn-bell-m'), 'ring'); once(document.getElementById('notif-badge'), 'pop'); };

  // ── Blatt nach unten wischen (Handy) ──
  let drag = null;
  document.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' || !phone.matches || e.target.closest('button, a, input, select')) return;
    const head = e.target.closest('.modal-backdrop.open:not([data-locked]) > .modal > .modal-head');
    if (!head || !window.dismissDialog) return;
    drag = { sheet: head.parentNode, id: e.pointerId, y: e.clientY, t: e.timeStamp, dy: 0 };
    drag.sheet.style.transition = 'none';
  });
  document.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const d = e.clientY - drag.y;
    drag.dy = d > 0 ? d : -rubber(-d);
    drag.sheet.style.translate = `0 ${drag.dy}px`;
  }, { passive: true });
  const drop = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const { sheet, dy, t } = drag;
    drag = null;
    const fast = dy > 30 && dy / Math.max(1, e.timeStamp - t) > 0.5;
    sheet.style.transition = dy < 0 ? `translate .4s ${SPRING}` : '';
    if (dy < 0) setTimeout(() => { sheet.style.transition = ''; }, 420);
    sheet.getBoundingClientRect();
    if (e.type === 'pointerup' && (dy > 110 || fast)) window.dismissDialog(sheet.parentNode);
    sheet.style.translate = '';
  };
  document.addEventListener('pointerup', drop);
  document.addEventListener('pointercancel', drop);

  // ── Bestätigen und Warten: der Knopf zeigt selbst, was passiert ──
  // Erfolg: Meldet Hearth nach einem Klick „ok“, wird auf genau diesem Knopf ein
  // Haken gezeichnet und er pulsiert einmal. Warten: Ist er nach 120 ms noch
  // gesperrt, dreht sich darauf ein Ring. Beides liegt als Pseudo-Element
  // darüber (css/motion.css), der Inhalt des Knopfs bleibt unberührt.
  let last = null; // { el, at }
  document.addEventListener('click', (e) => {
    const el = e.target.closest?.('.btn, .ib, .iconbtn');
    if (!el || el.closest('.hc-dialog')) return;
    last = { el, at: Date.now() };
    setTimeout(() => {
      if (!el.isConnected || !el.disabled) return;
      el.classList.add('is-busy');
      const mo = new MutationObserver(() => { if (!el.disabled) { mo.disconnect(); el.classList.remove('is-busy'); } });
      mo.observe(el, { attributes: true, attributeFilter: ['disabled'] });
    }, 120);
  }, true);
  document.addEventListener('hearth:toast', (e) => {
    const c = last;
    last = null;
    if (e.detail.type !== 'ok' || !c || Date.now() - c.at > 20000 || !c.el.isConnected || !c.el.offsetWidth || c.el.matches('.danger')) return;
    c.el.classList.remove('is-busy', 'is-done');
    void c.el.offsetWidth;
    c.el.classList.add('is-done');
    setTimeout(() => c.el.classList.remove('is-done'), 1500);
  });

  // ── Dialoge am PC wachsen aus dem Element, das man angeklickt hat ──
  let source = null; // { rect, at }
  document.addEventListener('pointerdown', (e) => {
    const el = e.target.closest?.('tr, .store-card, .stack-store-card, .fm-file-row, .btn, .ib, .iconbtn, .side-tasks');
    source = el && !el.closest('.modal') ? { rect: el.getBoundingClientRect(), at: Date.now() } : null;
  }, true);
  const opened = new WeakSet();
  new MutationObserver((list) => {
    for (const m of list) {
      for (const bd of m.type === 'attributes' ? [m.target] : m.addedNodes) {
        if (bd.nodeType !== 1 || !bd.classList.contains('modal-backdrop')) continue;
        if (!bd.classList.contains('open')) { opened.delete(bd); continue; }
        if (opened.has(bd)) continue;
        opened.add(bd);
        grow(bd.querySelector('.modal'));
      }
    }
  }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
  function grow(modal) {
    const s = source;
    source = null;
    if (!modal || !s || phone.matches || reduce.matches || Date.now() - s.at > 1500) return;
    modal.style.transition = 'none';
    const r = { x: modal.offsetLeft, y: modal.offsetTop, w: modal.offsetWidth, h: modal.offsetHeight };
    if (!r.w || !r.h) { modal.style.transition = ''; return; }
    const dx = s.rect.left + s.rect.width / 2 - (r.x + r.w / 2);
    const dy = s.rect.top + s.rect.height / 2 - (r.y + r.h / 2);
    const sx = Math.max(0.12, Math.min(1.2, s.rect.width / r.w));
    const sy = Math.max(0.06, Math.min(1, s.rect.height / r.h));
    const time = { duration: 340, easing: 'cubic-bezier(.2, .9, .25, 1)' };
    modal.animate([{ translate: `${dx}px ${dy}px`, scale: `${sx} ${sy}` }, { translate: '0 0', scale: '1 1' }], time);
    // Der Inhalt blendet erst ein, wenn die Form fast da ist; gestaucht liest ihn niemand
    for (const c of modal.children) c.animate([{ opacity: 0 }, { opacity: 0, offset: 0.35 }, { opacity: 1 }], time);
    requestAnimationFrame(() => { modal.style.transition = ''; });
  }

  // ── Handy: nach unten ziehen lädt die Seite neu, mit Widerstand ──
  const ptr = document.createElement('div');
  ptr.className = 'ptr';
  ptr.setAttribute('aria-hidden', 'true');
  ptr.innerHTML = '<svg viewBox="0 0 24 24"><path d="M12 2.5c.6 3.4 5.5 5.6 5.5 11a5.5 5.5 0 0 1-11 0c0-2.1 1-3.6 2.1-4.9.3 1.6 1 2.4 1.9 2.8C10.3 8.2 10.7 5 12 2.5z"/></svg>';
  document.body.appendChild(ptr);
  const inner = document.querySelector('.main-inner');
  const LIMIT = 52;
  let pullDown = null; // { y, x, d }
  let loading = false;
  const settle = () => {
    inner.style.transition = `translate .38s ${SPRING}`;
    inner.style.translate = '';
    ptr.classList.remove('on', 'ready', 'run');
    setTimeout(() => { inner.style.transition = ''; }, 400);
  };
  document.getElementById('main').addEventListener('touchstart', (e) => {
    pullDown = null;
    if (!phone.matches || loading || scrollY > 0 || e.touches.length !== 1 || document.querySelector('.modal-backdrop.open, .qs-backdrop.open')) return;
    if (e.target.closest('input, textarea, select, .modal-backdrop, #view-theme-editor')) return;
    for (let n = e.target; n && n !== e.currentTarget; n = n.parentElement) if (n.scrollTop > 0) return;
    pullDown = { y: e.touches[0].clientY, x: e.touches[0].clientX, d: 0, on: false };
  }, { passive: true });
  document.addEventListener('touchmove', (e) => {
    if (!pullDown) return;
    const dy = e.touches[0].clientY - pullDown.y;
    const dx = Math.abs(e.touches[0].clientX - pullDown.x);
    if (!pullDown.on) {
      if (dy < 8 && dx < 8) return;
      if (dy <= dx || dy < 0 || scrollY > 0) { pullDown = null; return; }
      pullDown.on = true;
    }
    pullDown.d = dy > 0 ? rubber(dy, 130) : 0;
    if (!reduce.matches) inner.style.translate = `0 ${pullDown.d}px`;
    ptr.style.setProperty('--p', Math.min(1, pullDown.d / LIMIT));
    ptr.classList.add('on');
    ptr.classList.toggle('ready', pullDown.d >= LIMIT);
  }, { passive: true });
  const letGo = async (e) => {
    const p = pullDown;
    pullDown = null;
    if (!p?.on) return;
    if (e.type !== 'touchend' || p.d < LIMIT) return settle();
    loading = true;
    ptr.classList.add('run');
    inner.style.transition = `translate .3s ${GLIDE}`;
    if (!reduce.matches) inner.style.translate = '0 48px';
    // Kurz sichtbar halten, sonst merkt man nicht, dass etwas passiert ist
    await Promise.all([Promise.resolve(window.reloadView?.()).catch(() => {}), new Promise((r) => setTimeout(r, 500))]);
    loading = false;
    settle();
  };
  document.addEventListener('touchend', letGo);
  document.addEventListener('touchcancel', letGo);
})();
