'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const lu = require('../lib/linux-update');

// ── Issue #1: apt runs in the helper container's cgroup ──
test('apt runs in its own host systemd unit, so a Docker restart cannot kill it', () => {
  const cmd = lu.helperCommand(lu.upgradeScript('apt', { excludeDocker: true }), { unit: 'hearth-apt-upgrade' });
  assert.match(cmd, /systemd-run --unit=hearth-apt-upgrade --collect --wait --pipe/);
});

test('the unit output also goes to the journal (journalctl -u hearth-apt-upgrade)', () => {
  const cmd = lu.helperCommand(lu.upgradeScript('apt', {}), { unit: 'hearth-apt-upgrade' });
  assert.match(cmd, /systemd-cat/);
  assert.match(cmd, /tee -p/);
});

test('hosts without systemd fall back to running the script directly', () => {
  const cmd = lu.helperCommand('echo hi', { unit: 'hearth-apt-upgrade' });
  assert.match(cmd, /command -v systemd-run/);
  assert.match(cmd, /\[ -d \/run\/systemd\/system \]/);
});

// ── Docker packages excluded by default ──
test('Docker packages are held back during the automatic run (default)', () => {
  const s = lu.upgradeScript('apt', { excludeDocker: true });
  for (const p of ['docker-ce', 'docker-ce-cli', 'containerd.io']) assert.ok(s.includes(p), p);
  assert.match(s, /apt-mark hold/);
  assert.match(s, /apt-mark unhold/);
});

test('Docker packages are upgraded too when the exclusion is off', () => {
  const s = lu.upgradeScript('apt', { excludeDocker: false });
  assert.doesNotMatch(s, /apt-mark hold/);
});

test('dnf and pacman exclude Docker packages with their own flags', () => {
  assert.match(lu.upgradeScript('dnf', { excludeDocker: true }), /--exclude=docker-ce/);
  assert.match(lu.upgradeScript('pacman', { excludeDocker: true }), /--ignore docker/);
});

// ── dpkg --audit before every run ──
test('apt checks dpkg --audit before upgrading and stops with a dedicated exit code', () => {
  const s = lu.upgradeScript('apt', { excludeDocker: true });
  const audit = s.indexOf('dpkg --audit');
  const upgrade = s.indexOf('apt-get upgrade');
  assert.ok(audit >= 0 && audit < upgrade, 'dpkg --audit must come before apt-get upgrade');
  assert.ok(s.includes(`exit ${lu.EXIT_DPKG_BROKEN}`));
});

test('apt never waits for a conffile prompt', () => {
  const s = lu.upgradeScript('apt', { excludeDocker: true });
  assert.match(s, /--force-confdef/);
  assert.match(s, /--force-confold/);
});

test('repair script guards with policy-rc.d (exit 101) and restores it', () => {
  const s = lu.repairScript();
  assert.match(s, /exit 101/);
  assert.match(s, /\/usr\/sbin\/policy-rc\.d/);
  assert.match(s, /dpkg .*--configure -a/);
  assert.match(s, /apt-get .*-f install/);
  assert.match(s, /trap /);
});

test('Docker-only update upgrades exactly the Docker packages', () => {
  const s = lu.dockerUpgradeScript('apt');
  assert.match(s, /--only-upgrade/);
  assert.match(s, /docker-ce/);
});

// ── Bug: the check endpoint always reported "?" ──
test('runCheck reads the pending count from the helper output', async () => {
  const fakeExec = async () => 'Hit:1 http://deb\nPENDING:7\nDOCKER:docker-ce containerd.io\n'; // like _exec(): a string
  const r = await lu.runCheck(fakeExec, 'apt', 'img');
  assert.equal(r.pending, 7);
  assert.deepEqual(r.dockerPackages, ['docker-ce', 'containerd.io']);
});

test('runCheck reports a broken dpkg state', async () => {
  const fakeExec = async () => 'PENDING:0\nDOCKER:\nAUDIT_BEGIN\nThe following packages are only half configured:\n docker-ce\nAUDIT_END\n';
  const r = await lu.runCheck(fakeExec, 'apt', 'img');
  assert.equal(r.dpkgBroken, true);
  assert.match(r.audit, /docker-ce/);
});

test('status file of the last run is parsed', () => {
  const st = lu.parseStatus('unit=hearth-apt-upgrade\nstarted=1765500000\nfinished=1765500300\nexit=0\n');
  assert.deepEqual(st, { unit: 'hearth-apt-upgrade', started: 1765500000000, finished: 1765500300000, exit: 0 });
  assert.equal(lu.parseStatus('').started, null);
});
