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

  return {
    TOKENS: TOKENS, REQUIRED: REQUIRED, MODE_NAMES: MODE_NAMES, DEFAULT_MODES: DEFAULT_MODES,
    TEXT_PAIRS: TEXT_PAIRS, UI_PAIRS: UI_PAIRS, PAIRS: PAIRS, SIMPLE: SIMPLE, DERIVED: DERIVED,
    HEX_RE: HEX_RE, RGBA_RE: RGBA_RE,
    isHex: isHex, normHex: normHex, hexToRgb: hexToRgb, rgbToHex: rgbToHex, mix: mix,
    luminance: luminance, contrast: contrast, fmtRatio: fmtRatio,
    full: full, pairs: pairs, problems: problems, worstFor: worstFor,
    fixToken: fixToken, fixAll: fixAll, deriveSimple: deriveSimple, deriveOther: deriveOther,
    slug: slug, cleanName: cleanName, buildTheme: buildTheme, backdropHex: backdropHex, backdropFrom: backdropFrom,
    themeToCss: themeToCss, submitUrl: submitUrl, SUBMIT_BASE: SUBMIT_BASE, MAX_URL: MAX_URL, GH_USER_RE: GH_USER_RE,
  };
});
