const test = require('node:test');
const assert = require('node:assert');
const waze = require('../src/waze');
const wazeApi = require('../src/waze-api');

const fixture = require('./fixtures/sample-response.json');
const alerts = fixture.data.alerts.map(wazeApi.normalizeAlert);

test('passesFilter respects alertTypes and minThumbsUp', () => {
  const cfg = { alertTypes: ['POLICE'], includeJams: false, minThumbsUp: 0 };
  const now = Date.now();
  const police = alerts.filter((a) => waze.passesFilter(a, cfg, now));
  assert.ok(police.length >= 1);
  assert.ok(police.every((a) => a.type === 'POLICE'));
  const strict = { ...cfg, minThumbsUp: 99 };
  assert.equal(alerts.filter((a) => waze.passesFilter(a, strict, now)).length, 0);
});

// Regression (moody review 2026-08-12): police features must never leak other alert
// types, even though config.example.json's alertTypes lists four types (monitor-mode knob).
// Calls the real helper the bot and CLI use, so gutting the fix fails this test.
test('filterPolice shows only POLICE with the example config loaded', () => {
  const exampleCfg = require('../config.example.json');
  const picked = waze.filterPolice(alerts, exampleCfg, Date.now());
  assert.ok(picked.length >= 1);
  assert.ok(picked.every((a) => a.type === 'POLICE'), 'non-POLICE alert leaked into police output');
});

test('dedupeByLocation merges same-type reports within 150 m', () => {
  const base = alerts.find((a) => a.type === 'POLICE');
  const twin = { ...base, id: 'twin', nThumbsUp: 5, location: { x: base.location.x + 0.0005, y: base.location.y } };
  const far = { ...base, id: 'far', location: { x: base.location.x + 0.1, y: base.location.y } };
  const merged = waze.dedupeByLocation([base, twin, far]);
  assert.equal(merged.length, 2);
  const cluster = merged.find((m) => m._count === 2);
  assert.equal(cluster.nThumbsUp, 5); // takes the best thumbs-up of the cluster
});

// Regression (Sven's 3am live test, 2026-08-14): closure shadow-segments flooded /jams.
test('formatJams keeps closure shadows out of the list but names their count', () => {
  const real = { id: 'r', blockAlertId: null, delaySec: 300, speedKmh: 12, lengthM: 900, street: 'Triq A', city: 'Qormi' };
  const shadow = { id: 's', blockAlertId: 'alert-x', delaySec: null, speedKmh: 0, lengthM: 200, street: 'Triq B', city: 'Rabat' };
  const mixed = waze.formatJams([shadow, real, { ...shadow, id: 's2' }], 'Malta', Date.now());
  assert.match(mixed, /— 1 jam</);
  assert.match(mixed, /Triq A/);
  assert.doesNotMatch(mixed, /Triq B/);
  assert.match(mixed, /2 road segments blocked by closures/);
  const onlyShadows = waze.formatJams([shadow], 'Malta', Date.now());
  assert.match(onlyShadows, /No traffic jams/);
  assert.match(onlyShadows, /1 road segment blocked/);
});

test('formatEta says "tomorrow" when the target rolled past midnight', () => {
  const now = Date.now();
  const tomorrow = { baseMin: 10, delayMin: 0, totalMin: 10, arriveMs: now, targetMs: now + 26 * 3600000, leaveByMs: now + 25 * 3600000, late: false };
  assert.match(waze.formatEta([], 'Valletta', tomorrow), / tomorrow$/m);
  const today = { ...tomorrow, targetMs: now + 60000, leaveByMs: now + 30000 };
  assert.doesNotMatch(waze.formatEta([], 'Valletta', today), /tomorrow/);
});

test('formatSnapshot renders normalized alerts without throwing', () => {
  const html = waze.formatSnapshot(alerts.filter((a) => a.type === 'POLICE'), Date.now(), 'Malta');
  assert.match(html, /Police in Malta/);
  assert.match(html, /waze\.com\/ul/);
  const empty = waze.formatSnapshot([], Date.now(), 'Malta');
  assert.match(empty, /No police/);
});
