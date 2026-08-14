const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const wazeApi = require('../src/waze-api');

const fixture = require('./fixtures/sample-response.json');

test('normalizeAlert maps the API shape to the internal georss-style shape', () => {
  const raw = fixture.data.alerts.find((a) => a.type === 'POLICE');
  const a = wazeApi.normalizeAlert(raw);
  assert.equal(a.id, raw.alert_id);
  assert.equal(a.type, 'POLICE');
  assert.equal(a.location.x, raw.longitude);
  assert.equal(a.location.y, raw.latitude);
  assert.equal(a.pubMillis, Date.parse(raw.publish_datetime_utc));
  assert.equal(a.nThumbsUp, raw.num_thumbs_up || 0);
  assert.equal(a.localityLabel, raw.city || null);
});

test('normalizeJam maps jam fields', () => {
  const raw = fixture.data.jams[0];
  const j = wazeApi.normalizeJam(raw);
  assert.equal(j.id, raw.jam_id);
  assert.equal(j.blockAlertId, raw.block_alert_id || null);
  assert.equal(j.speedKmh, raw.speed_kmh);
  assert.equal(j.lengthM, raw.length_meters);
  assert.equal(j.delaySec, raw.delay_seconds);
  assert.ok(Array.isArray(j.line));
});

// fetchArea against a stubbed global fetch — no network, no quota spent.
function stubFetch(status, body) {
  global.fetch = async () => ({ ok: status >= 200 && status < 300, status, json: async () => body });
}

test('fetchArea returns normalized alerts and jams on 200', async () => {
  stubFetch(200, fixture);
  const { alerts, jams } = await wazeApi.fetchArea('k', { bottom: 35.78, left: 14.18, top: 36.09, right: 14.58 });
  assert.equal(alerts.length, fixture.data.alerts.length);
  assert.equal(jams.length, fixture.data.jams.length);
  assert.ok(alerts.every((a) => a.id && a.location && typeof a.location.x === 'number'));
});

test('fetchArea maps HTTP statuses to error kinds', async () => {
  for (const [status, kind] of [[403, 'auth'], [401, 'auth'], [429, 'quota'], [402, 'quota'], [500, 'server']]) {
    stubFetch(status, {});
    await assert.rejects(
      wazeApi.fetchArea('k', { bottom: 1, left: 1, top: 2, right: 2 }),
      (e) => e.kind === kind,
      `status ${status} should map to kind "${kind}"`
    );
  }
});

test('fetchArea rejects an OK-status body with missing data as server error', async () => {
  stubFetch(200, { status: 'OK' });
  await assert.rejects(wazeApi.fetchArea('k', { bottom: 1, left: 1, top: 2, right: 2 }), (e) => e.kind === 'server');
});
