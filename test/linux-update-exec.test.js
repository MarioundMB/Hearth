'use strict';

// Executes the generated host commands in a real POSIX shell with stub
// programs (nsenter, systemd-run, systemd-cat, apt-get, dpkg, …), so the
// quoting across the nested `sh -c` layers, the hold/unhold of Docker
// packages, the status file and the exit codes are checked for real.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const lu = require('../lib/linux-update');

const hasSh = spawnSync('sh', ['-c', 'exit 0']).status === 0
  && spawnSync('sh', ['-c', 'echo x | tee -p /dev/null >/dev/null']).status === 0;

const STUBS = {
  // nsenter -t 1 -m -u -n -i -- <cmd...>
  nsenter: 'while [ "$1" != "--" ]; do shift; done; shift; exec "$@"',
  // systemd-run --unit=X ... sh -c <script>
  'systemd-run': 'echo "systemd-run $*" | head -c 80 >> "$LOG"; echo >> "$LOG"; while [ "$1" != "sh" ]; do shift; done; exec "$@"',
  systemctl: 'exit 0',
  'systemd-cat': 'cat >> "$JOURNAL"',
  dpkg: 'if [ "$1" = "--audit" ]; then printf "%s" "$DPKG_AUDIT"; exit 0; fi; echo "dpkg $*" >> "$LOG"',
  'dpkg-query': 'case "$*" in *docker-ce*|*containerd.io*) printf "install ok installed";; *) exit 1;; esac',
  'apt-mark': 'echo "apt-mark $*" >> "$LOG"; [ "$1" = showhold ] && printf "%s" "$HELD"; exit 0',
  'apt-get': 'echo "apt-get $*" >> "$LOG"; case "$*" in *upgrade*) echo "upgrading…"; exit ${APT_RC:-0};; esac; exit 0',
};

