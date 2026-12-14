'use strict';

// Themes: a set of colour tokens for a light and a dark mode. Every theme,
// community themes included, brings both modes; which one is shown is the
// account's choice (Hell, Dunkel, Wie das System). Text has to reach 4.5:1
// on its background in both modes.
//
// A theme is data, not free CSS: the CSS is generated from validated colour
// values, so a theme cannot load anything or break out of its <style>.

// Tokens, default colours, contrast maths and the pairs that are checked
// live in lib/theme-core.js, shared with the theme editor in the browser.
const core = require('./theme-core');
const { TOKENS, REQUIRED, TEXT_PAIRS, UI_PAIRS, contrast } = core;

const DEFAULT_THEME = { id: 'hearth', name: 'Hearth', modes: core.DEFAULT_MODES };

const MODES = { dark: 'dunkel', light: 'hell' };

const HEX_RE = core.HEX_RE;
const RGBA_RE = core.RGBA_RE;
const fmt = core.fmtRatio;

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
