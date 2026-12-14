'use strict';

// Shared between server.js (POST /api/stacks/custom) and the community
// submission GitHub Action (scripts/community/process-submission.js), so
// the two never drift apart on what counts as a valid stack/theme.

// ── Stack definitions ───────────────────────────────────────────────────────
//
// This is the last automated gate before a maintainer eyeballs a PR diff, so
// it has to constrain actual deploy-time capability, not just shape. At
// deploy time (see /api/stacks/:presetId/services/:serviceKey/deploy in
// server.js) a stack's `service.extra.privileged`, `service.extra.network`
// and `service.volumes[].host` flow straight into HostConfig.Privileged,
// HostConfig.NetworkMode and Docker bind mounts. `service.volumes[].host`
// (and a stack's own `paths.<key>.default`, used when the deploying admin
// accepts the one-click default) go through a `{placeholder}` substitution
// only — a literal, non-templated path passes through completely unchanged
// and is mounted as-is. So we reject the obviously dangerous capabilities
// and mount targets here, at submission time, before any of that ever runs.

// Host paths that must never be mountable into a community-submitted stack,
// either directly as a `volumes[].host` or as a `paths.<key>.default` that
// an admin might accept without editing. Exact match OR path-prefix match
// (i.e. "/etc" also blocks "/etc/anything") — except for bare "/", which is
// only blocked on an exact match (every absolute path is a string-prefix
// match of "/", so treating it as a path-prefix would reject everything).
const DANGEROUS_HOST_PATHS = [
  '/var/run/docker.sock',
  '/',
  '/etc',
  '/root',
  '/boot',
  '/sys',
  '/proc',
  '/var/run',
  '/dev',
  '/var/lib/docker',
];

function normalizeHostPath(raw) {
  let p = String(raw).trim().replace(/\/{2,}/g, '/');
  if (p.length > 1) p = p.replace(/\/+$/, '');
  return p;
}

// Checked against the RAW, un-resolved value (nothing has been through
// `{placeholder}` substitution yet at validation time). A templated path
// like "{config}/nextcloud" starts with an opening brace and never matches
// any entry below, so legitimate stacks are unaffected.
function isDangerousHostPath(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return false;
  const p = normalizeHostPath(raw);
  return DANGEROUS_HOST_PATHS.some(d => p === d || (d !== '/' && p.startsWith(d + '/')));
}

function validateStackDefinition(s) {
  const errors = [];
  if (!s || typeof s !== 'object') { errors.push('Invalid JSON'); return errors; }
  if (!s.id || !/^[a-z0-9_-]+$/.test(s.id)) errors.push('id must be lowercase alphanumeric/dash/underscore');
  if (!s.name || typeof s.name !== 'string') errors.push('name required');
  if (!Array.isArray(s.services) || !s.services.length) {
    errors.push('services array required');
  } else {
    for (const svc of s.services) {
      if (!svc.key || !svc.name || !svc.image) errors.push(`Service missing key/name/image: ${JSON.stringify(svc)}`);

      const label = svc.key || svc.name || '(unnamed service)';
      const extra = (svc && typeof svc.extra === 'object' && svc.extra) || {};

      if (extra.privileged === true) {
        errors.push(`Service "${label}" sets extra.privileged: true, which is not allowed (grants full host device/kernel access)`);
      }

      if (typeof extra.network === 'string') {
        const net = extra.network.trim().toLowerCase();
        if (net === 'host' || /^container:/.test(net)) {
          errors.push(`Service "${label}" sets extra.network: "${extra.network}", which is not allowed (bypasses container network isolation)`);
        }
      }

      // Sieht alle Prozesse des Hosts.
      if (extra.pid === 'host') {
        errors.push(`Service "${label}" sets extra.pid: "host", which is not allowed (exposes all host processes)`);
      }

      // Schreibt als root auf den Host – nur für die mitgelieferten Stacks.
      if (svc.prepare !== undefined) {
        errors.push(`Service "${label}" sets prepare, which only built-in stacks may use`);
      }

      // Öffnet Ports in Hearths Firewall – ebenso nur mitgeliefert.
      if (svc.firewall !== undefined) {
        errors.push(`Service "${label}" sets firewall, which only built-in stacks may use`);
      }

      if (svc.cmd !== undefined && (!Array.isArray(svc.cmd) || svc.cmd.some((c) => typeof c !== 'string'))) {
        errors.push(`Service "${label}": cmd must be an array of strings`);
      }

      if (Array.isArray(svc.volumes)) {
        for (const vol of svc.volumes) {
          if (vol && isDangerousHostPath(vol.host)) {
            errors.push(`Service "${label}" mounts a disallowed host path: "${vol.host}"`);
          }
        }
      }
    }
  }

  if (s.paths && typeof s.paths === 'object') {
    for (const [key, def] of Object.entries(s.paths)) {
      if (def && isDangerousHostPath(def.default)) {
        errors.push(`paths.${key}.default is a disallowed host path: "${def.default}"`);
      }
    }
  }

  return errors;
}

function assertValidStackDefinition(s) {
  const errors = validateStackDefinition(s);
  if (errors.length) throw new Error(errors[0]);
}

