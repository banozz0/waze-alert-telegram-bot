// Trip planning: read a target arrival time, turn the jams on your route into minutes
// of delay, and work out when you have to leave. Pure — no network, no config.

const TIME_RE = /^(\d{1,2})(?::?(\d{2}))?\s*(am|pm)?$/i;

// "18:00" | "1800" | "6pm" | "6:30pm" -> epoch ms today, rolled to tomorrow if already
// past (you don't ask to arrive at a time that's gone). Returns null if it isn't a time.
function parseTime(text, now = Date.now()) {
  const m = TIME_RE.exec(String(text == null ? '' : text).trim());
  if (!m) return null;
  let h = Number(m[1]);
  const min = m[2] == null ? 0 : Number(m[2]);
  const ampm = m[3] && m[3].toLowerCase();
  if (ampm) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (ampm === 'pm' ? 12 : 0);
  }
  if (h > 23 || min > 59) return null;
  const d = new Date(now);
  d.setHours(h, min, 0, 0);
  if (d.getTime() <= now) d.setDate(d.getDate() + 1);
  return d.getTime();
}

// Total delay (minutes) of the jams sitting on a route. Waze omits the delay on
// fully blocked roads, so those count as 0 here — they show up in the jam list instead.
function delayMin(jams) {
  return Math.round((jams || []).reduce((s, j) => s + (j.delaySec || 0), 0) / 60);
}

// Base drive time + traffic -> what the user actually needs to know. With a target
// arrival: when to leave, and whether the trip already doesn't fit.
// Minutes are rounded before adding so the parts always sum to the total on screen.
function plan(baseMin, jamDelayMin, targetMs = null, now = Date.now()) {
  const base = Math.round(baseMin), delay = Math.round(jamDelayMin);
  const total = base + delay;
  const p = { baseMin: base, delayMin: delay, totalMin: total, arriveMs: now + total * 60000, targetMs: targetMs || null };
  if (p.targetMs) {
    p.leaveByMs = p.targetMs - total * 60000;
    p.late = p.leaveByMs < now;
  }
  return p;
}

module.exports = { parseTime, delayMin, plan };
