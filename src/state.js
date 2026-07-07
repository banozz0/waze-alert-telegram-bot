// Tiny persistent dedup store: alert id -> last-seen epoch ms.
// Long-standing alerts keep getting their timestamp refreshed, so they never
// re-notify; alerts that vanish are pruned after PRUNE_AFTER_MS.
const fs = require('fs');
const path = require('path');

const STATE_FILE = path.join(__dirname, '..', 'state.json');
const PRUNE_AFTER_MS = 24 * 60 * 60 * 1000;

function load() {
  try {
    const raw = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    return { seen: raw.seen || {}, seeded: !!raw.seeded };
  } catch (_) {
    return { seen: {}, seeded: false };
  }
}

function save(state) {
  const tmp = STATE_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(state));
  fs.renameSync(tmp, STATE_FILE);
}

function prune(state, now) {
  for (const [id, ts] of Object.entries(state.seen)) {
    if (now - ts > PRUNE_AFTER_MS) delete state.seen[id];
  }
}

module.exports = { load, save, prune };
