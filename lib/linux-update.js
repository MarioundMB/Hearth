'use strict';

// Shell commands for the Linux package update on the host (Issue #1).
//
// Everything here runs on the HOST through a privileged helper container:
//   docker run --privileged --pid=host <hearth image> sh -c <helperCommand>
// helperCommand() enters the host namespaces with nsenter and, where
// systemd exists, starts the script as its own transient host unit:
//
//   systemd-run --unit=hearth-apt-upgrade --collect --wait --pipe …
//
// nsenter alone keeps the process in the helper container's cgroup, so
// when the docker-ce postinst restarted Docker, the helper (and apt/dpkg
// with it) was killed mid-configure and dpkg was left broken. In its own
// unit the job survives a Docker (and Hearth) restart.
//
// Output: with --pipe the unit's stdout is the caller's pipe, which would
// keep it out of the journal and break when the caller dies. So the script
// output is tee'd: to the caller (live log in the panel; `tee -p` keeps
// going if that pipe is gone) and through a FIFO to systemd-cat, which logs
// it under the unit — `journalctl -u hearth-apt-upgrade` shows the full run. The exit
// code and timestamps go to /var/lib/hearth/<unit>.status on the host so
// Hearth can read the result even after it was restarted itself.

const shQuote = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;

const UNITS = {
  upgrade: 'hearth-apt-upgrade',
  repair:  'hearth-apt-repair',
  docker:  'hearth-apt-docker',
};
const STATUS_DIR = '/var/lib/hearth';
const EXIT_DPKG_BROKEN = 90;

// Packages whose maintainer scripts restart the Docker daemon.
const DOCKER_PACKAGES = {
  apt:    ['docker-ce', 'docker-ce-cli', 'containerd.io', 'docker.io', 'containerd'],
  dnf:    ['docker-ce', 'docker-ce-cli', 'containerd.io'],
  yum:    ['docker-ce', 'docker-ce-cli', 'containerd.io'],
  pacman: ['docker', 'containerd'],
  zypper: ['docker', 'containerd'],
};

const APT_OPTS = "-o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold";
const APT_ENV  = 'export DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=a';

function checkScript(pm) {
  const docker = (DOCKER_PACKAGES[pm] || []).join('|').replace(/\./g, '\\.');
  switch (pm) {
    case 'apt': return [
      'apt-get -qq update >/dev/null 2>&1',
      'S=$(apt-get -s upgrade 2>/dev/null)',
      `echo "PENDING:$(printf '%s\\n' "$S" | grep -c '^Inst')"`,
      `echo "DOCKER:$(printf '%s\\n' "$S" | awk '/^Inst /{print $2}' | grep -xE '${docker}' | tr '\\n' ' ')"`,
      'A=$(dpkg --audit 2>&1 | head -c 4000)',
      '[ -n "$A" ] && { echo AUDIT_BEGIN; printf "%s\\n" "$A"; echo AUDIT_END; }',
      'true',
    ].join('; ');
    case 'dnf': return [
      'L=$(dnf -q check-update 2>/dev/null | awk \'NF==3 && $1 ~ /\\./ {print $1}\')',
      'echo "PENDING:$(printf \'%s\\n\' "$L" | grep -c .)"',
      `echo "DOCKER:$(printf '%s\\n' "$L" | sed 's/\\.[^.]*$//' | grep -xE '${docker}' | tr '\\n' ' ')"`,
    ].join('; ');
    case 'yum': return "yum check-update -q >/dev/null 2>&1; R=$?; [ $R -eq 100 ] && echo PENDING:many || echo PENDING:0";
    case 'pacman': return [
      'L=$(pacman -Qu 2>/dev/null | awk \'{print $1}\')',
      'echo "PENDING:$(printf \'%s\\n\' "$L" | grep -c .)"',
      `echo "DOCKER:$(printf '%s\\n' "$L" | grep -xE '${docker}' | tr '\\n' ' ')"`,
    ].join('; ');
    case 'zypper': return "echo \"PENDING:$(zypper -q lu 2>/dev/null | grep -c '^v ')\"";
    default: return 'echo PENDING:?';
  }
}

