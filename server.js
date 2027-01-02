/**
 * Hearth – Home Server Panel
 * Ein leichtgewichtiges Docker-Verwaltungs-Panel inspiriert von CasaOS.
 *
 * Architektur:
 *   - Express HTTP-Server, der das statische Frontend ausliefert
 *   - dockerode spricht direkt mit dem Docker-Socket (/var/run/docker.sock)
 *   - Session-basierte Admin-Authentifizierung
 *   - Öffentliche, nicht authentifizierte "Gäste"-Ansicht der laufenden Apps
 *   - In den FILES_ROOT eingesperrter Dateimanager (Schutz vor Path-Traversal)
 */

const express = require('express');
const session = require('express-session');
const multer = require('multer');
const Docker = require('dockerode');
const http = require('http');
const https = require('https');
const dns = require('dns').promises;
const path = require('path');
const fs = require('fs');
const fsp = require('fs/promises');
const { PassThrough, Readable, Transform } = require('stream');
const { pipeline: streamPipeline } = require('stream/promises');
const zlib = require('zlib');
const readline = require('readline');
const crypto = require('crypto');
const os = require('os');
const { exec, execFile, spawn } = require('child_process');
const bcrypt = require('bcryptjs');
const BCRYPT_ROUNDS = 12;
const { authenticator } = require('otplib');
const QRCode = require('qrcode');
const {
  generateRegistrationOptions,
  verifyRegistrationResponse,
  generateAuthenticationOptions,
  verifyAuthenticationResponse,
} = require('@simplewebauthn/server');
const { WebSocketServer } = require('ws');
const updateSchedule = require('./lib/update-schedule');
const linuxUpdate = require('./lib/linux-update');
const { buildRecreateOptions } = require('./lib/container-recreate');
const { createNotifStore } = require('./lib/notif-store');
const cloudflare = require('./lib/cloudflare');
const certsLib = require('./lib/certs');
const { createTaskStore } = require('./lib/tasks');
const restartLoop = require('./lib/restart-loop');
const themeLib = require('./lib/theme');
const themeCore = require('./lib/theme-core');
const ghSubmissions = require('./lib/gh-submissions');
const netChecks = require('./lib/net-checks');
const upnp = require('./lib/upnp');
const dyndns = require('./lib/dyndns');
const vpnLib = require('./lib/vpn');
const webpush = require('./lib/webpush');
const notifyLib = require('./lib/notify');
const { createContainerWatch } = require('./lib/container-watch');
const portsLib = require('./lib/ports');
const disksLib = require('./lib/disks');
const raidLib = require('./lib/raid');
const mountsLib = require('./lib/mounts');
const stacksLib = require('./lib/stacks');
const networksLib = require('./lib/networks');
const backupLib = require('./lib/backup');
const fileOwnerLib = require('./lib/file-owner');
const dnsBlocker = require('./lib/dns-blocker');
const jsonFile = require('./lib/json-file');

// Modul-weite Zustandsvariablen (müssen vor jeder Nutzung deklariert sein)
let _nginxProc  = null;
let _cpuPrev    = null;
let _netPrev    = null, _netPrevTs = 0;
const _termTokens = new Map(); // one-time terminal auth tokens
let _hearthImage = 'alpine:latest'; // filled at startup by self-inspect

const { version: VERSION } = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8')
);
const HEARTH_SHA = (process.env.HEARTH_SHA || 'unknown').slice(0, 7);
const selfUpdateLib = require('./lib/self-update');
// Der Commit, der gerade läuft: beim Bauen eingebacken (HEARTH_SHA) oder der
// Stand des Repos beim Start dieses Prozesses. Nicht der Stand des Repos von
// jetzt – den kann der Updater schon umgesetzt haben, ohne dass neu gestartet
// wurde.
const RUNNING_SHA = selfUpdateLib.runningSha({
  envSha: process.env.HEARTH_SHA,
  repoShaAtBoot: selfUpdateLib.readRepoSha('/app/repo'),
});

// ---------------------------------------------------------------------------
// Konfiguration (über Umgebungsvariablen steuerbar – siehe .env.example)
// ---------------------------------------------------------------------------
const DATA_DIR    = process.env.DATA_DIR    || '/srv/hearth-data';
const DOCKER_SOCKET = process.env.DOCKER_SOCKET || '/var/run/docker.sock';
// Deliberately NOT derived from FILES_ROOT (see below) — Hearth's own
// operational config must live somewhere stable regardless of what the
// file manager's root is currently set to.
const CONFIG_PATH        = process.env.CONFIG_PATH        || '/mnt/data/hearth.config.json';
const NOTIF_ARCHIVE_PATH = process.env.NOTIF_ARCHIVE_PATH || '/mnt/data/hearth.notifications.json';
const NOTIF_ACTIVE_PATH  = process.env.NOTIF_ACTIVE_PATH  || path.join(path.dirname(CONFIG_PATH), 'hearth.notifications-active.json');
const TASKS_PATH         = process.env.HEARTH_TASKS_PATH  || path.join(path.dirname(CONFIG_PATH), 'hearth.tasks.json');

// Early config read so saved port/files-root values can override defaults before server binds
let _configLoad = { data: null, status: 'missing' };
try { _configLoad = jsonFile.load(CONFIG_PATH); }
catch (e) { console.warn('[WARNUNG] Konfigurationsdatei konnte nicht geladen werden:', e.message); }
const _earlyConfig = _configLoad.data || {};
if (_configLoad.status === 'restored') {
  console.warn(`[WARNUNG] Konfiguration war beschädigt, letzte Sicherung geladen. Beschädigte Datei: ${_configLoad.broken}`);
} else if (_configLoad.status === 'broken') {
  console.error(`[FEHLER] Konfiguration ist beschädigt, keine Sicherung gefunden. Hearth startet neu eingerichtet. Beschädigte Datei: ${_configLoad.broken}`);
}

// FILES_ROOT prefers the env var (an explicit operator override in .env)
// but falls back to the durably-persisted config value rather than the
// hardcoded default. .env-based overrides have proven fragile across
// self-updates (the updater's git-checkout/compose-project-directory
// detection can end up stale after a container recreate, silently losing
// the .env override on the next rebuild) — persisting the choice in
// hearth.config.json means it survives that regardless of what .env says.
const FILES_ROOT  = path.resolve(process.env.FILES_ROOT || _earlyConfig.configFilesRoot || '/mnt/data');

const PORT        = parseInt(process.env.PORT       || _earlyConfig.configPort      || '4500', 10);
// Separate public-facing port for the guest view only (no admin routes)
const GUEST_PORT  = parseInt(process.env.GUEST_PORT || _earlyConfig.configGuestPort || '3000', 10);
const PROXY_PORT  = parseInt(process.env.PROXY_PORT  || _earlyConfig.configProxyPort || '443',  10);
const HTTP_PORT   = parseInt(process.env.HTTP_PORT   || _earlyConfig.configHttpPort  || '80',   10);
// Optional HTTPS listener for the admin panel itself, using a self-signed
// cert for the LAN IP — WebAuthn (passkeys) requires a secure context
// (HTTPS or localhost), which a plain-HTTP LAN-IP admin panel never is.
const ADMIN_HTTPS_PORT = parseInt(process.env.ADMIN_HTTPS_PORT || _earlyConfig.configAdminHttpsPort || '4501', 10);
const ADMIN_LOCAL_CERT_KEY = '_admin-local';
// The env overrides exist for the test suite (test/helpers/server.js), so
// tests never touch /etc/nginx or need a real acme.sh / Cloudflare account.
const NGINX_ROOT        = process.env.HEARTH_NGINX_ROOT || '/etc/nginx';
const NGINX_PROXY_DIR   = path.join(NGINX_ROOT, 'hearth-proxy');
const NGINX_STREAMS_DIR = path.join(NGINX_ROOT, 'hearth-streams');
const CERTS_DIR       = path.join(NGINX_ROOT, 'hearth-certs');
const AUTH_DIR        = path.join(NGINX_ROOT, 'hearth-auth');
const NGINX_LOG_DIR   = process.env.HEARTH_NGINX_LOG_DIR || '/var/log/nginx';
const ACME_SH         = process.env.HEARTH_ACME_SH || '/root/.acme.sh/acme.sh';
const ACME_WEBROOT    = process.env.HEARTH_ACME_WEBROOT || '/var/www/acme';
const CF_API_BASE     = (process.env.HEARTH_CF_API_BASE || 'https://api.cloudflare.com').replace(/\/$/, '');
const VPN_CONTAINER   = process.env.VPN_CONTAINER || 'hearth-vpn';

// FILES_ROOT anlegen, falls nicht vorhanden
try {
  fs.mkdirSync(FILES_ROOT, { recursive: true });
} catch (e) {
  console.warn(`[WARNUNG] Konnte FILES_ROOT (${FILES_ROOT}) nicht anlegen:`, e.message);
}

// ---------------------------------------------------------------------------
// Runtime-Konfiguration (Defaults aus ENV, wird durch Setup-Wizard ersetzt)
// ---------------------------------------------------------------------------
let runtimeConfig = {
  adminUser: process.env.ADMIN_USER || 'admin',
  adminPassword: process.env.ADMIN_PASSWORD || 'changeme',
  serverName: process.env.SERVER_NAME || 'Hearth',
  sessionSecret: process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex'),
  setupDone: !!(process.env.ADMIN_PASSWORD && process.env.ADMIN_PASSWORD !== 'changeme'),
  lang: 'en',
  showOfflineApps: false,
  refreshInterval: 15,
  proxyRules: [],
  redirectRules: [],
  notFoundHosts: [],
  streamRules: [],
  firewallRules: [],
  firewallAliases: [],
  guestHidden: [],
  users: [],
  autoUpdate: { enabled: true, hour: 0, minute: 0 },
  updateBranch: 'main',
  // Global Cloudflare token (fallback for zones without their own). The
  // zones themselves live in cfZones — no default here, so the one-time
  // migration below can tell an old config from a migrated one.
  cfApiToken: '',
  cfTunnelToken: '',
  serverPublicIp: '',
  proxyLogRetentionDays: 7,
};

// In-memory URL cache: populated while containers are running so we can
// still link to them when they go offline (survives across load() calls).
const _tileUrlCache = {};

function saveConfig(updates) {
  Object.assign(runtimeConfig, updates, { setupDone: true });
  jsonFile.write(CONFIG_PATH, runtimeConfig);
}

Object.assign(runtimeConfig, _earlyConfig);

// Migrate single-user to users array (runs once on first start after upgrade)
if (!runtimeConfig.users?.length) {
  runtimeConfig.users = [{
    username: runtimeConfig.adminUser || 'admin',
    password: runtimeConfig.adminPassword || 'changeme',
    role: 'admin',
  }];
  if (runtimeConfig.setupDone) saveConfig({ users: runtimeConfig.users });
}

// Migrate plaintext passwords to bcrypt hashes (one-time, idempotent)
{
  let _migrated = false;
  for (const user of runtimeConfig.users) {
    if (user.password && !user.password.startsWith('$2')) {
      user.password = bcrypt.hashSync(user.password, BCRYPT_ROUNDS);
      _migrated = true;
    }
  }
  if (_migrated) {
    try {
      jsonFile.write(CONFIG_PATH, runtimeConfig);
      console.log('\x1b[32m[SECURITY] Passwörter zu bcrypt-Hashes migriert.\x1b[0m');
    } catch (e) {
      console.warn('[WARNUNG] Migration konnte nicht gespeichert werden:', e.message);
    }
  }
}

// Migrate autoUpdateLinux: { enabled } → { enabled, excludeDocker } (v1.5.66).
// Docker packages are excluded from automatic Linux updates by default,
// because their maintainer scripts restart Docker (Issue #1).
if (runtimeConfig.autoUpdateLinux && typeof runtimeConfig.autoUpdateLinux === 'object'
    && runtimeConfig.autoUpdateLinux.excludeDocker === undefined) {
  runtimeConfig.autoUpdateLinux = { ...runtimeConfig.autoUpdateLinux, excludeDocker: true };
  if (runtimeConfig.setupDone) saveConfig({ autoUpdateLinux: runtimeConfig.autoUpdateLinux });
}

// Migrate { cfApiToken, cfZoneId } → cfZones[] (Issue #2, v1.5.67). The
// zone name is looked up from Cloudflare after startup (resolveCfZoneNames).
{
  const cfMigration = cloudflare.migrateConfig(runtimeConfig);
  if (cfMigration) {
    if (runtimeConfig.setupDone) saveConfig(cfMigration);
    else Object.assign(runtimeConfig, cfMigration);
  }
}

// Stack suggestions (v1.5.68): hidden ones and the master switch live in the
// config, so they survive restarts, updates and other browsers.
if (!Array.isArray(runtimeConfig.hiddenStackSuggestions) || typeof runtimeConfig.showStackSuggestions !== 'boolean') {
  const m = {
    hiddenStackSuggestions: Array.isArray(runtimeConfig.hiddenStackSuggestions) ? runtimeConfig.hiddenStackSuggestions : [],
    showStackSuggestions: typeof runtimeConfig.showStackSuggestions === 'boolean' ? runtimeConfig.showStackSuggestions : true,
  };
  if (runtimeConfig.setupDone) saveConfig(m); else Object.assign(runtimeConfig, m);
}

// Themes and light/dark mode (v1.6.0). Every theme now brings a light and a
// dark mode, and the mode (light, dark, system) is stored per account.
//  - Accounts without a mode keep the dark look they had (new accounts start
//    with "system"); the old "Hearth Light" theme becomes mode "light".
//  - A stored one-mode theme (free CSS) cannot be shown in both modes. It is
//    kept as customThemeLegacy, not deleted, and the built-in theme is used.
{
  const m = {};
  const old = runtimeConfig.customTheme;
  const wasLight = !!old && old.id === 'hearth-light' && !old.modes;
  if (old && !old.modes) {
    m.customTheme = null;
    if (!wasLight) m.customThemeLegacy = { id: old.id || 'custom', name: old.name || 'Theme', css: old.css || '', sourceUrl: old.sourceUrl || null, setAsideAt: new Date().toISOString() };
  }
  if ((runtimeConfig.users || []).some((u) => !themeLib.VALID_MODES.includes(u.prefs?.mode))) {
    m.users = runtimeConfig.users.map((u) => (themeLib.VALID_MODES.includes(u.prefs?.mode) ? u
      : { ...u, prefs: { ...(u.prefs || {}), mode: wasLight ? 'light' : 'dark' } }));
  }
  if (Object.keys(m).length) {
    if (runtimeConfig.setupDone) saveConfig(m); else Object.assign(runtimeConfig, m);
  }
}

// Own themes (theme editor, 1.7.0): every theme saved from the editor is kept
// in ownThemes, so switching to another theme does not lose it. An active
// theme that was made by hand before (pasted CSS, id "custom") is taken over.
if (!Array.isArray(runtimeConfig.ownThemes)) {
  const cur = runtimeConfig.customTheme;
  const mine = cur?.modes && (cur.id === 'custom' || String(cur.id).startsWith('own-'));
  const m = { ownThemes: mine ? [{ ...themeLib.cleanTheme(cur), savedAt: new Date().toISOString() }] : [] };
  if (runtimeConfig.setupDone) saveConfig(m); else Object.assign(runtimeConfig, m);
}
// Theme submissions (1.7.0): what was sent to the Community Hub from this
// Hearth, so "Meine Einreichungen" can show its state. Starts empty.
if (!Array.isArray(runtimeConfig.themeSubmissions)) {
  const m = { themeSubmissions: [] };
  if (runtimeConfig.setupDone) saveConfig(m); else Object.assign(runtimeConfig, m);
}
// DynDNS and DNS records Hearth created outside proxy rules (1.7.0): off,
// with nothing tracked yet. Proxy-rule records are picked up from the rules.
{
  const m = dyndns.migrate(runtimeConfig);
  if (m) { if (runtimeConfig.setupDone) saveConfig(m); else Object.assign(runtimeConfig, m); }
}
// VPN client names and dates (1.7.0). Existing clients keep the name of
// their directory until someone renames them.
if (!runtimeConfig.vpnClients || typeof runtimeConfig.vpnClients !== 'object' || Array.isArray(runtimeConfig.vpnClients)) {
  const m = { vpnClients: {} };
  if (runtimeConfig.setupDone) saveConfig(m); else Object.assign(runtimeConfig, m);
}
// Passwörter, die Hearth für Stacks erzeugt (1.7.0): noch keine. Vorhandene
// Container behalten ihre Werte; erst neue Installationen nutzen sie.
if (!runtimeConfig.stackSecrets || typeof runtimeConfig.stackSecrets !== 'object' || Array.isArray(runtimeConfig.stackSecrets)) {
  const m = { stackSecrets: {} };
  if (runtimeConfig.setupDone) saveConfig(m); else Object.assign(runtimeConfig, m);
}
// RAID (1.7.0): Die doppelten ARRAY-Zeilen in mdadm.conf, die frühere
// Versionen per „--detail --scan | tee -a“ hinterlassen haben, räumt Hearth
// einmal nach dem Start auf (mit Sicherung). false = noch nicht geschehen.
if (typeof runtimeConfig.raidConfCleaned !== 'boolean') {
  const m = { raidConfCleaned: false };
  if (runtimeConfig.setupDone) saveConfig(m); else Object.assign(runtimeConfig, m);
}
// Entwicklermodus (1.7.0): Nur damit lässt sich ein anderer Update-Branch
// als main wählen. Wer schon einen anderen Branch nutzt, behält ihn und
// bekommt den Entwicklermodus gleich mit.
if (typeof runtimeConfig.devMode !== 'boolean') {
  const m = { devMode: !!(runtimeConfig.updateBranch && runtimeConfig.updateBranch !== 'main') };
  if (runtimeConfig.setupDone) saveConfig(m); else Object.assign(runtimeConfig, m);
}
// Besitzer neuer Dateien und Ordner (1.7.1, Issue #25): 1000:1000 wie PUID/PGID
// der meisten Images. Vorhandene Dateien ändert die Migration nicht.
if (!fileOwnerLib.parseOwner(runtimeConfig.fileOwner)) {
  const m = { fileOwner: { ...fileOwnerLib.DEFAULT } };
  if (runtimeConfig.setupDone) saveConfig(m); else Object.assign(runtimeConfig, m);
}
// Backup (1.7.0): aus, kein Server, täglich 03:00, Hearth-Einstellungen,
// 7 Sicherungen behalten. Ergänzt, was einer älteren Fassung fehlt.
{
  const r = backupLib.migrate(runtimeConfig.backup);
  if (r.changed) {
    const m = { backup: r.value };
    if (runtimeConfig.setupDone) saveConfig(m); else Object.assign(runtimeConfig, m);
  }
}
// Werbeblocker: aus, bis ihn jemand einrichtet.
if (runtimeConfig.dnsBlocker === undefined) {
  if (runtimeConfig.setupDone) saveConfig({ dnsBlocker: null }); else runtimeConfig.dnsBlocker = null;
}
// Notifications outside the panel (1.7.0): which events, quiet hours,
// channels (all off), push devices and known login devices (none yet).
{
  const c = { notify: runtimeConfig.notify, pushSubs: runtimeConfig.pushSubs, knownDevices: runtimeConfig.knownDevices };
  if (notifyLib.migrate(c)) {
    const m = { notify: c.notify, pushSubs: c.pushSubs, knownDevices: c.knownDevices };
    if (runtimeConfig.setupDone) saveConfig(m); else Object.assign(runtimeConfig, m);
  }
}

// Task list ("Aufgaben"). Tasks still running when Hearth stopped come back
// as failed; a few kinds are settled further down once we know more (a
// Hearth update that restarted us, a Linux run in its own host unit).
const _tasks = createTaskStore({ file: TASKS_PATH, redact: (t) => backupLib.redact(stacksLib.redactSecrets(cloudflare.redact(t, runtimeConfig), runtimeConfig.stackSecrets), runtimeConfig.backup) });
const _interruptedTasks = _tasks.load();

// A certificate that was still being requested when Hearth stopped will
// never finish: show it as failed, with retry.
{
  let changed = false;
  const fix = (list) => (list || []).map((r) => {
    if (r.certState !== 'pending') return r;
    changed = true;
    return { ...r, certState: 'failed', certError: 'Hearth wurde neu gestartet, bevor das Zertifikat fertig war.' };
  });
  const lists = { proxyRules: fix(runtimeConfig.proxyRules), redirectRules: fix(runtimeConfig.redirectRules), notFoundHosts: fix(runtimeConfig.notFoundHosts) };
  if (changed) saveConfig(lists);
}

// Runs fn as a task. fn gets { id, step(key, detail), progress(pct, detail), log(text) }.
async function runTask({ kind, subject = '', steps = [], meta = {} }, fn) {
  const task = _tasks.create({ kind, subject, steps, meta });
  const h = {
    id: task.id,
    step: (k, d) => _tasks.step(task.id, k, d),
    progress: (pct, d) => _tasks.progress(task.id, pct, d),
    log: (text) => _tasks.log(task.id, text),
  };
  try {
    const r = await fn(h);
    _tasks.done(task.id, typeof r?.taskDetail === 'string' ? r.taskDetail : undefined);
    return r;
  } catch (e) {
    _tasks.fail(task.id, e);
    throw e;
  }
}

if (!runtimeConfig.setupDone) {
  console.log('\x1b[33m[SETUP] First run → Setup wizard at http://localhost:' + PORT + '/setup\x1b[0m');
} else if (runtimeConfig.adminPassword === 'changeme') {
  console.warn('\x1b[33m[WARNING] Default password "changeme" is active!\x1b[0m');
}

// Nginx starten (läuft parallel zum Express-Server)
// IP patterns for allow/deny lists and self-signed SANs. Declared before
// startNginx() runs below: it creates the _default certificate while this
// file is still loading, and a const further down is not initialised yet.
const IPV4_RE = /^(\d{1,3}\.){3}\d{1,3}(\/\d{1,2})?$/;
const IPV6_RE = /^[0-9a-fA-F:]+(\/\d{1,3})?$/;

startNginx();
renewCertsIfNeeded().catch(() => {});
// LE certs are 90 days — check daily so long-uptime deployments still renew
// without needing a restart to re-trigger the boot-time check above.
setInterval(() => renewCertsIfNeeded().catch(() => {}), 24 * 60 * 60 * 1000);

const docker = new Docker({ socketPath: DOCKER_SOCKET });

// Detect own Docker image at startup so the terminal uses the same image (has util-linux/nsenter)
(async () => {
  try {
    const selfId = (process.env.HOSTNAME || '').trim();
    if (selfId) {
      const info = await docker.getContainer(selfId).inspect();
      _hearthImage = info.Config.Image || 'alpine:latest';
    }
  } catch (_) {}

  // Auto-install mdadm on the host if missing (needed for Software-RAID feature)
  try {
    const { stdout: which } = await raidExec('ls /usr/sbin/mdadm /sbin/mdadm 2>/dev/null | head -1 || echo missing');
    if (!which || which.includes('missing') || !which.includes('/')) {
      const { stdout: pmPath } = await raidExec(
        'which apt-get 2>/dev/null || which dnf 2>/dev/null || which yum 2>/dev/null || which pacman 2>/dev/null || echo ""'
      );
      let cmd = '';
      if      (pmPath.includes('apt-get')) cmd = 'DEBIAN_FRONTEND=noninteractive apt-get install -y -qq mdadm 2>&1';
      else if (pmPath.includes('dnf'))     cmd = 'dnf install -y -q mdadm 2>&1';
      else if (pmPath.includes('yum'))     cmd = 'yum install -y -q mdadm 2>&1';
      else if (pmPath.includes('pacman'))  cmd = 'pacman -Sy --noconfirm mdadm 2>&1';
      if (cmd) {
        console.log('[RAID] mdadm not found — installing on host…');
        const res = await raidExec(cmd);
        if (res.ok) console.log('[RAID] mdadm installed successfully.');
        else        console.warn('[RAID] mdadm install failed:', res.stderr || res.stdout);
      }
    }
  } catch (e) {
    console.warn('[RAID] mdadm startup check skipped:', e.message);
  }

  // Auto-install + enable avahi-daemon (mDNS) on the host if missing. This is
  // what makes `<hostname>.local` (the same hostname the Server-Name setting
  // already controls) resolvable on the LAN without any manual client setup —
  // needed because WebAuthn/passkeys reject bare IP addresses as an RP ID
  // ("effective domain is not a valid domain") regardless of HTTPS, so the
  // local-HTTPS admin cert only actually works for passkeys against a real
  // hostname, not the raw LAN IP. Same install pattern as mdadm above, and
  // every Hearth install gets this automatically — not a one-off server fix.
  try {
    const { stdout: active } = await raidExec('systemctl is-active avahi-daemon 2>/dev/null || echo inactive');
    if (!active.trim().includes('active') || active.includes('inactive')) {
      const { stdout: pmPath } = await raidExec(
        'which apt-get 2>/dev/null || which dnf 2>/dev/null || which yum 2>/dev/null || which pacman 2>/dev/null || echo ""'
      );
      let cmd = '';
      if      (pmPath.includes('apt-get')) cmd = 'DEBIAN_FRONTEND=noninteractive apt-get install -y -qq avahi-daemon 2>&1';
      else if (pmPath.includes('dnf'))     cmd = 'dnf install -y -q avahi 2>&1';
      else if (pmPath.includes('yum'))     cmd = 'yum install -y -q avahi 2>&1';
      else if (pmPath.includes('pacman'))  cmd = 'pacman -Sy --noconfirm avahi 2>&1';
      if (cmd) {
        console.log('[MDNS] avahi-daemon not active — installing on host…');
        const res = await raidExec(`${cmd} && systemctl enable --now avahi-daemon 2>&1`);
        if (res.ok) console.log('[MDNS] avahi-daemon installed and started.');
        else        console.warn('[MDNS] avahi-daemon install failed:', res.stderr || res.stdout);
      }
    }
  } catch (e) {
    console.warn('[MDNS] avahi-daemon startup check skipped:', e.message);
  }

  await resyncFirewall('boot');
})();

// Self-heals ufw/iptables drift (see resyncFirewall above) regardless of what
// causes it — Docker daemon restarts, host reboots, package updates — since
// none of those necessarily coincide with Hearth's own restart.
setInterval(() => resyncFirewall('periodic').catch(() => {}), 5 * 60 * 1000);

const app = express();
app.set('trust proxy', 1);

// ---------------------------------------------------------------------------
// Middleware
// ---------------------------------------------------------------------------
app.use(express.json({ limit: '2mb' }));
app.use(
  session({
    secret: runtimeConfig.sessionSecret,
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: 'lax',
      // 'auto' marks the cookie Secure only on an actual HTTPS connection
      // (direct via the local-HTTPS admin server, or via the reverse proxy's
      // X-Forwarded-Proto — trust proxy is enabled above) — plain 'true'
      // would break login entirely on the default plain-HTTP admin port.
      secure: 'auto',
      maxAge: 1000 * 60 * 60 * 12, // 12 Stunden
    },
  })
);

// Simple in-memory brute-force throttle for /api/login and /api/2fa/verify —
// keyed by IP, not per-account, so it can't be used to lock a known admin
// username out by spraying wrong passwords from one address.
const _loginAttempts = new Map(); // ip -> { count, firstAttempt }
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_ATTEMPTS = 10;
function _isRateLimited(ip) {
  const rec = _loginAttempts.get(ip);
  if (!rec) return false;
  if (Date.now() - rec.firstAttempt > LOGIN_WINDOW_MS) { _loginAttempts.delete(ip); return false; }
  return rec.count >= LOGIN_MAX_ATTEMPTS;
}
function _registerFailedAttempt(ip) {
  _noteLoginFailure(ip);
  const now = Date.now();
  const rec = _loginAttempts.get(ip);
  if (!rec || now - rec.firstAttempt > LOGIN_WINDOW_MS) {
    _loginAttempts.set(ip, { count: 1, firstAttempt: now });
  } else {
    rec.count++;
  }
  if (_loginAttempts.size > 5000) {
    for (const [k, v] of _loginAttempts) { if (now - v.firstAttempt > LOGIN_WINDOW_MS) _loginAttempts.delete(k); }
  }
}
function _clearRateLimit(ip) {
  _loginAttempts.delete(ip);
}

function requireAuth(req, res, next) {
  if (req.session && req.session.authed) return next();
  return res.status(401).json({ error: 'Not authenticated' });
}

function requireAdmin(req, res, next) {
  if (!req.session?.authed) return res.status(401).json({ error: 'Not authenticated' });
  if (req.session.role !== 'admin') return res.status(403).json({ error: 'Admin role required' });
  next();
}

// A verified TAP-Key grants req.session.setupAccessUser — a narrow identity
// that's only accepted by the passkey-registration and 2FA-setup endpoints
// (via requireAuthOrSetupAccess below), not by requireAuth generally. This
// is what lets someone bootstrap a passkey+2FA for a brand-new domain (e.g.
// a Reverse Proxy host they just pointed at the guest port) without first
// needing a password login there — while still not handing out a real
// admin session to whoever has the code.
function requireAuthOrSetupAccess(req, res, next) {
  if (req.session?.authed) return next();
  if (req.session?.setupAccessUser) return next();
  return res.status(401).json({ error: 'Not authenticated' });
}
function effectiveUsername(req) {
  return req.session?.authed ? req.session.user : req.session?.setupAccessUser;
}

// ── Guest-port isolation ─────────────────────────────────────────────────
// Requests arriving on GUEST_PORT have req.fromGuestPort = true (set by the
// guest http.Server wrapper below). Admin routes and API endpoints are blocked
// on that port so the guest view can be exposed publicly without risk.
app.use((req, res, next) => {
  if (!req.fromGuestPort) return next();

  // /setup is a pre-auth first-run flow — never expose it here, regardless
  // of the admin-access gate below.
  if (req.path === '/setup' || req.path.startsWith('/setup/')) {
    return res.status(403).send(
      '<!doctype html><html><body style="font-family:sans-serif;padding:40px">' +
      '<h2>Admin access is restricted to the local network.</h2>' +
      '<p>Connect via VPN or access from your local network.</p></body></html>'
    );
  }

  // Same bar as exposing the admin port via the Reverse Proxy: only once
  // every admin account has both a passkey and 2FA enabled is it safe to
  // let the guest port reach /admin at all — password auth alone isn't
  // enough for a port meant to be internet-facing. Login itself still goes
  // through the normal password(+2FA) flow; this just stops blocking the
  // routes it needs.
  // A verified TAP-Key session (see requireAuthOrSetupAccess) is already
  // narrowly scoped to just the passkey/2FA setup endpoints regardless of
  // this bypass — a multi-admin setup where only SOME admins have finished
  // securing their account would otherwise leave isAdminAccessSecured()
  // false and lock the very flow meant to onboard the rest.
  if (isAdminAccessSecured() || req.session?.setupAccessUser) return next();

  // Block admin pages — but if a TAP-Key is actively waiting to be used,
  // send visitors straight to where it's actually usable instead of a dead
  // end that just tells them to go set one up (they may well already have
  // one, generated from the LAN admin panel, with nowhere obvious to enter it).
  if (['/admin', '/login'].some(p => req.path === p || req.path.startsWith(p + '/'))) {
    if (_tapKey && _tapKey.expiresAt > Date.now()) {
      return res.redirect('/setup-access');
    }
    return res.status(403).sendFile(path.join(__dirname, 'public', 'access-restricted.html'));
  }

  // Block all /api/* except the public guest endpoints
  if (req.path.startsWith('/api/')) {
    // /api/dockerhub/logo is the icon fallback buildAppTile() emits for
    // containers without a hearth.icon label — unauthenticated on the admin
    // port too, so it's safe to expose here as well. Without it, guest-view
    // icons 403 for every app that doesn't set hearth.icon explicitly.
    // /api/setup-access/* is the TAP-Key check + status — has to be
    // reachable before setupAccessUser exists to grant it in the first place.
    const allowed = ['/api/lang', '/api/public/', '/api/dockerhub/logo', '/api/setup-access/'];
    if (!allowed.some(a => req.path.startsWith(a))) {
      return res.status(403).json({ error: 'Not available on the guest port.' });
    }
  }

  next();
});

// Setup-Redirect: alle Anfragen abfangen, solange der Wizard nicht abgeschlossen ist
app.use((req, res, next) => {
  if (runtimeConfig.setupDone) return next();
  if (
    req.path === '/setup' ||
    req.path.startsWith('/api/setup') ||
    /\.(css|js|ico|png|svg|woff2?)$/.test(req.path)
  ) return next();
  if (req.path.startsWith('/api/')) {
    return res.status(503).json({ error: 'Setup erforderlich', setupRequired: true });
  }
  return res.redirect('/setup');
});

// ---------------------------------------------------------------------------
// Hilfsfunktionen
// ---------------------------------------------------------------------------

// Wandelt Docker-Container-Infos in ein schlankes Objekt um.
function mapContainer(c) {
  const labels = c.Labels || {};
  const name = (c.Names && c.Names[0] ? c.Names[0] : '').replace(/^\//, '');
  return {
    id: c.Id,
    shortId: c.Id.slice(0, 12),
    name,
    image: c.Image,
    imageId: c.ImageID,
    state: c.State, // running, exited, ...
    status: c.Status,
    created: c.Created,
    ports: (c.Ports || []).map((p) => ({
      ip: p.IP,
      privatePort: p.PrivatePort,
      publicPort: p.PublicPort,
      type: p.Type,
    })),
    labels,
  };
}

// The guest view is meant for access from outside the LAN, where a raw
// IP:port URL either doesn't route (port-forwarding rarely covers every
// app port) or skips straight past the domain/TLS setup already done in
// the Reverse Proxy. If an enabled proxy rule forwards to this published
// host port, prefer that public domain over the local IP:port link.
function findProxyDomainForPort(webPort) {
  if (!webPort) return null;
  const rule = (runtimeConfig.proxyRules || []).find(
    (r) => r.enabled && String(r.forwardPort) === String(webPort)
  );
  return rule ? `https://${rule.domain}` : null;
}

// Build an app tile for the guest view from a mapped container.
// Always shows the tile even if the container is stopped, as long as
// we have a URL (from label, active port, or in-memory cache).
function buildAppTile(c, reqHost) {
  const labels = c.labels || {};
  if (String(labels['hearth.hide']).toLowerCase() === 'true') return null;

  const published = c.ports.filter((p) => p.publicPort);

  let webPort = null;
  if (labels['hearth.port']) {
    const match = published.find(
      (p) => String(p.privatePort) === String(labels['hearth.port'])
    );
    // When stopped, fall back to using hearth.port as the host port directly
    webPort = match ? match.publicPort : (published.length === 0 ? labels['hearth.port'] : null);
  }
  if (!webPort && published.length) {
    webPort = published[0].publicPort;
  }

  const scheme = labels['hearth.scheme'] || 'http';
  let url = labels['hearth.url'];
  if (!url && webPort) url = findProxyDomainForPort(webPort) || `${scheme}://${reqHost}:${webPort}`;

  // Cache the URL while container is running; reuse cache when stopped
  if (url && c.state === 'running') _tileUrlCache[c.id] = url;
  if (!url) url = _tileUrlCache[c.id] || null;
  if (!url) return null;

  return {
    id: c.id,
    name:        labels['hearth.name']        || c.name,
    description: labels['hearth.description'] || c.image,
    icon:        labels['hearth.icon']        || `/api/dockerhub/logo?image=${encodeURIComponent(c.image.split(':')[0])}`,
    url,
    state:   c.state,                  // full Docker state
    running: c.state === 'running',
    ports:   published.map((p) => p.publicPort),
  };
}

// Schützt vor Path-Traversal und Symlink-Ausbruch.
// Gibt den absoluten Pfad zurück; wirft bei ungültigem Zugriff.
function safeResolve(relPath) {
  const clean = path.normalize(relPath || '/').replace(/^(\.\.(\/|\\|$))+/, '');
  const full = path.resolve(FILES_ROOT, '.' + path.sep + clean);
  if (full !== FILES_ROOT && !full.startsWith(FILES_ROOT + path.sep)) {
    throw new Error('Ungültiger Pfad');
  }
  // Follow symlinks to prevent escape via symlinks inside FILES_ROOT.
  try {
    const real = fs.realpathSync(full);
    if (real !== FILES_ROOT && !real.startsWith(FILES_ROOT + path.sep)) {
      throw new Error('Symlink-Ausbruch verhindert');
    }
  } catch (e) {
    if (e.message === 'Symlink-Ausbruch verhindert') throw e;
    if (e.code === 'ENOENT') {
      // Path doesn't exist yet (upload/mkdir) — validate parent instead.
      try {
        const parentReal = fs.realpathSync(path.dirname(full));
        if (parentReal !== FILES_ROOT && !parentReal.startsWith(FILES_ROOT + path.sep)) {
          throw new Error('Symlink-Ausbruch verhindert');
        }
      } catch (e2) {
        if (e2.message === 'Symlink-Ausbruch verhindert') throw e2;
        // Parent also non-existent: string-based check already passed above.
      }
    } else {
      throw new Error('Ungültiger Pfad');
    }
  }
  return full;
}

function asyncHandler(fn) {
  return (req, res) =>
    Promise.resolve(fn(req, res)).catch((err) => {
      console.error(err);
      // Status: aus dem Fehler (err.statusCode), sonst der vorher gesetzte
      // Fehlerstatus (Muster `res.status(400); throw new Error(…)`), sonst 500.
      const preset = res.statusCode >= 400 && res.statusCode < 600 ? res.statusCode : 0;
      if (res.headersSent) { try { res.end(); } catch (_) { /* Verbindung weg */ } return; }
      // 401 heißt im Panel „Sitzung abgelaufen“. Ein 401 aus einem Fehler kommt
      // aber von woanders, etwa von einer Registry, die Docker den Zugriff
      // verweigert. Die Anmeldung prüfen nur requireAuth und requireAdmin.
      const status = err.statusCode === 401 ? 400 : err.statusCode;
      res.status(status || preset || 500).json({ error: err.message || 'Serverfehler' });
    });
}

// ---------------------------------------------------------------------------
// Nginx / Reverse Proxy
// ---------------------------------------------------------------------------

// Strict allowlist validation for proxy inputs to prevent config injection.
// Domain: valid hostname or wildcard (*.example.com), no special chars.
// Target: valid http(s) URL with hostname/IP and optional port.
const _DOMAIN_RE = /^(\*\.)?[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;
const _HOST_RE   = /^([a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*)$|^(\d{1,3}\.){3}\d{1,3}$/;

function validateDomain(domain) {
  if (!domain || !_DOMAIN_RE.test(domain.replace(/^\*\./, ''))) {
    const err = new Error(`Ungültige Domain '${domain}' – nur Buchstaben, Ziffern, Bindestriche und Punkte erlaubt`);
    err.statusCode = 400;
    throw err;
  }
}

function validateProxyInputs(domain, target) {
  validateDomain(domain);
  let url;
  try { url = new URL(target); } catch {
    const err = new Error('Ungültiges Target – muss eine gültige http:// oder https:// URL sein');
    err.statusCode = 400;
    throw err;
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    const err = new Error('Target muss mit http:// oder https:// beginnen');
    err.statusCode = 400;
    throw err;
  }
  if (!_HOST_RE.test(url.hostname)) {
    const err = new Error('Ungültiger Hostname im Target');
    err.statusCode = 400;
    throw err;
  }
  if (url.port && (isNaN(+url.port) || +url.port < 1 || +url.port > 65535)) {
    const err = new Error('Ungültiger Port im Target');
    err.statusCode = 400;
    throw err;
  }
}

// Builds+validates a target URL from split scheme/host/port fields (used for
// the main forward target and for each custom location).
function buildTarget(scheme, host, port) {
  const s = (scheme === 'https') ? 'https' : 'http';
  const h = (host || '').trim();
  const p = String(port || '').trim();
  if (!h) { const err = new Error('Forward-Hostname/IP ist erforderlich'); err.statusCode = 400; throw err; }
  if (!_HOST_RE.test(h)) { const err = new Error(`Ungültiger Forward-Hostname '${h}'`); err.statusCode = 400; throw err; }
  if (!p || isNaN(+p) || +p < 1 || +p > 65535) { const err = new Error(`Ungültiger Forward-Port '${p}'`); err.statusCode = 400; throw err; }
  return `${s}://${h}:${p}`;
}

// Shared gate for anything that exposes Hearth's own admin control plane
// (Docker socket, root file manager, firewall) beyond the LAN — password
// auth alone isn't an acceptable guard at that level, so every admin
// account must have both a passkey and TOTP 2FA enabled first.
function isAdminAccessSecured() {
  const admins = (runtimeConfig.users || []).filter((u) => u.role === 'admin');
  return admins.length > 0 && admins.every((u) => u.totp_enabled && (u.passkeys || []).length > 0);
}

// A Proxy Host / Stream whose target is Hearth's own admin port would expose
// the full control plane to the internet. Require the passkey+2FA gate
// before such a rule can be created or (re-)enabled.
function assertNoUnsecuredAdminExposure(forwardPort, enabled) {
  if (!enabled) return;
  if (parseInt(forwardPort, 10) !== PORT) return;
  if (isAdminAccessSecured()) return;
  const err = new Error(
    'Um den Admin-Port öffentlich freizugeben, müssen für alle Admin-Konten sowohl Passkey als auch 2FA aktiviert sein (Einstellungen → Sicherheit).'
  );
  err.statusCode = 400;
  throw err;
}

function normalizeExtraDomains(list) {
  return (Array.isArray(list) ? list : [])
    .map((d) => String(d || '').trim())
    .filter(Boolean)
    .filter((d, i, arr) => arr.indexOf(d) === i);
}

// Safe URL-path characters only — this string is interpolated directly into
// generated nginx config (`location ${path} { ... }`), so anything outside
// this allowlist (braces, quotes, semicolons, newlines, …) could break out
// of the location block and inject arbitrary nginx directives.
const _LOC_PATH_RE = /^\/[a-zA-Z0-9\-._~/%]*$/;

function normalizeLocations(list) {
  return (Array.isArray(list) ? list : []).map((l, i) => {
    const locPath = String(l?.path || '').trim() || '/';
    if (!_LOC_PATH_RE.test(locPath)) { const err = new Error(`Ungültiger Custom-Location-Pfad '${locPath}' — muss mit / beginnen und darf nur Buchstaben, Ziffern, -._~/% enthalten`); err.statusCode = 400; throw err; }
    const forwardScheme = l?.forwardScheme === 'https' ? 'https' : 'http';
    const forwardHost = String(l?.forwardHost || '').trim();
    const forwardPort = String(l?.forwardPort || '').trim();
    return {
      id: l?.id || `loc-${Date.now().toString(36)}-${i}`,
      path: locPath,
      forwardScheme, forwardHost, forwardPort,
      target: buildTarget(forwardScheme, forwardHost, forwardPort),
    };
  });
}

function allDomainsOf(rule) {
  return [rule.domain, ...(rule.extraDomains || [])].filter(Boolean);
}

// ---------------------------------------------------------------------------
// SSL-Zertifikat-Verwaltung
// ---------------------------------------------------------------------------

function certPaths(domain) {
  const dir = path.join(CERTS_DIR, domain);
  return { dir, cert: path.join(dir, 'cert.pem'), key: path.join(dir, 'key.pem') };
}

function certExists(domain) {
  const { cert, key } = certPaths(domain);
  return fs.existsSync(cert) && fs.existsSync(key);
}

// Directory of the certificate a rule is served with: its own (named after
// the domain) or a shared one (certType 'shared' + certRef, e.g. a wildcard
// another host already has). A shared certificate that has disappeared
// falls back to the rule's own, so nginx still starts.
function ruleCertKey(rule) {
  if (rule.certType === 'shared' && certsLib.validRef(rule.certRef) && certExists(rule.certRef)) return rule.certRef;
  return rule.domain;
}

// Certificates on disk that can be offered for reuse (not the internal
// fallback ones).
function listReusableCerts() {
  return certsLib.scanCerts(CERTS_DIR, { exclude: ['_default', ADMIN_LOCAL_CERT_KEY] });
}

// A shared certificate must exist, be trusted and valid, and cover every
// domain of the rule.
function assertCertFits(ref, domains) {
  if (!certsLib.validRef(ref)) throw _httpError('Ungültiges Zertifikat.');
  const fits = certsLib.matchCerts(listReusableCerts(), domains).some((c) => c.ref === ref);
  if (!fits) throw _httpError(`Das Zertifikat ${ref} passt nicht zu ${domains.join(', ')} (oder ist abgelaufen).`);
}

function getCertInfo(domain) {
  const { cert } = certPaths(domain);
  if (!fs.existsSync(cert)) return null;
  try {
    const out = require('child_process').execSync(
      `openssl x509 -in "${cert}" -noout -enddate -issuer 2>/dev/null`
    ).toString();
    const expLine = (out.match(/notAfter=(.+)/) || [])[1] || '';
    const issuerLine = (out.match(/issuer=(.+)/) || [])[1] || '';
    const expires = expLine ? new Date(expLine) : null;
    const isLE = issuerLine.includes("Let's Encrypt") || issuerLine.includes('R3') || issuerLine.includes('E1');
    const daysLeft = expires ? Math.ceil((expires - Date.now()) / 86400000) : null;
    return { expires: expires?.toISOString(), daysLeft, isLE, domain };
  } catch (_) { return { domain }; }
}

// nginx >= 1.27.4 keeps certificates cached across reloads and only reads a
// file again when its inode or mtime (whole seconds) changed. A certificate
// rewritten in place within the same second as the previous write (self-
// signed at creation, then an upload) kept being served until nginx was
// restarted. Certificate files are therefore always replaced through a new
// file and a rename, never overwritten.
function installCertFile(src, dest) {
  const tmp = `${dest}.tmp-${process.pid}-${Date.now()}`;
  try {
    fs.copyFileSync(src, tmp);
    fs.renameSync(tmp, dest);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (_) {}
    throw e;
  }
}

// IPV4_RE is declared near the top, before startNginx() runs.
function generateSelfSignedCert(domain, allDomains = [domain], force = false) {
  return new Promise((resolve, reject) => {
    const { dir, cert, key } = certPaths(domain);
    if (!force && certExists(domain)) { resolve(); return; }
    try { fs.mkdirSync(dir, { recursive: true }); } catch (_) {}
    // Browsers validate IP-based certs against the SAN's IP entries, not
    // DNS entries — a plain LAN IP like 192.168.0.10 needs `IP:...`, not
    // `DNS:...`, or WebAuthn's isSecureContext check (and the browser)
    // won't accept the connection as a valid secure context.
    const sanList = (allDomains.length ? allDomains : [domain])
      .map((d) => `${IPV4_RE.test(d) ? 'IP' : 'DNS'}:${d}`).join(',');
    // written next to the real files, then renamed (see installCertFile)
    const tmpKey = `${key}.tmp-${process.pid}-${Date.now()}`;
    const tmpCert = `${cert}.tmp-${process.pid}-${Date.now()}`;
    const cleanup = () => { for (const f of [tmpKey, tmpCert]) { try { fs.unlinkSync(f); } catch (_) {} } };
    const p = spawn('openssl', [
      'req', '-x509', '-newkey', 'rsa:2048',
      '-keyout', tmpKey, '-out', tmpCert,
      '-days', '3650', '-nodes',
      '-subj', `/CN=${domain}`,
      '-addext', `subjectAltName=${sanList}`,
    ], { stdio: 'ignore' });
    p.on('error', (e) => { cleanup(); reject(new Error(`openssl fehlgeschlagen für ${domain}: ${e.message}`)); });
    p.on('close', (code) => {
      if (code !== 0) { cleanup(); reject(new Error(`openssl fehlgeschlagen für ${domain}`)); return; }
      try {
        fs.renameSync(tmpKey, key);
        fs.renameSync(tmpCert, cert);
        resolve();
      } catch (e) { cleanup(); reject(e); }
    });
  });
}

function _httpError(message, statusCode = 400) {
  return Object.assign(new Error(message), { statusCode });
}

// Which Cloudflare zone/token answers the DNS-01 challenge for these domains.
// No zones configured → HTTP-01 via webroot, as before.
function cfDnsChallengeFor(domains) {
  const zones = runtimeConfig.cfZones || [];
  if (!zones.length) return { usesCf: false };
  const { groups, unmatched } = cloudflare.groupByZone(domains, zones);
  if (unmatched.length) {
    throw _httpError(`Für ${unmatched.join(', ')} ist keine Cloudflare-Zone hinterlegt. Lege die Zone unter Reverse Proxy → Einstellungen → Cloudflare an.`);
  }
  if (groups.length > 1) {
    const list = groups.map((g) => `${g.zone.name || g.zone.zoneId}: ${g.domains.join(', ')}`).join('; ');
    throw _httpError(`Das Zertifikat enthält Domains aus mehreren Cloudflare-Zonen (${list}). Lege pro Zone eine eigene Regel an.`);
  }
  const zone = groups[0].zone;
  const token = cloudflare.tokenForZone(zone, runtimeConfig);
  if (!token) throw _httpError(`Für die Cloudflare-Zone ${zone.name || zone.zoneId} ist kein API-Token hinterlegt.`);
  return { usesCf: true, cfToken: token, cfZoneId: zone.zoneId, zone };
}

// opts.onLog(line): acme.sh output, redacted, line by line.
async function requestLECert(domain, allDomains = [domain], opts = {}) {
  // Checked first: a missing zone is the admin's to fix, and must not end
  // up as a cryptic acme.sh failure.
  cfDnsChallengeFor(allDomains.length ? allDomains : [domain]);
  if (!fs.existsSync(ACME_SH)) throw new Error('acme.sh nicht gefunden');
  const { dir, cert, key } = certPaths(domain);
  fs.mkdirSync(dir, { recursive: true });
  // DNS-01 through the Cloudflare zone of the domains (Issue #2). All SANs
  // of one certificate must be in the same zone: acme.sh's dns_cf takes one
  // token + zone per run.
  const { usesCf, cfToken, cfZoneId } = cfDnsChallengeFor(allDomains.length ? allDomains : [domain]);
  const env = { ...process.env, HOME: '/root' };
  if (usesCf) { env.CF_Token = cfToken; env.CF_Zone_ID = cfZoneId; }

  // Create webroot directory if using webroot mode
  if (!usesCf) {
    try { fs.mkdirSync(ACME_WEBROOT, { recursive: true }); } catch (_) {}
  }

  const domainFlags = (allDomains.length ? allDomains : [domain]).flatMap((d) => ['-d', d]);
  // acme.sh needs a syntactically valid contact email to register a Let's
  // Encrypt account (rejects anything without a dotted domain part) — we
  // don't collect one from the admin, so derive one from the rule's own
  // domain, which always has a dot.
  const accountEmail = `admin@${domain}`;

  await new Promise((resolve, reject) => {
    const args = usesCf
      ? [ACME_SH, '--issue', '--dns', 'dns_cf', ...domainFlags, '--accountemail', accountEmail, '--server', 'letsencrypt']
      : [ACME_SH, '--issue', '--webroot', ACME_WEBROOT, ...domainFlags, '--accountemail', accountEmail, '--server', 'letsencrypt'];
    const p = spawn('sh', args, { env, stdio: 'pipe' });
    let out = '';
    let partial = '';
    const onData = (d) => {
      out += d;
      if (!opts.onLog) return;
      const lines = (partial + d).split(/\r?\n/);
      partial = lines.pop();
      for (const l of lines) if (l.trim()) opts.onLog(cloudflare.redact(l, runtimeConfig));
    };
    p.stdout.on('data', onData);
    p.stderr.on('data', onData);
    p.on('error', (e) => reject(new Error(`acme.sh konnte nicht gestartet werden: ${e.message}`)));
    p.on('close', code => {
      if (opts.onLog && partial.trim()) opts.onLog(cloudflare.redact(partial, runtimeConfig));
      if (code === 0 || code === 2) resolve(out);  // code 2 = already issued
      else reject(new Error(_acmeReason(cloudflare.redact(out, runtimeConfig)) || 'acme.sh fehlgeschlagen'));
    });
  });

  // Copy certs to hearth-certs dir. nginx's ssl_certificate needs the full
  // chain (leaf + intermediate), not just the leaf — otherwise strict TLS
  // clients that don't already have the intermediate cached (e.g. cloudflared)
  // fail with "unable to get local issuer certificate" even though browsers
  // tolerate it. --fullchain-file (not --cert-file) writes leaf+intermediate.
  await new Promise((resolve, reject) => {
    const args = [ACME_SH, '--install-cert', '-d', domain,
      '--fullchain-file', cert, '--key-file', key,
      '--reloadcmd', 'nginx -s reload 2>/dev/null || true'];
    const p = spawn('sh', args, { env, stdio: 'ignore' });
    p.on('close', code => code === 0 ? resolve() : reject(new Error('acme.sh install-cert fehlgeschlagen')));
  });
  // acme.sh overwrites the files in place (and keeps these paths for its
  // own renewals), so give them a new inode for nginx (see installCertFile).
  installCertFile(key, key);
  installCertFile(cert, cert);
}

// The line of acme.sh output that says why it failed (shown in the proxy
// list), else its last lines.
function _acmeReason(out) {
  const lines = String(out || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const hit = [...lines].reverse().find((l) => /error|invalid|fail|nxdomain|timeout|rate ?limit|unauthorized/i.test(l));
  return (hit || lines.slice(-3).join(' ')).replace(/^\[[^\]]*\]\s*/, '').slice(0, 400);
}

async function renewCertsIfNeeded() {
  if (!fs.existsSync(ACME_SH)) return;
  const all = [
    ...(runtimeConfig.proxyRules || []),
    ...(runtimeConfig.redirectRules || []),
    ...(runtimeConfig.notFoundHosts || []),
  ];
  const owned = new Set();
  for (const r of all.filter(r => r.certType === 'letsencrypt' && !r.awaitingCert)) {
    owned.add(r.domain);
    const info = getCertInfo(r.domain);
    if (info?.daysLeft != null && info.daysLeft < 30) {
      console.log(`[CERT] Renewing LE cert for ${r.domain} (${info.daysLeft} days left)`);
      await runTask({ kind: 'cert-renew', subject: r.domain, steps: ['cert'] },
        (h) => requestLECert(r.domain, allDomainsOf(r), { onLog: h.log }))
        .catch(e => { console.warn('[CERT] Renewal failed:', e.message); _certFailed(r.domain, e.message); });
    }
  }
  // Shared certificates (a wildcard used by several hosts) whose own host
  // is gone: renew them by the names they contain.
  const refs = new Set(all.filter(r => r.certType === 'shared' && r.certRef && !owned.has(r.certRef)).map(r => r.certRef));
  if (!refs.size) return;
  const onDisk = listReusableCerts();
  for (const ref of refs) {
    const c = onDisk.find((x) => x.ref === ref);
    if (!c || !c.isLE || c.daysLeft >= 30 || !c.names.includes(ref)) continue;
    console.log(`[CERT] Renewing shared LE cert ${ref} (${c.daysLeft} days left)`);
    await runTask({ kind: 'cert-renew', subject: ref, steps: ['cert'] },
      (h) => requestLECert(ref, [ref, ...c.names.filter((n) => n !== ref)], { onLog: h.log }))
      .catch(e => { console.warn('[CERT] Renewal failed:', e.message); _certFailed(ref, e.message); });
  }
}

async function ensureDefaultCert() {
  if (!certExists('_default')) {
    await generateSelfSignedCert('_default').catch(e => console.warn('[CERT]', e.message));
  }
}

async function ensureCertsForRules(rules) {
  for (const r of (rules || []).filter(r => r.enabled && !r.awaitingCert)) {
    if (r.certType === 'none') continue;
    if (r.certType === 'shared' && ruleCertKey(r) === r.certRef) continue;
    if (!r.certType || r.certType === 'self-signed') {
      // Regenerated every time so the SAN list always matches the rule's
      // current domain + extraDomains — cheap, no rate limits, no external calls.
      await generateSelfSignedCert(r.domain, allDomainsOf(r), true).catch(e => console.warn('[CERT]', e.message));
    } else if (!certExists(r.domain)) {
      // LE/custom cert missing (shouldn't normally happen) — fall back so nginx can still start.
      await generateSelfSignedCert(r.domain, allDomainsOf(r), true).catch(e => console.warn('[CERT]', e.message));
    }
  }
}

// ---------------------------------------------------------------------------
// Basic-Auth Verwaltung
// ---------------------------------------------------------------------------

function htpasswdPath(ruleId) {
  return path.join(AUTH_DIR, `${ruleId}.htpasswd`);
}

async function writeHtpasswd(ruleId, user, password) {
  fs.mkdirSync(AUTH_DIR, { recursive: true });
  const hash = await new Promise((resolve, reject) => {
    const p = spawn('openssl', ['passwd', '-apr1', password], { stdio: 'pipe' });
    let out = '';
    p.stdout.on('data', d => out += d);
    p.on('close', code => code === 0 ? resolve(out.trim()) : reject(new Error('htpasswd generation failed')));
  });
  fs.writeFileSync(htpasswdPath(ruleId), `${user}:${hash}\n`);
}

// ---------------------------------------------------------------------------
// Nginx-Konfiguration
// ---------------------------------------------------------------------------

// Shared proxy_pass + headers block, reused for the main location and every
// custom location — `target` differs, everything else stays identical.
function proxyPassBlock(target, { basicAuthLines = '', websockets = true } = {}) {
  return `${basicAuthLines}
        proxy_pass ${target};
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;${websockets ? `
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;` : ''}
        proxy_read_timeout 300;
        proxy_connect_timeout 300;
        proxy_send_timeout 300;`;
}

// Conservative "block common exploits" ruleset — blocks dotfile access
// (besides ACME challenges), common backup/VCS/config file extensions, and
// well-known exploit patterns in the query string.
const BLOCK_EXPLOITS_SNIPPET = `
    location ~ /\\.(?!well-known) { deny all; }
    location ~* \\.(git|env|htaccess|htpasswd|bak|sql|swp)$ { deny all; }
    if ($query_string ~ "(<|%3C).*script.*(>|%3E)") { return 403; }
    if ($query_string ~ "GLOBALS(=|\\[|%\\[0-9A-Z]{0,2})") { return 403; }
    if ($query_string ~ "_REQUEST(=|\\[|%\\[0-9A-Z]{0,2})") { return 403; }
    if ($query_string ~ "proc/self/environ") { return 403; }
    if ($query_string ~ "base64_(en|de)code\\(.*\\)") { return 403; }`;

function nginxConfForRule(rule) {
  const { cert, key } = certPaths(ruleCertKey(rule));
  const logFile = path.join(NGINX_LOG_DIR, `hearth-${rule.id}.log`);
  const ba = rule.basicAuth;
  const maxBody = rule.maxBodySize ? rule.maxBodySize.replace(/[^0-9kmgKMG]/g, '') : '';
  const serverNames = allDomainsOf(rule).join(' ');
  const websockets = rule.websockets !== false;
  // certType 'none' ("Kein HTTPS"): plain HTTP only, no TLS server block.
  const noTls = rule.certType === 'none';
  const forceSsl = !noTls && rule.forceSsl !== false;
  const http2 = !!rule.http2;

  // IP access control — validated here (not just at rule-save time) since
  // this is the actual point where values reach the nginx config file,
  // regardless of which route wrote the rule.
  const ipLines = [];
  (rule.ipDenylist || '').split(',').map(s => s.trim()).filter(s => IPV4_RE.test(s) || IPV6_RE.test(s)).forEach(ip => {
    ipLines.push(`    deny ${ip};`);
  });
  (rule.ipAllowlist || '').split(',').map(s => s.trim()).filter(s => IPV4_RE.test(s) || IPV6_RE.test(s)).forEach(ip => {
    ipLines.push(`    allow ${ip};`);
  });
  if ((rule.ipAllowlist || '').trim().length > 0) {
    ipLines.push('    deny all;');
  }

  // HSTS + other security headers (independent toggles)
  const hstsHeader = rule.hstsEnabled
    ? `\n    add_header Strict-Transport-Security "max-age=31536000${rule.hstsSubdomains ? '; includeSubDomains' : ''}" always;`
    : '';
  const secHeaders = rule.securityHeaders ? `
    add_header X-Frame-Options "SAMEORIGIN" always;
    add_header X-Content-Type-Options "nosniff" always;
    add_header Referrer-Policy "no-referrer-when-downgrade" always;` : '';

  const blockExploits = rule.blockExploits ? BLOCK_EXPLOITS_SNIPPET : '';

  // Static cache location
  const staticCache = rule.cacheStatic ? `
    location ~* \\.(css|js|png|jpg|jpeg|gif|ico|svg|woff|woff2|ttf|eot|webp)$ {
        proxy_pass ${rule.target};
        proxy_set_header Host $host;
        expires 7d;
        add_header Cache-Control "public, max-age=604800";
    }` : '';

  // Custom Locations (sub-path routing to other backends)
  const customLocations = (rule.locations || []).map((loc) => `
    location ${loc.path} {
        ${proxyPassBlock(loc.target, { websockets })}
    }`).join('\n');

  // Custom snippet (strip dangerous directives)
  const snippet = (rule.customSnippet || '')
    .split('\n').filter(l => !/^\s*(root|alias|include|load_module)\s/i.test(l)).join('\n');

  const basicAuthLines = ba?.enabled && ba?.user
    ? `auth_basic "Restricted";\n        auth_basic_user_file ${htpasswdPath(rule.id)};`
    : '';

  // When Force SSL is off, the HTTP server also serves real content, so it
  // needs the same IP allow/deny + exploit-blocking as the HTTPS block —
  // otherwise those protections would be silently bypassed over plain HTTP.
  const httpServer = `server {
    listen ${HTTP_PORT};
    server_name ${serverNames};
    location /.well-known/acme-challenge/ {
        root /var/www/acme;
    }
    ${forceSsl ? '' : ipLines.join('\n    ')}
    ${forceSsl ? '' : blockExploits}
    location / {
        ${forceSsl
          ? 'return 301 https://$host$request_uri;'
          : proxyPassBlock(rule.target, { basicAuthLines, websockets })}
    }
}`;

  const siteBody = `    access_log ${logFile} hearth_combined;
    ${maxBody ? `client_max_body_size ${maxBody};` : ''}
    ${noTls ? '' : hstsHeader}
    ${secHeaders}
    ${ipLines.join('\n    ')}
    ${blockExploits}
    ${staticCache}
    ${customLocations}
    location / {
        ${proxyPassBlock(rule.target, { basicAuthLines, websockets })}
        ${snippet}
    }`;

  if (noTls) {
    return `# Hearth Proxy: ${rule.id} (${serverNames}, HTTP only)
server {
    listen ${HTTP_PORT};
    server_name ${serverNames};
    location /.well-known/acme-challenge/ {
        root /var/www/acme;
    }
${siteBody}
}
`;
  }

  return `# Hearth Proxy: ${rule.id} (${serverNames})
${httpServer}
server {
    listen ${PROXY_PORT} ssl${http2 ? ' http2' : ''};
    server_name ${serverNames};
    ssl_certificate     ${cert};
    ssl_certificate_key ${key};
${siteBody}
}
`;
}

// Redirection Hosts — same domain/cert machinery as proxy rules, but the
// location block just returns a redirect instead of proxy_pass-ing anywhere.
function nginxConfForRedirect(rule) {
  const { cert, key } = certPaths(ruleCertKey(rule));
  const serverNames = allDomainsOf(rule).join(' ');
  const forceSsl = rule.forceSsl !== false;
  const http2 = !!rule.http2;
  const statusCode = [301, 302].includes(+rule.statusCode) ? +rule.statusCode : 301;
  const targetUrl = rule.targetUrl.replace(/\/$/, '');
  const redirectTarget = rule.preservePath ? `${targetUrl}$request_uri` : targetUrl;

  const hstsHeader = rule.hstsEnabled
    ? `\n    add_header Strict-Transport-Security "max-age=31536000${rule.hstsSubdomains ? '; includeSubDomains' : ''}" always;`
    : '';

  const httpServer = `server {
    listen ${HTTP_PORT};
    server_name ${serverNames};
    location /.well-known/acme-challenge/ {
        root /var/www/acme;
    }
    location / {
        ${forceSsl ? 'return 301 https://$host$request_uri;' : `return ${statusCode} ${redirectTarget};`}
    }
}`;

  return `# Hearth Redirect: ${rule.id} (${serverNames} -> ${rule.targetUrl})
${httpServer}
server {
    listen ${PROXY_PORT} ssl${http2 ? ' http2' : ''};
    server_name ${serverNames};
    ssl_certificate     ${cert};
    ssl_certificate_key ${key};
    ${hstsHeader}
    location / {
        return ${statusCode} ${redirectTarget};
    }
}
`;
}

// A "404 Host" claims a domain (with its own trusted cert) without proxying
// anywhere — useful to explicitly serve a clean 404 for a domain instead of
// falling through to nginx's self-signed `_default` catch-all, which breaks
// strict TLS clients like cloudflared (see nginxConfForRule's HSTS comment).
function nginxConfForNotFound(rule) {
  const { cert, key } = certPaths(ruleCertKey(rule));
  const serverNames = allDomainsOf(rule).join(' ');
  const http2 = !!rule.http2;
  const hstsHeader = rule.hstsEnabled
    ? `\n    add_header Strict-Transport-Security "max-age=31536000${rule.hstsSubdomains ? '; includeSubDomains' : ''}" always;`
    : '';

  return `# Hearth 404 Host: ${rule.id} (${serverNames})
server {
    listen ${HTTP_PORT};
    server_name ${serverNames};
    location /.well-known/acme-challenge/ {
        root /var/www/acme;
    }
    location / {
        return 404;
    }
}
server {
    listen ${PROXY_PORT} ssl${http2 ? ' http2' : ''};
    server_name ${serverNames};
    ssl_certificate     ${cert};
    ssl_certificate_key ${key};
    ${hstsHeader}
    location / {
        return 404;
    }
}
`;
}

function nginxConfForStream(rule) {
  const target = `${rule.forwardHost}:${rule.forwardPort}`;
  const listeners = rule.protocol === 'udp'
    ? [`listen ${rule.listenPort} udp;`]
    : rule.protocol === 'both'
      ? [`listen ${rule.listenPort};`, `listen ${rule.listenPort} udp;`]
      : [`listen ${rule.listenPort};`];
  return `# Hearth Stream: ${rule.id} (${rule.name || rule.listenPort})
${listeners.map(l => `server {\n    ${l}\n    proxy_pass ${target};\n}`).join('\n')}
`;
}

async function writeProxyConfigs(
  rules = runtimeConfig.proxyRules || [],
  redirects = runtimeConfig.redirectRules || [],
  notFoundHosts = runtimeConfig.notFoundHosts || [],
) {
  try {
    fs.mkdirSync(NGINX_PROXY_DIR, { recursive: true });
    for (const f of fs.readdirSync(NGINX_PROXY_DIR)) {
      fs.unlinkSync(path.join(NGINX_PROXY_DIR, f));
    }
    await ensureDefaultCert();
    await ensureCertsForRules(rules);
    await ensureCertsForRules(redirects);
    await ensureCertsForRules(notFoundHosts);
    // A host waiting for its first certificate stays off until it is there.
    const live = (r) => r.enabled && !r.awaitingCert;
    for (const r of (rules || []).filter(live)) {
      fs.writeFileSync(path.join(NGINX_PROXY_DIR, `${r.id}.conf`), nginxConfForRule(r));
    }
    for (const r of (redirects || []).filter(live)) {
      fs.writeFileSync(path.join(NGINX_PROXY_DIR, `redirect-${r.id}.conf`), nginxConfForRedirect(r));
    }
    for (const r of (notFoundHosts || []).filter(live)) {
      fs.writeFileSync(path.join(NGINX_PROXY_DIR, `404host-${r.id}.conf`), nginxConfForNotFound(r));
    }
  } catch (e) {
    console.warn('[PROXY] Konnte Nginx-Configs nicht schreiben:', e.message);
  }
}

async function writeStreamConfigs(streams = runtimeConfig.streamRules || []) {
  try {
    fs.mkdirSync(NGINX_STREAMS_DIR, { recursive: true });
    for (const f of fs.readdirSync(NGINX_STREAMS_DIR)) {
      fs.unlinkSync(path.join(NGINX_STREAMS_DIR, f));
    }
    for (const r of (streams || []).filter((r) => r.enabled)) {
      fs.writeFileSync(path.join(NGINX_STREAMS_DIR, `stream-${r.id}.conf`), nginxConfForStream(r));
    }
  } catch (e) {
    console.warn('[PROXY] Konnte Stream-Configs nicht schreiben:', e.message);
  }
}

function reloadNginx() {
  return new Promise((resolve) => {
    exec(process.env.HEARTH_NGINX_RELOAD || 'nginx -s reload 2>/dev/null', (err) => resolve(!err));
  });
}

function renderNginxBaseConfig() {
  const templatePath = '/etc/nginx/nginx.conf.template';
  if (!fs.existsSync(templatePath)) return; // already-rendered nginx.conf from an older image
  const rendered = fs.readFileSync(templatePath, 'utf8')
    .replace(/__HTTP_PORT__/g, HTTP_PORT)
    .replace(/__PROXY_PORT__/g, PROXY_PORT);
  fs.writeFileSync('/etc/nginx/nginx.conf', rendered);
}

async function startNginx() {
  const nginxBin = [process.env.HEARTH_NGINX_BIN, '/usr/sbin/nginx', '/usr/bin/nginx', '/sbin/nginx'].filter(Boolean).find(fs.existsSync);
  if (!nginxBin) {
    console.log('[PROXY] Nginx nicht gefunden – Reverse Proxy deaktiviert');
    return;
  }
  renderNginxBaseConfig();
  await writeProxyConfigs(runtimeConfig.proxyRules);
  await writeStreamConfigs(runtimeConfig.streamRules);
  _nginxProc = spawn(nginxBin, ['-g', 'daemon off;'], { stdio: ['ignore', 'pipe', 'pipe'] });
  _nginxProc.stderr.on('data', (d) => {
    const msg = d.toString().trim();
    if (msg && !msg.includes('signal process started')) console.warn('[NGINX]', msg);
  });
  _nginxProc.on('exit', (code) => {
    if (code !== null && code !== 0) {
      console.error(`[NGINX] Exited (code ${code}), restart in 3s`);
      setTimeout(startNginx, 3000);
    }
  });
  console.log(`\x1b[32m✓ Reverse Proxy (Nginx) HTTPS:${PROXY_PORT} HTTP:${HTTP_PORT}\x1b[0m`);
}

// ---------------------------------------------------------------------------
// Firewall-Helfer (exec in hearth-firewall Container)
// ---------------------------------------------------------------------------
const FW_CONTAINER = process.env.FW_CONTAINER || 'hearth-firewall';

async function fwExec(cmd) {
  return new Promise(async (resolve, reject) => {
    try {
      const c = docker.getContainer(FW_CONTAINER);
      const exec = await c.exec({
        Cmd: ['sh', '-c', cmd],
        AttachStdout: true,
        AttachStderr: true,
      });
      const stream = await exec.start({});
      let out = '';
      stream.on('data', (chunk) => {
        // Docker-Multiplex-Header (8 Byte) überspringen
        const text = chunk.slice(8).toString('utf8');
        out += text;
      });
      stream.on('end', () => resolve(out.trim()));
      stream.on('error', reject);
    } catch (e) { reject(e); }
  });
}

async function fwAvailable() {
  try {
    await docker.getContainer(FW_CONTAINER).inspect();
    return true;
  } catch (_) { return false; }
}

// network_mode: host means os.networkInterfaces() sees the HOST's real
// interfaces directly — used to auto-detect the LAN subnet(s) so the admin
// ports can be locked to them without the admin having to know or supply
// their own CIDR. Docker's own virtual interfaces are excluded by name
// (they're not "the LAN" and would produce nonsense 172.x-style rules).
function _netmaskToCidr(mask) {
  return mask.split('.').reduce((acc, o) => acc + ((parseInt(o, 10).toString(2).match(/1/g) || []).length), 0);
}
function _ipv4NetworkAddress(address, cidr) {
  const [a, b, c, d] = address.split('.').map(Number);
  const maskBits = cidr === 0 ? 0 : (~((1 << (32 - cidr)) - 1)) >>> 0;
  const addrInt  = ((a << 24) | (b << 16) | (c << 8) | d) >>> 0;
  const netInt   = (addrInt & maskBits) >>> 0;
  return [(netInt >>> 24) & 255, (netInt >>> 16) & 255, (netInt >>> 8) & 255, netInt & 255].join('.');
}
function getLocalLanCidrs() {
  const nets = os.networkInterfaces();
  const skip = /^(lo|docker|br-|veth|vxlan|virbr)/;
  const cidrs = new Set();
  for (const name of Object.keys(nets)) {
    if (skip.test(name)) continue;
    for (const net of nets[name] || []) {
      if (net.family !== 'IPv4' || net.internal || !net.netmask) continue;
      const cidr = _netmaskToCidr(net.netmask);
      if (cidr < 8 || cidr > 30) continue; // sanity bounds — skip anything degenerate
      cidrs.add(`${_ipv4NetworkAddress(net.address, cidr)}/${cidr}`);
    }
  }
  return [...cidrs];
}

// hearth-vpn isn't on host networking, so its own PostUp rule masquerades
// every VPN client to the container's own address on Docker's bridge
// network before that traffic ever reaches the host — getLocalLanCidrs()
// deliberately excludes docker/br-/veth interfaces, so without this, VPN
// clients could reach every other LAN device but not Hearth's own admin
// panel (the one port that's actually LAN-restricted). Detected per-install
// via the container's actual network rather than hardcoded, since Docker
// assigns that subnet dynamically. Returns null (no-op for the caller) if
// the VPN container/network doesn't exist — installs without VPN configured
// aren't affected.
async function getVpnBridgeCidr() {
  try {
    const info = await docker.getContainer(VPN_CONTAINER).inspect();
    for (const netName of Object.keys(info.NetworkSettings?.Networks || {})) {
      const subnet = (await docker.getNetwork(netName).inspect().catch(() => null))
        ?.IPAM?.Config?.[0]?.Subnet;
      if (subnet) return subnet;
    }
  } catch (_) {}
  return null;
}

// Locks a port to the detected LAN subnet(s), replacing ANY existing rule
// for that exact port (regardless of who created it or how broad it is —
// a stray "Anywhere" rule alongside a LAN-only one would still let the
// port through from anywhere, since ufw ALLOW rules for the same port are
// evaluated as OR'd). Skips entirely if no LAN subnet could be detected,
// rather than risk locking the admin out with an empty rule set.
async function enforceLanOnlyPort(port, tag) {
  const lanCidrs = getLocalLanCidrs();
  const vpnCidr = await getVpnBridgeCidr();
  if (vpnCidr && !lanCidrs.includes(vpnCidr)) lanCidrs.push(vpnCidr);
  if (!lanCidrs.length) return;
  const numbered = await fwExec('ufw status numbered').catch(() => '');
  const lines = numbered.split('\n').filter(l => /^\[/.test(l.trim()));
  const portRe = new RegExp(`\\b${port}/tcp\\b`);
  const matching = lines.filter(l => portRe.test(l));
  const alreadyCorrect =
    matching.length === lanCidrs.length &&
    lanCidrs.every((cidr) => matching.some((l) => l.includes(cidr)));
  if (alreadyCorrect) return;

  const nums = matching
    .map((l) => parseInt((l.match(/\[\s*(\d+)\]/) || [])[1], 10))
    .filter(Boolean)
    .sort((a, b) => b - a);
  for (const num of nums) {
    await fwExec(`echo y | ufw delete ${num}`).catch(() => {});
  }
  for (const cidr of lanCidrs) {
    await fwExec(`ufw allow from ${cidr} to any port ${port} proto tcp comment ${tag}`).catch(() => {});
  }
}

// Newer Docker versions (28+) reassert `iptables -P FORWARD DROP` themselves
// on every dockerd startup as part of their own default hardening — this
// happens independently of ufw and of Hearth's own lifecycle (host reboots,
// docker.io package updates, a manual `systemctl restart docker`), so a
// boot-time fix alone only catches it if Hearth itself restarts at the same
// time. Re-asserting on an interval makes this self-healing regardless of
// what triggered the drift. Also covers the related case where ufw's rule
// file and the live kernel chains fall out of sync (`ufw status` only ever
// reads the file, so it can't detect that on its own).
//
// Also (re-)enforces the admin ports as LAN-only every cycle — not just at
// boot — so a rule change made outside Hearth (or a fresh install that
// never had one at all) gets locked down within one resync interval rather
// than staying open indefinitely.
let _lastFwResyncOk = null;
async function resyncFirewall(reason) {
  if (!(await fwAvailable())) return false;
  try {
    await fwExec('ufw --force reload');
    await fwExec('iptables -P FORWARD ACCEPT').catch(() => {});
    await enforceLanOnlyPort(PORT, 'hearth-admin-port-lan').catch((e) => console.warn('[FW] admin port lock failed:', e.message));
    await enforceLanOnlyPort(ADMIN_HTTPS_PORT, 'hearth-admin-https-port-lan').catch((e) => console.warn('[FW] admin https port lock failed:', e.message));
    if (_lastFwResyncOk === false) console.log(`[FW] resync recovered (${reason})`);
    _lastFwResyncOk = true;
    return true;
  } catch (e) {
    _lastFwResyncOk = false;
    console.warn(`[FW] resync failed (${reason}):`, e.message);
    return false;
  }
}

function fwError(msg, statusCode = 400) {
  const e = new Error(msg);
  e.statusCode = statusCode;
  return e;
}

// ---- Aliases: named, reusable IP/network or port lists (referenced as "@Name") ----
const ALIAS_NAME_RE = /^[A-Za-z0-9_-]+$/;

function isValidNetworkLiteral(v) {
  if (!v) return false;
  if (IPV4_RE.test(v)) return v.split('/')[0].split('.').every(o => Number(o) <= 255);
  if (v.includes(':') && IPV6_RE.test(v)) return true;
  return false;
}

function isValidPortToken(v) {
  return /^\d{1,5}(:\d{1,5})?$/.test(v) && v.split(':').every(n => Number(n) <= 65535);
}

function isValidAliasMember(v, kind) {
  return kind === 'port' ? isValidPortToken(v) : isValidNetworkLiteral(v);
}

// "any" / "@AliasName" / a literal IPv4/IPv6(+CIDR) value — used for From/To
function isValidEndpoint(str) {
  const v = String(str ?? '').trim();
  if (!v || v === 'any') return true;
  if (v.startsWith('@')) return v.length > 1;
  return isValidNetworkLiteral(v);
}

// "any" / "@AliasName" / a port number, range, or comma-list — used for Port
function isValidPortSpec(str) {
  const v = String(str ?? '').trim();
  if (!v || v === 'any') return true;
  if (v.startsWith('@')) return v.length > 1;
  return v.split(',').every(t => isValidPortToken(t.trim()));
}

// Resolves a From/To/Port token to its member list: "@Name" → alias members, else itself
function resolveAliasMembers(token, kind, aliases) {
  const raw = String(token ?? '').trim();
  if (!raw || raw === 'any') return ['any'];
  if (raw.startsWith('@')) {
    const name = raw.slice(1);
    const alias = (aliases || []).find(a => a.kind === kind && a.name === name);
    if (!alias) throw fwError(`Unknown ${kind} alias @${name}`);
    return alias.members;
  }
  return raw.split(',').map(t => t.trim()).filter(Boolean);
}

function buildUfwCmds(rule, aliases) {
  const action    = String(rule.action).replace(/[^a-z]/gi, '');
  const direction = String(rule.direction) === 'out' ? 'out' : 'in';
  const iface     = rule.iface ? String(rule.iface).replace(/[^a-z0-9]/gi, '') : '';
  const proto     = rule.proto && rule.proto !== 'any' ? String(rule.proto).replace(/[^a-z]/gi, '') : '';
  const id        = String(rule.id).replace(/[^a-z0-9]/gi, '');

  const froms = resolveAliasMembers(rule.from, 'network', aliases);
  const tos   = resolveAliasMembers(rule.to,   'network', aliases);
  const ports = resolveAliasMembers(rule.port, 'port',    aliases);

  if (froms.length * tos.length * ports.length > 100) {
    throw fwError('Alias expansion exceeds 100 rules — narrow the alias members');
  }

  const cmds = [];
  for (const from of froms) {
    for (const to of tos) {
      for (const port of ports) {
        const f = from !== 'any' ? String(from).replace(/[^a-f0-9\.:/]/gi, '') : '';
        const t = to   !== 'any' ? String(to  ).replace(/[^a-f0-9\.:/]/gi, '') : '';
        const p = port !== 'any' ? String(port).replace(/[^0-9:]/g, '') : '';
        let cmd = `ufw ${action}`;
        if (direction === 'out') cmd += ' out';
        if (iface) cmd += ` on ${iface}`;
        if (f) cmd += ` from ${f}`;
        cmd += t ? ` to ${t}` : ' to any';
        if (p) cmd += ` port ${p}`;
        if (proto) cmd += ` proto ${proto}`;
        cmd += ` comment "hearth-rule-${id}"`;
        cmds.push(cmd);
      }
    }
  }
  return cmds;
}

// Returns a list of { id, error } for rules that failed to apply (e.g. a dangling
// alias reference) — callers should surface these instead of assuming ok:true
// means every rule actually made it into ufw.
async function syncFirewallRules(rules) {
  if (!await fwAvailable()) return [];
  const aliases = runtimeConfig.firewallAliases || [];
  const numbered = await fwExec('ufw status numbered').catch(() => '');
  const lines = numbered.split('\n').filter(l => /^\[/.test(l.trim()));
  // Find and delete existing hearth-managed rules in reverse order
  const managed = lines
    .filter(l => l.includes('hearth-rule-'))
    .map(l => parseInt((l.match(/\[\s*(\d+)\]/) || [])[1]))
    .filter(Boolean)
    .sort((a, b) => b - a);
  for (const num of managed) {
    await fwExec(`echo y | ufw delete ${num}`).catch(() => {});
  }
  // Re-add all rules in new order, skipping disabled ones
  const warnings = [];
  for (const rule of (rules || [])) {
    if (rule.enabled === false) continue;
    try {
      for (const cmd of buildUfwCmds(rule, aliases)) {
        await fwExec(cmd).catch(e => warnings.push({ id: rule.id, error: e.message }));
      }
    } catch (e) { warnings.push({ id: rule.id, error: e.message }); }
  }
  if (warnings.length) console.warn('[FW] sync warnings:', warnings);
  return warnings;
}

// ---------------------------------------------------------------------------
// Monitoring-Hilfsfunktionen
// ---------------------------------------------------------------------------

// CPU-Auslastung über /proc/stat (Linux-only, graceful fallback)
function _readProcStat() {
  try {
    const line = fs.readFileSync('/proc/stat', 'utf8').split('\n')[0];
    const v = line.split(/\s+/).slice(1).map(Number);
    return { user: v[0], nice: v[1], system: v[2], idle: v[3], iowait: v[4] || 0, irq: v[5] || 0, soft: v[6] || 0 };
  } catch (_) { return null; }
}
function getCpuPercent() {
  const curr = _readProcStat();
  if (!curr) return null;
  if (!_cpuPrev) { _cpuPrev = curr; return 0; }
  const sum = (s) => s.user + s.nice + s.system + s.idle + s.iowait + s.irq + s.soft;
  const totalDiff = sum(curr) - sum(_cpuPrev);
  const idleDiff = (curr.idle + curr.iowait) - (_cpuPrev.idle + _cpuPrev.iowait);
  _cpuPrev = curr;
  return totalDiff === 0 ? 0 : Math.max(0, Math.min(100, Math.round((1 - idleDiff / totalDiff) * 100)));
}
// Ersten Sample nehmen damit die nächste Abfrage einen sinnvollen Delta hat
_cpuPrev = _readProcStat();

// Disk info: query host filesystem mounted at /host (read-only), fall back to own mounts.
// Uses POSIX df (-P) which works with both BusyBox (Alpine) and GNU coreutils.
function getDiskInfo() {
  return new Promise((resolve) => {
    const useHost = fs.existsSync('/host/proc');
    // BusyBox df does not support --output or -x; use POSIX format and filter in JS.
    exec('df -P -B1 2>/dev/null', (err, stdout) => {
      if (err || !stdout) return resolve([]);
      const SKIP_FS = /^(tmpfs|devtmpfs|shm|udev|overlay|squashfs|none|rootfs|cgroupfs)/;
      try {
        // Collect all candidates, then deduplicate: keep shortest mount path per device
        // so bind-mounts of the same partition don't create duplicate entries.
        const byDevice = new Map();
        for (const line of stdout.trim().split('\n').slice(1)) {
          const p = line.trim().split(/\s+/);
          if (p.length < 6) continue;
          const [fsName, , , , , mountRaw] = p;
          const total = +p[1], used = +p[2], avail = +p[3];
          if (SKIP_FS.test(fsName) || total === 0 || isNaN(total)) continue;

          // In host mode: only accept mounts inside /host, strip the prefix.
          // In container-only mode: accept everything remaining.
          let mount;
          if (useHost) {
            if (!mountRaw.startsWith('/host')) continue;
            mount = mountRaw.replace(/^\/host/, '') || '/';
          } else {
            mount = mountRaw;
          }

          const prev = byDevice.get(fsName);
          if (!prev || mount.length < prev.mount.length) {
            byDevice.set(fsName, { fs: fsName, total, used, avail, mount });
          }
        }
        resolve([...byDevice.values()]);
      } catch (_) { resolve([]); }
    });
  });
}

// Netzwerk-Durchsatz via /proc/net/dev (Delta zwischen Abfragen)
function getNetworkRate() {
  try {
    const lines = fs.readFileSync('/proc/net/dev', 'utf8').trim().split('\n').slice(2);
    const now = {};
    for (const line of lines) {
      const p = line.trim().split(/\s+/);
      const name = p[0].replace(':', '');
      if (name === 'lo') continue;
      now[name] = { rx: +p[1], tx: +p[9] };
    }
    const ts = Date.now();
    let rxBps = 0, txBps = 0;
    if (_netPrev && ts > _netPrevTs) {
      const dt = (ts - _netPrevTs) / 1000;
      for (const [n, v] of Object.entries(now)) {
        if (_netPrev[n]) {
          rxBps += Math.max(0, v.rx - _netPrev[n].rx) / dt;
          txBps += Math.max(0, v.tx - _netPrev[n].tx) / dt;
        }
      }
    }
    _netPrev = now; _netPrevTs = ts;
    return { rxMbps: (rxBps * 8) / 1e6, txMbps: (txBps * 8) / 1e6 };
  } catch (_) { return { rxMbps: 0, txMbps: 0 }; }
}

// Temperaturen via /sys/class/thermal oder /sys/class/hwmon
function getTemperatures() {
  const temps = [];
  const readTemp = (filePath) => {
    try { const v = +fs.readFileSync(filePath, 'utf8').trim() / 1000; return (v > 0 && v < 200) ? Math.round(v * 10) / 10 : null; } catch (_) { return null; }
  };
  try {
    const thermalBase = '/sys/class/thermal';
    if (fs.existsSync(thermalBase)) {
      for (const zone of fs.readdirSync(thermalBase).filter((z) => z.startsWith('thermal_zone'))) {
        try {
          const val = readTemp(`${thermalBase}/${zone}/temp`);
          const label = fs.readFileSync(`${thermalBase}/${zone}/type`, 'utf8').trim();
          if (val !== null) temps.push({ label, value: val });
        } catch (_) {}
      }
    }
  } catch (_) {}
  if (temps.length === 0) {
    try {
      const hwBase = '/sys/class/hwmon';
      if (fs.existsSync(hwBase)) {
        for (const hw of fs.readdirSync(hwBase)) {
          try {
            const name = fs.readFileSync(`${hwBase}/${hw}/name`, 'utf8').trim();
            for (const f of fs.readdirSync(`${hwBase}/${hw}`).filter((f) => /^temp\d+_input$/.test(f))) {
              const val = readTemp(`${hwBase}/${hw}/${f}`);
              if (val !== null) temps.push({ label: name, value: val });
            }
          } catch (_) {}
        }
      }
    } catch (_) {}
  }
  return temps;
}

// ---------------------------------------------------------------------------
// Port-Konflikt Auflösung
// ---------------------------------------------------------------------------
// Host-Ports gestoppter Container kommen aus inspect (die Liste nennt sie nur
// bei laufenden). Die Bindings einer Container-Id ändern sich nicht, daher
// genügt ein Cache je Id.
const _portBindCache = new Map();
async function _usedHostPorts({ exclude } = {}) {
  const own = [
    { port: PORT, label: 'Hearth' },
    { port: GUEST_PORT, label: 'Hearth (Gäste-Ansicht)' },
    { port: HTTP_PORT, label: 'Hearth (Proxy HTTP)' },
    { port: PROXY_PORT, label: 'Hearth (Proxy HTTPS)' },
  ];
  let list = [];
  let dockerOk = true;
  try { list = await docker.listContainers({ all: true }); } catch (_) { dockerOk = false; }
  list = list.filter((c) => c.Id !== exclude);
  const todo = list.filter((c) => c.State !== 'running' && !_portBindCache.has(c.Id));
  for (let i = 0; i < todo.length; i += 8) {
    await Promise.all(todo.slice(i, i + 8).map(async (c) => {
      try { _portBindCache.set(c.Id, portsLib.containerPorts({}, await docker.getContainer(c.Id).inspect())); } catch (_) { /* weg oder kaputt */ }
    }));
  }
  if (dockerOk) {
    const live = new Set(list.map((c) => c.Id));
    for (const id of _portBindCache.keys()) if (!live.has(id) && id !== exclude) _portBindCache.delete(id);
  }
  const containers = list.map((c) => {
    const ports = portsLib.containerPorts(c, null);
    if (c.State !== 'running') for (const n of _portBindCache.get(c.Id) || []) ports.add(n);
    return { name: ((c.Names && c.Names[0]) || '').replace(/^\//, '') || c.Id.slice(0, 12), running: c.State === 'running', ports };
  });
  return { used: portsLib.usedMap(own, containers), dockerOk };
}

async function findFreeHostPort(desired, { exclude, taken } = {}) {
  const want = portsLib.validPort(parseInt(desired, 10));
  if (!want) return Math.max(1, parseInt(desired, 10) || 8080);
  try {
    const { used } = await _usedHostPorts({ exclude });
    for (const n of taken || []) if (!used.has(n)) used.set(n, { by: 'request', name: '' });
    const r = await portsLib.nextFree(want, used);
    return r.port || want;
  } catch (_) { return want; }
}

// `exclude`: Id des Containers, der gerade neu erstellt wird – seine eigenen
// Ports gelten nicht als belegt. Ports derselben Anfrage blockieren sich
// gegenseitig, damit nicht zwei Zeilen denselben freien Port bekommen.
async function resolvePortConflicts(ports, { exclude } = {}) {
  const resolved = [];
  const taken = new Set();
  for (const p of (ports || [])) {
    if (!p.host || !p.container) { resolved.push(p); continue; }
    const free = await findFreeHostPort(p.host, { exclude, taken });
    taken.add(Number(free));
    resolved.push({ ...p, host: String(free), _autoAssigned: free !== Number(p.host) });
  }
  return resolved;
}

// ---------------------------------------------------------------------------
// Docker Registry Manifest API — holt ExposedPorts, Volumes, Env ohne Pull
// ---------------------------------------------------------------------------
async function getRegistryImageConfig(ns, name, tag = 'latest') {
  try {
    const tokenRes = await fetch(
      `https://auth.docker.io/token?service=registry.docker.io&scope=repository:${ns}/${name}:pull`,
      { signal: AbortSignal.timeout(8000) }
    );
    if (!tokenRes.ok) return null;
    const { token } = await tokenRes.json();

    const manifestRes = await fetch(
      `https://registry-1.docker.io/v2/${ns}/${name}/manifests/${tag}`,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: [
            'application/vnd.oci.image.index.v1+json',
            'application/vnd.docker.distribution.manifest.list.v2+json',
            'application/vnd.oci.image.manifest.v1+json',
            'application/vnd.docker.distribution.manifest.v2+json',
          ].join(', '),
        },
        signal: AbortSignal.timeout(8000),
      }
    );
    if (!manifestRes.ok) return null;
    const manifest = await manifestRes.json();

    let configDigest;
    if (manifest.manifests) {
      // Manifest-Liste → linux/amd64 bevorzugen
      const pick = manifest.manifests.find(
        m => m.platform?.os === 'linux' && m.platform?.architecture === 'amd64'
      ) || manifest.manifests.find(m => m.platform?.os === 'linux') || manifest.manifests[0];
      const platRes = await fetch(
        `https://registry-1.docker.io/v2/${ns}/${name}/manifests/${pick.digest}`,
        {
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/vnd.oci.image.manifest.v1+json,application/vnd.docker.distribution.manifest.v2+json',
          },
          signal: AbortSignal.timeout(8000),
        }
      );
      if (!platRes.ok) return null;
      configDigest = (await platRes.json()).config?.digest;
    } else {
      configDigest = manifest.config?.digest;
    }
    if (!configDigest) return null;

    const blobRes = await fetch(
      `https://registry-1.docker.io/v2/${ns}/${name}/blobs/${configDigest}`,
      { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(8000) }
    );
    if (!blobRes.ok) return null;
    const blob = await blobRes.json();
    const cfg  = blob.config || blob.Config || {};

    // System-Env-Vars herausfiltern — nur appspezifische behalten
    const SYSTEM_PREFIXES = ['PATH', 'HOME', 'LANG', 'LC_', 'TERM', 'SHELL', 'SHLVL',
      'NODE_', 'NPM_', 'YARN_', 'JAVA_', 'JRE_', 'JDK_', 'PYTHON', 'PIP_',
      'GOLANG', 'GOPATH', 'GOROOT', 'RUBY_', 'GEM_', 'PHP_', 'COMPOSER_'];
    const env = (cfg.Env || []).filter(e => {
      const key = e.split('=')[0];
      return !SYSTEM_PREFIXES.some(p => key === p || key.startsWith(p));
    });

    return {
      ports:   Object.keys(cfg.ExposedPorts || {}),
      volumes: Object.keys(cfg.Volumes      || {}),
      env,
    };
  } catch (_) { return null; }
}

// Sucht in der full_description nach docker-compose- oder docker-run-Beispielen
function extractDockerSnippets(fullDesc) {
  let composeSnippet = null;
  let dockerRunSnippet = null;

  // Compose: Codeblock der 'services:' enthält
  const codeBlocks = [...fullDesc.matchAll(/```[^\n]*\n([\s\S]*?)```/g)].map(m => m[1]);
  for (const block of codeBlocks) {
    if (!composeSnippet && /^\s*services\s*:/m.test(block)) composeSnippet = block.trim();
    if (!dockerRunSnippet && /^\s*docker\s+run\b/m.test(block)) dockerRunSnippet = block.trim();
  }
  // Fallback: inline docker run ohne Codeblock
  if (!dockerRunSnippet) {
    const m = fullDesc.match(/`(docker run[^`\n]{10,})`/);
    if (m) dockerRunSnippet = m[1].trim();
  }
  return { composeSnippet, dockerRunSnippet };
}

// ---------------------------------------------------------------------------
// Docker Hub Logo-Cache (lädt einmalig herunter, speichert lokal)
// ---------------------------------------------------------------------------
// Hilfsfunktion: versucht ein Icon von mehreren Quellen zu laden.
// Reihenfolge: Docker Hub logo_url → selfhst/icons CDN → dashboard-icons CDN
async function _fetchIconBuffer(ns, name, explicitSlug) {
  // Slug-Kandidaten: explizit > name > name ohne Suffixe > namespace
  const nameLower = name.toLowerCase();
  const stripped  = nameLower.replace(/-(ce|ee|oss|community|server|docker|app|ui)$/i, '');
  const slugs = [...new Set([
    explicitSlug,
    nameLower,
    stripped !== nameLower ? stripped : null,
    ns !== 'library' ? ns.toLowerCase() : null,
  ].filter(Boolean))];

  const SELFHST = 'https://cdn.jsdelivr.net/gh/selfhst/icons/png';
  const DASH    = 'https://cdn.jsdelivr.net/gh/walkxcode/dashboard-icons/png';

  // Quellen in Priorität
  const sources = [];

  // 1. Docker Hub logo_url (sofern vorhanden)
  try {
    const hubRes = await fetch(`https://hub.docker.com/v2/repositories/${ns}/${name}/`,
      { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(5000) });
    if (hubRes.ok) {
      const info = await hubRes.json();
      const url  = info.logo_url?.large || info.logo_url?.small;
      if (url) sources.push(url);
    }
  } catch (_) {}

  // 2. selfhst/icons + dashboard-icons für jeden Slug-Kandidaten
  for (const slug of slugs) {
    sources.push(`${SELFHST}/${slug}.png`, `${DASH}/${slug}.png`);
  }

  for (const url of sources) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
      if (!r.ok) continue;
      const ct = r.headers.get('content-type') || '';
      if (!ct.startsWith('image/')) continue;
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length < 200) continue; // Leere / Fehler-Placeholder überspringen
      return { buffer: buf, contentType: ct };
    } catch (_) {}
  }
  return null;
}

app.get('/api/dockerhub/logo', asyncHandler(async (req, res) => {
  const raw  = (req.query.image || '').split(':')[0].trim();
  const slug = (req.query.slug || '').trim() || null; // optionaler expliziter Slug
  if (!raw) return res.status(400).json({ error: 'image required' });

  // Letztes Segment des Image-Namens (z. B. "jellyfin" aus "linuxserver/jellyfin")
  const rawParts = raw.split('/');
  const name = rawParts[rawParts.length - 1];
  const ns   = rawParts.length > 1 ? rawParts[rawParts.length - 2] : 'library';
  const cacheKey = (slug || `${ns}-${name}`).replace(/[^a-z0-9_-]/gi, '_');

  const cacheDir  = path.join(FILES_ROOT, '.hearth-cache', 'logos');
  const cacheMeta = path.join(cacheDir, `${cacheKey}.json`);
  const cacheImg  = path.join(cacheDir, `${cacheKey}.img`);

  // Mitgelieferte Icons für Apps, die die Icon-Sammlungen nicht kennen
  const bundled = path.join(__dirname, 'public', 'img', 'apps', `${(slug || name).toLowerCase().replace(/[^a-z0-9_-]/g, '_')}.png`);
  if (fs.existsSync(bundled)) {
    res.setHeader('Cache-Control', 'public, max-age=604800');
    return res.sendFile(bundled);
  }

  // Cache-Hit
  if (fs.existsSync(cacheImg) && fs.existsSync(cacheMeta)) {
    try {
      const { contentType, notFound } = JSON.parse(fs.readFileSync(cacheMeta, 'utf8'));
      if (notFound) return res.status(404).end();
      res.setHeader('Content-Type', contentType || 'image/png');
      res.setHeader('Cache-Control', 'public, max-age=604800');
      return res.sendFile(cacheImg);
    } catch (_) {}
  }

  fs.mkdirSync(cacheDir, { recursive: true });

  const result = await _fetchIconBuffer(ns, name, slug);
  if (!result) {
    // Negative-Cache: 1 Tag kein Retry, verhindert Spam bei jedem Seitenaufruf
    fs.writeFileSync(cacheMeta, JSON.stringify({ notFound: true, ts: Date.now() }));
    return res.status(404).end();
  }

  fs.writeFileSync(cacheImg,  result.buffer);
  fs.writeFileSync(cacheMeta, JSON.stringify({ contentType: result.contentType, ts: Date.now() }));

  res.setHeader('Content-Type', result.contentType);
  res.setHeader('Cache-Control', 'public, max-age=604800');
  res.send(result.buffer);
}));

// ---------------------------------------------------------------------------
// Docker Hub Metadaten-Proxy (vermeidet CORS im Browser)
// ---------------------------------------------------------------------------
app.get(
  '/api/dockerhub/info',
  requireAuth,
  asyncHandler(async (req, res) => {
    const rawWithTag = (req.query.image || '').trim();
    const raw        = rawWithTag.split(':')[0];
    if (!raw) return res.status(400).json({ error: 'image required' });

    const parts = raw.split('/');
    const [ns, name] = parts.length === 1 ? ['library', parts[0]] : [parts[0], parts[1]];

    const tag = rawWithTag.includes(':') ? rawWithTag.split(':')[1] : 'latest';

    try {
      const [hubRes, imgCfg] = await Promise.all([
        fetch(`https://hub.docker.com/v2/repositories/${ns}/${name}/`,
          { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(6000) }),
        getRegistryImageConfig(ns, name, tag),
      ]);
      if (!hubRes.ok) return res.json({ found: false });
      const d = await hubRes.json();

      const { composeSnippet, dockerRunSnippet } = extractDockerSnippets(d.full_description || '');

      res.json({
        found:      true,
        image:      ns === 'library' ? name : `${ns}/${name}`,
        description: (d.description || '').slice(0, 280),
        pullCount:  d.pull_count  || 0,
        starCount:  d.star_count  || 0,
        isOfficial: !!d.is_official,
        logoUrl:    d.logo_url?.large || null,
        // Konfiguration aus Registry-Manifest
        ports:   imgCfg?.ports   || [],
        volumes: imgCfg?.volumes || [],
        env:     imgCfg?.env     || [],
        // Snippets aus der README für den Full-Editor
        composeSnippet,
        dockerRunSnippet,
      });
    } catch (_) {
      res.json({ found: false });
    }
  })
);

// ---------------------------------------------------------------------------
// Monitor-Endpoint (Admin)
// ---------------------------------------------------------------------------
// Die Übersicht fragt alle 2 s. `df` (eigener Prozess) und docker.info() (der
// teuerste Docker-Aufruf, hier nur für die Versionsnummer) laufen deshalb nicht
// jedes Mal: Belegung höchstens alle 12 s, Docker-Version einmal pro Stunde
// (nach einem Fehler wieder nach einer Minute).
const DISK_INFO_CACHE_MS = 12_000;
let _diskInfoCache = { data: null, ts: 0, pending: null };
function getDiskInfoCached() {
  const now = Date.now();
  if (_diskInfoCache.data && now - _diskInfoCache.ts < DISK_INFO_CACHE_MS) return Promise.resolve(_diskInfoCache.data);
  if (!_diskInfoCache.pending) {
    _diskInfoCache.pending = getDiskInfo()
      .then((data) => { _diskInfoCache = { data, ts: Date.now(), pending: null }; return data; })
      .catch((e) => { _diskInfoCache.pending = null; throw e; });
  }
  return _diskInfoCache.pending;
}
let _dockerVersion = { value: null, ts: 0 };
async function getDockerVersionCached() {
  const age = Date.now() - _dockerVersion.ts;
  if (_dockerVersion.ts && age < (_dockerVersion.value ? 60 * 60e3 : 60e3)) return _dockerVersion.value;
  _dockerVersion.ts = Date.now();
  try { _dockerVersion.value = (await docker.info()).ServerVersion || null; } catch (_) { _dockerVersion.value = null; }
  return _dockerVersion.value;
}

app.get(
  '/api/monitor',
  requireAuth,
  asyncHandler(async (req, res) => {
    const [disks, allContainers, dockerVersion] = await Promise.all([
      getDiskInfoCached(),
      docker.listContainers({ all: true }).catch(() => []),
      getDockerVersionCached(),
    ]);
    // Interne Hearth-Container aus der Zählung ausschließen
    const userContainers = allContainers.filter(
      (c) => String((c.Labels || {})['hearth.self']).toLowerCase() !== 'true'
    );

    res.json({
      mem: { total: os.totalmem(), free: os.freemem(), used: os.totalmem() - os.freemem() },
      cpu: { percent: getCpuPercent(), cores: os.cpus().length, model: os.cpus()[0]?.model || '' },
      disks,
      net: getNetworkRate(),
      temps: getTemperatures(),
      system: {
        hostname: os.hostname(),
        uptime: os.uptime(),
        loadavg: os.loadavg(),
        containers: userContainers.length,
        running: userContainers.filter((c) => c.State === 'running').length,
        dockerVersion,
        platform: os.platform(),
      },
      ts: Date.now(),
    });
  })
);

// ---------------------------------------------------------------------------
// Reverse-Proxy API
// ---------------------------------------------------------------------------
// Each rule carries the Cloudflare zone its domain belongs to (or null).
function _withCfZone(rules) {
  const zones = runtimeConfig.cfZones || [];
  let onDisk = null;
  return (rules || []).map((r) => {
    const z = cloudflare.zoneForDomain(r.domain, zones);
    // Which certificate serves the row (name + expiry), for the list.
    let cert = null;
    if (r.certType !== 'none' && !r.awaitingCert) {
      onDisk = onDisk || certsLib.scanCerts(CERTS_DIR);
      const c = onDisk.find((x) => x.ref === ruleCertKey(r));
      if (c) cert = { ref: c.ref, names: c.names, notAfter: c.notAfter, daysLeft: c.daysLeft, selfSigned: c.selfSigned };
    }
    return { ...r, cfZoneName: z ? (z.name || z.zoneId) : null, cert };
  });
}

// --- Certificates on disk -------------------------------------------------
app.get('/api/certs', requireAuth, (req, res) => {
  const all = [
    ...(runtimeConfig.proxyRules || []), ...(runtimeConfig.redirectRules || []), ...(runtimeConfig.notFoundHosts || []),
  ];
  res.json(listReusableCerts().map((c) => ({
    ...c, usedBy: all.filter((r) => ruleCertKey(r) === c.ref && r.certType !== 'none').map((r) => r.domain),
  })));
});

// Certificates that can serve the given domains, best first.
app.get('/api/certs/match', requireAuth, (req, res) => {
  const domains = String(req.query.domains || '').split(',').map((d) => d.trim()).filter(Boolean).slice(0, 50);
  res.json(certsLib.matchCerts(listReusableCerts(), domains));
});

// --- Let's Encrypt as a task ----------------------------------------------
const _CERT_LISTS = { rules: 'proxyRules', redirects: 'redirectRules', '404hosts': 'notFoundHosts' };

function _ruleIn(listKey, id) {
  return (runtimeConfig[listKey] || []).find((r) => r.id === id) || null;
}
function _patchRuleIn(listKey, id, patch) {
  saveConfig({ [listKey]: (runtimeConfig[listKey] || []).map((r) => (r.id === id ? { ...r, ...patch } : r)) });
}

// Requests a certificate for a rule as a task with steps: DNS record
// (proxy hosts with Cloudflare sync), certificate, nginx reload. Returns
// { task, done }. A new host (awaitingCert) goes live only on success;
// an existing host keeps its current certificate if this fails.
function startCertTask(listKey, id) {
  const rule = _ruleIn(listKey, id);
  if (!rule) throw _httpError('Regel nicht gefunden', 404);
  const running = _tasks.findRunning('cert', (m) => m.list === listKey && m.id === id);
  if (running) throw Object.assign(_httpError('Für diesen Host wird gerade schon ein Zertifikat geholt.', 409), { taskId: running.id });
  const withDns = listKey === 'proxyRules' && !!rule.cfSync && (runtimeConfig.cfZones || []).length > 0;
  const steps = [...(withDns ? ['dns'] : []), 'cert', 'reload'];
  const task = _tasks.create({ kind: 'cert', subject: rule.domain, steps, meta: { list: listKey, id } });
  _patchRuleIn(listKey, id, { certState: 'pending', certError: null, certTaskId: task.id });
  const done = (async () => {
    try {
      const current = _ruleIn(listKey, id) || rule;
      if (withDns) {
        _tasks.step(task.id, 'dns');
        await cfSyncRule(current);
      }
      _tasks.step(task.id, 'cert');
      await requestLECert(current.domain, allDomainsOf(current), { onLog: (l) => _tasks.log(task.id, l) });
      _tasks.step(task.id, 'reload');
      _patchRuleIn(listKey, id, { certType: 'letsencrypt', certRef: null, awaitingCert: false, certState: null, certError: null });
      await writeProxyConfigs();
      if (!(await reloadNginx())) throw new Error('Das Zertifikat ist da, aber Nginx ließ sich nicht neu laden. Prüfe Domain und Ziel des Hosts.');
      _tasks.done(task.id);
      return getCertInfo(current.domain) || {};
    } catch (e) {
      _tasks.log(task.id, e.message);
      _patchRuleIn(listKey, id, { certState: 'failed', certError: cloudflare.redact(e.message, runtimeConfig) });
      _tasks.fail(task.id, e);
      _certFailed(rule.domain, e.message);
      throw e;
    }
  })();
  done.catch(() => {});
  return { task, done };
}
_tasks.onRetry('cert', (t) => {
  const { list, id } = t.meta || {};
  if (!Object.values(_CERT_LISTS).includes(list)) throw _httpError('Unbekannte Regel.');
  return { taskId: startCertTask(list, id).task.id };
});

// Certificate choice of a new host: { mode: 'existing', ref } | { mode:
// 'letsencrypt' } | { mode: 'upload' } | { mode: 'none' }. Without one the
// host starts self-signed, as before. Returns the rule fields to set.
function certFieldsFromChoice(choice, domains) {
  const mode = choice && typeof choice === 'object' ? choice.mode : null;
  if (!mode || mode === 'upload' || mode === 'self-signed') return { certType: 'self-signed' };
  if (mode === 'existing') {
    assertCertFits(choice.ref, domains);
    return { certType: 'shared', certRef: choice.ref };
  }
  if (mode === 'letsencrypt') {
    cfDnsChallengeFor(domains);   // a missing zone is a 400 now, not a failed task later
    return { certType: 'letsencrypt', awaitingCert: true, certState: 'pending' };
  }
  if (mode === 'none') return { certType: 'none', forceSsl: false, hstsEnabled: false, http2: false };
  throw _httpError('Unbekannte Zertifikats-Auswahl.');
}

app.get('/api/proxy/rules', requireAuth, (req, res) => {
  res.json(_withCfZone(runtimeConfig.proxyRules));
});

app.get('/api/proxy/status', requireAuth, (req, res) => {
  const nginxRunning = _nginxProc !== null && !_nginxProc.killed;
  res.json({ running: nginxRunning, port: PROXY_PORT, rules: (runtimeConfig.proxyRules || []).length });
});

app.post('/api/proxy/rules', requireAdmin, asyncHandler(async (req, res) => {
  const {
    domain, extraDomains, forwardScheme, forwardHost, forwardPort,
    locations, enabled = true, cfSync = false,
    basicAuth, ipAllowlist = '', ipDenylist = '',
    securityHeaders = false, hstsEnabled = false, hstsSubdomains = false,
    forceSsl = true, http2 = false, blockExploits = false, websockets = true,
    cacheStatic = false, maxBodySize = '', customSnippet = '', cert: certChoice,
  } = req.body || {};
  if (!domain || !forwardHost || !forwardPort) return res.status(400).json({ error: 'domain, forwardHost and forwardPort are required' });
  assertNoUnsecuredAdminExposure(forwardPort, enabled);
  const target = buildTarget(forwardScheme, forwardHost, forwardPort);
  validateProxyInputs(domain.trim(), target);
  const extraDomainsClean = normalizeExtraDomains(extraDomains);
  extraDomainsClean.forEach(validateDomain);
  const locationsClean = normalizeLocations(locations);
  const certFields = certFieldsFromChoice(certChoice, [domain.trim(), ...extraDomainsClean]);

  const rules = [...(runtimeConfig.proxyRules || [])];
  const id = Date.now().toString(36);
  const rule = {
    id, domain: domain.trim(), extraDomains: extraDomainsClean,
    forwardScheme: forwardScheme === 'https' ? 'https' : 'http',
    forwardHost: forwardHost.trim(), forwardPort: String(forwardPort).trim(),
    target, locations: locationsClean,
    enabled: !!enabled, cfSync: !!cfSync, cfDnsId: null,
    basicAuth: basicAuth || null, ipAllowlist, ipDenylist,
    securityHeaders: !!securityHeaders, hstsEnabled: !!hstsEnabled, hstsSubdomains: !!hstsSubdomains,
    forceSsl: !!forceSsl, http2: !!http2, blockExploits: !!blockExploits, websockets: !!websockets,
    cacheStatic: !!cacheStatic, maxBodySize, customSnippet, certType: 'self-signed',
    ...certFields,
  };
  if (basicAuth?.enabled && basicAuth?.user && basicAuth?.password) {
    await writeHtpasswd(id, basicAuth.user, basicAuth.password).catch(e => console.warn('[AUTH]', e.message));
    delete rule.basicAuth.password;
  }
  rules.push(rule);
  saveConfig({ proxyRules: rules });
  // Let's Encrypt: the dialog closes right away, the row shows the steps.
  if (rule.awaitingCert) {
    const { task } = startCertTask('proxyRules', id);
    return res.json({ ok: true, id, taskId: task.id });
  }
  await writeProxyConfigs(rules);
  const reloadOk = await reloadNginx();
  if (!reloadOk) {
    return res.status(500).json({ ok: false, error: 'Nginx-Reload fehlgeschlagen – Regel gespeichert, Proxy nicht aktualisiert. Bitte Domain und Target prüfen.' });
  }
  if (cfSync) cfSyncRule(rule).catch(e => console.warn('[CF]', e.message));
  res.json({ ok: true, id });
}));

app.put('/api/proxy/rules/:id', requireAdmin, asyncHandler(async (req, res) => {
  const {
    domain, extraDomains, forwardScheme, forwardHost, forwardPort,
    locations, enabled, cfSync,
    basicAuth, ipAllowlist, ipDenylist,
    securityHeaders, hstsEnabled, hstsSubdomains,
    forceSsl, http2, blockExploits, websockets,
    cacheStatic, maxBodySize, customSnippet,
  } = req.body || {};
  const existing = (runtimeConfig.proxyRules || []).find(r => r.id === req.params.id);
  if (!existing) return res.status(404).json({ ok: false, error: 'Regel nicht gefunden' });

  const newDomain = domain !== undefined ? domain.trim() : existing.domain;
  const newForwardHost = forwardHost !== undefined ? forwardHost.trim() : existing.forwardHost;
  const newForwardPort = forwardPort !== undefined ? String(forwardPort).trim() : existing.forwardPort;
  const newForwardScheme = forwardScheme !== undefined ? (forwardScheme === 'https' ? 'https' : 'http') : (existing.forwardScheme || 'http');
  const newEnabled = enabled !== undefined ? !!enabled : existing.enabled;
  assertNoUnsecuredAdminExposure(newForwardPort, newEnabled);
  const newTarget = buildTarget(newForwardScheme, newForwardHost, newForwardPort);
  validateProxyInputs(newDomain, newTarget);
  const newExtraDomains = extraDomains !== undefined ? normalizeExtraDomains(extraDomains) : (existing.extraDomains || []);
  newExtraDomains.forEach(validateDomain);
  const newLocations = locations !== undefined ? normalizeLocations(locations) : (existing.locations || []);

  let updatedRule;
  const rules = (runtimeConfig.proxyRules || []).map((r) => {
    if (r.id !== req.params.id) return r;
    updatedRule = {
      ...r,
      domain: newDomain, extraDomains: newExtraDomains,
      forwardScheme: newForwardScheme, forwardHost: newForwardHost, forwardPort: newForwardPort,
      target: newTarget, locations: newLocations,
      enabled: enabled !== undefined ? !!enabled : r.enabled,
      cfSync:  cfSync  !== undefined ? !!cfSync : r.cfSync,
      basicAuth:      basicAuth      !== undefined ? basicAuth      : r.basicAuth,
      ipAllowlist:    ipAllowlist    !== undefined ? ipAllowlist    : (r.ipAllowlist || ''),
      ipDenylist:     ipDenylist     !== undefined ? ipDenylist     : (r.ipDenylist || ''),
      securityHeaders: securityHeaders !== undefined ? !!securityHeaders : r.securityHeaders,
      hstsEnabled:    hstsEnabled    !== undefined ? !!hstsEnabled   : !!r.hstsEnabled,
      hstsSubdomains: hstsSubdomains !== undefined ? !!hstsSubdomains: !!r.hstsSubdomains,
      forceSsl:       forceSsl       !== undefined ? !!forceSsl      : (r.forceSsl !== false),
      http2:          http2          !== undefined ? !!http2        : !!r.http2,
      blockExploits:  blockExploits  !== undefined ? !!blockExploits: !!r.blockExploits,
      websockets:     websockets     !== undefined ? !!websockets   : (r.websockets !== false),
      cacheStatic:    cacheStatic    !== undefined ? !!cacheStatic  : r.cacheStatic,
      maxBodySize:    maxBodySize    !== undefined ? maxBodySize    : (r.maxBodySize || ''),
      customSnippet:  customSnippet  !== undefined ? customSnippet  : (r.customSnippet || ''),
    };
    return updatedRule;
  });
  if (updatedRule?.basicAuth?.enabled && updatedRule.basicAuth?.user && updatedRule.basicAuth?.password) {
    await writeHtpasswd(req.params.id, updatedRule.basicAuth.user, updatedRule.basicAuth.password)
      .catch(e => console.warn('[AUTH]', e.message));
    delete updatedRule.basicAuth.password;
  }
  saveConfig({ proxyRules: rules });
  await writeProxyConfigs(rules);
  const reloadOk = await reloadNginx();
  if (!reloadOk) {
    return res.status(500).json({ ok: false, error: 'Nginx-Reload fehlgeschlagen – Änderung gespeichert, Proxy nicht aktualisiert. Bitte Domain und Target prüfen.' });
  }
  if (updatedRule?.cfSync) cfSyncRule(updatedRule).catch(e => console.warn('[CF]', e.message));
  res.json({ ok: true });
}));

app.delete('/api/proxy/rules/:id', requireAdmin, asyncHandler(async (req, res) => {
  const toDelete = (runtimeConfig.proxyRules || []).find(r => r.id === req.params.id);
  const rules = (runtimeConfig.proxyRules || []).filter((r) => r.id !== req.params.id);
  saveConfig({ proxyRules: rules });
  await writeProxyConfigs(rules);
  const reloadOk = await reloadNginx();
  if (!reloadOk) {
    return res.status(500).json({ ok: false, error: 'Nginx-Reload fehlgeschlagen – Regel gelöscht, Proxy nicht aktualisiert.' });
  }
  if (toDelete?.cfSync) cfDeleteDnsRecord(toDelete).catch(e => console.warn('[CF]', e.message));
  // Clean up htpasswd file
  try { fs.unlinkSync(htpasswdPath(req.params.id)); } catch (_) {}
  res.json({ ok: true });
}));

// ---------------------------------------------------------------------------
// Proxy – Cert management
// ---------------------------------------------------------------------------
app.get('/api/proxy/rules/:id/cert', requireAuth, (req, res) => {
  const rule = (runtimeConfig.proxyRules || []).find(r => r.id === req.params.id);
  if (!rule) return res.status(404).json({ ok: false });
  const info = getCertInfo(rule.domain) || {};
  res.json({ ok: true, ...info, certType: rule.certType || 'self-signed' });
});

const certUpload = multer({ dest: os.tmpdir(), limits: { fileSize: 1024 * 1024 } });
app.post('/api/proxy/rules/:id/cert/upload', requireAdmin, certUpload.fields([
  { name: 'cert', maxCount: 1 },
  { name: 'key',  maxCount: 1 },
]), asyncHandler(async (req, res) => {
  const rule = (runtimeConfig.proxyRules || []).find(r => r.id === req.params.id);
  if (!rule) return res.status(404).json({ ok: false });
  const certFile = req.files?.cert?.[0];
  const keyFile  = req.files?.key?.[0];
  if (!certFile || !keyFile) return res.status(400).json({ ok: false, error: 'cert and key files required' });
  const { dir, cert, key } = certPaths(rule.domain);
  fs.mkdirSync(dir, { recursive: true });
  installCertFile(keyFile.path, key);
  installCertFile(certFile.path, cert);
  fs.unlinkSync(certFile.path);
  fs.unlinkSync(keyFile.path);
  const rules = (runtimeConfig.proxyRules || []).map(r =>
    r.id === req.params.id ? { ...r, certType: 'custom', certRef: null, awaitingCert: false, certState: null, certError: null } : r
  );
  saveConfig({ proxyRules: rules });
  await writeProxyConfigs(rules);
  await reloadNginx();
  res.json({ ok: true });
}));

// Request (or renew) a Let's Encrypt certificate and wait for it. The
// working certificate stays until the new one is installed — it used to be
// deleted first, so a failed request left the host without one.
app.post('/api/proxy/:list(rules|redirects|404hosts)/:id/cert/letsencrypt', requireAdmin, asyncHandler(async (req, res) => {
  const listKey = _CERT_LISTS[req.params.list];
  if (!_ruleIn(listKey, req.params.id)) return res.status(404).json({ ok: false });
  const { task, done } = startCertTask(listKey, req.params.id);
  const info = await done;
  res.json({ ok: true, taskId: task.id, ...info });
}));

// Same, but answer at once; the list follows the task (retry button).
app.post('/api/proxy/:list(rules|redirects|404hosts)/:id/cert/retry', requireAdmin, asyncHandler(async (req, res) => {
  const listKey = _CERT_LISTS[req.params.list];
  const rule = _ruleIn(listKey, req.params.id);
  if (!rule) return res.status(404).json({ ok: false });
  const old = rule.certTaskId;
  const { task } = startCertTask(listKey, req.params.id);
  if (old && old !== task.id) _tasks.hide(old);
  res.json({ ok: true, taskId: task.id });
}));

// Serve the host with an existing (shared) certificate.
app.post('/api/proxy/:list(rules|redirects|404hosts)/:id/cert/use', requireAdmin, asyncHandler(async (req, res) => {
  const listKey = _CERT_LISTS[req.params.list];
  const rule = _ruleIn(listKey, req.params.id);
  if (!rule) return res.status(404).json({ ok: false });
  const ref = req.body?.ref;
  assertCertFits(ref, allDomainsOf(rule));
  _patchRuleIn(listKey, rule.id, { certType: 'shared', certRef: ref, awaitingCert: false, certState: null, certError: null });
  await writeProxyConfigs();
  await reloadNginx();
  res.json({ ok: true });
}));

// Delete the current certificate and fall back to a fresh self-signed one —
// there was previously no way to get unstuck from a broken/unwanted cert
// short of editing files on disk by hand.
app.delete('/api/proxy/rules/:id/cert', requireAdmin, asyncHandler(async (req, res) => {
  const rule = (runtimeConfig.proxyRules || []).find(r => r.id === req.params.id);
  if (!rule) return res.status(404).json({ ok: false });
  const { dir } = certPaths(rule.domain);
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  const rules = (runtimeConfig.proxyRules || []).map(r =>
    r.id === req.params.id ? { ...r, certType: 'self-signed', certRef: null, awaitingCert: false, certState: null, certError: null } : r
  );
  saveConfig({ proxyRules: rules });
  await writeProxyConfigs(rules);  // regenerates a fresh self-signed cert
  await reloadNginx();
  const info = getCertInfo(rule.domain);
  res.json({ ok: true, ...info });
}));

// ---------------------------------------------------------------------------
// Redirection Hosts — domain(s) -> a plain redirect, no backend container.
// Reuses the same cert machinery as proxy rules (self-signed/LE/custom).
// ---------------------------------------------------------------------------
app.get('/api/proxy/redirects', requireAuth, (req, res) => {
  res.json(_withCfZone(runtimeConfig.redirectRules));
});

app.post('/api/proxy/redirects', requireAdmin, asyncHandler(async (req, res) => {
  const {
    domain, extraDomains, targetUrl, statusCode = 301, preservePath = false,
    enabled = true, cfSync = false, forceSsl = true, http2 = false,
    hstsEnabled = false, hstsSubdomains = false,
  } = req.body || {};
  if (!domain || !targetUrl) return res.status(400).json({ error: 'domain and targetUrl are required' });
  validateDomain(domain.trim());
  let url;
  try { url = new URL(targetUrl.trim()); } catch { const err = new Error('Ungültige Ziel-URL'); err.statusCode = 400; throw err; }
  if (!['http:', 'https:'].includes(url.protocol)) { const err = new Error('Ziel-URL muss mit http:// oder https:// beginnen'); err.statusCode = 400; throw err; }
  const extraDomainsClean = normalizeExtraDomains(extraDomains);
  extraDomainsClean.forEach(validateDomain);

  const redirects = [...(runtimeConfig.redirectRules || [])];
  const id = Date.now().toString(36);
  const rule = {
    id, domain: domain.trim(), extraDomains: extraDomainsClean,
    targetUrl: targetUrl.trim().replace(/\/$/, ''), statusCode: [301, 302].includes(+statusCode) ? +statusCode : 301,
    preservePath: !!preservePath, enabled: !!enabled, cfSync: !!cfSync, cfDnsId: null,
    forceSsl: !!forceSsl, http2: !!http2, hstsEnabled: !!hstsEnabled, hstsSubdomains: !!hstsSubdomains,
    certType: 'self-signed',
  };
  redirects.push(rule);
  saveConfig({ redirectRules: redirects });
  await writeProxyConfigs(runtimeConfig.proxyRules || [], redirects);
  const reloadOk = await reloadNginx();
  if (!reloadOk) {
    return res.status(500).json({ ok: false, error: 'Nginx-Reload fehlgeschlagen – Regel gespeichert, Proxy nicht aktualisiert. Bitte Domain und Ziel-URL prüfen.' });
  }
  if (cfSync) cfSyncRule(rule).catch(e => console.warn('[CF]', e.message));
  res.json({ ok: true, id });
}));

app.put('/api/proxy/redirects/:id', requireAdmin, asyncHandler(async (req, res) => {
  const {
    domain, extraDomains, targetUrl, statusCode, preservePath,
    enabled, cfSync, forceSsl, http2, hstsEnabled, hstsSubdomains,
  } = req.body || {};
  const existing = (runtimeConfig.redirectRules || []).find(r => r.id === req.params.id);
  if (!existing) return res.status(404).json({ ok: false, error: 'Regel nicht gefunden' });

  const newDomain = domain !== undefined ? domain.trim() : existing.domain;
  const newTargetUrl = targetUrl !== undefined ? targetUrl.trim().replace(/\/$/, '') : existing.targetUrl;
  validateDomain(newDomain);
  try { new URL(newTargetUrl); } catch { const err = new Error('Ungültige Ziel-URL'); err.statusCode = 400; throw err; }
  const newExtraDomains = extraDomains !== undefined ? normalizeExtraDomains(extraDomains) : (existing.extraDomains || []);
  newExtraDomains.forEach(validateDomain);

  let updatedRule;
  const redirects = (runtimeConfig.redirectRules || []).map((r) => {
    if (r.id !== req.params.id) return r;
    updatedRule = {
      ...r,
      domain: newDomain, extraDomains: newExtraDomains, targetUrl: newTargetUrl,
      statusCode: statusCode !== undefined ? ([301, 302].includes(+statusCode) ? +statusCode : 301) : r.statusCode,
      preservePath: preservePath !== undefined ? !!preservePath : r.preservePath,
      enabled: enabled !== undefined ? !!enabled : r.enabled,
      cfSync: cfSync !== undefined ? !!cfSync : r.cfSync,
      forceSsl: forceSsl !== undefined ? !!forceSsl : (r.forceSsl !== false),
      http2: http2 !== undefined ? !!http2 : !!r.http2,
      hstsEnabled: hstsEnabled !== undefined ? !!hstsEnabled : !!r.hstsEnabled,
      hstsSubdomains: hstsSubdomains !== undefined ? !!hstsSubdomains : !!r.hstsSubdomains,
    };
    return updatedRule;
  });
  saveConfig({ redirectRules: redirects });
  await writeProxyConfigs(runtimeConfig.proxyRules || [], redirects);
  const reloadOk = await reloadNginx();
  if (!reloadOk) {
    return res.status(500).json({ ok: false, error: 'Nginx-Reload fehlgeschlagen – Änderung gespeichert, Proxy nicht aktualisiert.' });
  }
  if (updatedRule?.cfSync) cfSyncRule(updatedRule).catch(e => console.warn('[CF]', e.message));
  res.json({ ok: true });
}));

app.delete('/api/proxy/redirects/:id', requireAdmin, asyncHandler(async (req, res) => {
  const toDelete = (runtimeConfig.redirectRules || []).find(r => r.id === req.params.id);
  const redirects = (runtimeConfig.redirectRules || []).filter((r) => r.id !== req.params.id);
  saveConfig({ redirectRules: redirects });
  await writeProxyConfigs(runtimeConfig.proxyRules || [], redirects);
  const reloadOk = await reloadNginx();
  if (!reloadOk) {
    return res.status(500).json({ ok: false, error: 'Nginx-Reload fehlgeschlagen – Regel gelöscht, Proxy nicht aktualisiert.' });
  }
  if (toDelete?.cfSync) cfDeleteDnsRecord(toDelete).catch(e => console.warn('[CF]', e.message));
  res.json({ ok: true });
}));

app.get('/api/proxy/redirects/:id/cert', requireAuth, (req, res) => {
  const rule = (runtimeConfig.redirectRules || []).find(r => r.id === req.params.id);
  if (!rule) return res.status(404).json({ ok: false });
  const info = getCertInfo(rule.domain) || {};
  res.json({ ok: true, ...info, certType: rule.certType || 'self-signed' });
});

app.delete('/api/proxy/redirects/:id/cert', requireAdmin, asyncHandler(async (req, res) => {
  const rule = (runtimeConfig.redirectRules || []).find(r => r.id === req.params.id);
  if (!rule) return res.status(404).json({ ok: false });
  const { dir } = certPaths(rule.domain);
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  const redirects = (runtimeConfig.redirectRules || []).map(r =>
    r.id === req.params.id ? { ...r, certType: 'self-signed', certRef: null, awaitingCert: false, certState: null, certError: null } : r
  );
  saveConfig({ redirectRules: redirects });
  await writeProxyConfigs(runtimeConfig.proxyRules || [], redirects);
  await reloadNginx();
  const info = getCertInfo(rule.domain);
  res.json({ ok: true, ...info });
}));

// ---------------------------------------------------------------------------
// 404 Hosts — claim a domain with a real cert but serve nothing on it.
// Same cert machinery as proxy/redirect rules.
// ---------------------------------------------------------------------------
app.get('/api/proxy/404hosts', requireAuth, (req, res) => {
  res.json(runtimeConfig.notFoundHosts || []);
});

app.post('/api/proxy/404hosts', requireAdmin, asyncHandler(async (req, res) => {
  const { domain, extraDomains, enabled = true, http2 = false, hstsEnabled = false, hstsSubdomains = false } = req.body || {};
  if (!domain) return res.status(400).json({ error: 'domain is required' });
  validateDomain(domain.trim());
  const extraDomainsClean = normalizeExtraDomains(extraDomains);
  extraDomainsClean.forEach(validateDomain);

  const hosts = [...(runtimeConfig.notFoundHosts || [])];
  const id = Date.now().toString(36);
  const rule = {
    id, domain: domain.trim(), extraDomains: extraDomainsClean, enabled: !!enabled,
    http2: !!http2, hstsEnabled: !!hstsEnabled, hstsSubdomains: !!hstsSubdomains,
    certType: 'self-signed',
  };
  hosts.push(rule);
  saveConfig({ notFoundHosts: hosts });
  await writeProxyConfigs(runtimeConfig.proxyRules || [], runtimeConfig.redirectRules || [], hosts);
  const reloadOk = await reloadNginx();
  if (!reloadOk) {
    return res.status(500).json({ ok: false, error: 'Nginx-Reload fehlgeschlagen – Regel gespeichert, Proxy nicht aktualisiert.' });
  }
  res.json({ ok: true, id });
}));

app.put('/api/proxy/404hosts/:id', requireAdmin, asyncHandler(async (req, res) => {
  const { domain, extraDomains, enabled, http2, hstsEnabled, hstsSubdomains } = req.body || {};
  const existing = (runtimeConfig.notFoundHosts || []).find(r => r.id === req.params.id);
  if (!existing) return res.status(404).json({ ok: false, error: 'Regel nicht gefunden' });

  const newDomain = domain !== undefined ? domain.trim() : existing.domain;
  validateDomain(newDomain);
  const newExtraDomains = extraDomains !== undefined ? normalizeExtraDomains(extraDomains) : (existing.extraDomains || []);
  newExtraDomains.forEach(validateDomain);

  const hosts = (runtimeConfig.notFoundHosts || []).map((r) => {
    if (r.id !== req.params.id) return r;
    return {
      ...r,
      domain: newDomain, extraDomains: newExtraDomains,
      enabled: enabled !== undefined ? !!enabled : r.enabled,
      http2: http2 !== undefined ? !!http2 : !!r.http2,
      hstsEnabled: hstsEnabled !== undefined ? !!hstsEnabled : !!r.hstsEnabled,
      hstsSubdomains: hstsSubdomains !== undefined ? !!hstsSubdomains : !!r.hstsSubdomains,
    };
  });
  saveConfig({ notFoundHosts: hosts });
  await writeProxyConfigs(runtimeConfig.proxyRules || [], runtimeConfig.redirectRules || [], hosts);
  const reloadOk = await reloadNginx();
  if (!reloadOk) {
    return res.status(500).json({ ok: false, error: 'Nginx-Reload fehlgeschlagen – Änderung gespeichert, Proxy nicht aktualisiert.' });
  }
  res.json({ ok: true });
}));

app.delete('/api/proxy/404hosts/:id', requireAdmin, asyncHandler(async (req, res) => {
  const hosts = (runtimeConfig.notFoundHosts || []).filter((r) => r.id !== req.params.id);
  saveConfig({ notFoundHosts: hosts });
  await writeProxyConfigs(runtimeConfig.proxyRules || [], runtimeConfig.redirectRules || [], hosts);
  const reloadOk = await reloadNginx();
  if (!reloadOk) {
    return res.status(500).json({ ok: false, error: 'Nginx-Reload fehlgeschlagen – Regel gelöscht, Proxy nicht aktualisiert.' });
  }
  res.json({ ok: true });
}));

app.get('/api/proxy/404hosts/:id/cert', requireAuth, (req, res) => {
  const rule = (runtimeConfig.notFoundHosts || []).find(r => r.id === req.params.id);
  if (!rule) return res.status(404).json({ ok: false });
  const info = getCertInfo(rule.domain) || {};
  res.json({ ok: true, ...info, certType: rule.certType || 'self-signed' });
});

app.delete('/api/proxy/404hosts/:id/cert', requireAdmin, asyncHandler(async (req, res) => {
  const rule = (runtimeConfig.notFoundHosts || []).find(r => r.id === req.params.id);
  if (!rule) return res.status(404).json({ ok: false });
  const { dir } = certPaths(rule.domain);
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  const hosts = (runtimeConfig.notFoundHosts || []).map(r =>
    r.id === req.params.id ? { ...r, certType: 'self-signed', certRef: null, awaitingCert: false, certState: null, certError: null } : r
  );
  saveConfig({ notFoundHosts: hosts });
  await writeProxyConfigs(runtimeConfig.proxyRules || [], runtimeConfig.redirectRules || [], hosts);
  await reloadNginx();
  const info = getCertInfo(rule.domain);
  res.json({ ok: true, ...info });
}));

// ---------------------------------------------------------------------------
// Streams — raw TCP/UDP port forwarding (nginx stream{} module). Requires
// Hearth to run with network_mode: host so arbitrary listen ports work.
// ---------------------------------------------------------------------------
function validatePort(n, label = 'Port') {
  const p = parseInt(n, 10);
  if (!Number.isInteger(p) || p < 1 || p > 65535) {
    const err = new Error(`${label} muss zwischen 1 und 65535 liegen`);
    err.statusCode = 400;
    throw err;
  }
  return p;
}

function checkStreamPortFree(listenPort, protocol, streams, excludeId) {
  const reserved = [PORT, GUEST_PORT, HTTP_PORT, PROXY_PORT];
  if (reserved.includes(listenPort)) {
    const err = new Error(`Port ${listenPort} wird bereits von Hearth selbst verwendet`);
    err.statusCode = 400;
    throw err;
  }
  const collides = (streams || []).some((s) => {
    if (s.id === excludeId || !s.enabled) return false;
    if (s.listenPort !== listenPort) return false;
    return s.protocol === protocol || s.protocol === 'both' || protocol === 'both';
  });
  if (collides) {
    const err = new Error(`Port ${listenPort} wird bereits von einem anderen Stream verwendet`);
    err.statusCode = 400;
    throw err;
  }
}

app.get('/api/proxy/streams', requireAuth, (req, res) => {
  res.json(runtimeConfig.streamRules || []);
});

app.post('/api/proxy/streams', requireAdmin, asyncHandler(async (req, res) => {
  const { name, listenPort, protocol = 'tcp', forwardHost, forwardPort, enabled = true } = req.body || {};
  if (!forwardHost || !String(forwardHost).trim()) return res.status(400).json({ error: 'forwardHost is required' });
  if (!['tcp', 'udp', 'both'].includes(protocol)) return res.status(400).json({ error: 'invalid protocol' });
  const lp = validatePort(listenPort, 'Listen-Port');
  const fp = validatePort(forwardPort, 'Ziel-Port');
  assertNoUnsecuredAdminExposure(fp, enabled);
  const streams = [...(runtimeConfig.streamRules || [])];
  checkStreamPortFree(lp, protocol, streams, null);

  const id = Date.now().toString(36);
  const rule = {
    id, name: (name || '').trim().slice(0, 63), listenPort: lp, protocol,
    forwardHost: forwardHost.trim(), forwardPort: fp, enabled: !!enabled,
  };
  streams.push(rule);
  saveConfig({ streamRules: streams });
  await writeStreamConfigs(streams);
  const reloadOk = await reloadNginx();
  if (!reloadOk) {
    return res.status(500).json({ ok: false, error: 'Nginx-Reload fehlgeschlagen – Regel gespeichert, Proxy nicht aktualisiert.' });
  }
  res.json({ ok: true, id });
}));

app.put('/api/proxy/streams/:id', requireAdmin, asyncHandler(async (req, res) => {
  const { name, listenPort, protocol, forwardHost, forwardPort, enabled } = req.body || {};
  const existing = (runtimeConfig.streamRules || []).find(r => r.id === req.params.id);
  if (!existing) return res.status(404).json({ ok: false, error: 'Regel nicht gefunden' });

  const newProtocol = protocol !== undefined ? protocol : existing.protocol;
  if (!['tcp', 'udp', 'both'].includes(newProtocol)) return res.status(400).json({ error: 'invalid protocol' });
  const newListenPort  = listenPort  !== undefined ? validatePort(listenPort, 'Listen-Port') : existing.listenPort;
  const newForwardPort = forwardPort !== undefined ? validatePort(forwardPort, 'Ziel-Port')  : existing.forwardPort;
  const newForwardHost = forwardHost !== undefined ? forwardHost.trim() : existing.forwardHost;
  if (!newForwardHost) return res.status(400).json({ error: 'forwardHost is required' });
  const newEnabled = enabled !== undefined ? !!enabled : existing.enabled;
  assertNoUnsecuredAdminExposure(newForwardPort, newEnabled);
  checkStreamPortFree(newListenPort, newProtocol, runtimeConfig.streamRules || [], req.params.id);

  const streams = (runtimeConfig.streamRules || []).map((r) => {
    if (r.id !== req.params.id) return r;
    return {
      ...r,
      name: name !== undefined ? (name || '').trim().slice(0, 63) : r.name,
      listenPort: newListenPort, protocol: newProtocol,
      forwardHost: newForwardHost, forwardPort: newForwardPort,
      enabled: enabled !== undefined ? !!enabled : r.enabled,
    };
  });
  saveConfig({ streamRules: streams });
  await writeStreamConfigs(streams);
  const reloadOk = await reloadNginx();
  if (!reloadOk) {
    return res.status(500).json({ ok: false, error: 'Nginx-Reload fehlgeschlagen – Änderung gespeichert, Proxy nicht aktualisiert.' });
  }
  res.json({ ok: true });
}));

app.delete('/api/proxy/streams/:id', requireAdmin, asyncHandler(async (req, res) => {
  const streams = (runtimeConfig.streamRules || []).filter((r) => r.id !== req.params.id);
  saveConfig({ streamRules: streams });
  await writeStreamConfigs(streams);
  const reloadOk = await reloadNginx();
  if (!reloadOk) {
    return res.status(500).json({ ok: false, error: 'Nginx-Reload fehlgeschlagen – Regel gelöscht, Proxy nicht aktualisiert.' });
  }
  res.json({ ok: true });
}));

// ---------------------------------------------------------------------------
// Proxy – Traffic Logs
// ---------------------------------------------------------------------------
// Nur das Ende einer Logdatei lesen (die Anzeige braucht die letzten 200
// Zeilen); eine große Access-Log komplett und synchron zu lesen blockierte
// den ganzen Server. Die erste, angeschnittene Zeile fällt weg.
async function readLogTail(file, maxBytes = 256 * 1024) {
  const fh = await fsp.open(file, 'r');
  try {
    const { size } = await fh.stat();
    const start = Math.max(0, size - maxBytes);
    const buf = Buffer.alloc(size - start);
    if (buf.length) await fh.read(buf, 0, buf.length, start);
    let text = buf.toString('utf8');
    if (start > 0) { const nl = text.indexOf('\n'); text = nl < 0 ? '' : text.slice(nl + 1); }
    return text.split('\n').filter(Boolean);
  } finally {
    await fh.close().catch(() => {});
  }
}

app.get('/api/proxy/rules/:id/logs', requireAuth, asyncHandler(async (req, res) => {
  const rule = (runtimeConfig.proxyRules || []).find(r => r.id === req.params.id);
  if (!rule) return res.status(404).json({ ok: false });
  const logFile = path.join(NGINX_LOG_DIR, `hearth-${rule.id}.log`);
  let lines;
  try { lines = (await readLogTail(logFile)).slice(-200).reverse(); } catch (_) { return res.json({ ok: true, entries: [] }); }
  const entries = lines.map(l => {
    const [time, status, method, uri, bytes, ip, ua] = l.split('|');
    return { time, status: parseInt(status) || 0, method, uri, bytes: parseInt(bytes) || 0, ip, ua };
  });
  res.json({ ok: true, entries });
}));

app.get('/api/proxy/rules/:id/stats', requireAuth, asyncHandler(async (req, res) => {
  const rule = (runtimeConfig.proxyRules || []).find(r => r.id === req.params.id);
  if (!rule) return res.status(404).json({ ok: false });
  const logFile = path.join(NGINX_LOG_DIR, `hearth-${rule.id}.log`);
  if (!fs.existsSync(logFile)) return res.json({ ok: true, total: 0, s2xx: 0, s3xx: 0, s4xx: 0, s5xx: 0 });
  // Die Zahlen brauchen die ganze Datei: Zeile für Zeile lesen statt alles
  // auf einmal und synchron.
  let s2xx = 0, s3xx = 0, s4xx = 0, s5xx = 0, total = 0;
  const rl = readline.createInterface({ input: fs.createReadStream(logFile, { encoding: 'utf8' }), crlfDelay: Infinity });
  try {
    for await (const l of rl) {
      if (!l) continue;
      total++;
      const status = parseInt(l.split('|')[1]) || 0;
      if (status >= 200 && status < 300) s2xx++;
      else if (status >= 300 && status < 400) s3xx++;
      else if (status >= 400 && status < 500) s4xx++;
      else if (status >= 500) s5xx++;
    }
  } catch (_) { /* Datei weg: bisherige Zahlen */ }
  res.json({ ok: true, total, s2xx, s3xx, s4xx, s5xx });
}));

// Traffic-Logs aufräumen: Jede Zeile enthält IP-Adresse und User-Agent (personenbezogen),
// deshalb werden Einträge nach proxyLogRetentionDays gelöscht, statt die Datei endlos
// wachsen zu lassen. Logs gelöschter Regeln verschwinden ganz.
const PROXY_LOG_RETENTION_DEFAULT = 7;
const PROXY_LOG_FILE_RE = /^hearth-(.+)\.log$/;

function proxyLogRetentionDays() {
  const days = parseInt(runtimeConfig.proxyLogRetentionDays, 10);
  return days >= 1 && days <= 365 ? days : PROXY_LOG_RETENTION_DEFAULT;
}

function pruneProxyLogs() {
  const cutoff = Date.now() - proxyLogRetentionDays() * 24 * 60 * 60 * 1000;
  const ruleIds = new Set((runtimeConfig.proxyRules || []).map(r => r.id));
  let files;
  try { files = fs.readdirSync(NGINX_LOG_DIR); } catch (_) { return; }
  for (const f of files) {
    const match = PROXY_LOG_FILE_RE.exec(f);
    if (!match) continue;
    const logFile = path.join(NGINX_LOG_DIR, f);
    try {
      if (!ruleIds.has(match[1])) { fs.unlinkSync(logFile); continue; }
      const lines = fs.readFileSync(logFile, 'utf8').split('\n').filter(Boolean);
      // Format hearth_combined: $time_iso8601|… – Zeilen ohne lesbaren Zeitstempel fallen mit weg
      const kept = lines.filter(l => Date.parse(l.slice(0, l.indexOf('|'))) >= cutoff);
      // Dieselbe Datei überschreiben: nginx schreibt mit O_APPEND weiter ans neue Ende,
      // ein "nginx -s reopen" ist nicht nötig.
      if (kept.length !== lines.length) fs.writeFileSync(logFile, kept.length ? kept.join('\n') + '\n' : '');
    } catch (e) {
      console.warn('[proxy-logs] Aufräumen fehlgeschlagen:', f, e.message);
    }
  }
}

pruneProxyLogs();
setInterval(pruneProxyLogs, 60 * 60 * 1000);

// ---------------------------------------------------------------------------
// Proxy – Test endpoint
// ---------------------------------------------------------------------------
app.get('/api/proxy/test/:id', requireAuth, asyncHandler(async (req, res) => {
  const rule = (runtimeConfig.proxyRules || []).find(r => r.id === req.params.id);
  if (!rule) return res.status(404).json({ ok: false, error: 'Rule not found' });
  const t0 = Date.now();
  try {
    const url = new URL(rule.target);
    const mod = url.protocol === 'https:' ? require('https') : require('http');
    await new Promise((resolve, reject) => {
      const req2 = mod.request(
        { hostname: url.hostname, port: url.port || (url.protocol === 'https:' ? 443 : 80), path: '/', method: 'HEAD', timeout: 5000 },
        (r) => { r.resume(); resolve(r.statusCode); }
      );
      req2.on('timeout', () => { req2.destroy(); reject(new Error('timeout')); });
      req2.on('error', reject);
      req2.end();
    });
    res.json({ ok: true, latency: Date.now() - t0 });
  } catch (e) {
    res.json({ ok: false, error: e.message, latency: Date.now() - t0 });
  }
}));

// ---------------------------------------------------------------------------
// System – Public IP
// ---------------------------------------------------------------------------
app.get('/api/system/public-ip', requireAuth, asyncHandler(async (req, res) => {
  try {
    const ip = await new Promise((resolve, reject) => {
      https.get('https://api.ipify.org?format=json', (r) => {
        let d = '';
        r.on('data', c => d += c);
        r.on('end', () => { try { resolve(JSON.parse(d).ip); } catch(e) { reject(e); } });
      }).on('error', reject).setTimeout(5000, function() { this.destroy(); reject(new Error('timeout')); });
    });
    res.json({ ok: true, ip });
  } catch(e) {
    res.json({ ok: false, error: e.message });
  }
}));

// ---------------------------------------------------------------------------
// Setup Assistant — guided checks for Reverse Proxy, Firewall, VPN.
// Port reachability can't be verified from inside the same network (NAT
// hairpinning), so external checks go through check-host.net's free public
// API (multiple international vantage points, no auth required).
// ---------------------------------------------------------------------------
function checkHostRequest(pathAndQuery) {
  return new Promise((resolve, reject) => {
    https.get({
      hostname: 'check-host.net',
      path: pathAndQuery,
      headers: { 'Accept': 'application/json' },
      timeout: 8000,
    }, (r) => {
      let d = '';
      r.on('data', (c) => d += c);
      r.on('end', () => {
        try { resolve(JSON.parse(d)); } catch (e) { reject(new Error('check-host.net: ungültige Antwort')); }
      });
    }).on('error', reject).on('timeout', function () { this.destroy(); reject(new Error('check-host.net: Zeitüberschreitung')); });
  });
}

async function checkExternalPort(port, proto = 'tcp') {
  const ip = await cfGetPublicIp();
  const type = proto === 'udp' ? 'check-udp' : 'check-tcp';
  const init = await checkHostRequest(`/${type}?host=${ip}:${port}&max_nodes=3`);
  if (!init.ok || !init.request_id) throw new Error('check-host.net: Anfrage fehlgeschlagen');
  // Nodes need a few seconds to actually run the check before results land.
  await new Promise((r) => setTimeout(r, 6000));
  const result = await checkHostRequest(`/check-result/${init.request_id}`);
  let checked = 0, open = 0;
  for (const nodeRes of Object.values(result || {})) {
    if (!Array.isArray(nodeRes) || !nodeRes[0]) continue; // node not ready yet
    checked++;
    if (!nodeRes[0].error) open++;
  }
  return { ip, port, proto, checked, open, ok: checked > 0 && open > 0 };
}

app.get('/api/setup-assistant/proxy', requireAuth, asyncHandler(async (req, res) => {
  const checks = [];
  const nginxRunning = _nginxProc !== null && !_nginxProc.killed;
  checks.push({ id: 'proxyRunning', status: nginxRunning ? 'ok' : 'error' });

  let ip = null;
  try { ip = await cfGetPublicIp(); } catch (_) {}

  const [port80, port443] = await Promise.all([
    ip ? checkExternalPort(80, 'tcp').catch(() => null) : Promise.resolve(null),
    ip ? checkExternalPort(443, 'tcp').catch(() => null) : Promise.resolve(null),
  ]);
  checks.push({ id: 'port80External', status: !ip ? 'warn' : (port80?.ok ? 'ok' : 'error'), data: { ip: ip || '?' } });
  checks.push({ id: 'port443External', status: !ip ? 'warn' : (port443?.ok ? 'ok' : 'error'), data: { ip: ip || '?' } });

  // UFW allow rules for 80/443
  let ufwMissing = ['80', '443'];
  if (await fwAvailable()) {
    try {
      const numbered = await fwExec('ufw status numbered');
      ufwMissing = ['80', '443'].filter((p) => !new RegExp(`\\b${p}\\/tcp\\b[^\\n]*ALLOW`).test(numbered));
    } catch (_) {}
  }
  checks.push({ id: 'ufwPorts', status: ufwMissing.length ? 'warn' : 'ok', data: { detail: ufwMissing.join(', ') } });

  // DNS: do configured domains actually point at this server?
  const allRules = [
    ...(runtimeConfig.proxyRules || []),
    ...(runtimeConfig.redirectRules || []),
    ...(runtimeConfig.notFoundHosts || []),
  ].filter((r) => r.enabled);
  const domains = [...new Set(allRules.flatMap((r) => [r.domain, ...(r.extraDomains || [])]))];
  // Domains in a Cloudflare zone usually point at Cloudflare's proxy IPs, so
  // a mismatch there is expected (info). Anything else is a warning.
  const inCfZone = (d) => !!cloudflare.zoneForDomain(d, runtimeConfig.cfZones || []);
  const mismatched = [];
  if (ip && domains.length) {
    await Promise.all(domains.map(async (d) => {
      try {
        const addrs = await dns.resolve4(d);
        if (!addrs.includes(ip)) mismatched.push(d);
      } catch (_) { mismatched.push(d); }
    }));
  }
  checks.push({
    id: 'dnsRecords',
    status: !domains.length || !mismatched.length ? 'ok' : (mismatched.every(inCfZone) ? 'info' : 'warn'),
    data: { ip: ip || '?', detail: mismatched.join(', ') },
  });

  res.json({ checks });
}));

app.get('/api/setup-assistant/firewall', requireAuth, asyncHandler(async (req, res) => {
  const checks = [];
  const available = await fwAvailable();
  checks.push({ id: 'firewallContainerRunning', status: available ? 'ok' : 'error' });

  if (available) {
    const numbered = await fwExec('ufw status numbered').catch(() => '');
    const verbose  = await fwExec('ufw status verbose').catch(() => '');
    checks.push({ id: 'ufwActive', status: verbose.includes('Status: active') ? 'ok' : 'warn' });

    const sshOk = new RegExp(`\\b22\\/tcp\\b[^\\n]*ALLOW`).test(numbered);
    checks.push({ id: 'ufwSsh', status: sshOk ? 'ok' : 'warn' });

    const adminLine = numbered.split('\n').find((l) => l.includes(`${PORT}/tcp`) && /ALLOW/.test(l));
    const adminPublic = !!adminLine && /Anywhere/.test(adminLine);
    checks.push({ id: 'adminPortExposure', status: adminPublic ? 'warn' : 'ok', data: { port: PORT } });
  } else {
    checks.push({ id: 'ufwActive', status: 'error' });
    checks.push({ id: 'ufwSsh', status: 'error' });
    checks.push({ id: 'adminPortExposure', status: 'error', data: { port: PORT } });
  }

  res.json({ checks });
}));

app.get('/api/setup-assistant/vpn', requireAuth, asyncHandler(async (req, res) => {
  const checks = [];
  let running = false;
  try {
    const info = await docker.getContainer(VPN_CONTAINER).inspect();
    running = info.State.Running;
  } catch (_) {}
  checks.push({ id: 'vpnContainerRunning', status: running ? 'ok' : 'error' });

  const vpnPort = parseInt(process.env.VPN_PORT || '51820', 10);

  let ufwOk = false;
  if (await fwAvailable()) {
    const numbered = await fwExec('ufw status numbered').catch(() => '');
    ufwOk = new RegExp(`\\b${vpnPort}\\/udp\\b[^\\n]*ALLOW`).test(numbered);
  }
  checks.push({ id: 'vpnUfwRule', status: ufwOk ? 'ok' : 'warn', data: { port: vpnPort } });

  let peerCount = 0;
  if (running) {
    try {
      const peerList = await vpnExec('ls /config 2>/dev/null | grep "^peer"');
      peerCount = peerList.split('\n').filter(Boolean).length;
    } catch (_) {}
  }
  checks.push({ id: 'vpnPeers', status: peerCount > 0 ? 'ok' : 'warn' });

  let ip = null;
  try { ip = await cfGetPublicIp(); } catch (_) {}
  const udpCheck = ip ? await checkExternalPort(vpnPort, 'udp').catch(() => null) : null;
  checks.push({ id: 'vpnPortExternal', status: udpCheck?.ok ? 'ok' : 'warn', data: { ip: ip || '?', port: vpnPort } });

  res.json({ checks });
}));

// ---------------------------------------------------------------------------
// Cloudflare – helpers
// ---------------------------------------------------------------------------
// The token is a parameter (Issue #2): every zone can have its own.
async function cfFetch(token, path, method = 'GET', body = null) {
  if (!token) throw _httpError('Kein Cloudflare API-Token konfiguriert');
  let res;
  try {
    res = await fetch(`${CF_API_BASE}/client/v4${path}`, {
      method,
      headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(10000),
    });
  } catch (e) {
    throw new Error(e.name === 'TimeoutError' ? 'CF API: timeout' : `CF API: ${cloudflare.redact(e.message, runtimeConfig)}`);
  }
  try { return await res.json(); }
  catch (_) { throw new Error('CF API: ungültige Antwort'); }
}

const _cfErr = (r, fallback = 'Cloudflare-Fehler') => cloudflare.redact(r?.errors?.[0]?.message || fallback, runtimeConfig);

async function cfGetPublicIp() {
  if (runtimeConfig.serverPublicIp) return runtimeConfig.serverPublicIp;
  return detectPublicIp(4);
}

const _RULE_LISTS = ['proxyRules', 'redirectRules', 'notFoundHosts'];

function _findRuleAnyList(id) {
  for (const key of _RULE_LISTS) {
    const r = (runtimeConfig[key] || []).find((x) => x.id === id);
    if (r) return { key, rule: r };
  }
  return null;
}

function _patchRuleAnyList(id, patch) {
  const hit = _findRuleAnyList(id);
  if (!hit) return;
  saveConfig({ [hit.key]: runtimeConfig[hit.key].map((r) => (r.id === id ? { ...r, ...patch } : r)) });
}

function _cfZoneByZoneId(zoneId) {
  return (runtimeConfig.cfZones || []).find((z) => z.zoneId === zoneId) || null;
}

// Zone + token for a domain, or a clear 400.
function _cfZoneForDomainOrThrow(domain) {
  const zone = cloudflare.zoneForDomain(domain, runtimeConfig.cfZones || []);
  if (!zone) throw _httpError(`Für ${domain} ist keine Cloudflare-Zone hinterlegt.`);
  const token = cloudflare.tokenForZone(zone, runtimeConfig);
  if (!token) throw _httpError(`Für die Cloudflare-Zone ${zone.name || zone.zoneId} ist kein API-Token hinterlegt.`);
  return { zone, token };
}

async function cfDeleteDnsRecord(rule) {
  if (!rule.cfDnsId) return;
  const zone = rule.cfDnsZoneId ? _cfZoneByZoneId(rule.cfDnsZoneId)
    : cloudflare.zoneForDomain(rule.domain, runtimeConfig.cfZones || []);
  const zoneId = rule.cfDnsZoneId || zone?.zoneId;
  const token = cloudflare.tokenForZone(zone, runtimeConfig);
  if (!zoneId || !token) return;
  await cfFetch(token, `/zones/${zoneId}/dns_records/${rule.cfDnsId}`, 'DELETE').catch(() => {});
}

// Creates/updates the proxied A record of a rule in the zone its domain
// belongs to, and remembers record id + zone on the rule (any rule list).
async function cfSyncRule(rule) {
  const { zone, token } = _cfZoneForDomainOrThrow(rule.domain);
  const ip = await cfGetPublicIp();
  const record = { type: 'A', name: rule.domain, content: ip, ttl: 1, proxied: true };

  let cfDnsId = rule.cfDnsId || null;
  // Domain moved to another zone: remove the record from the old one.
  if (cfDnsId && rule.cfDnsZoneId && rule.cfDnsZoneId !== zone.zoneId) {
    await cfDeleteDnsRecord(rule);
    cfDnsId = null;
  }
  if (cfDnsId) {
    const r = await cfFetch(token, `/zones/${zone.zoneId}/dns_records/${cfDnsId}`, 'PUT', record);
    if (!r.success) {
      // Deleted in the Cloudflare dashboard meanwhile → create it again.
      if (!(r.errors || []).some((e) => e.code === 81044)) throw _httpError(_cfErr(r));
      cfDnsId = null;
    }
  }
  if (!cfDnsId) {
    const r = await cfFetch(token, `/zones/${zone.zoneId}/dns_records`, 'POST', record);
    if (!r.success) throw _httpError(_cfErr(r));
    cfDnsId = r.result?.id || null;
  }
  _patchRuleAnyList(rule.id, { cfSync: true, cfDnsId, cfDnsZoneId: zone.zoneId });
  return { cfDnsId, ip, zone };
}

// Fills in zone names (migrated zones, or zones added without a name).
async function resolveCfZoneNames() {
  const zones = runtimeConfig.cfZones || [];
  let changed = false;
  const out = [];
  for (const z of zones) {
    if (!z.name) {
      try {
        const r = await cfFetch(cloudflare.tokenForZone(z, runtimeConfig), `/zones/${z.zoneId}`);
        if (r.success && r.result?.name) { out.push({ ...z, name: r.result.name }); changed = true; continue; }
      } catch (_) { /* offline: the single nameless zone keeps matching everything */ }
    }
    out.push(z);
  }
  if (changed) saveConfig({ cfZones: out });
}
setTimeout(() => resolveCfZoneNames().catch(() => {}), 500);

// ---------------------------------------------------------------------------
// Public IP, VPN host checks and DynDNS (M4)
// ---------------------------------------------------------------------------
// HEARTH_PUBLIC_IP_URL / HEARTH_PUBLIC_IP6_URL only exist for the tests (a
// local fake instead of ipify); HEARTH_UPNP=off skips asking the router.
const PUBLIC_IP_URLS = {
  4: process.env.HEARTH_PUBLIC_IP_URL || 'https://api.ipify.org?format=json',
  6: process.env.HEARTH_PUBLIC_IP6_URL || 'https://api6.ipify.org?format=json',
};

async function detectPublicIp(family = 4) {
  const r = await fetch(PUBLIC_IP_URLS[family], { signal: AbortSignal.timeout(5000) });
  const ip = String((await r.json())?.ip || '').trim();
  if (family === 6 ? !netChecks.isIpv6(ip) : !netChecks.isIpv4(ip)) throw new Error('keine gültige Antwort');
  return ip;
}

// Does the connection have its own public IPv4? Asked at most every 10
// minutes (ipify, api6.ipify and the router), unless refreshed by hand.
let _wanCache = null;
async function wanCheck(refresh = false) {
  if (!refresh && _wanCache && Date.now() - _wanCache.at < 10 * 60e3) return _wanCache.value;
  const [ip4, ip6, router] = await Promise.all([
    detectPublicIp(4).catch(() => null),
    detectPublicIp(6).catch(() => null),
    process.env.HEARTH_UPNP === 'off' ? null : upnp.routerWanIp().catch(() => null),
  ]);
  const local4 = Object.values(os.networkInterfaces()).flat()
    .filter((a) => a && !a.internal && (a.family === 'IPv4' || a.family === 4)).map((a) => a.address);
  const value = netChecks.classifyWan({ publicIp4: ip4, routerWanIp: router, localIps4: local4, publicIp6: ip6 });
  _wanCache = { at: Date.now(), value };
  return value;
}

// The zone's DNS records for a host name, or null if the name is an IP or
// in no configured zone. The token stays in here.
async function cfRecordsForHost(host) {
  const name = cloudflare.normalizeDomain(host);
  if (!name || netChecks.isIp(name)) return null;
  const zone = cloudflare.zoneForDomain(name, runtimeConfig.cfZones || []);
  if (!zone) return null;
  const token = cloudflare.tokenForZone(zone, runtimeConfig);
  if (!token) return { zone, name, token: '', records: [], error: `Für die Cloudflare-Zone ${zone.name || zone.zoneId} ist kein API-Token hinterlegt.` };
  const r = await cfFetch(token, `/zones/${zone.zoneId}/dns_records?name=${encodeURIComponent(name)}&per_page=50`);
  if (!r.success) return { zone, name, token, records: [], error: _cfErr(r) };
  return { zone, name, token, records: r.result || [] };
}

function _cfRecordsOrThrow(cf, host) {
  if (!cf) throw _httpError(`${host} liegt in keiner hinterlegten Cloudflare-Zone.`);
  if (cf.error) throw _httpError(cf.error);
  return cf;
}

// Switches every proxied record of the host to "DNS only" (grey cloud):
// Cloudflare's proxy forwards HTTP(S) only, never WireGuard's UDP.
async function cfHostDnsOnly(host) {
  const cf = _cfRecordsOrThrow(await cfRecordsForHost(host), host);
  const proxied = cf.records.filter((r) => r.proxied && ['A', 'AAAA', 'CNAME'].includes(r.type));
  for (const rec of proxied) {
    const r = await cfFetch(cf.token, `/zones/${cf.zone.zoneId}/dns_records/${rec.id}`, 'PATCH', { proxied: false });
    if (!r.success) throw _httpError(_cfErr(r));
  }
  return { changed: proxied.length, zone: cf.zone.name || cf.zone.zoneId };
}

function _trackManagedRecord({ zoneId, recordId, name, type, purpose }) {
  const list = (runtimeConfig.cfManagedRecords || []).filter((m) => !(m.name === name && m.type === type));
  list.push({ id: crypto.randomBytes(6).toString('hex'), zoneId, recordId, name, type, purpose, createdAt: new Date().toISOString() });
  saveConfig({ cfManagedRecords: list });
}

// Creates (or corrects) the host's A or AAAA record: DNS only, current IP.
// DynDNS keeps it up to date from then on.
async function cfEnsureHostRecord(host, type = 'A', purpose = 'vpn') {
  const ip = type === 'AAAA' ? await detectPublicIp(6).catch(() => { throw _httpError('Dieser Server hat keine öffentliche IPv6-Adresse.'); })
    : await cfGetPublicIp().catch(() => { throw _httpError('Die öffentliche IP konnte nicht ermittelt werden.'); });
  const cf = _cfRecordsOrThrow(await cfRecordsForHost(host), host);
  const same = cf.records.find((r) => r.type === type);
  let recordId;
  let action;
  if (same) {
    const r = await cfFetch(cf.token, `/zones/${cf.zone.zoneId}/dns_records/${same.id}`, 'PATCH', { content: ip, proxied: false });
    if (!r.success) throw _httpError(_cfErr(r));
    recordId = same.id;
    action = 'updated';
  } else {
    if (cf.records.some((r) => r.type === 'CNAME')) {
      throw _httpError(`Für ${cf.name} gibt es bei Cloudflare einen CNAME-Eintrag. Lösch ihn dort, dann kann Hearth den ${type}-Eintrag anlegen.`);
    }
    const r = await cfFetch(cf.token, `/zones/${cf.zone.zoneId}/dns_records`, 'POST',
      { type, name: cf.name, content: ip, ttl: 1, proxied: false, comment: 'Hearth VPN' });
    if (!r.success) throw _httpError(_cfErr(r));
    recordId = r.result?.id || null;
    action = 'created';
  }
  _trackManagedRecord({ zoneId: cf.zone.zoneId, recordId, name: cf.name, type, purpose });
  // The proxied cloud may also sit on the other record type (or a CNAME).
  if (cf.records.some((r) => r.proxied && r.id !== same?.id)) await cfHostDnsOnly(host).catch(() => {});
  return { action, ip, type, name: cf.name, zone: cf.zone.name || cf.zone.zoneId };
}

async function _cfUpdateManaged(rec, ip) {
  const zone = _cfZoneByZoneId(rec.zoneId);
  const token = cloudflare.tokenForZone(zone, runtimeConfig);
  if (!zone || !token) throw new Error('Zone oder Token fehlt');
  let r = rec.recordId ? await cfFetch(token, `/zones/${rec.zoneId}/dns_records/${rec.recordId}`, 'PATCH', { content: ip }) : null;
  if (r && r.success) return;
  if (r && !(r.errors || []).some((e) => e.code === 81044)) throw new Error(_cfErr(r));
  // Deleted at Cloudflare meanwhile: create it again.
  r = await cfFetch(token, `/zones/${rec.zoneId}/dns_records`, 'POST',
    { type: rec.type, name: rec.name, content: ip, ttl: 1, proxied: false, comment: 'Hearth VPN' });
  if (!r.success) throw new Error(_cfErr(r));
  saveConfig({ cfManagedRecords: (runtimeConfig.cfManagedRecords || []).map((m) => (m.id === rec.id ? { ...m, recordId: r.result?.id || null } : m)) });
}

// One DynDNS run. Talks to Cloudflare only when the IP changed, the last
// run failed, or it was started by hand. A changed IP or a manual run shows
// up in the task list; quiet runs only update the status line.
let _dynRun = null;
function dynDnsRun({ manual = false } = {}) {
  if (_dynRun) return _dynRun;
  _dynRun = _dynDnsRun(manual).finally(() => { _dynRun = null; });
  return _dynRun;
}

async function _dynDnsRun(manual) {
  const dyn = dyndns.normalize(runtimeConfig.dynDns);
  const now = new Date().toISOString();
  const save = (patch) => saveConfig({ dynDns: { ...dyndns.normalize(runtimeConfig.dynDns), lastRun: now, ...patch } });
  if (runtimeConfig.serverPublicIp) {
    save({ lastError: 'Eine feste öffentliche IP ist eingetragen.' });
    return { changed: false };
  }
  const list = dyndns.targets(runtimeConfig);
  let ip4;
  try { ip4 = await detectPublicIp(4); } catch (e) {
    save({ lastError: `Öffentliche IP nicht ermittelbar (${e.message})` });
    if (manual) await runTask({ kind: 'dyndns', subject: '', steps: ['ip'] }, async () => { throw new Error(`Öffentliche IP nicht ermittelbar (${e.message})`); }).catch(() => {});
    return { changed: false };
  }
  const ip6 = list.some((t) => t.type === 'AAAA') ? await detectPublicIp(6).catch(() => null) : null;
  const ipChanged = (dyn.lastIp4 && ip4 !== dyn.lastIp4) || (ip6 && dyn.lastIp6 && ip6 !== dyn.lastIp6);
  if (!list.length || !dyndns.needsUpdate(dyn, { ip4, ip6, manual })) {
    save({ lastIp4: ip4, lastIp6: ip6 || dyn.lastIp6, lastError: list.length ? dyn.lastError : '', ...(ipChanged ? { lastChange: now } : {}) });
    return { changed: false, ip4 };
  }

  const work = async (h) => {
    h.step?.('dnsUpdate');
    let ok = 0;
    const failed = [];
    for (const t of list) {
      const ip = t.type === 'AAAA' ? ip6 : ip4;
      try {
        if (!ip) throw new Error('keine öffentliche IPv6');
        if (t.source === 'rule') {
          const hit = _findRuleAnyList(t.id);
          if (hit) await cfSyncRule(hit.rule);
        } else {
          const rec = (runtimeConfig.cfManagedRecords || []).find((m) => m.id === t.id);
          if (rec) await _cfUpdateManaged(rec, ip);
        }
        ok++;
        h.log?.(`${t.type} ${t.name} → ${ip}`);
      } catch (e) {
        failed.push(`${t.name}: ${e.message}`);
        h.log?.(`${t.type} ${t.name}: ${e.message}`);
      }
    }
    save({
      lastIp4: ip4, lastIp6: ip6 || dyn.lastIp6, lastUpdated: ok,
      lastError: failed.join(' · '), ...(ipChanged || !dyn.lastIp4 ? { lastChange: now } : {}),
    });
    if (failed.length) throw new Error(failed.join(' · '));
    return { changed: true, ip4, updated: ok };
  };
  // Silent retries after an error; a task for a manual run or a new IP.
  if (manual || ipChanged || !dyn.lastIp4) {
    return runTask({ kind: 'dyndns', subject: ip4, steps: ['dnsUpdate'] }, work).catch(() => ({ changed: true, ip4, error: true }));
  }
  return work({}).catch(() => ({ changed: true, ip4, error: true }));
}

setInterval(() => {
  if (dyndns.isDue(runtimeConfig.dynDns)) dynDnsRun().catch(() => {});
}, 60e3).unref();

// Cloudflare – verify a token: a saved zone ({ id }), unsaved input
// ({ zoneId, apiToken }) or the global token ({}). With a zone, also
// checks access to it and returns its name.
app.post('/api/cloudflare/verify', requireAdmin, asyncHandler(async (req, res) => {
  const { id, zoneId: inZoneId, apiToken: inToken } = req.body || {};
  let token, zoneId;
  if (id) {
    const z = (runtimeConfig.cfZones || []).find((x) => x.id === id);
    if (!z) return res.status(404).json({ ok: false, error: 'Zone nicht gefunden' });
    token = cloudflare.tokenForZone(z, runtimeConfig); zoneId = z.zoneId;
  } else {
    token = (typeof inToken === 'string' && inToken.trim()) || runtimeConfig.cfApiToken;
    zoneId = typeof inZoneId === 'string' ? inZoneId.trim() : '';
  }
  const v = await cfFetch(token, '/user/tokens/verify');
  if (!v.success) return res.status(400).json({ ok: false, error: _cfErr(v, 'Ungültiges Token') });
  if (!zoneId) return res.json({ ok: true, message: v.result?.status || 'active' });
  const z = await cfFetch(token, `/zones/${zoneId}`);
  if (!z.success) return res.status(400).json({ ok: false, error: `Token gültig, aber kein Zugriff auf die Zone: ${_cfErr(z)}` });
  res.json({ ok: true, message: v.result?.status || 'active', name: z.result?.name || '' });
}));

// Cloudflare – zones (tokens are write-only)
app.get('/api/cloudflare/zones', requireAdmin, (req, res) => {
  res.json({ zones: cloudflare.publicZones(runtimeConfig), globalTokenSet: !!runtimeConfig.cfApiToken });
});

async function _cfZoneFromBody(body, existing = null) {
  const zoneId = String(body?.zoneId ?? existing?.zoneId ?? '').trim();
  if (!cloudflare.validZoneId(zoneId)) throw _httpError('Ungültige Zone-ID');
  if ((runtimeConfig.cfZones || []).some((z) => z.zoneId === zoneId && z.id !== existing?.id)) {
    throw _httpError('Diese Zone ist schon hinterlegt.');
  }
  // Token: a new value replaces, omitted/empty keeps, clearToken removes.
  let apiToken = existing?.apiToken || '';
  if (typeof body?.apiToken === 'string' && body.apiToken.trim() && !body.apiToken.startsWith('••••')) apiToken = body.apiToken.trim();
  if (body?.clearToken) apiToken = '';
  let name = cloudflare.normalizeDomain(body?.name ?? existing?.name ?? '');
  if (!name || zoneId !== existing?.zoneId) {
    try {
      const r = await cfFetch(apiToken || runtimeConfig.cfApiToken, `/zones/${zoneId}`);
      if (r.success && r.result?.name) name = r.result.name;
      else if (!name) throw _httpError(`Zone nicht lesbar: ${_cfErr(r)}`);
    } catch (e) {
      if (!name) throw _httpError(`Der Zonenname konnte nicht ermittelt werden (${e.message}). Trage ihn selbst ein.`);
    }
  }
  return { id: existing?.id || cloudflare.newZoneId(), name, zoneId, apiToken };
}

app.post('/api/cloudflare/zones', requireAdmin, asyncHandler(async (req, res) => {
  const zone = await _cfZoneFromBody(req.body);
  saveConfig({ cfZones: [...(runtimeConfig.cfZones || []), zone] });
  res.json({ ok: true, zone: cloudflare.publicZone(zone, runtimeConfig) });
}));

app.put('/api/cloudflare/zones/:id', requireAdmin, asyncHandler(async (req, res) => {
  const existing = (runtimeConfig.cfZones || []).find((z) => z.id === req.params.id);
  if (!existing) return res.status(404).json({ ok: false, error: 'Zone nicht gefunden' });
  const zone = await _cfZoneFromBody(req.body, existing);
  saveConfig({ cfZones: runtimeConfig.cfZones.map((z) => (z.id === existing.id ? zone : z)) });
  res.json({ ok: true, zone: cloudflare.publicZone(zone, runtimeConfig) });
}));

app.delete('/api/cloudflare/zones/:id', requireAdmin, (req, res) => {
  const before = runtimeConfig.cfZones || [];
  if (!before.some((z) => z.id === req.params.id)) return res.status(404).json({ ok: false, error: 'Zone nicht gefunden' });
  saveConfig({ cfZones: before.filter((z) => z.id !== req.params.id) });
  res.json({ ok: true });
});

// Which zone a domain would use (for the proxy rule dialog).
app.get('/api/cloudflare/zone-for', requireAuth, (req, res) => {
  const z = cloudflare.zoneForDomain(String(req.query.domain || ''), runtimeConfig.cfZones || []);
  res.json({ zone: z ? { id: z.id, name: z.name || z.zoneId } : null });
});

// Cloudflare – manual DNS sync for one rule (proxy, redirect or 404 host)
app.post('/api/cloudflare/dns-sync/:ruleId', requireAdmin, asyncHandler(async (req, res) => {
  const hit = _findRuleAnyList(req.params.ruleId);
  if (!hit) return res.status(404).json({ ok: false, error: 'Regel nicht gefunden' });
  const { cfDnsId, ip, zone } = await cfSyncRule(hit.rule);
  res.json({ ok: true, cfDnsId, ip, zone: zone.name || zone.zoneId });
}));

// Cloudflare – delete DNS record for one rule
app.delete('/api/cloudflare/dns-sync/:ruleId', requireAdmin, asyncHandler(async (req, res) => {
  const hit = _findRuleAnyList(req.params.ruleId);
  if (!hit) return res.status(404).json({ ok: false, error: 'Regel nicht gefunden' });
  await cfDeleteDnsRecord(hit.rule);
  _patchRuleAnyList(hit.rule.id, { cfSync: false, cfDnsId: null, cfDnsZoneId: null });
  res.json({ ok: true });
}));

// Cloudflare – Tunnel status
const CF_TUNNEL_CONTAINER = 'hearth-cloudflared';

app.get('/api/cloudflare/tunnel/status', requireAuth, asyncHandler(async (req, res) => {
  try {
    const c = docker.getContainer(CF_TUNNEL_CONTAINER);
    const info = await c.inspect();
    res.json({ ok: true, running: info.State.Running, status: info.State.Status });
  } catch (e) {
    res.json({ ok: true, running: false, status: 'not_found' });
  }
}));

app.post('/api/cloudflare/tunnel/start', requireAdmin, asyncHandler(async (req, res) => {
  const token = runtimeConfig.cfTunnelToken;
  if (!token) return res.status(400).json({ ok: false, error: 'Kein Tunnel-Token konfiguriert' });
  try {
    const existing = docker.getContainer(CF_TUNNEL_CONTAINER);
    const info = await existing.inspect().catch(() => null);
    if (info) {
      if (info.State.Running) return res.json({ ok: true, already: true });
      await existing.start();
      return res.json({ ok: true });
    }
  } catch(_) {}
  // dockerode's createContainer, unlike `docker run`, does not auto-pull a
  // missing image — without this the first-ever start fails with
  // "No such image: cloudflare/cloudflared:latest".
  await pullImage('cloudflare/cloudflared:latest');
  const container = await docker.createContainer({
    name: CF_TUNNEL_CONTAINER,
    Image: 'cloudflare/cloudflared:latest',
    Cmd: ['tunnel', '--no-autoupdate', 'run', '--token', token],
    // hearth.self marks this as Hearth-managed infra (excludes it from the
    // "N containers running" user-app count, same as vpn/firewall). The
    // self-update "find the main hearth container" lookup would otherwise
    // match this too (same hearth.self=true + name containing "hearth"), so
    // its exclusion list explicitly excludes "cloudflared" as well.
    Labels: { 'hearth.hide': 'true', 'hearth.self': 'true' },
    HostConfig: { RestartPolicy: { Name: 'unless-stopped' }, NetworkMode: 'host' },
  });
  await container.start();
  res.json({ ok: true });
}));

app.post('/api/cloudflare/tunnel/stop', requireAdmin, asyncHandler(async (req, res) => {
  try {
    const c = docker.getContainer(CF_TUNNEL_CONTAINER);
    await c.stop();
    res.json({ ok: true });
  } catch(e) {
    res.json({ ok: false, error: e.message });
  }
}));

// ---------------------------------------------------------------------------
// Firewall API
// ---------------------------------------------------------------------------
app.get('/api/firewall/available', requireAuth, asyncHandler(async (req, res) => {
  res.json({ available: await fwAvailable() });
}));

app.get('/api/firewall/status', requireAuth, asyncHandler(async (req, res) => {
  if (!await fwAvailable()) return res.json({ available: false });
  try {
    const [verbose, numbered] = await Promise.all([
      fwExec('ufw status verbose'),
      fwExec('ufw status numbered'),
    ]);
    const active = verbose.includes('Status: active');
    const ruleLines = numbered.split('\n').filter((l) => /^\[/.test(l.trim()));
    const ufwRules = ruleLines.map((l) => {
      const m = l.match(/\[\s*(\d+)\]\s+(.+?)\s+(ALLOW|DENY|LIMIT)\s+(IN|OUT|FWD)?\s*(.*)/i);
      if (!m) return null;
      const comment = (l.match(/# (.+)$/) || [])[1] || '';
      const hearthId = (comment.match(/hearth-rule-(\S+)/) || [])[1] || null;
      return { num: parseInt(m[1]), to: m[2].trim(), action: m[3].toUpperCase(), dir: (m[4] || 'IN').toUpperCase(), from: (m[5] || 'Anywhere').trim().replace(/#.*$/, '').trim(), comment, hearthId };
    }).filter(Boolean);
    // Merge stored Hearth rules (preserve order + metadata) with live UFW data
    const stored = runtimeConfig.firewallRules || [];
    const aliases = runtimeConfig.firewallAliases || [];
    res.json({ available: true, active, raw: verbose, rules: ufwRules, stored, aliases });
  } catch (e) {
    res.status(500).json({ available: true, error: e.message });
  }
}));

app.post('/api/firewall/rules', requireAdmin, asyncHandler(async (req, res) => {
  if (!await fwAvailable()) return res.status(503).json({ error: 'Firewall container not available' });
  const { action, port, proto = 'any', from = 'any', to = 'any', direction = 'in', iface = '', comment = '' } = req.body || {};
  if (!action || !port) return res.status(400).json({ error: 'action and port are required' });
  if (!isValidEndpoint(from)) return res.status(400).json({ error: `Invalid source: ${from}` });
  if (!isValidEndpoint(to))   return res.status(400).json({ error: `Invalid destination: ${to}` });
  if (!isValidPortSpec(port)) return res.status(400).json({ error: `Invalid port: ${port}` });
  const id = Date.now().toString(36);
  const rule = { id, action, port, proto, from, to, direction, iface, comment, enabled: true };
  const cmds = buildUfwCmds(rule, runtimeConfig.firewallAliases || []);
  const rules = [...(runtimeConfig.firewallRules || []), rule];
  saveConfig({ firewallRules: rules });
  for (const cmd of cmds) await fwExec(cmd);
  res.json({ ok: true, id, rules });
}));

app.put('/api/firewall/rules/reorder', requireAdmin, asyncHandler(async (req, res) => {
  if (!await fwAvailable()) return res.status(503).json({ error: 'Firewall container not available' });
  const { ids } = req.body || {};
  if (!Array.isArray(ids)) return res.status(400).json({ error: 'ids array required' });
  const current = runtimeConfig.firewallRules || [];
  const reordered = ids.map(id => current.find(r => r.id === id)).filter(Boolean);
  saveConfig({ firewallRules: reordered });
  const warnings = await syncFirewallRules(reordered);
  res.json({ ok: true, warnings });
}));

app.put('/api/firewall/rules/:id', requireAdmin, asyncHandler(async (req, res) => {
  if (!await fwAvailable()) return res.status(503).json({ error: 'Firewall container not available' });
  const { action, port, proto = 'any', from = 'any', to = 'any', direction = 'in', iface = '', comment = '' } = req.body || {};
  if (!isValidEndpoint(from)) return res.status(400).json({ error: `Invalid source: ${from}` });
  if (!isValidEndpoint(to))   return res.status(400).json({ error: `Invalid destination: ${to}` });
  if (!isValidPortSpec(port)) return res.status(400).json({ error: `Invalid port: ${port}` });
  const rules = runtimeConfig.firewallRules || [];
  const idx = rules.findIndex(r => r.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Rule not found' });
  rules[idx] = { ...rules[idx], action, port, proto, from, to, direction, iface, comment };
  saveConfig({ firewallRules: rules });
  const warnings = await syncFirewallRules(rules);
  res.json({ ok: true, warnings });
}));

app.patch('/api/firewall/rules/:id/toggle', requireAdmin, asyncHandler(async (req, res) => {
  if (!await fwAvailable()) return res.status(503).json({ error: 'Firewall container not available' });
  const rules = runtimeConfig.firewallRules || [];
  const rule = rules.find(r => r.id === req.params.id);
  if (!rule) return res.status(404).json({ error: 'Rule not found' });
  rule.enabled = rule.enabled === false ? true : false;
  saveConfig({ firewallRules: rules });
  const warnings = await syncFirewallRules(rules);
  res.json({ ok: true, enabled: rule.enabled !== false, warnings });
}));

app.delete('/api/firewall/rules/:id', requireAdmin, asyncHandler(async (req, res) => {
  if (!await fwAvailable()) return res.status(503).json({ error: 'Firewall container not available' });
  const rules = (runtimeConfig.firewallRules || []).filter(r => r.id !== req.params.id);
  saveConfig({ firewallRules: rules });
  const warnings = await syncFirewallRules(rules);
  res.json({ ok: true, warnings });
}));

// Legacy: delete by UFW rule number (expert mode + auto-rules)
app.delete('/api/firewall/rules/num/:num', requireAdmin, asyncHandler(async (req, res) => {
  if (!await fwAvailable()) return res.status(503).json({ error: 'Firewall container not available' });
  const num = parseInt(req.params.num, 10);
  if (!Number.isInteger(num) || num < 1) return res.status(400).json({ error: 'Invalid rule number' });
  const result = await fwExec(`echo y | ufw delete ${num}`);
  res.json({ ok: true, result });
}));

app.post('/api/firewall/toggle', requireAdmin, asyncHandler(async (req, res) => {
  if (!await fwAvailable()) return res.status(503).json({ error: 'Firewall container not available' });
  const { enable } = req.body || {};
  const result = await fwExec(enable ? 'ufw --force enable' : 'ufw disable');
  res.json({ ok: true, result });
}));

app.get('/api/firewall/logs', requireAuth, asyncHandler(async (req, res) => {
  if (!await fwAvailable()) return res.status(503).json({ error: 'Firewall container not available' });
  const lines = Math.min(parseInt(req.query.lines) || 100, 500);
  const raw = await fwExec(
    `tail -n ${lines} /var/log/ufw.log 2>/dev/null || dmesg 2>/dev/null | grep -i UFW | tail -n ${lines} || echo ""`
  ).catch(() => '');
  const entries = raw.split('\n').filter(l => l.includes('UFW')).map(l => {
    const action = (l.match(/\[UFW\s+(\w+)\]/) || l.match(/UFW\s+(\w+)/) || [])[1] || 'UNKNOWN';
    const src    = (l.match(/SRC=([\d.:a-fA-F]+)/) || [])[1] || '';
    const dst    = (l.match(/DST=([\d.:a-fA-F]+)/) || [])[1] || '';
    const proto  = (l.match(/PROTO=(\w+)/) || [])[1] || '';
    const dpt    = (l.match(/DPT=(\d+)/) || [])[1] || '';
    const spt    = (l.match(/SPT=(\d+)/) || [])[1] || '';
    const iface  = (l.match(/IN=(\S+)/) || [])[1] || '';
    const time   = (l.match(/^(\w+\s+\d+\s+[\d:]+)/) || [])[1] || '';
    return { time, action, src, dst, proto, dpt, spt, iface };
  }).filter(e => e.src);
  res.json({ ok: true, entries: entries.reverse() });
}));

// ---------------------------------------------------------------------------
// Firewall-Aliases (named, reusable IP/network or port lists)
// ---------------------------------------------------------------------------
function _fwCleanAliasInput(body, existingKind) {
  const name = String(body?.name || '').trim();
  const kind = existingKind || (body?.kind === 'port' ? 'port' : 'network');
  if (!ALIAS_NAME_RE.test(name)) throw fwError('Alias name must be alphanumeric (with - or _), no spaces');
  const members = [...new Set((Array.isArray(body?.members) ? body.members : []).map(m => String(m).trim()).filter(Boolean))];
  if (!members.length) throw fwError('At least one member is required');
  const bad = members.find(m => !isValidAliasMember(m, kind));
  if (bad) throw fwError(`Invalid ${kind} member: ${bad}`);
  return { name, kind, members };
}

app.post('/api/firewall/aliases', requireAdmin, asyncHandler(async (req, res) => {
  if (!await fwAvailable()) return res.status(503).json({ error: 'Firewall container not available' });
  const { name, kind, members } = _fwCleanAliasInput(req.body);
  const aliases = runtimeConfig.firewallAliases || [];
  if (aliases.some(a => a.kind === kind && a.name === name)) {
    return res.status(409).json({ error: `Alias @${name} already exists` });
  }
  const id = Date.now().toString(36);
  saveConfig({ firewallAliases: [...aliases, { id, name, kind, members }] });
  res.json({ ok: true, id, aliases: runtimeConfig.firewallAliases });
}));

app.put('/api/firewall/aliases/:id', requireAdmin, asyncHandler(async (req, res) => {
  if (!await fwAvailable()) return res.status(503).json({ error: 'Firewall container not available' });
  const aliases = runtimeConfig.firewallAliases || [];
  const idx = aliases.findIndex(a => a.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Alias not found' });
  const { name, kind, members } = _fwCleanAliasInput(req.body, aliases[idx].kind);
  if (aliases.some((a, i) => i !== idx && a.kind === kind && a.name === name)) {
    return res.status(409).json({ error: `Alias @${name} already exists` });
  }
  aliases[idx] = { ...aliases[idx], name, members };
  saveConfig({ firewallAliases: aliases });
  const warnings = await syncFirewallRules(runtimeConfig.firewallRules || []);
  res.json({ ok: true, warnings });
}));

app.delete('/api/firewall/aliases/:id', requireAdmin, asyncHandler(async (req, res) => {
  const aliases = runtimeConfig.firewallAliases || [];
  const alias = aliases.find(a => a.id === req.params.id);
  if (!alias) return res.status(404).json({ error: 'Alias not found' });
  const token = `@${alias.name}`;
  const usedBy = (runtimeConfig.firewallRules || []).filter(r => r.from === token || r.to === token || String(r.port) === token);
  if (usedBy.length) {
    return res.status(409).json({
      error: `Alias @${alias.name} is used by ${usedBy.length} rule(s)`,
      rules: usedBy.map(r => ({ id: r.id, comment: r.comment })),
    });
  }
  saveConfig({ firewallAliases: aliases.filter(a => a.id !== req.params.id) });
  res.json({ ok: true });
}));

// ---------------------------------------------------------------------------
// Firewall Export/Import
// ---------------------------------------------------------------------------
app.get('/api/firewall/export', requireAuth, asyncHandler(async (req, res) => {
  res.json({
    version: 1,
    exportedAt: new Date().toISOString(),
    rules: runtimeConfig.firewallRules || [],
    aliases: runtimeConfig.firewallAliases || [],
  });
}));

app.post('/api/firewall/import', requireAdmin, asyncHandler(async (req, res) => {
  if (!await fwAvailable()) return res.status(503).json({ error: 'Firewall container not available' });
  const { mode = 'replace', rules = [], aliases = [] } = req.body || {};
  if (!Array.isArray(rules) || !Array.isArray(aliases)) {
    return res.status(400).json({ error: 'rules and aliases must be arrays' });
  }

  const cleanAliases = aliases.map(a => {
    const { name, kind, members } = _fwCleanAliasInput(a);
    return { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name, kind, members };
  });
  const cleanRules = rules.map(r => {
    const rule = {
      id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      action: r.action, port: r.port, proto: r.proto || 'any',
      from: r.from || 'any', to: r.to || 'any', direction: r.direction || 'in',
      iface: r.iface || '', comment: r.comment || '', enabled: r.enabled !== false,
    };
    if (!rule.action || !rule.port) throw fwError('Each rule requires action and port');
    if (!isValidEndpoint(rule.from)) throw fwError(`Invalid source: ${rule.from}`);
    if (!isValidEndpoint(rule.to))   throw fwError(`Invalid destination: ${rule.to}`);
    if (!isValidPortSpec(rule.port)) throw fwError(`Invalid port: ${rule.port}`);
    return rule;
  });

  let finalAliases, finalRules;
  if (mode === 'merge') {
    const existingAliases = runtimeConfig.firewallAliases || [];
    const newAliases = cleanAliases.filter(a => !existingAliases.some(e => e.kind === a.kind && e.name === a.name));
    finalAliases = [...existingAliases, ...newAliases];
    finalRules = [...(runtimeConfig.firewallRules || []), ...cleanRules];
  } else {
    finalAliases = cleanAliases;
    finalRules = cleanRules;
  }

  saveConfig({ firewallAliases: finalAliases, firewallRules: finalRules });
  const warnings = await syncFirewallRules(finalRules);
  res.json({ ok: true, rules: finalRules, aliases: finalAliases, warnings });
}));

// ---------------------------------------------------------------------------
// Einstellungen (Admin)
// ---------------------------------------------------------------------------
app.get('/api/lang', (req, res) => {
  res.json({ lang: runtimeConfig.lang || 'de', guestPort: !!req.fromGuestPort });
});

function _readHostHostname() {
  try { return fs.readFileSync('/host/etc/hostname', 'utf8').trim(); } catch (_) {}
  try { return fs.readFileSync('/etc/hostname', 'utf8').trim(); } catch (_) {}
  return os.hostname();
}

app.get('/api/settings', requireAuth, (req, res) => {
  const sysHostname = _readHostHostname();
  const isAdmin = req.session?.role === 'admin';
  res.json({
    serverName: runtimeConfig.serverName,
    hostname: sysHostname,
    adminUser:  runtimeConfig.adminUser,
    lang:       runtimeConfig.lang || 'en',
    showOfflineApps:  !!runtimeConfig.showOfflineApps,
    refreshInterval:  runtimeConfig.refreshInterval ?? 15,
    autoUpdate:   runtimeConfig.autoUpdate ?? { enabled: true, hour: 0, minute: 0 },
    updateBranch: runtimeConfig.updateBranch || 'main',
    devMode:      isAdmin && !!runtimeConfig.devMode,
    port:        PORT,
    guestPort:   GUEST_PORT,
    configPort:      runtimeConfig.configPort      || PORT,
    configGuestPort: runtimeConfig.configGuestPort || GUEST_PORT,
    proxyPort:   PROXY_PORT,
    httpPort:    HTTP_PORT,
    configHttpPort:  runtimeConfig.configHttpPort  || HTTP_PORT,
    configProxyPort: runtimeConfig.configProxyPort || PROXY_PORT,
    dockerSocket: DOCKER_SOCKET,
    filesRoot:   FILES_ROOT,
    filesRootFull: FILES_ROOT === '/host',
    fileOwner:   fileOwnerLib.parseOwner(runtimeConfig.fileOwner) || fileOwnerLib.DEFAULT,
    dataDir:     DATA_DIR,
    version:     VERSION,
    sha:         selfUpdateLib.short(RUNNING_SHA),
    // Secrets never leave the server (Issue #2): only whether they are set,
    // and a masked hint for admins.
    cfApiTokenSet:     !!runtimeConfig.cfApiToken,
    cfApiTokenHint:    isAdmin ? cloudflare.maskToken(runtimeConfig.cfApiToken) : '',
    cfTunnelTokenSet:  !!runtimeConfig.cfTunnelToken,
    cfTunnelTokenHint: isAdmin ? cloudflare.maskToken(runtimeConfig.cfTunnelToken) : '',
    cfZones:           isAdmin ? cloudflare.publicZones(runtimeConfig) : [],
    cfConfigured:      (runtimeConfig.cfZones || []).some((z) => cloudflare.tokenForZone(z, runtimeConfig)),
    serverPublicIp:   runtimeConfig.serverPublicIp || '',
    autoUpdateLinux:        { enabled: false, excludeDocker: true, ...(runtimeConfig.autoUpdateLinux || {}) },
    // Schedule times are wall-clock times in this zone (the host's).
    timezone:               scheduleTimezone(),
    nextAutoUpdate:         updateSchedule.nextRun(runtimeConfig.autoUpdate ?? { hour: 0, minute: 0 }, new Date(), scheduleTimezone()).toISOString(),
    notifArchiveMax:        runtimeConfig.notifArchiveMax  || 500,
    proxyLogRetentionDays:  proxyLogRetentionDays(),
    containerAutoUpdates:   runtimeConfig.containerAutoUpdates || {},
    showStackSuggestions:   runtimeConfig.showStackSuggestions !== false,
    hiddenStackSuggestions: _hiddenStacks().map((h) => {
      const p = _stackPresetById(h.id);
      return { ...h, name: p?.name || h.id, services: (p?.services || []).map((x) => x.name) };
    }),
  });
});

app.post(
  '/api/settings',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const {
      serverName, lang, showOfflineApps, refreshInterval, autoUpdate, updateBranch,
      cfApiToken, cfZoneId, cfTunnelToken, serverPublicIp, configPort, configGuestPort,
      configHttpPort, configProxyPort, filesRootFull, showStackSuggestions,
    } = req.body || {};
    const updates = {};
    if (showStackSuggestions !== undefined) updates.showStackSuggestions = !!showStackSuggestions;

    if (serverName !== undefined) {
      const cleanName = (serverName || '').trim().replace(/[^a-zA-Z0-9-]/g, '').slice(0, 63) || 'hearth';
      updates.serverName = cleanName;
      // Apply to host system asynchronously
      const cmd = `docker run --rm --privileged --pid=host ${_hearthImage} ` +
        `sh -c "nsenter -t 1 -m -u -n -i -- sh -c 'printf %s ${cleanName} > /etc/hostname && hostname ${cleanName}'" 2>&1`;
      exec(cmd, err => { if (err) console.warn('[hostname] change failed:', err.message); });
    }
    if (lang !== undefined) updates.lang = lang;
    if (showOfflineApps !== undefined) updates.showOfflineApps = !!showOfflineApps;
    if (refreshInterval !== undefined) updates.refreshInterval = Number(refreshInterval) || 0;

    if (autoUpdate && typeof autoUpdate === 'object') {
      updates.autoUpdate = {
        enabled: autoUpdate.enabled !== false,
        hour:    Math.max(0, Math.min(23, parseInt(autoUpdate.hour)   || 0)),
        minute:  Math.max(0, Math.min(59, parseInt(autoUpdate.minute) || 0)),
      };
    }
    if (updateBranch && typeof updateBranch === 'string') {
      updates.updateBranch = updateBranch.trim().replace(/[^a-zA-Z0-9/_.-]/g, '') || 'main';
      // Andere Branches als main nur im Entwicklermodus
      if (updates.updateBranch !== 'main' && !runtimeConfig.devMode) {
        res.status(403);
        throw new Error('Einen anderen Update-Branch kannst du nur im Entwicklermodus wählen.');
      }
    }
    if (configPort !== undefined) {
      const p = parseInt(configPort, 10);
      if (p >= 1 && p <= 65535) updates.configPort = p;
    }
    if (configGuestPort !== undefined) {
      const p = parseInt(configGuestPort, 10);
      if (p >= 1 && p <= 65535) updates.configGuestPort = p;
    }
    if (configHttpPort !== undefined) {
      const p = parseInt(configHttpPort, 10);
      if (p >= 1 && p <= 65535) updates.configHttpPort = p;
    }
    if (configProxyPort !== undefined) {
      const p = parseInt(configProxyPort, 10);
      if (p >= 1 && p <= 65535) updates.configProxyPort = p;
    }
    // Only ever toggles between the two paths docker-compose.yml actually
    // mounts (/mnt/data is always available; /host requires the `- /:/host`
    // volume, already present unconditionally) — persisted here so it
    // survives regardless of what .env ends up containing after an update.
    if (filesRootFull !== undefined) {
      updates.configFilesRoot = filesRootFull ? '/host' : '/mnt/data';
    }
    if (req.body?.fileOwner !== undefined) {
      const o = fileOwnerLib.parseOwner(req.body.fileOwner);
      if (!o) throw Object.assign(new Error('Benutzer- und Gruppen-ID müssen Zahlen ab 0 sein.'), { statusCode: 400 });
      updates.fileOwner = o;
    }
    // Secrets are write-only: a new value replaces, empty or the masked hint
    // keeps the stored one, *Clear removes it.
    const isNewSecret = (v) => typeof v === 'string' && v.trim() && !v.startsWith('••••');
    if (isNewSecret(cfApiToken)) updates.cfApiToken = cfApiToken.trim();
    if (req.body?.cfApiTokenClear) updates.cfApiToken = '';
    if (isNewSecret(cfTunnelToken)) updates.cfTunnelToken = cfTunnelToken.trim();
    if (req.body?.cfTunnelTokenClear) updates.cfTunnelToken = '';
    // Older frontends still send a single cfZoneId: add it as a zone.
    if (typeof cfZoneId === 'string' && cfZoneId.trim() && cloudflare.validZoneId(cfZoneId.trim())
        && !(runtimeConfig.cfZones || []).some((z) => z.zoneId === cfZoneId.trim())) {
      updates.cfZones = [...(runtimeConfig.cfZones || []), { id: cloudflare.newZoneId(), name: '', zoneId: cfZoneId.trim(), apiToken: '' }];
      setTimeout(() => resolveCfZoneNames().catch(() => {}), 0);
    }
    if (serverPublicIp !== undefined) updates.serverPublicIp = (serverPublicIp || '').trim();
    const { proxyLogRetentionDays: logDays } = req.body || {};
    if (logDays !== undefined) {
      const d = parseInt(logDays, 10);
      if (d >= 1 && d <= 365) updates.proxyLogRetentionDays = d;
    }
    const { autoUpdateLinux } = req.body || {};
    if (autoUpdateLinux && typeof autoUpdateLinux === 'object') {
      updates.autoUpdateLinux = {
        enabled: !!autoUpdateLinux.enabled,
        // Default on: docker-ce/containerd updates restart Docker (Issue #1).
        excludeDocker: autoUpdateLinux.excludeDocker !== undefined
          ? autoUpdateLinux.excludeDocker !== false
          : runtimeConfig.autoUpdateLinux?.excludeDocker !== false,
      };
    }
    const { containerAutoUpdates } = req.body || {};
    if (containerAutoUpdates && typeof containerAutoUpdates === 'object') {
      const cleaned = {};
      for (const [name, cfg] of Object.entries(containerAutoUpdates)) {
        if (typeof name === 'string' && name.length < 256 && cfg && typeof cfg === 'object') {
          cleaned[name] = {
            enabled: !!cfg.enabled,
            hour:    Math.max(0, Math.min(23, parseInt(cfg.hour)   || 0)),
            minute:  Math.max(0, Math.min(59, parseInt(cfg.minute) || 0)),
          };
        }
      }
      updates.containerAutoUpdates = cleaned;
    }

    const prevContainerUpdates = runtimeConfig.containerAutoUpdates || {};
    const prevNightly = JSON.stringify([runtimeConfig.autoUpdate, runtimeConfig.autoUpdateLinux]);
    saveConfig(updates);
    if (updates.autoUpdate || updates.autoUpdateLinux || updates.containerAutoUpdates) {
      // A changed time only applies to future occurrences — never fire
      // immediately because the new time already passed today.
      const st = _schedState();
      st.containers = st.containers || {};
      const nowIso = new Date().toISOString();
      if (JSON.stringify([runtimeConfig.autoUpdate, runtimeConfig.autoUpdateLinux]) !== prevNightly) st.nightly = nowIso;
      if (updates.containerAutoUpdates) {
        for (const [n, c] of Object.entries(updates.containerAutoUpdates)) {
          if (JSON.stringify(prevContainerUpdates[n]) !== JSON.stringify(c)) st.containers[n] = nowIso;
        }
      }
      saveConfig({ schedulerState: st });
    }
    if (updates.proxyLogRetentionDays) pruneProxyLogs();
    res.json({ ok: true });
  })
);

app.post('/api/system/restart', requireAdmin, (req, res) => {
  res.json({ ok: true });
  setTimeout(() => process.exit(0), 400);
});

app.post('/api/system/reboot', requireAdmin, asyncHandler(async (req, res) => {
  res.json({ ok: true });
  setTimeout(() => {
    exec('docker run --rm --privileged --pid=host alpine sh -c "nsenter -t 1 -m -u -n -i -- reboot" 2>&1', () => {});
  }, 500);
}));

app.post('/api/system/shutdown', requireAdmin, asyncHandler(async (req, res) => {
  res.json({ ok: true });
  setTimeout(() => {
    exec('docker run --rm --privileged --pid=host alpine sh -c "nsenter -t 1 -m -u -n -i -- halt -p" 2>&1', () => {});
  }, 500);
}));

// Terminal: issue a one-time token the WebSocket handshake validates
app.post('/api/terminal/token', requireAdmin, (req, res) => {
  const { username } = req.body || {};
  if (!username || !/^[a-zA-Z0-9_.-]{1,64}$/.test(username)) {
    return res.status(400).json({ error: 'Ungültiger Benutzername' });
  }
  const token = crypto.randomBytes(24).toString('hex');
  _termTokens.set(token, { username, ts: Date.now() });
  // Expire after 30 s
  setTimeout(() => _termTokens.delete(token), 30000);
  res.json({ token });
});

// ---------------------------------------------------------------------------
// Setup-Wizard API (nur nutzbar, solange setupDone === false)
// ---------------------------------------------------------------------------
app.get('/api/setup/status', (req, res) => {
  res.json({ needed: !runtimeConfig.setupDone });
});

app.post('/api/setup', asyncHandler(async (req, res) => {
  if (runtimeConfig.setupDone) {
    return res.status(403).json({ error: 'Setup bereits abgeschlossen' });
  }
  const { adminUser, adminPassword, serverName, lang } = req.body || {};
  if (!adminUser || !adminPassword) {
    return res.status(400).json({ error: 'Benutzername und Passwort sind erforderlich' });
  }
  if (adminPassword.length < 8) {
    return res.status(400).json({ error: 'Passwort muss mindestens 8 Zeichen lang sein' });
  }
  const trimmedUser = adminUser.trim();
  const hashedPassword = await bcrypt.hash(adminPassword, BCRYPT_ROUNDS);
  saveConfig({
    adminUser: trimmedUser,
    adminPassword: hashedPassword,
    serverName: (serverName || 'Hearth').trim(),
    users: [{ username: trimmedUser, password: hashedPassword, role: 'admin', prefs: { mode: 'system' } }],
    ...(lang ? { lang } : {}),
  });
  res.json({ ok: true });
}));

// ---------------------------------------------------------------------------
// Auth-Routen
// ---------------------------------------------------------------------------

// Entwicklermodus: einschalten nur mit dem eigenen Passwort (gleiche Sperre
// gegen Durchprobieren wie die Anmeldung), ausschalten setzt den
// Update-Branch auf main zurück.
app.post('/api/devmode', requireAdmin, asyncHandler(async (req, res) => {
  const on = !!req.body?.on;
  if (!on) {
    saveConfig({ devMode: false, updateBranch: 'main' });
    return res.json({ ok: true, devMode: false, updateBranch: 'main' });
  }
  if (_isRateLimited(req.ip)) return res.status(429).json({ error: 'Zu viele Versuche. Warte ein paar Minuten.' });
  const user = (runtimeConfig.users || []).find((u) => u.username === req.session.user);
  const ok = !!user && await bcrypt.compare(String(req.body?.password || ''), user.password);
  if (!ok) { _registerFailedAttempt(req.ip); return res.status(401).json({ error: 'Falsches Passwort' }); }
  _clearRateLimit(req.ip);
  console.log(`[devmode] ${req.session.user}: Entwicklermodus eingeschaltet`);
  saveConfig({ devMode: true });
  res.json({ ok: true, devMode: true, updateBranch: runtimeConfig.updateBranch || 'main' });
}));

app.post('/api/login', asyncHandler(async (req, res) => {
  if (_isRateLimited(req.ip)) {
    return res.status(429).json({ error: 'Too many attempts — try again in a few minutes' });
  }
  const { username, password, rememberMe } = req.body || {};
  const users = runtimeConfig.users || [];
  const user  = users.find(u => u.username === username);
  if (!user) { _registerFailedAttempt(req.ip); return res.status(401).json({ error: 'Invalid username or password' }); }

  const passOk = await bcrypt.compare(String(password || ''), user.password);
  if (!passOk) { _registerFailedAttempt(req.ip); return res.status(401).json({ error: 'Invalid username or password' }); }
  _clearRateLimit(req.ip);

  if (user.totp_enabled && user.totp_secret) {
    req.session.pending2fa = username;
    req.session.pending2faRememberMe = !!rememberMe;
    return res.json({ pending: '2fa' });
  }

  req.session.regenerate(() => {
    req.session.authed = true;
    req.session.user   = username;
    req.session.role   = user.role;
    if (rememberMe) req.session.cookie.maxAge = 7 * 24 * 60 * 60 * 1000;
    _loginSeen(req, res, username);
    res.json({ ok: true, role: user.role });
  });
}));

app.post('/api/logout', (req, res) => {
  req.session.destroy(() => res.json({ ok: true }));
});

// ---------------------------------------------------------------------------
// 2FA / TOTP
// ---------------------------------------------------------------------------

app.get('/api/2fa/status', requireAuthOrSetupAccess, (req, res) => {
  const user = (runtimeConfig.users || []).find(u => u.username === effectiveUsername(req));
  if (!user) return res.status(404).json({ error: 'User not found' });
  res.json({ enabled: !!(user.totp_enabled && user.totp_secret) });
});

app.post('/api/2fa/setup', requireAuthOrSetupAccess, asyncHandler(async (req, res) => {
  const user = (runtimeConfig.users || []).find(u => u.username === effectiveUsername(req));
  if (!user) return res.status(404).json({ error: 'User not found' });
  const secret = authenticator.generateSecret();
  const otpauthUrl = authenticator.keyuri(user.username, runtimeConfig.serverName || 'Hearth', secret);
  const qrDataUrl = await QRCode.toDataURL(otpauthUrl);
  req.session.pending_totp_secret = secret;
  res.json({ secret, qrDataUrl });
}));

app.post('/api/2fa/enable', requireAuthOrSetupAccess, asyncHandler(async (req, res) => {
  const { token } = req.body || {};
  if (!token) return res.status(400).json({ error: 'Token required' });
  const secret = req.session.pending_totp_secret;
  if (!secret) return res.status(400).json({ error: 'No pending setup. Call /api/2fa/setup first.' });
  if (!authenticator.verify({ token: String(token), secret }))
    return res.status(401).json({ error: 'Invalid token' });
  const users = runtimeConfig.users || [];
  const user  = users.find(u => u.username === effectiveUsername(req));
  if (!user) return res.status(404).json({ error: 'User not found' });
  user.totp_secret  = secret;
  user.totp_enabled = true;
  delete req.session.pending_totp_secret;
  saveConfig({ users });

  // Setup-access is a one-shot bootstrap: burn it once this account has
  // both factors, so it can't be reused, and hand the frontend a signal to
  // redirect to the real login instead of granting a session directly —
  // that also proves the new passkey+2FA combo actually works end to end.
  let setupComplete = false;
  if (req.session.setupAccessUser && (user.passkeys || []).length > 0) {
    _tapKey = null;
    delete req.session.setupAccessUser;
    setupComplete = true;
  }
  res.json({ ok: true, setupComplete });
}));

app.post('/api/2fa/disable', requireAuth, asyncHandler(async (req, res) => {
  const { token } = req.body || {};
  if (!token) return res.status(400).json({ error: 'Token required' });
  const users = runtimeConfig.users || [];
  const user  = users.find(u => u.username === req.session.user);
  if (!user)              return res.status(404).json({ error: 'User not found' });
  if (!user.totp_enabled) return res.status(400).json({ error: '2FA is not enabled' });
  if (!authenticator.verify({ token: String(token), secret: user.totp_secret }))
    return res.status(401).json({ error: 'Invalid token' });
  user.totp_secret  = null;
  user.totp_enabled = false;
  saveConfig({ users });
  res.json({ ok: true });
}));

app.post('/api/2fa/verify', asyncHandler(async (req, res) => {
  if (_isRateLimited(req.ip)) {
    return res.status(429).json({ error: 'Too many attempts — try again in a few minutes' });
  }
  const pendingUser = req.session.pending2fa;
  if (!pendingUser) return res.status(400).json({ error: 'No pending 2FA login' });
  const { token } = req.body || {};
  if (!token) return res.status(400).json({ error: 'Token required' });
  const user = (runtimeConfig.users || []).find(u => u.username === pendingUser);
  if (!user || !user.totp_enabled) return res.status(400).json({ error: 'Invalid state' });
  if (!authenticator.verify({ token: String(token), secret: user.totp_secret })) {
    _registerFailedAttempt(req.ip);
    return res.status(401).json({ error: 'Invalid code' });
  }
  _clearRateLimit(req.ip);
  const remember = !!req.session.pending2faRememberMe;
  req.session.regenerate(() => {
    req.session.authed = true;
    req.session.user   = user.username;
    req.session.role   = user.role;
    if (remember) req.session.cookie.maxAge = 7 * 24 * 60 * 60 * 1000;
    _loginSeen(req, res, user.username);
    res.json({ ok: true, role: user.role });
  });
}));

// ---------------------------------------------------------------------------
// TAP-Key — bootstraps passkey+2FA setup for a NEW domain from the guest
// port, without ever exposing password login there. A passkey is scoped to
// the exact origin it was created on (WebAuthn's RP ID), so a passkey made
// on the LAN admin panel can't be used to log into e.g. a Reverse Proxy
// domain pointed at the guest port — but that domain's /login has password
// auth hidden by design once secured, so there'd be no way in to register
// a domain-scoped passkey at all. A TAP-Key, generated from an already-
// authenticated session, grants a narrow one-time "setup session"
// (req.session.setupAccessUser, NOT req.session.authed) that only the
// passkey-registration and 2FA-setup endpoints above accept — nothing else
// — and is burned the moment that account has both a passkey and 2FA.
// ---------------------------------------------------------------------------
let _tapKey = null; // { token, username, createdAt, expiresAt, attempts }

const TAPKEY_CHARS = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // Crockford-ish, no 0/O or 1/I/L mixups
function generateTapKeyToken() {
  const bytes = crypto.randomBytes(20);
  let raw = '';
  for (let i = 0; i < 20; i++) raw += TAPKEY_CHARS[bytes[i] % TAPKEY_CHARS.length];
  return raw.match(/.{1,4}/g).join('-');
}
function normalizeTapKeyInput(s) {
  return String(s || '').toUpperCase().replace(/[^0-9A-Z]/g, '');
}

app.get('/api/security/tap-key', requireAdmin, (req, res) => {
  if (!_tapKey || _tapKey.expiresAt < Date.now()) return res.json({ active: false });
  res.json({ active: true, expiresAt: _tapKey.expiresAt, forUsername: _tapKey.username });
});

app.post('/api/security/tap-key', requireAdmin, (req, res) => {
  const token = generateTapKeyToken();
  _tapKey = {
    token,
    username: req.session.user,
    createdAt: Date.now(),
    expiresAt: Date.now() + 24 * 60 * 60 * 1000,
    attempts: 0,
  };
  res.json({ token, expiresAt: _tapKey.expiresAt });
});

app.delete('/api/security/tap-key', requireAdmin, (req, res) => {
  _tapKey = null;
  res.json({ ok: true });
});

// Public/unauthenticated on purpose (no code, username, or expiry — just a
// bool) so the login page can decide whether to surface the "Zugang
// aktivieren" entry point at all, and the guest-port block page can redirect
// straight to /setup-access instead of dead-ending visitors who arrive with
// a TAP-Key but no way to use it yet.
app.get('/api/setup-access/status', (req, res) => {
  res.json({ active: !!(_tapKey && _tapKey.expiresAt > Date.now()) });
});

app.post('/api/setup-access/verify', asyncHandler(async (req, res) => {
  if (!_tapKey || _tapKey.expiresAt < Date.now()) {
    _tapKey = null;
    return res.status(400).json({ error: 'Kein aktiver Setup-Code.' });
  }
  if (_tapKey.attempts >= 10) {
    _tapKey = null;
    return res.status(429).json({ error: 'Zu viele Versuche — Code wurde ungültig gemacht.' });
  }
  _tapKey.attempts++;
  const input  = Buffer.from(normalizeTapKeyInput(req.body?.code));
  const actual = Buffer.from(normalizeTapKeyInput(_tapKey.token));
  const match  = input.length === actual.length && crypto.timingSafeEqual(input, actual);
  if (!match) return res.status(401).json({ error: 'Ungültiger Code.' });
  req.session.setupAccessUser = _tapKey.username;
  res.json({ ok: true });
}));

// ---------------------------------------------------------------------------
// Local HTTPS for the admin panel (self-signed, LAN IP) — WebAuthn/Passkeys
// require a secure context (HTTPS or localhost), which a plain-HTTP admin
// panel reached via its LAN IP never satisfies, so there'd otherwise be no
// way to register a passkey without exposing the panel through the
// Reverse Proxy first — exactly the thing the passkey gate is meant to
// require before that's allowed.
// ---------------------------------------------------------------------------
let _adminHttpsServer = null;

function startAdminHttpsServer() {
  if (_adminHttpsServer) return true;
  if (!certExists(ADMIN_LOCAL_CERT_KEY)) return false;
  const { cert, key } = certPaths(ADMIN_LOCAL_CERT_KEY);
  try {
    _adminHttpsServer = https
      .createServer({ cert: fs.readFileSync(cert), key: fs.readFileSync(key) }, app)
      .listen(ADMIN_HTTPS_PORT, () => {
        console.log(`\x1b[32m✓ Admin (HTTPS) https://localhost:${ADMIN_HTTPS_PORT}/admin\x1b[0m`);
      });
    return true;
  } catch (e) {
    console.warn('[HTTPS] Admin-HTTPS-Server konnte nicht gestartet werden:', e.message);
    _adminHttpsServer = null;
    return false;
  }
}

app.get('/api/security/local-https', requireAuth, (req, res) => {
  res.json({
    enabled: certExists(ADMIN_LOCAL_CERT_KEY),
    port: ADMIN_HTTPS_PORT,
    host: runtimeConfig.localHttpsHost || '',
    // WebAuthn rejects bare IPs as an RP ID, so passkeys need a real
    // hostname — <server-name>.local, resolvable via the mDNS (avahi)
    // Hearth sets up automatically on the host at boot.
    suggestedHost: `${_readHostHostname()}.local`,
  });
});

app.post('/api/security/local-https', requireAdmin, asyncHandler(async (req, res) => {
  const host = String(req.body?.host || '').trim();
  if (!host || !/^[a-zA-Z0-9.-]+$/.test(host)) {
    return res.status(400).json({ error: 'Gültiger Hostname oder IP erforderlich' });
  }
  await generateSelfSignedCert(ADMIN_LOCAL_CERT_KEY, [host, 'localhost', '127.0.0.1'], true);
  saveConfig({ localHttpsHost: host });
  const started = startAdminHttpsServer();
  res.json({ ok: true, port: ADMIN_HTTPS_PORT, url: `https://${host}:${ADMIN_HTTPS_PORT}/admin`, started });
}));

// Download the cert (not the key) so it can be imported into the OS/browser
// trust store — once trusted there, the browser accepts it without the
// per-visit warning, since it's now verifying against a certificate it
// already knows rather than an unknown one signed by nobody.
app.get('/api/security/local-https/cert', requireAuth, (req, res) => {
  if (!certExists(ADMIN_LOCAL_CERT_KEY)) return res.status(404).json({ error: 'Kein Zertifikat vorhanden' });
  const { cert } = certPaths(ADMIN_LOCAL_CERT_KEY);
  res.setHeader('Content-Disposition', 'attachment; filename="hearth-local.crt"');
  res.setHeader('Content-Type', 'application/x-x509-ca-cert');
  res.sendFile(cert);
});

// ---------------------------------------------------------------------------
// Passkeys / WebAuthn
// ---------------------------------------------------------------------------

function _webauthnOrigin(req) {
  const proto = req.headers['x-forwarded-proto'] || (req.secure ? 'https' : 'http');
  const host  = req.headers['x-forwarded-host'] || req.headers.host || 'localhost';
  const rpID  = host.split(':')[0];
  return { origin: `${proto}://${host}`, rpID };
}

app.get('/api/passkeys', requireAuth, (req, res) => {
  const user = (runtimeConfig.users || []).find(u => u.username === req.session.user);
  if (!user) return res.status(404).json({ error: 'User not found' });
  res.json((user.passkeys || []).map(pk => ({ id: pk.id, name: pk.name, createdAt: pk.createdAt, transports: pk.transports })));
});

app.post('/api/passkey/register-options', requireAuthOrSetupAccess, asyncHandler(async (req, res) => {
  const user = (runtimeConfig.users || []).find(u => u.username === effectiveUsername(req));
  if (!user) return res.status(404).json({ error: 'User not found' });
  const { rpID } = _webauthnOrigin(req);
  const options = await generateRegistrationOptions({
    rpName: runtimeConfig.serverName || 'Hearth',
    rpID,
    // Feste, neutrale Kennung: so ersetzt ein neuer Passkey auf demselben Gerät
    // den alten, statt sich daneben zu legen. Immer 32 Bytes (erlaubt sind 64).
    userID:      new Uint8Array(crypto.createHash('sha256').update(`hearth:${user.username}`).digest()),
    userName:    user.username,
    attestationType: 'none',
    excludeCredentials: (user.passkeys || []).map(pk => ({ id: pk.id, transports: pk.transports })),
    authenticatorSelection: { residentKey: 'preferred', userVerification: 'preferred' },
  });
  req.session.webauthn_reg_challenge = options.challenge;
  req.session.webauthn_rp_id         = rpID;
  res.json(options);
}));

app.post('/api/passkey/register-verify', requireAuthOrSetupAccess, asyncHandler(async (req, res) => {
  const challenge = req.session.webauthn_reg_challenge;
  const rpID      = req.session.webauthn_rp_id;
  if (!challenge || !rpID) return res.status(400).json({ error: 'No pending registration' });
  const { name, ...regResponse } = req.body || {};
  const { origin } = _webauthnOrigin(req);
  let verification;
  try {
    verification = await verifyRegistrationResponse({ response: regResponse, expectedChallenge: challenge, expectedOrigin: origin, expectedRPID: rpID });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
  if (!verification.verified) return res.status(400).json({ error: 'Verification failed' });
  const { id, publicKey, counter, transports } = verification.registrationInfo.credential;
  const users = runtimeConfig.users || [];
  const user  = users.find(u => u.username === effectiveUsername(req));
  if (!user) return res.status(404).json({ error: 'User not found' });
  if (!user.passkeys) user.passkeys = [];
  user.passkeys.push({
    id,
    publicKey: Buffer.from(publicKey).toString('base64'),
    counter,
    transports: transports || [],
    name:      (name || 'Passkey').trim().slice(0, 50),
    createdAt: new Date().toISOString(),
  });
  delete req.session.webauthn_reg_challenge;
  delete req.session.webauthn_rp_id;
  saveConfig({ users });
  res.json({ ok: true });
}));

app.post('/api/passkey/auth-options', asyncHandler(async (req, res) => {
  const { username } = req.body || {};
  const { rpID } = _webauthnOrigin(req);
  let allowCredentials = [];
  if (username) {
    const user = (runtimeConfig.users || []).find(u => u.username === username);
    if (user?.passkeys?.length)
      allowCredentials = user.passkeys.map(pk => ({ id: pk.id, transports: pk.transports }));
  }
  const options = await generateAuthenticationOptions({ rpID, userVerification: 'preferred', allowCredentials });
  req.session.webauthn_auth_challenge = options.challenge;
  req.session.webauthn_auth_rp_id     = rpID;
  res.json(options);
}));

app.post('/api/passkey/auth-verify', asyncHandler(async (req, res) => {
  const challenge = req.session.webauthn_auth_challenge;
  const rpID      = req.session.webauthn_auth_rp_id;
  if (!challenge || !rpID) return res.status(400).json({ error: 'No pending authentication' });
  const { origin } = _webauthnOrigin(req);
  const body = req.body || {};
  let matchedUser = null, matchedKey = null;
  for (const u of runtimeConfig.users || []) {
    const pk = (u.passkeys || []).find(k => k.id === body.id);
    if (pk) { matchedUser = u; matchedKey = pk; break; }
  }
  if (!matchedUser || !matchedKey) return res.status(400).json({ error: 'Passkey not found' });
  let verification;
  try {
    verification = await verifyAuthenticationResponse({
      response: body,
      expectedChallenge: challenge,
      expectedOrigin: origin,
      expectedRPID: rpID,
      credential: {
        id:         matchedKey.id,
        publicKey:  new Uint8Array(Buffer.from(matchedKey.publicKey, 'base64')),
        counter:    matchedKey.counter,
        transports: matchedKey.transports,
      },
    });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
  if (!verification.verified) return res.status(400).json({ error: 'Verification failed' });
  matchedKey.counter = verification.authenticationInfo.newCounter;
  saveConfig({ users: runtimeConfig.users });
  delete req.session.webauthn_auth_challenge;
  delete req.session.webauthn_auth_rp_id;
  // On the guest port, passkey alone isn't the full login — it's meant to
  // replace the password step, not stand in for both factors. Since
  // isAdminAccessSecured() already requires every admin to have 2FA before
  // this port can reach /login at all, matchedUser.totp_enabled will
  // normally be true here; the check is just a safety net.
  if (req.fromGuestPort && matchedUser.totp_enabled) {
    req.session.pending2fa = matchedUser.username;
    return res.json({ pending: '2fa' });
  }
  req.session.authed = true;
  req.session.user   = matchedUser.username;
  req.session.role   = matchedUser.role;
  _loginSeen(req, res, matchedUser.username);
  res.json({ ok: true, role: matchedUser.role });
}));

app.delete('/api/passkey/:id', requireAuth, (req, res) => {
  const users = runtimeConfig.users || [];
  const user  = users.find(u => u.username === req.session.user);
  if (!user) return res.status(404).json({ error: 'User not found' });
  const before = (user.passkeys || []).length;
  user.passkeys = (user.passkeys || []).filter(pk => pk.id !== req.params.id);
  if (user.passkeys.length === before) return res.status(404).json({ error: 'Passkey not found' });
  saveConfig({ users });
  res.json({ ok: true });
});

function _userMode(username) {
  const u = (runtimeConfig.users || []).find((x) => x.username === username);
  return themeLib.VALID_MODES.includes(u?.prefs?.mode) ? u.prefs.mode : 'system';
}

app.get('/api/me', (req, res) => {
  const authed = !!(req.session?.authed);
  res.json({
    authed,
    user:   req.session?.user || null,
    role:   req.session?.role || null,
    mode:   authed ? _userMode(req.session.user) : null,
  });
});

// Hell, Dunkel oder Wie das System, per account (also for viewers).
app.post('/api/me/mode', requireAuth, (req, res) => {
  const mode = req.body?.mode;
  if (!themeLib.VALID_MODES.includes(mode)) return res.status(400).json({ ok: false, error: 'mode must be light, dark or system' });
  const users = (runtimeConfig.users || []).map((u) =>
    (u.username === req.session.user ? { ...u, prefs: { ...(u.prefs || {}), mode } } : u));
  saveConfig({ users });
  res.json({ ok: true, mode });
});

// ---------------------------------------------------------------------------
// User management (admin only)
// ---------------------------------------------------------------------------
app.get('/api/users', requireAdmin, (req, res) => {
  res.json((runtimeConfig.users || []).map(u => ({ username: u.username, role: u.role })));
});

app.post('/api/users', requireAdmin, asyncHandler(async (req, res) => {
  const { username, password, role = 'viewer' } = req.body || {};
  if (!username?.trim() || !password) return res.status(400).json({ error: 'username and password required' });
  if (!['admin', 'viewer'].includes(role)) return res.status(400).json({ error: 'Invalid role' });
  if (password.length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters' });
  const users = runtimeConfig.users || [];
  if (users.find(u => u.username === username.trim())) return res.status(409).json({ error: 'Username already taken' });
  const hashed = await bcrypt.hash(password, BCRYPT_ROUNDS);
  users.push({ username: username.trim(), password: hashed, role, prefs: { mode: 'system' } });
  saveConfig({ users });
  res.json({ ok: true });
}));

app.delete('/api/users/:username', requireAdmin, (req, res) => {
  const { username } = req.params;
  if (username === req.session.user) return res.status(400).json({ error: "Cannot delete your own account" });
  const users = runtimeConfig.users || [];
  const target = users.find(u => u.username === username);
  if (!target) return res.status(404).json({ error: 'User not found' });
  if (target.role === 'admin' && users.filter(u => u.role === 'admin').length <= 1)
    return res.status(400).json({ error: 'Cannot delete the last admin' });
  saveConfig({ users: users.filter(u => u.username !== username) });
  res.json({ ok: true });
});

// Update own credentials (any user) or another user's role (admin only)
app.patch('/api/users/:username', requireAuth, asyncHandler(async (req, res) => {
  const { username } = req.params;
  const isSelf  = username === req.session.user;
  const isAdmin = req.session.role === 'admin';
  if (!isSelf && !isAdmin) return res.status(403).json({ error: 'Forbidden' });

  const users = runtimeConfig.users || [];
  const user  = users.find(u => u.username === username);
  if (!user) return res.status(404).json({ error: 'User not found' });

  const { currentPassword, newPassword, newUsername, role } = req.body || {};

  if (newPassword || newUsername) {
    if (!currentPassword) return res.status(400).json({ error: 'Current password required' });
    const passOk = await bcrypt.compare(String(currentPassword), user.password);
    if (!passOk) return res.status(401).json({ error: 'Current password is incorrect' });
    if (newPassword) {
      if (newPassword.length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters' });
      user.password = await bcrypt.hash(newPassword, BCRYPT_ROUNDS);
    }
    if (newUsername) {
      const trim = newUsername.trim();
      if (users.find(u => u.username === trim && u.username !== username))
        return res.status(409).json({ error: 'Username already taken' });
      user.username = trim;
      if (isSelf) req.session.user = trim;
    }
  }
  if (role && isAdmin && !isSelf) {
    if (!['admin', 'viewer'].includes(role)) return res.status(400).json({ error: 'Invalid role' });
    if (user.role === 'admin' && role !== 'admin' && users.filter(u => u.role === 'admin').length <= 1)
      return res.status(400).json({ error: 'Cannot demote the last admin' });
    user.role = role;
  }
  saveConfig({ users });
  res.json({ ok: true });
}));

// ---------------------------------------------------------------------------
// Stacks – Preset-Definitionen + API
// ---------------------------------------------------------------------------

// Mitgelieferte Stacks. Eigenheiten, die beim Installieren zählen:
//  - Dienste eines Stacks teilen sich das Netz hearth-<id> und erreichen
//    sich unter ihrem Schlüssel (http://prometheus:9090, mqtt://mosquitto).
//  - `{secret:name}` wird einmal pro Stack zufällig erzeugt (lib/stacks.js).
//  - `prepare` legt leere Ordner mit dem Besitzer an, unter dem das Image
//    läuft, und schreibt fehlende Startdateien. Nur hier, nie bei eigenen
//    oder Community-Stacks.
//  - `note`: i18n-Schlüssel für den Hinweis nach der Installation.
const _GRAFANA_DATASOURCE = `# Von Hearth angelegt: Prometheus aus demselben Stack als Datenquelle.
apiVersion: 1
datasources:
  - name: Prometheus
    type: prometheus
    access: proxy
    url: http://prometheus:9090
    isDefault: true
`;
const _PROMETHEUS_YML = `# Von Hearth angelegt. Ziele im Stack-Netz hearth-monitoring; Node Exporter
# läuft im Host-Netz und ist über host.docker.internal erreichbar.
global:
  scrape_interval: 30s
scrape_configs:
  - job_name: prometheus
    static_configs:
      - targets: ['localhost:9090']
  - job_name: cadvisor
    static_configs:
      - targets: ['cadvisor:8080']
  - job_name: node
    static_configs:
      - targets: ['host.docker.internal:9100']
`;
const _MOSQUITTO_CONF = `# Von Hearth angelegt. Anmelden mit Benutzer „hearth“; das Passwort steht
# beim Container „mosquitto“ in der Umgebungsvariable HEARTH_MQTT_PASSWORD.
listener 1883
listener 9001
protocol websockets
allow_anonymous false
password_file /mosquitto/config/passwd
persistence true
persistence_location /mosquitto/data/
log_dest stdout
`;
const _TZ = { key: 'TZ', value: 'Europe/Berlin' };
const _LSIO_ENV = [{ key: 'PUID', value: '1000' }, { key: 'PGID', value: '1000' }, _TZ];

const STACK_PRESETS = [
  {
    id: 'media',
    name: 'Media Stack',
    icon: '🎬',
    description: 'Complete media server: Jellyfin for streaming, Seerr for requests, Sonarr for TV shows, Radarr for movies, SABnzbd for downloads, and Prowlarr as indexer manager.',
    services: [
      {
        key: 'jellyfin', name: 'Jellyfin', description: 'Open-source media server',
        image: 'jellyfin/jellyfin', matchImages: ['jellyfin/jellyfin', 'linuxserver/jellyfin'], matchNames: ['jellyfin'],
        ports: [{ host: '8096', container: '8096' }],
        volumes: [
          { host: '{config}/jellyfin', container: '/config' },
          { host: '{config}/jellyfin-cache', container: '/cache' },
          { host: '{media}', container: '/media' },
        ],
        env: [_TZ],
      },
      {
        key: 'seerr', name: 'Seerr', description: 'Requests for movies and shows (successor of Overseerr/Jellyseerr)',
        image: 'ghcr.io/seerr-team/seerr:latest',
        matchImages: ['seerr-team/seerr', 'seerr/seerr', 'fallenbagel/jellyseerr', 'sctx/overseerr', 'linuxserver/overseerr'],
        matchNames: ['seerr', 'jellyseerr', 'overseerr'],
        ports: [{ host: '5055', container: '5055' }],
        volumes: [{ host: '{config}/seerr', container: '/app/config' }],
        env: [_TZ, { key: 'LOG_LEVEL', value: 'info' }],
        // Läuft als node (UID 1000) und braucht --init.
        extra: { init: true },
        prepare: { dirs: [{ path: '{config}/seerr', owner: '1000:1000' }] },
        note: 'stack.note.seerr',
      },
      {
        key: 'sonarr', name: 'Sonarr', description: 'Automatic TV show downloader',
        image: 'linuxserver/sonarr', matchImages: ['linuxserver/sonarr'], matchNames: ['sonarr'],
        ports: [{ host: '8989', container: '8989' }],
        volumes: [
          { host: '{config}/sonarr', container: '/config' },
          { host: '{media}/tv', container: '/tv' },
          { host: '{downloads}', container: '/downloads' },
        ],
        env: _LSIO_ENV,
      },
      {
        key: 'radarr', name: 'Radarr', description: 'Automatic movie downloader',
        image: 'linuxserver/radarr', matchImages: ['linuxserver/radarr'], matchNames: ['radarr'],
        ports: [{ host: '7878', container: '7878' }],
        volumes: [
          { host: '{config}/radarr', container: '/config' },
          { host: '{media}/movies', container: '/movies' },
          { host: '{downloads}', container: '/downloads' },
        ],
        env: _LSIO_ENV,
      },
      {
        key: 'sabnzbd', name: 'SABnzbd', description: 'Usenet downloader',
        image: 'linuxserver/sabnzbd', matchImages: ['linuxserver/sabnzbd'], matchNames: ['sabnzbd'],
        ports: [{ host: '8080', container: '8080' }],
        volumes: [
          { host: '{config}/sabnzbd', container: '/config' },
          { host: '{downloads}', container: '/downloads' },
        ],
        env: _LSIO_ENV,
      },
      {
        key: 'prowlarr', name: 'Prowlarr', description: 'Indexer manager for Sonarr & Radarr',
        image: 'linuxserver/prowlarr', matchImages: ['linuxserver/prowlarr'], matchNames: ['prowlarr'],
        ports: [{ host: '9696', container: '9696' }],
        volumes: [{ host: '{config}/prowlarr', container: '/config' }],
        env: _LSIO_ENV,
        optional: true,
      },
      {
        key: 'bazarr', name: 'Bazarr', description: 'Automatic subtitle downloads',
        image: 'linuxserver/bazarr', matchImages: ['linuxserver/bazarr'], matchNames: ['bazarr'],
        ports: [{ host: '6767', container: '6767' }],
        volumes: [
          { host: '{config}/bazarr', container: '/config' },
          { host: '{media}/tv', container: '/tv' },
          { host: '{media}/movies', container: '/movies' },
        ],
        env: _LSIO_ENV,
        optional: true,
      },
    ],
    paths: {
      config:    { label: 'Config',      default: '/opt/stacks/media', description: 'App configs (Sonarr, Radarr, …)' },
      media:     { label: 'Media library', default: '/mnt/media',       description: 'TV shows and movies folder' },
      downloads: { label: 'Downloads',    default: '/mnt/downloads',   description: 'Temporary downloads folder' },
    },
  },
  {
    id: 'home-automation',
    name: 'Home Automation',
    icon: '🏠',
    description: 'Smart home hub: Home Assistant as the control center, Mosquitto as MQTT broker, and Node-RED for automation rules.',
    services: [
      {
        key: 'homeassistant', name: 'Home Assistant', description: 'Open-source smart home platform',
        image: 'ghcr.io/home-assistant/home-assistant:stable',
        matchImages: ['home-assistant/home-assistant', 'homeassistant/home-assistant'],
        matchNames: ['homeassistant', 'home-assistant', 'hass'],
        ports: [{ host: '8123', container: '8123' }],
        volumes: [
          { host: '{config}/homeassistant', container: '/config' },
          { host: '/run/dbus', container: '/run/dbus', extra: ':ro' },
        ],
        env: [_TZ],
        extra: { privileged: true, network: 'host' },
      },
      {
        key: 'mosquitto', name: 'Mosquitto', description: 'MQTT broker',
        image: 'eclipse-mosquitto', matchImages: ['eclipse-mosquitto'], matchNames: ['mosquitto'],
        ports: [{ host: '1883', container: '1883' }, { host: '9001', container: '9001' }],
        volumes: [
          { host: '{config}/mosquitto/config', container: '/mosquitto/config' },
          { host: '{config}/mosquitto/data', container: '/mosquitto/data' },
          { host: '{config}/mosquitto/log', container: '/mosquitto/log' },
        ],
        // Ohne mosquitto.conf hört Mosquitto 2 nur auf localhost im Container.
        // Zugang nur mit Passwort; es steht hier, damit Admins es finden.
        env: [{ key: 'HEARTH_MQTT_USER', value: 'hearth' }, { key: 'HEARTH_MQTT_PASSWORD', value: '{secret:mqtt}' }],
        prepare: {
          dirs: [
            { path: '{config}/mosquitto/data', owner: '1883:1883' },
            { path: '{config}/mosquitto/log', owner: '1883:1883' },
          ],
          files: [
            { path: '{config}/mosquitto/config/mosquitto.conf', content: _MOSQUITTO_CONF },
            { path: '{config}/mosquitto/config/passwd', mode: '600', owner: '1883:1883', content: ({ secrets }) => stacksLib.mosquittoPasswd('hearth', secrets.mqtt) },
          ],
        },
        note: 'stack.note.mosquitto',
      },
      {
        key: 'nodered', name: 'Node-RED', description: 'Visual automation editor',
        image: 'nodered/node-red', matchImages: ['nodered/node-red'], matchNames: ['nodered', 'node-red'],
        ports: [{ host: '1880', container: '1880' }],
        volumes: [{ host: '{config}/nodered', container: '/data' }],
        env: [_TZ],
        // Läuft als UID 1000; ein von Docker als root angelegter Ordner ist nicht beschreibbar.
        prepare: { dirs: [{ path: '{config}/nodered', owner: '1000:1000' }] },
      },
      {
        key: 'zigbee2mqtt', name: 'Zigbee2MQTT', description: 'Zigbee devices without a vendor bridge',
        image: 'koenkk/zigbee2mqtt', matchImages: ['koenkk/zigbee2mqtt'], matchNames: ['zigbee2mqtt'],
        ports: [{ host: '8088', container: '8080' }],
        volumes: [
          { host: '{config}/zigbee2mqtt', container: '/app/data' },
          { host: '/run/udev', container: '/run/udev', extra: ':ro' },
        ],
        env: [
          _TZ,
          { key: 'ZIGBEE2MQTT_CONFIG_MQTT_SERVER', value: 'mqtt://mosquitto:1883' },
          { key: 'ZIGBEE2MQTT_CONFIG_MQTT_USER', value: 'hearth' },
          { key: 'ZIGBEE2MQTT_CONFIG_MQTT_PASSWORD', value: '{secret:mqtt}' },
        ],
        optional: true,
        note: 'stack.note.zigbee2mqtt',
      },
    ],
    paths: {
      config: { label: 'Config', default: '/opt/stacks/home', description: 'Config data for all services' },
    },
  },
  {
    id: 'monitoring',
    name: 'Monitoring',
    icon: '📊',
    description: 'Server monitoring: Grafana for dashboards, Prometheus for metrics, cAdvisor for container stats, and Node Exporter for host metrics.',
    services: [
      {
        key: 'grafana', name: 'Grafana', description: 'Metrics dashboards',
        image: 'grafana/grafana', matchImages: ['grafana/grafana'], matchNames: ['grafana'],
        ports: [{ host: '3000', container: '3000' }],
        volumes: [
          { host: '{config}/grafana', container: '/var/lib/grafana' },
          { host: '{config}/grafana-provisioning', container: '/etc/grafana/provisioning' },
        ],
        env: [{ key: 'GF_SECURITY_ADMIN_PASSWORD', value: '{secret:grafana-admin}' }],
        // Grafana läuft als UID 472.
        prepare: {
          dirs: [
            { path: '{config}/grafana', owner: '472:0' },
            { path: '{config}/grafana-provisioning/dashboards', owner: '472:0' },
            { path: '{config}/grafana-provisioning/plugins', owner: '472:0' },
            { path: '{config}/grafana-provisioning/alerting', owner: '472:0' },
          ],
          files: [{ path: '{config}/grafana-provisioning/datasources/hearth-prometheus.yml', content: _GRAFANA_DATASOURCE, owner: '472:0' }],
        },
        note: 'stack.note.grafana',
      },
      {
        key: 'prometheus', name: 'Prometheus', description: 'Metrics database',
        image: 'prom/prometheus', matchImages: ['prom/prometheus'], matchNames: ['prometheus'],
        ports: [{ host: '9090', container: '9090' }],
        volumes: [
          { host: '{config}/prometheus', container: '/etc/prometheus' },
          { host: '{config}/prometheus-data', container: '/prometheus' },
        ],
        env: [],
        extra: { extraHosts: ['host.docker.internal:host-gateway'] },
        // Ohne prometheus.yml startet Prometheus nicht; Daten schreibt es als nobody.
        prepare: {
          dirs: [{ path: '{config}/prometheus-data', owner: '65534:65534' }],
          files: [{ path: '{config}/prometheus/prometheus.yml', content: _PROMETHEUS_YML }],
        },
      },
      {
        key: 'cadvisor', name: 'cAdvisor', description: 'Live container resource usage',
        image: 'ghcr.io/google/cadvisor:latest',
        matchImages: ['google/cadvisor', 'cadvisor/cadvisor', 'gcr.io/cadvisor'],
        matchNames: ['cadvisor'],
        ports: [{ host: '8888', container: '8080' }],
        volumes: [
          { host: '/', container: '/rootfs', extra: ':ro' },
          { host: '/var/run', container: '/var/run', extra: ':ro' },
          { host: '/sys', container: '/sys', extra: ':ro' },
          { host: '/var/lib/docker/', container: '/var/lib/docker', extra: ':ro' },
          { host: '/dev/disk/', container: '/dev/disk', extra: ':ro' },
        ],
        env: [],
        extra: { privileged: true },
      },
      {
        key: 'node-exporter', name: 'Node Exporter', description: 'Host system metrics',
        image: 'prom/node-exporter', matchImages: ['prom/node-exporter'], matchNames: ['node-exporter', 'nodeexporter'],
        ports: [{ host: '9100', container: '9100' }],
        volumes: [
          { host: '/proc', container: '/host/proc', extra: ':ro' },
          { host: '/sys', container: '/host/sys', extra: ':ro' },
          { host: '/', container: '/rootfs', extra: ':ro' },
        ],
        // Ohne diese Pfade misst Node Exporter den eigenen Container statt des Hosts.
        cmd: ['--path.procfs=/host/proc', '--path.sysfs=/host/sys', '--path.rootfs=/rootfs'],
        env: [],
        extra: { network: 'host', pid: 'host' },
        // Läuft im Host-Netz; Prometheus kommt aus dem Stack-Netz. Hearths
        // Firewall (ufw, eingehend gesperrt) ließe das nicht durch.
        firewall: [{ port: '9100', proto: 'tcp', comment: 'Prometheus → Node Exporter' }],
        optional: true,
      },
    ],
    paths: {
      config: { label: 'Config', default: '/opt/stacks/monitoring', description: 'Prometheus config and Grafana data' },
    },
  },
  {
    id: 'security',
    name: 'Security & Passwords',
    icon: '🔐',
    description: 'Password management and user directory: Vaultwarden as a Bitwarden-compatible password manager and LLDAP as a lightweight LDAP server.',
    services: [
      {
        key: 'vaultwarden', name: 'Vaultwarden', description: 'Bitwarden-compatible password manager',
        image: 'vaultwarden/server', matchImages: ['vaultwarden/server'], matchNames: ['vaultwarden', 'bitwarden'],
        ports: [{ host: '3012', container: '80' }],
        volumes: [{ host: '{config}/vaultwarden', container: '/data' }],
        env: [],
        note: 'stack.note.vaultwarden',
      },
      {
        key: 'lldap', name: 'LLDAP', description: 'Lightweight LDAP server',
        image: 'lldap/lldap:stable', matchImages: ['lldap/lldap', 'nitnelave/lldap'], matchNames: ['lldap'],
        ports: [{ host: '17170', container: '17170' }, { host: '3890', container: '3890' }],
        volumes: [{ host: '{config}/lldap', container: '/data' }],
        env: [
          _TZ,
          { key: 'LLDAP_JWT_SECRET', value: '{secret:lldap-jwt}' },
          { key: 'LLDAP_KEY_SEED', value: '{secret:lldap-seed}' },
          { key: 'LLDAP_LDAP_USER_PASS', value: '{secret:lldap-admin}' },
          { key: 'LLDAP_LDAP_BASE_DN', value: 'dc=hearth,dc=local' },
        ],
        optional: true,
        note: 'stack.note.lldap',
      },
    ],
    paths: {
      config: { label: 'Config', default: '/opt/stacks/security', description: 'Password and auth data' },
    },
  },
];

function _matchService(service, rawContainers, stackId) {
  // Von Hearth installiert: Dienst und Stack müssen passen (zwei Stacks
  // dürfen einen Dienst gleichen Namens haben).
  for (const c of rawContainers) {
    const labels = c.Labels || {};
    if (labels['hearth.stack.service'] === service.key && (!labels['hearth.stack'] || !stackId || labels['hearth.stack'] === stackId)) return { c, type: 'labeled' };
  }
  for (const c of rawContainers) {
    const img  = (c.Image || '').toLowerCase();
    const name = ((c.Names || [])[0] || '').replace(/^\//, '').toLowerCase();
    if (service.matchImages?.some(m => img.includes(m.toLowerCase()))) return { c, type: 'fuzzy' };
    if (service.matchNames?.some(m => name === m || name.startsWith(m + '-') || name.startsWith(m + '_'))) return { c, type: 'fuzzy' };
  }
  return null;
}

function _enrichPreset(preset, rawContainers) {
  let detectedCount = 0;
  const services = (preset.services || []).map(svc => {
    const match = _matchService(svc, rawContainers, preset.id);
    if (match) detectedCount++;
    const state = match ? match.c.State : 'missing';
    const pub = (match?.c.Ports || []).find(p => String(p.PrivatePort) === String(svc.ports?.[0]?.container));
    return {
      key: svc.key, name: svc.name, description: svc.description,
      image: svc.image, optional: !!svc.optional,
      status: state,
      matchType: match?.type || null,
      containerId:   match?.c.Id || null,
      containerName: match ? ((match.c.Names || [])[0] || '').replace(/^\//, '') : null,
      hostPort: pub?.PublicPort || svc.ports?.[0]?.host || null,
      ports: svc.ports, volumes: svc.volumes, env: svc.env, extra: svc.extra || {},
    };
  });
  const required = services.filter(s => !s.optional);
  const runningCount = services.filter(s => s.status === 'running').length;
  return {
    id: preset.id, name: preset.name, icon: preset.icon || '📦', description: preset.description || '',
    paths: preset.paths || {},
    services,
    installOrder: stacksLib.installOrder(preset.services || []),
    custom: !!preset._custom,
    detected: detectedCount > 0,
    runningCount,
    totalCount: services.length,
    requiredCount: required.length,
    requiredRunning: required.filter(s => s.status === 'running').length,
  };
}

// Hidden stack suggestions: [{ id, hiddenAt }] (plain ids are accepted too).
function _hiddenStacks() {
  return (runtimeConfig.hiddenStackSuggestions || [])
    .map((h) => (typeof h === 'string' ? { id: h, hiddenAt: null } : h))
    .filter((h) => h && typeof h.id === 'string');
}

app.get('/api/stacks', requireAuth, asyncHandler(async (req, res) => {
  const rawContainers = await docker.listContainers({ all: true }).catch(() => []);
  const customStacks  = (runtimeConfig.customStacks || []).map(s => ({ ...s, _custom: true }));
  const allPresets    = [...STACK_PRESETS, ...customStacks];
  const hidden = new Set(_hiddenStacks().map((h) => h.id));
  res.json(allPresets.map(p => ({ ..._enrichPreset(p, rawContainers), suggestionHidden: hidden.has(p.id) })));
}));

function _stackPresetById(id) {
  return [...STACK_PRESETS, ...(runtimeConfig.customStacks || [])].find((p) => p.id === id) || null;
}

// Hide / show the suggestion card of one stack (stored server-side, so it
// stays hidden across restarts, updates and browsers).
app.post('/api/stacks/:id/suggestion/:action(hide|show)', requireAdmin, (req, res) => {
  if (!_stackPresetById(req.params.id)) return res.status(404).json({ error: 'Stack not found' });
  const rest = _hiddenStacks().filter((h) => h.id !== req.params.id);
  if (req.params.action === 'hide') rest.push({ id: req.params.id, hiddenAt: new Date().toISOString() });
  saveConfig({ hiddenStackSuggestions: rest });
  res.json({ ok: true, hiddenStackSuggestions: rest });
});

// ── Custom Stack CRUD ────────────────────────────────────────────────────────

// Shared with the community-submission GitHub Action — see lib/community-validation.js
const { assertValidStackDefinition: _validateCustomStack, validateThemeCss } = require('./lib/community-validation');

app.get('/api/stacks/custom', requireAuth, (req, res) => {
  res.json(runtimeConfig.customStacks || []);
});

app.post('/api/stacks/custom', requireAdmin, asyncHandler(async (req, res) => {
  const { json, url } = req.body || {};
  let stackDef;
  if (url) {
    const resp = await fetch(url);
    if (!resp.ok) throw new Error(`Fetch failed: ${resp.status} ${resp.statusText}`);
    stackDef = await resp.json();
  } else if (json) {
    stackDef = typeof json === 'string' ? JSON.parse(json) : json;
  } else {
    return res.status(400).json({ error: 'Provide json or url' });
  }
  _validateCustomStack(stackDef);
  const customs = runtimeConfig.customStacks || [];
  if ([...STACK_PRESETS, ...customs].find(p => p.id === stackDef.id))
    return res.status(409).json({ error: `Stack id "${stackDef.id}" already exists` });
  customs.push(stackDef);
  saveConfig({ customStacks: customs });
  res.json({ ok: true, id: stackDef.id });
}));

app.put('/api/stacks/custom/:id', requireAdmin, asyncHandler(async (req, res) => {
  const { json } = req.body || {};
  const stackDef = typeof json === 'string' ? JSON.parse(json) : json;
  _validateCustomStack(stackDef);
  if (stackDef.id !== req.params.id) return res.status(400).json({ error: 'id mismatch' });
  const customs = runtimeConfig.customStacks || [];
  const idx = customs.findIndex(s => s.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Custom stack not found' });
  customs[idx] = stackDef;
  saveConfig({ customStacks: customs });
  res.json({ ok: true });
}));

app.delete('/api/stacks/custom/:id', requireAdmin, (req, res) => {
  const customs = runtimeConfig.customStacks || [];
  const filtered = customs.filter(s => s.id !== req.params.id);
  if (filtered.length === customs.length) return res.status(404).json({ error: 'Custom stack not found' });
  saveConfig({ customStacks: filtered });
  res.json({ ok: true });
});

// ── Stack Deploy ─────────────────────────────────────────────────────────────

// Eigenes Netz pro Stack, damit sich die Dienste über ihren Namen finden.
async function _ensureStackNetwork(stackId) {
  const name = stacksLib.networkName(stackId);
  const list = await docker.listNetworks({ filters: { name: [name] } }).catch(() => []);
  if (!list.some((n) => n.Name === name)) {
    await docker.createNetwork({ Name: name, Driver: 'bridge', Labels: { 'hearth.stack': stackId } });
  }
  // Dienste, die Hearth früher (noch im Standard-Netz) für diesen Stack
  // installiert hat, kommen dazu – sonst fände z. B. ein neues Seerr das
  // alte Jellyfin nicht unter seinem Namen. Nur ein zusätzlicher Anschluss.
  const mine = await docker.listContainers({ all: true, filters: { label: [`hearth.stack=${stackId}`] } }).catch(() => []);
  for (const c of mine) {
    const nets = Object.keys(c.NetworkSettings?.Networks || {});
    if (nets.includes(name) || c.HostConfig?.NetworkMode === 'host' || nets.includes('host')) continue;
    const alias = c.Labels?.['hearth.stack.service'];
    await docker.getNetwork(name).connect({ Container: c.Id, EndpointConfig: alias ? { Aliases: [alias] } : {} }).catch(() => {});
  }
  return name;
}

// Port in Hearths Firewall freigeben, aber nur aus dem Netz des Stacks
// (nur mitgelieferte Stacks). Als normale Regel gespeichert, also in der
// Firewall-Ansicht sichtbar und löschbar. Ohne Firewall-Container: nichts.
async function _allowFromStackNetwork(network, rules) {
  if (!rules?.length || !await fwAvailable().catch(() => false)) return [];
  const info = await docker.getNetwork(network).inspect().catch(() => null);
  const subnet = info?.IPAM?.Config?.[0]?.Subnet;
  if (!subnet || !isValidEndpoint(subnet)) return [];
  const added = [];
  let all = runtimeConfig.firewallRules || [];
  for (const r of rules) {
    if (all.some((x) => x.from === subnet && String(x.port) === String(r.port) && x.action === 'allow')) continue;
    const rule = { id: Date.now().toString(36) + added.length, action: 'allow', port: String(r.port), proto: r.proto || 'tcp', from: subnet, to: 'any', direction: 'in', iface: '', comment: `Hearth: ${r.comment || network}`, enabled: true };
    all = [...all, rule];
    saveConfig({ firewallRules: all });
    for (const cmd of buildUfwCmds(rule, runtimeConfig.firewallAliases || [])) await fwExec(cmd);
    added.push({ port: rule.port, from: subnet });
  }
  return added;
}

// Host vorbereiten (nur mitgelieferte Stacks): ein Hilfscontainer mit dem
// Host unter /host legt Ordner und fehlende Startdateien an.
async function _prepareStackHost(plan) {
  if (!plan.dirs.length && !plan.files.length) return;
  const c = await docker.createContainer({
    Image: _hearthImage,
    Cmd: ['sh', '-c', stacksLib.prepareScript(plan)],
    Labels: { 'hearth.hide': 'true', 'hearth.ephemeral': 'true' },
    HostConfig: { Binds: ['/:/host'] },
  });
  try {
    await c.start();
    const r = await c.wait();
    if (r.StatusCode !== 0) {
      const logs = String(await c.logs({ stdout: true, stderr: true }).catch(() => '')).replace(/[\x00-\x08]/g, '').trim();
      throw new Error(`Vorbereitung fehlgeschlagen (${r.StatusCode}): ${logs.slice(-300)}`);
    }
  } finally {
    await c.remove({ force: true }).catch(() => {});
  }
}

app.post('/api/stacks/:presetId/services/:serviceKey/deploy', requireAdmin, asyncHandler(async (req, res) => {
  const customStacks = runtimeConfig.customStacks || [];
  const preset = [...STACK_PRESETS, ...customStacks].find(p => p.id === req.params.presetId);
  if (!preset) return res.status(404).json({ error: 'Stack not found' });
  const service = preset.services.find(s => s.key === req.params.serviceKey);
  if (!service) return res.status(404).json({ error: 'Service not found' });
  const builtin = STACK_PRESETS.includes(preset);
  const pathVars = req.body?.paths || {};

  // Passwörter des Stacks: einmal erzeugt, für alle Dienste gleich.
  const allSecrets = runtimeConfig.stackSecrets || {};
  const { secrets, changed } = stacksLib.ensureSecrets(allSecrets[preset.id], stacksLib.secretNames(service));
  if (changed) saveConfig({ stackSecrets: { ...allSecrets, [preset.id]: secrets } });

  const hostNet = service.extra?.network === 'host';
  // Belegte Ports (andere Container, Hearth selbst, Dienste auf dem Host)
  // werden auf den nächsten freien verschoben – im Host-Netz geht das nicht.
  const ports = hostNet ? (service.ports || []) : await resolvePortConflicts((service.ports || []).map((p) => ({ ...p })));
  const moved = ports.filter((p) => p._autoAssigned).map((p) => ({ container: p.container, from: (service.ports || []).find((o) => o.container === p.container)?.host, to: p.host }));

  const newC = await runTask({
    kind: 'stack-install', subject: `${preset.name}: ${service.name}`, steps: ['pull', 'create', 'start'],
    meta: { stack: preset.id, service: service.key },
  }, async (h) => {
    await pullImage(service.image, (pct) => h.progress(pct));
    h.step('create');
    if (builtin && service.prepare) {
      await _prepareStackHost(stacksLib.preparePlan(service, { pathVars, presetPaths: preset.paths, secrets }));
    }
    const network = hostNet ? null : await _ensureStackNetwork(preset.id);
    if (builtin && service.firewall) {
      const net = network || await _ensureStackNetwork(preset.id);
      for (const a of await _allowFromStackNetwork(net, service.firewall)) h.log(`Firewall: Port ${a.port} aus ${a.from} freigegeben`);
    }
    for (const m of moved) h.log(`Port ${m.from} ist belegt, nehme ${m.to}`);
    const spec = stacksLib.containerSpec({ preset, service, pathVars, secrets, ports, network });
    await _ownBindDirs(spec);
    const c = await docker.createContainer(spec);
    h.step('start');
    await c.start();
    return c;
  });
  res.json({ ok: true, id: newC.id, moved, note: service.note || null });
}));

// ── Stack Export ─────────────────────────────────────────────────────────────

app.get('/api/stacks/:presetId/export', requireAuth, (req, res) => {
  const customStacks = runtimeConfig.customStacks || [];
  const preset = [...STACK_PRESETS, ...customStacks].find(p => p.id === req.params.presetId);
  if (!preset) return res.status(404).json({ error: 'Stack not found' });
  const exportable = { ...preset };
  delete exportable._custom;
  // prepare/note/firewall gibt es nur bei mitgelieferten Stacks; ein Import als
  // eigener Stack würde sie ablehnen.
  exportable.services = (preset.services || []).map(({ prepare, note, firewall, ...svc }) => svc);
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Content-Disposition', `attachment; filename="${preset.id}.stack.json"`);
  res.send(JSON.stringify(exportable, null, 2));
});

// ── Community Stacks & Themes (fetch + cache) ─────────────────────────────────

const COMMUNITY_BASE = 'https://raw.githubusercontent.com/MarioundMB/Hearth/main/community';
let _commStacksCache  = null, _commStacksAt  = 0;
let _commThemesCache  = null, _commThemesAt  = 0;
const COMMUNITY_TTL = 3600_000; // 1 hour

app.get('/api/community/stacks', requireAuth, asyncHandler(async (req, res) => {
  const now = Date.now();
  if (!_commStacksCache || now - _commStacksAt > COMMUNITY_TTL || req.query.refresh) {
    const r = await fetch(`${COMMUNITY_BASE}/stacks/index.json`);
    if (!r.ok) throw new Error(`GitHub returned ${r.status}`);
    _commStacksCache = (await r.json()).stacks || [];
    _commStacksAt = now;
  }
  res.json(_commStacksCache);
}));

app.get('/api/community/themes', requireAuth, asyncHandler(async (req, res) => {
  const now = Date.now();
  if (!_commThemesCache || now - _commThemesAt > COMMUNITY_TTL || req.query.refresh) {
    const r = await fetch(`${COMMUNITY_BASE}/themes/index.json`);
    if (!r.ok) throw new Error(`GitHub returned ${r.status}`);
    // Only themes with a light and a dark mode that pass the contrast rules;
    // older one-mode entries in the catalog are left out.
    _commThemesCache = ((await r.json()).themes || [])
      .filter((t) => t && t.modes && themeLib.validateTheme(t).length === 0)
      .map((t) => ({ ...themeLib.cleanTheme(t), author: String(t.author || ''), description: String(t.description || '') }));
    _commThemesAt = now;
  }
  res.json(_commThemesCache);
}));

// ── Theme (Custom CSS) ────────────────────────────────────────────────────────

function _themeCss() {
  const t = runtimeConfig.customTheme;
  return t?.modes ? themeLib.themeToCss(t) : '';
}

app.get('/custom.css', (req, res) => {
  res.setHeader('Content-Type', 'text/css');
  res.setHeader('Cache-Control', 'no-store');
  res.send(_themeCss());
});

app.get('/api/theme', requireAuth, (req, res) => {
  const t = runtimeConfig.customTheme?.modes ? runtimeConfig.customTheme : themeLib.DEFAULT_THEME;
  const legacy = runtimeConfig.customThemeLegacy;
  res.json({
    id: t.id, name: t.name, sourceUrl: t.sourceUrl || null, modes: t.modes,
    builtIn: t === themeLib.DEFAULT_THEME,
    legacy: legacy ? { name: legacy.name, setAsideAt: legacy.setAsideAt || null } : null,
  });
});

// A theme: { id, name, modes: { dark, light } }, or CSS with a
// :root[data-mode="dark"] and a :root[data-mode="light"] block, or a url to
// either. Both modes are required and text has to stay readable in both.
app.post('/api/theme', requireAdmin, asyncHandler(async (req, res) => {
  let { css, url, id, name, modes } = req.body || {};
  let sourceUrl = null;
  if (url) {
    if (!/^https:\/\//i.test(String(url))) return res.status(400).json({ error: 'Die Adresse muss mit https:// beginnen.' });
    const r = await fetch(url);
    if (!r.ok) throw new Error(`Fetch failed: ${r.status}`);
    const text = await r.text();
    try { const j = JSON.parse(text); modes = j.modes; id = id || j.id; name = name || j.name; } catch (_) { css = text; }
    sourceUrl = url;
  }
  if (!modes && css) {
    const secErr = validateThemeCss(String(css), { requireColorVars: false });
    if (secErr.length) return res.status(400).json({ error: secErr[0] });
    const parsed = themeLib.parseThemeCss(String(css));
    if (!parsed) return res.status(400).json({ error: 'Das Theme braucht einen hellen und einen dunklen Modus: je einen Block :root[data-mode="light"] und :root[data-mode="dark"].' });
    modes = parsed.modes;
  }
  const candidate = { id: id || 'custom', name: name || 'Eigenes Theme', modes };
  const errors = themeLib.validateTheme(candidate);
  if (errors.length) return res.status(400).json({ error: errors[0], errors });
  const clean = themeLib.cleanTheme(candidate);
  const patch = { customTheme: { ...clean, sourceUrl } };
  // From the theme editor: also keep it in the list of own themes.
  if (req.body?.own === true) {
    const list = (runtimeConfig.ownThemes || []).filter((x) => x.id !== clean.id);
    patch.ownThemes = [{ ...clean, savedAt: new Date().toISOString() }, ...list].slice(0, OWN_THEMES_MAX);
  }
  saveConfig(patch);
  res.json({ ok: true, id: clean.id });
}));

const OWN_THEMES_MAX = 30;

app.get('/api/themes/own', requireAuth, (req, res) => {
  res.json((runtimeConfig.ownThemes || []).map((x) => ({ id: x.id, name: x.name, modes: x.modes, savedAt: x.savedAt || null })));
});

app.delete('/api/themes/own/:id', requireAdmin, (req, res) => {
  const list = runtimeConfig.ownThemes || [];
  if (!list.some((x) => x.id === req.params.id)) return res.status(404).json({ error: 'Theme nicht gefunden.' });
  saveConfig({ ownThemes: list.filter((x) => x.id !== req.params.id) });
  res.json({ ok: true });
});

// Submitted themes: name, time and the issue number once it is known (the
// issue is opened by the user on GitHub, Hearth only prepares it).
const THEME_SUBMISSIONS_MAX = 50;
const _submissionOut = (x) => ({
  id: x.id, name: x.name, themeId: x.themeId, author: x.author || '', description: x.description || '',
  submittedAt: x.submittedAt, issue: x.issue || null, modes: x.modes,
  state: x.state || 'prepared', reason: x.reason || '', actionFailed: !!x.actionFailed,
  prNumber: x.prNumber || null, checkedAt: x.checkedAt || null,
});

// State from the public GitHub API, no token. Asked at most every 10 minutes
// (a manual refresh at most once a minute); answers are cached with their
// ETag inside the client, and the rate limit is respected.
const _ghSubs = ghSubmissions.createClient({ fetch: (...a) => fetch(...a), api: process.env.HEARTH_GITHUB_API || undefined });
let _ghSubsAt = 0, _ghSubsLimitedUntil = 0, _ghSubsError = '';
const GH_SUBS_TTL = 10 * 60 * 1000, GH_SUBS_MIN = 60 * 1000;

app.get('/api/themes/submissions/status', requireAuth, asyncHandler(async (req, res) => {
  const list = runtimeConfig.themeSubmissions || [];
  const age = Date.now() - _ghSubsAt;
  const due = list.length && (age > GH_SUBS_TTL || (req.query.refresh && age > GH_SUBS_MIN));
  if (due) {
    _ghSubsAt = Date.now();
    try {
      const publishedNames = (_commThemesCache || []).map((x) => x.name);
      const r = await _ghSubs.check(list, { publishedNames });
      _ghSubsLimitedUntil = r.rateLimitedUntil || 0;
      _ghSubsError = '';
      if (Object.keys(r.updates).length) {
        saveConfig({ themeSubmissions: (runtimeConfig.themeSubmissions || []).map((x) => (r.updates[x.id] ? { ...x, ...r.updates[x.id] } : x)) });
      }
    } catch (e) {
      _ghSubsError = e.message;
    }
  }
  res.json({
    submissions: (runtimeConfig.themeSubmissions || []).map(_submissionOut),
    checkedAt: _ghSubsAt ? new Date(_ghSubsAt).toISOString() : null,
    rateLimitedUntil: _ghSubsLimitedUntil > Date.now() ? new Date(_ghSubsLimitedUntil).toISOString() : null,
    error: _ghSubsError || null,
  });
}));

app.get('/api/themes/submissions', requireAuth, (req, res) => {
  res.json((runtimeConfig.themeSubmissions || []).map(_submissionOut));
});

app.post('/api/themes/submissions', requireAdmin, (req, res) => {
  const b = req.body || {};
  const name = themeCore.cleanName(b.name);
  const author = String(b.author || '').trim().replace(/^@/, '');
  const description = String(b.description || '').replace(/\s+/g, ' ').trim().slice(0, 300);
  if (!name) return res.status(400).json({ error: 'Der Name fehlt.' });
  if (author && !themeCore.GH_USER_RE.test(author)) return res.status(400).json({ error: 'Das ist kein gültiger GitHub-Name.' });
  const candidate = { id: themeCore.slug(name), name, modes: b.modes };
  const errors = themeLib.validateTheme(candidate);
  if (errors.length) return res.status(400).json({ error: errors[0], errors });
  const entry = {
    id: crypto.randomBytes(6).toString('hex'), name, themeId: candidate.id, author, description,
    submittedAt: new Date().toISOString(), issue: null, modes: themeLib.cleanTheme(candidate).modes,
  };
  saveConfig({ themeSubmissions: [entry, ...(runtimeConfig.themeSubmissions || [])].slice(0, THEME_SUBMISSIONS_MAX) });
  res.json(_submissionOut(entry));
});

app.delete('/api/themes/submissions/:id', requireAdmin, (req, res) => {
  const list = runtimeConfig.themeSubmissions || [];
  if (!list.some((x) => x.id === req.params.id)) return res.status(404).json({ error: 'Einreichung nicht gefunden.' });
  saveConfig({ themeSubmissions: list.filter((x) => x.id !== req.params.id) });
  res.json({ ok: true });
});

// Colours and contrast, the same code the server checks with (lib/theme-core.js)
app.get('/js/theme-core.js', (req, res) => {
  res.type('application/javascript');
  res.sendFile(path.join(__dirname, 'lib', 'theme-core.js'));
});

app.delete('/api/theme', requireAdmin, (req, res) => {
  saveConfig({ customTheme: null });
  res.json({ ok: true });
});

// ── Changelog (GitHub Releases) ───────────────────────────────────────────────

let _changelogCache = null, _changelogAt = 0;

app.get('/api/changelog', requireAuth, asyncHandler(async (req, res) => {
  const now = Date.now();
  if (!_changelogCache || now - _changelogAt > COMMUNITY_TTL || req.query.refresh) {
    const r = await fetch('https://api.github.com/repos/MarioundMB/Hearth/releases?per_page=8', {
      headers: { 'User-Agent': 'Hearth-Panel', Accept: 'application/vnd.github+json' },
    });
    if (!r.ok) throw new Error(`GitHub API returned ${r.status}`);
    const data = await r.json();
    _changelogCache = data.map(rel => ({
      tag:  rel.tag_name,
      name: rel.name || rel.tag_name,
      body: rel.body || '',
      date: rel.published_at,
      url:  rel.html_url,
      prerelease: rel.prerelease,
    }));
    _changelogAt = now;
  }
  res.json(_changelogCache);
}));

// ---------------------------------------------------------------------------
// Linux system updates
// ---------------------------------------------------------------------------

function _detectPackageManager() {
  const checks = [
    ['/host/usr/bin/apt-get', 'apt'],
    ['/host/usr/bin/apt',     'apt'],
    ['/host/usr/bin/dnf',     'dnf'],
    ['/host/usr/bin/yum',     'yum'],
    ['/host/usr/bin/pacman',  'pacman'],
    ['/host/usr/bin/zypper',  'zypper'],
  ];
  for (const [p, name] of checks) if (fs.existsSync(p)) return name;
  return null;
}

function _checkRebootRequired() {
  return fs.existsSync('/host/var/run/reboot-required');
}

const _sysUpdateJobs = new Map();
let _sysUpdateJobSeq = 1;

// Linux updates run on the host as their own systemd unit (lib/linux-update.js,
// Issue #1). job.kind: 'upgrade' (all packages; Docker excluded unless the
// setting is off), 'docker' (only the Docker packages) or 'repair'
// (finish an interrupted dpkg run).
function _linuxExcludeDocker() {
  return runtimeConfig.autoUpdateLinux?.excludeDocker !== false;
}

function _linuxJobScript(kind, pm) {
  if (kind === 'docker') return linuxUpdate.dockerUpgradeScript(pm);
  if (kind === 'repair') return pm === 'apt' ? linuxUpdate.repairScript() : null;
  return linuxUpdate.upgradeScript(pm, { excludeDocker: _linuxExcludeDocker() });
}

function _readAptStatus(kind) {
  const unit = linuxUpdate.UNITS[kind];
  try {
    return linuxUpdate.parseStatus(fs.readFileSync(path.join('/host', linuxUpdate.STATUS_DIR, `${unit}.status`), 'utf8'));
  } catch (_) {
    return linuxUpdate.parseStatus('');
  }
}

function _markLinuxReported(kind) {
  const st = _schedState();
  st.linuxReported = st.linuxReported || {};
  const fin = _readAptStatus(kind).finished;
  if (fin) { st.linuxReported[kind] = fin; saveConfig({ schedulerState: st }); }
}

// Returns a promise that resolves with the job once it has finished.
function _runLinuxUpdateJob(job) {
  job.kind = job.kind || 'upgrade';
  let finish;
  const finished = new Promise((r) => { finish = r; });
  const fail = (msg) => {
    job.output = [msg];
    job.status = 'error'; job.exitCode = -1; job.done = true;
    finish(job);
    return finished;
  };
  const pm = _detectPackageManager();
  if (!pm) return fail('No supported package manager found.\n');
  const script = _linuxJobScript(job.kind, pm);
  if (!script) return fail(`Package manager '${pm}' not supported.\n`);
  const fullCmd = linuxUpdate.helperCommand(script, { unit: linuxUpdate.UNITS[job.kind] });
  const proc = spawn('docker', ['run', '--rm', '--privileged', '--pid=host',
    '--label', 'hearth.hide=true', '--label', 'hearth.ephemeral=true',
    _hearthImage, 'sh', '-c', fullCmd]);
  proc.stdout.on('data', d => job.output.push(d.toString()));
  proc.stderr.on('data', d => job.output.push(d.toString()));
  proc.on('error', (e) => { job.output.push(`${e.message}\n`); });
  proc.on('close', code => {
    job.rebootRequired = _checkRebootRequired();
    job.status   = code === 0 ? 'done' : 'error';
    job.exitCode = code;
    job.done     = true;
    console.log(`[LINUX-UPDATE] ${job.isAuto ? 'Scheduled' : 'Manual'} ${job.kind} run done (exit ${code}).`);
    // Reported by this process — don't report it again after a restart.
    _markLinuxReported(job.kind);
    finish(job);
  });
  return finished;
}

app.get('/api/system-updates/check', requireAuth, asyncHandler(async (req, res) => {
  const pm = _detectPackageManager();
  const rebootRequired = _checkRebootRequired();
  const lastRun = _readAptStatus('upgrade');
  if (!pm) return res.json({ pkgMgr: null, pending: null, rebootRequired, lastRun, error: 'Kein unterstützter Paketmanager' });
  const r = await linuxUpdate.runCheck(_exec, pm, _hearthImage);
  res.json({ ...r, rebootRequired, lastRun, excludeDocker: _linuxExcludeDocker() });
}));

function _startLinuxJob(kind, extra = {}) {
  const running = [..._sysUpdateJobs.values()].find(j => !j.done);
  if (running) return { job: running, started: false };
  const jobId = String(_sysUpdateJobSeq++);
  const job = { id: jobId, kind, status: 'running', output: [], done: false, rebootRequired: false, startedAt: Date.now(), ...extra };
  _sysUpdateJobs.set(jobId, job);
  if (_sysUpdateJobs.size > 20) _sysUpdateJobs.delete([..._sysUpdateJobs.keys()][0]);
  job.finished = _runLinuxUpdateJob(job);
  const task = _tasks.create({
    kind: `linux-${kind}`, subject: _detectPackageManager() || '', steps: ['run'],
    meta: { excludeDocker: kind === 'upgrade' && _linuxExcludeDocker() },
  });
  job.taskId = task.id;
  job.finished.then((j) => _finishLinuxTask(task.id, j));
  return { job, started: true };
}

function _finishLinuxTask(taskId, j) {
  _tasks.log(taskId, (j.output || []).join('').split(/\r?\n/).slice(-200).join('\n'));
  if (j.exitCode === 0) {
    const notes = [];
    if (j.kind === 'upgrade' && _linuxExcludeDocker()) notes.push('Docker-Pakete übersprungen');
    if (j.rebootRequired) notes.push('Neustart nötig');
    _tasks.done(taskId, notes.join(' · '));
  } else {
    _tasks.fail(taskId, updateSchedule.linuxJobNotification(j).body);
  }
}

function _linuxJobRunning() {
  return [..._sysUpdateJobs.values()].some(j => !j.done);
}

// Repair an interrupted dpkg (Issue #1). apt only.
app.post('/api/system-updates/repair', requireAdmin, (req, res) => {
  if (_detectPackageManager() !== 'apt') return res.status(400).json({ error: 'Reparatur gibt es nur für apt/dpkg.' });
  const { job, started } = _startLinuxJob('repair');
  if (!started) return res.status(409).json({ error: 'Es läuft bereits ein Linux-Update.', jobId: job.id });
  res.json({ jobId: job.id, status: 'started' });
});

// journalctl of the last runs (survives Hearth restarts).
app.get('/api/system-updates/log', requireAdmin, asyncHandler(async (req, res) => {
  const kind = ['upgrade', 'repair', 'docker'].includes(req.query.kind) ? req.query.kind : 'upgrade';
  const unit = linuxUpdate.UNITS[kind];
  try {
    const out = await _exec('docker', ['run', '--rm', '--privileged', '--pid=host',
      '--label', 'hearth.hide=true', '--label', 'hearth.ephemeral=true',
      _hearthImage, 'sh', '-c', linuxUpdate.helperCommand(linuxUpdate.journalScript(unit, parseInt(req.query.lines, 10) || 400))]);
    res.json({ unit, log: out, lastRun: _readAptStatus(kind) });
  } catch (e) {
    res.status(500).json({ unit, error: e.message, lastRun: _readAptStatus(kind) });
  }
}));

// kind 'upgrade' (default): all packages, Docker excluded per setting.
// kind 'docker': only the Docker packages — Docker and every container,
// Hearth included, restart while it runs.
app.post('/api/system-updates/install', requireAdmin, asyncHandler(async (req, res) => {
  const kind = req.body?.kind === 'docker' ? 'docker' : 'upgrade';
  if (_nightlyRunning) return res.status(409).json({ error: 'Das nächtliche Update läuft gerade.' });
  const { job, started } = _startLinuxJob(kind);
  res.json({ jobId: job.id, status: started ? 'started' : 'running' });
}));

app.get('/api/system-updates/job/:id', requireAdmin, (req, res) => {
  const job = _sysUpdateJobs.get(req.params.id);
  if (!job) return res.status(404).json({ error: 'Job nicht gefunden' });
  res.json({ kind: job.kind, status: job.status, exitCode: job.exitCode ?? null, output: job.output, done: job.done, rebootRequired: job.rebootRequired });
});

// ---------------------------------------------------------------------------
// Software-RAID (mdadm) — Host-Zugriff via nsenter + privileged container
// ---------------------------------------------------------------------------

function raidExec(cmd) {
  return new Promise(resolve => {
    const nsCmd = `nsenter -t 1 -m -u -n -i -- sh -c '${cmd.replace(/'/g, "'\\''")}'`;
    require('child_process').execFile(
      'docker',
      ['run', '--rm', '--privileged', '--pid=host', _hearthImage, 'sh', '-c', nsCmd],
      { timeout: 60_000 },
      (err, stdout, stderr) => resolve({
        stdout: (stdout || '').trim(),
        stderr: (stderr || '').trim(),
        ok:     !err
      })
    );
  });
}

// Allow only /dev/sdX, /dev/nvmeXnYpZ, /dev/vdX, /dev/xvdX etc.
function _validDev(d) {
  return /^\/dev\/[a-z][a-z0-9]+$/.test(String(d)) ? String(d) : null;
}
// Allow md0 … md127
function _validMd(name) {
  const n = String(name).replace(/^\/dev\//, '');
  return /^md\d{1,3}$/.test(n) ? `/dev/${n}` : null;
}

app.get('/api/raid/available', requireAuth, asyncHandler(async (req, res) => {
  try { res.json({ available: (await _raidStatus()).mdadm }); } catch (_) { res.json({ available: false }); }
}));

app.get('/api/raid/status', requireAuth, asyncHandler(async (req, res) => {
  let st;
  try { st = await _raidStatus(); } catch (e) { return res.json({ available: false, arrays: [], error: e.message }); }
  // mdadm.conf und fstab bleiben auf dem Server
  res.json({
    available: st.mdadm,
    arrays: st.arrays.map(({ brief, ...a }) => a),
    mkfs: st.mkfs,
    initramfs: st.initramfs ? st.initramfs.tool : null,
    busy: _diskBusy,
  });
}));

// Anlegen: Prüfen und mdadm --create in der Anfrage (Fehler kommen direkt
// zurück), danach als Aufgabe: mdadm.conf, initramfs, formatieren,
// einhängen, Erstsynchronisation. Die Laufwerkssperre hält bis zum Einhängen.
app.post('/api/raid/create', requireAdmin, asyncHandler(async (req, res) => {
  if (_diskBusy) { const e = new Error(`Gerade läuft schon: ${_diskBusy}. Warte, bis das fertig ist.`); e.statusCode = 409; throw e; }
  _diskBusy = 'RAID anlegen';
  let plan;
  try {
    const [model, status] = await Promise.all([_diskModel(), _raidStatus()]);
    plan = raidLib.planCreate(req.body, { model, status });
    for (const st of plan.steps) await _diskRun(st);
    _diskAudit(req, `RAID ${plan.mdPath} (RAID ${plan.level}) aus ${plan.devices.join(', ')} angelegt`);
  } catch (e) {
    _diskBusy = null;
    throw e;
  }
  _diskBusy = `RAID ${plan.md} einrichten`;
  let taskId = null;
  runTask({ kind: 'raid-create', subject: plan.md, steps: ['mdadmConf', 'initramfs', ...(plan.format ? ['format', 'mount'] : []), 'sync'], meta: { level: plan.level } },
    (h) => { taskId = h.id; return _raidSetup(plan, h, req); }).catch(() => { /* steht in der Aufgabe */ });
  res.json({ ok: true, md: plan.md, taskId, target: plan.format ? plan.format.target : null });
}));

async function _raidStatus() {
  const r = await _diskExec(raidLib.STATUS_ARGV, { timeout: 60_000 });
  if (!r.stdout) {
    const e = new Error('RAID-Status konnte nicht gelesen werden' + (r.stderr ? ': ' + r.stderr.trim().slice(0, 200) : ''));
    e.statusCode = 502;
    throw e;
  }
  return raidLib.parseStatus(r.stdout);
}

async function _writeMdadmConf(status, change) {
  const next = change(status.conf || '');
  if (!next.changed) return false;
  await _diskRun({ argv: raidLib.confWriteArgv(status.confPath), input: next.text });
  return true;
}

// initramfs erneuern; Fehler als Text zurück (der Aufrufer zeigt ihn an)
async function _raidInitramfs(status, h) {
  if (!status.initramfs) return 'Kein Werkzeug für das initramfs gefunden (update-initramfs, dracut oder mkinitcpio). Nach einem Neustart kann das Array anders heißen (z. B. md127).';
  try {
    await _diskRun({ argv: status.initramfs.argv, timeout: 15 * 60_000 });
    h?.log(`${status.initramfs.argv.join(' ')}: ok`);
    return null;
  } catch (e) {
    return `initramfs (${status.initramfs.tool}) ist fehlgeschlagen: ${e.message}`;
  }
}

async function _raidSetup(plan, h, req) {
  const warnings = [];
  try {
    h.step('mdadmConf');
    const brief = await _diskRun({ argv: ['mdadm', '--detail', '--brief', plan.mdPath] });
    let status = await _raidStatus();
    if (await _writeMdadmConf(status, (t) => raidLib.confAdd(t, brief.stdout))) h.log(`ARRAY-Zeile in ${status.confPath} ergänzt (Sicherung: ${status.confPath}.bak)`);

    h.step('initramfs');
    const w = await _raidInitramfs(status, h);
    if (w) { warnings.push(w); h.log(w); }

    if (plan.format) {
      const { fs: fsType, target } = plan.format;
      h.step('format');
      await _diskRun({ argv: disksLib.FS[fsType].mkfs(plan.mdPath, ''), timeout: 60 * 60_000 });
      _diskAudit(req, `${plan.mdPath} formatiert (${fsType})`);
      h.step('mount');
      const uuid = (await _diskRun({ argv: ['blkid', '-c', '/dev/null', '-s', 'UUID', '-o', 'value', plan.mdPath] })).stdout.trim();
      if (!/^[0-9A-Fa-f-]{4,64}$/.test(uuid)) throw new Error(`${plan.mdPath} hat nach dem Formatieren keine UUID.`);
      await _diskRun({ argv: ['mkdir', '-p', target] });
      status = await _raidStatus();
      if (disksLib.fstabAdd(status.fstab, uuid, target, fsType) !== status.fstab) {
        await _diskRun({ argv: disksLib.FSTAB_WRITE_ARGV, input: disksLib.fstabAdd(status.fstab, uuid, target, fsType) });
        h.log(`/etc/fstab: UUID=${uuid} ${target} ${fsType} defaults,nofail (Sicherung: /etc/fstab.hearth-bak)`);
      }
      const ma = await _diskExec(['mount', '-a']);
      if (!ma.ok) h.log(`mount -a: ${(ma.stderr || ma.stdout).trim().slice(0, 300)}`);
      let mounted = (await _diskExec(['findmnt', '-rn', '-o', 'TARGET', '-S', plan.mdPath])).stdout.split('\n').map((x) => x.trim());
      if (!mounted.includes(target)) {
        await _diskRun({ argv: ['mount', plan.mdPath, target] });
        mounted = (await _diskExec(['findmnt', '-rn', '-o', 'TARGET', '-S', plan.mdPath])).stdout.split('\n').map((x) => x.trim());
      }
      if (!mounted.includes(target)) throw new Error(`${plan.mdPath} ist nach dem Einhängen nicht unter ${target} zu sehen.`);
      await _ownFreshMount(target, fsType);
      _diskAudit(req, `${plan.mdPath} eingehängt unter ${target}`);
    }
  } finally {
    _diskBusy = null;
  }
  // Fehler beim initramfs sofort zeigen, nicht erst nach Stunden Sync
  if (warnings.length) throw new Error(`${warnings.join(' ')} Das Array läuft${plan.format ? ` und ist unter ${plan.format.target} eingehängt` : ''}; die Synchronisation läuft im Hintergrund weiter.`);

  h.step('sync', 'Das Array ist währenddessen schon nutzbar.');
  const every = Number(process.env.HEARTH_RAID_POLL_MS) || 15_000;
  for (;;) {
    const r = await _diskExec(['cat', '/proc/mdstat']);
    const arr = raidLib.parseMdstat(r.stdout).find((a) => a.name === plan.md);
    if (!arr) throw new Error(`${plan.mdPath} ist nicht mehr da.`);
    if (!arr.sync) break;
    const eta = arr.sync.finishMin != null ? (arr.sync.finishMin >= 90 ? `noch ${Math.round(arr.sync.finishMin / 60)} h` : `noch ${Math.round(arr.sync.finishMin)} min`) : (arr.sync.pending ? 'wartet' : '');
    h.progress(arr.sync.percent, eta);
    await new Promise((resolve) => setTimeout(resolve, every));
  }
  return { taskDetail: plan.format ? plan.format.target : plan.mdPath };
}

// Einmal nach dem Start: doppelte ARRAY-Zeilen aus früheren Versionen
// entfernen (Sicherung mdadm.conf.bak), dann initramfs erneuern.
async function _raidCleanConfOnce() {
  if (runtimeConfig.raidConfCleaned !== false) return;
  let status;
  try { status = await _raidStatus(); } catch (_) { return; } // ohne Host-Zugriff: beim nächsten Start
  if (!status.mdadm) { saveConfig({ raidConfCleaned: true }); return; }
  const d = raidLib.confDedupe(status.conf);
  if (d.removed) {
    try {
      await _diskRun({ argv: raidLib.confWriteArgv(status.confPath), input: d.text });
      console.log(`[raid] ${d.removed} doppelte ARRAY-Zeile(n) aus ${status.confPath} entfernt (Sicherung: ${status.confPath}.bak)`);
      const w = await _raidInitramfs(status);
      if (w) console.warn('[raid] ' + w);
    } catch (e) {
      console.warn('[raid] mdadm.conf aufräumen fehlgeschlagen:', e.message);
      return;
    }
  }
  saveConfig({ raidConfCleaned: true });
}
if (!process.env.HEARTH_DISK_FAKE || process.env.HEARTH_RAID_CLEAN_NOW) {
  setTimeout(() => _raidCleanConfOnce().catch(() => {}), Number(process.env.HEARTH_RAID_CLEAN_DELAY_MS) || 30_000).unref?.();
}

// Array verwalten: stoppen, Laufwerk hinzufügen, als defekt markieren,
// entfernen. Gleiche Regeln wie beim Anlegen (lib/raid.js planManage): frisch
// gelesene Laufwerke, keine Systemplatte, nichts in Benutzung, eine Aktion
// zur Zeit. mdadm-Fehler kommen als Fehler zurück, nicht als „ok“.
const _RAID_ACTIONS = { stop: 'stop', 'add-disk': 'add', 'fail-disk': 'fail', 'remove-disk': 'remove' };
app.post('/api/raid/array/:dev/:action(stop|add-disk|fail-disk|remove-disk)', requireAdmin, asyncHandler(async (req, res) => {
  const path = _validMd(req.params.dev);
  if (!path) return res.status(400).json({ error: 'Ungültiger Array-Name' });
  const name = path.slice(5);
  const action = _RAID_ACTIONS[req.params.action];
  await _diskLocked(`RAID ${name}: ${action}`, async () => {
    const [model, status] = await Promise.all([_diskModel(), _raidStatus()]);
    const arr = status.arrays.find((a) => a.name === name);
    const plan = raidLib.planManage(action, arr, req.body && req.body.disk, { model });
    for (const st of plan.steps) await _diskRun(st);
    _diskAudit(req, `RAID ${path}: ${action}${req.body && req.body.disk ? ' ' + req.body.disk : ''}`);
  });
  res.json({ ok: true });
}));

// Löschen: aushängen, eigene fstab-Zeile und ARRAY-Zeile entfernen, stoppen,
// Superblöcke löschen, initramfs erneuern. Bestätigung: Name des Arrays.
app.delete('/api/raid/array/:dev', requireAdmin, asyncHandler(async (req, res) => {
  const path = _validMd(req.params.dev);
  if (!path) return res.status(400).json({ error: 'Ungültiger Array-Name' });
  const name = path.slice(5);
  const warnings = await _diskLocked(`RAID ${name} löschen`, async () => {
    const [model, status] = await Promise.all([_diskModel(), _raidStatus()]);
    const arr = status.arrays.find((a) => a.name === name);
    const plan = raidLib.planDelete(arr, { model, confirm: (req.body && req.body.confirm) || req.query.confirm });
    const warn = [];
    for (const st of plan.unmount) {
      try { await _diskRun(st); } catch (e) {
        if (/busy/i.test(e.message)) e.message = `${st.argv[1]} wird gerade benutzt (Container oder offene Dateien). Stoppe die Nutzer zuerst.`;
        e.statusCode = 409;
        throw e;
      }
    }
    if (arr.fstab === 'hearth' && arr.fsUuid) {
      const next = disksLib.fstabRemove(status.fstab, { uuid: arr.fsUuid });
      if (next !== status.fstab) await _diskRun({ argv: disksLib.FSTAB_WRITE_ARGV, input: next });
    }
    await _diskRun(plan.stop);
    for (const st of plan.zero) {
      try { await _diskRun(st); } catch (e) { warn.push(e.message); }
    }
    if (arr.uuid) await _writeMdadmConf(status, (t) => raidLib.confRemove(t, arr.uuid));
    const w = await _raidInitramfs(status);
    if (w) warn.push(w);
    _diskAudit(req, `RAID ${path} gelöscht (${plan.zero.map((z) => z.argv[2]).join(', ')})`);
    return warn;
  });
  res.json({ ok: true, warnings });
}));

// ---------------------------------------------------------------------------
// Partitionsmanager (Einstellungen › Speicher)
// ---------------------------------------------------------------------------
// Befehle laufen als argv ohne Shell in einem privilegierten Einweg-Container
// per nsenter im Host (wie beim RAID). Vor jeder Änderung liest der Server den
// Zustand neu und prüft die Regeln aus lib/disks.js: Systemplatte, eingehängt,
// RAID/LVM/Swap, fremde fstab-Zeilen. Es läuft immer nur eine Aktion.
// Für Tests: HEARTH_DISK_FAKE=<state.json> ersetzt die Ausführung.

function _diskExecReal(argv, { input, timeout = 60_000 } = {}) {
  return new Promise((resolve) => {
    const args = ['run', '--rm', ...(input != null ? ['-i'] : []), '--privileged', '--pid=host', _hearthImage,
      'nsenter', '-t', '1', '-m', '-u', '-n', '-i', '--', ...argv];
    const child = require('child_process').execFile('docker', args, { timeout, maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ ok: !err, stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
    if (input != null) child.stdin.end(input);
  });
}

function _diskExecFake(file) {
  return async (argv, { input } = {}) => {
    const state = JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.appendFileSync(file + '.calls', JSON.stringify({ argv, input: input ?? null }) + '\n');
    const isStatus = argv[0] === 'sh' && argv[2] === disksLib.STATUS_ARGV[2];
    const isRaid = argv[0] === 'sh' && argv[2] === raidLib.STATUS_ARGV[2];
    if (isRaid) {
      if (Array.isArray(state.raidQueue) && state.raidQueue.length) {
        state.raid = state.raidQueue.shift();
        fs.writeFileSync(file, JSON.stringify(state));
      }
      return state.raid != null ? { ok: true, stdout: state.raid, stderr: '' } : { ok: false, stdout: '', stderr: 'kein RAID-Status' };
    }
    const key = isStatus ? 'status' : argv.join(' ');
    if (isStatus && Array.isArray(state.statusQueue) && state.statusQueue.length) {
      const next = state.statusQueue.shift();
      state.status = next;
      fs.writeFileSync(file, JSON.stringify(state));
    }
    if (state.fail && state.fail[key]) return { ok: false, stdout: '', stderr: state.fail[key] };
    // wechselnde Ausgaben (z. B. /proc/mdstat während der Synchronisation)
    if (state.outQueue && Array.isArray(state.outQueue[key]) && state.outQueue[key].length) {
      const next = state.outQueue[key].shift();
      fs.writeFileSync(file, JSON.stringify(state));
      return { ok: true, stdout: next, stderr: '' };
    }
    return { ok: true, stdout: isStatus ? state.status : (state.out && state.out[key]) || '', stderr: '' };
  };
}

const _diskExec = process.env.HEARTH_DISK_FAKE ? _diskExecFake(process.env.HEARTH_DISK_FAKE) : _diskExecReal;

async function _diskRun(step) {
  const r = await _diskExec(step.argv, { input: step.input, timeout: step.timeout });
  if (!r.ok) {
    const msg = (r.stderr || r.stdout || 'unbekannter Fehler').trim().split('\n').filter(Boolean).slice(-3).join(' · ').slice(0, 400);
    const e = new Error(`${step.argv[0]}: ${msg}`);
    e.statusCode = 500;
    throw e;
  }
  return r;
}

async function _diskModel() {
  const r = await _diskExec(disksLib.STATUS_ARGV, { timeout: 60_000 });
  if (!r.stdout) {
    const e = new Error('Laufwerke konnten nicht gelesen werden' + (r.stderr ? ': ' + r.stderr.trim().slice(0, 200) : ''));
    e.statusCode = 502;
    throw e;
  }
  const st = disksLib.parseStatus(r.stdout);
  let dockerRoot = null;
  try { dockerRoot = (await docker.info()).DockerRootDir || null; } catch (_) { /* ohne Docker */ }
  const model = disksLib.buildModel(st, {
    showLoop: process.env.HEARTH_DISKS_LOOP === '1',
    protectPaths: [process.env.DATA_DIR || null, dockerRoot],
  });
  model.fstab = st.fstab;
  return model;
}

let _diskBusy = null;
async function _diskLocked(what, fn) {
  if (_diskBusy) { const e = new Error(`Gerade läuft schon: ${_diskBusy}. Warte, bis das fertig ist.`); e.statusCode = 409; throw e; }
  _diskBusy = what;
  try { return await fn(); } finally { _diskBusy = null; }
}

function _diskAudit(req, text) {
  const who = (req.session && req.session.user) || '?';
  console.log(`[disks] ${who}: ${text}`);
}

async function _fstabWrite(model, change) {
  const next = change(model.fstab || '');
  if (next === (model.fstab || '')) return;
  await _diskRun({ argv: disksLib.FSTAB_WRITE_ARGV, input: next });
}

// Neu einlesen, bis die Partition am erwarteten Startsektor da ist
async function _diskWaitPart(diskName, startSector) {
  for (let i = 0; i < 10; i++) {
    const m = await _diskModel();
    const d = m.disks.find((x) => x.name === diskName);
    const p = d && d.parts.find((x) => x.startSector === startSector);
    if (p) return { model: m, disk: d, part: p };
    await new Promise((r) => setTimeout(r, 700));
  }
  const e = new Error('Die neue Partition ist angelegt, aber noch nicht erschienen. Lade die Seite neu.');
  e.statusCode = 500;
  throw e;
}

// Ein frisch formatiertes Laufwerk gehört root; Container könnten nicht darauf
// schreiben. Nur die leere Wurzel bekommt den eingestellten Besitzer.
async function _ownFreshMount(target, fstype) {
  const argv = fileOwnerLib.mountArgv(target, fstype, fileOwnerLib.parseOwner(runtimeConfig.fileOwner) || fileOwnerLib.DEFAULT);
  if (!argv) return;
  const r = await _diskExec(argv);
  if (!r.ok) console.warn(`[disks] Besitzer von ${target} nicht gesetzt: ${(r.stderr || r.stdout).trim().slice(0, 200)}`);
}

async function _diskMountPart(model, part, autoMount) {
  const target = disksLib.mountTarget(part, model);
  for (const st of disksLib.planMount(part, target)) await _diskRun(st);
  await _ownFreshMount(target, part.fstype);
  if (autoMount && part.uuid) await _fstabWrite(model, (txt) => disksLib.fstabAdd(txt, part.uuid, target, part.fstype));
  return target;
}

app.get('/api/disks', requireAdmin, asyncHandler(async (req, res) => {
  try {
    const m = await _diskModel();
    res.json({ available: true, busy: _diskBusy, disks: m.disks, mkfs: m.mkfs });
  } catch (e) {
    res.json({ available: false, busy: _diskBusy, error: e.message, disks: [], mkfs: [] });
  }
}));

// Neue, leere GPT-Partitionstabelle (löscht alles auf dem Laufwerk)
app.post('/api/disks/:name/table', requireAdmin, asyncHandler(async (req, res) => {
  await _diskLocked('Partitionstabelle', async () => {
    const model = await _diskModel();
    const disk = disksLib.findDisk(model, req.params.name);
    disksLib.assertWritable(disk);
    for (const p of disk.parts) disksLib.assertPartFree(p);
    if (disk.inUse) { const e = new Error(`${disk.path} wird gerade benutzt.`); e.statusCode = 409; throw e; }
    disksLib.assertConfirm(req.body && req.body.confirm, disk.name);
    for (const p of disk.parts) if (p.fstab === 'hearth') await _fstabWrite(model, (t) => disksLib.fstabRemove(t, { uuid: p.uuid }));
    for (const st of disksLib.planNewTable(disk)) await _diskRun(st);
    _diskAudit(req, `neue GPT-Tabelle auf ${disk.path}`);
  });
  res.json({ ok: true });
}));

// Partition im freien Bereich anlegen, optional formatieren und einhängen
app.post('/api/disks/:name/partitions', requireAdmin, asyncHandler(async (req, res) => {
  const b = req.body || {};
  const out = await _diskLocked('Neue Partition', async () => {
    const model = await _diskModel();
    const disk = disksLib.findDisk(model, req.params.name);
    disksLib.assertWritable(disk);
    if (!disk.table) { const e = new Error('Das Laufwerk hat noch keine Partitionstabelle.'); e.statusCode = 409; throw e; }
    const fsType = disksLib.validFs(b.fs, model.mkfs);
    const label = disksLib.validLabel(b.label, fsType);
    const plan = disksLib.planCreate(disk, { startSector: b.startSector, size: b.size, fs: fsType });
    for (const st of plan.steps) await _diskRun(st);
    _diskAudit(req, `Partition auf ${disk.path} ab Sektor ${plan.startSector}, ${plan.sectors} Sektoren`);
    // Ab hier existiert die Partition. Scheitert ein späterer Schritt, melden
    // wir das als Hinweis statt als Fehler, damit niemand „Anlegen“ erneut
    // drückt und eine zweite Partition entsteht.
    let partName = null;
    let mounted = null;
    try {
      let { model: m2, part } = await _diskWaitPart(disk.name, plan.startSector);
      partName = part.name;
      if (fsType) {
        for (const st of disksLib.planFormat(part, fsType, label)) await _diskRun(st);
        _diskAudit(req, `${part.path} formatiert (${fsType})`);
        if (b.mount) {
          ({ model: m2, part } = await _diskWaitPart(disk.name, plan.startSector));
          mounted = await _diskMountPart(m2, part, !!b.autoMount);
          _diskAudit(req, `${part.path} eingehängt unter ${mounted}`);
        }
      }
    } catch (e) {
      return { part: partName, mounted, warning: `Die Partition ist angelegt, aber: ${e.message}` };
    }
    return { part: partName, mounted };
  });
  res.json({ ok: true, ...out });
}));

app.post('/api/disks/partitions/:part/delete', requireAdmin, asyncHandler(async (req, res) => {
  await _diskLocked('Partition löschen', async () => {
    const model = await _diskModel();
    const { disk, part } = disksLib.findPart(model, req.params.part);
    disksLib.assertWritable(disk);
    disksLib.assertPartFree(part);
    disksLib.assertConfirm(req.body && req.body.confirm, part.name);
    const steps = disksLib.planDelete(disk, part);
    if (part.fstab === 'hearth') await _fstabWrite(model, (t) => disksLib.fstabRemove(t, { uuid: part.uuid }));
    for (const st of steps) await _diskRun(st);
    _diskAudit(req, `${part.path} gelöscht`);
  });
  res.json({ ok: true });
}));

app.post('/api/disks/partitions/:part/format', requireAdmin, asyncHandler(async (req, res) => {
  const b = req.body || {};
  await _diskLocked('Formatieren', async () => {
    const model = await _diskModel();
    const { disk, part } = disksLib.findPart(model, req.params.part);
    disksLib.assertWritable(disk);
    disksLib.assertPartFree(part);
    const fsType = disksLib.validFs(b.fs, model.mkfs);
    if (!fsType) { const e = new Error('Dateisystem wählen'); e.statusCode = 400; throw e; }
    const label = disksLib.validLabel(b.label, fsType);
    disksLib.assertConfirm(b.confirm, part.name);
    if (part.fstab === 'hearth') await _fstabWrite(model, (t) => disksLib.fstabRemove(t, { uuid: part.uuid }));
    for (const st of disksLib.planFormat(part, fsType, label)) await _diskRun(st);
    _diskAudit(req, `${part.path} formatiert (${fsType})`);
  });
  res.json({ ok: true });
}));

app.post('/api/disks/partitions/:part/mount', requireAdmin, asyncHandler(async (req, res) => {
  const target = await _diskLocked('Einhängen', async () => {
    const model = await _diskModel();
    const { disk, part } = disksLib.findPart(model, req.params.part);
    disksLib.assertWritable(disk);
    if (part.use) { const e = new Error(`${part.path} ist schon eingehängt oder in Benutzung.`); e.statusCode = 409; throw e; }
    if (!part.mountable) { const e = new Error('Kein einhängbares Dateisystem. Formatiere die Partition zuerst.'); e.statusCode = 409; throw e; }
    const t = await _diskMountPart(model, part, !!(req.body && req.body.autoMount));
    _diskAudit(req, `${part.path} eingehängt unter ${t}`);
    return t;
  });
  res.json({ ok: true, mounted: target });
}));

// Aushängen; die eigene fstab-Zeile fällt mit weg, sonst käme der Mount beim
// nächsten Start zurück
app.post('/api/disks/partitions/:part/unmount', requireAdmin, asyncHandler(async (req, res) => {
  await _diskLocked('Aushängen', async () => {
    const model = await _diskModel();
    const { disk, part } = disksLib.findPart(model, req.params.part);
    disksLib.assertWritable(disk);
    if (part.system) { const e = new Error(`${part.path} gehört zum System.`); e.statusCode = 403; throw e; }
    if (!part.mountpoints.length) { const e = new Error(`${part.path} ist nicht eingehängt.`); e.statusCode = 409; throw e; }
    for (const st of disksLib.planUnmount(part)) {
      try { await _diskRun(st); } catch (e) {
        if (/busy/i.test(e.message)) e.message = `${part.mountpoints[0]} wird gerade benutzt (Container oder offene Dateien). Stoppe die Nutzer zuerst.`;
        e.statusCode = 409;
        throw e;
      }
    }
    if (part.fstab === 'hearth') await _fstabWrite(model, (t) => disksLib.fstabRemove(t, { uuid: part.uuid }));
    _diskAudit(req, `${part.path} ausgehängt`);
  });
  res.json({ ok: true });
}));

// Beim Start einhängen an/aus (nur eigene fstab-Zeile)
app.post('/api/disks/partitions/:part/automount', requireAdmin, asyncHandler(async (req, res) => {
  const on = !!(req.body && req.body.on);
  await _diskLocked('fstab', async () => {
    const model = await _diskModel();
    const { disk, part } = disksLib.findPart(model, req.params.part);
    disksLib.assertWritable(disk);
    if (part.fstab === 'other') { const e = new Error(`${part.path} steht schon in /etc/fstab (nicht von Hearth).`); e.statusCode = 409; throw e; }
    if (on) {
      if (!part.mountpoints.length || !part.uuid) { const e = new Error('Erst einhängen, dann „Beim Start einhängen“.'); e.statusCode = 409; throw e; }
      await _fstabWrite(model, (t) => disksLib.fstabAdd(t, part.uuid, part.mountpoints[0], part.fstype));
    } else {
      await _fstabWrite(model, (t) => disksLib.fstabRemove(t, { uuid: part.uuid }));
    }
    _diskAudit(req, `${part.path} beim Start einhängen: ${on ? 'an' : 'aus'}`);
  });
  res.json({ ok: true });
}));

// ---------------------------------------------------------------------------
// Notifications — active (in-memory) + persistent archive (file-based)
// ---------------------------------------------------------------------------
// Active notifications are persisted (lib/notif-store.js) so ones raised
// right before a restart — e.g. by the self-update — aren't lost.
const _notifStore = createNotifStore({ activePath: NOTIF_ACTIVE_PATH });
_notifStore.load();
const _notifs = _notifStore.items;
let   _notifArchive = [];
let   _dismissedUpdateVersion = null; // remote version the user has already dismissed

function _loadNotifArchive() {
  try {
    if (fs.existsSync(NOTIF_ARCHIVE_PATH)) {
      _notifArchive = JSON.parse(fs.readFileSync(NOTIF_ARCHIVE_PATH, 'utf8'));
    }
  } catch (_) { _notifArchive = []; }
}

function _saveNotifArchive() {
  const max = runtimeConfig.notifArchiveMax || 500;
  if (_notifArchive.length > max) _notifArchive = _notifArchive.slice(0, max);
  try { fs.writeFileSync(NOTIF_ARCHIVE_PATH, JSON.stringify(_notifArchive), 'utf8'); } catch (_) {}
}

function _archiveNotif(n) {
  _notifArchive.unshift({ id: n.id, type: n.type, title: n.title, body: n.body, ts: n.ts });
  _saveNotifArchive();
}

_loadNotifArchive();

function addNotif(type, title, body, action = null, version = null) {
  if (type === 'update') {
    if (version && version === _dismissedUpdateVersion) return; // already dismissed this version
    const idx = _notifs.findIndex(n => n.type === 'update');
    if (idx >= 0) _notifs.splice(idx, 1);
  }
  _notifs.unshift({ id: _notifStore.nextId++, type, title, body, action, version, ts: Date.now() });
  if (_notifs.length > 30) _notifs.pop();
  _notifStore.save();
  try { _notifToEvent(type, title, body, action); } catch (_) { /* before start-up finished */ }
}

if (_configLoad.status === 'restored') {
  addNotif('error', 'Einstellungen wiederhergestellt',
    `Die Konfigurationsdatei war beschädigt. Hearth hat den letzten gesicherten Stand geladen, die jüngste Änderung kann fehlen. Die beschädigte Datei liegt daneben: ${path.basename(_configLoad.broken)}`);
}

// Only unread (active) notifications
// ---------------------------------------------------------------------------
// Aufgaben (task center): list, live updates, log, hide, retry
// ---------------------------------------------------------------------------
app.get('/api/tasks', requireAuth, (req, res) => {
  res.json({ tasks: _tasks.list(), counts: _tasks.counts() });
});

// Server-sent events: one "snapshot", then a "task" event per change.
app.get('/api/tasks/stream', requireAuth, (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();
  const send = (event, data) => { if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); };
  send('snapshot', { tasks: _tasks.list(), counts: _tasks.counts() });
  const onChange = (task) => send('task', { task, counts: _tasks.counts() });
  _tasks.on('change', onChange);
  const ping = setInterval(() => { if (!res.writableEnded) res.write(': ping\n\n'); }, 25_000);
  req.on('close', () => { _tasks.off('change', onChange); clearInterval(ping); });
});

app.get('/api/tasks/:id/log', requireAuth, (req, res) => {
  const task = _tasks.get(req.params.id);
  if (!task) return res.status(404).json({ error: 'Aufgabe nicht gefunden' });
  res.json({ task, lines: _tasks.logOf(req.params.id) });
});

app.post('/api/tasks/:id/hide', requireAdmin, (req, res) => {
  if (!_tasks.get(req.params.id)) return res.status(404).json({ error: 'Aufgabe nicht gefunden' });
  if (!_tasks.hide(req.params.id)) return res.status(409).json({ error: 'Die Aufgabe läuft noch.' });
  res.json({ ok: true });
});

app.post('/api/tasks/hide-done', requireAdmin, (req, res) => {
  _tasks.hideFinished();
  res.json({ ok: true });
});

app.post('/api/tasks/:id/retry', requireAdmin, asyncHandler(async (req, res) => {
  const r = await _tasks.retry(req.params.id);
  res.json({ ok: true, ...(r && typeof r === 'object' ? r : {}) });
}));

app.get('/api/notifications', requireAuth, (req, res) => res.json(_notifs));

// Mark single notification as read → move to archive
app.post('/api/notifications/:id/read', requireAuth, (req, res) => {
  const idx = _notifs.findIndex(n => n.id === Number(req.params.id));
  if (idx >= 0) {
    const n = _notifs[idx];
    if (n.type === 'update' && n.version) _dismissedUpdateVersion = n.version;
    _archiveNotif(n);
    _notifs.splice(idx, 1);
    _notifStore.save();
  }
  res.json({ ok: true });
});

// Mark all as read → move all to archive
app.post('/api/notifications/read-all', requireAuth, (req, res) => {
  const updateNotif = _notifs.find(n => n.type === 'update');
  if (updateNotif?.version) _dismissedUpdateVersion = updateNotif.version;
  const copy = [..._notifs];
  _notifs.length = 0;
  _notifStore.save();
  copy.forEach(n => _notifArchive.unshift({ id: n.id, type: n.type, title: n.title, body: n.body, ts: n.ts }));
  _saveNotifArchive();
  res.json({ ok: true });
});

// Archive endpoints
app.get('/api/notifications/archive', requireAuth, (req, res) => {
  const limit  = Math.min(parseInt(req.query.limit || '200', 10), 1000);
  const offset = parseInt(req.query.offset || '0', 10);
  res.json({ items: _notifArchive.slice(offset, offset + limit), total: _notifArchive.length });
});

app.delete('/api/notifications/archive', requireAdmin, (req, res) => {
  _notifArchive = [];
  _saveNotifArchive();
  res.json({ ok: true });
});

app.post('/api/notifications/archive/max', requireAdmin, (req, res) => {
  const max = parseInt(req.body?.max, 10);
  if (!max || max < 50) return res.status(400).json({ error: 'min 50' });
  saveConfig({ notifArchiveMax: max });
  _saveNotifArchive();
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Notifications outside the panel (M7): Web Push to the user's devices, ntfy,
// Telegram and a webhook. lib/notify.js decides what goes out and when
// (importance, quiet hours, 30-minute grouping); this part feeds it events
// and offers the settings. The bell and the archive above stay as they are.
// ---------------------------------------------------------------------------
const VAPID_PATH = process.env.VAPID_PATH || path.join(path.dirname(CONFIG_PATH), 'hearth.vapid.json');
const NOTIFY_STATE_PATH = process.env.NOTIFY_STATE_PATH || path.join(path.dirname(CONFIG_PATH), 'hearth.notify-state.json');
let _vapid = null;
try { _vapid = webpush.loadOrCreateVapid(VAPID_PATH); }
catch (e) { console.warn('[NOTIFY] Push keys could not be stored:', e.code || 'error'); }

function _pushSubject() {
  const u = runtimeConfig.notify?.panelUrl || '';
  return /^https:\/\//.test(u) ? new URL(u).origin : 'mailto:hearth@hearth.invalid';
}
const _notify = notifyLib.createCenter({
  getConfig: () => runtimeConfig,
  saveSubs: (list) => saveConfig({ pushSubs: list }),
  statePath: NOTIFY_STATE_PATH,
  vapid: _vapid,
  subject: _pushSubject,
  log: (l) => console.warn(l),
});

// Is anyone listening for this event? Saves polls nobody needs.
function _notifyWanted(event) {
  const c = notifyLib.fill(runtimeConfig.notify);
  if (!c.events[event]?.on) return false;
  return (runtimeConfig.pushSubs || []).length > 0 || c.ntfy.on || c.telegram.on || c.webhook.on;
}
function notifyEvent(msg) {
  try { _notify.emit(msg).catch((e) => console.warn('[NOTIFY]', e.message)); } catch (_) { /* before start-up finished */ }
}

// The panel's own address, for links in ntfy, Telegram and webhooks. Taken
// from the browser that changes the settings or adds a device.
function _rememberPanelUrl(req) {
  const origin = req.get('origin');
  if (!origin) return;
  let u;
  try { u = new URL(origin); } catch (_) { return; }
  if (u.host !== req.get('host')) return;
  if ((runtimeConfig.notify || {}).panelUrl !== u.origin) saveConfig({ notify: { ...notifyLib.fill(runtimeConfig.notify), panelUrl: u.origin } });
}

// ── Sources ──────────────────────────────────────────────────────────────
// Notifications Hearth already raises in the bell (all about updates).
const _NOTIF_EVENT = { update: 'updates', 'update-done': 'updateDone', 'linux-update-done': 'updateDone', 'linux-reboot': 'updateDone', 'dpkg-broken': 'updateDone', error: 'updateDone', 'backup-failed': 'backup' };
function _notifToEvent(type, title, body, action) {
  const event = _NOTIF_EVENT[type];
  if (!event) return;
  notifyEvent({ event, key: `${type}:${title}`, title, body, url: ['updates', 'backup'].includes(action?.section) ? `/admin?go=${action.section}#settings` : '/admin#overview' });
}

// Containers: stopped unexpectedly or in a restart loop (Docker events).
const _containerWatch = createContainerWatch({
  isRunning: async (id) => { try { return !!(await docker.getContainer(id).inspect()).State.Running; } catch (_) { return false; } },
  onStopped: ({ name, exitCode }) => notifyEvent({ event: 'container', key: 'stopped:' + name, title: `${name} ist gestoppt`,
    body: exitCode != null && exitCode !== 0 ? `Beendet mit Code ${exitCode}. Tippen für die Logs.` : 'Der Container läuft nicht mehr.',
    url: `/admin?go=logs:${encodeURIComponent(name)}#containers` }),
  onLoop: ({ name, restarts }) => notifyEvent({ event: 'container', key: 'loop:' + name, title: `${name} startet ständig neu`,
    body: `${restarts} Neustarts in 10 Minuten. Tippen für die Logs.`, url: `/admin?go=logs:${encodeURIComponent(name)}#containers` }),
});
function _watchDockerEvents(delay) {
  const t = setTimeout(() => {
    docker.getEvents({ filters: { type: ['container'], event: ['kill', 'stop', 'die', 'destroy'] } }, (err, stream) => {
      if (err || !stream) { _watchDockerEvents(Math.min(delay * 2, 5 * 60e3)); return; }
      let buf = '';
      stream.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).trim();
          buf = buf.slice(i + 1);
          if (line) { try { _containerWatch.handle(JSON.parse(line)); } catch (_) { /* not JSON */ } }
        }
      });
      let again = false;
      const restart = () => { if (again) return; again = true; _watchDockerEvents(5000); };
      stream.on('end', restart);
      stream.on('error', restart);
    });
  }, delay);
  if (t.unref) t.unref();
}
if (process.env.HEARTH_DOCKER_EVENTS !== 'off') _watchDockerEvents(3000);

// Logins: a device Hearth has not seen for this account, or 5 failed
// attempts from one address within 10 minutes. A device is a random
// cookie; only its hash is stored. The first device of an account after
// this update is learned without a message.
const DEVICE_COOKIE = 'hearth_device';
function _cookieOf(req, name) {
  const m = new RegExp('(?:^|;\\s*)' + name + '=([^;]+)').exec(req.headers.cookie || '');
  return m ? decodeURIComponent(m[1]) : null;
}
function _uaLabel(ua) {
  const s = String(ua || '');
  const browser = /Edg\//.test(s) ? 'Edge' : /Firefox\//.test(s) ? 'Firefox' : /OPR\//.test(s) ? 'Opera' : /Chrome\//.test(s) ? 'Chrome' : /Safari\//.test(s) ? 'Safari' : 'Browser';
  const os = /iPhone/.test(s) ? 'iPhone' : /iPad/.test(s) ? 'iPad' : /Android/.test(s) ? 'Android' : /Windows/.test(s) ? 'Windows' : /Mac OS X/.test(s) ? 'macOS' : /Linux/.test(s) ? 'Linux' : '';
  return os ? `${browser} auf ${os}` : browser;
}
function _loginSeen(req, res, username) {
  try {
    let id = _cookieOf(req, DEVICE_COOKIE);
    if (!id || !/^[A-Za-z0-9_-]{22,64}$/.test(id)) id = crypto.randomBytes(18).toString('base64url');
    res.cookie(DEVICE_COOKIE, id, { httpOnly: true, sameSite: 'lax', secure: !!req.secure, maxAge: 400 * 864e5, path: '/' });
    const hash = crypto.createHash('sha256').update(id).digest('base64url').slice(0, 32);
    const list = Array.isArray(runtimeConfig.knownDevices) ? runtimeConfig.knownDevices : [];
    const mine = list.filter((d) => d.user === username);
    const now = new Date().toISOString();
    const known = mine.find((d) => d.hash === hash);
    if (known) { known.lastSeen = now; return; }
    const label = _uaLabel(req.headers['user-agent']);
    const keep = [{ user: username, hash, ua: label, firstSeen: now, lastSeen: now }, ...mine].slice(0, 20);
    saveConfig({ knownDevices: [...list.filter((d) => d.user !== username), ...keep] });
    if (mine.length) notifyEvent({ event: 'login', key: `login-new:${username}:${hash}`, title: `Neue Anmeldung von ${username}`, body: `${label} · ${req.ip}`, url: '/admin?go=security#settings' });
  } catch (e) { console.warn('[NOTIFY] login check:', e.message); }
}
const _loginFails = new Map(); // ip → [times]
function _noteLoginFailure(ip) {
  const now = Date.now();
  const list = (_loginFails.get(ip) || []).filter((t) => now - t < 10 * 60e3);
  list.push(now);
  _loginFails.set(ip, list);
  if (_loginFails.size > 5000) for (const [k, v] of _loginFails) if (!v.some((t) => now - t < 10 * 60e3)) _loginFails.delete(k);
  if (list.length === 5) notifyEvent({ event: 'login', key: 'login-fail:' + ip, title: '5 Fehlversuche in 10 Minuten', body: `Von ${ip}. Nach 10 Fehlversuchen sperrt Hearth die Adresse für 15 Minuten.`, url: '/admin?go=security#settings' });
}

// Storage over 90 %, temperature over 80 °C. Reported once; again only
// after it was back under 88 % or 75 °C.
const _resAlerted = new Set();
function _gb(b) { return (b / 1e9).toFixed(b >= 100e9 ? 0 : 1).replace('.', ',') + ' GB'; }
async function _resourceCheck() {
  if (!_notifyWanted('resources')) return;
  for (const d of await getDiskInfo()) {
    if (!d.total) continue;
    const pct = (d.used / d.total) * 100;
    const key = 'disk:' + d.mount;
    if (pct >= 90 && !_resAlerted.has(key)) {
      _resAlerted.add(key);
      notifyEvent({ event: 'resources', key, title: `Speicher ${d.mount} zu ${Math.round(pct)} % voll`, body: `Noch ${_gb(d.avail)} frei.`, url: '/admin#overview' });
    } else if (pct < 88) _resAlerted.delete(key);
  }
  const temps = getTemperatures().map((x) => x.value).filter((v) => typeof v === 'number');
  if (temps.length) {
    const max = Math.max(...temps);
    if (max > 80 && !_resAlerted.has('temp')) {
      _resAlerted.add('temp');
      notifyEvent({ event: 'resources', key: 'temp', title: `Temperatur bei ${Math.round(max)} °C`, body: 'Der Server wird zu heiß. Prüfe Lüfter und Luftzufuhr.', url: '/admin#overview' });
    } else if (max < 75) _resAlerted.delete('temp');
  }
}

// Certificates that run out within 14 days: at most once a day each.
let _certCheckAt = 0;
const _certWarned = new Map();
function _certExpiryCheck() {
  if (Date.now() - _certCheckAt < 6 * 3600e3) return;
  _certCheckAt = Date.now();
  if (!_notifyWanted('cert')) return;
  const day = new Date().toISOString().slice(0, 10);
  for (const c of certsLib.scanCerts(CERTS_DIR, { exclude: ['_default', ADMIN_LOCAL_CERT_KEY] })) {
    if (c.selfSigned || c.daysLeft > 14 || _certWarned.get(c.ref) === day) continue;
    _certWarned.set(c.ref, day);
    notifyEvent({ event: 'cert', key: 'cert-exp:' + c.ref,
      title: c.daysLeft < 0 ? `Zertifikat für ${c.ref} ist abgelaufen` : `Zertifikat für ${c.ref} läuft in ${c.daysLeft} ${c.daysLeft === 1 ? 'Tag' : 'Tagen'} ab`,
      body: 'Hearth erneuert Let’s-Encrypt-Zertifikate ab 30 Tagen vor Ablauf. Hat das nicht geklappt, sieh unter Reverse Proxy nach.', url: '/admin#proxy' });
  }
}
function _certFailed(domain, reason) {
  notifyEvent({ event: 'cert', key: 'cert-fail:' + domain, title: `Zertifikat für ${domain} fehlgeschlagen`, body: cloudflare.redact(String(reason || ''), runtimeConfig).slice(0, 300), url: '/admin#proxy' });
}

// VPN: a client whose handshake just became recent (within 3 minutes).
let _vpnFresh = null;
async function _vpnConnectCheck() {
  if (!_notifyWanted('vpn')) { _vpnFresh = null; return; }
  if (!await vpnAvailable()) return;
  const info = await docker.getContainer(VPN_CONTAINER).inspect().catch(() => null);
  if (!info?.State?.Running) return;
  const [peerInfo, wgDump] = await Promise.all([vpnExec(vpnLib.VPN_PEER_INFO_CMD), vpnExec('wg show all dump 2>/dev/null')]);
  const nowS = Date.now() / 1000;
  const next = {};
  for (const p of vpnLib.parseVpnPeers(peerInfo, wgDump)) {
    const fresh = !!p.handshake && nowS - p.handshake < 180;
    next[p.name] = fresh;
    if (_vpnFresh && fresh && !_vpnFresh[p.name]) {
      const label = vpnLib.clientLabel(p.name, runtimeConfig.vpnClients || {});
      notifyEvent({ event: 'vpn', key: 'vpn:' + p.name, title: `${label} ist per VPN verbunden`, body: p.address ? `VPN-Adresse ${p.address}` : '', url: `/admin?go=vpn:${encodeURIComponent(p.name)}#vpn` });
    }
  }
  _vpnFresh = next;
}

// Updates: containers with a new image, checked every 6 hours while the
// event is on (and whenever the panel checks).
const _updNotified = new Set();
function _notifyContainerUpdates(list) {
  const fresh = (list || []).filter((c) => c.hasUpdate && !_updNotified.has(`${c.containerId}:${c.remoteDigest || ''}`));
  fresh.forEach((c) => _updNotified.add(`${c.containerId}:${c.remoteDigest || ''}`));
  if (!fresh.length) return;
  const names = fresh.map((c) => c.name);
  notifyEvent({ event: 'updates', key: 'updates:' + names.join(','), title: fresh.length === 1 ? `Update für ${names[0]} verfügbar` : `${fresh.length} Updates verfügbar`,
    body: names.slice(0, 6).join(', ') + (names.length > 6 ? ' …' : ''), url: '/admin#containers' });
}
let _updBgAt = Date.now();
async function _backgroundUpdateCheck() {
  if (Date.now() - _updBgAt < 6 * 3600e3 || !_notifyWanted('updates')) return;
  _updBgAt = Date.now();
  const all = await docker.listContainers({ all: true }).catch(() => []);
  const list = [];
  for (const c of all) {
    if (String((c.Labels || {})['hearth.self']).toLowerCase() === 'true') continue;
    list.push({ containerId: c.Id, name: (c.Names[0] || '').replace(/^\//, ''), ...(await checkImageUpdate(c.Image)) });
  }
  _notifyContainerUpdates(list);
}

// External watcher: Hearth calls a ping URL every minute (healthchecks.io,
// Uptime Kuma, ntfy …). The service raises the alarm when pings stop.
const _watchdog = { lastOk: null, lastError: null, lastErrorAt: null };
async function _watchdogPing() {
  const url = runtimeConfig.notify?.watchdog?.url;
  if (!url) return;
  try {
    const r = await fetch(url, { headers: { 'User-Agent': 'Hearth' }, signal: AbortSignal.timeout(10000) });
    try { await r.body?.cancel(); } catch (_) { /* */ }
    if (!r.ok) throw new Error('HTTP ' + r.status);
    _watchdog.lastOk = Date.now(); _watchdog.lastError = null;
  } catch (e) {
    _watchdog.lastError = e.name === 'TimeoutError' ? 'timeout' : String(e.cause?.code || e.message).slice(0, 120);
    _watchdog.lastErrorAt = Date.now();
  }
}

let _notifyTicking = false;
const _notifyTimer = setInterval(async () => {
  if (_notifyTicking) return;
  _notifyTicking = true;
  try {
    await _notify.tick();
    await _watchdogPing();
    await _resourceCheck().catch(() => {});
    await _vpnConnectCheck().catch(() => {});
    _certExpiryCheck();
    _backgroundUpdateCheck().catch(() => {});
  } catch (e) { console.warn('[NOTIFY] tick:', e.message); }
  finally { _notifyTicking = false; }
}, 60_000);
if (_notifyTimer.unref) _notifyTimer.unref();

// ── Settings and devices ─────────────────────────────────────────────────
function _notifyView() {
  const subs = (runtimeConfig.pushSubs || []).map((s) => ({ id: s.id, name: s.name, kind: s.kind, createdAt: s.createdAt, lastOkAt: s.lastOkAt || null }));
  return {
    settings: notifyLib.publicView(runtimeConfig.notify),
    channels: _notify.channelState(),
    devices: subs,
    held: _notify.heldCount(),
    pushKey: _vapid ? _vapid.publicKey : null,
    watchdog: { ..._watchdog },
  };
}
const _NOTIFY_ERR = {
  level: 'Unbekannte Wichtigkeit.', time: 'Uhrzeit im Format HH:MM.',
  ntfyUrl: 'Die ntfy-Adresse muss mit http:// oder https:// beginnen und ein Thema enthalten, z. B. https://ntfy.sh/mein-thema.',
  ntfyToken: 'Der ntfy-Token enthält ungültige Zeichen.',
  tgToken: 'Das sieht nicht wie ein Bot-Token aus (123456789:ABC…).', tgChat: 'Die Chat-ID ist eine Zahl oder @kanalname.',
  webhookUrl: 'Die Webhook-Adresse muss mit http:// oder https:// beginnen.', watchdogUrl: 'Die Ping-Adresse muss mit http:// oder https:// beginnen.',
};

app.get('/api/notify', requireAdmin, (req, res) => res.json(_notifyView()));

app.put('/api/notify', requireAdmin, (req, res) => {
  const r = notifyLib.applyPatch(runtimeConfig.notify, req.body || {});
  if (r.error) return res.status(400).json({ error: _NOTIFY_ERR[r.error] || 'Ungültige Eingabe.', field: r.error });
  saveConfig({ notify: { ...r.notify, panelUrl: runtimeConfig.notify?.panelUrl || '' } });
  _rememberPanelUrl(req);
  res.json(_notifyView());
});

app.post('/api/notify/test', requireAdmin, asyncHandler(async (req, res) => {
  const ch = String(req.body?.channel || '');
  if (!['ntfy', 'telegram', 'webhook', 'push'].includes(ch)) return res.status(400).json({ error: 'Unbekannter Kanal.' });
  _rememberPanelUrl(req);
  const results = await _notify.test(ch);
  const ok = Object.values(results).some((v) => v === 'ok');
  const state = _notify.channelState()[ch] || {};
  res.status(ok || !Object.keys(results).length ? 200 : 502).json({ ok, results, error: ok ? null : (state.lastError || (Object.keys(results).length ? 'Senden fehlgeschlagen.' : 'Für diesen Weg fehlt noch die Adresse.')) });
}));

// Telegram: after /start in the chat with the bot, its chat id.
app.post('/api/notify/telegram/find-chat', requireAdmin, asyncHandler(async (req, res) => {
  const token = runtimeConfig.notify?.telegram?.token;
  if (!token) return res.status(400).json({ error: 'Trag zuerst den Bot-Token ein.' });
  let found = null;
  try { found = await notifyLib.telegramFindChat(token); }
  catch (e) { return res.status(502).json({ error: notifyLib.scrub('Telegram antwortet nicht: ' + e.message, notifyLib.secretsOf(runtimeConfig.notify)) }); }
  if (!found) return res.status(404).json({ error: 'Noch keine Nachricht an den Bot. Schreib ihm /start und versuch es noch einmal.' });
  const r = notifyLib.applyPatch(runtimeConfig.notify, { telegram: { chatId: found.chatId } });
  if (!r.error) saveConfig({ notify: { ...r.notify, panelUrl: runtimeConfig.notify?.panelUrl || '' } });
  res.json({ chatId: found.chatId, name: found.name, view: _notifyView() });
}));

const PUSH_SUBS_MAX = 20;
app.post('/api/push/subscriptions', requireAdmin, (req, res) => {
  if (!_vapid) return res.status(503).json({ error: 'Hearth konnte keine Push-Schlüssel speichern.' });
  const sub = req.body?.subscription;
  if (!webpush.validSubscription(sub)) return res.status(400).json({ error: 'Ungültiges Abo.' });
  const name = String(req.body?.name || '').replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 40) || _uaLabel(req.headers['user-agent']);
  const kind = req.body?.kind === 'app' ? 'app' : 'browser';
  const list = (runtimeConfig.pushSubs || []).filter((s) => s.endpoint !== sub.endpoint);
  if (list.length >= PUSH_SUBS_MAX) return res.status(409).json({ error: `Höchstens ${PUSH_SUBS_MAX} Geräte.` });
  const entry = { id: crypto.randomBytes(8).toString('hex'), name, kind, endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth }, createdAt: new Date().toISOString(), lastOkAt: null };
  saveConfig({ pushSubs: [...list, entry] });
  _rememberPanelUrl(req);
  res.json({ id: entry.id, view: _notifyView() });
});
app.patch('/api/push/subscriptions/:id', requireAdmin, (req, res) => {
  const list = runtimeConfig.pushSubs || [];
  const s = list.find((x) => x.id === req.params.id);
  if (!s) return res.status(404).json({ error: 'Gerät nicht gefunden.' });
  const name = String(req.body?.name || '').replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 40);
  if (!name) return res.status(400).json({ error: 'Der Name fehlt.' });
  s.name = name;
  saveConfig({ pushSubs: list });
  res.json(_notifyView());
});
app.delete('/api/push/subscriptions/:id', requireAdmin, (req, res) => {
  const list = runtimeConfig.pushSubs || [];
  if (!list.some((x) => x.id === req.params.id)) return res.status(404).json({ error: 'Gerät nicht gefunden.' });
  saveConfig({ pushSubs: list.filter((x) => x.id !== req.params.id) });
  res.json(_notifyView());
});
app.post('/api/push/subscriptions/:id/test', requireAdmin, asyncHandler(async (req, res) => {
  if (!(runtimeConfig.pushSubs || []).some((x) => x.id === req.params.id)) return res.status(404).json({ error: 'Gerät nicht gefunden.' });
  _rememberPanelUrl(req);
  const r = await _notify.test({ sub: req.params.id });
  const v = r['push:' + req.params.id];
  if (v === 'ok') return res.json({ ok: true, view: _notifyView() });
  res.status(v === 'gone' ? 410 : 502).json({ error: v === 'gone' ? 'Das Gerät ist nicht mehr angemeldet und wurde entfernt.' : 'Der Push-Dienst hat die Nachricht nicht angenommen.', view: _notifyView() });
}));

// Web app manifest, built from public/icons/manifest-icons.json.
app.get('/manifest.webmanifest', (req, res) => {
  let m = {};
  try { m = JSON.parse(fs.readFileSync(path.join(__dirname, 'public', 'icons', 'manifest-icons.json'), 'utf8')); } catch (_) { /* */ }
  res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.send(JSON.stringify({ ...m, id: '/admin', start_url: '/admin', scope: '/', lang: 'de', description: 'Home-Server-Panel für Docker, Reverse Proxy, Firewall und VPN', display: 'standalone' }));
});
// The service worker has to be served from the root to control /admin.
app.get('/sw.js', (req, res) => {
  res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(path.join(__dirname, 'public', 'sw.js'));
});

// ---------------------------------------------------------------------------
// Öffentliche Gäste-API (KEIN Login nötig)
// ---------------------------------------------------------------------------
app.get(
  '/api/public/apps',
  asyncHandler(async (req, res) => {
    const reqHost   = (req.headers.host || 'localhost').split(':')[0];
    const guestHidden = new Set(runtimeConfig.guestHidden || []);

    // Always fetch ALL containers so we can show offline ones too.
    const containers = await docker.listContainers({ all: true });
    const tiles = containers
      .map(mapContainer)
      .filter((c) => {
        // Never show internal Hearth containers
        if (String(c.labels['hearth.self']).toLowerCase() === 'true') return false;
        // Respect hearth.hide label
        if (String(c.labels['hearth.hide']).toLowerCase() === 'true') return false;
        // Respect admin's per-container visibility toggle (by name or ID)
        if (guestHidden.has(c.id) || guestHidden.has(c.name)) return false;
        return true;
      })
      .map((c) => buildAppTile(c, reqHost))
      .filter(Boolean);

    res.json({ apps: tiles, host: reqHost, serverName: runtimeConfig.serverName || 'Hearth' });
  })
);

// Toggle guest-page visibility for a single container (no recreate needed)
app.post(
  '/api/containers/:id/guest-visibility',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { visible } = req.body || {};
    // Resolve name for stable storage across container recreates
    let name = req.params.id;
    try {
      const info = await docker.getContainer(req.params.id).inspect();
      name = info.Name.replace(/^\//, '');
    } catch (_) {}

    const hidden = new Set(runtimeConfig.guestHidden || []);
    // Store by name; also clean up any stale ID entry
    hidden.delete(req.params.id);
    visible ? hidden.delete(name) : hidden.add(name);

    saveConfig({ guestHidden: [...hidden] });
    res.json({ ok: true });
  })
);

// ---------------------------------------------------------------------------
// System-Info (Admin)
// ---------------------------------------------------------------------------
app.get(
  '/api/system',
  requireAuth,
  asyncHandler(async (req, res) => {
    let dockerInfo = {};
    try {
      dockerInfo = await docker.info();
    } catch (e) {
      dockerInfo = { error: e.message };
    }
    const mem = { total: os.totalmem(), free: os.freemem() };
    res.json({
      hostname: os.hostname(),
      platform: os.platform(),
      uptime: os.uptime(),
      loadavg: os.loadavg(),
      cpus: os.cpus().length,
      memory: mem,
      docker: {
        containers: dockerInfo.Containers,
        running: dockerInfo.ContainersRunning,
        images: dockerInfo.Images,
        version: dockerInfo.ServerVersion,
        error: dockerInfo.error,
      },
      filesRoot: FILES_ROOT,
    });
  })
);

// ---------------------------------------------------------------------------
// Update-Checker
// ---------------------------------------------------------------------------

// Hilfsfunktion: prüft Docker Hub ob ein neueres Image vorliegt.
//
// Digest-Vergleich statt Timestamp: Docker Hub last_updated ist immer einige
// Minuten nach image.Created (Build→Push-Latenz) → Timestamp-Vergleich liefert
// permanent false positives, auch direkt nach einem frischen Pull.
//
// Wichtig: RepoDigests enthält den plattformspezifischen Digest (z. B. arm64),
// data.digest (Docker Hub) ist der Manifest-List-Digest (Multi-Arch-Wrapper).
// Diese zwei Ebenen sind strukturell verschieden → nie vergleichbar!
// Stattdessen: data.images[passende Arch].digest mit dem lokalen Digest matchen.
async function checkImageUpdate(image) {
  try {
    const [ref] = image.split(':');
    const tag   = image.includes(':') ? image.split(':')[1] : 'latest';
    const parts = ref.split('/');
    const [ns, name] = parts.length === 1 ? ['library', parts[0]] : [parts[0], parts[1]];

    const localInfo = await docker.getImage(image).inspect().catch(() => null);
    if (!localInfo) return { hasUpdate: null };

    // Plattformspezifischer Digest aus RepoDigests: "registry/image@sha256:abc…"
    const localDigest = (localInfo.RepoDigests || [])
      .map(d => d.split('@')[1])
      .find(d => d?.startsWith('sha256:')) || null;

    const r = await fetch(
      `https://hub.docker.com/v2/repositories/${ns}/${name}/tags/${tag}/`,
      { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(6000) }
    );
    if (!r.ok) return { hasUpdate: null };
    const data = await r.json();

    // data.digest ist der Manifest-List-Digest des Tags (top-level, arch-unabhängig).
    // RepoDigests speichert ebenfalls den Manifest-List-Digest, da Docker beim Pull
    // den gesamten Multi-Arch-Index referenziert.
    // → Beide befinden sich auf derselben Hierarchieebene → direkter Vergleich korrekt.
    // data.images[arch].digest wäre die plattformspezifische Manifest-Ebene darunter —
    // nie kompatibel mit RepoDigests.
    const remoteDigest = data.digest || null;

    let hasUpdate;
    if (localDigest && remoteDigest) {
      hasUpdate = localDigest !== remoteDigest;
    } else {
      // Fallback für lokale Images ohne RepoDigests:
      // Zeitstempel mit 15-Min-Toleranz für Build→Push-Latenz
      const localTs  = new Date(localInfo.Created).getTime();
      const remoteTs = new Date(data.last_updated).getTime();
      hasUpdate = (remoteTs - localTs) > 15 * 60 * 1000;
    }

    return {
      hasUpdate,
      remoteDate:  data.last_updated,
      localDate:   localInfo.Created,
      remoteDigest,
      localDigest,
    };
  } catch (_) {
    return { hasUpdate: null };
  }
}

// Update-Cache (verhindert zu häufige Docker Hub Anfragen)
let _updateCache    = { ts: 0, data: null };
let _branchListCache = { ts: 0, branches: null };

// Scan host filesystem (mounted at /host) for the actual hearth git repo.
// Needed when the bind-mount resolves to an empty /app/repo on the host.
async function _findHostRepo() {
  const candidates = [];
  try {
    const mount = (await docker.getContainer((await docker.listContainers({ all: true })
      .catch(() => []))
      .find(c => c.Labels?.['hearth.self'] === 'true' && (c.Names || []).some(n => n.includes('/hearth') && !n.includes('firewall') && !n.includes('vpn') && !n.includes('updater') && !n.includes('cloudflared')))
      ?.Id)?.inspect().catch(() => null))?.Mounts?.find(m => m.Destination === '/app/repo' && m.Type === 'bind');
    if (mount?.Source) candidates.push(`/host${mount.Source}`);
  } catch (_) {}
  try {
    for (const u of fs.readdirSync('/host/home')) candidates.push(`/host/home/${u}/hearth`);
  } catch (_) {}
  candidates.push('/host/root/hearth');
  for (const p of candidates) {
    if (fs.existsSync(path.join(p, '.git'))) return p;
  }
  return null;
}
const UPDATE_CACHE_TTL = 15 * 60 * 1000; // 15 Minuten

app.get(
  '/api/updates/check',
  requireAuth,
  asyncHandler(async (req, res) => {
    const force = req.query.force === 'true';
    if (!force && _updateCache.data && Date.now() - _updateCache.ts < UPDATE_CACHE_TTL) {
      return res.json({ ...(_updateCache.data), cached: true });
    }

    const allContainers = await docker.listContainers({ all: true }).catch(() => []);
    const userContainers = allContainers.filter(
      (c) => String((c.Labels || {})['hearth.self']).toLowerCase() !== 'true'
    );

    // Container-Updates parallel prüfen
    const containerUpdates = await Promise.all(
      userContainers.map(async (c) => {
        const update = await checkImageUpdate(c.Image);
        return {
          containerId: c.Id,
          name: (c.Names[0] || '').replace(/^\//, ''),
          image: c.Image,
          state: c.State,
          ...update,
        };
      })
    );

    // Hearth-Version + Commit-SHA gegen GitHub prüfen
    let hearthUpdate = null;
    try {
      const _wanted = (runtimeConfig.devMode && req.query.branch) || runtimeConfig.updateBranch || 'main';
      const _branch = await resolveUpdateBranch(String(_wanted).trim().replace(/[^a-zA-Z0-9/_.-]/g, ''));
      const rawUrl = `https://raw.githubusercontent.com/MarioundMB/Hearth/${_branch}/package.json?_=${Date.now()}`;
      const pkgRes = await fetch(rawUrl, { headers: { 'User-Agent': 'Hearth-Panel' }, signal: AbortSignal.timeout(6000) });
      if (pkgRes.ok) {
        const pkg = await pkgRes.json();
        const remoteVersion = pkg.version || '0.0.0';
        let message = '';
        let remoteSha = null;
        try {
          const ghHeaders = { Accept: 'application/vnd.github.v3+json', 'User-Agent': 'Hearth-Panel' };
          const commitRes = await fetch(
            `https://api.github.com/repos/MarioundMB/Hearth/commits/${_branch}`,
            { headers: ghHeaders, signal: AbortSignal.timeout(4000) }
          );
          if (commitRes.ok) {
            const c = await commitRes.json();
            message  = c.commit?.message?.split('\n')[0] || '';
            remoteSha = c.sha || null;
          }
        } catch (_) {}

        // Lokale SHA: der laufende Commit; nur wenn der unbekannt ist, der
        // Stand des Repos (git rev-parse HEAD, falls Volume gemountet).
        let localSha = RUNNING_SHA;
        if (!localSha && fs.existsSync(path.join(_REPO, '.git'))) {
          try { localSha = (await _exec('git', ['-C', _REPO, 'rev-parse', 'HEAD'])).stdout.trim(); } catch (_) {}
        }
        if (!localSha && HEARTH_SHA !== 'unknown') localSha = HEARTH_SHA;

        const shasDiffer = remoteSha && localSha && localSha.slice(0, 7) !== remoteSha.slice(0, 7);
        hearthUpdate = {
          remoteVersion,
          localVersion: VERSION,
          localSha: selfUpdateLib.short(localSha),
          remoteSha: selfUpdateLib.short(remoteSha),
          hasUpdate: remoteVersion !== VERSION || !!shasDiffer,
          message,
        };
      }
    } catch (_) {}

    if (hearthUpdate?.hasUpdate) {
      // Bei gleicher Versionsnummer unterscheidet der Commit die Updates –
      // sonst gälte ein einmal weggeklicktes Update für alle folgenden.
      addNotif('update', 'Hearth update available',
        `${selfUpdateLib.changeLabel({ runningVersion: hearthUpdate.localVersion, runningSha: hearthUpdate.localSha, targetVersion: hearthUpdate.remoteVersion, targetSha: hearthUpdate.remoteSha })}: ${hearthUpdate.message}`,
        { section: 'updates', label: 'Aktualisieren' },
        hearthUpdate.remoteSha ? `${hearthUpdate.remoteVersion}@${hearthUpdate.remoteSha}` : hearthUpdate.remoteVersion);
    }

    const result = { containers: containerUpdates, hearth: hearthUpdate, ts: Date.now() };
    _updateCache = { ts: Date.now(), data: result };
    _notifyContainerUpdates(containerUpdates);
    res.json({ ...result, cached: false });
  })
);

// List available remote branches for the update branch selector
app.get('/api/updates/branches', requireAuth, asyncHandler(async (req, res) => {
  const CACHE_TTL = 5 * 60 * 1000;
  // Ohne Entwicklermodus gibt es nur main.
  if (!runtimeConfig.devMode || req.session?.role !== 'admin') return res.json({ branches: ['main'] });

  function _parseBranches(raw) {
    return raw.split('\n')
      .map(b => b.trim().replace(/^origin\//, ''))
      .filter(b => b && b !== 'HEAD' && !b.includes('->'))
      .sort((a, b) => (a === 'main' ? -1 : b === 'main' ? 1 : a.localeCompare(b)));
  }

  // Return cache if still fresh
  if (_branchListCache.branches && Date.now() - _branchListCache.ts < CACHE_TTL) {
    return res.json({ branches: _branchListCache.branches });
  }

  // 1) Local git (works when /app/repo is correctly bind-mounted)
  if (fs.existsSync(path.join(_REPO, '.git'))) {
    await _exec('git', ['config', '--global', '--add', 'safe.directory', _REPO]).catch(() => {});
    await _exec('git', ['-C', _REPO, 'config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*']).catch(() => {});
    await _exec('git', ['-C', _REPO, 'fetch', '--prune', '--quiet']).catch(() => {});
    const branches = _parseBranches(await _exec('git', ['-C', _REPO, 'branch', '-r']).catch(() => ''));
    if (branches.length) {
      _branchListCache = { ts: Date.now(), branches };
      return res.json({ branches });
    }
  }

  // 2) Host git via /host mount — use ls-remote to query live branch list directly from
  //    the remote. This avoids stale local remote-tracking refs (the /host mount is :ro
  //    so git fetch/prune can't write to .git/, but ls-remote is read-only).
  const hostRepo = await _findHostRepo().catch(() => null);
  if (hostRepo) {
    await _exec('git', ['config', '--global', '--add', 'safe.directory', hostRepo]).catch(() => {});
    const lsOut = await _exec('git', ['-C', hostRepo, 'ls-remote', '--heads', 'origin']).catch(() => '');
    const branches = lsOut.split('\n')
      .map(l => (l.split('\t')[1] || '').replace('refs/heads/', '').trim())
      .filter(Boolean)
      .sort((a, b) => a === 'main' ? -1 : b === 'main' ? 1 : a.localeCompare(b));
    if (branches.length) {
      _branchListCache = { ts: Date.now(), branches };
      return res.json({ branches });
    }
  }

  // 3) GitHub API
  try {
    const r = await fetch(
      'https://api.github.com/repos/MarioundMB/Hearth/branches?per_page=100',
      { headers: { Accept: 'application/vnd.github.v3+json', 'User-Agent': 'Hearth-Panel' },
        signal: AbortSignal.timeout(8000) }
    );
    if (r.ok) {
      const branches = (await r.json()).map(b => b.name)
        .sort((a, b) => (a === 'main' ? -1 : b === 'main' ? 1 : a.localeCompare(b)));
      _branchListCache = { ts: Date.now(), branches };
      return res.json({ branches });
    }
    console.warn('[branches] GitHub API returned', r.status);
  } catch (e) {
    console.warn('[branches] GitHub API error:', e.message);
  }

  // 4) Stale cache beats showing only main
  if (_branchListCache.branches) return res.json({ branches: _branchListCache.branches });

  res.json({ branches: ['main'] });
}));


// Einzelnen Container auf neues Image updaten (pull → recreate)
app.post(
  '/api/updates/container/:id',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const c    = docker.getContainer(req.params.id);
    const info = await c.inspect();
    const newC = await recreateOnNewImage(c, info);
    res.json({ ok: true, id: newC.id });
  })
);

// ---------------------------------------------------------------------------
// Hearth self-update logic (shared by manual endpoint + nightly scheduler)
// ---------------------------------------------------------------------------
const { execFile: _execFile, spawn: _spawn } = require('child_process');
const _REPO = '/app/repo';

function _exec(cmd, args) {
  return new Promise((resolve, reject) =>
    _execFile(cmd, args, (err, stdout, stderr) =>
      err ? reject(new Error(stderr?.trim() || err.message)) : resolve(stdout.trim())
    )
  );
}

// One-off privileged-free chown: container root can always chown files
// under its own bind mount regardless of current ownership, so this needs
// no special privileges beyond the default ones `docker run` already has.
async function fixRepoOwnership(hostRepoPath, uid, gid) {
  await new Promise((resolve) => {
    const p = _spawn('docker', [
      'run', '--rm',
      '-v', `${hostRepoPath}:/app/repo`,
      'alpine:latest',
      'chown', '-R', `${uid}:${gid}`, '/app/repo',
    ], { stdio: 'ignore' });
    p.on('close', () => resolve());
    p.on('error', () => resolve());
  });
}

// Runs git against a bind-mounted repo via a small dedicated image rather
// than this container's own `git` binary. If a previous self-update got
// interrupted before its rebuild finished, the currently-running image can
// be left stale and missing git entirely — that would otherwise permanently
// deadlock self-update (can't check for updates without git, and can't fix
// git without a successful update). -c safe.directory replaces a persisted
// `git config --global`, since each invocation is a fresh, disposable
// container that wouldn't retain it anyway.
//
// alpine/git's default image runs as root, so every write (fetch, reset)
// used to leave new .git/objects owned by root:root on the host — the next
// git command (from here or run by hand over SSH) would then fail with
// "insufficient permission for adding an object to repository database".
// /app/repo inside THIS container is the same bind mount as hostRepoPath,
// so run the git container as whatever UID:GID already owns it instead of
// root, which stops new mismatched-ownership objects from being created
// at all. If a mismatch happens anyway (e.g. left over from before this
// fix), retry once after realigning ownership rather than surfacing a
// permission error that would otherwise need a manual SSH fix every time.
async function gitExec(hostRepoPath, args, _retried = false) {
  await pullImage('alpine/git:latest').catch(() => {});
  let owner = null;
  try {
    const st = fs.statSync('/app/repo');
    owner = { uid: st.uid, gid: st.gid };
  } catch (e) {
    // Not fatal (falls through to running as root, the pre-v1.5.14
    // behavior) but silently swallowing this previously meant a stat
    // failure ALSO disabled the self-heal retry below (it required a
    // successful owner detection first) — logged now so a recurrence is
    // diagnosable from `docker logs hearth` instead of needing to
    // reproduce the exact command by hand over SSH again.
    console.warn('[UPDATE] could not stat /app/repo for UID matching:', e.message);
  }

  try {
    return await new Promise((resolve, reject) => {
      let out = '';
      const p = _spawn('docker', [
        'run', '--rm',
        ...(owner ? ['--user', `${owner.uid}:${owner.gid}`] : []),
        '-e', 'HOME=/tmp',
        '-v', `${hostRepoPath}:/app/repo`,
        'alpine/git:latest',
        '-c', 'safe.directory=/app/repo',
        '-C', '/app/repo',
        ...args,
      ], { stdio: 'pipe' });
      p.stdout.on('data', (d) => out += d);
      p.stderr.on('data', (d) => out += d);
      p.on('close', (code) => code === 0
        ? resolve(out.trim())
        : reject(new Error(out.trim() || `git exited with code ${code}`)));
    });
  } catch (e) {
    // Un-gated on the initial owner detection having succeeded — that was
    // the actual gap: a stat failure above meant `owner` was null, which
    // ALSO silently skipped this retry entirely, so a real permission
    // error just propagated as a hard failure with nothing to fix it or
    // even explain why. Re-stat fresh here instead of trusting the
    // earlier value, since the failure itself may be why it was stale.
    if (!_retried && /permission|read-only|denied/i.test(e.message)) {
      console.warn('[UPDATE] git permission error, attempting self-heal:', e.message);
      try {
        const st = fs.statSync('/app/repo');
        await fixRepoOwnership(hostRepoPath, st.uid, st.gid);
      } catch (statErr) {
        console.warn('[UPDATE] self-heal stat failed:', statErr.message);
      }
      return gitExec(hostRepoPath, args, true);
    }
    throw e;
  }
}

async function resolveUpdateBranch(branch, emit = () => {}) {
  if (!branch || branch === 'main') return 'main';
  try {
    const res = await fetch(
      `https://api.github.com/repos/MarioundMB/Hearth/branches/${encodeURIComponent(branch)}`,
      { headers: { 'User-Agent': 'Hearth-Panel' }, signal: AbortSignal.timeout(5000) }
    );
    if (res.status === 404) {
      const msg = `Branch '${branch}' nicht gefunden → wechsle zu main`;
      console.log(`[UPDATE] ${msg}`);
      emit('log', msg);
      if (runtimeConfig.updateBranch === branch) saveConfig({ updateBranch: 'main' });
      return 'main';
    }
    return branch;
  } catch (_) {
    return branch;
  }
}

// The update ends with Hearth restarting itself, so its task is finished
// by the new process (checkPendingSelfUpdate). If no restart comes, the
// task fails after 20 minutes instead of spinning forever.
async function runHearthSelfUpdate(emit = () => {}) {
  const task = _tasks.create({ kind: 'hearth-update', subject: `v${VERSION}`, steps: ['fetch', 'restart'] });
  const relay = (type, msg) => {
    if (type === 'log' && msg) _tasks.log(task.id, msg);
    if (type === 'restarting') _tasks.step(task.id, 'restart', msg ? `v${msg}` : '');
    emit(type, msg);
  };
  try {
    const r = await _runHearthSelfUpdate(relay);
    if (r?.upToDate) _tasks.done(task.id, `v${r.version || VERSION}`);
    else setTimeout(() => _tasks.fail(task.id, 'Hearth hat sich nach dem Update nicht neu gestartet. Protokoll: .hearth-update.log im Hearth-Verzeichnis.'), 20 * 60e3).unref();
    return r;
  } catch (e) {
    _tasks.fail(task.id, e);
    throw e;
  }
}

async function _runHearthSelfUpdate(emit = () => {}) {
  emit('log', 'Branch wird geprüft…');
  const branch      = await resolveUpdateBranch((runtimeConfig.updateBranch || 'main').trim(), emit);
  const GITHUB_REPO = 'https://github.com/MarioundMB/Hearth.git';
  const UPDATE_VOL  = 'hearth-update-src';

  // Find self container
  const allC = await docker.listContainers({ all: true }).catch(() => []);
  const self  = allC.find(c =>
    c.Labels?.['hearth.self'] === 'true' &&
    (c.Names || []).some(n => n.includes('/hearth') && !n.includes('firewall') && !n.includes('vpn') && !n.includes('updater') && !n.includes('cloudflared'))
  );
  const selfImage   = self?.Image || 'hearth-hearth';
  const projectName = self?.Labels?.['com.docker.compose.project'] || 'hearth';

  // Check if /app/repo is bind-mounted from HOST
  let repoHostPath = null;
  try {
    if (self) {
      const info  = await docker.getContainer(self.Id).inspect();
      const mount = (info.Mounts || []).find(m => m.Destination === '/app/repo' && m.Type === 'bind');
      if (mount?.Source) repoHostPath = mount.Source;
    }
  } catch (_) {}

  const hasVolume = !!repoHostPath && fs.existsSync(path.join(_REPO, '.git'));

  // ── Helper: spawn the updater container ──────────────────────────────────
  function spawnUpdater(repoMount, sha) {
    // Kill any leftover updater first
    _spawn('docker', ['rm', '-f', 'hearth-updater'], { stdio: 'ignore' });
    // `docker compose` runs here inside a container that shares the HOST's
    // docker.sock (Docker-outside-of-Docker) — relative paths in the compose
    // file's volumes (the `.` in `- .:/app/repo`) resolve against this
    // container's OWN cwd (/app/repo) by default, but that resolved string
    // still gets sent to the host daemon AS a host path. The host then
    // happily creates/mounts a bogus /app/repo directory instead of the
    // real repo checkout — every subsequent self-update re-detects THAT
    // wrong path from the recreated container and perpetuates it, which is
    // why this kept recurring. --project-directory forces relative-path
    // resolution to use the real host path (repoMount) instead — only
    // meaningful when repoMount actually IS a host path (PATH A); the
    // named-volume fallback (PATH B) has no host directory to reference.
    //
    // --project-directory ALSO changes where compose looks for the compose
    // file itself, to that same (host-real, container-phantom) path — so
    // without an explicit -f pointing at the container-local, actually
    // readable /app/repo/docker-compose.yml, compose fails immediately with
    // "no configuration file provided: not found". That failure was
    // completely invisible before: stdio 'ignore' below discarded it, so
    // self-update just silently did nothing past the git checkout step.
    //
    // --project-directory ALSO changes what the build context (`context: .`
    // in docker-compose.yml) resolves to — but unlike the volume mount
    // source (just a string handed to the daemon, which reads its OWN
    // filesystem), the build context is read directly by this compose CLI
    // process, which can only see /app/repo, not the host path string. The
    // compose file's context now reads ${HEARTH_BUILD_CONTEXT:-.} specifically
    // so this can be overridden here without fighting the volume-mount fix.
    //
    // --project-directory ALSO changes where compose looks for the top-level
    // .env file used for ${VAR:-default} substitution in docker-compose.yml
    // — same container-can't-read-the-host-path problem a third time. When
    // it can't be found, compose doesn't error, it just silently falls back
    // to each field's literal default (FILES_ROOT reverting to /mnt instead
    // of .env's /host is exactly this — confirmed live after the previous
    // two fixes alone still weren't enough). --env-file points explicitly
    // at the container-readable copy.
    const usingRealHostPath = repoMount.startsWith('/');
    const projectDirFlag = usingRealHostPath
      ? `--env-file /app/repo/.env -f /app/repo/docker-compose.yml --project-directory ${repoMount} `
      : '';
    // Redirect into the repo checkout (visible on the host afterward,
    // gitignored) instead of discarding output entirely — the previous
    // silent-failure mode of this exact command is what made this bug take
    // this long to actually diagnose.
    _spawn('docker', [
      'run', '--rm', '--name', 'hearth-updater',
      '--label', 'hearth.self=true',
      '--label', 'hearth.hide=true',
      '--label', 'hearth.ephemeral=true',
      '-v', '/var/run/docker.sock:/var/run/docker.sock',
      '-v', `${repoMount}:/app/repo`,
      ...(usingRealHostPath ? ['-e', 'HEARTH_BUILD_CONTEXT=/app/repo'] : []),
      // Der Commit wandert über den Build-Arg GIT_SHA als HEARTH_SHA ins
      // neue Image, damit der nächste Prozess weiß, was er ist.
      ...(selfUpdateLib.short(sha) ? ['-e', `GIT_SHA=${selfUpdateLib.short(sha)}`] : []),
      selfImage,
      'sh', '-c',
      `(sleep 3 && git config --global --add safe.directory /app/repo 2>/dev/null; cd /app/repo && docker compose -p ${projectName} ${projectDirFlag}up -d --build hearth; docker image prune -f 2>/dev/null; docker builder prune -af 2>/dev/null; docker volume rm hearth-update-src 2>/dev/null; true) > /app/repo/.hearth-update.log 2>&1`,
    ], { detached: true, stdio: 'ignore' }).unref();
  }

  // ── PATH A: bind-mount present — update in-place ──────────────────────────
  if (hasVolume) {
    console.log('[UPDATE] Volume mounted — updating in-place');
    emit('log', 'Änderungen von GitHub laden…');
    await gitExec(repoHostPath, ['fetch', '--quiet']).catch(() => {});
    const remote = await gitExec(repoHostPath, ['rev-parse', `origin/${branch}`]);
    const local  = await gitExec(repoHostPath, ['rev-parse', 'HEAD']);
    emit('log', `Lokal: ${selfUpdateLib.short(local)} → Remote: ${selfUpdateLib.short(remote)}`);
    const codeChanged = !selfUpdateLib.sameSha(local, remote);
    if (codeChanged) {
      emit('log', 'Code wird aktualisiert…');
      await gitExec(repoHostPath, ['reset', '--hard', `origin/${branch}`]);
      await gitExec(repoHostPath, ['clean', '-fd']).catch(() => {});
    }
    const pkg = JSON.parse(fs.readFileSync(path.join(_REPO, 'package.json'), 'utf8'));
    // Nicht nur die Versionsnummer: gleicher Name, anderer Code (main → beta)
    // braucht genauso einen Neubau.
    const change = { runningSha: RUNNING_SHA, runningVersion: VERSION, targetSha: remote, targetVersion: pkg.version, codeChanged };
    if (!selfUpdateLib.needsRebuild(change)) {
      emit('upToDate', VERSION);
      return { upToDate: true, version: VERSION };
    }
    emit('log', selfUpdateLib.changeLabel(change));
    _updateCache = { ts: 0, data: null };
    emit('restarting', pkg.version);
    saveConfig({ pendingSelfUpdate: { version: pkg.version, sha: selfUpdateLib.short(remote), startedAt: Date.now() } });
    spawnUpdater(repoHostPath, remote);
    return { upToDate: false, version: pkg.version };
  }

  // ── PATH B: no bind-mount — clone via named volume ─────────────────────────
  // Uses a dedicated alpine/git image rather than selfImage — selfImage is
  // whatever the currently-running container happens to be, which (same as
  // PATH A) could be a stale image from an interrupted previous update.
  console.log('[UPDATE] No bind-mount — using named-volume fallback');
  emit('log', 'Kein Volume-Mount — klone Repository…');
  await pullImage('alpine/git:latest').catch(() => {});

  // Ensure named volume exists
  await new Promise((resolve, reject) => {
    const p = _spawn('docker', ['volume', 'create', UPDATE_VOL], { stdio: 'ignore' });
    p.on('close', code => code === 0 ? resolve() : reject(new Error(`docker volume create fehlgeschlagen (code ${code})`)));
  });

  // Clean up any leftover clone container from a previous failed run
  _spawn('docker', ['rm', '-f', 'hearth-git-clone'], { stdio: 'ignore' });

  // Clone into named volume
  emit('log', `Klone Branch '${branch}' von GitHub…`);
  const cloneLog = await new Promise((resolve, reject) => {
    let out = '';
    const p = _spawn('docker', [
      'run', '--rm', '--name', 'hearth-git-clone',
      '--label', 'hearth.hide=true',
      '--label', 'hearth.ephemeral=true',
      '-v', `${UPDATE_VOL}:/dst`,
      '--entrypoint', 'sh',
      'alpine/git:latest',
      '-c',
      `git config --global --add safe.directory /dst 2>/dev/null; rm -rf /dst/* /dst/.[^.]* 2>/dev/null; git clone --depth=1 --branch ${branch} ${GITHUB_REPO} /dst 2>&1 && echo "HEARTH_CLONED_SHA=$(git -C /dst rev-parse HEAD)"`,
    ], { stdio: 'pipe' });
    p.stdout?.on('data', d => { out += d; });
    p.stderr?.on('data', d => { out += d; });
    p.on('close', code => code === 0
      ? resolve(out)
      : reject(new Error(`git clone fehlgeschlagen (code ${code}): ${out.slice(-400)}`))
    );
  });
  console.log('[UPDATE] Clone:', cloneLog.slice(-120));
  emit('log', 'Repository geklont');

  // Read version from cloned repo (use selfImage — already local)
  const pkgJson = await new Promise(resolve => {
    let out = '';
    const p = _spawn('docker', [
      'run', '--rm', '--label', 'hearth.hide=true', '--label', 'hearth.ephemeral=true',
      '-v', `${UPDATE_VOL}:/src`, selfImage, 'cat', '/src/package.json',
    ], { stdio: 'pipe' });
    p.stdout?.on('data', d => { out += d; });
    p.on('close', () => resolve(out));
  }).catch(() => '{}');

  let newVersion = null;
  try { newVersion = JSON.parse(pkgJson).version; } catch (_) {}
  const clonedSha = (cloneLog.match(/HEARTH_CLONED_SHA=([0-9a-f]{7,40})/i) || [])[1] || null;
  // Ein frischer Klon sagt nichts darüber, ob sich der Code geändert hat:
  // ohne bekannten laufenden Commit bleibt nur die Versionsnummer (wie
  // bisher). Ab diesem Update bringt das Image seinen Commit mit.
  const change = { runningSha: RUNNING_SHA, runningVersion: VERSION, targetSha: clonedSha, targetVersion: newVersion, codeChanged: false };
  if (newVersion && !selfUpdateLib.needsRebuild(change)) {
    emit('upToDate', newVersion);
    return { upToDate: true, version: newVersion };
  }
  emit('log', selfUpdateLib.changeLabel(change));
  _updateCache = { ts: 0, data: null };
  emit('restarting', newVersion);
  if (newVersion) saveConfig({ pendingSelfUpdate: { version: newVersion, sha: selfUpdateLib.short(clonedSha), startedAt: Date.now() } });
  spawnUpdater(UPDATE_VOL, clonedSha);
  return { upToDate: false, version: newVersion };
}

// Fehlende Bind-Ordner legt Docker als root an. Hearth legt sie deshalb vorher
// an: für den Benutzer aus PUID/PGID, sonst für den eingestellten Besitzer.
// Vorhandene Ordner bleiben, wie sie sind. Scheitert das, übernimmt Docker.
async function _ownBindDirs(createOpts, known = []) {
  const argv = fileOwnerLib.bindArgv({
    env: createOpts.Env, binds: createOpts.HostConfig?.Binds, known, extraSystem: [await _loadDockerRoot()],
    owner: fileOwnerLib.parseOwner(runtimeConfig.fileOwner) || fileOwnerLib.DEFAULT,
  });
  if (!argv) return;
  const r = await _diskExec(argv);
  const made = r.stdout.trim().split('\n').filter(Boolean);
  if (made.length) console.log(`[containers] Ordner für ${argv[4]} angelegt: ${made.join(', ')}`);
  if (!r.ok) console.warn(`[containers] Ordner nicht vorbereitet: ${r.stderr.trim().slice(0, 200)}`);
}

// Pull the container's image tag and recreate the container on it, keeping
// its full configuration (lib/container-recreate.js). The old image's own
// config is read first so its ENV/labels/default command aren't pinned
// onto the new image.
async function recreateOnNewImage(c, info) {
  const name = (info.Name || '').replace(/^\//, '') || info.Config.Image;
  return runTask({ kind: 'container-update', subject: name, steps: ['pull', 'recreate'], meta: { image: info.Config.Image } },
    (h) => _recreateOnNewImage(c, info, h));
}

async function _recreateOnNewImage(c, info, h) {
  const oldImageConfig = await docker.getImage(info.Image).inspect().then((i) => i.Config).catch(() => null);
  await pullImage(info.Config.Image, (pct) => h.progress(pct));
  h.step('recreate');
  const opts = buildRecreateOptions(info, oldImageConfig);
  const wasRunning = info.State.Running;
  if (wasRunning) await c.stop().catch(() => {});
  const newC = await safeRecreateContainer(c, opts.name, opts, wasRunning);
  await reconnectExtraNetworks(newC.id, info.NetworkSettings?.Networks, opts.HostConfig.NetworkMode, { oldId: info.Id });
  _updateCache = { ts: 0, data: null };
  return newC;
}

// Recreating a container (stop → remove → create) to apply an edit, image
// update, or tag change used to remove the old container FIRST — if the
// create step then failed for any reason (bad image ref, port conflict,
// invalid mount, registry timeout, ...), the container was just gone with
// no way back. Rename the old one out of the way instead of removing it,
// so a failed create can be reported as an error while the original
// container is restored untouched, instead of silently disappearing.
async function safeRecreateContainer(oldC, originalName, createOpts, wasRunning) {
  const tempName = `${originalName}-recreate-${Date.now()}`;
  await oldC.rename({ name: tempName });
  try {
    const newC = await docker.createContainer(createOpts);
    if (wasRunning) await newC.start();
    await oldC.remove({ force: true }).catch(() => {});
    return newC;
  } catch (e) {
    await docker.getContainer(createOpts.name).remove({ force: true }).catch(() => {});
    await oldC.rename({ name: originalName }).catch(() => {});
    if (wasRunning) await oldC.start().catch(() => {});
    throw e;
  }
}

// ---------------------------------------------------------------------------
// Container Auto-Update — per-container scheduled updates
// ---------------------------------------------------------------------------
// A container can be attached to multiple Docker networks (e.g. via a manual
// `docker network connect`, often done to work around one container being
// unable to reach another through the host's own published port), but only
// ONE network can be specified at container-creation time (HostConfig
// .NetworkMode). Recreating a container for an update previously silently
// dropped every network beyond that primary one — reconnect the rest here so
// they survive image updates instead of reverting on every recreate.
// Alias und feste IP bleiben erhalten (lib/networks.js extraEndpoints).
async function reconnectExtraNetworks(containerId, originalNetworks, primaryNetworkMode, { oldPrimary, oldId } = {}) {
  const extra = networksLib.extraEndpoints(originalNetworks, { oldPrimary: oldPrimary ?? primaryNetworkMode, newPrimary: primaryNetworkMode, oldId });
  for (const { name: netName, EndpointConfig } of extra) {
    try {
      await docker.getNetwork(netName).connect({ Container: containerId, EndpointConfig });
    } catch (e) {
      console.warn(`[UPDATE] Konnte Netzwerk '${netName}' nicht wieder verbinden:`, e.message);
    }
  }
}

async function runContainerAutoUpdate(name) {
  const list = await docker.listContainers({ all: true, filters: { name: [name] } });
  const match = list.find(c => (c.Names || []).some(n => n.replace(/^\//, '') === name));
  if (!match) throw new Error(`Container not found: ${name}`);

  const c = docker.getContainer(match.Id);
  const info = await c.inspect();
  const image = info.Config.Image;

  const check = await checkImageUpdate(image);
  if (!check.hasUpdate) return { updated: false, name };

  await recreateOnNewImage(c, info);
  return { updated: true, name };
}

// ---------------------------------------------------------------------------
// Backup (Einstellungen › Backup): Hearth's own files and the folders the
// admin picked, encrypted, to a server of their choice via rclone. The
// rules live in lib/backup.js; this part runs rclone and the schedule.
// ---------------------------------------------------------------------------
const RCLONE_BIN = process.env.HEARTH_RCLONE || 'rclone';
const BACKUP_CONF = process.env.HEARTH_BACKUP_CONF || path.join(path.dirname(CONFIG_PATH), 'hearth.backup-rclone.conf');
// Never walk into these, even if FILES_ROOT is /host and someone picks /.
const BACKUP_SKIP = ['/proc', '/sys', '/dev', '/run', '/host/proc', '/host/sys', '/host/dev', '/host/run'];
const BACKUP_TICK_MS = parseInt(process.env.HEARTH_BACKUP_TICK_MS, 10) || 30_000;
let _backupTaskId = null;      // while a run is going
let _backupIcloud = null;      // { state, at } between the two iCloud sign-in steps
let _rcloneVer;                // undefined: not checked yet, '': missing

function _rcloneMsg(stderr) {
  const lines = String(stderr || '').split('\n').map((l) => l.trim()).filter(Boolean);
  const hit = [...lines].reverse().find((l) => /ERROR|CRITICAL|Failed|failed|error/.test(l)) || lines[lines.length - 1] || '';
  return hit.replace(/^\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}:\d{2}\s+/, '').replace(/^(ERROR|CRITICAL|NOTICE)\s*:\s*/, '').slice(0, 400);
}

// Starts rclone with Hearth's own config. Returns { child, done }; done
// resolves with { stdout, stderr } or rejects with rclone's error line.
function _rcloneSpawn(args, { timeout = 120_000 } = {}) {
  const argv = ['--config', BACKUP_CONF, '--ask-password=false', ...args];
  const js = /\.[cm]?js$/.test(RCLONE_BIN);
  const child = spawn(js ? process.execPath : RCLONE_BIN, js ? [RCLONE_BIN, ...argv] : argv, { stdio: ['pipe', 'pipe', 'pipe'] });
  child.stdin.on('error', () => { /* rclone ended first; its exit code tells why */ });
  const done = new Promise((resolve, reject) => {
    let out = '', err = '';
    child.stdout.on('data', (d) => { if (out.length < 8e6) out += d; });
    child.stderr.on('data', (d) => { err = (err + d).slice(-8000); });
    const timer = timeout ? setTimeout(() => child.kill('SIGKILL'), timeout) : null;
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e.code === 'ENOENT' ? _httpError('rclone fehlt. Aktualisiere Hearth, dann ist es dabei.', 503) : e);
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (code === 0) return resolve({ stdout: out, stderr: err });
      const msg = _rcloneMsg(err) || (signal ? 'Zeitüberschreitung' : `rclone endete mit Code ${code}`);
      reject(Object.assign(new Error(backupLib.redact(msg, runtimeConfig.backup)), { statusCode: 502, stdout: out }));
    });
  });
  return { child, done };
}

function _rclone(args, { input = '', timeout } = {}) {
  const { child, done } = _rcloneSpawn(args, { timeout });
  child.stdin.end(input);
  return done;
}

async function _rcloneVersion() {
  if (_rcloneVer !== undefined) return _rcloneVer;
  try {
    const { stdout } = await _rclone(['version'], { timeout: 15_000 });
    _rcloneVer = (/rclone v?([\d.]+)/.exec(stdout) || [])[1] || 'unknown';
  } catch (_) { _rcloneVer = ''; }
  return _rcloneVer;
}

// rclone's own password scrambling, read from stdin (never on the command
// line, where ps would show it).
async function _rcloneObscure(pw) {
  const { stdout } = await _rclone(['obscure', '-'], { input: String(pw), timeout: 15_000 });
  return stdout.trim();
}

async function _writeBackupConf(b) {
  const text = b.target?.type ? await backupLib.buildConf(b.target, b.secrets, _rcloneObscure) : '';
  await fsp.writeFile(BACKUP_CONF, text, { mode: 0o600 });
  await fsp.chmod(BACKUP_CONF, 0o600).catch(() => {});
}

function _backupExclude(abs) {
  return BACKUP_SKIP.some((p) => abs === p || abs.startsWith(p + '/'));
}

// The folders the admin picked, as paths below FILES_ROOT. FILES_ROOT itself
// is not allowed (that would be everything, at /host the whole machine).
function _backupCheckPaths(list) {
  if (!Array.isArray(list)) throw _httpError('Ordnerliste fehlt.');
  if (list.length > 50) throw _httpError('Höchstens 50 Ordner.');
  const out = [];
  for (const raw of list) {
    const rel = '/' + String(raw || '').trim().replace(/\\/g, '/').split('/').filter(Boolean).join('/');
    let abs;
    try { abs = safeResolve(rel); } catch (e) { throw _httpError(`${rel}: ${e.message}`); }
    if (abs === FILES_ROOT || rel === '/') throw _httpError('Wähle Unterordner, nicht den ganzen Speicher.');
    if (!out.includes(rel)) out.push(rel);
  }
  return out;
}

// What goes into the archive: a README, Hearth's files under hearth/, the
// chosen folders under files/<path>.
async function _backupItems(b) {
  const items = [{ name: 'README.txt', data: backupLib.README(backupLib.PBKDF2_ITER), mode: 0o644 }];
  if (b.include?.hearth !== false) {
    const dir = path.dirname(CONFIG_PATH);
    let names = [];
    try { names = (await fsp.readdir(dir)).filter(backupLib.isHearthFile).sort(); } catch (_) {}
    for (const n of names) items.push({ name: `hearth/${n}`, abs: path.join(dir, n) });
    for (const [label, abs] of [['nginx-certs', CERTS_DIR], ['nginx-auth', AUTH_DIR]]) {
      if (fs.existsSync(abs)) items.push({ name: `hearth/${label}`, abs });
    }
  }
  for (const rel of b.include?.paths || []) {
    let abs;
    try { abs = safeResolve(rel); } catch (_) { continue; }
    items.push({ name: 'files' + rel, abs, rel });
  }
  return items;
}

function _fmtSize(n) {
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(i && n < 10 ? 1 : 0)} ${u[i]}`;
}

function _backupSaveLast(last) {
  saveConfig({ backup: { ...runtimeConfig.backup, last } });
}

// One run, as a task. trigger: 'manual' | 'schedule'.
function startBackupRun(trigger = 'manual') {
  const b = runtimeConfig.backup || {};
  if (_backupTaskId) throw _httpError('Ein Backup läuft schon.', 409);
  if (!backupLib.isConfigured(b)) throw _httpError('Richte zuerst einen Backup-Server ein.', 409);
  if (!b.passphrase) throw _httpError('Lege zuerst ein Passwort für die Verschlüsselung fest.', 409);
  const subject = backupLib.remoteSpec(b.target);
  let taskId = null;
  const done = runTask({ kind: 'backup', subject, steps: ['backupPrepare', 'backupUpload', 'backupCleanup'], meta: { trigger } }, async (h) => {
    taskId = h.id;
    _backupTaskId = h.id;
    const started = new Date();
    const tz = scheduleTimezone();
    const file = backupLib.fileName(started, tz);
    const t = b.target;
    let uploaded = false;
    try {
      h.step('backupPrepare', subject);
      if (!(await _rcloneVersion())) throw _httpError('rclone fehlt. Aktualisiere Hearth, dann ist es dabei.', 503);
      if (!fs.existsSync(BACKUP_CONF)) await _writeBackupConf(b);
      await _rclone(['mkdir', backupLib.remoteSpec(t)], { timeout: 120_000 });
      const items = await _backupItems(b);
      const missing = (b.include?.paths || []).filter((rel) => !items.some((i) => i.rel === rel));
      for (const rel of missing) h.log(`Übersprungen (ungültig): ${rel}`);
      const total = await backupLib.measure(items, { exclude: _backupExclude });
      h.log(`${total.files} Dateien, ${_fmtSize(total.bytes)} vor dem Packen`);

      h.step('backupUpload', file);
      const skipped = [];
      let read = 0, sent = 0;
      const onBytes = (n) => {
        read += n;
        h.progress(total.bytes ? Math.min(99, (read / total.bytes) * 100) : 0, `${_fmtSize(read)} / ${_fmtSize(total.bytes)}`);
      };
      const onSkip = (name, e) => { skipped.push(name); if (skipped.length <= 20) h.log(`Übersprungen: ${name} (${e.code || e.message})`); };
      const { child, done: rc } = _rcloneSpawn(['rcat', backupLib.remoteFile(t, file)], { timeout: 0 });
      const chain = [
        Readable.from(backupLib.tarChunks(items, { onBytes, onSkip, exclude: _backupExclude })),
        zlib.createGzip({ level: 6 }),
        backupLib.encryptStream(b.passphrase),
        new Transform({ transform(c, _e, cb) { sent += c.length; cb(null, c); } }),
      ];
      // A broken stream must not end as a short but "finished" upload:
      // stop rclone before its input closes.
      for (const s of chain) s.once('error', () => child.kill('SIGKILL'));
      const [p, r] = await Promise.allSettled([streamPipeline(...chain, child.stdin), rc]);
      if (r.status === 'rejected') throw r.reason;
      if (p.status === 'rejected') throw p.reason;
      uploaded = true;
      if (skipped.length > 20) h.log(`… und ${skipped.length - 20} weitere übersprungen`);
      h.progress(100, _fmtSize(sent));
      h.log(`Hochgeladen: ${file} (${_fmtSize(sent)})`);

      h.step('backupCleanup');
      let removed = 0;
      try {
        const { stdout } = await _rclone(['lsjson', '--files-only', backupLib.remoteSpec(t)], { timeout: 120_000 });
        for (const name of backupLib.toDelete(JSON.parse(stdout || '[]'), b.keep)) {
          await _rclone(['deletefile', backupLib.remoteFile(t, name)], { timeout: 120_000 });
          h.log(`Alte Sicherung gelöscht: ${name}`);
          removed++;
        }
      } catch (e) {
        h.log(`Aufräumen ging nicht: ${e.message}`);
      }
      _backupSaveLast({ at: started.toISOString(), ok: true, file, size: sent, files: total.files, skipped: skipped.length, removed, trigger });
      return { taskDetail: `${file} · ${_fmtSize(sent)}` };
    } catch (e) {
      if (!uploaded) _rclone(['deletefile', backupLib.remoteFile(t, file)], { timeout: 60_000 }).catch(() => {});
      const msg = backupLib.redact(e.message, b);
      _backupSaveLast({ at: started.toISOString(), ok: false, error: msg, trigger });
      addNotif('backup-failed', 'Backup fehlgeschlagen', msg.slice(0, 300), { section: 'backup' });
      throw e;
    } finally {
      _backupTaskId = null;
    }
  });
  done.catch((e) => console.warn('[BACKUP]', backupLib.redact(e.message, b)));
  return { taskId: () => taskId, done };
}
_tasks.onRetry('backup', () => {
  const run = startBackupRun('manual');
  return { taskId: run.taskId() };
});

function _backupView() {
  const b = runtimeConfig.backup || backupLib.defaults();
  const tz = scheduleTimezone();
  return {
    ...backupLib.publicView(b),
    available: !!_rcloneVer,
    rclone: _rcloneVer || '',
    timezone: tz,
    filesRoot: FILES_ROOT,
    nextRun: b.enabled && backupLib.isConfigured(b) ? backupLib.nextRun(b.schedule, new Date(), tz)?.toISOString() || null : null,
    running: _backupTaskId,
  };
}

app.get('/api/backup', requireAdmin, asyncHandler(async (req, res) => {
  await _rcloneVersion();
  res.json(_backupView());
}));

// Saves the form. Secrets left empty keep the saved ones.
app.put('/api/backup', requireAdmin, asyncHandler(async (req, res) => {
  const body = req.body || {};
  const cur = runtimeConfig.backup || backupLib.defaults();
  const next = { ...cur };
  if (body.target !== undefined) {
    const { target, secrets } = backupLib.validateTarget(body.target, cur.target, cur.secrets);
    next.target = target;
    next.secrets = secrets;
  }
  if (body.passphrase !== undefined && String(body.passphrase) !== '') next.passphrase = backupLib.checkPassphrase(body.passphrase);
  if (body.schedule !== undefined) next.schedule = backupLib.validateSchedule(body.schedule);
  if (body.include !== undefined) {
    next.include = { hearth: body.include?.hearth !== false, paths: _backupCheckPaths(body.include?.paths || []) };
    if (!next.include.hearth && !next.include.paths.length) throw _httpError('Wähle aus, was gesichert werden soll.');
  }
  if (body.keep !== undefined) next.keep = backupLib.clampKeep(body.keep);
  if (body.enabled !== undefined) next.enabled = !!body.enabled;
  if (next.enabled && !next.passphrase) throw _httpError('Lege ein Passwort für die Verschlüsselung fest.');
  if (next.enabled && !next.target?.type) throw _httpError('Wähle einen Backup-Server.');

  const confChanged = backupLib.targetChanged(cur.target, cur.secrets, next.target, next.secrets);
  if (confChanged) {
    if (next.target.type && !(await _rcloneVersion())) throw _httpError('rclone fehlt. Aktualisiere Hearth, dann ist es dabei.', 503);
    await _writeBackupConf(next);
    _backupIcloud = null;
  }
  // A new or changed schedule starts counting now, so a time that already
  // passed today does not fire at once.
  if (JSON.stringify(cur.schedule) !== JSON.stringify(next.schedule) || cur.enabled !== next.enabled) {
    const st = _schedState();
    st.backup = new Date().toISOString();
    runtimeConfig.schedulerState = st;
  }
  saveConfig({ backup: next, schedulerState: runtimeConfig.schedulerState });
  res.json(_backupView());
}));

// Can Hearth reach the server and write there? Creates the folder and lists it.
app.post('/api/backup/test', requireAdmin, asyncHandler(async (req, res) => {
  const b = runtimeConfig.backup || {};
  if (!backupLib.isConfigured(b)) throw _httpError(b.target?.type === 'icloud' ? 'Melde dich zuerst bei iCloud an.' : 'Richte zuerst einen Backup-Server ein.', 409);
  if (!(await _rcloneVersion())) throw _httpError('rclone fehlt. Aktualisiere Hearth, dann ist es dabei.', 503);
  if (!fs.existsSync(BACKUP_CONF)) await _writeBackupConf(b);
  await _rclone(['mkdir', backupLib.remoteSpec(b.target)], { timeout: 60_000 });
  const { stdout } = await _rclone(['lsjson', '--files-only', backupLib.remoteSpec(b.target)], { timeout: 60_000 });
  res.json({ ok: true, backups: backupLib.backupsOf(JSON.parse(stdout || '[]')).length });
}));

app.post('/api/backup/run', requireAdmin, asyncHandler(async (req, res) => {
  const run = startBackupRun('manual');
  await new Promise((r) => setImmediate(r));
  res.json({ ok: true, taskId: run.taskId() });
}));

app.get('/api/backup/list', requireAdmin, asyncHandler(async (req, res) => {
  const b = runtimeConfig.backup || {};
  if (!backupLib.isConfigured(b)) return res.json({ files: [] });
  if (!fs.existsSync(BACKUP_CONF)) await _writeBackupConf(b);
  const { stdout } = await _rclone(['lsjson', '--files-only', backupLib.remoteSpec(b.target)], { timeout: 60_000 });
  res.json({ files: backupLib.backupsOf(JSON.parse(stdout || '[]')) });
}));

// iCloud sign-in in two steps: without a code Hearth signs in and Apple
// sends a code to the user's devices; with { code } it finishes.
app.post('/api/backup/icloud', requireAdmin, asyncHandler(async (req, res) => {
  const b = runtimeConfig.backup || {};
  if (b.target?.type !== 'icloud') throw _httpError('Als Backup-Server ist nicht iCloud gewählt.', 409);
  if (!(await _rcloneVersion())) throw _httpError('rclone fehlt. Aktualisiere Hearth, dann ist es dabei.', 503);
  const code = String(req.body?.code || '').replace(/\s/g, '');
  let out;
  if (!code) {
    await _writeBackupConf(b);
    const r = await _rclone(['config', 'update', backupLib.REMOTE, `apple_id=${b.target.appleId}`, '--non-interactive'], { timeout: 90_000 });
    out = backupLib.parseConfigOut(r.stdout);
  } else {
    if (!/^\d{6}$/.test(code)) throw _httpError('Der Code hat 6 Ziffern.');
    if (!_backupIcloud || Date.now() - _backupIcloud.at > 10 * 60e3) throw _httpError('Starte die Anmeldung neu.', 409);
    const r = await _rclone(['config', 'update', backupLib.REMOTE, '--continue', '--state', _backupIcloud.state, '--result', code, '--non-interactive'], { timeout: 90_000 });
    out = backupLib.parseConfigOut(r.stdout);
  }
  if (out.error) throw _httpError(backupLib.redact(out.error, b), 400);
  if (out.state) {
    _backupIcloud = { state: out.state, at: Date.now() };
    return res.json({ ok: true, needCode: true });
  }
  _backupIcloud = null;
  saveConfig({ backup: { ...b, target: { ...b.target, loginAt: new Date().toISOString() } } });
  res.json({ ok: true, needCode: false, view: _backupView() });
}));

function backupTick(now = new Date()) {
  const b = runtimeConfig.backup;
  if (!b?.enabled || _backupTaskId || !backupLib.isConfigured(b) || !b.passphrase) return;
  const tz = scheduleTimezone();
  if (!backupLib.isDue(b.schedule, _schedState().backup, now, tz)) return;
  _markScheduleRun('backup', null, now);
  try { startBackupRun('schedule'); } catch (e) { console.warn('[BACKUP]', e.message); }
}

let _backupInterval = null;
function startBackupScheduler() {
  if (_backupInterval) return;
  const st = _schedState();
  if (!st.backup) {
    st.backup = new Date().toISOString();
    if (runtimeConfig.setupDone) saveConfig({ schedulerState: st }); else runtimeConfig.schedulerState = st;
  }
  _rcloneVersion().catch(() => {});
  _backupInterval = setInterval(() => {
    try { backupTick(); } catch (e) { console.error('[BACKUP] tick failed:', e.message); }
  }, BACKUP_TICK_MS);
}

// ---------------------------------------------------------------------------
// Update scheduler (nightly Hearth/Linux + per-container updates)
// ---------------------------------------------------------------------------
// One tick every 30 s checks every schedule with updateSchedule.isDue():
// times are interpreted in the HOST's timezone (the container itself runs
// in UTC), the last run is persisted in runtimeConfig.schedulerState so a
// run is neither repeated after a restart nor skipped when a tick jumps
// over the exact minute, and a run missed by ≤ 2 h (server off/rebooting)
// is caught up. Nightly order is fixed: Linux first, then Hearth.

let _scheduleTz = null;
function scheduleTimezone() {
  if (updateSchedule.isValidTimezone(runtimeConfig.timezone)) return runtimeConfig.timezone;
  if (!_scheduleTz) {
    _scheduleTz = updateSchedule.detectHostTimezone({
      readFile: (p) => fs.readFileSync(p, 'utf8'),
      readlink: (p) => fs.readlinkSync(p),
      env: process.env,
    });
  }
  return _scheduleTz;
}

function _schedState() {
  const st = runtimeConfig.schedulerState;
  return (st && typeof st === 'object') ? st : { nightly: null, containers: {} };
}

function _markScheduleRun(key, name, at = new Date()) {
  const st = _schedState();
  st.containers = st.containers || {};
  if (key === 'container') st.containers[name] = at.toISOString();
  else st[key] = at.toISOString();
  saveConfig({ schedulerState: st });
}

let _nightlyRunning = false;
const _containerRunning = new Set();

// If the Linux run restarts Docker (Docker exclusion switched off), Hearth
// is restarted mid-night and the Hearth part would be lost. Remember it and
// finish it after the restart (resumeNightlyAfterRestart).
function _setNightlyHearthPending(on) {
  const st = _schedState();
  if (!!st.nightlyHearthPending === on) return;
  st.nightlyHearthPending = on;
  saveConfig({ schedulerState: st });
}

async function runScheduledNightly() {
  if (_nightlyRunning) return;
  _nightlyRunning = true;
  _setNightlyHearthPending((runtimeConfig.autoUpdate ?? { enabled: true }).enabled !== false);
  try {
    await updateSchedule.runNightly(runtimeConfig, {
      runLinux: async () => {
        console.log('[LINUX-UPDATE] Running scheduled auto-update…');
        // A manual run still going? Wait for it instead of starting a second apt.
        for (const j of _sysUpdateJobs.values()) if (!j.done && j.finished) await j.finished;
        const { job } = _startLinuxJob('upgrade', { isAuto: true });
        return job.finished;
      },
      runHearth: async () => {
        _setNightlyHearthPending(false);
        console.log('[UPDATE] Running scheduled auto-update…');
        const r = await runHearthSelfUpdate();
        console.log(r.upToDate ? '[UPDATE] Already up to date.' : `[UPDATE] Updating to v${r.version}…`);
        return r;
      },
      notify: (n) => {
        if (n.type === 'error') console.error(`[UPDATE] ${n.title}: ${n.body}`);
        addNotif(n.type, n.title, n.body, n.action || null);
      },
    });
  } finally {
    _nightlyRunning = false;
  }
}

async function runScheduledContainerUpdates(names) {
  console.log(`[CONTAINER-UPDATE] Running auto-update for: ${names.join(', ')}`);
  const updated = [], failed = [];
  for (const n of names) {
    _containerRunning.add(n);
    try {
      const r = await runContainerAutoUpdate(n);
      if (r?.updated) updated.push(n);
    } catch (e) {
      console.error(`[CONTAINER-UPDATE] ${n}: ${e.message}`);
      failed.push(`${n} (${e.message})`);
    } finally {
      _containerRunning.delete(n);
    }
  }
  if (updated.length) addNotif('update-done', 'Container aktualisiert', `Aktualisiert: ${updated.join(', ')}.`, { section: 'updates' });
  if (failed.length)  addNotif('error', 'Container-Update fehlgeschlagen', `Fehlgeschlagen: ${failed.join(', ')}.`, { section: 'updates' });
}

function schedulerTick(now = new Date()) {
  const tz = scheduleTimezone();
  const st = _schedState();

  const hearthCfg = runtimeConfig.autoUpdate ?? { enabled: true, hour: 0, minute: 0 };
  const linuxOn   = !!runtimeConfig.autoUpdateLinux?.enabled;
  if ((hearthCfg.enabled !== false || linuxOn) && !_nightlyRunning
      && updateSchedule.isDue(hearthCfg, st.nightly, now, tz)) {
    _markScheduleRun('nightly', null, now);
    runScheduledNightly().catch((e) => console.error('[UPDATE] nightly run crashed:', e.message));
  }

  const due = Object.entries(runtimeConfig.containerAutoUpdates || {})
    .filter(([n, c]) => c?.enabled && !_containerRunning.has(n)
      && updateSchedule.isDue(c, st.containers?.[n], now, tz))
    .map(([n]) => n);
  if (due.length) {
    for (const n of due) _markScheduleRun('container', n, now);
    runScheduledContainerUpdates(due).catch((e) => console.error('[CONTAINER-UPDATE] crashed:', e.message));
  }
}

// Seed last-run timestamps for schedules that have none yet (first start
// after upgrading, or a schedule that was just created/changed) so that
// saving a time that already passed today doesn't fire it immediately.
function seedSchedulerState(now = new Date()) {
  const st = _schedState();
  st.containers = st.containers || {};
  let changed = !runtimeConfig.schedulerState;
  if (!st.nightly) { st.nightly = now.toISOString(); changed = true; }
  for (const n of Object.keys(runtimeConfig.containerAutoUpdates || {})) {
    if (!st.containers[n]) { st.containers[n] = now.toISOString(); changed = true; }
  }
  for (const n of Object.keys(st.containers)) {
    if (!(runtimeConfig.containerAutoUpdates || {})[n]) { delete st.containers[n]; changed = true; }
  }
  if (changed && runtimeConfig.setupDone) saveConfig({ schedulerState: st });
  else runtimeConfig.schedulerState = st;
}

// After a self-update Hearth comes back as a new process. Compare with the
// version the update was started for, so a rebuild that silently failed
// is reported instead of going unnoticed.
function checkPendingSelfUpdate() {
  const pending = runtimeConfig.pendingSelfUpdate;
  // Zählt der Commit (gleiche Versionsnummer, anderer Code), nennt der Text
  // ihn mit.
  const shaNote = (sha) => (pending?.version === VERSION && sha ? ` (${sha})` : '');
  const want = pending ? `v${pending.version || VERSION}${shaNote(pending.sha)}` : '';
  const now = `v${VERSION}${shaNote(selfUpdateLib.short(RUNNING_SHA))}`;
  const outcome = selfUpdateLib.pendingOutcome(pending, { version: VERSION, sha: RUNNING_SHA });
  // The update task was "interrupted" by the restart it asked for.
  for (const t of _interruptedTasks.filter((x) => x.kind === 'hearth-update')) {
    if (outcome === 'done') _tasks.settle(t.id, 'done', now);
    else if (outcome === 'failed') _tasks.settle(t.id, 'failed', `Das Update auf ${want} wurde gestartet, Hearth läuft aber noch mit ${now}.`);
  }
  if (!outcome) return;
  if (outcome === 'done') {
    addNotif('update-done', 'Hearth aktualisiert', `Hearth läuft jetzt mit ${now}.`, { section: 'updates' });
  } else if (Date.now() - (pending.startedAt || 0) < 6 * 60 * 60 * 1000) {
    addNotif('error', 'Hearth-Update nicht abgeschlossen',
      `Das Update auf ${want} wurde gestartet, Hearth läuft aber noch mit ${now}. Protokoll: .hearth-update.log im Hearth-Verzeichnis.`,
      { section: 'updates' });
  }
  saveConfig({ pendingSelfUpdate: null });
}

// Linux runs live in their own host unit and outlast a Hearth restart (a
// Docker update restarts Hearth too). Report results that this process
// hasn't seen, and keep watching a run that is still going.
const _LINUX_DONE_TEXT = {
  docker:  { title: 'Docker aktualisiert', body: 'Die Docker-Pakete wurden aktualisiert.' },
  repair:  { title: 'dpkg repariert', body: 'Die Paketverwaltung ist wieder in Ordnung.' },
};
function _settleLinuxTasks(kind, s, running) {
  for (const t of _interruptedTasks.filter((x) => x.kind === `linux-${kind}`)) {
    if (running) { _tasks.settle(t.id, 'running'); continue; }
    if (s.exit === 0) _tasks.settle(t.id, 'done', kind === 'upgrade' && _linuxExcludeDocker() ? 'Docker-Pakete übersprungen' : '');
    else _tasks.settle(t.id, 'failed', updateSchedule.linuxJobNotification({ exitCode: s.exit, output: [] }).body);
  }
}

function reportLinuxRunsAfterRestart() {
  const st = _schedState();
  const reported = st.linuxReported || {};
  for (const kind of Object.keys(linuxUpdate.UNITS)) {
    const s = _readAptStatus(kind);
    if (!s.started) continue;
    const running = !s.finished || s.finished < s.started;
    if (Date.now() - s.started <= 3 * 60 * 60 * 1000) _settleLinuxTasks(kind, s, running);
    if (running) {
      if (Date.now() - s.started > 3 * 60 * 60 * 1000) continue; // stale, gave up long ago
      const iv = setInterval(() => {
        const n = _readAptStatus(kind);
        if (n.finished && n.finished >= n.started) { clearInterval(iv); reportLinuxRunsAfterRestart(); }
      }, 15_000);
      continue;
    }
    if (s.finished <= (reported[kind] || 0) || Date.now() - s.finished > 24 * 60 * 60 * 1000) continue;
    const n = updateSchedule.linuxJobNotification({ exitCode: s.exit, rebootRequired: _checkRebootRequired(), output: [] });
    if (s.exit === 0 && _LINUX_DONE_TEXT[kind]) addNotif('linux-update-done', _LINUX_DONE_TEXT[kind].title, _LINUX_DONE_TEXT[kind].body);
    else addNotif(n.type, n.title, n.body, n.action || null);
    _markLinuxReported(kind);
  }
}

async function resumeNightlyAfterRestart() {
  const st = _schedState();
  if (!st.nightlyHearthPending) return;
  _setNightlyHearthPending(false);
  if (!st.nightly || Date.now() - Date.parse(st.nightly) > 3 * 60 * 60 * 1000) return;
  // Let a still-running apt unit finish first: Linux before Hearth.
  for (let i = 0; i < 360; i++) {
    const s = _readAptStatus('upgrade');
    if (!s.started || (s.finished && s.finished >= s.started)) break;
    await new Promise(r => setTimeout(r, 10_000));
  }
  console.log('[UPDATE] Finishing the nightly run after a restart (Hearth part)…');
  await updateSchedule.runNightly({ ...runtimeConfig, autoUpdateLinux: { enabled: false } }, {
    runLinux: async () => null,
    runHearth: () => runHearthSelfUpdate(),
    notify: (n) => addNotif(n.type, n.title, n.body, n.action || null),
  });
}

let _schedulerInterval = null;
function startUpdateScheduler() {
  if (_schedulerInterval) return;
  seedSchedulerState();
  checkPendingSelfUpdate();
  reportLinuxRunsAfterRestart();
  resumeNightlyAfterRestart().catch((e) => console.error('[UPDATE] resume failed:', e.message));
  _schedulerInterval = setInterval(() => {
    try { schedulerTick(); } catch (e) { console.error('[UPDATE] scheduler tick failed:', e.message); }
  }, 30_000);
  const tz = scheduleTimezone();
  const au = runtimeConfig.autoUpdate ?? { enabled: true, hour: 0, minute: 0 };
  console.log(`[UPDATE] Scheduler started (timezone ${tz}). Next nightly run: ${updateSchedule.nextRun(au, new Date(), tz).toISOString()}`);
}

// Manual trigger endpoint
app.post(
  '/api/updates/hearth',
  requireAdmin,
  asyncHandler(async (req, res) => {
    if (_linuxJobRunning()) return res.status(409).json({ error: 'Es läuft gerade ein Linux-Update. Hearth wird danach aktualisiert.' });
    try {
      const result = await runHearthSelfUpdate();
      res.json({ ok: true, ...result });
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  })
);

// SSE streaming endpoint — runs update and streams progress to the client
app.get('/api/updates/hearth/stream', requireAdmin, (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  const emit = (type, msg) => {
    if (!res.writableEnded) res.write(`data: ${JSON.stringify({ type, msg })}\n\n`);
  };

  if (_linuxJobRunning()) {
    emit('error', 'Es läuft gerade ein Linux-Update. Starte das Hearth-Update, wenn es fertig ist.');
    return res.end();
  }
  runHearthSelfUpdate(emit)
    .catch(e => emit('error', e.message))
    .finally(() => { if (!res.writableEnded) res.end(); });
});

// ---------------------------------------------------------------------------
// Container-Verwaltung (Admin)
// ---------------------------------------------------------------------------
const _restartTracker = restartLoop.createRestartTracker();

// Adds restartLoop: { restarts, windowMinutes, exitCode } to containers that
// keep crashing. Only containers that look like they just restarted are
// inspected. restarts is Docker's total count; when the restarts seen within
// the window are what makes it a loop, that number with windowMinutes.
function _loopSummary(r) {
  const inWindow = r.restarts >= restartLoop.THRESHOLD;
  return {
    restarts: inWindow ? r.restarts : (r.total || 0),
    windowMinutes: inWindow ? 10 : null,
    exitCode: r.exitCode ?? null,
  };
}

async function _restartLoopInfo(containers) {
  const out = {};
  await Promise.all(containers.map(async (c) => {
    if (!restartLoop.looksRestarting(c)) {
      const known = _restartTracker.peek(c.Id);
      if (known && c.State !== 'exited') out[c.Id] = _loopSummary(known);
      return;
    }
    try {
      const info = await docker.getContainer(c.Id).inspect();
      const st = info.State || {};
      const finished = Date.parse(st.FinishedAt || '');
      const r = _restartTracker.observe(c.Id, info.RestartCount, {
        restarting: !!st.Restarting,
        // while it runs again Docker reports 0; the tracker keeps the crash's code
        exitCode: st.Restarting ? (st.ExitCode ?? restartLoop.exitCodeFromStatus(c.Status)) : (st.ExitCode || null),
        finishedAt: finished > 0 ? finished : null,
      });
      if (r.loop) out[c.Id] = _loopSummary(r);
    } catch (_) { /* gone meanwhile */ }
  }));
  _restartTracker.forget(containers.map((c) => c.Id));
  return out;
}

// Nächster freier Host-Port ab `from` (Standard 8080). Belegt sind Ports von
// Containern (auch gestoppten), von Hearth selbst und alles, worauf auf dem
// Host schon etwas hört.
app.get('/api/ports/next-free', requireAuth, asyncHandler(async (req, res) => {
  const raw = req.query.from == null || req.query.from === '' ? 8080 : req.query.from;
  const from = portsLib.validPort(String(raw).trim());
  if (!from) return res.status(400).json({ error: 'Port muss zwischen 1 und 65535 liegen' });
  const { used, dockerOk } = await _usedHostPorts();
  const r = await portsLib.nextFree(from, used);
  res.json({ from, port: r.port, skipped: r.skipped, skippedCount: r.skippedCount, docker: dockerOk });
}));

app.get(
  '/api/containers',
  requireAuth,
  asyncHandler(async (req, res) => {
    const containers = await docker.listContainers({ all: true });
    const loops = await _restartLoopInfo(containers);
    const guestHiddenSet = new Set(runtimeConfig.guestHidden || []);
    res.json(
      containers
        .map(mapContainer)
        .filter((c) => {
          const l = c.labels;
          if (String(l['hearth.self']).toLowerCase() === 'true') return false;
          if (String(l['hearth.hide']).toLowerCase() === 'true') return false;
          return true;
        })
        .map((c) => ({
          ...c,
          guestVisible: !guestHiddenSet.has(c.id) && !guestHiddenSet.has(c.name),
          restartLoop: loops[c.id] || null,
        }))
    );
  })
);

app.get(
  '/api/containers/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const data = await docker.getContainer(req.params.id).inspect();
    res.json(data);
  })
);

app.post(
  '/api/containers/:id/:action(start|stop|restart|pause|unpause)',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const c = docker.getContainer(req.params.id);
    await c[req.params.action]();
    res.json({ ok: true });
  })
);

app.delete(
  '/api/containers/:id',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const force = req.query.force === 'true';
    await docker.getContainer(req.params.id).remove({ force, v: false });
    res.json({ ok: true });
  })
);

// Container bearbeiten (stop → remove → neu erstellen mit neuen Einstellungen)
app.put(
  '/api/containers/:id',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const b = req.body || {};
    if (!b.image) { res.status(400); throw new Error('Image is required'); }
    // vor dem Stoppen prüfen, sonst bliebe der Container bei Fehleingabe aus
    const netMode = networksLib.networkMode(b.network);
    await _assertNetworkExists(netMode);

    const oldC = docker.getContainer(req.params.id);
    const info = await oldC.inspect();
    const wasRunning = info.State.Running;
    const originalName = info.Name.replace(/^\//, '');

    if (wasRunning) await oldC.stop().catch(() => {});

    // Port-Bindings aufbauen (mit automatischer Konflikt-Auflösung)
    const resolvedPorts = await resolvePortConflicts(b.ports, { exclude: info.Id });
    const portBindings = {}, exposedPorts = {};
    resolvedPorts.forEach((p) => {
      if (!p.container) return;
      const proto = (p.proto || 'tcp').toLowerCase();
      const key = `${p.container}/${proto}`;
      exposedPorts[key] = {};
      portBindings[key] = [{ HostPort: String(p.host || '') }];
    });

    const binds = (b.volumes || [])
      .filter((v) => v.host && v.container)
      .map((v) => `${v.host}:${v.container}${v.ro ? ':ro' : ''}`);

    const env = (b.env || []).filter((e) => e.key).map((e) => `${e.key}=${e.value ?? ''}`);

    const labels = {};
    (b.labels || []).forEach((l) => { if (l.key) labels[l.key] = String(l.value ?? ''); });

    const createOpts = {
      Image: b.image,
      // Falls back to the original name (not undefined) — otherwise a
      // blank name field would let Docker auto-assign a random one,
      // silently "losing" the container from the user's perspective.
      name: b.name || originalName,
      Hostname: b.hostname || undefined,
      Env: env,
      Labels: labels,
      ExposedPorts: exposedPorts,
      HostConfig: {
        PortBindings: portBindings,
        Binds: binds,
        RestartPolicy: { Name: b.restart || 'unless-stopped' },
        Privileged: !!b.privileged,
        NetworkMode: netMode,
      },
    };

    await _ownBindDirs(createOpts, info.HostConfig?.Binds || []);
    const newC = await safeRecreateContainer(oldC, originalName, createOpts, wasRunning);
    // Weitere Netze (über „Docker-Netze“ verbunden) gingen sonst verloren.
    await reconnectExtraNetworks(newC.id, info.NetworkSettings?.Networks, createOpts.HostConfig.NetworkMode,
      { oldPrimary: info.HostConfig?.NetworkMode, oldId: info.Id });
    const autoAssigned = resolvedPorts.filter(p => p._autoAssigned).map(p => ({ container: p.container, host: p.host }));
    res.json({ ok: true, id: newC.id, ...(autoAssigned.length ? { autoAssigned } : {}) });
  })
);

app.get(
  '/api/containers/:id/logs',
  requireAuth,
  asyncHandler(async (req, res) => {
    const c = docker.getContainer(req.params.id);
    const buf = await c.logs({
      stdout: true,
      stderr: true,
      tail: parseInt(req.query.tail || '200', 10),
      timestamps: false,
    });
    // Docker-Multiplex-Header (8 Byte) je Zeile entfernen
    const text = buf
      .toString('utf8')
      .replace(/[\u0000-\u0008\u000b-\u001f]/g, (m) => (m === '\n' ? m : ''));
    res.type('text/plain').send(text);
  })
);

/**
 * Container erstellen.
 * Erwartet im Body:
 *   image      (string, Pflicht)  z.B. "nginx:latest"
 *   name       (string)
 *   ports      [{ host, container, proto }]
 *   volumes    [{ host, container, ro }]
 *   env        [{ key, value }]
 *   restart    (string) no|always|unless-stopped|on-failure
 *   labels     [{ key, value }]
 *   pull       (bool)  Image vorher ziehen
 */
app.post(
  '/api/containers',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const b = req.body || {};
    if (!b.image) {
      res.status(400);
      throw new Error('Image ist erforderlich');
    }
    const netMode = networksLib.networkMode(b.network);
    await _assertNetworkExists(netMode);

    if (b.pull) {
      await pullImageTask(b.image);
    }

    // Port-Bindings aufbauen (mit automatischer Konflikt-Auflösung)
    const resolvedPorts = await resolvePortConflicts(b.ports);
    const portBindings = {};
    const exposedPorts = {};
    resolvedPorts.forEach((p) => {
      if (!p.container) return;
      const proto = (p.proto || 'tcp').toLowerCase();
      const key = `${p.container}/${proto}`;
      exposedPorts[key] = {};
      portBindings[key] = [{ HostPort: String(p.host || '') }];
    });

    const binds = (b.volumes || [])
      .filter((v) => v.host && v.container)
      .map((v) => `${v.host}:${v.container}${v.ro ? ':ro' : ''}`);

    const env = (b.env || [])
      .filter((e) => e.key)
      .map((e) => `${e.key}=${e.value ?? ''}`);

    const labels = {};
    (b.labels || []).forEach((l) => {
      if (l.key) labels[l.key] = String(l.value ?? '');
    });

    const createOpts = {
      Image: b.image,
      name: b.name || undefined,
      Env: env,
      Labels: labels,
      ExposedPorts: exposedPorts,
      HostConfig: {
        PortBindings: portBindings,
        Binds: binds,
        RestartPolicy: { Name: b.restart || 'unless-stopped' },
        // bridge, host, none, container:… oder ein eigenes Docker-Netz
        NetworkMode: netMode,
      },
    };

    await _ownBindDirs(createOpts);
    const container = await docker.createContainer(createOpts).catch((e) => { throw _dockerErr(e); });
    await container.start();

    // Auto-firewall: open host ports in UFW for the new container (best-effort).
    if (await fwAvailable()) {
      const publicPorts = (b.ports || []).filter(p => p.host && p.container);
      for (const p of publicPorts) {
        const proto = String(p.proto || 'tcp').toLowerCase().replace(/[^a-z]/g, '');
        const hostPort = String(p.host).replace(/[^0-9:]/g, '');
        const safeName = String(b.name || b.image).replace(/[^a-zA-Z0-9_.-]/g, '');
        if (hostPort) {
          await fwExec(`ufw allow ${hostPort}/${proto} comment "hearth: ${safeName}"`).catch(() => {});
        }
      }
    }

    const autoAssigned = resolvedPorts.filter(p => p._autoAssigned).map(p => ({ container: p.container, host: p.host }));
    res.json({ ok: true, id: container.id, ...(autoAssigned.length ? { autoAssigned } : {}) });
  })
);

// ---------------------------------------------------------------------------
// Images (Admin)
// ---------------------------------------------------------------------------
app.get(
  '/api/images',
  requireAuth,
  asyncHandler(async (req, res) => {
    // Image-IDs der internen Hearth-Container ermitteln und ausblenden
    const selfContainers = await docker.listContainers({ all: true }).catch(() => []);
    const systemImageIds = new Set(
      selfContainers
        .filter((c) => String((c.Labels || {})['hearth.self']).toLowerCase() === 'true')
        .map((c) => c.ImageID)
    );

    const images = await docker.listImages();
    res.json(
      images
        .filter((i) => !systemImageIds.has(i.Id))
        .map((i) => ({
          id: i.Id,
          tags: i.RepoTags || [],
          size: i.Size,
          created: i.Created,
        }))
    );
  })
);

// Verständliche Meldung, wenn ein Image nicht geladen werden konnte.
function _pullError(image, e) {
  const err = _dockerErr(e);
  // e.reason wäre bei 500 nur „server error“; der Grund steht in e.message.
  const msg = String(e?.json?.message || e?.message || err.message).replace(/^\(HTTP code \d+\)\s*[^-]*-\s*/, '').trim();
  let why = msg;
  if (/toomanyrequests|rate limit/i.test(msg)) why = 'Das Download-Limit der Registry ist erreicht. Versuch es später noch einmal.';
  else if (/unauthorized|denied|authentication required/i.test(msg) || [401, 403].includes(e?.statusCode)) why = 'Das Image gibt es nicht, oder es ist privat. Prüf den Namen.';
  else if (/manifest unknown|not found/i.test(msg)) why = 'Dieses Image oder diesen Tag gibt es nicht. Prüf den Namen.';
  err.message = `${image} ließ sich nicht laden: ${why}`;
  console.error(`[pull] ${image}: ${msg}`);
  return err;
}

// onProgress(percent) — summed over all layers that report a size.
function pullImage(image, onProgress = null) {
  return new Promise((resolve, fail) => {
    const reject = (e) => fail(_pullError(image, e));
    docker.pull(image, (err, stream) => {
      if (err) return reject(err);
      const layers = {};
      let failed = null;
      docker.modem.followProgress(
        stream,
        (doneErr) => (doneErr || failed ? reject(doneErr || failed) : resolve()),
        (ev) => {
          // Fehler mitten im Download stehen nur im Datenstrom, der Status bleibt 200.
          if (ev?.error) failed = new Error(ev.errorDetail?.message || String(ev.error));
          if (!onProgress || !ev || !ev.id) return;
          const d = ev.progressDetail || {};
          if (d.total) layers[ev.id] = { current: d.current || 0, total: d.total };
          else if (/complete|already exists/i.test(ev.status || '') && layers[ev.id]) layers[ev.id].current = layers[ev.id].total;
          const all = Object.values(layers);
          const total = all.reduce((n, l) => n + l.total, 0);
          if (total) onProgress((100 * all.reduce((n, l) => n + Math.min(l.current, l.total), 0)) / total);
        }
      );
    });
  });
}

// Pull as a task in the task list.
function pullImageTask(image, meta = {}) {
  return runTask({ kind: 'image-pull', subject: image, steps: ['pull'], meta },
    (h) => pullImage(image, (pct) => h.progress(pct)));
}

app.post(
  '/api/images/pull',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { image } = req.body || {};
    if (!image) {
      res.status(400);
      throw new Error('Image-Name erforderlich');
    }
    await pullImageTask(image);
    res.json({ ok: true });
  })
);

app.delete(
  '/api/images/:id',
  requireAdmin,
  asyncHandler(async (req, res) => {
    await docker.getImage(req.params.id).remove({ force: req.query.force === 'true' });
    res.json({ ok: true });
  })
);

// Images prune (dangling <none>:<none> images)
app.post('/api/images/prune', requireAdmin, asyncHandler(async (req, res) => {
  const result = await docker.pruneImages({ filters: JSON.stringify({ dangling: ['true'] }) });
  res.json({ ok: true, deleted: result.ImagesDeleted?.length || 0, freed: result.SpaceReclaimed || 0 });
}));

// ---------------------------------------------------------------------------
// Docker-Netze – lesen für alle, ändern nur Admins
// ---------------------------------------------------------------------------

// Docker-Fehler mit lesbarer Meldung und passendem Status weiterreichen.
function _dockerErr(e) {
  const msg = e?.json?.message || e?.reason || e?.message || 'Docker-Fehler';
  const err = new Error(msg.replace(/^\(HTTP code \d+\)\s*[^-]*-\s*/, ''));
  err.statusCode = e?.statusCode && e.statusCode < 500 ? e.statusCode : (e?.statusCode === 500 ? 400 : 500);
  return err;
}

// Eigenes Netz als Netzwerk-Modus: vorher prüfen, ob es das gibt – sonst
// legt Docker den Container an und scheitert erst beim Start.
async function _assertNetworkExists(mode) {
  if (['bridge', 'host', 'none', 'default'].includes(mode) || mode.startsWith('container:')) return;
  const ok = await docker.getNetwork(mode).inspect().then(() => true, (e) => (e?.statusCode === 404 ? false : true));
  if (!ok) { const e = new Error(`Das Netz „${mode}“ gibt es nicht. Leg es unter Netzwerk › Docker-Netze an oder wähl ein anderes.`); e.statusCode = 400; throw e; }
}

async function _networkModels(withContainers) {
  const [list, containers] = await Promise.all([
    docker.listNetworks(),
    docker.listContainers({ all: true }).catch(() => []),
  ]);
  // listNetworks liefert die Container nicht mit; inspect je Netz schon.
  const full = await Promise.all(list.map((n) => docker.getNetwork(n.Id).inspect().catch(() => n)));
  const models = full.map((n) => networksLib.toModel(n, containers))
    .sort((a, b) => (a.origin.kind === 'system') - (b.origin.kind === 'system') || a.name.localeCompare(b.name));
  return withContainers ? { models, containers } : models;
}

async function _findNetwork(idOrName) {
  const all = await _networkModels();
  return { all, net: all.find((n) => n.id === idOrName || n.name === idOrName) || null };
}

app.get('/api/networks', requireAuth, asyncHandler(async (req, res) => {
  // ?brief=1: nur Name, Art, Subnetz, Herkunft (Auswahl im Container-Dialog)
  if (req.query.brief === '1') {
    const list = await docker.listNetworks();
    const networks = list.map((n) => networksLib.toModel({ ...n, Containers: {} }))
      .map(({ id, name, driver, internal, origin, subnets, canConnect }) => ({ id, name, driver, internal, origin, subnets, canConnect }))
      .sort((a, b) => a.name.localeCompare(b.name));
    return res.json({ networks });
  }
  const { models, containers } = await _networkModels(true);
  const out = { networks: models };
  // Nur für Admins: Netzwerkkarten (Macvlan) und Container, die sich
  // verbinden lassen (nicht Hearth selbst, nicht host/none/container:).
  if (req.session.role === 'admin') {
    out.interfaces = networksLib.hostInterfaces(os.networkInterfaces());
    out.candidates = networksLib.candidates(containers);
  }
  res.json(out);
}));

app.post('/api/networks', requireAdmin, asyncHandler(async (req, res) => {
  const existing = await _networkModels();
  const opts = networksLib.planCreate(req.body, { existing, ifaces: networksLib.hostInterfaces(os.networkInterfaces()) });
  const created = await docker.createNetwork(opts).catch((e) => { throw _dockerErr(e); });
  res.json({ ok: true, id: created.id, name: opts.Name });
}));

app.delete('/api/networks/:id', requireAdmin, asyncHandler(async (req, res) => {
  const { net } = await _findNetwork(req.params.id);
  networksLib.assertDeletable(net);
  await docker.getNetwork(net.id).remove().catch((e) => { throw _dockerErr(e); });
  res.json({ ok: true });
}));

// Aufräumen: ?dry=1 liefert nur die Liste. Gelöscht wird nur, was Hearth
// selbst als unbenutzt sieht (keine System-Netze), nicht docker network prune.
app.post('/api/networks/prune', requireAdmin, asyncHandler(async (req, res) => {
  const list = networksLib.unused(await _networkModels());
  if (req.query.dry === '1') return res.json({ networks: list.map((n) => ({ id: n.id, name: n.name, origin: n.origin })) });
  const removed = [];
  const failed = [];
  for (const n of list) {
    try { await docker.getNetwork(n.id).remove(); removed.push(n.name); }
    catch (e) { failed.push({ name: n.name, error: _dockerErr(e).message }); }
  }
  res.json({ ok: true, removed, failed });
}));

app.post('/api/networks/:id/connect', requireAdmin, asyncHandler(async (req, res) => {
  const { net } = await _findNetwork(req.params.id);
  const ref = String(req.body?.container || '');
  const ins = ref ? await docker.getContainer(ref).inspect().catch(() => null) : null;
  if (ins) ins.name = (ins.Name || '').replace(/^\//, '');
  const ep = networksLib.planConnect(net, ins, req.body);
  await docker.getNetwork(net.id).connect({ Container: ins.Id, EndpointConfig: ep }).catch((e) => { throw _dockerErr(e); });
  res.json({ ok: true });
}));

app.post('/api/networks/:id/disconnect', requireAdmin, asyncHandler(async (req, res) => {
  const { net } = await _findNetwork(req.params.id);
  const m = networksLib.assertDisconnectable(net, String(req.body?.container || ''));
  await docker.getNetwork(net.id).disconnect({ Container: m.id, Force: false }).catch((e) => { throw _dockerErr(e); });
  res.json({ ok: true });
}));

// ---------------------------------------------------------------------------
// Dateimanager (Admin) – eingesperrt in FILES_ROOT
// ---------------------------------------------------------------------------
// Hearths eigene Dateien (Config mit Tokens, Push-Schlüssel …) bleiben bei root.
const _HEARTH_FILE_DIRS = [path.dirname(CONFIG_PATH), path.join('/host', DATA_DIR)];
const _fileOwner = fileOwnerLib.create({
  owner: () => fileOwnerLib.parseOwner(runtimeConfig.fileOwner) || fileOwnerLib.DEFAULT,
  extraSystem: () => [_dockerRoot],
  isProtected: (p) => _HEARTH_FILE_DIRS.includes(path.dirname(p)) && /^\.?hearth[.-]/i.test(path.basename(p)),
  log: (m) => console.log(`[files] ${m}`),
  // Nur für Tests: mitschreiben statt ändern (chown braucht root)
  ...(process.env.HEARTH_CHOWN_LOG ? {
    chown: async (p, uid, gid) => fs.appendFileSync(process.env.HEARTH_CHOWN_LOG, JSON.stringify({ path: p, uid, gid }) + '\n'),
  } : {}),
});

// Der Docker-Ordner kann auf einem Datenlaufwerk liegen (data-root). Er zählt
// als Systemordner. Einmal gelesen, er ändert sich nur mit einem Docker-Neustart.
let _dockerRoot = null;
async function _loadDockerRoot() {
  if (_dockerRoot) return _dockerRoot;
  try { _dockerRoot = (await docker.info()).DockerRootDir || null; } catch (_) { /* ohne Docker */ }
  return _dockerRoot;
}

app.get(
  '/api/files',
  requireAuth,
  asyncHandler(async (req, res) => {
    const dir = safeResolve(req.query.path || '/');
    // Return the canonical relative path so the frontend always shows the real location,
    // even when the input was dirty (e.g. "../" resolves to the root).
    const relPath = '/' + path.relative(FILES_ROOT, dir).replace(/\\/g, '/');
    const cleanPath = relPath === '/.' ? '/' : relPath;

    const entries = await fsp.readdir(dir, { withFileTypes: true });
    const items = await Promise.all(
      entries.map(async (e) => {
        let size = 0;
        let mtime = null;
        let uid = null;
        let gid = null;
        try {
          const st = await fsp.stat(path.join(dir, e.name));
          size = st.size;
          mtime = st.mtimeMs;
          uid = st.uid;
          gid = st.gid;
        } catch (_) {}
        return {
          name: e.name,
          isDir: e.isDirectory(),
          size,
          mtime,
          uid,
          gid,
        };
      })
    );
    items.sort((a, b) =>
      a.isDir === b.isDir ? a.name.localeCompare(b.name) : a.isDir ? -1 : 1
    );
    res.json({ path: cleanPath, items, owner: fileOwnerLib.parseOwner(runtimeConfig.fileOwner) || fileOwnerLib.DEFAULT });
  })
);

// Ordner oder mehrere Einträge als tar.gz. "./name" statt "name": ein Name, der
// mit "-" beginnt, würde sonst als tar-Option gelesen.
function streamTarGz(res, cwd, names, filename) {
  const ascii = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  res.setHeader('Content-Type', 'application/gzip');
  res.setHeader('Content-Disposition', `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())}`);
  const tar = spawn('tar', ['czf', '-', '-C', cwd, ...names.map((n) => './' + n)]);
  tar.stdout.pipe(res);
  tar.stderr.on('data', () => {});
  tar.on('error', () => { if (!res.headersSent) res.status(500).end(); else res.end(); });
}

// ?path=… einmal: Datei direkt, Ordner als tar.gz. Mehrmals (Auswahl im
// Dateimanager): alle Einträge zusammen als tar.gz; sie müssen im selben
// Ordner liegen.
app.get(
  '/api/files/download',
  requireAuth,
  asyncHandler(async (req, res) => {
    const raw = [].concat(req.query.path || []).filter((p) => typeof p === 'string');
    if (!raw.length) {
      throw Object.assign(new Error('Pfad fehlt'), { statusCode: 400 });
    }
    const fulls = [...new Set(raw.map((p) => safeResolve(p)))];
    if (fulls.length === 1) {
      const full = fulls[0];
      const st = await fsp.stat(full);
      if (!st.isDirectory()) return res.download(full, path.basename(full));
      const name = path.basename(full) || 'archive';
      return streamTarGz(res, path.dirname(full), [name], `${name}.tar.gz`);
    }
    const parent = path.dirname(fulls[0]);
    if (fulls.some((f) => path.dirname(f) !== parent)) {
      throw Object.assign(new Error('Alle Einträge müssen im selben Ordner liegen'), { statusCode: 400 });
    }
    await Promise.all(fulls.map((f) => fsp.stat(f)));
    streamTarGz(res, parent, fulls.map((f) => path.basename(f)), `${path.basename(parent) || 'dateien'}-auswahl.tar.gz`);
  })
);

// Read text file content (max 5 MB)
app.get(
  '/api/files/content',
  requireAuth,
  asyncHandler(async (req, res) => {
    const full = safeResolve(req.query.path);
    const st = await fsp.stat(full);
    if (st.isDirectory()) { res.status(400); throw new Error('Ordner haben keinen Textinhalt'); }
    if (st.size > 5 * 1024 * 1024) { res.status(400); throw new Error('Datei zu groß für den Editor (max 5 MB)'); }
    const content = await fsp.readFile(full, 'utf8');
    res.type('text/plain; charset=utf-8').send(content);
  })
);

// Write text file content
app.put(
  '/api/files/content',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const full = safeResolve(req.body.path);
    const st = await fsp.stat(full).catch(() => null);
    if (st && st.isDirectory()) { res.status(400); throw new Error('Ordner können nicht beschrieben werden'); }
    await fsp.writeFile(full, req.body.content ?? '', 'utf8');
    if (!st) { await _loadDockerRoot(); await _fileOwner.file(full); }
    res.json({ ok: true });
  })
);

const upload = multer({ dest: os.tmpdir(), limits: { fileSize: 1024 * 1024 * 1024 } });
app.post(
  '/api/files/upload',
  requireAdmin,
  upload.array('files'),
  asyncHandler(async (req, res) => {
    const destDir = safeResolve(req.body.path || '/');
    await _loadDockerRoot();
    for (const f of req.files || []) {
      let target;
      try {
        target = safeResolve(path.relative(FILES_ROOT, path.join(destDir, f.originalname)));
      } catch (_) {
        await fsp.unlink(f.path).catch(() => {});
        continue;
      }
      const before = await fsp.lstat(target).catch(() => null);
      await fsp.rename(f.path, target).catch(async () => {
        // rename schlägt über Gerätegrenzen fehl -> kopieren
        await fsp.copyFile(f.path, target);
        await fsp.unlink(f.path).catch(() => {});
      });
      await _fileOwner.file(target, before);
    }
    res.json({ ok: true, count: (req.files || []).length });
  })
);

app.post(
  '/api/files/mkdir',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const target = safeResolve(path.join(req.body.path || '/', req.body.name || ''));
    await _loadDockerRoot();
    await _fileOwner.mkdir(target);
    res.json({ ok: true });
  })
);

// Besitzer auf den eingestellten setzen, auf Wunsch mit allem darin. Mit Inhalt
// läuft es als Aufgabe, weil große Ordner dauern.
app.post(
  '/api/files/owner',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const paths = Array.isArray(req.body?.paths) ? req.body.paths.filter((p) => typeof p === 'string' && p) : [];
    if (!paths.length) throw Object.assign(new Error('Pfad fehlt'), { statusCode: 400 });
    const recursive = req.body.recursive === true;
    await _loadDockerRoot();
    const fulls = paths.map((p) => safeResolve(p));
    for (const f of fulls) {
      const why = _fileOwner.refuse(f, FILES_ROOT);
      if (why === 'system') throw Object.assign(new Error(`${path.basename(f)} gehört zum System. Der Besitzer bleibt, wie er ist.`), { statusCode: 403 });
      if (why === 'base') throw Object.assign(new Error('Das ist ein Sammelordner. Wähle darin die Ordner aus, die du ändern willst.'), { statusCode: 403 });
      await fsp.lstat(f).catch(() => { throw Object.assign(new Error(`${path.basename(f)} gibt es nicht mehr.`), { statusCode: 404 }); });
    }
    const to = fileOwnerLib.label(fileOwnerLib.parseOwner(runtimeConfig.fileOwner) || fileOwnerLib.DEFAULT);
    const run = async (onProgress) => {
      const sum = { changed: 0, failed: 0, skipped: 0, error: '' };
      for (const f of fulls) {
        const r = await _fileOwner.change(f, { recursive, onProgress: (x) => onProgress?.(sum.changed + x.changed) });
        sum.changed += r.changed; sum.failed += r.failed; sum.skipped += r.skipped; sum.error = sum.error || r.error;
      }
      console.log(`[files] ${req.session?.user || '?'}: Besitzer ${to} für ${fulls.join(', ')}${recursive ? ' mit Inhalt' : ''}: ${sum.changed} geändert, ${sum.failed} fehlgeschlagen`);
      if (sum.failed) {
        throw Object.assign(new Error(['ENOTSUP', 'EOPNOTSUPP', 'EINVAL', 'ENOSYS', 'EPERM'].includes(sum.error)
          ? `Bei ${sum.failed} Einträgen ließ sich der Besitzer nicht setzen (${sum.error}). Laufwerke mit NTFS, exFAT oder SMB speichern keinen Besitzer.`
          : `Bei ${sum.failed} Einträgen ließ sich der Besitzer nicht setzen (${sum.error}).`), { statusCode: 409 });
      }
      return sum;
    };
    if (!recursive) {
      const sum = await run();
      return res.json({ ok: true, changed: sum.changed });
    }
    const subject = fulls.length === 1 ? path.basename(fulls[0]) : `${path.basename(fulls[0])} +${fulls.length - 1}`;
    let taskId = null;
    runTask({ kind: 'files-owner', subject, steps: ['filesOwner'], meta: { owner: to } }, async (h) => {
      taskId = h.id;
      let last = 0;
      const sum = await run((n) => { if (Date.now() - last > 1000) { last = Date.now(); h.step('filesOwner', String(n)); } });
      return { taskDetail: `${to} · ${sum.changed}` };
    }).catch(() => { /* steht in der Aufgabe */ });
    res.json({ ok: true, taskId });
  })
);

app.post(
  '/api/files/rename',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const from = safeResolve(req.body.from);
    const to = safeResolve(req.body.to);
    await fsp.rename(from, to);
    res.json({ ok: true });
  })
);

app.delete(
  '/api/files',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const target = safeResolve(req.query.path);
    if (target === FILES_ROOT) {
      res.status(400);
      throw new Error('Wurzelverzeichnis kann nicht gelöscht werden');
    }
    await fsp.rm(target, { recursive: true, force: true });
    res.json({ ok: true });
  })
);

app.post(
  '/api/files/copy',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const from = safeResolve(req.body.from);
    const toDir = safeResolve(req.body.toDir || '/');
    const name = req.body.name || path.basename(from);
    const target = safeResolve(path.relative(FILES_ROOT, path.join(toDir, name)));
    if (target === from) {
      res.status(400);
      throw new Error('Quelle und Ziel sind identisch');
    }
    await _loadDockerRoot();
    await _fileOwner.copy(from, target);
    res.json({ ok: true });
  })
);

app.get(
  '/api/files/volumes',
  requireAuth,
  asyncHandler(async (req, res) => {
    // Echte Laufwerke statt Ordner der obersten Ebene (siehe lib/mounts.js).
    // HEARTH_MOUNTINFO nur für Tests.
    let info = '';
    try {
      info = await fsp.readFile(process.env.HEARTH_MOUNTINFO || '/proc/self/mountinfo', 'utf8');
    } catch (_) {}
    const drives = mountsLib.drivesUnder(mountsLib.parseMountinfo(info), FILES_ROOT);
    const volumes = await Promise.all(drives.map(async (d) => {
      const s = await _statfsQuick(d.mount);
      return {
        name: d.name,
        path: d.path,
        root: d.root,
        fstype: d.fstype,
        used: s ? s.used : 0,
        total: s ? s.total : 0,
      };
    }));
    res.json({ volumes, filesRoot: FILES_ROOT });
  })
);

// statfs mit Zeitlimit: ein hängender Netzwerk-Mount (NFS, SMB) soll die
// Seitenleiste nicht blockieren. Liefert { total, used } in Byte oder null.
function _statfsQuick(p, ms = 2000) {
  if (typeof fsp.statfs !== 'function') return Promise.resolve(null);
  let timer;
  return Promise.race([
    fsp.statfs(p).then((s) => ({
      total: s.blocks * s.bsize,
      used: (s.blocks - s.bfree) * s.bsize,
    })).catch(() => null),
    new Promise((resolve) => { timer = setTimeout(() => resolve(null), ms); }),
  ]).finally(() => clearTimeout(timer));
}

// ---------------------------------------------------------------------------
// Statisches Frontend
// ---------------------------------------------------------------------------
// Prefer the live git-repo mount (/app/repo/public) so static file changes
// take effect immediately after git reset --hard, without a Docker rebuild.
// Falls back to the baked /app/public if no repo mount is present.
const _REPO_PUBLIC = path.join('/app/repo', 'public');
const _STATIC_DIR  = fs.existsSync(path.join(_REPO_PUBLIC, 'index.html'))
  ? _REPO_PUBLIC
  : path.join(__dirname, 'public');
console.log('[STATIC] Serving from:', _STATIC_DIR);

// Inject ?v=VERSION into all JS/CSS references in HTML pages so CDN caches
// are automatically busted on every version bump.
const _VER_RE = /(src|href)="(\/(?:js|css)\/[^"]+\.(?:js|css))"/g;
// Mit Commit, nicht nur Version: Updates kommen auch ohne neue Versionsnummer, und Browser oder
// Cloudflare lieferten sonst unter derselben Adresse weiter das alte admin.js.
const ASSET_VERSION = [VERSION, selfUpdateLib.short(RUNNING_SHA)].filter(Boolean).join('-');
function injectVersion(html) {
  return html.replace(_VER_RE, (_, attr, url) => `${attr}="${url}?v=${ASSET_VERSION}"`);
}
// Replace <link href="/custom.css"> with an inline <style> carrying the active
// theme CSS so page reloads always show the correct theme — even behind a CDN.
function _injectTheme(html) {
  const css = _themeCss();
  return html.replace(
    /<link\s+rel="stylesheet"\s+href="\/custom\.css"[^>]*>/,
    `<style id="custom-theme">${css}</style>`
  );
}
function _serveHtml(html, res) {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.send(_injectTheme(injectVersion(html)));
}
for (const page of ['index.html', 'login.html', 'setup.html']) {
  app.get('/' + page.replace('index.html', ''), (req, res, next) => {
    const file = path.join(_STATIC_DIR, page);
    fs.readFile(file, 'utf8', (err, html) => { if (err) return next(); _serveHtml(html, res); });
  });
}
// admin.html is deliberately NOT in the loop above, and is excluded from the
// express.static mount below — it must never be served without checking the
// session first. A direct /admin.html request is redirected through the
// guarded /admin route (further down), the only place that actually sends it.
app.get('/admin.html', (req, res) => res.redirect('/admin'));

// Logo „Terminal im Kamin“: alle App-Icons liegen unter /icons/. Browser und
// alte Lesezeichen fragen trotzdem /favicon.ico bzw. /favicon.svg an.
app.get('/favicon.ico', (req, res) => res.redirect(301, '/icons/favicon.ico'));
app.get('/favicon.svg', (req, res) => res.redirect(301, '/icons/favicon.svg'));

app.use(express.static(_STATIC_DIR));

// ---------------------------------------------------------------------------
// VPN (WireGuard via hearth-vpn container)
// ---------------------------------------------------------------------------
async function vpnAvailable() {
  try { await docker.getContainer(VPN_CONTAINER).inspect(); return true; } catch (_) { return false; }
}

async function vpnExec(cmd) {
  const c = docker.getContainer(VPN_CONTAINER);
  const exec = await c.exec({ Cmd: ['sh', '-c', cmd], AttachStdout: true, AttachStderr: true });
  const stream = await exec.start({});
  const chunks = [];
  const demuxed = new PassThrough();
  demuxed.on('data', (d) => chunks.push(d));
  c.modem.demuxStream(stream, demuxed, demuxed);
  return new Promise((resolve, reject) => {
    stream.on('end', () => resolve(Buffer.concat(chunks).toString('utf8').trim()));
    stream.on('error', reject);
  });
}

// Recreates hearth-vpn with one or more Env values overridden (e.g. a new
// SERVERPORT) and/or a new published port — Docker doesn't allow changing
// port bindings or env on a running container, so this is unavoidable for a
// port change. Everything else (image, volumes, capabilities, sysctls,
// labels, restart policy, network) is carried over from the current
// container's own inspect data rather than hardcoded, so it stays correct
// even if someone customized their docker-compose.yml.
async function recreateVpnContainer(envOverrides, newPort) {
  const byName = docker.getContainer(VPN_CONTAINER);
  const info = await byName.inspect();
  // safeRecreateContainer renames this container mid-flight, then later
  // removes it by re-dialing whatever identifier we handed it — dockerode
  // Container objects don't re-resolve after a rename, they just keep using
  // the exact string they were constructed with. Passing the NAME here
  // would mean that final "remove the old one" call re-resolves "hearth-vpn"
  // AFTER the new container has already claimed that name, deleting the
  // wrong (brand new) container instead. Resolve to the immutable container
  // ID first so the reference stays correct across the rename.
  const c = docker.getContainer(info.Id);
  const wasRunning = info.State.Running;
  const cc = info.Config;
  const hc = info.HostConfig;

  const env = (cc.Env || []).map((e) => {
    const key = e.split('=')[0];
    return Object.prototype.hasOwnProperty.call(envOverrides, key) ? `${key}=${envOverrides[key]}` : e;
  });

  const mounts = (info.Mounts || []).map((m) => ({
    Type: m.Type,
    Source: m.Type === 'volume' ? m.Name : m.Source,
    Target: m.Destination,
    ReadOnly: !m.RW,
  }));

  // docker inspect reports capabilities as "CAP_NET_ADMIN"; container
  // creation expects them without that prefix (as with `--cap-add`).
  const capAdd = (hc.CapAdd || []).map((cap) => cap.replace(/^CAP_/, ''));

  const portKey = `${newPort}/udp`;

  // Must stop the old container before creating the new one — renaming
  // alone doesn't release its port binding, so if the port ISN'T changing
  // (peer add/rename/delete, or a host-only settings change), the new
  // container's start() fails with "port is already allocated" against the
  // still-running old one. Only matters to notice when the port stays the
  // same, which is why the port-change-only path this was first written
  // against never hit it.
  if (wasRunning) await c.stop().catch(() => {});

  const newC = await safeRecreateContainer(c, VPN_CONTAINER, {
    Image: cc.Image,
    name: VPN_CONTAINER,
    Env: env,
    Labels: cc.Labels || {},
    ExposedPorts: { [portKey]: {} },
    HostConfig: {
      Mounts: mounts,
      PortBindings: { [portKey]: [{ HostPort: String(newPort) }] },
      RestartPolicy: hc.RestartPolicy || { Name: 'unless-stopped' },
      CapAdd: capAdd,
      Sysctls: hc.Sysctls || {},
      NetworkMode: hc.NetworkMode || 'bridge',
    },
  }, wasRunning);

  // The recreated container needs a few seconds for its own entrypoint
  // (package install checks, wg-quick up) before `wg`/`sh` are usable —
  // poll instead of guessing a fixed delay.
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    try { await vpnExec('wg show >/dev/null 2>&1'); return newC; } catch (_) { /* not ready yet */ }
    await new Promise((r) => setTimeout(r, 1000));
  }
  return newC;
}

app.get('/api/vpn/status', requireAuth, asyncHandler(async (req, res) => {
  if (!await vpnAvailable()) return res.json({ available: false });
  try {
    const info = await docker.getContainer(VPN_CONTAINER).inspect();
    const running = info.State.Running;
    const wgStatus = running ? await vpnExec('wg show 2>/dev/null') : '';

    // Client directories (linuxserver/wireguard: "peer1", … or "peer_<name>")
    // with their VPN address and public key, matched against `wg show all dump`
    // for the last handshake and traffic. Peers wg knows without a directory
    // (configured by hand) are listed under the start of their public key.
    const [peerInfo, wgDump] = running
      ? await Promise.all([vpnExec(vpnLib.VPN_PEER_INFO_CMD), vpnExec('wg show all dump 2>/dev/null')])
      : ['', ''];
    const peers = _vpnPeersOut(vpnLib.parseVpnPeers(peerInfo, wgDump));

    const env = info.Config?.Env || [];
    const envVal = (key, fallback) => env.find(e => e.startsWith(`${key}=`))?.slice(key.length + 1) || fallback;
    const port = parseInt(envVal('SERVERPORT', '51820'), 10);
    const host = runtimeConfig.vpnHost || (envVal('SERVERURL', 'auto') !== 'auto' ? envVal('SERVERURL', 'auto') : null);

    res.json({ available: true, running, status: wgStatus, peers, port, host });
  } catch (e) {
    res.json({ available: true, running: false, error: e.message, peers: [] });
  }
}));

// VPN tab settings: server address (used for newly created peers, no
// restart needed) and port (needs a hearth-vpn recreation, since Docker
// can't change a running container's published port). Either change also
// rewrites existing peers' Endpoint line so a fresh QR-scan/download shows
// the right values — devices that already imported the old config still
// need to be re-added manually, there's no way around that for a real
// network-level change.
// The linuxserver/wireguard entrypoint regenerates wg_confs/wg0.conf from
// scratch — keeping only whatever's listed in $PEERS — every time it starts
// and ANY of SERVERURL/SERVERPORT/PEERDNS/PEERS/INTERNAL_SUBNET/ALLOWEDIPS
// changed since the last boot (tracked in /config/.donoteditthisfile). A
// peer added by hand-editing wg0.conf (the previous approach here) is
// invisible to that comparison and silently disappears the next time ANY of
// those variables changes for an unrelated reason — including SERVERURL
// re-resolving to a different IP on every boot when it's "auto" and the
// host's public IP has simply changed. Routing every add/rename/delete
// through $PEERS instead keeps peers tracked by the mechanism that survives
// restarts, at the cost of a brief reconnect on every change (same as a
// port change) instead of none.
function expandPeersEnv(peersEnv) {
  const val = String(peersEnv || '').trim();
  if (!val) return [];
  if (/^\d+$/.test(val)) return Array.from({ length: parseInt(val, 10) }, (_, i) => String(i + 1));
  return val.split(',').map((s) => s.trim()).filter(Boolean);
}
function peerTokenToDir(token) {
  return /^\d+$/.test(token) ? `peer${token}` : `peer_${token}`;
}
async function applyVpnPeersEnv(tokens, extraEnvOverrides = {}) {
  const info = await docker.getContainer(VPN_CONTAINER).inspect();
  const env = info.Config?.Env || [];
  const currentPort = parseInt(env.find(e => e.startsWith('SERVERPORT='))?.slice('SERVERPORT='.length), 10) || 51820;
  await recreateVpnContainer({ PEERS: tokens.join(','), ...extraEnvOverrides }, currentPort);
}

app.post('/api/vpn/settings', requireAdmin, asyncHandler(async (req, res) => {
  const newHost = String(req.body?.host || '').trim();
  const newPort = parseInt(req.body?.port, 10);
  if (!newHost) return res.status(400).json({ error: 'Server-Adresse darf nicht leer sein' });
  if (!Number.isInteger(newPort) || newPort < 1 || newPort > 65535) {
    return res.status(400).json({ error: 'Ungültiger Port' });
  }
  if (!await vpnAvailable()) return res.status(400).json({ error: 'VPN-Container nicht verfügbar' });

  // Optional: create the host's A record at Cloudflare as DNS only. A
  // Cloudflare error does not stop saving the address.
  let dns = null;
  if (req.body?.cfRecord && !netChecks.isIp(newHost)) {
    try { dns = { ok: true, ...(await cfEnsureHostRecord(newHost, 'A', 'vpn')) }; }
    catch (e) { dns = { ok: false, error: e.message }; }
  }

  const info = await docker.getContainer(VPN_CONTAINER).inspect();
  const env = info.Config?.Env || [];
  const envVal = (key, fallback) => env.find(e => e.startsWith(`${key}=`))?.slice(key.length + 1) || fallback;
  const currentPort = parseInt(envVal('SERVERPORT', '51820'), 10);
  const portChanged = newPort !== currentPort;

  // SERVERURL is also one of the tracked variables, so setting an explicit
  // host (instead of leaving "auto") causes the same brief reconnect as a
  // port change, even when the port itself doesn't change.
  await recreateVpnContainer({ SERVERPORT: newPort, SERVERURL: newHost }, newPort);
  await _vpnRewriteNames();

  if (portChanged) {
    await fwExec(`echo y | ufw delete allow ${currentPort}/udp`).catch(() => {});
    await fwExec(`ufw allow ${newPort}/udp comment hearth-vpn-port`).catch(() => {});
  }

  saveConfig({ vpnHost: newHost });
  res.json({ ok: true, host: newHost, port: newPort, dns });
}));

// ── VPN clients (M5) ──────────────────────────────────────────────────────
// A client's directory in /config (peer_<token>) is tied to $PEERS and its
// key files. The name people see lives in vpnClients[dir] (with the date it
// was created), so renaming never recreates the container.
const _vpnNameErrors = {
  empty: 'Gib einen Namen ein.',
  long: 'Höchstens 32 Zeichen.',
  chars: 'Nur a–z, 0–9 und -, am Anfang ein Buchstabe oder eine Ziffer.',
};

function _vpnDirOrThrow(raw) {
  const dir = String(raw || '');
  if (!vpnLib.DIR_RE.test(dir)) throw _httpError('Client nicht gefunden', 404);
  return dir;
}

async function _vpnDirs() {
  const out = await vpnExec('for d in /config/peer*; do [ -d "$d" ] && basename "$d"; done');
  return out.split('\n').map((s) => s.trim()).filter((d) => vpnLib.DIR_RE.test(d));
}

function _vpnClients() { return runtimeConfig.vpnClients || {}; }

function _saveVpnClient(dir, patch) {
  _vpnStaleCache = null;
  const all = { ..._vpnClients() };
  if (patch === null) delete all[dir];
  else all[dir] = { ...(all[dir] || {}), ...patch };
  saveConfig({ vpnClients: all });
}

// Writes the name into the container: a comment in wg0.conf and a small
// file next to the keys. Neither touches the running interface.
async function _vpnWriteName(dir, name) {
  const conf = await vpnExec('cat /config/wg_confs/wg0.conf 2>/dev/null').catch(() => '');
  if (conf) {
    const next = vpnLib.setPeerComment(conf, dir, name);
    if (next !== conf) {
      const b64 = Buffer.from(next).toString('base64');
      await vpnExec(`echo '${b64}' | base64 -d > /config/wg_confs/wg0.conf.hearth && mv /config/wg_confs/wg0.conf.hearth /config/wg_confs/wg0.conf`).catch(() => {});
    }
  }
  await vpnExec(`printf '%s\\n' '${name}' > "/config/${dir}/hearth-name" && chown --reference="/config/${dir}/${dir}.conf" "/config/${dir}/hearth-name" 2>/dev/null; true`).catch(() => {});
}

// The image writes wg0.conf from scratch when the container is recreated;
// put the names back in afterwards.
async function _vpnRewriteNames() {
  for (const [dir, c] of Object.entries(_vpnClients())) {
    if (c?.name && vpnLib.DIR_RE.test(dir)) await _vpnWriteName(dir, c.name).catch(() => {});
  }
}

// Add a new VPN client by appending its token to $PEERS and recreating the
// container — the entrypoint generates its keys/conf itself (since no
// privatekey-<dir> exists yet for a new name) using the same layout the
// QR/conf routes already expect: /config/<dirName>/<dirName>.conf. The
// image only accepts letters and digits there, so "handy-lukas" becomes the
// token "handylukas"; the name itself is kept in vpnClients.
app.post('/api/vpn/peers', requireAdmin, asyncHandler(async (req, res) => {
  const n = vpnLib.normalizeClientName(req.body?.name);
  if (n.error) return res.status(400).json({ error: _vpnNameErrors[n.error] });

  if (!await vpnAvailable()) return res.status(400).json({ error: 'VPN-Container nicht verfügbar' });
  const info = await docker.getContainer(VPN_CONTAINER).inspect();
  if (!info.State.Running) return res.status(400).json({ error: 'VPN-Container läuft nicht' });

  const dirs = await _vpnDirs();
  if (vpnLib.nameTaken(n.name, dirs, _vpnClients())) return res.status(409).json({ error: `Den Namen „${n.name}“ hat schon ein anderer Client.` });
  const token = vpnLib.peerToken(n.name, dirs);
  const dirName = peerTokenToDir(token);

  const env = info.Config?.Env || [];
  const envVal = (key, fallback) => env.find(e => e.startsWith(`${key}=`))?.slice(key.length + 1) || fallback;
  const tokens = expandPeersEnv(envVal('PEERS', '0'));
  tokens.push(token);

  _saveVpnClient(dirName, { name: n.name, createdAt: new Date().toISOString() });
  const extraOverrides = {};
  if (runtimeConfig.vpnHost) extraOverrides.SERVERURL = runtimeConfig.vpnHost;
  try {
    await applyVpnPeersEnv(tokens, extraOverrides);
  } catch (e) {
    _saveVpnClient(dirName, null);
    throw e;
  }

  const stillMissing = (await vpnExec(`test -f "/config/${dirName}/${dirName}.conf" && echo no || echo yes`).catch(() => 'yes')).trim() === 'yes';
  if (stillMissing) return res.status(500).json({ error: 'Client wurde angelegt, aber die Config ist noch nicht bereit — bitte kurz warten und Seite neu laden' });
  await _vpnRewriteNames();

  res.json({ name: dirName, label: n.name });
}));

// Rename a VPN client. Only the name changes: keys, address, directory and
// the running interface stay as they are, so nobody gets disconnected.
app.patch('/api/vpn/peers/:name', requireAdmin, asyncHandler(async (req, res) => {
  const dir = _vpnDirOrThrow(req.params.name);
  const n = vpnLib.normalizeClientName(req.body?.name);
  if (n.error) return res.status(400).json({ error: _vpnNameErrors[n.error] });
  if (!await vpnAvailable()) return res.status(400).json({ error: 'VPN-Container nicht verfügbar' });

  const dirs = await _vpnDirs();
  if (!dirs.includes(dir)) return res.status(404).json({ error: 'Client nicht gefunden' });
  if (vpnLib.nameTaken(n.name, dirs, _vpnClients(), dir)) return res.status(409).json({ error: `Den Namen „${n.name}“ hat schon ein anderer Client.` });

  _saveVpnClient(dir, { name: n.name });
  await _vpnWriteName(dir, n.name);
  res.json({ name: dir, label: n.name });
}));

// Remove a VPN client: pull it off the live interface immediately (so
// access is revoked right away rather than waiting for the recreate below),
// drop it from $PEERS and recreate so it doesn't come back on the next
// restart, then delete its /config directory.
app.delete('/api/vpn/peers/:name', requireAdmin, asyncHandler(async (req, res) => {
  const dirName = _vpnDirOrThrow(req.params.name);
  const exists = (await vpnExec(`test -d "/config/${dirName}" && echo yes || echo no`)).trim() === 'yes';
  if (!exists) return res.status(404).json({ error: 'Client nicht gefunden' });

  const pubKey = (await vpnExec(`cat "/config/${dirName}/publickey-${dirName}" 2>/dev/null`).catch(() => '')).trim();
  if (/^[A-Za-z0-9+/]{42,44}={0,2}$/.test(pubKey)) await vpnExec(`wg set wg0 peer '${pubKey}' remove`).catch(() => {});

  const info = await docker.getContainer(VPN_CONTAINER).inspect();
  const env = info.Config?.Env || [];
  const envVal = (key, fallback) => env.find(e => e.startsWith(`${key}=`))?.slice(key.length + 1) || fallback;
  const tokens = expandPeersEnv(envVal('PEERS', '0')).filter((t) => peerTokenToDir(t) !== dirName);

  const extraOverrides = {};
  if (runtimeConfig.vpnHost) extraOverrides.SERVERURL = runtimeConfig.vpnHost;
  await applyVpnPeersEnv(tokens, extraOverrides);

  await vpnExec(`rm -rf "/config/${dirName}"`).catch(() => {});
  _saveVpnClient(dirName, null);
  await _vpnRewriteNames();

  res.json({ ok: true });
}));

// Everything the client dialog shows. The private key stays in the container.
app.get('/api/vpn/peers/:name', requireAuth, asyncHandler(async (req, res) => {
  const dir = _vpnDirOrThrow(req.params.name);
  const [conf, info, dump] = await Promise.all([
    vpnExec(`cat "/config/${dir}/${dir}.conf" 2>/dev/null`),
    vpnExec(`k=$(cat "/config/${dir}/publickey-${dir}" 2>/dev/null); c=$(stat -c %Y "/config/${dir}" 2>/dev/null); echo "${dir}||$k|$c"`),
    vpnExec('wg show all dump 2>/dev/null'),
  ]);
  if (!conf) return res.status(404).json({ error: 'Client nicht gefunden' });
  const peer = vpnLib.parseVpnPeers(info, dump)[0] || {};
  const c = vpnLib.parseClientConf(conf);
  const saved = _vpnClients()[dir] || {};
  const createdAt = saved.createdAt || (peer.created ? new Date(peer.created * 1000).toISOString() : null);
  res.json({
    name: dir,
    label: vpnLib.clientLabel(dir, _vpnClients()),
    address: c.address,
    endpoint: c.endpoint,
    allowedIps: c.allowedIps,
    access: vpnLib.accessKind(c.allowedIps),
    dns: c.dns,
    handshake: peer.handshake || 0,
    rx: peer.rx || 0,
    tx: peer.tx || 0,
    createdAt,
    stale: vpnLib.isStale({ handshake: peer.handshake, createdAt }),
  });
}));

// New key pair for one client. Only this client has to scan a new code;
// the others stay connected (the peer is swapped live with `wg set`).
app.post('/api/vpn/peers/:name/rekey', requireAdmin, asyncHandler(async (req, res) => {
  const dir = _vpnDirOrThrow(req.params.name);
  const d = `/config/${dir}`;
  const KEY = /^[A-Za-z0-9+/]{42,43}=$/;
  const oldPub = (await vpnExec(`cat "${d}/publickey-${dir}" 2>/dev/null`)).trim();
  if (!KEY.test(oldPub)) return res.status(404).json({ error: 'Client nicht gefunden' });
  const priv = (await vpnExec('wg genkey')).trim();
  if (!KEY.test(priv)) throw _httpError('Konnte keinen Schlüssel erzeugen.', 500);
  const pub = (await vpnExec(`echo '${priv}' | wg pubkey`)).trim();
  if (!KEY.test(pub)) throw _httpError('Konnte keinen Schlüssel erzeugen.', 500);

  // Routes of the peer on the live interface, to add the new key with them.
  const allowedLine = (await vpnExec('wg show wg0 allowed-ips 2>/dev/null')).split('\n').find((l) => l.startsWith(`${oldPub}\t`) || l.startsWith(`${oldPub} `));
  const allowed = allowedLine ? allowedLine.slice(oldPub.length).trim().split(/\s+/).filter((x) => /^[0-9a-fA-F.:/]+$/.test(x)).join(',') : '';

  await vpnExec([
    `umask 077`,
    `printf '%s\\n' '${priv}' > "${d}/privatekey-${dir}"`,
    `printf '%s\\n' '${pub}' > "${d}/publickey-${dir}"`,
    `sed -i 's|^PrivateKey *=.*|PrivateKey = ${priv}|' "${d}/${dir}.conf"`,
    `sed -i 's|^PublicKey *= *${oldPub}$|PublicKey = ${pub}|' /config/wg_confs/wg0.conf`,
    `rm -f "${d}/${dir}.png"`,
    `(command -v qrencode >/dev/null && qrencode -o "${d}/${dir}.png" < "${d}/${dir}.conf") || true`,
    `chown --reference="${d}/${dir}.conf" "${d}/${dir}.png" 2>/dev/null || true`,
  ].join(' && '));
  if (allowed) {
    const psk = (await vpnExec(`test -f "${d}/presharedkey-${dir}" && echo yes || echo no`)).trim() === 'yes' ? ` preshared-key "${d}/presharedkey-${dir}"` : '';
    await vpnExec(`wg set wg0 peer '${oldPub}' remove && wg set wg0 peer '${pub}'${psk} allowed-ips '${allowed}'`);
  }
  _saveVpnClient(dir, { rekeyedAt: new Date().toISOString() });
  res.json({ ok: true, name: dir });
}));

// Clients with no contact for more than 14 days, for the overview. Cached
// for 5 minutes: the overview refreshes often, `docker exec` is not free.
let _vpnStaleCache = null;
app.get('/api/vpn/stale', requireAuth, asyncHandler(async (req, res) => {
  if (_vpnStaleCache && Date.now() - _vpnStaleCache.at < 5 * 60e3) return res.json(_vpnStaleCache.value);
  let value = [];
  try {
    if (await vpnAvailable() && (await docker.getContainer(VPN_CONTAINER).inspect()).State.Running) {
      const [info, dump] = await Promise.all([vpnExec(vpnLib.VPN_PEER_INFO_CMD), vpnExec('wg show all dump 2>/dev/null')]);
      value = _vpnPeersOut(vpnLib.parseVpnPeers(info, dump)).filter((p) => p.stale)
        .map((p) => ({ name: p.name, label: p.label, handshake: p.handshake, createdAt: p.createdAt }));
    }
  } catch (_) { value = []; }
  _vpnStaleCache = { at: Date.now(), value };
  res.json(value);
}));

// Adds name, creation date and the "long not seen" flag to the peer list.
// The first time a client is seen without a saved date, the directory's
// date is kept, so it does not move later.
function _vpnPeersOut(peers) {
  const clients = _vpnClients();
  const add = {};
  const out = peers.map((p) => {
    if (p.pubkey) return { ...p, label: p.name, createdAt: null, stale: false };
    let createdAt = clients[p.name]?.createdAt || null;
    if (!createdAt && p.created) {
      createdAt = new Date(p.created * 1000).toISOString();
      add[p.name] = { ...(clients[p.name] || {}), createdAt };
    }
    return { ...p, label: vpnLib.clientLabel(p.name, clients), createdAt, stale: vpnLib.isStale({ handshake: p.handshake, createdAt }) };
  });
  if (Object.keys(add).length) saveConfig({ vpnClients: { ..._vpnClients(), ...add } });
  return out;
}

// Render a peer's QR code as PNG, generated from its .conf (not the
// linuxserver-baked PNG, which is a fixed ~207x207px and looks blurry
// once the browser scales it up to the QR modal's display size).
app.get('/api/vpn/peers/:name/qr', requireAdmin, asyncHandler(async (req, res) => {
  // `name` is the exact /config directory name (e.g. "peer1" or "peer_phone"),
  // which also doubles as the file basename inside it — see /api/vpn/status.
  const name = req.params.name.replace(/[^a-zA-Z0-9_-]/g, '');
  try {
    const conf = await vpnExec(`cat /config/${name}/${name}.conf 2>/dev/null`);
    if (!conf) return res.status(404).json({ error: 'QR not found' });
    const buf = await QRCode.toBuffer(conf, { width: 440 });
    res.setHeader('Content-Type', 'image/png');
    res.send(buf);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
}));

// Download a peer's .conf file
app.get('/api/vpn/peers/:name/conf', requireAdmin, asyncHandler(async (req, res) => {
  const name = req.params.name.replace(/[^a-zA-Z0-9_-]/g, '');
  // The file is named after the client ("handy-lukas.conf"); WireGuard apps
  // take the tunnel name from it.
  const fileName = vpnLib.clientLabel(name, _vpnClients());
  try {
    const conf = await vpnExec(`cat /config/${name}/${name}.conf 2>/dev/null`);
    if (!conf) return res.status(404).json({ error: 'Config not found' });
    // application/octet-stream (not text/plain) so browsers don't append ".txt"
    // to the ".conf" filename we set below.
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}.conf"`);
    res.send(conf);
  } catch (e) { res.status(500).json({ error: e.message }); }
}));

// VPN host, WAN and LAN checks (M4). `host` defaults to the saved server
// address; the settings dialog asks about the address being typed.
async function currentVpnHost() {
  if (runtimeConfig.vpnHost) return runtimeConfig.vpnHost;
  try {
    const env = (await docker.getContainer(VPN_CONTAINER).inspect()).Config?.Env || [];
    const url = env.find((e) => e.startsWith('SERVERURL='))?.slice('SERVERURL='.length);
    return url && url !== 'auto' ? url : '';
  } catch (_) { return ''; }
}

async function vpnAllowedIps() {
  try {
    const env = (await docker.getContainer(VPN_CONTAINER).inspect()).Config?.Env || [];
    return env.find((e) => e.startsWith('ALLOWEDIPS='))?.slice('ALLOWEDIPS='.length) || '';
  } catch (_) { return ''; }
}

app.get('/api/vpn/checks', requireAuth, asyncHandler(async (req, res) => {
  const asked = typeof req.query.host === 'string' ? req.query.host.trim().slice(0, 253) : null;
  const host = asked !== null ? asked : await currentVpnHost();
  const refresh = req.query.refresh === '1';
  const name = cloudflare.normalizeDomain(host);
  const hostKind = !name ? 'none' : netChecks.isIp(name) ? 'ip' : 'domain';
  const [wan, cf, allowed] = await Promise.all([
    asked !== null ? Promise.resolve(null) : wanCheck(refresh).catch(() => null),
    hostKind === 'domain' ? cfRecordsForHost(name).catch((e) => ({ records: [], error: e.message })) : null,
    vpnAllowedIps(),
  ]);
  const subnets = netChecks.lanSubnets(os.networkInterfaces());
  let ip4 = wan?.publicIp4 || null;
  if (!ip4 && cf && !cf.error) ip4 = await cfGetPublicIp().catch(() => null);
  res.json({
    host: name,
    hostKind,
    wan,
    cf: cf ? {
      zone: cf.zone ? (cf.zone.name || cf.zone.zoneId) : '',
      error: cf.error || '',
      publicIp4: ip4,
      managed: (runtimeConfig.cfManagedRecords || []).filter((m) => m.name === name).map((m) => m.type),
      ...netChecks.dnsVerdict(cf.records, ip4),
    } : null,
    lan: { subnets: subnets.map((s) => s.cidr), clashes: netChecks.subnetClashes(subnets, allowed) },
    dyndns: { enabled: dyndns.normalize(runtimeConfig.dynDns).enabled, fixedIp: !!runtimeConfig.serverPublicIp },
  });
}));

const _vpnHostArg = async (req) => {
  const h = typeof req.body?.host === 'string' && req.body.host.trim() ? req.body.host.trim() : await currentVpnHost();
  if (!h) throw _httpError('Keine Server-Adresse eingetragen.');
  return h;
};

// Orange cloud → grey cloud for the VPN host.
app.post('/api/vpn/dns-only', requireAdmin, asyncHandler(async (req, res) => {
  res.json({ ok: true, ...(await cfHostDnsOnly(await _vpnHostArg(req))) });
}));

// Create (or correct) the VPN host's A/AAAA record, DNS only.
app.post('/api/vpn/dns-record', requireAdmin, asyncHandler(async (req, res) => {
  const type = req.body?.type === 'AAAA' ? 'AAAA' : 'A';
  res.json({ ok: true, ...(await cfEnsureHostRecord(await _vpnHostArg(req), type, 'vpn')) });
}));

// DynDNS settings and state.
app.get('/api/dyndns', requireAdmin, (req, res) => {
  res.json(dyndns.publicState(runtimeConfig));
});

app.post('/api/dyndns', requireAdmin, asyncHandler(async (req, res) => {
  const cur = dyndns.normalize(runtimeConfig.dynDns);
  const next = { ...cur };
  if (req.body?.enabled !== undefined) next.enabled = !!req.body.enabled;
  if (req.body?.intervalMin !== undefined) {
    const n = Number(req.body.intervalMin);
    if (!dyndns.INTERVALS.includes(n)) throw _httpError('Ungültiges Intervall');
    next.intervalMin = n;
  }
  if (next.enabled && runtimeConfig.serverPublicIp) {
    throw _httpError('Du hast eine feste öffentliche IP eingetragen. Leere das Feld, damit DynDNS die IP selbst erkennt.');
  }
  saveConfig({ dynDns: next });
  if (next.enabled && !cur.enabled) dynDnsRun().catch(() => {});
  res.json(dyndns.publicState(runtimeConfig));
}));

app.post('/api/dyndns/run', requireAdmin, asyncHandler(async (req, res) => {
  const r = await dynDnsRun({ manual: true });
  res.json({ ...dyndns.publicState(runtimeConfig), result: r || null });
}));

// Stop keeping a record up to date. The record itself stays at Cloudflare.
app.delete('/api/dyndns/records/:id', requireAdmin, (req, res) => {
  const list = runtimeConfig.cfManagedRecords || [];
  if (!list.some((m) => m.id === req.params.id)) return res.status(404).json({ error: 'Eintrag nicht gefunden' });
  saveConfig({ cfManagedRecords: list.filter((m) => m.id !== req.params.id) });
  res.json(dyndns.publicState(runtimeConfig));
});

// ---------------------------------------------------------------------------
// Werbeblocker (#dns): AdGuard Home im Container hearth-dns, bedient über
// dessen API auf 127.0.0.1. Regeln und Umrechnung: lib/dns-blocker.js.
// ---------------------------------------------------------------------------
const _dnsCfg = () => dnsBlocker.normalize(runtimeConfig.dnsBlocker);
const _saveDnsCfg = (patch) => saveConfig({ dnsBlocker: { ..._dnsCfg(), ...patch } });
const _dnsBase = (cfg) => process.env.HEARTH_DNS_API || `http://127.0.0.1:${cfg.webPort}`;
const _dnsClient = (cfg) => dnsBlocker.createClient({ base: _dnsBase(cfg), password: cfg.password });

function _dnsLan() {
  let route = null;
  try { route = dnsBlocker.parseDefaultRoute(fs.readFileSync('/proc/net/route', 'utf8')); } catch (_) {}
  return dnsBlocker.lanAddresses(os.networkInterfaces(), route);
}

async function _dnsInspect() {
  try { return await docker.getContainer(dnsBlocker.CONTAINER).inspect(); }
  catch (e) { if (e.statusCode === 404) return null; throw e; }
}

// Client für die laufenden Routen; ohne Einrichtung ein klarer Fehler.
function _dnsApi() {
  const cfg = _dnsCfg();
  if (!cfg) throw _httpError('Der Werbeblocker ist nicht eingerichtet.', 409);
  return _dnsClient(cfg);
}

// Änderungen nacheinander: Regeln werden gelesen und als Ganzes geschrieben.
let _dnsQueue = Promise.resolve();
function _dnsSerial(fn) {
  const run = _dnsQueue.then(fn);
  _dnsQueue = run.catch(() => {});
  return run;
}

async function _dnsLogs(c) {
  const raw = await c.logs({ stdout: true, stderr: true, tail: 15 }).catch(() => '');
  return String(raw).replace(/[\x00-\x08\x0b-\x1f]/g, '').trim().slice(-600);
}

async function _dnsWaitFor(check, c, ms = 40000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check().catch(() => false)) return;
    await new Promise((r) => setTimeout(r, 700));
  }
  throw new Error(`Der Werbeblocker startet nicht. ${await _dnsLogs(c)}`.trim());
}

// Ist Port 53 auf der LAN-Adresse frei? Hearth läuft im Host-Netz, ein
// kurzer Versuch sagt es sicher (auch bei Diensten ohne Container).
async function _dnsPortCheck(ip) {
  const attempt = (listen, close) => new Promise((resolve) => {
    listen((err) => { if (err) return resolve(err.code || 'ERR'); close(() => resolve(null)); });
  });
  const udp = require('dgram').createSocket({ type: 'udp4' });
  const tcp = require('net').createServer();
  const codes = [
    await attempt((cb) => { udp.once('error', cb); udp.bind(53, ip, () => cb(null)); }, (cb) => udp.close(cb)),
    await attempt((cb) => { tcp.once('error', cb); tcp.listen(53, ip, () => cb(null)); }, (cb) => tcp.close(cb)),
  ];
  if (codes.includes('EADDRNOTAVAIL')) throw _httpError('Hearth sieht die Adresse des Servers nicht. Der Werbeblocker braucht Hearth im Host-Netz.', 409);
  if (codes.includes('EADDRINUSE')) {
    const by = await _usedHostPorts({}).then((u) => u.used.get(53)?.name).catch(() => '');
    throw _httpError(`Port 53 ist auf dem Server schon belegt${by ? ` (${by})` : ''}. Beende den anderen DNS-Server zuerst, zum Beispiel Pi-hole oder AdGuard Home aus dem App Store.`, 409);
  }
}

// Port 53 für das Heimnetz und die VPN-Clients freigeben. Normale Regeln, also
// in der Firewall-Ansicht sichtbar. Gibt die Ids der neuen Regeln zurück.
async function _dnsFirewall(cfg) {
  if (!await fwAvailable().catch(() => false)) return [];
  const vpn = await getVpnBridgeCidr();
  const from = [...new Set([...getLocalLanCidrs(), ...(vpn ? [vpn] : []), ...(cfg.ip6 ? ['fc00::/7'] : [])])];
  const added = from.filter(isValidEndpoint).map((cidr, i) => ({
    id: `${Date.now().toString(36)}d${i}`, action: 'allow', port: '53', proto: 'any', from: cidr, to: 'any',
    direction: 'in', iface: '', comment: 'Hearth: Werbeblocker (DNS)', enabled: true,
  }));
  saveConfig({ firewallRules: [...(runtimeConfig.firewallRules || []), ...added] });
  for (const rule of added) for (const cmd of buildUfwCmds(rule, runtimeConfig.firewallAliases || [])) await fwExec(cmd);
  return added.map((r) => r.id);
}

async function _dnsDropFirewall(ids) {
  if (!ids?.length) return;
  const rules = (runtimeConfig.firewallRules || []).filter((r) => !ids.includes(r.id));
  if (rules.length === (runtimeConfig.firewallRules || []).length) return;
  saveConfig({ firewallRules: rules });
  await syncFirewallRules(rules);
}

// Container und Volumes entfernen (Abschalten und Aufräumen nach Fehlern).
async function _dnsWipe() {
  await docker.getContainer(dnsBlocker.CONTAINER).remove({ force: true }).catch((e) => { if (e.statusCode !== 404) throw e; });
  for (const v of Object.values(dnsBlocker.VOLUMES)) {
    await docker.getVolume(v).remove().catch((e) => { if (e.statusCode !== 404) throw e; });
  }
}

// DNS-Adressen in die Datei von AdGuard Home schreiben; der Container steht dabei.
async function _dnsBind(c, ips) {
  await c.stop().catch((e) => { if (e.statusCode !== 304) throw e; });
  const helper = await docker.createContainer({
    Image: dnsBlocker.IMAGE,
    Entrypoint: ['sh', '-c', dnsBlocker.bindHostsScript(ips)],
    Cmd: [],
    Labels: { 'hearth.hide': 'true', 'hearth.ephemeral': 'true' },
    HostConfig: { NetworkMode: 'none', Binds: [`${dnsBlocker.VOLUMES.conf}:/opt/adguardhome/conf`] },
  });
  try {
    await helper.start();
    const r = await helper.wait();
    if (r.StatusCode !== 0) throw new Error(`Die DNS-Adresse ließ sich nicht setzen. ${await _dnsLogs(helper)}`);
  } finally {
    await helper.remove({ force: true }).catch(() => {});
    await c.start().catch((e) => { if (e.statusCode !== 304) throw e; });
  }
}

const _dnsApplyConfig = (call, cfg) => call('POST', '/dns_config', dnsBlocker.dnsConfig({ upstream: cfg.upstream, custom: cfg.customUpstreams, gateway: cfg.gateway }));

async function _dnsSetup() {
  const old = _dnsCfg();
  const lan = _dnsLan();
  if (!lan.ip) throw _httpError('Hearth findet keine Adresse des Servers im Heimnetz.', 409);
  if (await _dnsInspect()) throw _httpError('Der Container „hearth-dns“ ist schon da.', 409);
  await _dnsPortCheck(lan.ip);
  // Nur der Container fehlt (in der Container-Liste gelöscht)? Dann mit den
  // alten Einstellungen weitermachen.
  const kept = !!old && await docker.getVolume(dnsBlocker.VOLUMES.conf).inspect().then(() => true, () => false);

  return runTask({ kind: 'dns-setup', steps: ['pull', 'create', 'start', 'dnsConfigure'] }, async (h) => {
    // Ist der Werbeblocker weg und der Server fragt ihn selbst nach Namen,
    // schlägt das Laden fehl. Dann genügt das Image, das schon da ist.
    await pullImage(dnsBlocker.IMAGE, (pct) => h.progress(pct)).catch(async (e) => {
      if (!await docker.getImage(dnsBlocker.IMAGE).inspect().catch(() => null)) throw e;
      h.log(`Image nicht neu geladen, nehme das vorhandene: ${e.message}`);
    });
    h.step('create');
    if (!kept) await _dnsWipe();
    const cfg = {
      ...(kept ? old : dnsBlocker.normalize({ password: stacksLib.newSecret(32) })),
      webPort: await findFreeHostPort(kept ? old.webPort : dnsBlocker.WEB_PORT),
      ...lan,
    };
    try {
      const c = await docker.createContainer(dnsBlocker.containerSpec({ webPort: cfg.webPort, tz: scheduleTimezone() }));
      h.step('start');
      const call = _dnsClient(cfg);
      const ips = [cfg.ip, ...(cfg.ip6 ? [cfg.ip6] : [])];
      if (kept) {
        await _dnsBind(c, ips);
      } else {
        await c.start();
        await _dnsWaitFor(() => call('GET', '/install/get_addresses').then(() => true), c);
        h.step('dnsConfigure');
        await call('POST', '/install/configure', {
          web: { ip: '127.0.0.1', port: cfg.webPort }, dns: { ip: cfg.ip, port: 53 },
          username: dnsBlocker.API_USER, password: cfg.password,
        }, { ms: 30000 });
        if (cfg.ip6) await _dnsBind(c, ips);
      }
      await _dnsWaitFor(() => call('GET', '/status').then((s) => s.running === true), c);
      h.step('dnsConfigure');
      await call('POST', '/access/set', dnsBlocker.accessConfig(getLocalLanCidrs()));
      await _dnsApplyConfig(call, cfg);
      if (!kept) {
        await call('PUT', '/querylog/config/update', dnsBlocker.logConfig());
        // AdGuard Home bringt eine zweite, ausgeschaltete Liste mit; Hearth hat eigene Vorschläge.
        for (const f of (await call('GET', '/filtering/status')).filters || []) {
          if (!f.enabled) await call('POST', '/filtering/remove_url', { url: f.url, whitelist: false });
        }
      }
      await _dnsDropFirewall(old?.fwRules);
      cfg.fwRules = await _dnsFirewall(cfg);
    } catch (e) {
      if (kept) await docker.getContainer(dnsBlocker.CONTAINER).remove({ force: true }).catch(() => {});
      else await _dnsWipe().catch(() => {});
      throw e;
    }
    // In der Gäste-Ansicht hat ein DNS-Server nichts zu suchen.
    saveConfig({ dnsBlocker: cfg, guestHidden: [...new Set([...(runtimeConfig.guestHidden || []), dnsBlocker.CONTAINER])] });
    return { taskDetail: cfg.ip };
  });
}

let _dnsSettingUp = false;
async function _dnsExclusive(fn) {
  if (_dnsSettingUp) throw _httpError('Der Werbeblocker wird gerade eingerichtet oder geändert.', 409);
  _dnsSettingUp = true;
  try { return await fn(); } finally { _dnsSettingUp = false; }
}

app.get('/api/dns', requireAuth, asyncHandler(async (req, res) => {
  const cfg = _dnsCfg();
  const lan = _dnsLan();
  if (_dnsSettingUp) return res.json({ state: 'busy' });
  if (!cfg) return res.json({ state: 'off', lanIp: lan.ip });
  const base = { ip: cfg.ip, ip6: cfg.ip6, gateway: cfg.gateway };
  const info = await _dnsInspect();
  if (!info) return res.json({ ...base, state: 'missing' });
  const moved = lan.ip && cfg.ip && lan.ip !== cfg.ip ? { from: cfg.ip, to: lan.ip } : null;
  if (!info.State.Running || info.State.Restarting) {
    return res.json({ ...base, state: info.State.Restarting ? 'failed' : 'stopped', moved });
  }
  const call = _dnsClient(cfg);
  try {
    const [status, stats, filtering, log, safe] = await Promise.all([
      call('GET', '/status'), call('GET', '/stats'), call('GET', '/filtering/status'),
      call('GET', '/querylog/config'), call('GET', '/safebrowsing/status'),
    ]);
    const admin = req.session.role === 'admin';
    const st = dnsBlocker.shapeStats(stats);
    if (!admin) delete st.topBlocked;
    const rules = dnsBlocker.splitRules(filtering.user_rules);
    res.json({
      ...base, state: 'ready', moved, version: status.version,
      protection: !!status.protection_enabled,
      pausedUntil: !status.protection_enabled && status.protection_disabled_duration ? Date.now() + status.protection_disabled_duration : null,
      stats: st,
      lists: dnsBlocker.shapeFilters(filtering),
      rules: { block: rules.block, allow: rules.allow, other: rules.other.length },
      settings: {
        upstream: cfg.upstream, customUpstreams: cfg.customUpstreams,
        log: !!log.enabled, logDays: Math.max(1, Math.round(log.interval / dnsBlocker.DAY)), anonymize: !!log.anonymize_client_ip,
        safeBrowsing: !!safe.enabled,
      },
    });
  } catch (e) {
    if (!e.unreachable && !e.denied && !e.notConfigured) throw e;
    // Kurz nach dem Start antwortet die API noch nicht.
    const young = Date.now() - Date.parse(info.State.StartedAt) < 30000;
    res.json({ ...base, state: young && !e.denied ? 'starting' : 'failed', moved, error: e.message });
  }
}));

app.post('/api/dns/setup', requireAdmin, asyncHandler(async (req, res) => {
  await _dnsExclusive(_dnsSetup);
  res.json({ ok: true, ip: _dnsCfg().ip });
}));

app.post('/api/dns/start', requireAdmin, asyncHandler(async (req, res) => {
  const cfg = _dnsCfg();
  const c = docker.getContainer(dnsBlocker.CONTAINER);
  if (!cfg || !await _dnsInspect()) throw _httpError('Der Werbeblocker ist nicht eingerichtet.', 409);
  await c.start().catch((e) => { if (e.statusCode !== 304) throw e; });
  await _dnsWaitFor(() => _dnsClient(cfg)('GET', '/status').then((s) => s.running === true), c);
  res.json({ ok: true });
}));

// Der Server hat eine neue Adresse bekommen: DNS dort lauschen lassen.
app.post('/api/dns/rebind', requireAdmin, asyncHandler(async (req, res) => {
  await _dnsExclusive(async () => {
    const cfg = _dnsCfg();
    const lan = _dnsLan();
    if (!cfg || !await _dnsInspect()) throw _httpError('Der Werbeblocker ist nicht eingerichtet.', 409);
    if (!lan.ip) throw _httpError('Hearth findet keine Adresse des Servers im Heimnetz.', 409);
    const c = docker.getContainer(dnsBlocker.CONTAINER);
    const next = { ...cfg, ...lan };
    await _dnsBind(c, [next.ip, ...(next.ip6 ? [next.ip6] : [])]);
    const call = _dnsClient(next);
    await _dnsWaitFor(() => call('GET', '/status').then((s) => s.running === true), c);
    await call('POST', '/access/set', dnsBlocker.accessConfig(getLocalLanCidrs()));
    await _dnsApplyConfig(call, next);
    await _dnsDropFirewall(cfg.fwRules);
    _saveDnsCfg({ ...lan, fwRules: await _dnsFirewall(next) });
  });
  res.json({ ok: true, ip: _dnsCfg().ip });
}));

app.delete('/api/dns', requireAdmin, asyncHandler(async (req, res) => {
  await _dnsExclusive(async () => {
    const cfg = _dnsCfg();
    if (!cfg) throw _httpError('Der Werbeblocker ist nicht eingerichtet.', 409);
    await _dnsWipe();
    await _dnsDropFirewall(cfg.fwRules);
    saveConfig({ dnsBlocker: null, guestHidden: (runtimeConfig.guestHidden || []).filter((n) => n !== dnsBlocker.CONTAINER) });
  });
  res.json({ ok: true });
}));

// { enabled: true } oder { enabled: false, minutes: 5 | 30 | 60 }; ohne
// minutes bleibt er aus, bis ihn jemand wieder einschaltet.
app.post('/api/dns/protection', requireAdmin, asyncHandler(async (req, res) => {
  const enabled = !!req.body?.enabled;
  const minutes = Number(req.body?.minutes) || 0;
  if (minutes && !dnsBlocker.PAUSE_MINUTES.includes(minutes)) throw _httpError('Ungültige Dauer');
  await _dnsApi()('POST', '/protection', { enabled, ...(!enabled && minutes ? { duration: minutes * 60e3 } : {}) });
  res.json({ ok: true });
}));

// Fragt den Werbeblocker selbst: Löst er eine normale Adresse auf, und
// blockiert er eine bekannte Werbe-Adresse?
app.post('/api/dns/test', requireAdmin, asyncHandler(async (req, res) => {
  const cfg = _dnsCfg();
  if (!cfg) throw _httpError('Der Werbeblocker ist nicht eingerichtet.', 409);
  const r = new dns.Resolver({ timeout: 4000, tries: 1 });
  r.setServers([cfg.ip]);
  const t0 = Date.now();
  const [normal, ad] = await Promise.all([
    r.resolve4('example.com').then((a) => a.length > 0 && a[0] !== '0.0.0.0', () => false),
    r.resolve4('doubleclick.net').then((a) => a[0] === '0.0.0.0', (e) => e.code === 'ENOTFOUND' || e.code === 'ENODATA'),
  ]);
  res.json({ resolves: normal, blocks: normal && ad, ms: Date.now() - t0 });
}));

const _dnsListArg = (req) => {
  const url = dnsBlocker.normalizeListUrl(req.body?.url);
  if (!url) throw _httpError('Gib die Adresse einer Filterliste ein (https://…).');
  return url;
};
const _dnsListError = (e) => { throw e.statusCode === 400 ? _httpError(`Die Filterliste ließ sich nicht laden: ${e.message}`) : e; };

app.post('/api/dns/lists', requireAdmin, asyncHandler(async (req, res) => {
  const url = _dnsListArg(req);
  const name = String(req.body?.name || '').trim().slice(0, 80)
    || dnsBlocker.SUGGESTED_LISTS.find((s) => s.url === url)?.name || new URL(url).hostname;
  await _dnsApi()('POST', '/filtering/add_url', { name, url, whitelist: false }, { ms: 90000 }).catch(_dnsListError);
  res.json({ ok: true });
}));

app.put('/api/dns/lists', requireAdmin, asyncHandler(async (req, res) => {
  const url = _dnsListArg(req);
  const call = _dnsApi();
  const cur = ((await call('GET', '/filtering/status')).filters || []).find((f) => f.url === url);
  if (!cur) throw _httpError('Diese Filterliste gibt es nicht.', 404);
  await call('POST', '/filtering/set_url', { url, whitelist: false, data: { name: cur.name, url, enabled: !!req.body?.enabled } }, { ms: 90000 }).catch(_dnsListError);
  res.json({ ok: true });
}));

app.delete('/api/dns/lists', requireAdmin, asyncHandler(async (req, res) => {
  await _dnsApi()('POST', '/filtering/remove_url', { url: _dnsListArg(req), whitelist: false });
  res.json({ ok: true });
}));

app.post('/api/dns/lists/refresh', requireAdmin, asyncHandler(async (req, res) => {
  const r = await _dnsApi()('POST', '/filtering/refresh', { whitelist: false }, { ms: 120000 });
  res.json({ ok: true, updated: Number(r?.updated) || 0 });
}));

app.post('/api/dns/rules', requireAdmin, asyncHandler(async (req, res) => {
  const domain = dnsBlocker.normalizeDomain(req.body?.domain);
  const action = req.body?.action;
  if (!domain) throw _httpError('Gib eine Domain ein, zum Beispiel ads.example.com.');
  if (!['block', 'allow', 'remove'].includes(action)) throw _httpError('Ungültige Aktion');
  const call = _dnsApi();
  await _dnsSerial(async () => {
    const cur = (await call('GET', '/filtering/status')).user_rules || [];
    await call('POST', '/filtering/set_rules', { rules: dnsBlocker.changeRules(cur, domain, action) });
  });
  res.json({ ok: true, domain });
}));

// Zeigt, wer im Haus welche Seiten aufruft: nur für Admins.
app.get('/api/dns/log', requireAdmin, asyncHandler(async (req, res) => {
  const q = new URLSearchParams({ limit: '100' });
  if (req.query.blocked === '1') q.set('response_status', 'blocked');
  const search = String(req.query.search || '').trim().slice(0, 100);
  if (search) q.set('search', search);
  res.json({ entries: dnsBlocker.shapeLog(await _dnsApi()('GET', `/querylog?${q}`)) });
}));

app.delete('/api/dns/log', requireAdmin, asyncHandler(async (req, res) => {
  await _dnsApi()('POST', '/querylog_clear');
  res.json({ ok: true });
}));

app.put('/api/dns/settings', requireAdmin, asyncHandler(async (req, res) => {
  const b = req.body || {};
  const call = _dnsApi();
  const cfg = _dnsCfg();
  if (b.upstream !== undefined) {
    if (b.upstream !== 'custom' && !dnsBlocker.UPSTREAMS[b.upstream]) throw _httpError('Unbekannter DNS-Anbieter');
    const next = { ...cfg, upstream: b.upstream };
    if (b.upstream === 'custom') {
      const p = dnsBlocker.parseUpstreams(b.customUpstreams);
      if (p.error) throw _httpError(p.error === 'empty' ? 'Trag mindestens einen DNS-Server ein.' : p.error === 'many' ? 'Höchstens 8 DNS-Server.' : `„${p.value}“ ist kein gültiger DNS-Server.`);
      // Erst fragen, dann speichern: ein toter Upstream legt das Internet lahm.
      const conf = dnsBlocker.dnsConfig({ upstream: 'custom', custom: p.list });
      const tested = await call('POST', '/test_upstream_dns', { upstream_dns: p.list, bootstrap_dns: conf.bootstrap_dns, fallback_dns: [], private_upstream: [] }, { ms: 30000 });
      // Die Schlüssel sind die Adressen in AdGuards Schreibweise („9.9.9.9:53“).
      const dead = Object.keys(tested || {}).filter((u) => tested[u] !== 'OK');
      if (dead.length) throw _httpError(`Keine brauchbare Antwort von ${dead.join(', ')}. Nicht gespeichert.`);
      next.customUpstreams = p.list;
    }
    await _dnsApplyConfig(call, next);
    _saveDnsCfg({ upstream: next.upstream, customUpstreams: next.customUpstreams });
  }
  if (b.log !== undefined) {
    const days = Number(b.logDays);
    if (!dnsBlocker.LOG_DAYS.includes(days)) throw _httpError('Ungültige Dauer');
    await call('PUT', '/querylog/config/update', dnsBlocker.logConfig({ enabled: !!b.log, days, anonymize: b.anonymize !== false }));
    if (!b.log) await call('POST', '/querylog_clear');
  }
  if (b.safeBrowsing !== undefined) await call('POST', `/safebrowsing/${b.safeBrowsing ? 'enable' : 'disable'}`);
  res.json({ ok: true });
}));

// Setup-Wizard-Seite
app.get('/setup', (req, res) => {
  if (runtimeConfig.setupDone) return res.redirect('/');
  res.sendFile(path.join(__dirname, 'public', 'setup.html'));
});

// Admin-Seite nur ausliefern, wenn man eingeloggt ist – sonst zum Login
app.get('/admin', (req, res, next) => {
  if (!(req.session && req.session.authed)) return res.redirect('/login');
  const file = path.join(_STATIC_DIR, 'admin.html');
  // The account's mode goes into <html> so the page starts in it (no flash).
  const mode = _userMode(req.session.user);
  fs.readFile(file, 'utf8', (err, html) => {
    if (err) return next();
    _serveHtml(html.replace(/<html\b/, `<html data-mode-pref="${mode}"`), res);
  });
});
app.get('/login', (req, res) =>
  res.sendFile(path.join(__dirname, 'public', 'login.html'))
);
app.get('/setup-access', (req, res) =>
  res.sendFile(path.join(__dirname, 'public', 'setup-access.html'))
);

// Admin server — keep this behind your firewall / VPN
const adminHttpServer = http.createServer(app);

// WebSocket terminal
const wss = new WebSocketServer({ noServer: true });
adminHttpServer.on('upgrade', (req, socket, head) => {
  if (req.url && req.url.startsWith('/ws/terminal')) {
    wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req));
  } else {
    socket.destroy();
  }
});

wss.on('connection', async (ws, req) => {
  const url = new URL('http://x' + req.url);
  const token = url.searchParams.get('token');
  const info = _termTokens.get(token);
  if (!info || Date.now() - info.ts > 30000) {
    ws.close(4001, 'Invalid or expired token');
    return;
  }
  _termTokens.delete(token);

  const cols = Math.max(10, Math.min(500, parseInt(url.searchParams.get('cols') || '80', 10)));
  const rows = Math.max(5,  Math.min(200, parseInt(url.searchParams.get('rows') || '24', 10)));

  let container, containerStream;
  try {
    // Spin up a privileged container using the same Hearth image (has nsenter/util-linux).
    // nsenter -t 1 with --pid=host enters the HOST's namespaces → real host shell.
    container = await docker.createContainer({
      Image: _hearthImage,
      Cmd: ['nsenter', '-t', '1', '-m', '-u', '-n', '-i', '-p', '--', 'su', '-l', info.username],
      AttachStdin: true,
      AttachStdout: true,
      AttachStderr: true,
      Tty: true,
      OpenStdin: true,
      StdinOnce: false,
      // hearth.hide only — see the comment on the cloudflared tunnel
      // container's Labels for why hearth.self must stay reserved for the
      // actual main hearth container.
      Labels: { 'hearth.hide': 'true' },
      HostConfig: {
        Privileged: true,
        PidMode: 'host',
        NetworkMode: 'host',
        AutoRemove: true,
      },
    });

    containerStream = await new Promise((resolve, reject) => {
      container.attach(
        { stream: true, stdin: true, stdout: true, stderr: true, hijack: true },
        (err, s) => (err ? reject(err) : resolve(s))
      );
    });

    await container.start();
    await container.resize({ w: cols, h: rows }).catch(() => {});

  } catch (err) {
    console.error('[terminal] container start error:', err.message);
    if (ws.readyState === ws.OPEN) {
      ws.send(JSON.stringify({ type: 'output', data: `\r\n\x1b[31mFehler: ${err.message}\x1b[0m\r\n` }));
      ws.close();
    }
    return;
  }

  containerStream.on('data', chunk => {
    if (ws.readyState === ws.OPEN)
      ws.send(JSON.stringify({ type: 'output', data: chunk.toString('utf8') }));
  });
  containerStream.on('end', () => {
    if (ws.readyState === ws.OPEN) {
      ws.send(JSON.stringify({ type: 'exit' }));
      ws.close();
    }
  });

  ws.on('message', raw => {
    try {
      const msg = JSON.parse(raw.toString());
      if (msg.type === 'input' && containerStream) containerStream.write(msg.data);
      if (msg.type === 'resize' && container)
        container.resize({ w: msg.cols || 80, h: msg.rows || 24 }).catch(() => {});
    } catch (_) {}
  });

  ws.on('close', () => {
    try { containerStream?.end(); } catch (_) {}
    if (container) container.kill().catch(() => {});
  });
});

adminHttpServer.listen(PORT, () => {
  console.log(`\x1b[32m✓ Admin panel   http://localhost:${PORT}/admin\x1b[0m`);
  console.log(`  File manager root: ${FILES_ROOT}`);
  startUpdateScheduler();
  startBackupScheduler();
  // Remove leftover ephemeral update containers from previous runs
  docker.listContainers({ all: true }).then(list => {
    for (const c of list) {
      const ephemeral = String((c.Labels || {})['hearth.ephemeral']).toLowerCase() === 'true';
      const knownName = (c.Names || []).some(n => ['hearth-git-clone', 'hearth-updater'].includes(n.replace(/^\//, '')));
      if (ephemeral || knownName) {
        docker.getContainer(c.Id).remove({ force: true }).catch(() => {});
      }
    }
  }).catch(() => {});
  startAdminHttpsServer();
});

// Guest server — safe to expose publicly (admin routes are blocked)
if (GUEST_PORT !== PORT) {
  http.createServer((req, res) => {
    req.fromGuestPort = true;
    app(req, res);
  }).listen(GUEST_PORT, () => {
    console.log(`\x1b[32m✓ Guest view    http://localhost:${GUEST_PORT}\x1b[0m`);
    console.log(`\x1b[2m  → Safe to expose publicly. Admin routes are blocked on this port.\x1b[0m`);
  });
}
