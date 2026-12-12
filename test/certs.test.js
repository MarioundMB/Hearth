'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const certs = require('../lib/certs');

const FIX = path.join(__dirname, 'fixtures', 'certs');
const pem = (n) => fs.readFileSync(path.join(FIX, `${n}.pem`), 'utf8');

// Fixture certificates (test/fixtures/certs), signed by a test CA:
//   wildcard.pem   *.example.com, example.com   valid until 2126
//   san.pem        a.example.com, b.example.com valid until 2109
//   expired.pem    c.example.com                expired 2021
//   selfsigned.pem d.example.com                self-signed

test('readCert reads names, expiry and self-signed flag', () => {
  const w = certs.readCert(pem('wildcard'));
  assert.deepEqual(w.names.sort(), ['*.example.com', 'example.com']);
  assert.equal(w.selfSigned, false);
  assert.ok(w.notAfter.getFullYear() > 2100);
  assert.equal(certs.readCert(pem('selfsigned')).selfSigned, true);
  assert.equal(certs.readCert('not a cert'), null);
});

test('a wildcard covers exactly one label', () => {
  assert.ok(certs.nameCovers('*.example.com', 'seerr.example.com'));
  assert.ok(certs.nameCovers('*.example.com', 'SEERR.Example.com'));
  assert.ok(!certs.nameCovers('*.example.com', 'example.com'));
  assert.ok(!certs.nameCovers('*.example.com', 'a.b.example.com'));
  assert.ok(!certs.nameCovers('*.example.com', 'badexample.com'));
  assert.ok(certs.nameCovers('*.example.com', '*.example.com') === true);
  assert.ok(certs.nameCovers('a.example.com', 'a.example.com'));
});

function certDir(entries) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-certs-'));
  for (const [ref, fixture] of Object.entries(entries)) {
    fs.mkdirSync(path.join(dir, ref), { recursive: true });
    fs.writeFileSync(path.join(dir, ref, 'cert.pem'), pem(fixture));
    fs.writeFileSync(path.join(dir, ref, 'key.pem'), 'KEY');
  }
  return dir;
}

test('scanCerts lists certificates with key, skips excluded and broken ones', () => {
  const dir = certDir({ 'wild.example.com': 'wildcard', 'a.example.com': 'san', _default: 'selfsigned' });
  fs.mkdirSync(path.join(dir, 'nokey'));
  fs.writeFileSync(path.join(dir, 'nokey', 'cert.pem'), pem('san'));
  fs.mkdirSync(path.join(dir, 'broken'));
  fs.writeFileSync(path.join(dir, 'broken', 'cert.pem'), 'garbage');
  fs.writeFileSync(path.join(dir, 'broken', 'key.pem'), 'KEY');
  const list = certs.scanCerts(dir, { exclude: ['_default'] });
  assert.deepEqual(list.map((c) => c.ref).sort(), ['a.example.com', 'wild.example.com']);
  const w = list.find((c) => c.ref === 'wild.example.com');
  assert.equal(w.wildcard, true);
  assert.ok(w.daysLeft > 30000);
});

test('matchCerts suggests the wildcard for a new subdomain', () => {
  const dir = certDir({ 'wild.example.com': 'wildcard', 'a.example.com': 'san', 'c.example.com': 'expired', 'd.example.com': 'selfsigned' });
  const all = certs.scanCerts(dir);
  assert.deepEqual(certs.matchCerts(all, ['seerr.example.com']).map((c) => c.ref), ['wild.example.com']);
  // a.example.com: both the wildcard and the SAN cert fit, wildcard first
  assert.deepEqual(certs.matchCerts(all, ['a.example.com']).map((c) => c.ref), ['wild.example.com', 'a.example.com']);
  // a + b only in the SAN cert … and the wildcard
  assert.deepEqual(certs.matchCerts(all, ['a.example.com', 'b.example.com']).map((c) => c.ref), ['wild.example.com', 'a.example.com']);
  // expired and self-signed certificates are never suggested
  assert.deepEqual(certs.matchCerts(all, ['c.example.com']).map((c) => c.ref), ['wild.example.com']);
  assert.deepEqual(certs.matchCerts(all, ['d.example.com']).map((c) => c.ref), ['wild.example.com']);
  // nothing fits a deeper name or another domain
  assert.deepEqual(certs.matchCerts(all, ['x.y.example.com']), []);
  assert.deepEqual(certs.matchCerts(all, ['other.org']), []);
  assert.deepEqual(certs.matchCerts(all, ['a.example.com', 'other.org']), []);
});

test('a certificate about to expire ranks behind one with time left', () => {
  const list = [
    { ref: 'wild-old', names: ['*.example.com'], wildcard: true, selfSigned: false, daysLeft: 3 },
    { ref: 'single', names: ['a.example.com'], wildcard: false, selfSigned: false, daysLeft: 80 },
  ];
  assert.deepEqual(certs.matchCerts(list, ['a.example.com']).map((c) => c.ref), ['single', 'wild-old']);
});

test('validRef rejects path tricks', () => {
  assert.ok(certs.validRef('a.example.com'));
  assert.ok(certs.validRef('*.example.com'));
  for (const bad of ['..', '../etc', 'a/b', 'a\\b', '', '.hidden', 'a..b', null, 5]) {
    assert.ok(!certs.validRef(bad), String(bad));
  }
});
