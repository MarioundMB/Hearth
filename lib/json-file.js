'use strict';

// Eine JSON-Datei so speichern und laden, dass ein Stromausfall oder Absturz
// sie nicht zerstört. Für hearth.config.json: geht sie verloren, sind alle
// Benutzer und Einstellungen weg und der Einrichtungsassistent steht offen.
//
//  - Schreiben: erst in eine Datei daneben, auf die Platte zwingen, dann
//    umbenennen. Wer liest, sieht immer den alten oder den neuen Stand ganz.
//  - <datei>.bak ist der vorherige gültige Stand.
//  - Laden: ist die Datei beschädigt, kommt sie zur Seite und .bak übernimmt.
//    Fehlt sie ganz, wollte das jemand so (Neuanfang): dann zählt .bak nicht.

const fs = require('fs');
const path = require('path');

const bakPath = (file) => `${file}.bak`;

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

// Inhalt als Objekt; null, wenn beschädigt. Lesefehler (EACCES, EIO) werfen:
// die sagen nichts über den Inhalt.
function _parse(file) {
  const text = fs.readFileSync(file, 'utf8');
  try { const v = JSON.parse(text); return isObject(v) ? v : null; } catch (_) { return null; }
}

function _fsync(p) {
  let fd;
  try { fd = fs.openSync(p, 'r'); fs.fsyncSync(fd); } catch (_) { /* Ordner: nicht überall möglich */ }
  finally { if (fd !== undefined) fs.closeSync(fd); }
}

// like: Rechte und Besitzer von dieser Datei übernehmen
function _replace(file, text, like = file) {
  let old = null;
  try { old = fs.statSync(like); } catch (_) {}
  const tmp = `${file}.tmp`;
  try {
    const fd = fs.openSync(tmp, 'w', old ? old.mode & 0o777 : 0o644);
    try { fs.writeFileSync(fd, text, 'utf8'); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    if (old) {
      fs.chmodSync(tmp, old.mode & 0o777);
      try { fs.chownSync(tmp, old.uid, old.gid); } catch (_) { /* nur root darf das */ }
    }
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (_) {}
    // Als einzelne Datei in den Container gemountet: umbenennen geht nicht.
    if (!['EBUSY', 'EXDEV', 'EPERM'].includes(e.code)) throw e;
    fs.writeFileSync(file, text, 'utf8');
    _fsync(file);
  }
  _fsync(path.dirname(file));
}

function write(file, data) {
  const text = JSON.stringify(data, null, 2);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // Ein Link auf eine Datei woanders bleibt ein Link
  try { file = fs.realpathSync(file); } catch (_) {}
  // Die Sicherung ist Zugabe: scheitert sie, wird trotzdem gespeichert.
  try { if (_parse(file)) _replace(bakPath(file), fs.readFileSync(file, 'utf8'), file); } catch (_) {}
  _replace(file, text);
}

// { data, status, broken? } mit status: 'ok' | 'missing' | 'restored' | 'broken'.
// 'broken': beschädigt und keine brauchbare Sicherung; data ist null.
function load(file) {
  try { file = fs.realpathSync(file); } catch (e) { if (e.code === 'ENOENT') return { data: null, status: 'missing' }; throw e; }
  const data = _parse(file);
  if (data) {
    // Erster Start mit dieser Version: gleich eine Sicherung anlegen
    try { if (!fs.existsSync(bakPath(file))) _replace(bakPath(file), fs.readFileSync(file, 'utf8'), file); } catch (_) {}
    return { data, status: 'ok' };
  }
  const broken = `${file}.broken-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  fs.copyFileSync(file, broken);
  let bak = null;
  try { bak = _parse(bakPath(file)); } catch (_) {}
  if (!bak) return { data: null, status: 'broken', broken };
  _replace(file, JSON.stringify(bak, null, 2));
  return { data: bak, status: 'restored', broken };
}

module.exports = { write, load, bakPath };