// ── Theme CSS ────────────────────────────────────────────────────────────────

const CSS_MAX_LENGTH = 20000;
const REQUIRED_CSS_VAR_NAMES = ['bg', 'panel', 'accent', 'text', 'border'];

// Raw (unvalidated) capture of a `--name: value;` custom property. Anchored
// on `--name` immediately followed by optional whitespace and a colon, so it
// does NOT match a similarly-prefixed property like `--text-dim`/`--text-faint`
// when looking for `--text`.
function matchCssVar(css, name) {
  const m = css.match(new RegExp(`--${name}\\s*:\\s*([^;]+);`, 'i'));
  return m ? m[1].trim() : null;
}

const HEX_COLOR_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
// rgb()/rgba()/hsl()/hsla() with numeric-only arguments (digits, an optional
// decimal point, and an optional trailing unit made only of letters/%, e.g.
// "50%" or "200deg"). Comma- or space-separated, optional 4th alpha arg.
const NUM_ARG = '[\\d.]+[a-z%]*';
const COLOR_FUNC_RE = new RegExp(
  '^(?:rgb|rgba|hsl|hsla)\\(\\s*' + NUM_ARG + '\\s*[,\\s]\\s*' + NUM_ARG + '\\s*[,\\s]\\s*' + NUM_ARG +
  '\\s*(?:[,/]\\s*' + NUM_ARG + '\\s*)?\\)$',
  'i'
);
const NAMED_COLOR_RE = /^[a-z]+$/i;

// Is `value` a plausible, safe CSS color? Used to keep a community-submitted
// theme's `--bg`/`--panel`/`--accent`/`--text`/`--border` values from being
// used to smuggle markup (e.g. `"><img src=x onerror=...>`) through into
// community/themes/index.json's `colors`/`preview` fields via extractCssColors.
function isSafeCssColorValue(value) {
  if (typeof value !== 'string') return false;
  const v = value.trim();
  if (!v || /[<>"';]/.test(v)) return false;
  return HEX_COLOR_RE.test(v) || COLOR_FUNC_RE.test(v) || NAMED_COLOR_RE.test(v);
}

// Extracts the theme's required color custom properties, e.g. for storage in
// community/themes/index.json. A property that is present but whose value
// doesn't look like a safe color is treated the same as "absent" (null) here
// — this is the single point both process-submission.js (storage) and
// validateThemeCss (validation) go through, so they can't drift apart again.
function extractCssColors(css) {
  const grab = (name) => {
    const raw = matchCssVar(css, name);
    return raw !== null && isSafeCssColorValue(raw) ? raw : null;
  };
  return {
    bg: grab('bg'),
    panel: grab('panel'),
    accent: grab('accent'),
    text: grab('text'),
    border: grab('border'),
  };
}

// Community themes are applied as raw <style> textContent (safe from HTML/JS
// injection by construction), but CSS itself can still exfiltrate data via
// url(...) or pull in unreviewed remote content via @import. Submissions go
// through this before a PR is even opened; a maintainer still reviews the
// diff, this just keeps obviously-hostile CSS from wasting that review.
//
// `requireColorVars` defaults to true (the community-catalog submission case,
// where --bg/--panel/--accent/--text/--border must be present *and* safe
// because extractCssColors() pulls them into the catalog's preview swatch).
// POST /api/theme also runs this on an admin's own fully custom personal CSS
// (Settings → Appearance), which has no reason to define any of those five
// specific variables — pass `{ requireColorVars: false }` there so a
// perfectly safe personal stylesheet isn't rejected for not being catalog
// material. The @import/expression()/url()/length checks always apply
// either way; those are the actual security-relevant ones.
function validateThemeCss(css, { requireColorVars = true } = {}) {
  const errors = [];
  if (!css || typeof css !== 'string' || !css.trim()) { errors.push('CSS is empty'); return errors; }
  if (css.length > CSS_MAX_LENGTH) errors.push(`CSS is too long (${css.length} chars, max ${CSS_MAX_LENGTH})`);
  if (/@import/i.test(css)) errors.push('@import is not allowed (no remote stylesheet loading)');
  if (/expression\s*\(/i.test(css)) errors.push('CSS expression() is not allowed');
  const urlRe = /url\(\s*['"]?([^'")]+)['"]?\s*\)/gi;
  let m;
  while ((m = urlRe.exec(css)) !== null) {
    const target = m[1].trim();
    if (!/^data:/i.test(target) && !target.startsWith('#')) {
      errors.push(`url(...) must be a data: URI or a local #anchor, found: ${target}`);
    }
  }
  if (requireColorVars) {
    for (const name of REQUIRED_CSS_VAR_NAMES) {
      const raw = matchCssVar(css, name);
      if (raw === null) {
        errors.push(`Missing expected custom property: --${name}`);
      } else if (!isSafeCssColorValue(raw)) {
        errors.push(`Custom property --${name} does not look like a safe color value (expected hex, rgb()/rgba()/hsl()/hsla() with numeric arguments, or a plain named color)`);
      }
    }
  }
  return errors;
}

module.exports = {
  validateStackDefinition,
  assertValidStackDefinition,
  validateThemeCss,
  extractCssColors,
};
