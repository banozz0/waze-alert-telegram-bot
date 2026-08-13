const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const usage = require('../src/usage');

const tmp = (n) => path.join(os.tmpdir(), `usage-test-${process.pid}-${n}.jsonl`);
const readLines = (f) => fs.readFileSync(f, 'utf8').trim().split('\n').map((l) => JSON.parse(l));

test('record appends one line per call in the agreed shape', () => {
  const f = tmp('shape');
  try { fs.unlinkSync(f); } catch (_) {}
  usage.record('eta', 'telegram', true, 812.6, f);
  usage.record('jams', 'cli', false, 40, f);
  const lines = readLines(f);
  assert.equal(lines.length, 2);
  const [a, b] = lines;
  assert.deepEqual(Object.keys(a), ['ts', 'cmd', 'src', 'ok', 'ms']);
  assert.equal(a.ts, new Date(a.ts).toISOString()); // ISO, round-trips
  assert.equal(a.cmd, 'eta');
  assert.equal(a.src, 'telegram');
  assert.equal(a.ok, true);
  assert.equal(a.ms, 813);
  assert.ok(Number.isInteger(a.ms));
  assert.equal(b.ok, false);
  assert.equal(b.cmd, 'jams');
  assert.equal(b.src, 'cli');
  fs.unlinkSync(f);
});

test('record swallows write errors — telemetry never breaks a reply', () => {
  assert.doesNotThrow(() => usage.record('police', 'cli', true, 1, os.tmpdir())); // a directory, not a file
});

test('track times the call, records ok, and still returns what the handler returned', async () => {
  const f = tmp('track');
  try { fs.unlinkSync(f); } catch (_) {}
  assert.equal(await usage.track('police', 'telegram', () => 'sent', f), 'sent');
  await usage.track('jams', 'telegram', async () => false, f);   // handler couldn't serve it
  await assert.rejects(usage.track('eta', 'telegram', async () => { throw new Error('boom'); }, f), /boom/);
  const lines = readLines(f);
  assert.deepEqual(lines.map((l) => [l.cmd, l.ok]), [['police', true], ['jams', false], ['eta', false]]);
  assert.ok(lines.every((l) => Number.isInteger(l.ms) && l.ms >= 0));
  fs.unlinkSync(f);
});
