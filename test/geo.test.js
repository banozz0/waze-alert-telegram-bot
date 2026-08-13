const test = require('node:test');
const assert = require('node:assert');
const geo = require('../src/geo');

// A synthetic straight route ~2.25 km due east along 35.900 N, in OSRM's [lon,lat] order.
// At this latitude 0.001° of longitude is ~90 m and 0.001° of latitude is ~111 m.
const route = [];
for (let i = 0; i <= 25; i++) route.push([14.400 + i * 0.001, 35.900]);

const jamLine = (lon0, lat, n = 6) => Array.from({ length: n }, (_, k) => ({ lat, lon: lon0 + k * 0.0005 }));

// sits right on the road, ~0.9 km along
const jamOn = { id: 'on', delaySec: 300, line: jamLine(14.410, 35.9004) };
// a parallel road ~560 m north — not your problem
const jamOff = { id: 'off', delaySec: 600, line: jamLine(14.410, 35.9050) };
// starts off-route and joins it at the 4th point: only sampling past point 0 finds it
const jamJoins = {
  id: 'joins',
  delaySec: 120,
  line: [
    { lat: 35.9060, lon: 14.4160 }, { lat: 35.9040, lon: 14.4170 }, { lat: 35.9020, lon: 14.4175 },
    { lat: 35.9003, lon: 14.4180 }, { lat: 35.9003, lon: 14.4190 }, { lat: 35.9003, lon: 14.4200 },
  ],
};
// only its LAST point touches the route — the sampler must always check the tail
const jamTail = { id: 'tail', delaySec: 60, line: [{ lat: 35.9080, lon: 14.4035 }, { lat: 35.9050, lon: 14.4038 }, { lat: 35.9004, lon: 14.4040 }] };

test('matchJamsToRoute keeps jams on the route and drops the ones beside it', () => {
  const matched = geo.matchJamsToRoute(route, [jamOn, jamOff, jamJoins, jamTail]);
  assert.deepEqual(matched.map((j) => j.id), ['tail', 'on', 'joins']); // sorted by how far along they sit
  assert.ok(matched.every((j) => j._distM <= 120), 'matched jams must be within the threshold');
  assert.equal(matched.filter((j) => j.id === 'on').length, 1, 'a jam counts once, not once per point');
  const on = matched.find((j) => j.id === 'on');
  assert.ok(on.alongKm > 0.85 && on.alongKm < 0.95, `alongKm was ${on.alongKm}`);
  assert.equal(on.delaySec, 300, 'the jam fields survive the match');
});

test('matchJamsToRoute honours the threshold and copes with junk input', () => {
  assert.equal(geo.matchJamsToRoute(route, [jamOff], 700).length, 1); // 560 m away: matched if you ask for it
  assert.deepEqual(geo.matchJamsToRoute(route, [{ id: 'empty', line: [] }]), []);
  assert.deepEqual(geo.matchJamsToRoute(route, [{ id: 'nada' }]), []);
  assert.deepEqual(geo.matchJamsToRoute([], [jamOn]), []);
  assert.deepEqual(geo.matchJamsToRoute(route, null), []);
});

test('matchAlertsToRoute still tags point alerts with distance along the route', () => {
  const onIt = { id: 'a1', location: { x: 14.410, y: 35.9004 } };
  const offIt = { id: 'a2', location: { x: 14.410, y: 35.9100 } };
  const matched = geo.matchAlertsToRoute(route, [onIt, offIt], 180);
  assert.deepEqual(matched.map((a) => a.id), ['a1']);
  assert.ok(matched[0].alongKm > 0.85 && matched[0].alongKm < 0.95, `alongKm was ${matched[0].alongKm}`);
  assert.ok(matched[0]._distM < 60);
});
