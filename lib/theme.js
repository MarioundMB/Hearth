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
const { TOKENS, REQUIRED, contrast } = core;

const DEFAULT_THEME = { id: 'hearth', name: 'Hearth', modes: core.DEFAULT_MODES };

const MODES = { dark: 'dunkel', light: 'hell' };

// Shared with the browser (lib/theme-core.js), so a share link that opens
// without a problem is also accepted here.
const validateTheme = core.validate;

// Only call with a theme that passed validateTheme. Shared with the browser
// (theme editor, submission), so both write the same CSS.
const themeToCss = core.themeToCss;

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
