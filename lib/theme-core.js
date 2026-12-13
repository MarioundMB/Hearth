/* Hearth – Farben und Kontrast für Themes, gemeinsam für Server und Browser.
   Der Server prüft damit (lib/theme.js › validateTheme), der Theme-Editor
   rechnet damit live. Ausgeliefert als /js/theme-core.js; im Browser als
   window.HearthThemeCore.

   Regeln: Text mindestens 4,5:1 auf seinem Hintergrund (TEXT_PAIRS), der
   Akzent als Bedienelement mindestens 3:1 zur Seite (UI_PAIRS), in beiden
   Modi. Alles, was der Editor erzeugt, besteht validateTheme(). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.HearthThemeCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Token-Namen, in beiden Modi gleich (Design-System „Hearth“, tokens.json)
  var TOKENS = [
    'bg', 'surface', 'surface-raised', 'surface-hover', 'line', 'border', 'border-strong',
    'ink', 'ink-2', 'muted', 'faint',
    'accent', 'on-accent', 'accent-text',
    'ok', 'ok-text', 'ok-bg', 'switch-on', 'switch-off',
    'warn', 'warn-bg', 'warn-border',
    'danger', 'danger-bg', 'danger-border',
    'backdrop',
  ];
  // Muss ein Theme setzen; der Rest kommt aus dem eingebauten Theme.
  var REQUIRED = ['bg', 'surface', 'surface-raised', 'border', 'ink', 'muted', 'faint', 'accent', 'on-accent', 'accent-text'];
  var MODE_NAMES = ['dark', 'light'];

  var DEFAULT_MODES = {
    dark: {
      bg: '#0f1012', surface: '#131417', 'surface-raised': '#16171a', 'surface-hover': '#1c1e22',
      line: '#222429', border: '#26292e', 'border-strong': '#2d3036',
      ink: '#e7e8ea', 'ink-2': '#c3c6cc', muted: '#a1a5ad', faint: '#8b9099',
      accent: '#f0883e', 'on-accent': '#1a0e05', 'accent-text': '#f3c9a6',
      ok: '#4cc38a', 'ok-text': '#6fd6a2', 'ok-bg': '#17352a', 'switch-on': '#2f6b4f', 'switch-off': '#33363c',
      warn: '#e5b84b', 'warn-bg': '#1a1710', 'warn-border': '#3d3420',
      danger: '#ff8f84', 'danger-bg': '#1f1412', 'danger-border': '#5a2a26',
      backdrop: 'rgba(8, 9, 10, 0.85)',
    },
    light: {
      bg: '#f6f5f3', surface: '#ffffff', 'surface-raised': '#fbfaf8', 'surface-hover': '#ebe8e4',
      line: '#ece9e5', border: '#e1ddd7', 'border-strong': '#d8d3cc',
      ink: '#1c1b1a', 'ink-2': '#3d3934', muted: '#55504a', faint: '#67625c',
      accent: '#d4701f', 'on-accent': '#1a0e05', 'accent-text': '#9a4a12',
      ok: '#2f9e6a', 'ok-text': '#1f7a4f', 'ok-bg': '#dff3ea', 'switch-on': '#2f8a5f', 'switch-off': '#cfcac3',
      warn: '#8a6400', 'warn-bg': '#fdf6e3', 'warn-border': '#ecd9a6',
      danger: '#b3261e', 'danger-bg': '#fdecea', 'danger-border': '#f0c4bf',
      backdrop: 'rgba(28, 27, 26, 0.45)',
    },
  };

  // Text-Tokens und die Flächen, auf denen sie stehen: 4,5:1
  var TEXT_PAIRS = [];
  ['ink', 'ink-2', 'muted', 'faint'].forEach(function (fg) {
    ['bg', 'surface', 'surface-raised'].forEach(function (bg) { TEXT_PAIRS.push([fg, bg]); });
  });
  TEXT_PAIRS.push(
    ['on-accent', 'accent'],
    ['accent-text', 'surface'], ['accent-text', 'bg'],
    ['danger', 'surface'], ['danger', 'danger-bg'],
    ['warn', 'surface'], ['warn', 'warn-bg'],
    ['ok-text', 'surface']
  );
  // Bedienelemente und Fokusring: 3:1 zur Seite
  var UI_PAIRS = [['accent', 'bg']];
  var PAIRS = TEXT_PAIRS.map(function (p) { return { fg: p[0], bg: p[1], need: 4.5 }; })
    .concat(UI_PAIRS.map(function (p) { return { fg: p[0], bg: p[1], need: 3 }; }));

  var HEX_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
  var RGBA_RE = /^rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*(?:,\s*(?:0|1|0?\.\d+)\s*)?\)$/i;

  function isHex(v) { return typeof v === 'string' && HEX_RE.test(v); }
  function hexToRgb(hex) {
    var h = String(hex).replace('#', '');
    if (h.length === 3) h = h.split('').map(function (c) { return c + c; }).join('');
    return [0, 2, 4].map(function (i) { return parseInt(h.slice(i, i + 2), 16); });
  }
  function rgbToHex(rgb) {
    return '#' + rgb.map(function (v) { return Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0'); }).join('');
  }
  // #abc → #aabbcc, Kleinbuchstaben; null, wenn es keine Farbe ist
  function normHex(v) {
    var s = String(v == null ? '' : v).trim();
    if (s && s[0] !== '#') s = '#' + s;
    return HEX_RE.test(s) ? rgbToHex(hexToRgb(s)) : null;
  }
  // t = 0 → a, t = 1 → b
  function mix(a, b, t) {
    var x = hexToRgb(a), y = hexToRgb(b);
    return rgbToHex(x.map(function (v, i) { return v + (y[i] - v) * t; }));
  }
  function luminance(hex) {
    var c = hexToRgb(hex).map(function (v) {
      v /= 255;
      return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  }
  function contrast(a, b) {
    var l1 = luminance(a), l2 = luminance(b);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  }
  // 4,47 → "4,4" (abgerundet: nie besser anzeigen, als es ist)
  function fmtRatio(n) { return (Math.floor(n * 10) / 10).toFixed(1).replace('.', ','); }

  function full(m, mode) {
    var out = {}, d = DEFAULT_MODES[mode] || DEFAULT_MODES.dark;
    TOKENS.forEach(function (n) { out[n] = m && m[n] != null ? m[n] : d[n]; });
    return out;
  }

  // Alle Paare eines Modus mit Wert; nur Hex-Farben werden gerechnet.
  function pairs(m, mode) {
    var f = full(m, mode);
    return PAIRS.filter(function (p) { return isHex(f[p.fg]) && isHex(f[p.bg]); }).map(function (p) {
      var r = contrast(f[p.fg], f[p.bg]);
      return { fg: p.fg, bg: p.bg, need: p.need, ratio: r, ok: r >= p.need };
    });
  }
  function problems(m, mode) { return pairs(m, mode).filter(function (p) { return !p.ok; }); }
  // Schlechtestes Paar einer Vordergrundfarbe (für die Anzeige neben der Farbe)
  function worstFor(m, mode, fg) {
    var list = pairs(m, mode).filter(function (p) { return p.fg === fg; });
    if (!list.length) return null;
    return list.reduce(function (a, b) { return (b.ratio / b.need) < (a.ratio / a.need) ? b : a; });
  }

  // Vordergrund schrittweise Richtung Schwarz oder Weiß mischen, bis er auf
  // allen seinen Flächen das Minimum hat. Nimmt die Richtung mit dem
  // kleineren Schritt; reicht keine, die mit dem besten Ergebnis.
  function fixToken(m, mode, fg) {
    var f = full(m, mode);
    var own = PAIRS.filter(function (p) { return p.fg === fg && isHex(f[p.bg]); });
    if (!own.length || !isHex(f[fg])) return f[fg];
    var worst = function (v) {
      return Math.min.apply(null, own.map(function (p) { return contrast(v, f[p.bg]) / p.need; }));
    };
    if (worst(f[fg]) >= 1) return normHex(f[fg]);
    var best = null;
    ['#000000', '#ffffff'].forEach(function (target) {
      for (var t = 0.02; t <= 1.0001; t += 0.02) {
        var v = mix(f[fg], target, Math.min(1, t));
        var w = worst(v);
        if (w >= 1) { if (!best || !best.done || t < best.t) best = { v: v, t: t, w: w, done: true }; return; }
        if (!best || (!best.done && w > best.w)) best = { v: v, t: t, w: w, done: false };
      }
    });
    return best.v;
  }

  // Behebt alle Probleme eines Modus (z. B. nach dem Ableiten). Ändert nur
  // Vordergrundfarben; der Akzent zuerst, weil er Fläche für on-accent ist.
  function fixAll(m, mode, only) {
    var out = full(m, mode);
    for (var pass = 0; pass < 4; pass++) {
      var list = problems(out, mode).filter(function (p) { return !only || only.indexOf(p.fg) >= 0; });
      if (!list.length) break;
      list.sort(function (a, b) { return (a.fg === 'accent' ? -1 : 0) - (b.fg === 'accent' ? -1 : 0); });
      list.forEach(function (p) { out[p.fg] = fixToken(out, mode, p.fg); });
    }
    return out;
  }

  // „Einfach“: aus Grund, Text, Akzent und Rahmen den Rest ableiten.
  // Flächen und Linien sind Mischungen aus Grund und Text (hell: die Flächen
  // Richtung Weiß, wie im eingebauten Theme), Text 2, gedämpft und schwach
  // Abstufungen von Text zu Grund. Statusfarben bleiben, wie sie sind.
  var SIMPLE = ['bg', 'ink', 'accent', 'border'];
  var DERIVED = ['surface', 'surface-raised', 'surface-hover', 'line', 'border-strong', 'ink-2', 'muted', 'faint', 'on-accent', 'accent-text'];
  function deriveSimple(m, mode) {
    var o = full(m, mode);
    var bg = o.bg, ink = o.ink, dark = mode !== 'light';
    if (dark) {
      o.surface = mix(bg, ink, 0.018);
      o['surface-raised'] = mix(bg, ink, 0.032);
      o['surface-hover'] = mix(bg, ink, 0.06);
      o.line = mix(bg, ink, 0.088);
      o['border-strong'] = mix(o.border, ink, 0.04);
      o['ink-2'] = mix(ink, bg, 0.167);
      o.muted = mix(ink, bg, 0.32);
      o.faint = mix(ink, bg, 0.42);
      o['accent-text'] = mix(o.accent, '#ffffff', 0.55);
    } else {
      o.surface = mix(bg, '#ffffff', 1);
      o['surface-raised'] = mix(bg, '#ffffff', 0.6);
      o['surface-hover'] = mix(bg, ink, 0.05);
      o.line = mix(bg, ink, 0.06);
      o['border-strong'] = mix(o.border, ink, 0.046);
      o['ink-2'] = mix(ink, bg, 0.15);
      o.muted = mix(ink, bg, 0.26);
      o.faint = mix(ink, bg, 0.34);
      o['accent-text'] = mix(o.accent, '#000000', 0.32);
    }
    // Text auf dem Akzent: dunkel auf hellem Akzent, sonst weiß
    o['on-accent'] = contrast(o.accent, '#000000') >= contrast(o.accent, '#ffffff') ? mix(o.accent, '#000000', 0.88) : '#ffffff';
    // Abgeleitete Textfarben gleich lesbar machen; die vier Grundfarben
    // bleiben, wie gewählt (Probleme dort zeigt die Prüfliste).
    return fixAll(o, mode, ['ink-2', 'muted', 'faint', 'on-accent', 'accent-text']);
  }

  // Den anderen Modus aus diesem ableiten: Grund, Text und Rahmen aus den
  // Standardwerten mit etwas Akzent-Tönung, den Akzent so lange abdunkeln
  // bzw. aufhellen, bis er 3:1 zum neuen Grund hat.
  function deriveOther(src, toMode) {
    var d = DEFAULT_MODES[toMode];
    var acc = normHex(src && src.accent) || d.accent;
    var base = {
      bg: mix(d.bg, acc, 0.03),
      ink: mix(d.ink, acc, 0.04),
      border: mix(d.border, acc, 0.05),
    };
    var target = toMode === 'light' ? '#000000' : '#ffffff';
    var a = acc;
    for (var t = 0; contrast(a, base.bg) < 3 && t < 1; ) { t = Math.min(1, t + 0.04); a = mix(acc, target, t); }
    var m = full(src, toMode);
    // Statusfarben des Zielmodus aus dem Standard (sie hängen am Modus)
    ['ok', 'ok-text', 'ok-bg', 'switch-on', 'switch-off', 'warn', 'warn-bg', 'warn-border', 'danger', 'danger-bg', 'danger-border', 'backdrop']
      .forEach(function (n) { m[n] = d[n]; });
    m.bg = base.bg; m.ink = base.ink; m.border = base.border; m.accent = a;
    return deriveSimple(m, toMode);
  }

  // Name → ID (a–z, 0–9, -). Eigene Themes beginnen mit "own-", damit sie
  // nie wie ein Hub-Theme aussehen.
  function slug(name) {
    var s = String(name || '').toLowerCase()
      .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
      .normalize('NFKD').replace(/[̀-ͯ]/g, '')
      .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 36).replace(/-+$/, '');
    return 'own-' + (s || 'theme');
  }
  function cleanName(name) {
    return String(name || '').replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 60);
  }

  // Theme für Speichern/Export: alle 26 Tokens je Modus, Hex klein.
  function buildTheme(name, modes) {
    var out = { id: slug(name), name: cleanName(name) || 'Eigenes Theme', modes: {} };
    MODE_NAMES.forEach(function (mode) {
      var f = full(modes && modes[mode], mode);
      var m = {};
      TOKENS.forEach(function (n) {
        var v = f[n];
        if (n === 'backdrop') m[n] = (isHex(v) || RGBA_RE.test(v)) ? (isHex(v) ? normHex(v) : v) : DEFAULT_MODES[mode][n];
        else m[n] = normHex(v) || DEFAULT_MODES[mode][n];
      });
      out.modes[mode] = m;
    });
    return out;
  }

  // Abdunklung hinter Dialogen: Farbe wählbar, Deckkraft wie im Standard
  function backdropHex(v) {
    if (isHex(v)) return normHex(v);
    var m = /rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(String(v || ''));
    return m ? rgbToHex([+m[1], +m[2], +m[3]]) : '#000000';
  }
  function backdropFrom(hex, mode) {
    var a = /,\s*([\d.]+)\s*\)$/.exec(DEFAULT_MODES[mode].backdrop);
    var c = hexToRgb(normHex(hex) || '#000000');
    return 'rgba(' + c[0] + ', ' + c[1] + ', ' + c[2] + ', ' + (a ? a[1] : '0.85') + ')';
  }

  // CSS eines geprüften Themes: je Modus ein Block :root[data-mode="…"].
  // So erwartet es die Einreichung (Issue-Formular „community-theme“).
  function themeToCss(t) {
    return MODE_NAMES.map(function (mode) {
      var m = (t && t.modes && t.modes[mode]) || {};
      var decl = TOKENS.filter(function (n) { return m[n] != null; }).map(function (n) { return '--' + n + ': ' + m[n] + ';'; }).join(' ');
      return ':root[data-mode="' + mode + '"] { ' + decl + ' }';
    }).join('\n');
  }

  // Einreichung auf GitHub: Issue-Formular mit vorausgefüllten Feldern.
  // Längere Adressen schneiden Browser oder GitHub ab; ist sie zu lang, fehlt
  // das CSS darin (cssInUrl: false) und muss von Hand eingefügt werden.
  var SUBMIT_BASE = 'https://github.com/MarioundMB/Hearth/issues/new';
  var MAX_URL = 8000;
  var GH_USER_RE = /^[a-z\d](?:[a-z\d]|-(?=[a-z\d])){0,38}$/i;
  function submitUrl(theme, info) {
    info = info || {};
    var css = themeToCss(theme);
    var name = cleanName(info.name || theme.name);
    var build = function (withCss) {
      var q = [['template', 'community-theme.yml'], ['title', '[Community Theme] ' + name], ['theme-name', name],
        ['theme-description', String(info.description || '').trim()]];
      var author = String(info.author || '').trim().replace(/^@/, '');
      if (author) q.push(['theme-author', author]);
      if (withCss) q.push(['theme-css', css]);
      return SUBMIT_BASE + '?' + q.map(function (p) { return p[0] + '=' + encodeURIComponent(p[1]); }).join('&');
    };
    var url = build(true);
    if (url.length <= (info.maxUrl || MAX_URL)) return { url: url, cssInUrl: true, css: css };
    return { url: build(false), cssInUrl: false, css: css };
  }

  // ── Prüfung ─────────────────────────────────────────────────────────────
  // Dieselbe Prüfung auf Server (lib/theme.js › validateTheme) und im Browser
  // (geteilte Links). Leere Liste = gültig.
  var MODE_LABEL = { dark: 'dunkel', light: 'hell' };
  var ID_RE = /^[a-z0-9][a-z0-9-]{0,40}$/;
  function validate(t) {
    var errors = [];
    if (!t || typeof t !== 'object' || !t.modes || typeof t.modes !== 'object') {
      return ['Ein Theme braucht einen hellen und einen dunklen Modus (modes.light und modes.dark).'];
    }
    if (t.id != null && !ID_RE.test(String(t.id))) errors.push('Die Theme-ID darf nur a–z, 0–9 und - enthalten.');
    if (t.name != null && (typeof t.name !== 'string' || t.name.length > 60 || /[<>]/.test(t.name))) errors.push('Der Theme-Name ist ungültig.');
    MODE_NAMES.forEach(function (mode) {
      var label = MODE_LABEL[mode];
      var m = t.modes[mode];
      if (!m || typeof m !== 'object') { errors.push('Der ' + label + 'e Modus fehlt. Jedes Theme braucht hell und dunkel.'); return; }
      Object.keys(m).forEach(function (name) {
        if (TOKENS.indexOf(name) < 0) errors.push('Unbekannter Token --' + name + ' (' + label + ').');
      });
      REQUIRED.forEach(function (name) {
        if (m[name] == null) errors.push('--' + name + ' fehlt im ' + label + 'en Modus.');
      });
      TOKENS.forEach(function (name) {
        var v = m[name];
        if (v == null) return;
        var ok = typeof v === 'string' && (name === 'backdrop' ? (HEX_RE.test(v) || RGBA_RE.test(v)) : HEX_RE.test(v));
        if (!ok) errors.push('--' + name + ' (' + label + ') ist keine Farbe im Format #rrggbb.');
      });
      // Fehlende optionale Tokens kommen aus dem eingebauten Theme.
      var f = {};
      TOKENS.forEach(function (n) { f[n] = Object.prototype.hasOwnProperty.call(m, n) && m[n] != null ? m[n] : DEFAULT_MODES[mode][n]; });
      var hex = function (n) { return typeof f[n] === 'string' && HEX_RE.test(f[n]); };
      TEXT_PAIRS.forEach(function (p) {
        if (!hex(p[0]) || !hex(p[1])) return;
        var c = contrast(f[p[0]], f[p[1]]);
        if (c < 4.5) errors.push('--' + p[0] + ' auf --' + p[1] + ' (' + label + ') hat nur ' + fmtRatio(c) + ':1, nötig sind 4,5:1.');
      });
      UI_PAIRS.forEach(function (p) {
        if (!hex(p[0]) || !hex(p[1])) return;
        var c = contrast(f[p[0]], f[p[1]]);
        if (c < 3) errors.push('--' + p[0] + ' auf --' + p[1] + ' (' + label + ') hat nur ' + fmtRatio(c) + ':1, nötig sind 3:1.');
      });
    });
    return errors;
  }

  // ── Teilen per Link ─────────────────────────────────────────────────────
  // #theme=1.<base64url>. Darin JSON ["Name", dunkel, hell]; ein Modus ist
  // eine Zeichenkette aus allen Tokens in TOKENS-Reihenfolge, je 6 Hex-
  // Ziffern ohne #, die Abdunklung mit 8 (rrggbbaa). Das Fragment geht nie
  // an den Server; geprüft wird im Browser mit validate() und beim
  // Übernehmen noch einmal auf dem Server.
  var SHARE_PREFIX = 'theme=';
  var SHARE_VERSION = '1';
  var SHARE_MAX = 2000;
  var MODE_LEN = (TOKENS.length - 1) * 6 + 8;
  var MODE_RE = new RegExp('^[0-9a-f]{' + MODE_LEN + '}$');

  function b64urlEncode(str) {
    var bytes = new TextEncoder().encode(str), bin = '';
    for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function b64urlDecode(s) {
    if (!/^[A-Za-z0-9_-]+$/.test(s)) throw new Error('chars');
    var b = s.replace(/-/g, '+').replace(/_/g, '/');
    while (b.length % 4) b += '=';
    var bin = atob(b), bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  }
  function packBackdrop(v) {
    if (isHex(v)) return normHex(v).slice(1) + 'ff';
    var m = /rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)/i.exec(String(v || ''));
    if (!m) return null;
    var a = m[4] == null ? 1 : Math.max(0, Math.min(1, parseFloat(m[4])));
    return rgbToHex([+m[1], +m[2], +m[3]]).slice(1) + Math.round(a * 255).toString(16).padStart(2, '0');
  }
  function unpackBackdrop(h) {
    var a = parseInt(h.slice(6, 8), 16);
    if (a === 255) return '#' + h.slice(0, 6);
    var c = hexToRgb(h.slice(0, 6));
    return 'rgba(' + c[0] + ', ' + c[1] + ', ' + c[2] + ', ' + String(Math.round(a / 255 * 100) / 100) + ')';
  }
  function packMode(m, mode) {
    var f = full(m, mode), out = '';
    for (var i = 0; i < TOKENS.length; i++) {
      var n = TOKENS[i];
      var v = n === 'backdrop' ? packBackdrop(f[n]) : (normHex(f[n]) || '').slice(1);
      if (!v) return null;
      out += v;
    }
    return out;
  }
  function unpackMode(s) {
    var m = {}, pos = 0;
    TOKENS.forEach(function (n) {
      if (n === 'backdrop') { m[n] = unpackBackdrop(s.slice(pos, pos + 8)); pos += 8; }
      else { m[n] = '#' + s.slice(pos, pos + 6); pos += 6; }
    });
    return m;
  }
  // Nur für Themes ohne Problem; sonst null.
  function shareCode(theme) {
    if (!theme || validate(theme).length) return null;
    var d = packMode(theme.modes.dark, 'dark'), l = packMode(theme.modes.light, 'light');
    if (!d || !l) return null;
    return SHARE_VERSION + '.' + b64urlEncode(JSON.stringify([cleanName(theme.name) || 'Theme', d, l]));
  }
  function shareHash(theme) { var c = shareCode(theme); return c ? '#' + SHARE_PREFIX + c : null; }
  // → { theme } oder { error: 'format' | 'version' | 'invalid', errors? }
  function parseShare(hash) {
    var s = String(hash || '').replace(/^#/, '');
    if (s.indexOf(SHARE_PREFIX) !== 0) return { error: 'format' };
    s = s.slice(SHARE_PREFIX.length);
    if (!s || s.length > SHARE_MAX) return { error: 'format' };
    var dot = s.indexOf('.');
    if (dot < 1) return { error: 'format' };
    if (s.slice(0, dot) !== SHARE_VERSION) return { error: 'version' };
    var arr;
    try { arr = JSON.parse(b64urlDecode(s.slice(dot + 1))); } catch (e) { return { error: 'format' }; }
    if (!Array.isArray(arr) || arr.length !== 3 || typeof arr[0] !== 'string' ||
      typeof arr[1] !== 'string' || typeof arr[2] !== 'string' || !MODE_RE.test(arr[1]) || !MODE_RE.test(arr[2])) return { error: 'format' };
    var name = cleanName(arr[0]);
    if (!name || name !== arr[0]) return { error: 'invalid', errors: ['Der Theme-Name ist ungültig.'] };
    var theme = { id: slug(name), name: name, modes: { dark: unpackMode(arr[1]), light: unpackMode(arr[2]) } };
    var errors = validate(theme);
    if (errors.length) return { error: 'invalid', errors: errors };
    return { theme: theme };
  }

  // ── Farben aus einem Bild ───────────────────────────────────────────────
  // data: RGBA-Pixel (ImageData.data). Fasst ähnliche Farben in Eimern
  // zusammen (4 Bit je Kanal), gewichtet Häufigkeit stark mit Sättigung (kräftige
  // Farben zuerst, sie taugen als Akzent) und nimmt
  // bis zu n Farben, die sich deutlich unterscheiden. Hat das Bild zu wenig
  // verschiedene Farben, kommen hellere und dunklere Stufen dazu (mind. 3).
  function saturation(rgb) {
    var mx = Math.max(rgb[0], rgb[1], rgb[2]), mn = Math.min(rgb[0], rgb[1], rgb[2]);
    return mx === 0 ? 0 : (mx - mn) / mx;
  }
  function dist(a, b) {
    var dr = a[0] - b[0], dg = a[1] - b[1], db = a[2] - b[2];
    return Math.sqrt(2 * dr * dr + 4 * dg * dg + 3 * db * db);
  }
  function palette(data, n) {
    n = Math.max(3, Math.min(5, n || 5));
    var buckets = {}, keys = [];
    for (var i = 0; i + 3 < data.length; i += 4) {
      if (data[i + 3] < 128) continue;
      var k = ((data[i] >> 4) << 8) | ((data[i + 1] >> 4) << 4) | (data[i + 2] >> 4);
      var b = buckets[k];
      if (!b) { b = buckets[k] = { n: 0, r: 0, g: 0, b: 0 }; keys.push(k); }
      b.n++; b.r += data[i]; b.g += data[i + 1]; b.b += data[i + 2];
    }
    if (!keys.length) return [];
    var cand = keys.map(function (k) {
      var b = buckets[k], rgb = [b.r / b.n, b.g / b.n, b.b / b.n];
      // Kräftig = gesättigt und nicht zu dunkel; Menge zählt nur gedämpft,
      // sonst gewinnt immer die große graue Fläche.
      var v = Math.max(rgb[0], rgb[1], rgb[2]) / 255;
      var w = 0.05 + saturation(rgb) * Math.min(1, v * 1.6);
      return { rgb: rgb, n: b.n, score: Math.sqrt(b.n) * w * w };
    }).sort(function (a, b) { return b.score - a.score; });
    var out = [];
    for (var j = 0; j < cand.length && out.length < n; j++) {
      var c = cand[j];
      if (out.every(function (o) { return dist(o, c.rgb) >= 110; })) out.push(c.rgb);
    }
    var hex = out.map(rgbToHex);
    var base = hex[0];
    [0.35, -0.35, 0.6, -0.6].forEach(function (t) {
      if (hex.length >= 3) return;
      var v = mix(base, t > 0 ? '#ffffff' : '#000000', Math.abs(t));
      if (hex.indexOf(v) < 0) hex.push(v);
    });
    return hex;
  }

  return {
    TOKENS: TOKENS, REQUIRED: REQUIRED, MODE_NAMES: MODE_NAMES, DEFAULT_MODES: DEFAULT_MODES,
    TEXT_PAIRS: TEXT_PAIRS, UI_PAIRS: UI_PAIRS, PAIRS: PAIRS, SIMPLE: SIMPLE, DERIVED: DERIVED,
    HEX_RE: HEX_RE, RGBA_RE: RGBA_RE,
    isHex: isHex, normHex: normHex, hexToRgb: hexToRgb, rgbToHex: rgbToHex, mix: mix,
    luminance: luminance, contrast: contrast, fmtRatio: fmtRatio,
    full: full, pairs: pairs, problems: problems, worstFor: worstFor,
    fixToken: fixToken, fixAll: fixAll, deriveSimple: deriveSimple, deriveOther: deriveOther,
    slug: slug, cleanName: cleanName, buildTheme: buildTheme, backdropHex: backdropHex, backdropFrom: backdropFrom,
    themeToCss: themeToCss, submitUrl: submitUrl,
    validate: validate, shareCode: shareCode, shareHash: shareHash, parseShare: parseShare, SHARE_MAX: SHARE_MAX, palette: palette, SUBMIT_BASE: SUBMIT_BASE, MAX_URL: MAX_URL, GH_USER_RE: GH_USER_RE,
  };
});
