const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseBbox, loadDotEnv } = require('../src/config');

test('parseBbox accepts an object and validates orientation', () => {
  const b = parseBbox({ bottom: 35.78, left: 14.18, top: 36.09, right: 14.58 });
  assert.deepEqual(b, { bottom: 35.78, left: 14.18, top: 36.09, right: 14.58 });
});

test('parseBbox accepts a "bottom,left,top,right" string', () => {
  const b = parseBbox('35.78,14.18,36.09,14.58');
  assert.equal(b.bottom, 35.78);
  assert.equal(b.right, 14.58);
});

test('parseBbox rejects flipped or malformed boxes', () => {
  assert.throws(() => parseBbox({ bottom: 36.5, left: 14.18, top: 36.09, right: 14.58 }), /south of top/);
  assert.throws(() => parseBbox({ bottom: 35.78, left: 15, top: 36.09, right: 14.58 }), /west of right/);
  assert.throws(() => parseBbox('1,2,3'), /bad bbox/);
  assert.throws(() => parseBbox({ bottom: 1, left: 2, top: 3 }), /right missing/);
});

test('loadDotEnv parses KEY=VALUE, strips quotes, skips comments, never overrides real env', () => {
  const f = path.join(os.tmpdir(), `dotenv-test-${process.pid}`);
  fs.writeFileSync(f, '# comment\nFOO_TEST_KEY=hello\nQUOTED_TEST_KEY="world"\nPATH=/should/not/win\n');
  delete process.env.FOO_TEST_KEY;
  delete process.env.QUOTED_TEST_KEY;
  const realPath = process.env.PATH;
  loadDotEnv(f);
  assert.equal(process.env.FOO_TEST_KEY, 'hello');
  assert.equal(process.env.QUOTED_TEST_KEY, 'world');
  assert.equal(process.env.PATH, realPath);
  fs.unlinkSync(f);
});
