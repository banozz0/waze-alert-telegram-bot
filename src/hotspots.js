// Police hotspot memory. Every fetch the bot already pays for is also written down,
// so "where do the traps usually sit?" is answerable from disk — zero API requests.
// Storage: hotspots.jsonl in the repo root (gitignored), one sighting per line,
// pruned to the last 90 days. Recording is best-effort: telemetry never breaks a reply.
const fs = require('fs');
const path = require('path');
const geo = require('./geo');

const MAX_LINES = 5000;   // prune trigger — the file stays a few hundred KB
const KEEP_DAYS = 90;     // how far back the memory goes
const CLUSTER_M = 150;    // sightings this close are the same spot (same radius the snapshot dedup uses)
const BAND_SHARE = 0.4;   // a time band must hold this much of a spot's sightings to be called "mostly"
const BAND_MIN = 4;       // …and a spot needs this many sightings before we claim any pattern

let FILE = path.join(__dirname, '..', 'hotspots.jsonl');
let seen = new Set();  // `${id}|${day}` already written today — keeps repeat fetches out of the file
let seenDay = null;    // the day `seen` belongs to; a new day starts a fresh set
let lineCount = null;  // counted lazily, then tracked, so we only re-read the file on a prune

// Point the memory at another file (tests). Resets the in-memory bookkeeping with it.
function setFile(p) { FILE = p; seen = new Set(); seenDay = null; lineCount = null; }

// Local calendar day — "which days did they show up" is a local-time question, like every
// other clock this bot prints.
function dayOf(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function readLines() {
  try { return fs.readFileSync(FILE, 'utf8').split('\n').filter(Boolean); } catch (_) { return []; }
}

// Drop sightings older than KEEP_DAYS, atomically (tmp + rename) so a crash mid-write
// can't leave a half-file behind.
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

// Append the police in this fetch. Deduped by alert id per day: a cop reported at 07:00
// and still standing there at 09:00 is one sighting, stamped when it first appeared.
// The in-memory set catches the common case; read-time dedup in report() is the guarantee.
function record(alerts) {
  try {
    const now = new Date();
    const day = dayOf(now);
    if (day !== seenDay) { seen = new Set(); seenDay = day; }
    const lines = [];
    for (const a of alerts || []) {
      if (!a || a.type !== 'POLICE') continue;
      const lat = a.location && a.location.y, lon = a.location && a.location.x;
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      const key = `${a.id}|${day}`;
      if (seen.has(key)) continue;
      seen.add(key);
      lines.push(JSON.stringify({ id: a.id, lat, lon, street: a.street || null, city: a.city || a.localityLabel || null, subtype: a.subtype || null, ts: now.toISOString() }));
    }
    if (!lines.length) return;
    fs.appendFileSync(FILE, lines.join('\n') + '\n');
    lineCount = lineCount == null ? readLines().length : lineCount + lines.length;
    if (lineCount > MAX_LINES) prune();
  } catch (_) { /* a failed write must never cost the user their reply */ }
}

// Cluster remembered sightings by place and rank by how many DIFFERENT DAYS police turned
// up there — a spot hit on 14 separate days is a habit; one hit 40 times in a single
// afternoon is an incident. Returns the top 10 as { street, city, days, total, hours[24] }.
function report(days = 30) {
  const cutoff = Date.now() - days * 86400000;
  const counted = new Set();
  const clusters = [];
  for (const line of readLines()) {
    let s;
    try { s = JSON.parse(line); } catch (_) { continue; }
    const at = new Date(s.ts);
    const t = at.getTime();
    if (!Number.isFinite(t) || t < cutoff) continue;
    if (!Number.isFinite(s.lat) || !Number.isFinite(s.lon)) continue;
    const day = dayOf(at);
    const key = `${s.id}|${day}`;
    if (counted.has(key)) continue; // one alert counts once per day, however many fetches saw it
    counted.add(key);
    let c = null;
    for (const cl of clusters) {
      if (geo.haversine(cl.lat, cl.lon, s.lat, s.lon) <= CLUSTER_M) { c = cl; break; }
    }
    if (!c) {
      c = { street: s.street, city: s.city, lat: s.lat, lon: s.lon, days: new Set(), total: 0, hours: new Array(24).fill(0) };
      clusters.push(c);
    }
    if (!c.street && s.street) c.street = s.street; // the anchor sighting may have had no street name
    if (!c.city && s.city) c.city = s.city;
    c.days.add(day);
    c.total++;
    c.hours[at.getHours()]++;
  }
  // Two spots >150m apart on the same road read as duplicates on screen — merge
  // clusters that would print the same label before ranking.
  const byLabel = new Map();
  let unnamed = 0;
  for (const c of clusters) {
    // spots with no name at all stay separate — an empty label is not an identity
    const label = c.street || c.city ? `${c.street || ''}|${c.city || ''}` : `unnamed:${unnamed++}`;
    const m = byLabel.get(label);
    if (!m) { byLabel.set(label, c); continue; }
    for (const d of c.days) m.days.add(d);
    m.total += c.total;
    for (let h = 0; h < 24; h++) m.hours[h] += c.hours[h];
  }
  return [...byLabel.values()]
    .map((c) => ({ street: c.street, city: c.city, days: c.days.size, total: c.total, hours: c.hours }))
    .sort((a, b) => b.days - a.days || b.total - a.total)
    .slice(0, 10);
}

// "07–09h" — the tightest 2–3 hour band holding most of a spot's sightings, or null when
// the sightings are spread across the day and there's no honest pattern to claim.
function hourBand(hours) {
  const total = hours.reduce((a, b) => a + b, 0);
  if (total < BAND_MIN) return null;
  let best = null;
  for (const width of [2, 3]) {
    let top = { start: 0, sum: -1 };
    for (let s = 0; s < 24; s++) {
      let sum = 0;
      for (let k = 0; k < width; k++) sum += hours[(s + k) % 24];
      if (sum > top.sum) top = { start: s, sum };
    }
    // keep the tighter band unless the extra hour genuinely adds weight
    if (!best || top.sum > best.sum * 1.1) best = { start: top.start, sum: top.sum, width };
  }
  if (best.sum / total < BAND_SHARE) return null;
  const pad = (h) => String(h).padStart(2, '0');
  return `${pad(best.start)}–${pad((best.start + best.width) % 24)}h`;
}

function esc(s) {
  return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// "Street, Town" (town only when it adds something).
function placeLabel(c) {
  if (!c.street) return c.city || 'Location on map';
  if (c.city && c.city.toLowerCase() !== c.street.toLowerCase()) return `${c.street}, ${c.city}`;
  return c.street;
}

// Telegram-HTML message for /hotspots. `days` must match the window report() used.
function formatReport(clusters, days = 30) {
  if (!clusters || !clusters.length) return 'No police sightings recorded yet — the memory builds up as the bot gets used.';
  const lines = [`👮 <b>Usual traps (last ${days} days)</b>`, ''];
  clusters.forEach((c, i) => {
    const band = hourBand(c.hours);
    lines.push(`${i + 1}. ${esc(placeLabel(c))} — seen ${c.days} of ${days} days${band ? `, mostly ${band}` : ''}`);
  });
  return lines.join('\n');
}

module.exports = { record, report, formatReport, hourBand, setFile };
