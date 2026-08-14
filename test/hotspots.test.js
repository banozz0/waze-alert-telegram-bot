const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const hotspots = require('../src/hotspots');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hotspots-test-'));
const BASE = { lat: 35.8918, lon: 14.4712 }; // Qormi
const FAR = { lat: 35.8918, lon: 14.5212 };  // ~4.5 km east

// A file nobody else in this run touches, already wired into the module.
function useFile(name, lines = []) {
  const f = path.join(dir, `${name}.jsonl`);
  fs.writeFileSync(f, lines.length ? lines.join('\n') + '\n' : '');
  hotspots.setFile(f);
  return f;
}

const readLines = (f) => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean);

// One stored sighting; override anything via `o`.
const sighting = (o) => JSON.stringify({ id: 'a1', lat: BASE.lat, lon: BASE.lon, street: 'Triq il-Kbira', city: 'Qormi', subtype: null, ...o });

// A normalized alert as fetchArea would hand it over.
const alert = (id, p = BASE) => ({ id, type: 'POLICE', subtype: null, location: { x: p.lon, y: p.lat }, street: 'Triq il-Kbira', city: 'Qormi' });

// Local timestamp `daysAgo` days back at `hour` — the module reads days/hours in local time.
function at(daysAgo, hour) {
  const d = new Date();
  d.setHours(hour, 0, 0, 0);
  d.setDate(d.getDate() - daysAgo);
  return d.toISOString();
}

test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

test('record keeps police only, once per alert per day however many fetches see it', () => {
  const f = useFile('record');
  const batch = [alert('p1'), { ...alert('j1'), type: 'JAM' }, { ...alert('h1'), type: 'HAZARD' }];
  hotspots.record(batch);
  hotspots.record(batch);
  hotspots.record(batch);
  const stored = readLines(f).map((l) => JSON.parse(l));
  assert.equal(stored.length, 1, 'repeat fetches of the same alert must not stack up');
  assert.equal(stored[0].id, 'p1');
  assert.equal(stored[0].lat, BASE.lat);
  assert.equal(stored[0].street, 'Triq il-Kbira');
  assert.ok(Date.parse(stored[0].ts) > 0);
});

test('report counts an alert once per day, and again on a new day', () => {
  useFile('day-dedup', [
    sighting({ ts: at(2, 8) }),
    sighting({ ts: at(1, 8) }),
    sighting({ ts: at(1, 9) }), // same alert, later fetch the same day — not a second sighting
    sighting({ ts: at(1, 17) }),
  ]);
  const [spot] = hotspots.report();
  assert.equal(spot.days, 2);
  assert.equal(spot.total, 2);
});

test('sightings within 150 m are one spot, further apart are separate', () => {
  useFile('cluster', [
    sighting({ id: 'a1', ts: at(1, 8) }),
    sighting({ id: 'a2', ts: at(1, 8), lon: BASE.lon + 0.0005 }), // ~45 m away — same trap
    sighting({ id: 'a3', ts: at(1, 8), lat: FAR.lat, lon: FAR.lon, street: 'Triq id-Dawl' }),
  ]);
  const spots = hotspots.report();
  assert.equal(spots.length, 2);
  assert.equal(spots[0].total, 2);
  assert.equal(spots[0].street, 'Triq il-Kbira');
});

test('a spot seen on more days outranks one with more raw sightings', () => {
  const lines = [];
  for (let i = 0; i < 10; i++) lines.push(sighting({ id: `b${i}`, ts: at(1, 8), lat: FAR.lat, lon: FAR.lon, street: 'Triq id-Dawl' }));
  for (let d = 1; d <= 3; d++) lines.push(sighting({ id: `s${d}`, ts: at(d, 8) }));
  useFile('ranking', lines);
  const spots = hotspots.report();
  assert.equal(spots[0].street, 'Triq il-Kbira', '3 separate days beats 10 hits in one afternoon');
  assert.equal(spots[0].days, 3);
  assert.equal(spots[1].total, 10);
  assert.equal(spots[1].days, 1);
});

