'use strict';

// Themes: a set of colour tokens for a light and a dark mode. Every theme,
// community themes included, brings both modes; which one is shown is the
// account's choice (Hell, Dunkel, Wie das System). Text has to reach 4.5:1
// on its background in both modes.
//
// A theme is data, not free CSS: the CSS is generated from validated colour
// values, so a theme cannot load anything or break out of its <style>.

// Token names, the same in both modes (design system "Hearth", tokens.json).
const TOKENS = [
  'bg', 'surface', 'surface-raised', 'surface-hover', 'line', 'border', 'border-strong',
  'ink', 'ink-2', 'muted', 'faint',
  'accent', 'on-accent', 'accent-text',
  'ok', 'ok-text', 'ok-bg', 'switch-on', 'switch-off',
  'warn', 'warn-bg', 'warn-border',
  'danger', 'danger-bg', 'danger-border',
  'backdrop',
];

// A theme has to set these; the rest falls back to the built-in values.
const REQUIRED = ['bg', 'surface', 'surface-raised', 'border', 'ink', 'muted', 'faint', 'accent', 'on-accent', 'accent-text'];

const DEFAULT_THEME = {
  id: 'hearth',
  name: 'Hearth',
  modes: {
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
  },
};

const MODES = { dark: 'dunkel', light: 'hell' };

const HEX_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const RGBA_RE = /^rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*(?:,\s*(?:0|1|0?\.\d+)\s*)?\)$/i;

function hexToRgb(hex) {
  let h = String(hex).slice(1);
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
}

function luminance(hex) {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a, b) {
  const [l1, l2] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (l1 + 0.05) / (l2 + 0.05);
}

// Text tokens and the backgrounds they appear on.
const TEXT_PAIRS = [
  ...['ink', 'ink-2', 'muted', 'faint'].flatMap((fg) => ['bg', 'surface', 'surface-raised'].map((bg) => [fg, bg])),
  ['on-accent', 'accent'],
  ['accent-text', 'surface'], ['accent-text', 'bg'],
  ['danger', 'surface'], ['danger', 'danger-bg'],
  ['warn', 'surface'], ['warn', 'warn-bg'],
  ['ok-text', 'surface'],
];
// Controls and focus rings: 3:1 against the page.
const UI_PAIRS = [['accent', 'bg']];

const fmt = (n) => (Math.floor(n * 10) / 10).toFixed(1).replace('.', ',');

function validateTheme(t) {
  const errors = [];
  if (!t || typeof t !== 'object' || !t.modes || typeof t.modes !== 'object') {
    return ['Ein Theme braucht einen hellen und einen dunklen Modus (modes.light und modes.dark).'];
  }
  if (t.id != null && !/^[a-z0-9][a-z0-9-]{0,40}$/.test(String(t.id))) errors.push('Die Theme-ID darf nur a–z, 0–9 und - enthalten.');
  if (t.name != null && (typeof t.name !== 'string' || t.name.length > 60 || /[<>]/.test(t.name))) errors.push('Der Theme-Name ist ungültig.');
  for (const [mode, label] of Object.entries(MODES)) {
    const m = t.modes[mode];
    if (!m || typeof m !== 'object') { errors.push(`Der ${label}e Modus fehlt. Jedes Theme braucht hell und dunkel.`); continue; }
    for (const name of Object.keys(m)) {
      if (!TOKENS.includes(name)) errors.push(`Unbekannter Token --${name} (${label}).`);
    }
    for (const name of REQUIRED) {
      if (m[name] == null) errors.push(`--${name} fehlt im ${label}en Modus.`);
    }
    for (const name of TOKENS) {
      const v = m[name];
      if (v == null) continue;
      const ok = typeof v === 'string' && (name === 'backdrop' ? (HEX_RE.test(v) || RGBA_RE.test(v)) : HEX_RE.test(v));
      if (!ok) errors.push(`--${name} (${label}) ist keine Farbe im Format #rrggbb.`);
    }
    // Missing optional tokens are taken from the built-in theme.
    const full = { ...DEFAULT_THEME.modes[mode], ...m };
    const isHex = (n) => typeof full[n] === 'string' && HEX_RE.test(full[n]);
    for (const [fg, bg] of TEXT_PAIRS) {
      if (!isHex(fg) || !isHex(bg)) continue;
      const c = contrast(full[fg], full[bg]);
      if (c < 4.5) errors.push(`--${fg} auf --${bg} (${label}) hat nur ${fmt(c)}:1, nötig sind 4,5:1.`);
    }
    for (const [fg, bg] of UI_PAIRS) {
      if (!isHex(fg) || !isHex(bg)) continue;
      const c = contrast(full[fg], full[bg]);
      if (c < 3) errors.push(`--${fg} auf --${bg} (${label}) hat nur ${fmt(c)}:1, nötig sind 3:1.`);
    }
  }
  return errors;
}

// Only call with a theme that passed validateTheme.
function themeToCss(t) {
  return Object.keys(MODES).map((mode) => {
    const m = t.modes[mode] || {};
    const decl = TOKENS.filter((n) => m[n] != null).map((n) => `--${n}: ${m[n]};`).join(' ');
    return `:root[data-mode="${mode}"] { ${decl} }`;
  }).join('\n');
}

// Reads `:root[data-mode="dark"] { --bg: … }` blocks (as themeToCss writes
// them, or as an own stylesheet has them). null if a mode block is missing.
function parseThemeCss(css) {
  if (typeof css !== 'string') return null;
  const modes = {};
  for (const mode of Object.keys(MODES)) {
    const re = new RegExp(`:root\\[data-mode=["']?${mode}["']?\\]\\s*\\{([^}]*)\\}`, 'g');
    let m;
    const vals = {};
    let found = false;
    while ((m = re.exec(css)) !== null) {
      found = true;
      const declRe = /--([a-z0-9-]+)\s*:\s*([^;]+);?/gi;
      let d;
      while ((d = declRe.exec(m[1])) !== null) {
        if (TOKENS.includes(d[1])) vals[d[1]] = d[2].trim();
      }
    }
    if (!found) return null;
    modes[mode] = vals;
  }
  return { modes };
}

// Keeps only what a stored theme needs.
function cleanTheme(t) {
  const out = { id: String(t.id || 'custom'), name: String(t.name || 'Eigenes Theme'), modes: {} };
  for (const mode of Object.keys(MODES)) {
    out.modes[mode] = {};
    for (const n of TOKENS) if (t.modes?.[mode]?.[n] != null) out.modes[mode][n] = t.modes[mode][n];
  }
  return out;
}

// For Hearth before 1.6 (catalog entries keep a `css` field): the dark mode
// with the old variable names.
function legacyCss(t) {
  const d = { ...DEFAULT_THEME.modes.dark, ...(t.modes?.dark || {}) };
  const map = {
    bg: d.bg, 'bg-soft': d.surface, panel: d.surface, 'panel-2': d['surface-raised'], border: d.border,
    'border-bright': d['border-strong'], text: d.ink, 'text-dim': d.muted, 'text-faint': d.faint,
    accent: d.accent, 'accent-dim': d['accent-text'], danger: d.danger, ok: d.ok, warn: d.warn,
  };
  return `:root { ${Object.entries(map).map(([k, v]) => `--${k}: ${v};`).join(' ')} }`;
}

const VALID_MODES = ['light', 'dark', 'system'];

module.exports = {
  TOKENS, REQUIRED, DEFAULT_THEME, VALID_MODES,
  contrast, validateTheme, themeToCss, parseThemeCss, cleanTheme, legacyCss,
};
