'use strict';

// Ein falsches AdGuard Home (nur die Endpunkte, die Hearth nutzt) und ein
// falscher Docker-Socket, der den Container „hearth-dns“ als laufend meldet.

const http = require('node:http');
const path = require('node:path');

function startFakeAdGuard({ password }) {
  const auth = 'Basic ' + Buffer.from(`hearth:${password}`).toString('base64');
  const state = {
    protection: true, pause: 0, rules: ['# von Hand', '||alt.test^$client=1.2.3.4'], safe: false, dns: null, cleared: 0,
    log: { enabled: true, interval: 86400e3, anonymize_client_ip: true, ignored: [] },
    filters: [{ id: 1, url: 'https://adguardteam.github.io/HostlistsRegistry/assets/filter_1.txt', name: 'AdGuard DNS filter', enabled: true, rules_count: 1234 }],
    deadUpstreams: ['192.0.2.200:53'],
  };
  const calls = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const send = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(typeof body === 'string' ? body : JSON.stringify(body)); };
      if (req.headers.authorization !== auth) return send(401, 'nope');
      const [p, query] = req.url.replace(/^\/control/, '').split('?');
      const b = raw ? JSON.parse(raw) : null;
      calls.push({ method: req.method, path: p, query, body: b });
      const find = (u) => state.filters.findIndex((f) => f.url === u);
      switch (`${req.method} ${p}`) {
        case 'GET /status': return send(200, { version: 'v1.0.3', running: true, protection_enabled: state.protection, protection_disabled_duration: state.pause });
        case 'GET /stats': return send(200, { num_dns_queries: 200, num_blocked_filtering: 50, num_replaced_safebrowsing: 0, avg_processing_time: 0.012, top_blocked_domains: [{ 'ads.test': 30 }, { 'track.test': 20 }] });
        case 'GET /filtering/status': return send(200, { filters: state.filters, user_rules: state.rules, enabled: true });
        case 'GET /querylog/config': return send(200, state.log);
        case 'PUT /querylog/config/update': state.log = b; return send(200, '');
        case 'POST /querylog_clear': state.cleared++; return send(200, '');
        case 'GET /safebrowsing/status': return send(200, { enabled: state.safe });
        case 'POST /safebrowsing/enable': state.safe = true; return send(200, 'OK');
        case 'POST /safebrowsing/disable': state.safe = false; return send(200, 'OK');
        case 'POST /protection': state.protection = b.enabled; state.pause = b.duration || 0; return send(200, 'OK');
        case 'POST /filtering/set_rules': return setTimeout(() => { state.rules = b.rules; send(200, ''); }, 20);
        case 'POST /filtering/add_url':
          if (b.url.includes('kaputt')) return send(400, 'couldn\'t fetch filter');
          state.filters.push({ id: 9, url: b.url, name: b.name, enabled: true, rules_count: 5 }); return send(200, 'OK');
        case 'POST /filtering/set_url': state.filters[find(b.url)].enabled = b.data.enabled; return send(200, '');
        case 'POST /filtering/remove_url': state.filters.splice(find(b.url), 1); return send(200, 'OK');
        case 'POST /dns_config': state.dns = b; return send(200, '');
        case 'POST /test_upstream_dns': return send(200, Object.fromEntries(b.upstream_dns.map((u) => { const k = /^[\d.]+$/.test(u) ? `${u}:53` : u; return [k, state.deadUpstreams.includes(k) ? 'i/o timeout' : 'OK']; })));
        case 'GET /querylog': return send(200, { data: [
          { time: '2026-12-31T00:13:00+01:00', question: { name: 'ads.test', type: 'A' }, client: '192.168.0.0', reason: 'FilteredBlackList' },
          { time: '2026-12-31T00:12:00+01:00', question: { name: 'example.com', type: 'A' }, client: '192.168.0.0', reason: 'NotFilteredNotFound' },
        ] });
        default: return send(404, `no route ${req.method} ${p}`);
      }
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
    state, calls, base: `http://127.0.0.1:${server.address().port}`, stop: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }),
  })));
}

// container: { running } oder null (fehlt)
function startFakeDocker(dir) {
  const socket = path.join(dir, 'docker.sock');
  const state = { container: { running: true } };
  const server = http.createServer((req, res) => {
    const send = (s, b) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(b)); };
    if (/\/containers\/json/.test(req.url)) return send(200, []);
    if (/\/containers\/hearth-dns\/json/.test(req.url) && state.container) {
      return send(200, { Id: 'x', Name: '/hearth-dns', State: { Running: state.container.running, Restarting: false, StartedAt: new Date(Date.now() - 3600e3).toISOString() } });
    }
    send(404, { message: 'no such object' });
  });
  return new Promise((resolve) => server.listen(socket, () => resolve({ socket, state, stop: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }) })));
}

module.exports = { startFakeAdGuard, startFakeDocker };
