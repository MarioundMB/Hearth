'use strict';

// Download im Dateimanager: ein Ordner oder eine Auswahl mehrerer Einträge
// kommt als tar.gz. Namen, die mit "-" beginnen, sind Dateinamen, keine
// tar-Optionen.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { startServer } = require('./helpers/server');

// Namen aller Einträge eines (ungepackten) tar-Archivs
function tarNames(buf) {
  const names = [];
  let off = 0;
  let longName = null;
  while (off + 512 <= buf.length) {
    const block = buf.subarray(off, off + 512);
    if (block.every((b) => b === 0)) break;
    const field = (a, b) => block.subarray(a, b).toString('utf8').replace(/\0.*$/s, '');
    const size = parseInt(field(124, 136).trim() || '0', 8);
    const type = String.fromCharCode(block[156] || 48);
    const body = buf.subarray(off + 512, off + 512 + size);
    if (type === 'L') longName = body.toString('utf8').replace(/\0.*$/s, '');
    else if (type === 'x' || type === 'g') { /* pax-Kopf */
      const m = /\d+ path=([^\n]*)\n/.exec(body.toString('utf8'));
      if (m) longName = m[1];
    } else {
      const prefix = field(345, 500);
      names.push(longName || (prefix ? prefix + '/' : '') + field(0, 100));
      longName = null;
    }
    off += 512 + Math.ceil(size / 512) * 512;
  }
  return names.map((n) => n.replace(/^\.\//, '').replace(/\/$/, ''));
}

async function download(srv, paths) {
  const q = paths.map((p) => 'path=' + encodeURIComponent(p)).join('&');
  const res = await srv.request('GET', '/api/files/download?' + q, undefined, { raw: true });
  return { status: res.status, headers: res.headers, buf: Buffer.from(await res.arrayBuffer()) };
}

test('a selection of several entries comes as one tar.gz', async (t) => {
  const srv = await startServer();
  t.after(() => srv.stop());
  const root = path.join(srv.dir, 'files');
  fs.mkdirSync(path.join(root, 'fotos', 'urlaub'), { recursive: true });
  fs.writeFileSync(path.join(root, 'fotos', 'urlaub', 'a.txt'), 'a');
  fs.writeFileSync(path.join(root, 'fotos', 'b.txt'), 'b');
  fs.writeFileSync(path.join(root, 'fotos', 'c.txt'), 'c');

  const r = await download(srv, ['/fotos/urlaub', '/fotos/b.txt']);
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-disposition'), /filename="fotos-auswahl\.tar\.gz"/);
  const names = tarNames(zlib.gunzipSync(r.buf));
  assert.ok(names.includes('urlaub/a.txt'), names.join(', '));
  assert.ok(names.includes('b.txt'), names.join(', '));
  assert.ok(!names.some((n) => n.startsWith('c.txt')), 'only the selected entries');
});

test('a name starting with "-" is a file name, not a tar option', async (t) => {
  const srv = await startServer();
  t.after(() => srv.stop());
  const root = path.join(srv.dir, 'files');
  fs.mkdirSync(path.join(root, '--exclude=x'), { recursive: true });
  fs.writeFileSync(path.join(root, '--exclude=x', 'x'), 'x');
  fs.writeFileSync(path.join(root, 'y.txt'), 'y');

  const one = await download(srv, ['/--exclude=x']);
  assert.equal(one.status, 200);
  assert.ok(tarNames(zlib.gunzipSync(one.buf)).includes('--exclude=x/x'));

  const two = await download(srv, ['/--exclude=x', '/y.txt']);
  assert.equal(two.status, 200);
  const names = tarNames(zlib.gunzipSync(two.buf));
  assert.ok(names.includes('--exclude=x/x') && names.includes('y.txt'), names.join(', '));
});

test('entries from different folders are refused, a single file stays a plain download', async (t) => {
  const srv = await startServer();
  t.after(() => srv.stop());
  const root = path.join(srv.dir, 'files');
  fs.mkdirSync(path.join(root, 'a'), { recursive: true });
  fs.writeFileSync(path.join(root, 'a', 'x.txt'), 'x');
  fs.writeFileSync(path.join(root, 'y.txt'), 'hallo');

  const mixed = await download(srv, ['/a/x.txt', '/y.txt']);
  assert.equal(mixed.status, 400);

  const single = await download(srv, ['/y.txt']);
  assert.equal(single.status, 200);
  assert.equal(single.buf.toString(), 'hallo');

  const none = await srv.request('GET', '/api/files/download');
  assert.equal(none.status, 400);
});