function sandbox({ withSystemd = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-apt-'));
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  for (const [name, body] of Object.entries(STUBS)) {
    if (!withSystemd && /^systemd/.test(name)) continue;
    const f = path.join(bin, name);
    fs.writeFileSync(f, `#!/bin/sh\n${body}\n`);
    fs.chmodSync(f, 0o755);
  }
  const statusDir = path.join(dir, 'status').replace(/\\/g, '/');
  // Fake "systemd is PID 1" marker, so a real systemd on the test machine
  // (e.g. the CI runner) never decides which branch runs.
  const systemdMarker = path.join(dir, 'run-systemd-system').replace(/\\/g, '/');
  if (withSystemd) fs.mkdirSync(systemdMarker);
  const run = (cmd, env = {}) => {
    const r = spawnSync('sh', ['-c', cmd], {
      env: {
        ...process.env,
        PATH: `${bin}${path.delimiter}${withSystemd ? '' : ''}${process.env.PATH}`,
        LOG: path.join(dir, 'log'), JOURNAL: path.join(dir, 'journal'),
        DPKG_AUDIT: '', HELD: '', APT_RC: '0', ...env,
      },
      encoding: 'utf8',
    });
    const read = (f) => { try { return fs.readFileSync(path.join(dir, f), 'utf8'); } catch (_) { return ''; } };
    return { code: r.status, out: (r.stdout || '') + (r.stderr || ''), log: read('log'), journal: read('journal'),
      status: lu.parseStatus(read('status/hearth-apt-upgrade.status')), held: read('status/apt-held-by-hearth') };
  };
  const cmd = (script, unit = 'hearth-apt-upgrade') => lu.helperCommand(script, { unit, statusDir, systemdMarker });
  return { run, statusDir, cmd };
}

test('upgrade via systemd-run: holds Docker, unholds afterwards, logs to journal and caller', { skip: !hasSh }, () => {
  const sb = sandbox();
  const cmd = sb.cmd(lu.upgradeScript('apt', { excludeDocker: true, statusDir: sb.statusDir }));
  const r = sb.run(cmd);
  assert.equal(r.code, 0, r.out);
  assert.match(r.log, /systemd-run --unit=hearth-apt-upgrade --collect --wait --pipe/);
  assert.match(r.log, /apt-mark hold docker-ce docker-ce-cli containerd\.io/);
  assert.match(r.log, /apt-get upgrade -y -o Dpkg::Options::=--force-confdef/);
  assert.match(r.log, /apt-mark unhold docker-ce docker-ce-cli containerd\.io/);
  assert.ok(r.log.indexOf('apt-mark hold') < r.log.indexOf('apt-get upgrade'));
  assert.match(r.out, /upgrading…/, 'live output reaches the caller');
  assert.match(r.journal, /upgrading…/, 'output reaches the unit journal');
  assert.equal(r.status.exit, 0);
  assert.ok(r.status.started && r.status.finished);
  assert.equal(r.held, '', 'hold record removed');
});

test('a package the admin already held is neither held nor unheld by Hearth', { skip: !hasSh }, () => {
  const sb = sandbox();
  const cmd = sb.cmd(lu.upgradeScript('apt', { statusDir: sb.statusDir }), 'hearth-apt-upgrade');
  const r = sb.run(cmd, { HELD: 'docker-ce' });
  assert.equal(r.code, 0, r.out);
  assert.match(r.log, /apt-mark hold docker-ce-cli containerd\.io\n/);
  assert.match(r.log, /apt-mark unhold docker-ce-cli containerd\.io\n/);
});

test('broken dpkg: run stops before apt with the dedicated exit code', { skip: !hasSh }, () => {
  const sb = sandbox();
  const cmd = sb.cmd(lu.upgradeScript('apt', { statusDir: sb.statusDir }), 'hearth-apt-upgrade');
  const r = sb.run(cmd, { DPKG_AUDIT: 'The following packages are only half configured:\n docker-ce' });
  assert.equal(r.code, lu.EXIT_DPKG_BROKEN, r.out);
  assert.doesNotMatch(r.log, /apt-get/);
  assert.match(r.out, /half configured/);
  assert.equal(r.status.exit, lu.EXIT_DPKG_BROKEN);
});

test('apt failure exit code is passed through and holds are released', { skip: !hasSh }, () => {
  const sb = sandbox();
  const cmd = sb.cmd(lu.upgradeScript('apt', { statusDir: sb.statusDir }), 'hearth-apt-upgrade');
  const r = sb.run(cmd, { APT_RC: '100' });
  assert.equal(r.code, 100, r.out);
  assert.equal(r.status.exit, 100);
  assert.match(r.log, /apt-mark unhold/);
});

test('without systemd the script runs directly and still writes the status file', { skip: !hasSh }, () => {
  const sb = sandbox({ withSystemd: false });
  const cmd = sb.cmd(lu.upgradeScript('apt', { statusDir: sb.statusDir }), 'hearth-apt-upgrade');
  const r = sb.run(cmd);
  assert.equal(r.code, 0, r.out);
  assert.doesNotMatch(r.log, /systemd-run/);
  assert.match(r.log, /apt-get upgrade/);
  assert.equal(r.status.exit, 0);
});

test('repair: policy-rc.d is in place during dpkg --configure -a and gone afterwards', { skip: !hasSh }, () => {
  // Point the script at a sandbox path instead of /usr/sbin/policy-rc.d.
  const sb = sandbox();
  const dir = path.dirname(sb.statusDir);
  const policy = path.join(dir, 'policy-rc.d').replace(/\\/g, '/');
  const script = lu.repairScript().replace('P=/usr/sbin/policy-rc.d', `P=${policy}`);
  fs.writeFileSync(path.join(dir, 'bin', 'dpkg'),
    `#!/bin/sh\nif [ "$1" = "--audit" ]; then exit 0; fi\necho "dpkg $* policy=$(cat ${policy} | tail -n1)" >> "$LOG"\n`);
  const r = sb.run(sb.cmd(script, 'hearth-apt-repair'));
  assert.equal(r.code, 0, r.out);
  assert.match(r.log, /dpkg --force-confdef --force-confold --configure -a policy=exit 101/);
  assert.match(r.log, /apt-get -f install -y/);
  assert.equal(fs.existsSync(policy), false, 'policy-rc.d removed again');
});

test('caller disappears mid-run (Docker restart): apt finishes, rest of the output still reaches the journal', { skip: !hasSh }, () => {
  const sb = sandbox();
  const dir = path.dirname(sb.statusDir);
  // systemd ignores SIGPIPE for services (IgnoreSIGPIPE=yes); so does the stub.
  fs.writeFileSync(path.join(dir, 'bin', 'systemd-run'),
    '#!/bin/sh\ntrap "" PIPE\nwhile [ "$1" != "sh" ]; do shift; done; exec "$@"\n');
  fs.writeFileSync(path.join(dir, 'bin', 'apt-get'),
    '#!/bin/sh\necho "apt-get $*" >> "$LOG"\ncase "$*" in *upgrade*) echo first; sleep 1; echo after-caller-gone; echo done-ok >> "$LOG";; esac\nexit 0\n');
  const cmd = sb.cmd(lu.upgradeScript('apt', { statusDir: sb.statusDir }), 'hearth-apt-upgrade');
  // `head -n1` closes the pipe after the first line, like a killed helper container.
  const r = sb.run(`(${cmd}) | head -n1; sleep 2`);
  assert.match(r.log, /done-ok/, 'apt ran to the end');
  assert.match(r.journal, /after-caller-gone/, 'later output still in the journal');
  assert.equal(r.status.exit, 0);
  assert.match(r.log, /apt-mark unhold/);
});