// The automatic/“install all” upgrade. opts.excludeDocker (default true)
// keeps the Docker packages at their version for this run.
function upgradeScript(pm, { excludeDocker = true, statusDir = STATUS_DIR } = {}) {
  const pkgs = DOCKER_PACKAGES[pm] || [];
  switch (pm) {
    case 'apt': {
      const lines = [
        APT_ENV,
        // Before every run: a half-configured dpkg blocks everything (and
        // a fresh apt run would only make it worse) — stop with a dedicated
        // code so the panel can offer the repair.
        `A=$(dpkg --audit 2>&1); if [ -n "$A" ]; then echo "dpkg ist in einem unterbrochenen Zustand:"; printf '%s\\n' "$A"; exit ${EXIT_DPKG_BROKEN}; fi`,
      ];
      if (excludeDocker) {
        // Temporary hold for this run only. Packages the admin already held
        // stay untouched; ours are recorded so an interrupted run is undone
        // by the next one.
        lines.push(
          `HF=${statusDir}/apt-held-by-hearth`,
          '[ -s "$HF" ] && apt-mark unhold $(cat "$HF") >/dev/null 2>&1; rm -f "$HF"',
          'HOLD=""',
          `for p in ${pkgs.join(' ')}; do if dpkg-query -W -f='\${Status}' "$p" 2>/dev/null | grep -q 'install ok installed' && ! apt-mark showhold 2>/dev/null | grep -qx "$p"; then HOLD="$HOLD $p"; fi; done`,
          'if [ -n "$HOLD" ]; then echo "Docker-Pakete werden übersprungen:$HOLD"; echo "$HOLD" > "$HF"; apt-mark hold $HOLD >/dev/null; fi',
          'unhold() { [ -n "$HOLD" ] && apt-mark unhold $HOLD >/dev/null; rm -f "$HF"; }',
          'trap unhold EXIT',
        );
      }
      lines.push(
        'apt-get update -q || exit $?',
        `apt-get upgrade -y ${APT_OPTS}`,
      );
      return lines.join('\n');
    }
    case 'dnf':    return `dnf upgrade -y${excludeDocker ? pkgs.map((p) => ` --exclude=${p}`).join('') : ''}`;
    case 'yum':    return `yum upgrade -y${excludeDocker ? pkgs.map((p) => ` --exclude=${p}`).join('') : ''}`;
    case 'pacman': return `pacman -Syu --noconfirm${excludeDocker ? ` --ignore ${pkgs.join(',')}` : ''}`;
    // zypper has no per-run exclude; Docker packages are not excluded there.
    case 'zypper': return 'zypper --non-interactive update';
    default:       return null;
  }
}

// Upgrade only the Docker packages ("Update Docker" button). Docker and all
// containers — Hearth included — restart while this runs; it lives in its
// own unit, so it completes anyway.
function dockerUpgradeScript(pm) {
  const pkgs = (DOCKER_PACKAGES[pm] || []).join(' ');
  switch (pm) {
    case 'apt':    return [APT_ENV, 'apt-get update -q || exit $?', `apt-get install --only-upgrade -y ${APT_OPTS} ${pkgs}`].join('\n');
    case 'dnf':    return `dnf upgrade -y ${pkgs}`;
    case 'yum':    return `yum upgrade -y ${pkgs}`;
    case 'pacman': return `pacman -S --needed --noconfirm ${pkgs}`;
    case 'zypper': return `zypper --non-interactive update ${pkgs}`;
    default:       return null;
  }
}

// Finishes an interrupted dpkg run (manual fix from Issue #1). policy-rc.d
// returning 101 stops maintainer scripts from (re)starting services, so the
// docker-ce postinst can't restart Docker and kill this run again. An
// existing policy-rc.d is kept and put back afterwards.
function repairScript() {
  return [
    APT_ENV,
    'P=/usr/sbin/policy-rc.d; B=""',
    'if [ -e "$P" ]; then B="$P.hearth-backup"; mv "$P" "$B"; fi',
    "printf '#!/bin/sh\\nexit 101\\n' > \"$P\"; chmod +x \"$P\"",
    'restore() { rm -f "$P"; [ -n "$B" ] && mv "$B" "$P"; }',
    'trap restore EXIT',
    'echo "dpkg --configure -a …"',
    'dpkg --force-confdef --force-confold --configure -a || exit $?',
    'echo "apt-get -f install …"',
    `apt-get -f install -y ${APT_OPTS} || exit $?`,
    'A=$(dpkg --audit 2>&1); if [ -n "$A" ]; then printf \'%s\\n\' "$A"; exit ' + EXIT_DPKG_BROKEN + '; fi',
    'echo "dpkg ist wieder in Ordnung. Dienste, die das Update neu starten wollte (z. B. Docker), laufen bis zum nächsten Neustart mit der alten Version weiter."',
  ].join('\n');
}

