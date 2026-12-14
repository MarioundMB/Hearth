/* Hearth – Partitionsmanager (Einstellungen › Speicher)
   Zeigt jedes Laufwerk mit Balken (Partitionen und freier Platz) und einer
   Zeile je Partition. Aktionen: Partitionstabelle, Partition anlegen,
   formatieren, löschen, einhängen, aushängen, beim Start einhängen.
   Der Server prüft alles noch einmal (Systemplatte, in Benutzung, fstab);
   hier blenden wir nur aus, was ohnehin abgelehnt würde. */
(function () {
  'use strict';

  var root = null;
  var state = { disks: [], mkfs: [], available: true, error: '', busy: null };
  var FS_LABEL = { ext4: 16, xfs: 12, btrfs: 32, exfat: 15, vfat: 11, ntfs: 32 };
  var FS_NAME = { ext4: 'ext4', xfs: 'XFS', btrfs: 'Btrfs', exfat: 'exFAT', vfat: 'FAT32', ntfs: 'NTFS' };
  var KIND_KEY = { nvme: 'pm.kind.nvme', ssd: 'pm.kind.ssd', hdd: 'pm.kind.hdd', usb: 'pm.kind.usb', loop: 'pm.kind.loop', other: 'pm.kind.other' };

  function size(n) { return fmtBytes(n); }
  function tableName(tb) { return tb === 'gpt' ? 'GPT' : tb === 'dos' ? 'MBR' : t('pm.noTable'); }
  function useText(u) { return t('pm.use.' + u); }
  function fsPretty(fs) { return FS_NAME[fs] || fs || ''; }

  // ── Laden ────────────────────────────────────────────────────────────────
  window.loadDiskManager = async function () {
    root = document.getElementById('pm-root');
    if (!root) return;
    if (!root.children.length) root.innerHTML = '<div class="hearth-loading"></div>';
    try {
      var r = await api('GET', '/api/disks');
      state.available = r.available; state.error = r.error || ''; state.busy = r.busy;
      state.disks = r.disks || []; state.mkfs = r.mkfs || [];
    } catch (e) {
      state.available = false; state.error = e.message;
    }
    render();
  };

  // ── Darstellung ──────────────────────────────────────────────────────────
  function bar(d) {
    var total = d.segments.reduce(function (s, x) { return s + x.size; }, 0) || d.size || 1;
    return '<div class="pm-bar" aria-hidden="true">' + d.segments.map(function (s, i) {
      var w = Math.max(1.5, (s.size / total) * 100);
      var cls = s.kind === 'free' ? 'free' : (s.system ? 'sys' : s.mountpoints.length ? 'mounted' : s.fstype ? 'fs' : 'raw');
      var tip = s.kind === 'free' ? t('pm.free') + ' · ' + size(s.size) : s.name + (s.label ? ' · ' + s.label : '') + ' · ' + size(s.size);
      return '<span class="pm-seg ' + cls + '" style="flex-grow:' + w.toFixed(2) + '" title="' + esc(tip) + '" data-pm-jump="' + d.name + ':' + i + '"></span>';
    }).join('') + '</div>';
  }

  function usage(p) {
    if (!p.fssize || p.fsused == null) return '';
    var pct = Math.min(100, Math.round((p.fsused / p.fssize) * 100));
    return '<div class="pm-use" title="' + esc(t('pm.usedOf', { used: size(p.fsused), total: size(p.fssize) })) + '">' +
      '<span class="pm-use-bar"><span style="width:' + pct + '%"' + (pct >= 90 ? ' class="hi"' : '') + '></span></span>' +
      '<span class="caption">' + esc(t('pm.usedPct', { pct: pct })) + '</span></div>';
  }

  function partRow(d, p, i) {
    var facts = [p.fstype ? fsPretty(p.fstype) : t('pm.noFs'), size(p.size)];
    if (p.label) facts.unshift(p.label);
    var status;
    if (p.system) status = '<span class="badge">' + esc(t('pm.system')) + '</span>';
    else if (p.mountpoints.length) status = '<span class="status ok"><span class="dot" aria-hidden="true"></span><span class="mono">' + esc(p.mountpoints[0]) + '</span></span>';
    else if (p.use) status = '<span class="badge">' + esc(useText(p.use)) + '</span>';
    else status = '<span class="caption">' + esc(t('pm.notMounted')) + '</span>';
    if (p.fstab === 'other') status += ' <span class="badge" title="' + esc(t('pm.fstabOtherHint')) + '">fstab</span>';

    var acts = '';
    if (!d.system && !p.system && !d.readOnly) {
      if (p.mountpoints.length) {
        acts += '<label class="pm-auto" title="' + esc(t('pm.autoHint')) + '">' +
          '<span class="switch"><input type="checkbox" data-pm-auto="' + esc(p.name) + '"' + (p.fstab === 'hearth' ? ' checked' : '') + (p.fstab === 'other' ? ' disabled' : '') + '><span></span></span>' +
          '<span class="caption">' + esc(t('pm.auto')) + '</span></label>';
        acts += '<button class="btn sm" type="button" data-pm="unmount" data-part="' + esc(p.name) + '">' + esc(t('pm.unmount')) + '</button>';
      } else if (!p.use) {
        if (p.mountable) acts += '<button class="btn sm" type="button" data-pm="mount" data-part="' + esc(p.name) + '">' + esc(t('pm.mount')) + '</button>';
        if (p.fstab !== 'other') {
          acts += '<button class="btn sm" type="button" data-pm="format" data-part="' + esc(p.name) + '">' + esc(t('pm.format')) + '</button>';
          if (!p.whole) acts += '<button class="btn sm ghost danger" type="button" data-pm="delete" data-part="' + esc(p.name) + '">' + esc(t('pm.delete')) + '</button>';
        }
      }
    }
    return '<div class="pm-row" id="pm-' + esc(d.name) + '-' + i + '">' +
      '<span class="pm-swatch ' + (p.system ? 'sys' : p.mountpoints.length ? 'mounted' : p.fstype ? 'fs' : 'raw') + '" aria-hidden="true"></span>' +
      '<div class="pm-main"><div class="pm-name"><span class="mono">' + esc(p.name) + '</span>' + (p.whole ? ' <span class="caption">' + esc(t('pm.whole')) + '</span>' : '') + '</div>' +
        '<div class="caption">' + esc(facts.join(' · ')) + '</div>' + usage(p) + '</div>' +
      '<div class="pm-state">' + status + '</div>' +
      (acts ? '<div class="pm-acts">' + acts + '</div>' : '') +
    '</div>';
  }

  function freeRow(d, s, i) {
    return '<div class="pm-row pm-free-row" id="pm-' + esc(d.name) + '-' + i + '">' +
      '<span class="pm-swatch free" aria-hidden="true"></span>' +
      '<div class="pm-main"><div class="pm-name">' + esc(t('pm.free')) + '</div><div class="caption">' + esc(size(s.size)) + '</div></div>' +
      '<div class="pm-state"></div>' +
      (d.canCreate ? '<div class="pm-acts"><button class="btn sm primary" type="button" data-pm="create" data-disk="' + esc(d.name) + '" data-start="' + s.startSector + '">' + esc(t('pm.create')) + '</button></div>' : '') +
    '</div>';
  }

  function diskCard(d) {
    var meta = [d.path, size(d.size), t(KIND_KEY[d.kind] || 'pm.kind.other'), tableName(d.table)];
    var badges = '';
    if (d.system) badges += '<span class="badge" title="' + esc(t('pm.systemHint', { mounts: d.systemWhy.join(', ') })) + '">' + ico('lock', 'icon icon-sm') + ' ' + esc(t('pm.systemDisk')) + '</span>';
    if (d.removable) badges += '<span class="badge">' + esc(t('pm.removable')) + '</span>';
    var rows = d.segments.map(function (s, i) { return s.kind === 'free' ? freeRow(d, s, i) : partRow(d, s, i); }).join('');
    // Logische MBR-Partitionen stehen nicht im Balken, aber in der Liste
    if (!d.segments.length && d.parts.length) rows = d.parts.map(function (p, i) { return partRow(d, p, i); }).join('');
    var empty = !d.segments.length && !d.parts.length;
    var headAct = d.canNewTable
      ? '<button class="btn sm" type="button" data-pm="table" data-disk="' + esc(d.name) + '">' + esc(t(d.table ? 'pm.newTable' : 'pm.makeTable')) + '</button>'
      : '';
    return '<section class="s-group pm-disk">' +
      '<div class="pm-head">' +
        '<span class="s-icon">' + ico('hdd', 'icon icon-md') + '</span>' +
        '<div class="pm-title"><div class="s-label">' + esc(d.model || d.name) + '</div><div class="caption mono">' + esc(meta.join(' · ')) + '</div></div>' +
        '<div class="pm-badges">' + badges + headAct + '</div>' +
      '</div>' +
      (d.segments.length ? bar(d) : '') +
      (d.system ? '<p class="caption pm-sysnote">' + esc(t('pm.systemNote')) + '</p>' : '') +
      (empty ? '<p class="caption pm-empty">' + esc(t('pm.emptyDisk')) + '</p>' : '') +
      '<div class="pm-rows">' + rows + '</div>' +
    '</section>';
  }

  function render() {
    if (!root) return;
    var head = '<div class="nf-h pm-h"><h3>' + esc(t('pm.title')) + '</h3><span class="caption">' + esc(t('pm.sub')) + '</span>' +
      '<button class="iconbtn" type="button" data-pm="reload" aria-label="' + esc(t('nav.refresh')) + '" title="' + esc(t('nav.refresh')) + '">' +
      '<svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M13 8a5 5 0 11-1.5-3.6M13 2.5v3h-3"/></svg></button></div>';
    var body;
    if (!state.available) body = '<div class="note warn"><span class="note-text">' + esc(t('pm.unavailable')) + (state.error ? ' (' + esc(state.error) + ')' : '') + '</span></div>';
    else if (!state.disks.length) body = '<div class="s-group"><p class="caption pm-empty">' + esc(t('pm.none')) + '</p></div>';
    else body = (state.busy ? '<div class="note"><span class="note-text">' + esc(t('pm.busy', { what: state.busy })) + '</span></div>' : '') + state.disks.map(diskCard).join('');
    root.innerHTML = head + body + '<div class="nf-h"><h3>' + esc(t('pm.raid')) + '</h3></div>';
  }

  // ── Dialoge ──────────────────────────────────────────────────────────────
  function dialog(opts) {
    return new Promise(function (resolve) {
      var prev = document.activeElement;
      var bd = document.createElement('div');
      bd.className = 'modal-backdrop open';
      bd.innerHTML = '<form class="modal pm-dialog" role="dialog" aria-modal="true" aria-labelledby="pm-dlg-title" novalidate>' +
        '<div class="modal-head"><h3 id="pm-dlg-title">' + esc(opts.title) + '</h3><button class="iconbtn" type="button" data-x aria-label="' + esc(t('misc.close')) + '">' + ico('x') + '</button></div>' +
        '<div class="modal-body">' + opts.body + '<p class="pm-err" role="alert" hidden></p></div>' +
        '<div class="modal-foot"><button class="btn" type="button" data-x>' + esc(t('modal.cancel')) + '</button>' +
        '<button class="btn ' + (opts.danger ? 'danger solid' : 'primary') + '" type="submit">' + esc(opts.ok) + '</button></div></form>';
      var form = bd.querySelector('form');
      var okBtn = form.querySelector('[type=submit]');
      var err = form.querySelector('.pm-err');
      var close = function (v) { document.removeEventListener('keydown', onKey, true); bd.remove(); try { prev && prev.focus(); } catch (e) { /* */ } resolve(v); };
      var onKey = function (e) { if (e.key === 'Escape' && !okBtn.disabled) { e.stopPropagation(); close(null); } };
      document.addEventListener('keydown', onKey, true);
      bd.addEventListener('click', function (e) { if ((e.target === bd || e.target.closest('[data-x]')) && !okBtn.disabled) close(null); });
      if (opts.setup) opts.setup(form, okBtn);
      form.addEventListener('submit', async function (e) {
        e.preventDefault();
        if (okBtn.disabled) return;
        err.hidden = true;
        okBtn.disabled = true;
        var label = okBtn.textContent;
        okBtn.innerHTML = '<span class="pm-spin" aria-hidden="true"></span>' + esc(t('pm.working'));
        form.querySelectorAll('[data-x]').forEach(function (b) { b.disabled = true; });
        try {
          var res = await opts.run(form);
          close(res || true);
        } catch (ex) {
          err.textContent = ex.message; err.hidden = false;
          okBtn.textContent = label; okBtn.disabled = false;
          form.querySelectorAll('[data-x]').forEach(function (b) { b.disabled = false; });
          if (opts.setup) opts.setup(form, okBtn);
        }
      });
      document.body.appendChild(bd);
      var first = form.querySelector('input:not([type=checkbox]):not([disabled]), select');
      (first || okBtn).focus();
    });
  }

  function fsSelect(allowNone, current) {
    var opts = state.mkfs.map(function (f) { return '<option value="' + f + '"' + (f === current ? ' selected' : '') + '>' + esc(fsPretty(f)) + '</option>'; });
    if (allowNone) opts.push('<option value="none">' + esc(t('pm.fsNone')) + '</option>');
    return '<label class="field"><span class="field-label">' + esc(t('pm.fs')) + '</span><select class="input" name="fs">' + opts.join('') + '</select>' +
      '<span class="field-hint">' + esc(t('pm.fsHint')) + '</span></label>';
  }
  function labelField() {
    return '<label class="field"><span class="field-label">' + esc(t('pm.label')) + '</span><input class="input" name="label" maxlength="32" autocomplete="off" spellcheck="false" placeholder="' + esc(t('pm.labelPh')) + '">' +
      '<span class="field-hint" data-label-hint></span></label>';
  }
  function confirmField(name) {
    return '<label class="field"><span class="field-label">' + esc(t('confirm.typeName', { name: name })) + '</span><input class="input mono" name="confirm" autocomplete="off" spellcheck="false" placeholder="' + esc(name) + '"></label>';
  }
  function wireLabel(form) {
    var fs = form.querySelector('[name=fs]');
    var hint = form.querySelector('[data-label-hint]');
    var inp = form.querySelector('[name=label]');
    if (!fs || !hint || !inp) return;
    var upd = function () {
      var max = FS_LABEL[fs.value] || 16;
      inp.maxLength = max;
      hint.textContent = t('pm.labelHint', { n: max });
    };
    fs.addEventListener('change', upd); upd();
  }

  function findDisk(name) { return state.disks.find(function (d) { return d.name === name; }); }
  function findPart(name) {
    for (var i = 0; i < state.disks.length; i++) {
      var p = state.disks[i].parts.find(function (x) { return x.name === name; });
      if (p) return { disk: state.disks[i], part: p };
    }
    return null;
  }

  async function createPart(diskName, start) {
    var d = findDisk(diskName);
    var gap = d && d.segments.find(function (s) { return s.kind === 'free' && s.startSector === start; });
    if (!gap) return;
    var gb = gap.size / Math.pow(1024, 3);
    var maxGb = Math.floor(gb * 10) / 10;
    var body =
      '<p class="caption">' + esc(t('pm.createText', { disk: d.path, size: size(gap.size) })) + '</p>' +
      '<label class="pm-check"><input type="checkbox" name="all" checked> ' + esc(t('pm.allFree', { size: size(gap.size) })) + '</label>' +
      '<label class="field" data-size hidden><span class="field-label">' + esc(t('pm.sizeGb')) + '</span><input class="input" name="size" type="number" min="0.01" step="0.1" max="' + maxGb + '" value="' + maxGb + '" inputmode="decimal"></label>' +
      (state.mkfs.length ? fsSelect(true, 'ext4') : '<p class="note warn"><span class="note-text">' + esc(t('pm.noMkfs')) + '</span></p><input type="hidden" name="fs" value="none">') +
      labelField() +
      '<div data-mountopts><label class="pm-check"><input type="checkbox" name="mount" checked> ' + esc(t('pm.mountAfter')) + '</label>' +
      '<label class="pm-check"><input type="checkbox" name="autoMount" checked> ' + esc(t('pm.auto')) + '</label></div>';
    var r = await dialog({
      title: t('pm.createTitle', { disk: d.name }), ok: t('pm.createOk'), body: body,
      setup: function (form) {
        var all = form.querySelector('[name=all]');
        var sz = form.querySelector('[data-size]');
        all.onchange = function () { sz.hidden = all.checked; };
        var fs = form.querySelector('[name=fs]');
        var mo = form.querySelector('[data-mountopts]');
        var mount = form.querySelector('[name=mount]');
        var auto = form.querySelector('[name=autoMount]');
        var upd = function () { mo.hidden = fs.value === 'none'; auto.disabled = !mount.checked; };
        if (fs.tagName === 'SELECT') fs.onchange = upd;
        mount.onchange = upd; upd();
        wireLabel(form);
      },
      run: function (form) {
        var f = form.elements;
        var bytes = null;
        if (!f.all.checked) {
          var v = parseFloat(String(f.size.value).replace(',', '.'));
          if (!(v > 0)) throw new Error(t('pm.sizeInvalid'));
          bytes = Math.round(v * Math.pow(1024, 3));
          if (bytes > gap.size) bytes = gap.size;
        }
        return api('POST', '/api/disks/' + encodeURIComponent(d.name) + '/partitions', {
          startSector: start, size: bytes, fs: f.fs.value, label: f.label.value.trim(),
          mount: f.fs.value !== 'none' && f.mount.checked, autoMount: f.fs.value !== 'none' && f.mount.checked && f.autoMount.checked,
        });
      },
    });
    if (r) {
      if (r.warning) toast(r.warning, 'error');
      else toast(r.mounted ? t('pm.createdMounted', { part: r.part, target: r.mounted }) : t('pm.created', { part: r.part }));
      loadDiskManager();
    }
  }

  async function formatPart(name) {
    var x = findPart(name);
    if (!x) return;
    var p = x.part;
    var body = '<div class="note danger"><span class="note-text">' + esc(t('pm.formatWarn', { part: p.path })) + '</span></div>' +
      fsSelect(false, p.fstype && state.mkfs.indexOf(p.fstype) >= 0 ? p.fstype : 'ext4') + labelField() + confirmField(p.name);
    var r = await dialog({
      title: t('pm.formatTitle', { part: p.name }), ok: t('pm.format'), danger: true, body: body,
      setup: function (form, ok) {
        wireLabel(form);
        var lab = form.querySelector('[name=label]');
        if (!lab.value && p.label) lab.value = p.label;
        var c = form.querySelector('[name=confirm]');
        var upd = function () { ok.disabled = c.value.trim() !== p.name; };
        c.oninput = upd; upd();
      },
      run: function (form) {
        var f = form.elements;
        return api('POST', '/api/disks/partitions/' + encodeURIComponent(p.name) + '/format', { fs: f.fs.value, label: f.label.value.trim(), confirm: f.confirm.value.trim() });
      },
    });
    if (r) { toast(t('pm.formatted', { part: p.name })); loadDiskManager(); }
  }

  async function act(fn, okText) {
    try { await fn(); if (okText) toast(okText); } catch (e) { toast(e.message, 'error'); }
    loadDiskManager();
  }

  // ── Ereignisse ───────────────────────────────────────────────────────────
  document.addEventListener('click', async function (e) {
    var jump = e.target.closest('[data-pm-jump]');
    if (jump) {
      var parts = jump.getAttribute('data-pm-jump').split(':');
      var row = document.getElementById('pm-' + parts[0] + '-' + parts[1]);
      if (row) { row.classList.remove('pm-flash'); void row.offsetWidth; row.classList.add('pm-flash'); row.scrollIntoView({ block: 'nearest' }); }
      return;
    }
    var b = e.target.closest('[data-pm]');
    if (!b || !root || !root.contains(b)) return;
    var a = b.getAttribute('data-pm');
    var part = b.getAttribute('data-part');
    if (a === 'reload') return loadDiskManager();
    if (a === 'create') return createPart(b.getAttribute('data-disk'), Number(b.getAttribute('data-start')));
    if (a === 'format') return formatPart(part);
    if (a === 'table') {
      var d = findDisk(b.getAttribute('data-disk'));
      var ok = await hearthConfirm({ title: t('pm.tableTitle', { disk: d.name }), text: t('pm.tableText', { disk: d.path, model: d.model || d.name, size: size(d.size) }), confirm: t('pm.tableOk'), typeToConfirm: d.name });
      if (ok) act(function () { return api('POST', '/api/disks/' + encodeURIComponent(d.name) + '/table', { confirm: d.name }); }, t('pm.tableDone', { disk: d.name }));
      return;
    }
    if (a === 'delete') {
      var x = findPart(part);
      var ok2 = await hearthConfirm({ title: t('pm.deleteTitle', { part: part }), text: t('pm.deleteText', { part: x.part.path, size: size(x.part.size) }), confirm: t('pm.delete'), typeToConfirm: part });
      if (ok2) act(function () { return api('POST', '/api/disks/partitions/' + encodeURIComponent(part) + '/delete', { confirm: part }); }, t('pm.deleted', { part: part }));
      return;
    }
    if (a === 'mount') {
      b.disabled = true;
      return act(function () { return api('POST', '/api/disks/partitions/' + encodeURIComponent(part) + '/mount', { autoMount: true }).then(function (r) { toast(t('pm.mounted', { part: part, target: r.mounted })); }); });
    }
    if (a === 'unmount') {
      var y = findPart(part);
      var ok3 = await hearthConfirm({ title: t('pm.unmountTitle', { part: part }), text: t('pm.unmountText', { target: y.part.mountpoints[0] }), confirm: t('pm.unmount'), danger: false });
      if (ok3) act(function () { return api('POST', '/api/disks/partitions/' + encodeURIComponent(part) + '/unmount', {}); }, t('pm.unmounted', { part: part }));
    }
  });

  document.addEventListener('change', function (e) {
    var sw = e.target.closest('[data-pm-auto]');
    if (!sw || !root || !root.contains(sw)) return;
    var name = sw.getAttribute('data-pm-auto');
    sw.disabled = true;
    act(function () { return api('POST', '/api/disks/partitions/' + encodeURIComponent(name) + '/automount', { on: sw.checked }); }, sw.checked ? t('pm.autoOn') : t('pm.autoOff'));
  });
})();
