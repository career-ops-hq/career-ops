// tests/skill-extract-blank-lines.test.mjs: a long run of blank lines is read
// in linear time, and a blank line changes no result.
//
// The sentence-start pattern in front of "Go to" and "Excel in" began a match
// at every blank line and read the rest of the run each time, so a posting with
// 40,000 blank lines in a row took seconds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractSkills } from '../skill-extract.mjs';

// Ten times the input may take ten times as long, not a hundred. A slow runner
// alone does not fail it: the large run must also take over a second.
function assertLinear(label, build, small = 4000, large = 40000) {
  const time = (n) => {
    const text = build(n);
    const started = performance.now();
    extractSkills(text);
    return performance.now() - started;
  };
  const smallRun = Math.max(time(small), 1);
  const largeRun = time(large);
  assert.ok(largeRun < 1000 || largeRun / smallRun < 40,
    `${label} scaled superlinearly: ${Math.round(smallRun)} ms for ${small}, ${Math.round(largeRun)} ms for ${large}`);
}

test('a long run of blank lines is read in linear time', () => {
  assertLinear('LF', (n) => `Python${'\n'.repeat(n)}Docker`);
  assertLinear('CRLF', (n) => `Python${'\r\n'.repeat(n / 2)}Docker`);
  assertLinear('lines of blanks', (n) => `Python${' \n'.repeat(n / 2)}Docker`);
});

test('the verb after blank lines is still the verb, and the skill still counts', () => {
  for (const gap of ['\n\n', '\r\n\r\n', '\n \t\n', '\n\u00a0\n', '\n\n\n\n']) {
    const at = JSON.stringify(gap);
    assert.deepEqual([...extractSkills(`Docker${gap}Go to market with us`)], ['Docker'], at);
    assert.deepEqual([...extractSkills(`Docker or${gap}Go to market with us`)], ['Docker'], at);
    assert.deepEqual([...extractSkills(`Docker${gap}Excel in a fast team`)], ['Docker'], at);
    assert.deepEqual([...extractSkills(`Docker${gap}- Go above and beyond`)], ['Docker'], at);
    assert.ok(extractSkills(`Docker${gap}Go or Rust`).has('Go'), at);
    assert.ok(extractSkills(`Docker${gap}Excel, SQL`).has('Excel'), at);
  }
});
