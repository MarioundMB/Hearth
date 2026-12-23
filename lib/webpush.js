'use strict';

// Web Push without a library: VAPID (RFC 8292) and message encryption
// "aes128gcm" (RFC 8291 / RFC 8188), with Node's crypto only.
//
// The VAPID key pair is created once and kept in DATA_DIR (file mode 0600).
// Only the public key ever leaves the server: the browser needs it to
// subscribe. The private key is never sent, logged or exported.

const crypto = require('crypto');
const nodeFs = require('fs');
const path = require('path');

const b64u = (buf) => Buffer.from(buf).toString('base64url');
const fromB64u = (s) => Buffer.from(String(s || ''), 'base64url');

// Node lässt führende Nullbytes des privaten Schlüssels weg (etwa jeder 256.
// ist dann nur 31 Byte lang). Auf 32 Byte auffüllen, der Wert bleibt derselbe.
function padPrivateKey(key) {
  const d = fromB64u(key);
  return d.length > 0 && d.length < 32 ? b64u(Buffer.concat([Buffer.alloc(32 - d.length), d])) : key;
}

function generateVapidKeys() {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  return { publicKey: b64u(ecdh.getPublicKey()), privateKey: padPrivateKey(b64u(ecdh.getPrivateKey())) };
}

function validVapid(v) {
  return !!v && fromB64u(v.publicKey).length === 65 && fromB64u(v.privateKey).length === 32;
}

// Reads the key pair from `file`, or creates and stores it.
function loadOrCreateVapid(file, { fs = nodeFs } = {}) {
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf8'));
    // Früher zu kurz gespeicherte Schlüssel weiterverwenden, sonst verlieren Geräte ihr Abo
    if (v && v.privateKey) v.privateKey = padPrivateKey(v.privateKey);
    if (validVapid(v)) return { publicKey: v.publicKey, privateKey: v.privateKey };
  } catch (_) { /* missing or broken → new pair */ }
  const v = generateVapidKeys();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify({ ...v, createdAt: new Date().toISOString() }), { mode: 0o600 });
  fs.renameSync(tmp, file);
  try { fs.chmodSync(file, 0o600); } catch (_) { /* Windows */ }
  return v;
}

function vapidKeyObject(vapid) {
  const pub = fromB64u(vapid.publicKey);
  return crypto.createPrivateKey({
    key: { kty: 'EC', crv: 'P-256', d: vapid.privateKey, x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33, 65)) },
    format: 'jwk',
  });
}

// Authorization header for one push service (aud = its origin).
function vapidAuth(endpoint, vapid, subject, { now = Date.now(), ttlSec = 12 * 3600 } = {}) {
  const aud = new URL(endpoint).origin;
  const head = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const body = b64u(JSON.stringify({ aud, exp: Math.floor(now / 1000) + ttlSec, sub: subject }));
  const sig = crypto.sign('sha256', Buffer.from(head + '.' + body), { key: vapidKeyObject(vapid), dsaEncoding: 'ieee-p1363' });
  return `vapid t=${head}.${body}.${b64u(sig)}, k=${vapid.publicKey}`;
}

const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();

// RFC 8291: one record, no padding. `salt` and `asPrivate` only for tests.
function encrypt(payload, p256dh, auth, { salt = crypto.randomBytes(16), asPrivate = null } = {}) {
  const uaPublic = fromB64u(p256dh);
  const authSecret = fromB64u(auth);
  if (uaPublic.length !== 65 || uaPublic[0] !== 4) throw new Error('p256dh ist kein gültiger Schlüssel.');
  if (authSecret.length < 16) throw new Error('auth ist zu kurz.');
  const ecdh = crypto.createECDH('prime256v1');
  if (asPrivate) ecdh.setPrivateKey(fromB64u(asPrivate)); else ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const secret = ecdh.computeSecret(uaPublic);
  const prkKey = hmac(authSecret, secret);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic, Buffer.from([1])]);
  const ikm = hmac(prkKey, keyInfo);
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01')).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from('Content-Encoding: nonce\0\x01')).subarray(0, 12);
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const data = Buffer.concat([Buffer.from(payload), Buffer.from([2])]);
  const ct = Buffer.concat([cipher.update(data), cipher.final(), cipher.getAuthTag()]);
  const rs = Buffer.alloc(4); rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic, ct]);
}

// Push services are public HTTPS hosts. No IP literals, no localhost: a
// subscription must not make Hearth call into the LAN.
function validEndpoint(endpoint) {
  let u;
  try { u = new URL(String(endpoint)); } catch (_) { return false; }
  if (u.protocol !== 'https:' || u.username || u.password) return false;
  const h = u.hostname.toLowerCase();
  if (!h.includes('.') || h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local')) return false;
  if (/^[\d.]+$/.test(h) || h.startsWith('[')) return false;
  return String(endpoint).length <= 1024;
}

function validSubscription(s) {
  return !!s && validEndpoint(s.endpoint) && !!s.keys &&
    fromB64u(s.keys.p256dh).length === 65 && fromB64u(s.keys.auth).length >= 16;
}

const URGENCY = ['very-low', 'low', 'normal', 'high'];

// → { ok, status, gone } — gone: the subscription no longer exists (404/410).
async function send(sub, payload, { vapid, subject, ttl = 24 * 3600, urgency = 'normal', topic = null, fetchImpl = fetch, timeoutMs = 10000 } = {}) {
  if (!validSubscription(sub)) return { ok: false, status: 0, gone: true, error: 'invalid subscription' };
  const body = encrypt(typeof payload === 'string' ? payload : JSON.stringify(payload), sub.keys.p256dh, sub.keys.auth);
  const headers = {
    'Content-Type': 'application/octet-stream',
    'Content-Encoding': 'aes128gcm',
    TTL: String(ttl),
    Urgency: URGENCY.includes(urgency) ? urgency : 'normal',
    Authorization: vapidAuth(sub.endpoint, vapid, subject),
  };
  if (topic) headers.Topic = String(topic).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32);
  try {
    const r = await fetchImpl(sub.endpoint, { method: 'POST', headers, body, signal: AbortSignal.timeout(timeoutMs), redirect: 'error' });
    return { ok: r.status >= 200 && r.status < 300, status: r.status, gone: r.status === 404 || r.status === 410 };
  } catch (e) {
    return { ok: false, status: 0, gone: false, error: e.name === 'TimeoutError' ? 'timeout' : 'network' };
  }
}

module.exports = { generateVapidKeys, loadOrCreateVapid, validVapid, vapidAuth, encrypt, send, validEndpoint, validSubscription, b64u, fromB64u };
