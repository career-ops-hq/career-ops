// tests/run-end-description.test.mjs — a child killed by run()'s timeout must
// read as killed, not as an ordinary failure (#8375).
//
// `node --test` handles SIGTERM and exits 1, so on POSIX when run()'s timeout
// fires on it the record is status 1, signal null, code 'ETIMEDOUT'. The web-unit batch in
// test-all.mjs decided "killed" from the signal alone and so reported a timeout
// as `failed` with nothing to say the budget had run out, which gets debugged as
// an assertion failure. describeRunEnd() reads the code too, the way the
// in-process node:test path already did.

import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as helpers from './helpers.mjs';

const { pass, fail, run, lastRunFailure, NODE, ROOT } = helpers;

const tmp = mkdtempSync(join(tmpdir(), 'run-end-'));
try {
  if (typeof helpers.describeRunEnd !== 'function') {
    fail('helpers.mjs must export describeRunEnd(failure, budgetMs)');
  } else {
    const { describeRunEnd } = helpers;

    // Pure mapping.
    const cases = [
      [{ code: 'ETIMEDOUT', signal: null, status: 1 }, 'killed after 2s'],
      [{ code: null, signal: 'SIGKILL', status: null }, 'killed: SIGKILL'],
      [{ code: 'ETIMEDOUT', signal: 'SIGTERM', status: null }, 'killed after 2s'],
      [{ code: null, signal: null, status: 3 }, 'exit 3'],
      [null, 'exit ?'],
    ];
    for (const [rec, want] of cases) {
      const got = describeRunEnd(rec, 2000);
      if (got === want) pass(`describeRunEnd(${JSON.stringify(rec)}) is "${want}"`);
      else fail(`describeRunEnd(${JSON.stringify(rec)}) was "${got}", wanted "${want}"`);
    }

    // Real child: a node --test that outlives the run() timeout.
    const slow = join(tmp, 'slow.test.mjs');
    // Dynamic imports in the fixtures: a raw static node:test import anywhere in
    // this file makes test-all.mjs dispatch it under `node --test`, whose runner
    // counts the suite as passed whatever fail() says here.
    writeFileSync(slow, "const { test } = await import('node:test');\ntest('sleeps', async () => { await new Promise((r) => setTimeout(r, 5000)); });\n");
    // An inherited NODE_TEST_CONTEXT (this file run under an outer `node --test`)
    // makes the child report upward and return at once instead of timing out.
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const out = run(NODE, ['--test', slow], { timeout: 1000, env });
    const f = lastRunFailure();
    // Only the code is portable here: POSIX gives status 1 / no signal, Windows
    // gives status null / SIGTERM. The pure cases above cover both records.
    if (out === null && f && f.code === 'ETIMEDOUT') {
      pass('a timed-out node --test child is recorded with code ETIMEDOUT');
    } else {
      fail(`timed-out child record did not carry ETIMEDOUT: ${JSON.stringify(f && { status: f.status, signal: f.signal, code: f.code })}`);
    }
    const said = describeRunEnd(f, 1000);
    if (said === 'killed after 1s') pass('the timed-out child reads "killed after 1s"');
    else fail(`the timed-out child read "${said}", wanted "killed after 1s"`);

    // Real child: fails in time, keeps its exit status.
    const bad = join(tmp, 'bad.test.mjs');
    writeFileSync(bad, "const { test } = await import('node:test');\nconst { default: assert } = await import('node:assert');\ntest('fails', () => { assert.equal(1, 2); });\n");
    const out2 = run(NODE, ['--test', bad], { timeout: 20000, env });
    const said2 = describeRunEnd(lastRunFailure(), 20000);
    if (out2 === null && said2 === 'exit 1') pass('an in-time failing child keeps "exit 1"');
    else fail(`an in-time failing child read "${said2}", wanted "exit 1"`);
  }

  // Structural: the batch site must describe its end with the helper, and the
  // run() timeout and the message must share one budget const, scaled by the
  // discovered file count with 180000 as the floor (#8375).
  const src = readFileSync(join(ROOT, 'test-all.mjs'), 'utf8');
  const lines = src.split('\n');
  const runLine = lines.find((l) => l.includes("'--experimental-strip-types'") && l.includes('webUnits'));
  const site = lines.find((l) => l.includes('fail(') && l.includes('webUnits.join('));
  const howLine = lines.find((l) => /describeRunEnd\s*\(\s*lastRunFailure\(\)\s*,/.test(l) && !l.includes('import'));
  const m = runLine && runLine.match(/timeout:\s*([A-Za-z_]\w*)/);
  const howVar = howLine && howLine.match(/^\s*const\s+(\w+)\s*=/);
  if (howLine && howVar && site && site.includes('${' + howVar[1] + '}')) pass('the web-unit batch failure line reports describeRunEnd()');
  else fail('the web-unit batch failure line must report describeRunEnd(lastRunFailure(), budget)');
  const decl = m && src.match(new RegExp(`const\\s+${m[1]}\\s*=\\s*Math\\.max\\(\\s*180_?000\\s*,\\s*webUnits\\.length\\s*\\*`));
  if (m && decl && howLine && howLine.includes(m[1])) pass('the web-unit batch timeout and its message share one budget const, 180 s floor scaled by file count');
  else fail('the web-unit batch run() timeout and message must share one const declared as Math.max(180_000, webUnits.length * …)');
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
