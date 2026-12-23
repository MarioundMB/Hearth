'use strict';
// Web Push: Verschlüsselung (RFC 8291), VAPID (RFC 8292), Schlüsseldatei
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const wp = require('../lib/webpush');

// RFC 8291, Abschnitt 5 (Beispiel)
const RFC = {
  plaintext: 'When I grow up, I want to be a watermelon',
  asPrivate: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
  uaPrivate: 'q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94',
  uaPublic: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  salt: 'DGv6ra1nlYgDCS1FRnbzlw',
  auth: 'BTBZMqHH6r4Tts7J_aSIgg',
  body: 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
};

// Entschlüsseln wie ein Browser (unabhängige Gegenprobe)
function decrypt(body, uaPrivate, auth) {
  const salt = body.subarray(0, 16);
  const idlen = body[20];
  const asPublic = body.subarray(21, 21 + idlen);
  const ct = body.subarray(21 + idlen);
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.setPrivateKey(wp.fromB64u(uaPrivate));
  const uaPublic = ecdh.getPublicKey();
  const secret = ecdh.computeSecret(asPublic);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', secret, wp.fromB64u(auth), Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]), 32));
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const d = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(ct.subarray(ct.length - 16));
  const out = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
  assert.equal(out[out.length - 1], 2, 'last record delimiter');
  return out.subarray(0, out.length - 1).toString('utf8');
}

test('encryption matches the example in RFC 8291', () => {
  const body = wp.encrypt(RFC.plaintext, RFC.uaPublic, RFC.auth, { salt: wp.fromB64u(RFC.salt), asPrivate: RFC.asPrivate });
  assert.equal(wp.b64u(body), RFC.body);
  assert.equal(decrypt(body, RFC.uaPrivate, RFC.auth), RFC.plaintext);
});

test('random keys: a browser can decrypt it, every message differs', () => {
  const ua = crypto.createECDH('prime256v1'); ua.generateKeys();
  const auth = wp.b64u(crypto.randomBytes(16));
  const msg = JSON.stringify({ title: 'Container gestoppt', body: 'immich läuft nicht mehr', url: '/admin#containers' });
  const a = wp.encrypt(msg, wp.b64u(ua.getPublicKey()), auth);
  const b = wp.encrypt(msg, wp.b64u(ua.getPublicKey()), auth);
  assert.notDeepEqual(a, b);
  assert.equal(decrypt(a, wp.b64u(ua.getPrivateKey()), auth), msg);
});

test('VAPID: JWT signed with ES256, audience is the push service', () => {
  const v = wp.generateVapidKeys();
  assert.ok(wp.validVapid(v));
  const h = wp.vapidAuth('https://fcm.googleapis.com/fcm/send/abc', v, 'mailto:hearth@localhost', { now: 1_700_000_000_000 });
  const m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(h);
  assert.ok(m, h);
  assert.equal(m[4], v.publicKey);
  const claims = JSON.parse(Buffer.from(m[2], 'base64url'));
  assert.deepEqual(claims, { aud: 'https://fcm.googleapis.com', exp: 1_700_000_000 + 12 * 3600, sub: 'mailto:hearth@localhost' });
  const pub = wp.fromB64u(v.publicKey);
  const key = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: wp.b64u(pub.subarray(1, 33)), y: wp.b64u(pub.subarray(33)) }, format: 'jwk' });
  assert.ok(crypto.verify('sha256', Buffer.from(m[1] + '.' + m[2]), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(m[3], 'base64url')));
  assert.ok(!h.includes(v.privateKey));
});

test('key file: created once with mode 0600, then reused', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-vapid-'));
  const file = path.join(dir, 'sub', 'hearth.vapid.json');
  const a = wp.loadOrCreateVapid(file);
  const b = wp.loadOrCreateVapid(file);
  assert.deepEqual(a, b);
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  fs.writeFileSync(file, '{broken');
  const c = wp.loadOrCreateVapid(file);
  assert.ok(wp.validVapid(c));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('vapid keys: always 32 bytes, short stored keys are kept', () => {
  const short = [];
  for (let i = 0; i < 3000; i++) {
    const v = wp.generateVapidKeys();
    assert.ok(wp.validVapid(v));
    if (wp.fromB64u(v.privateKey)[0] === 0) short.push(v);
  }
  assert.ok(short.length > 0);
  // So hat Hearth den Schlüssel früher gespeichert: ohne führendes Nullbyte
  const v = short[0];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-vapid-'));
  const file = path.join(dir, 'hearth.vapid.json');
  fs.writeFileSync(file, JSON.stringify({ publicKey: v.publicKey, privateKey: wp.b64u(wp.fromB64u(v.privateKey).subarray(1)) }));
  assert.deepEqual(wp.loadOrCreateVapid(file), v);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('endpoints: only public https hosts', () => {
  assert.ok(wp.validEndpoint('https://fcm.googleapis.com/fcm/send/x'));
  assert.ok(wp.validEndpoint('https://web.push.apple.com/QG'));
  for (const bad of ['http://fcm.googleapis.com/x', 'https://localhost/x', 'https://192.168.1.10/x', 'https://[::1]/x',
    'https://nas/x', 'https://router.local/x', 'https://u:p@push.example.com/x', 'javascript:alert(1)', '']) {
    assert.equal(wp.validEndpoint(bad), false, bad);
  }
});

test('send: headers, encrypted body, gone on 410', async () => {
  const ua = crypto.createECDH('prime256v1'); ua.generateKeys();
  const sub = { endpoint: 'https://push.example.com/send/1', keys: { p256dh: wp.b64u(ua.getPublicKey()), auth: wp.b64u(crypto.randomBytes(16)) } };
  const v = wp.generateVapidKeys();
  let seen;
  const fetchImpl = async (url, opts) => { seen = { url, opts }; return { status: 201 }; };
  const r = await wp.send(sub, { title: 'Test' }, { vapid: v, subject: 'mailto:a@b.c', urgency: 'high', topic: 'cert:x.de', fetchImpl });
  assert.deepEqual(r, { ok: true, status: 201, gone: false });
  assert.equal(seen.opts.headers['Content-Encoding'], 'aes128gcm');
  assert.equal(seen.opts.headers.Urgency, 'high');
  assert.equal(seen.opts.headers.Topic, 'certxde');
  assert.equal(decrypt(seen.opts.body, wp.b64u(ua.getPrivateKey()), sub.keys.auth), '{"title":"Test"}');
  const gone = await wp.send(sub, 'x', { vapid: v, subject: 's', fetchImpl: async () => ({ status: 410 }) });
  assert.equal(gone.gone, true);
  const down = await wp.send(sub, 'x', { vapid: v, subject: 's', fetchImpl: async () => { throw new Error('ECONNREFUSED'); } });
  assert.deepEqual(down, { ok: false, status: 0, gone: false, error: 'network' });
});
