// tests/verify-ats-linearity.test.mjs — the self-test's "stays linear" checks
// must judge how the scanner's cost grows, not how fast the runner is.
//
// A fixed 1000 ms budget failed on a slow CI runner for a scanner that was
// linear. Multiplying both clocks (the checks read CPU time) stands in for a slow
// runner: every duration grows by the same factor, and the shape of the growth does not.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('../verify-ats.mjs', import.meta.url));
const SLOW_CLOCK = `
  const now = performance.now.bind(performance);
  performance.now = () => now() * 1000;
  const cpuUsage = process.cpuUsage.bind(process);
  process.cpuUsage = since => {
    const { user, system } = cpuUsage();
    return { user: user * 1000 - (since?.user ?? 0), system: system * 1000 - (since?.system ?? 0) };
  };
`;

test('the linearity checks pass when every duration is 1000 times longer', () => {
  const run = spawnSync(process.execPath, [
    '--import', `data:text/javascript,${encodeURIComponent(SLOW_CLOCK)}`,
    SCRIPT, '--self-test',
  ], { encoding: 'utf-8', timeout: 120_000 });
  assert.match(run.stdout, /verify-ats self-test: \d+ passed, \d+ failed/, run.stderr);
  // Only the scaling checks are asserted. The comment-backtracking check keeps
  // an absolute budget, which a scaled clock is free to exceed.
  assert.doesNotMatch(run.stdout, /FAIL: a long run of (open parentheses|unterminated comments) stays linear/);
});
