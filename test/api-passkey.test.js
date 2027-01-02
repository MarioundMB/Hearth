'use strict';

// Passkeys von Anfang bis Ende mit einem nachgebauten Authenticator:
// registrieren, anmelden, und die schon gespeicherten Schlüssel weiter annehmen.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { startServer } = require('./helpers/server');

const sha = (d) => crypto.createHash('sha256').update(d).digest();
const b64u = (d) => Buffer.from(d).toString('base64url');

// Gerade genug CBOR für COSE-Schlüssel und attestationObject
function cbor(v) {
  const head = (major, n) => {
    if (n < 24) return Buffer.from([(major << 5) | n]);
    if (n < 256) return Buffer.from([(major << 5) | 24, n]);
    return Buffer.from([(major << 5) | 25, n >> 8, n & 255]);
  };
  if (typeof v === 'number') return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (typeof v === 'string') return Buffer.concat([head(3, Buffer.byteLength(v)), Buffer.from(v)]);
  if (Buffer.isBuffer(v)) return Buffer.concat([head(2, v.length), v]);
  return Buffer.concat([head(5, v.size), ...[...v].flatMap(([k, x]) => [cbor(k), cbor(x)])]);
}

function authenticator(origin) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' });
  const cose = cbor(new Map([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x, 'base64url')], [-3, Buffer.from(jwk.y, 'base64url')]]));
  const id = crypto.randomBytes(32);
  let counter = 0;
  const rp = sha(new URL(origin).hostname);
  const data = (flags, rest = []) => {
    const c = Buffer.alloc(4);
    c.writeUInt32BE(counter);
    return Buffer.concat([rp, Buffer.from([flags]), c, ...rest]);
  };
  const client = (type, challenge, from = origin) => Buffer.from(JSON.stringify({ type, challenge, origin: from, crossOrigin: false }));
  const wrap = (response) => ({ id: b64u(id), rawId: b64u(id), type: 'public-key', clientExtensionResults: {}, response });
  return {
    stored: { id: b64u(id), publicKey: cose.toString('base64'), counter: 0, transports: [], name: 'Alt', createdAt: '2026-01-01T00:00:00.000Z' },
    create(challenge) {
      const authData = data(0x45, [Buffer.alloc(16), Buffer.from([0, 32]), id, cose]);
      const attestationObject = cbor(new Map([['fmt', 'none'], ['attStmt', new Map()], ['authData', authData]]));
      return wrap({ clientDataJSON: b64u(client('webauthn.create', challenge)), attestationObject: b64u(attestationObject) });
    },
    get(challenge, { from, key = privateKey } = {}) {
      counter++;
      const authData = data(0x05);
      const cd = client('webauthn.get', challenge, from);
      const signature = crypto.sign('sha256', Buffer.concat([authData, sha(cd)]), key);
      return wrap({ clientDataJSON: b64u(cd), authenticatorData: b64u(authData), signature: b64u(signature) });
    },
  };
}

test('Passkey registrieren und damit anmelden', async (t) => {
  const srv = await startServer();
  t.after(() => srv.stop());
  const key = authenticator(srv.base);

  const opts = (await srv.request('POST', '/api/passkey/register-options', {})).body;
  // Der Browser dekodiert user.id als base64url. Früher stand dort der Name
  // selbst: bei „admin“ brach er ab, es ließ sich kein Passkey anlegen.
  assert.equal(Buffer.from(opts.user.id, 'base64url').length, 32);
  assert.equal(b64u(Buffer.from(opts.user.id, 'base64url')), opts.user.id);
  const again = (await srv.request('POST', '/api/passkey/register-options', {})).body;
  assert.equal(again.user.id, opts.user.id);

  const reg = await srv.request('POST', '/api/passkey/register-verify', { name: 'Handy', ...key.create(again.challenge) });
  assert.equal(reg.status, 200, reg.text);
  const [pk] = srv.readConfig().users[0].passkeys;
  assert.deepEqual({ ...pk, createdAt: 0 }, { ...key.stored, name: 'Handy', createdAt: 0 });

  await srv.request('POST', '/api/logout');
  const auth = (await srv.request('POST', '/api/passkey/auth-options', {})).body;
  const login = await srv.request('POST', '/api/passkey/auth-verify', key.get(auth.challenge));
  assert.equal(login.status, 200, login.text);
  assert.equal((await srv.request('GET', '/api/me')).body.role, 'admin');
});

test('gespeicherter Passkey gilt weiter, gefälschte Anmeldungen nicht', async (t) => {
  const key = authenticator('http://127.0.0.1');
  const srv = await startServer({ config: { users: [{ username: 'admin', password: 'test-password-123', role: 'admin', passkeys: [key.stored] }] } });
  t.after(() => srv.stop());
  // Den Port kennt der Schlüssel erst jetzt
  const from = srv.base;
  await srv.request('POST', '/api/logout');
  const attempt = async (o) => {
    const { body } = await srv.request('POST', '/api/passkey/auth-options', { username: 'admin' });
    assert.equal(body.allowCredentials[0].id, key.stored.id);
    return srv.request('POST', '/api/passkey/auth-verify', key.get(o.challenge || body.challenge, { from, ...o }));
  };
  const other = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;
  assert.equal((await attempt({ key: other })).status, 400);
  assert.equal((await attempt({ from: 'https://boese.example' })).status, 400);
  assert.equal((await attempt({ challenge: b64u(crypto.randomBytes(32)) })).status, 400);
  assert.equal((await srv.request('GET', '/api/passkeys')).status, 401);
  const ok = await attempt({});
  assert.equal(ok.status, 200, ok.text);
});
