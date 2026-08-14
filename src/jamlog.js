// Jam retention. The API hands us every jam on each fetch we already pay for — write
// them down (jams.jsonl, gitignored, one line per jam per local day) so recurring
// congestion patterns are answerable from disk later. Same rules as the police memory
// in hotspots.js: dedup by (id, day), 90-day prune, and recording is best-effort —
// telemetry never breaks a reply.
const fs = require('fs');
const path = require('path');

const MAX_LINES = 8000;  // jams are ~5-10x denser than police sightings
const KEEP_DAYS = 90;

let FILE = path.join(__dirname, '..', 'jams.jsonl');
let seen = new Set();
let seenDay = null;
let lineCount = null;

// Point the log at another file (tests). Resets the in-memory bookkeeping with it.
function setFile(p) { FILE = p; seen = new Set(); seenDay = null; lineCount = null; }

function dayOf(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function readLines() {
  try { return fs.readFileSync(FILE, 'utf8').split('\n').filter(Boolean); } catch (_) { return []; }
}

function prune() {
  const cutoff = Date.now() - KEEP_DAYS * 86400000;
  const kept = readLines().filter((line) => {
    try { return Date.parse(JSON.parse(line).ts) >= cutoff; } catch (_) { return false; }
  });
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, kept.length ? kept.join('\n') + '\n' : '');
  fs.renameSync(tmp, FILE);
  lineCount = kept.length;
}

// Append this fetch's jams, one line per jam per day, stamped when first seen that day.
// Closure shadow-segments are kept too (blocked:true) — cheap, and "how often is this
// road closed" is a pattern question the sheets may want later.
function record(jams) {
  try {
    const now = new Date();
    const day = dayOf(now);
    if (day !== seenDay) { seen = new Set(); seenDay = day; }
    const lines = [];
    for (const j of jams || []) {
      if (!j || !j.id) continue;
      const key = `${j.id}|${day}`;
      if (seen.has(key)) continue;
      seen.add(key);
      lines.push(JSON.stringify({
        id: j.id, street: j.street || null, city: j.city || null,
        lengthM: j.lengthM || 0, speedKmh: j.speedKmh || 0, delaySec: j.delaySec || 0,
        level: j.level || 0, blocked: !!j.blockAlertId, ts: now.toISOString(),
      }));
    }
    if (!lines.length) return;
    fs.appendFileSync(FILE, lines.join('\n') + '\n');
    lineCount = lineCount == null ? readLines().length : lineCount + lines.length;
    if (lineCount > MAX_LINES) prune();
  } catch (_) { /* a failed write must never cost the user their reply */ }
}

module.exports = { record, setFile };
