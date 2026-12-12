'use strict';

const nodeFs = require('fs');
const path = require('path');
const { X509Certificate } = require('crypto');

// Certificates Hearth already has (CERTS_DIR/<name>/{cert,key}.pem) and
// which of them can serve a set of domains, so a new proxy host can use an
// existing wildcard or SAN certificate instead of always requesting a new
// one from Let's Encrypt.

const REF_RE = /^(?:\*\.)?[A-Za-z0-9_](?:[A-Za-z0-9._-]{0,250})$/;
const DAY = 86400e3;

function validRef(ref) {
  return typeof ref === 'string' && REF_RE.test(ref) && !ref.includes('..');
}

// "DNS:a.example.com, DNS:*.example.com, IP Address:1.2.3.4" → names
function _sanNames(x509) {
  const out = [];
  for (const part of String(x509.subjectAltName || '').split(/,\s*/)) {
    const m = part.match(/^DNS:(.+)$/);
    if (m) out.push(m[1].trim().toLowerCase());
  }
  if (!out.length) {
    const cn = String(x509.subject || '').match(/CN=([^\n,]+)/);
    if (cn) out.push(cn[1].trim().toLowerCase());
  }
  return out;
}

// Parses a PEM certificate (the first one in a chain). null if unreadable.
function readCert(pem) {
  let x509;
  try { x509 = new X509Certificate(pem); } catch (_) { return null; }
  const issuer = String(x509.issuer || '');
  let selfSigned = false;
  try { selfSigned = issuer === String(x509.subject || '') && x509.verify(x509.publicKey); } catch (_) { selfSigned = issuer === String(x509.subject || ''); }
  return {
    names: _sanNames(x509),
    notAfter: new Date(x509.validTo),
    notBefore: new Date(x509.validFrom),
    issuer: (issuer.match(/(?:^|\n)O=([^\n]+)/) || issuer.match(/CN=([^\n]+)/) || [, issuer])[1].trim(),
    selfSigned,
    isLE: /Let's Encrypt/i.test(issuer),
  };
}

// Does one certificate name cover a host? A wildcard covers exactly one
// label: *.example.com covers a.example.com, not example.com and not
// a.b.example.com.
function nameCovers(name, host) {
  name = String(name).toLowerCase(); host = String(host).toLowerCase().replace(/\.$/, '');
  if (name === host) return true;
  if (!name.startsWith('*.')) return false;
  const suffix = name.slice(1);                       // ".example.com"
  if (!host.endsWith(suffix)) return false;
  const label = host.slice(0, -suffix.length);
  return label.length > 0 && !label.includes('.') && label !== '*';
}

function covers(cert, domains) {
  return domains.every((d) => cert.names.some((n) => nameCovers(n, d)));
}

// All certificates in certsDir. exclude: directory names to skip.
function scanCerts(certsDir, { fs = nodeFs, exclude = [], now = Date.now() } = {}) {
  let entries = [];
  try { entries = fs.readdirSync(certsDir); } catch (_) { return []; }
  const out = [];
  for (const ref of entries) {
    if (exclude.includes(ref) || !validRef(ref)) continue;
    const certFile = path.join(certsDir, ref, 'cert.pem');
    const keyFile = path.join(certsDir, ref, 'key.pem');
    let pem;
    try {
      if (!fs.existsSync(keyFile)) continue;
      pem = fs.readFileSync(certFile, 'utf8');
    } catch (_) { continue; }
    const c = readCert(pem);
    if (!c) continue;
    out.push({
      ref, ...c,
      notAfter: c.notAfter.toISOString(), notBefore: c.notBefore.toISOString(),
      daysLeft: Math.floor((c.notAfter.getTime() - now) / DAY),
      wildcard: c.names.some((n) => n.startsWith('*.')),
    });
  }
  return out;
}

// Certificates that can serve all domains: trusted (not self-signed), still
// valid, best first. A certificate with at least 7 days left beats one
// about to run out; among those, wildcard before single-name (it keeps
// working when hosts are added), then the longest remaining validity.
function matchCerts(certs, domains) {
  const wanted = (domains || []).map((d) => String(d).trim().toLowerCase()).filter(Boolean);
  if (!wanted.length) return [];
  return certs
    .filter((c) => !c.selfSigned && c.daysLeft > 0 && covers(c, wanted))
    .sort((a, b) => (b.daysLeft >= 7) - (a.daysLeft >= 7)
      || b.wildcard - a.wildcard
      || b.daysLeft - a.daysLeft
      || a.ref.localeCompare(b.ref));
}

module.exports = { readCert, nameCovers, covers, scanCerts, matchCerts, validRef };
