/* Hearth – nächster freier Port
   Suchfeld im Kopf der Container-Seite: Startport eingeben (leer = 8080),
   Enter oder Pfeil. Das Ergebnis steht in einem kleinen Feld darunter mit
   „Kopieren“, „Neuer Container damit“ und „Nächster“. Der Server zählt Ports
   von Containern (auch gestoppten), von Hearth selbst und alles, worauf auf
   dem Host schon etwas hört (GET /api/ports/next-free). */
(function () {
  'use strict';

  var form = document.getElementById('portfind');
  if (!form) return;
  var input = document.getElementById('portfind-from');
  var pop = document.getElementById('portfind-pop');
  var last = null;
  var busy = false;

  function close() { pop.hidden = true; form.classList.remove('open'); }
  function show(html) { pop.innerHTML = html; pop.hidden = false; form.classList.add('open'); }

  function reason(s) {
    if (s.by === 'hearth') return s.name;
    if (s.by === 'system') return t('ports.bySystem');
    return s.name + (s.running ? '' : ' · ' + t('ports.stopped'));
  }

  function render(r) {
    last = r;
    if (r.port == null) {
      show('<div class="portfind-none">' + esc(t('ports.none', { from: r.from })) + '</div>');
      return;
    }
    var skipped = r.skipped || [];
    var list = skipped.slice(0, 4).map(function (s) {
      return '<li><span class="mono">' + s.port + '</span><span class="portfind-by">' + esc(reason(s)) + '</span></li>';
    }).join('');
    var more = (r.skippedCount || 0) - Math.min(4, skipped.length);
    show(
      '<div class="portfind-res">' +
        '<span class="portfind-port mono">' + r.port + '</span>' +
        '<span class="status ok portfind-free"><span class="dot" aria-hidden="true"></span>' + esc(t('ports.free')) + '</span>' +
      '</div>' +
      '<div class="caption">' + esc(r.port === r.from ? t('ports.fromFree', { from: r.from }) : t('ports.fromTaken', { from: r.from, n: r.skippedCount })) + '</div>' +
      (list ? '<ul class="portfind-skip">' + list + (more > 0 ? '<li class="caption">' + esc(t('ports.more', { n: more })) + '</li>' : '') + '</ul>' : '') +
      (r.docker === false ? '<div class="caption portfind-warn">' + esc(t('ports.noDocker')) + '</div>' : '') +
      '<div class="portfind-acts">' +
        '<button class="btn sm" type="button" data-pf="copy">' + esc(t('ports.copy')) + '</button>' +
        '<button class="btn sm" type="button" data-pf="next">' + esc(t('ports.next')) + '</button>' +
        '<button class="btn sm primary" type="button" data-pf="new">' + esc(t('ports.newWith')) + '</button>' +
      '</div>'
    );
  }

  async function find(from) {
    if (busy) return;
    var raw = from != null ? String(from) : input.value.trim();
    if (raw && (!/^\d{1,5}$/.test(raw) || +raw < 1 || +raw > 65535)) {
      show('<div class="portfind-none">' + esc(t('ports.invalid')) + '</div>');
      return;
    }
    busy = true;
    form.classList.add('busy');
    try {
      render(await api('GET', '/api/ports/next-free' + (raw ? '?from=' + raw : '')));
    } catch (e) {
      show('<div class="portfind-none">' + esc(e.message) + '</div>');
    } finally {
      busy = false;
      form.classList.remove('busy');
    }
  }

  function copy(text) {
    var done = function () { toast(t('ports.copied', { port: text })); };
    var fallback = function () {
      var ta = document.createElement('textarea');
      ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) { /* alt */ }
      ta.remove();
      if (ok) done(); else toast(t('ports.copyFailed'), 'error');
    };
    if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(text).then(done, fallback);
    else fallback();
  }

  form.addEventListener('submit', function (e) { e.preventDefault(); find(); });
  input.addEventListener('input', function () {
    input.value = input.value.replace(/\D/g, '').slice(0, 5);
    if (!pop.hidden) close();
  });
  input.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !pop.hidden) { e.stopPropagation(); close(); } });

  pop.addEventListener('click', function (e) {
    var b = e.target.closest('[data-pf]');
    if (!b || !last || last.port == null) return;
    var act = b.getAttribute('data-pf');
    if (act === 'copy') copy(String(last.port));
    else if (act === 'next') { input.value = String(last.port + 1); find(last.port + 1); }
    else if (act === 'new') {
      var port = last.port;
      close();
      document.getElementById('new-container').click();
      var row = document.querySelector('#c-ports [data-k="host"]');
      if (row) row.value = String(port);
    }
  });

  document.addEventListener('click', function (e) { if (!pop.hidden && !form.contains(e.target)) close(); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !pop.hidden) close(); });
})();
