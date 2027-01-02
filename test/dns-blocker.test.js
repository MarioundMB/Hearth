'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const d = require('../lib/dns-blocker');

const ROUTE = `Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT
wlan0\t00000000\t0100A8C0\t0003\t0\t0\t600\t00000000\t0\t0\t0
eth0\t00000000\t0100A8C0\t0003\t0\t0\t100\t00000000\t0\t0\t0
eth0\t0000A8C0\t00000000\t0001\t0\t0\t100\t00FFFFFF\t0\t0\t0
`;

test('Standardroute: Karte mit kleinster Metrik, Gateway lesbar', () => {
  assert.deepEqual(d.parseDefaultRoute(ROUTE), { iface: 'eth0', gateway: '192.168.0.1' });
  assert.equal(d.parseDefaultRoute(''), null);
});

test('LAN-Adressen: IPv4 der Route, ULA nur wenn eindeutig, nie die öffentliche IPv6', () => {
  const v4 = { family: 'IPv4', address: '192.168.0.10', internal: false };
  const v6 = (address) => ({ family: 'IPv6', address, internal: false });
  const route = { iface: 'eth0', gateway: '192.168.0.1' };
  const lan = (...a) => d.lanAddresses({ eth0: [v4, ...a], docker0: [{ family: 'IPv4', address: '172.17.0.1' }] }, route);
  assert.deepEqual(lan(v6('2a02:1::5')), { ip: '192.168.0.10', ip6: null, gateway: '192.168.0.1' });
  assert.equal(lan(v6('fd00::5')).ip6, 'fd00::5');
  assert.equal(lan(v6('fd00::1234:5678:9abc:def0'), v6('fd00::aaaa:bbbb:cccc:dddd')).ip6, null);
  assert.equal(lan(v6('fd00::1234:5678:9abc:def0'), v6('fd00::11:22ff:fe33:4455')).ip6, 'fd00::11:22ff:fe33:4455');
  assert.equal(d.lanAddresses({}, null).ip, null);
});

test('Domains: Adressen und Wildcards werden zur Domain, Unsinn wird abgelehnt', () => {
  assert.equal(d.normalizeDomain(' https://Ads.Example.com/x?y=1 '), 'ads.example.com');
  assert.equal(d.normalizeDomain('*.werbung.de'), 'werbung.de');
  assert.equal(d.normalizeDomain('müller.de'), 'xn--mller-kva.de');
  for (const bad of ['', 'localhost', '1.2.3.4', '||x.de^', 'a b.de', 'x.de\n||y.de^', 'javascript:alert(1)']) assert.equal(d.normalizeDomain(bad), null, bad);
});

test('Upstreams: Formate, Anzahl, Fehler', () => {
  assert.deepEqual(d.parseUpstreams('https://dns.example/dns-query\ntls://1.1.1.1, 9.9.9.9 2620:fe::fe').list.length, 4);
  assert.equal(d.parseUpstreams('').error, 'empty');
  assert.equal(d.parseUpstreams('[/x/]1.1.1.1').error, 'format');
  assert.equal(d.parseUpstreams(Array(9).fill('1.1.1.1').join(' ')).error, 'many');
});

test('Regeln: eine pro Domain, fremde Regeln bleiben', () => {
  let r = ['# Notiz', '||x.de^$client=1.2.3.4', '||ads.de^'];
  r = d.changeRules(r, 'ads.de', 'allow');
  assert.deepEqual(r, ['# Notiz', '||x.de^$client=1.2.3.4', '@@||ads.de^$important']);
  r = d.changeRules(r, 'neu.de', 'block');
  assert.deepEqual(d.splitRules(r), { block: ['neu.de'], allow: ['ads.de'], other: ['# Notiz', '||x.de^$client=1.2.3.4'] });
  assert.deepEqual(d.changeRules(r, 'ads.de', 'remove').includes('@@||ads.de^$important'), false);
});

test('Container: Weboberfläche nur auf 127.0.0.1, kein hearth.self', () => {
  const s = d.containerSpec({ webPort: 4600, tz: 'Europe/Berlin' });
  assert.equal(s.Cmd.at(-1), '127.0.0.1:4600');
  assert.equal(s.HostConfig.NetworkMode, 'host');
  assert.equal(s.Labels['hearth.self'], undefined);
});

test('DNS-Einstellungen: kein gemeinsames Limit fürs Heimnetz, nur private Clients', () => {
  const c = d.dnsConfig({ upstream: 'quad9', gateway: '192.168.0.1' });
  assert.equal(c.ratelimit, 0);
  assert.ok(c.upstream_dns.includes('[/fritz.box/]192.168.0.1'));
  const a = d.accessConfig(['192.168.0.0/24']);
  assert.ok(a.allowed_clients.length > 5);
  assert.ok(!a.allowed_clients.some((x) => /^(0\.0\.0\.0|::)\/0$/.test(x)));
});

test('DNS-Adresse in AdGuardHome.yaml ersetzen, sonst nichts', { skip: process.platform === 'win32' }, () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-dns-')), 'c.yaml');
  const yaml = (hosts) => `http:\n  address: 127.0.0.1:4553\ndns:\n  bind_hosts:\n${hosts}  ratelimit_whitelist: []\n  trusted_proxies:\n    - 127.0.0.0/8\n`;
  fs.writeFileSync(file, yaml('    - 192.168.0.10\n    - fd00::9\n'));
  execFileSync('sh', ['-c', d.bindHostsScript(['192.168.0.20', 'fd00::1'], file)]);
  assert.equal(fs.readFileSync(file, 'utf8'), yaml('    - "192.168.0.20"\n    - "fd00::1"\n'));
  assert.throws(() => d.bindHostsScript(['1.1.1.1"; rm -rf /']));
  assert.throws(() => d.bindHostsScript([]));
});

test('jeder Text der Seite ist in allen neun Sprachen übersetzt', () => {
  const pub = path.join(__dirname, '..', 'public');
  const js = fs.readFileSync(path.join(pub, 'js', 'dns-blocker.js'), 'utf8');
  const html = fs.readFileSync(path.join(pub, 'admin.html'), 'utf8');
  const i18n = fs.readFileSync(path.join(pub, 'js', 'i18n.js'), 'utf8');
  const keys = new Set([
    ...[...js.matchAll(/'(dns\.[A-Za-z0-9]+)'/g)].map((m) => m[1]),
    ...[...html.matchAll(/data-i18n[a-z-]*="(dns\.[A-Za-z0-9]+)"/g)].map((m) => m[1]),
    ...d.SUGGESTED_LISTS.map((s) => `dns.l.${s.id}`), 'tasks.kind.dns-setup', 'tasks.step.dnsConfigure',
  ]);
  assert.ok(keys.size > 80);
  for (const k of keys) assert.equal(i18n.split(`"${k}": `).length - 1, 9, k);
});
