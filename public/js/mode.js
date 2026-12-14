/* Hearth – Hell/Dunkel
   Wahl: Hell, Dunkel oder Wie das System. Am Konto gespeichert (POST
   /api/me/mode), die Admin-Seite bekommt sie vom Server als data-mode-pref
   auf <html> mit; localStorage "hearth-mode" merkt sie für Seiten ohne
   Anmeldung (Login, Gäste-Ansicht). Gesetzt wird immer data-mode auf <html>.

   Orbit-Knopf (aus Treppennetz, docs/DESIGN.md › Dark Mode): kleiner Himmel,
   unten eine Weltkugel, auf einem Kreis um ihren Mittelpunkt abwechselnd
   Sonne, Mond, Sonne, Mond. Dreht immer nur nach links: Klick −90°, Hover
   (nur Maus) −40° vorab. Ändert sich der Modus von außen (System, anderes
   Gerät), dreht er ebenfalls eine Vierteldrehung weiter. Reduzierte
   Bewegung: kein Drehen, nur Umschalten. */
(function (root) {
  'use strict';

  var KEY = 'hearth-mode';
  // Inline in jedem <head> vor dem CSS (test/pages.test.js prüft das).
  var MODE_INIT = "(function(){var d=document.documentElement;try{var p=d.getAttribute('data-mode-pref')||localStorage.getItem('hearth-mode');if(p!=='light'&&p!=='dark')p=matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light';d.setAttribute('data-mode',p)}catch(e){d.setAttribute('data-mode','dark')}})();";

  if (typeof module !== 'undefined' && module.exports) { module.exports = { MODE_INIT: MODE_INIT }; return; }

  var doc = document.documentElement;
  var mq = window.matchMedia ? matchMedia('(prefers-color-scheme: dark)') : null;
  var reduce = window.matchMedia ? matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };

  function valid(p) { return p === 'light' || p === 'dark' || p === 'system'; }
  function stored() { try { var p = localStorage.getItem(KEY); return valid(p) ? p : null; } catch (e) { return null; } }
  function system() { return mq && mq.matches ? 'dark' : 'light'; }

  var pref = doc.getAttribute('data-mode-pref');
  if (!valid(pref)) pref = stored() || 'system';
  try { localStorage.setItem(KEY, pref); } catch (e) { /* privater Modus */ }

  function resolve(p) { return p === 'light' || p === 'dark' ? p : system(); }
  function current() { return doc.getAttribute('data-mode') === 'light' ? 'light' : 'dark'; }

  function apply(fade) {
    var next = resolve(pref);
    if (next === current()) return;
    if (fade && document.body && !reduce.matches) {
      document.body.classList.add('mode-fade');
      clearTimeout(apply._t);
      apply._t = setTimeout(function () { document.body.classList.remove('mode-fade'); }, 400);
    }
    doc.setAttribute('data-mode', next);
  }

  // save: am Konto speichern (nur angemeldet; die Seite sagt es mit data-mode-pref)
  function set(p, opts) {
    if (!valid(p)) return;
    pref = p;
    try { localStorage.setItem(KEY, p); } catch (e) { /* egal */ }
    apply(true);
    if ((!opts || opts.save !== false) && doc.hasAttribute('data-mode-pref')) {
      doc.setAttribute('data-mode-pref', p);
      fetch('/api/me/mode', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mode: p }), credentials: 'same-origin' })
        .catch(function () { /* offline: bleibt lokal */ });
    }
    emit();
  }

  var listeners = [];
  function emit() { listeners.forEach(function (fn) { try { fn(current(), pref); } catch (e) { /* weiter */ } }); }

  if (mq) {
    var onSys = function () { if (pref === 'system') { apply(true); emit(); } };
    if (mq.addEventListener) mq.addEventListener('change', onSys); else if (mq.addListener) mq.addListener(onSys);
  }
  // Anderer Tab hat die Wahl geändert
  window.addEventListener('storage', function (e) {
    if (e.key === KEY && valid(e.newValue) && e.newValue !== pref) { pref = e.newValue; apply(true); emit(); }
  });
  // data-mode von außen geändert (anderer Knopf)
  new MutationObserver(function () { emit(); }).observe(doc, { attributes: true, attributeFilter: ['data-mode'] });

  // ── Orbit-Knopf ──────────────────────────────────────────────────────
  var MOON = '<span class="moon"><span class="crater" style="left:4px;top:3px;width:4px;height:4px"></span><span class="crater" style="left:8px;top:8px;width:3px;height:3px"></span></span>';
  var SKY = '<span class="sky" aria-hidden="true"><span class="night"></span>' +
    '<span class="star" style="left:9px;top:10px"></span><span class="star" style="left:30px;top:7px;animation-delay:.6s"></span>' +
    '<span class="star" style="left:33px;top:21px;animation-delay:1.1s"></span><span class="star" style="left:14px;top:24px;animation-delay:1.7s"></span>' +
    '<span class="orbit"><span class="slot" style="transform:rotate(0deg)"><span class="sun"></span></span>' +
    '<span class="slot" style="transform:rotate(90deg)">' + MOON + '</span>' +
    '<span class="slot" style="transform:rotate(180deg)"><span class="sun"></span></span>' +
    '<span class="slot" style="transform:rotate(270deg)">' + MOON + '</span></span>' +
    '<span class="globe"></span></span>';

  function label(dark) {
    var t = root.t;
    var key = dark ? 'mode.toLight' : 'mode.toDark';
    var txt = typeof t === 'function' ? t(key) : key;
    return txt && txt !== key ? txt : (dark ? 'Helles Design' : 'Dunkles Design');
  }

  function mountOrbit(btn) {
    if (btn._orbit) return;
    var size = Number(btn.getAttribute('data-size')) || 44;
    btn.type = 'button';
    btn.classList.add('orbit-btn');
    btn.style.setProperty('--s', String(size / 44));
    btn.innerHTML = SKY;
    var orbit = btn.querySelector('.orbit');
    var globe = btn.querySelector('.globe');
    var dark = current() === 'dark';
    var turns = dark ? 1 : 0;           // gerade = Sonne oben, ungerade = Mond oben
    var hover = false, justClicked = false;

    function render() {
      var a = -90 * turns - (hover && !justClicked ? 40 : 0);
      orbit.style.transform = 'rotate(' + a + 'deg)';
      globe.style.transform = 'rotate(' + (a * 0.75) + 'deg)';
      btn.classList.toggle('dark', dark);
      var l = label(dark);
      btn.setAttribute('aria-label', l);
      btn.title = l;
    }
    function sync() {
      dark = current() === 'dark';
      // jede Änderung dreht genau eine Vierteldrehung weiter nach links
      if ((turns % 2 === 1) !== dark) turns += 1;
      render();
    }
    btn.addEventListener('click', function () {
      justClicked = true;
      set(current() === 'dark' ? 'light' : 'dark');
    });
    btn.addEventListener('pointerenter', function (e) {
      if (e.pointerType === 'mouse' && !reduce.matches) { hover = true; render(); }
    });
    btn.addEventListener('pointerleave', function () { hover = false; justClicked = false; render(); });
    listeners.push(sync);
    render();
    // erst nach dem ersten Bild animieren (kein Drehen beim Laden)
    requestAnimationFrame(function () { requestAnimationFrame(function () { btn.classList.add('ready'); }); });
    btn._orbit = { refresh: render };
  }

  function mountAll(scope) {
    (scope || document).querySelectorAll('[data-orbit]').forEach(mountOrbit);
  }

  root.hearthMode = {
    pref: function () { return pref; },
    current: current,
    set: set,
    onChange: function (fn) { listeners.push(fn); },
    mountOrbits: mountAll,
    // Beschriftungen nach Sprachwechsel neu setzen
    relabel: function () { document.querySelectorAll('[data-orbit]').forEach(function (b) { if (b._orbit) b._orbit.refresh(); }); },
  };

  // Browserleiste (theme-color): Die zwei <meta> im <head> folgen dem System.
  // Hat jemand Hell/Dunkel fest gewählt, oder färbt ein eigenes Theme den
  // Grund anders, gilt die --bg des angezeigten Modus für beide.
  function syncThemeColor() {
    var metas = document.querySelectorAll('meta[name="theme-color"]');
    if (!metas.length) return;
    var bg = getComputedStyle(doc).getPropertyValue('--bg').trim();
    if (!bg) return;
    var mode = current();
    metas.forEach(function (m) {
      if (!m.hasAttribute('data-default')) m.setAttribute('data-default', m.getAttribute('content') || '');
      var media = m.getAttribute('media') || '';
      var forMode = media.indexOf('light') >= 0 ? 'light' : media.indexOf('dark') >= 0 ? 'dark' : mode;
      m.setAttribute('content', pref === 'system' && forMode !== mode ? m.getAttribute('data-default') : bg);
    });
  }
  listeners.push(syncThemeColor);

  apply(false);
  if (document.readyState === 'complete') syncThemeColor();
  else window.addEventListener('load', syncThemeColor);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { mountAll(); });
  else mountAll();
})(typeof window !== 'undefined' ? window : this);
