#!/usr/bin/env node
'use strict';

// Stands in for rclone in the backup tests (HEARTH_RCLONE). A remote
// "name:path" is the folder $FAKE_RCLONE_ROOT/name/path. Every call is
// written to $FAKE_RCLONE_ROOT/calls.log (one JSON line, stdin length only).
// $FAKE_RCLONE_ROOT/fail.json: { "<command>": "message" } makes it fail.
//
// iCloud sign-in: `config update <name> …` answers with the 2FA question,
// `--continue --state 2fa_do --result 123456` finishes it.

const fs = require('fs');
const path = require('path');

const root = process.env.FAKE_RCLONE_ROOT;
// `node --test` also loads files under test/helpers: nothing to do then.
if (!root) process.exit(0);
const argv = process.argv.slice(2);
const conf = argv[argv.indexOf('--config') + 1];
const args = argv.filter((a, i) => a !== '--config' && argv[i - 1] !== '--config' && !a.startsWith('--ask-password'));
const cmd = args[0];

function readStdin() {
  return new Promise((resolve) => {
    const parts = [];
    process.stdin.on('data', (d) => parts.push(d));
    process.stdin.on('end', () => resolve(Buffer.concat(parts)));
  });
}
function local(spec) {
  const i = spec.indexOf(':');
  return path.join(root, spec.slice(0, i), spec.slice(i + 1));
}
function die(msg) {
  process.stderr.write(`2026/12/13 03:00:00 ERROR : ${msg}\n`);
  process.exit(1);
}

(async () => {
  const input = ['obscure', 'rcat'].includes(cmd) ? await readStdin() : Buffer.alloc(0);
  fs.appendFileSync(path.join(root, 'calls.log'), JSON.stringify({ args, stdin: input.length }) + '\n');
  let fail = {};
  try { fail = JSON.parse(fs.readFileSync(path.join(root, 'fail.json'), 'utf8')); } catch (_) { /* none */ }
  if (fail[cmd]) die(fail[cmd]);

  switch (cmd) {
    case 'version':
      process.stdout.write('rclone v1.72.0\n- os/version: fake\n');
      break;
    case 'obscure':
      process.stdout.write('obs-' + input.toString('base64url') + '\n');
      break;
    case 'mkdir':
      fs.mkdirSync(local(args[1]), { recursive: true });
      break;
    case 'lsjson': {
      const dir = local(args[args.length - 1]);
      let list = [];
      try { list = fs.readdirSync(dir).filter((n) => fs.statSync(path.join(dir, n)).isFile()); } catch (_) { die('directory not found'); }
      process.stdout.write(JSON.stringify(list.map((n) => ({ Path: n, Name: n, Size: fs.statSync(path.join(dir, n)).size, ModTime: '2026-12-13T03:00:00Z', IsDir: false }))));
      break;
    }
    case 'rcat': {
      const f = local(args[1]);
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, input);
      break;
    }
    case 'deletefile':
      try { fs.unlinkSync(local(args[1])); } catch (_) { die('object not found'); }
      break;
    case 'config': {
      // config update <name> [k=v] [--continue --state S --result R] --non-interactive
      const text = fs.readFileSync(conf, 'utf8');
      if (!/type = iclouddrive/.test(text)) die('not an iclouddrive remote');
      const ci = args.indexOf('--continue');
      if (ci < 0) {
        process.stdout.write(JSON.stringify({ State: '2fa_do', Option: { Name: 'config_2fa', Help: 'Two-factor authentication: please enter your 2FA code' }, Error: '', Result: '' }, null, '\t') + '\n');
        break;
      }
      const state = args[args.indexOf('--state') + 1];
      const result = args[args.indexOf('--result') + 1];
      if (state !== '2fa_do') die('unknown state ' + state);
      if (result !== '123456') {
        process.stdout.write(JSON.stringify({ State: '2fa_do', Option: { Name: 'config_2fa' }, Error: 'Invalid 2FA code', Result: '' }) + '\n');
        break;
      }
      fs.appendFileSync(conf, 'trust_token = fake-trust\n');
      process.stdout.write(JSON.stringify({ State: '', Option: null, Error: '', Result: '' }) + '\n');
      break;
    }
    default:
      die('unknown command ' + cmd);
  }
})();
