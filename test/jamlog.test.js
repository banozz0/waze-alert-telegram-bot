const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const jamlog = require('../src/jamlog');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jamlog-test-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

const jam = (id, o = {}) => ({ id, street: 'Triq A', city: 'Qormi', lengthM: 500, speedKmh: 10, delaySec: 120, level: 3, blockAlertId: null, ...o });
const readLines = (f) => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean);

test('record keeps one line per jam per day, shadows flagged blocked', () => {
  const f = path.join(dir, 'a.jsonl');
  jamlog.setFile(f);
  jamlog.record([jam('j1'), jam('j2', { blockAlertId: 'alert-x', delaySec: null })]);
  jamlog.record([jam('j1')]); // same fetch again, same day -> no new line
  const lines = readLines(f).map((l) => JSON.parse(l));
  assert.equal(lines.length, 2);
  assert.equal(lines[0].delaySec, 120);
  assert.equal(lines[1].blocked, true);
  assert.equal(lines[1].delaySec, 0);
});

test('record survives a missing dir and bad input without throwing', () => {
  jamlog.setFile(path.join(dir, 'nope', 'deep', 'b.jsonl')); // append will fail -> swallowed
  jamlog.record([jam('x')]);
  jamlog.record(null);
  jamlog.record([{ notAJam: true }]);
});