test('formatReport names the spot and the hours it is usually busy', () => {
  const lines = [];
  for (let d = 1; d <= 5; d++) { lines.push(sighting({ id: `m${d}`, ts: at(d, 7) })); lines.push(sighting({ id: `n${d}`, ts: at(d, 8) })); }
  useFile('band', lines);
  const spots = hotspots.report();
  const msg = hotspots.formatReport(spots);
  assert.match(msg, /^👮 <b>Usual traps \(last 30 days\)<\/b>$/m);
  assert.ok(msg.includes('1. Triq il-Kbira, Qormi — seen 5 of 30 days, mostly 07–09h'), msg);
});

test('formatReport drops the "mostly" clause when the hours are spread out', () => {
  const lines = [];
  for (let d = 1; d <= 12; d++) lines.push(sighting({ id: `f${d}`, ts: at(d, d * 2 - 2) }));
  useFile('flat', lines);
  const msg = hotspots.formatReport(hotspots.report());
  assert.ok(msg.includes('1. Triq il-Kbira, Qormi — seen 12 of 30 days'), msg);
  assert.doesNotMatch(msg, /mostly/);
});

test('hourBand widens to 3 hours only when the extra hour earns it, wraps midnight, stays quiet on thin data', () => {
  const three = new Array(24).fill(0); three[7] = 4; three[8] = 4; three[9] = 4;
  assert.equal(hotspots.hourBand(three), '07–10h');
  const night = new Array(24).fill(0); night[22] = 5; night[23] = 5; night[0] = 5;
  assert.equal(hotspots.hourBand(night), '22–01h');
  const thin = new Array(24).fill(0); thin[7] = 3;
  assert.equal(hotspots.hourBand(thin), null, '3 sightings is not a pattern');
  assert.equal(hotspots.hourBand(new Array(24).fill(1)), null, 'flat usage has no band');
});

test('an empty memory says so instead of inventing traps', () => {
  hotspots.setFile(path.join(dir, 'never-written.jsonl'));
  assert.deepEqual(hotspots.report(), []);
  assert.equal(hotspots.formatReport(hotspots.report()), 'No police sightings recorded yet — the memory builds up as the bot gets used.');
});

test('a file over 5000 lines is pruned to the last 90 days on the next write', () => {
  const lines = [];
  for (let i = 0; i < 5000; i++) lines.push(sighting({ id: `o${i}`, ts: at(100, 8) }));
  lines.push(sighting({ id: 'recent', ts: at(10, 8) }));
  const f = useFile('prune', lines);
  hotspots.record([alert('fresh')]);
  const kept = readLines(f).map((l) => JSON.parse(l));
  assert.deepEqual(kept.map((s) => s.id), ['recent', 'fresh']);
});

test('sightings outside the window and junk lines are ignored', () => {
  useFile('window', ['not json at all', sighting({ id: 'old', ts: at(45, 8) }), sighting({ id: 'in', ts: at(3, 8) })]);
  const spots = hotspots.report(30);
  assert.equal(spots.length, 1);
  assert.equal(spots[0].total, 1);
  assert.equal(hotspots.report(60)[0].total, 2);
});

// Regression (Sven's 3am live test, 2026-08-14): same street twice in /hotspots.
test('report merges same-labelled clusters but keeps unnamed spots apart', () => {
  useFile('labelmerge', [
    // same street+city, ~550m apart -> separate geo clusters, one printed line
    sighting({ id: 'a', ts: at(1, 8) }),
    sighting({ id: 'b', lat: BASE.lat + 0.005, ts: at(2, 8) }),
    // two unnamed spots far apart -> must NOT merge into one
    sighting({ id: 'u1', lat: FAR.lat, lon: FAR.lon, street: null, city: null, ts: at(1, 9) }),
    sighting({ id: 'u2', lat: FAR.lat + 0.02, lon: FAR.lon, street: null, city: null, ts: at(1, 10) }),
  ]);
  const r = hotspots.report(30);
  const kbira = r.filter((c) => c.street === 'Triq il-Kbira');
  assert.equal(kbira.length, 1, 'same-labelled clusters should print once');
  assert.equal(kbira[0].days, 2);
  assert.equal(kbira[0].total, 2);
  assert.equal(r.filter((c) => !c.street && !c.city).length, 2, 'unnamed spots must stay separate');
});
