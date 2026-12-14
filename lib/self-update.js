'use strict';
/**
 * Entscheidungen des Self-Updaters, ohne Docker und Netzwerk.
 *
 * Früher zählte nur die Versionsnummer: War sie auf dem Ziel-Branch gleich
 * (z. B. Wechsel main → beta, beide 1.6.0), holte der Updater zwar den Code,
 * meldete dann aber „aktuell“ und startete nicht neu – auf der Platte lag der
 * neue Code, laufen tat der alte. Jetzt zählt zuerst der Commit, der gerade
 * läuft, gegen den Commit, der kommen soll.
 */
const fs = require('fs');
const path = require('path');

const SHA_RE = /^[0-9a-f]{7,40}$/i;

function cleanSha(s) {
  const v = String(s || '').trim().toLowerCase();
  return SHA_RE.test(v) ? v : null;
}

/** Gleicher Commit? Kurze und lange Form werden über die gemeinsame Länge verglichen. */
function sameSha(a, b) {
  const x = cleanSha(a), y = cleanSha(b);
  if (!x || !y) return false;
  const n = Math.min(x.length, y.length);
  return x.slice(0, n) === y.slice(0, n);
}

function short(sha) {
  const s = cleanSha(sha);
  return s ? s.slice(0, 7) : null;
}

/**
 * Liest den Commit eines Git-Checkouts direkt aus .git (ohne git-Prozess,
 * ohne safe.directory-Ärger). null, wenn es keinen gibt.
 */
function readRepoSha(dir) {
  try {
    const gitDir = path.join(dir, '.git');
    const head = fs.readFileSync(path.join(gitDir, 'HEAD'), 'utf8').trim();
    if (!head.startsWith('ref:')) return cleanSha(head);
    const ref = head.slice(4).trim();
    try {
      return cleanSha(fs.readFileSync(path.join(gitDir, ref), 'utf8'));
    } catch (_) {
      const packed = fs.readFileSync(path.join(gitDir, 'packed-refs'), 'utf8');
      for (const line of packed.split('\n')) {
        const [sha, name] = line.trim().split(' ');
        if (name === ref) return cleanSha(sha);
      }
    }
  } catch (_) {}
  return null;
}

/**
 * Welcher Commit läuft gerade? Bevorzugt die beim Bauen eingebackene
 * Kennung (HEARTH_SHA), sonst den Stand des Repos beim Start des Prozesses.
 */
function runningSha({ envSha, repoShaAtBoot }) {
  return cleanSha(envSha) || cleanSha(repoShaAtBoot) || null;
}

/**
 * Muss neu gebaut werden?
 *   running*: was gerade läuft; target*: was vom Branch kommt;
 *   codeChanged: ob das Repo gerade auf einen anderen Commit gesetzt wurde.
 * Ist der laufende Commit bekannt, entscheidet er. Sonst die Versionsnummer,
 * und wenn die gleich ist, ob sich der Code geändert hat.
 */
function needsRebuild({ runningSha: rs, runningVersion, targetSha, targetVersion, codeChanged }) {
  if (cleanSha(rs) && cleanSha(targetSha)) return !sameSha(rs, targetSha);
  if (targetVersion && runningVersion && targetVersion !== runningVersion) return true;
  return !!codeChanged;
}

/** „v1.6.0 → v1.7.0“, bei gleicher Version mit Commits: „v1.6.0 (abc1234 → def5678)“. */
function changeLabel({ runningVersion, runningSha: rs, targetVersion, targetSha }) {
  if (targetVersion && targetVersion !== runningVersion) return `v${runningVersion} → v${targetVersion}`;
  const a = short(rs), b = short(targetSha);
  if (a && b) return `v${runningVersion} (${a} → ${b})`;
  if (b) return `v${runningVersion} → ${b}`;
  return `v${runningVersion}`;
}

/**
 * Nach dem Neustart: Hat das Update gegriffen?
 * pending = { version, sha } aus der Config. Ist für beide Seiten ein Commit
 * bekannt, zählt der; sonst die Versionsnummer. 'done' | 'failed' | null.
 */
function pendingOutcome(pending, { version, sha }) {
  if (!pending || (!pending.version && !pending.sha)) return null;
  if (cleanSha(pending.sha) && cleanSha(sha)) return sameSha(pending.sha, sha) ? 'done' : 'failed';
  if (!pending.version) return null;
  return pending.version === version ? 'done' : 'failed';
}

module.exports = { cleanSha, sameSha, short, readRepoSha, runningSha, needsRebuild, changeLabel, pendingOutcome };
