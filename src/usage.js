// Append-only usage log: one JSON line per served command, in usage.jsonl at the repo root.
// Contract: {"ts":"<ISO>","cmd":"police|eta|jams|...","src":"telegram|cli|webhook","ok":true|false,"ms":<int>}
// Telemetry never breaks a reply — every write error is swallowed on purpose.
const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, '..', 'usage.jsonl');

function record(cmd, src, ok, ms, file = FILE) {
  const line = JSON.stringify({ ts: new Date().toISOString(), cmd, src, ok: !!ok, ms: Math.round(ms) || 0 });
  try { fs.appendFileSync(file, line + '\n'); } catch (_) {}
}

// Run a handler, time it, and log how it went. ok=false when the handler throws or
// returns false (handlers return false when they couldn't actually serve the answer).
async function track(cmd, src, fn, file = FILE) {
  const t0 = Date.now();
  let ok = false;
  try {
    const r = await fn();
    ok = r !== false;
    return r;
  } finally {
    record(cmd, src, ok, Date.now() - t0, file);
  }
}

module.exports = { record, track, FILE };
