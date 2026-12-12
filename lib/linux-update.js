'use strict';

// Shell commands for the Linux package update on the host.
//
// NOTE: this is the v1.5.65 behaviour, extracted verbatim from server.js.

const shQuote = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;

function checkScript(pm) {
  switch (pm) {
    case 'apt':    return "apt-get -qq update 2>/dev/null; C=$(apt-get -s upgrade 2>/dev/null | grep -c '^Inst' || echo 0); echo PENDING:$C";
    case 'dnf':    return "dnf check-update -q 2>/dev/null; C=$(dnf list updates 2>/dev/null | grep -vc '^$' || echo 0); echo PENDING:$C";
    case 'yum':    return "yum check-update -q 2>/dev/null; R=$?; [ $R -eq 100 ] && echo PENDING:many || echo PENDING:0";
    case 'pacman': return "pacman -Qu 2>/dev/null | wc -l | awk '{print \"PENDING:\"$1}'";
    case 'zypper': return "zypper lu 2>/dev/null | grep -c '|' | awk '{print \"PENDING:\"$1}' || echo PENDING:0";
    default:       return 'echo PENDING:?';
  }
}

function upgradeScript(pm /* , opts */) {
  switch (pm) {
    case 'apt':    return 'DEBIAN_FRONTEND=noninteractive apt-get update -q && DEBIAN_FRONTEND=noninteractive apt-get upgrade -y';
    case 'dnf':    return 'dnf upgrade -y';
    case 'yum':    return 'yum upgrade -y';
    case 'pacman': return 'pacman -Syu --noconfirm';
    case 'zypper': return 'zypper update -y';
    default:       return null;
  }
}

// The command handed to the privileged helper container (`sh -c <this>`).
function helperCommand(script /* , opts */) {
  return `nsenter -t 1 -m -u -n -i -- sh -c ${shQuote(script)}`;
}

// GET /api/system-updates/check: `exec` is server.js' _exec(), which
// resolves with the trimmed stdout STRING.
async function runCheck(exec, pm, image) {
  const nsCmd = helperCommand(checkScript(pm));
  try {
    const { stdout } = await exec('docker', ['run', '--rm', '--privileged', '--pid=host', image, 'sh', '-c', nsCmd]);
    const m = stdout.match(/PENDING:(\w+)/);
    const raw = m ? m[1] : '?';
    const pending = /^\d+$/.test(raw) ? Number(raw) : raw;
    return { pkgMgr: pm, pending };
  } catch (e) {
    return { pkgMgr: pm, pending: '?', error: e.message };
  }
}

module.exports = { shQuote, checkScript, upgradeScript, helperCommand, runCheck };
