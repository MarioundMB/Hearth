'use strict';

// A fake Cloudflare API (just the endpoints Hearth uses) and a fake acme.sh
// that records which Cloudflare token/zone it was called with.

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

// zones: { [zoneId]: { name, token } }
function startFakeCloudflare(zones) {
  const records = {};           // zoneId → [{ id, type, name, content, proxied }]
  const calls = [];             // { method, path, token }
  let seq = 1;
  for (const id of Object.keys(zones)) records[id] = [];

  const send = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
  const denied = (res) => send(res, 403, { success: false, errors: [{ code: 10000, message: 'Authentication error' }] });

  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const token = (req.headers.authorization || '').replace(/^Bearer /, '');
      const p = req.url.replace(/^\/client\/v4/, '').split('?')[0];
      calls.push({ method: req.method, path: p, token });
      const body = raw ? JSON.parse(raw) : null;
      const known = Object.values(zones).some((z) => z.token === token);

      if (p === '/user/tokens/verify') {
        return known ? send(res, 200, { success: true, result: { status: 'active' } })
                     : send(res, 401, { success: false, errors: [{ code: 1000, message: 'Invalid API Token' }] });
      }
      let m = p.match(/^\/zones\/([^/]+)$/);
      if (m) {
        const z = zones[m[1]];
        if (!z || z.token !== token) return denied(res);
        return send(res, 200, { success: true, result: { id: m[1], name: z.name } });
      }
      m = p.match(/^\/zones\/([^/]+)\/dns_records(?:\/([^/]+))?$/);
      if (m) {
        const [, zid, rid] = m;
        const z = zones[zid];
        if (!z || z.token !== token) return denied(res);
        if (req.method === 'GET' && !rid) {
          const name = new URL(req.url, 'http://x').searchParams.get('name');
          return send(res, 200, { success: true, result: records[zid].filter((r) => !name || r.name === name) });
        }
        if (req.method === 'POST') {
          if (body.name !== z.name && !body.name.endsWith(`.${z.name}`)) {
            return send(res, 400, { success: false, errors: [{ code: 9005, message: 'Content for A record is invalid / name not in zone' }] });
          }
          const rec = { id: `rec${seq++}`, ...body };
          records[zid].push(rec);
          return send(res, 200, { success: true, result: rec });
        }
        const i = records[zid].findIndex((r) => r.id === rid);
        if (i < 0) return send(res, 404, { success: false, errors: [{ code: 81044, message: 'Record does not exist.' }] });
        if (req.method === 'PUT' || req.method === 'PATCH') { records[zid][i] = { ...records[zid][i], ...body }; return send(res, 200, { success: true, result: records[zid][i] }); }
        if (req.method === 'DELETE') { records[zid].splice(i, 1); return send(res, 200, { success: true, result: { id: rid } }); }
      }
      send(res, 404, { success: false, errors: [{ message: `fake CF: no route ${req.method} ${p}` }] });
    });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        base: `http://127.0.0.1:${server.address().port}`,
        records, calls,
        stop: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

// Writes a fake acme.sh into dir. Every call appends one JSON line to
// <dir>/acme-calls.jsonl with its args and the CF_* env it saw.
// --install-cert writes cert/key files (certPem, if given, else dummies).
// failIssue(true) makes --issue fail; delay(ms) slows --issue down.
function writeFakeAcme(dir, { certPem = null } = {}) {
  const script = path.join(dir, 'acme.sh');
  const fwd = (p) => p.replace(/\\/g, '/');
  const log = fwd(path.join(dir, 'acme-calls.jsonl'));
  const failFlag = fwd(path.join(dir, 'fail-issue'));
  const delayFile = fwd(path.join(dir, 'delay-ms'));
  const certSrc = certPem ? fwd(path.join(dir, 'issued.pem')) : '';
  if (certPem) fs.writeFileSync(path.join(dir, 'issued.pem'), certPem);
  fs.writeFileSync(script, `#!/bin/sh
node -e 'const fs=require("fs");fs.appendFileSync(process.argv[1], JSON.stringify({args:process.argv.slice(2),CF_Token:process.env.CF_Token||null,CF_Zone_ID:process.env.CF_Zone_ID||null})+"\\n")' "${log}" "$@"
case " $* " in
  *" --issue "*)
    if [ -f "${delayFile}" ]; then node -e 'setTimeout(()=>{}, +require("fs").readFileSync(process.argv[1],"utf8"))' "${delayFile}"; fi
    echo "[fake] Verifying: $3"
    if [ -f "${failFlag}" ]; then echo "[fake] Verify error: DNS problem: NXDOMAIN looking up TXT"; exit 1; fi
    echo "[fake] Cert success.";;
  *" --install-cert "*)
    while [ $# -gt 0 ]; do
      case "$1" in
        --fullchain-file) shift; if [ -n "${certSrc}" ]; then cp "${certSrc}" "$1"; else echo CERT > "$1"; fi;;
        --key-file) shift; echo KEY > "$1";;
      esac
      shift
    done;;
esac
exit 0
`);
  fs.chmodSync(script, 0o755);
  return {
    script,
    calls: () => { try { return fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse); } catch (_) { return []; } },
    failIssue: (on) => { if (on) fs.writeFileSync(path.join(dir, 'fail-issue'), '1'); else fs.rmSync(path.join(dir, 'fail-issue'), { force: true }); },
    delay: (ms) => { if (ms) fs.writeFileSync(path.join(dir, 'delay-ms'), String(ms)); else fs.rmSync(path.join(dir, 'delay-ms'), { force: true }); },
  };
}

module.exports = { startFakeCloudflare, writeFakeAcme };
