// tests/calibrate-interview-then-rejected.test.mjs
//
// An application recorded with /outcome as interview_progress and later as
// rejected reached an interview. calibrate read only the last journal entry, so
// it counted that application as "no interview", while stats.mjs counted it as
// interviewed from the status log of the same two commands.
//
// Run:  node --test tests/calibrate-interview-then-rejected.test.mjs

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { computeCalibration, parseOutcomeJournal } from '../calibrate.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const journal = (...types) => parseOutcomeJournal(
  types.map((type) => `## Entry: 2026-01-01\n- **Outcome Type**: ${type}\n`).join('\n'),
);

/** Interviews and offers counted for one 4.6 application. */
function counted(types, { status = 'Rejected', reached } = {}) {
  const out = computeCalibration(
    [{ num: 1, company: 'Acme', score: 4.6, status }],
    types ? new Map([[1, journal(...types)]]) : new Map(),
    { minBandN: 1, reached },
  );
  const { n, interviews, offers } = out.bands.find((b) => b.band === '>=4.5');
  return { n, interviews, offers };
}

test('a later outcome does not erase the stage an earlier entry reached', () => {
  for (const [types, interviews, offers] of [
    [['interview_progress', 'rejected'], 1, 0],
    [['interview', 'rejection'], 1, 0], // aliases
    [['interview_progress', 'no_response'], 1, 0],
    [['interview_only', 'rejected'], 1, 0],
    [['offer_received', 'rejected'], 1, 1], // a withdrawn offer
    [['interview_progress', 'offer_received', 'rejected'], 1, 1],
    // Controls: no entry records an interview.
    [['rejected'], 0, 0],
    [['no_response'], 0, 0],
    [['no_response', 'rejected'], 0, 0],
    // Control: the last entry alone still proves its own stage.
    [['interview_only'], 1, 0],
    [['offer_declined'], 1, 1],
  ]) {
    assert.deepEqual(counted(types), { n: 1, interviews, offers }, types.join(' then '));
  }
});

test('the outcome type is still the last entry', () => {
  assert.equal(journal('interview_progress', 'rejected').latestType, 'rejected');
  assert.equal(journal('offer_received', 'rejected').latestType, 'rejected');
});

test('an unreadable last entry clears the earlier stages too', () => {
  const read = journal('offer_received', 'withdrawn_by_employer');
  assert.deepEqual([read.latestType, read.reachedInterview, read.reachedOffer], [null, false, false]);
  assert.deepEqual(counted(['offer_received', 'withdrawn_by_employer']), { n: 1, interviews: 0, offers: 0 });
});

test('the journal still outranks the status log', () => {
  const reached = new Map([[1, { reachedInterview: true, reachedOffer: true }]]);
  assert.deepEqual(counted(['rejected'], { reached }), { n: 1, interviews: 0, offers: 0 });
  assert.deepEqual(counted(['interview_progress', 'rejected'], { reached }), { n: 1, interviews: 1, offers: 0 });
  // Without a journal the status log decides, as before.
  assert.deepEqual(counted(null, { reached }), { n: 1, interviews: 1, offers: 1 });
});

test('interviewed-then-rejected applications no longer invert the verdict', () => {
  const rows = [];
  const journals = new Map();
  const add = (count, score, ...types) => {
    for (let i = 0; i < count; i++) {
      const num = rows.length + 1;
      rows.push({ num, company: `C${num}`, score, status: 'Rejected' });
      journals.set(num, journal(...types));
    }
  };
  add(6, 4.6, 'interview_progress', 'rejected');
  add(4, 4.6, 'rejected');
  add(2, 3.2, 'interview_only');
  add(8, 3.2, 'rejected');

  const out = computeCalibration(rows, journals);
  const rate = (band) => out.bands.find((b) => b.band === band).interviewRate;
  assert.equal(rate('>=4.5'), 60, '6 of 10 reached an interview');
  assert.equal(rate('<3.5'), 20, '2 of 10 reached an interview');
  assert.equal(out.verdict.kind, 'separating');
});

test('calibrate and stats agree on outcomes recorded with outcome.mjs', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'calibrate-interview-rejected-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'data'));
  writeFileSync(join(root, 'cv.md'), '# Fictional CV\n');
  writeFileSync(join(root, 'data', 'applications.md'), [
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
    '|---|---|---|---|---|---|---|---|---|',
    '| 1 | 2026-09-01 | Acme | Engineer | 4.6/5 | Applied | — | — | |',
    '| 2 | 2026-09-01 | Globex | Engineer | 4.7/5 | Applied | — | — | |',
    '',
  ].join('\n'));
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.toUpperCase().startsWith('CAREER_OPS_')) delete env[key];
  env.CAREER_OPS_ROOT = root;
  const run = (script, ...args) => {
    const path = fileURLToPath(new URL(`../${script}`, import.meta.url));
    const result = spawnSync(process.execPath, [path, ...args], { cwd: root, env, encoding: 'utf8', timeout: 60_000 });
    assert.equal(result.status, 0, describeSpawn(result, `${script} ${args.join(' ')}`));
    return result.stdout;
  };

  run('outcome.mjs', '1', 'interview_progress', '--stage', 'Tech Screen');
  run('outcome.mjs', '1', 'rejected');
  run('outcome.mjs', '2', 'rejected');

  const { bands } = JSON.parse(run('calibrate.mjs', '--json', '--min-band-n', '1'));
  assert.deepEqual(bands.find((b) => b.band === '>=4.5'), {
    band: '>=4.5', n: 2, interviews: 1, offers: 0, interviewRate: 50, offerRate: 0,
  });
  const { funnel } = JSON.parse(run('stats.mjs'));
  assert.deepEqual([funnel.everInterview, funnel.everOffer, funnel.interviewRate], [1, 0, 50]);
});