// Wraps a host script so it writes <unit>.status (started/finished/exit).
function withStatus(script, unit, statusDir = STATUS_DIR) {
  const f = `${statusDir}/${unit}.status`;
  return [
    `mkdir -p ${statusDir}`,
    `printf 'unit=${unit}\\nstarted=%s\\n' "$(date +%s)" > ${f}`,
    `( ${script}\n) ; RC=$?`,
    `printf 'finished=%s\\nexit=%s\\n' "$(date +%s)" "$RC" >> ${f}`,
    'exit $RC',
  ].join('\n');
}

// Command for the helper container. With systemd: transient host unit,
// output tee'd to the caller and the unit's journal. Without systemd
// (e.g. Alpine/OpenRC hosts): run directly, as before.
// systemd is PID 1 exactly when this directory exists (sd_booted()); the
// systemd-run binary alone can be installed on hosts that don't boot it.
const SYSTEMD_MARKER = '/run/systemd/system';

function helperCommand(script, { unit, statusDir = STATUS_DIR, systemdMarker = SYSTEMD_MARKER } = {}) {
  let host;
  if (unit) {
    const inner = withStatus(script, unit, statusDir);
    // tee: stdout = the caller (inherited fd, nothing to open; -p keeps
    // going once that pipe is gone), file = a FIFO read by systemd-cat.
    const piped = [
      `F=$(mktemp -u /tmp/${unit}.XXXXXX); mkfifo "$F" 2>/dev/null || F=""`,
      'if [ -n "$F" ]; then',
      `  systemd-cat -t ${unit} < "$F" &`,
      `  ( ${inner}\n) 2>&1 | tee -p "$F"`,
      '  wait; rm -f "$F"',
      'else',
      `  ( ${inner}\n) 2>&1`,
      'fi',
      `exit $(sed -n 's/^exit=//p' ${statusDir}/${unit}.status | tail -n1)`,
    ].join('\n');
    host = [
      `if [ -d ${systemdMarker} ] && command -v systemd-run >/dev/null 2>&1; then`,
      `  systemctl reset-failed ${unit}.service >/dev/null 2>&1`,
      `  exec systemd-run --unit=${unit} --collect --wait --pipe --quiet sh -c ${shQuote(piped)} 2>&1`,
      'else',
      `  exec sh -c ${shQuote(inner)} 2>&1`,
      'fi',
    ].join('\n');
  } else {
    host = script;
  }
  return `nsenter -t 1 -m -u -n -i -- sh -c ${shQuote(host)}`;
}

function parseCheckOutput(stdout) {
  const out = String(stdout || '');
  const m = out.match(/PENDING:(\w+)/);
  const raw = m ? m[1] : '?';
  const pending = /^\d+$/.test(raw) ? Number(raw) : raw;
  const d = out.match(/^DOCKER:(.*)$/m);
  const dockerPackages = d ? d[1].trim().split(/\s+/).filter(Boolean) : [];
  const a = out.match(/AUDIT_BEGIN\n([\s\S]*?)\nAUDIT_END/);
  const audit = a ? a[1].trim() : '';
  return { pending, dockerPackages, dpkgBroken: !!audit, audit };
}

// GET /api/system-updates/check. `exec` behaves like server.js' _exec():
// it resolves with stdout as a string (older code destructured
// `{ stdout }` from it, which made the count always "?").
async function runCheck(exec, pm, image) {
  const nsCmd = helperCommand(checkScript(pm));
  try {
    const res = await exec('docker', ['run', '--rm', '--privileged', '--pid=host', image, 'sh', '-c', nsCmd]);
    const stdout = typeof res === 'string' ? res : res?.stdout;
    return { pkgMgr: pm, ...parseCheckOutput(stdout) };
  } catch (e) {
    return { pkgMgr: pm, pending: '?', dockerPackages: [], dpkgBroken: false, audit: '', error: e.message };
  }
}

function parseStatus(text) {
  const kv = {};
  for (const line of String(text || '').split('\n')) {
    const i = line.indexOf('=');
    if (i > 0) kv[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  const ts = (v) => (/^\d+$/.test(v || '') ? Number(v) * 1000 : null);
  return {
    unit: kv.unit || null,
    started: ts(kv.started),
    finished: ts(kv.finished),
    exit: /^-?\d+$/.test(kv.exit || '') ? Number(kv.exit) : null,
  };
}

function journalScript(unit, lines = 400) {
  return `journalctl -u ${unit} -n ${Math.max(1, Math.min(5000, lines | 0))} --no-pager -o short-iso 2>&1 || true`;
}

module.exports = {
  shQuote, UNITS, STATUS_DIR, EXIT_DPKG_BROKEN, DOCKER_PACKAGES,
  checkScript, upgradeScript, dockerUpgradeScript, repairScript,
  withStatus, helperCommand, parseCheckOutput, runCheck, parseStatus, journalScript,
};
