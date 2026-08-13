const test = require('node:test');
const assert = require('node:assert');
const eta = require('../src/eta');

// A fixed "now" (12 Aug 2026, 14:00 local) so the roll-to-tomorrow cases are deterministic.
const NOW = new Date(2026, 7, 12, 14, 0, 0, 0).getTime();
const hm = (ms) => new Date(ms).toTimeString().slice(0, 5);
const day = (ms) => new Date(ms).getDate();

test('parseTime reads the formats people actually type, and rolls past times to tomorrow', () => {
  const cases = [
    ['18:00', '18:00', 12],
    ['1800', '18:00', 12],
    ['6pm', '18:00', 12],
    ['6:30pm', '18:30', 12],
    ['6 PM', '18:00', 12],
    ['18', '18:00', 12],
    ['9am', '09:00', 13],     // already gone today -> they mean tomorrow
    ['930am', '09:30', 13],
    ['13:30', '13:30', 13],
    ['14:00', '14:00', 13],   // exactly now counts as gone
    ['00:15', '00:15', 13],
    ['12am', '00:00', 13],
  ];
  for (const [input, expect, expectDay] of cases) {
    const ms = eta.parseTime(input, NOW);
    assert.ok(ms, `"${input}" should parse`);
    assert.equal(hm(ms), expect, `"${input}" -> ${expect}`);
    assert.equal(day(ms), expectDay, `"${input}" should land on the ${expectDay}th`);
  }
});

test('parseTime returns null for anything that is not a time', () => {
  for (const bad of ['', null, undefined, 'later', 'tomorrow', 'six', '25:00', '18:70', '13pm', '0pm', '18:0x', 'Valletta']) {
    assert.equal(eta.parseTime(bad, NOW), null, `"${bad}" should not parse`);
  }
});

test('delayMin sums jam delays and treats missing delays as zero', () => {
  assert.equal(eta.delayMin([{ delaySec: 300 }, { delaySec: null }, { delaySec: 120 }]), 7);
  assert.equal(eta.delayMin([]), 0);
  assert.equal(eta.delayMin(null), 0);
});

test('plan adds traffic to the drive time and always adds up on screen', () => {
  const p = eta.plan(18.4, 5.2, null, NOW);
  assert.equal(p.baseMin, 18);
  assert.equal(p.delayMin, 5);
  assert.equal(p.totalMin, p.baseMin + p.delayMin);
  assert.equal(hm(p.arriveMs), '14:23');
  assert.equal(p.targetMs, null);
  assert.equal(p.leaveByMs, undefined);
});

test('plan works out leave-by for a target arrival', () => {
  const target = eta.parseTime('16:00', NOW); // two hours out
  const p = eta.plan(20, 10, target, NOW);
  assert.equal(p.totalMin, 30);
  assert.equal(hm(p.leaveByMs), '15:30');
  assert.equal(p.late, false);
});

test('plan flags a trip that no longer fits', () => {
  const target = eta.parseTime('16:00', NOW);  // two hours out
  const p = eta.plan(120, 30, target, NOW);    // two and a half hours of driving
  assert.equal(p.late, true);
  assert.ok(p.leaveByMs < NOW);
  assert.equal(hm(p.arriveMs), '16:30');       // leaving now still lands half an hour late
});
