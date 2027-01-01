// tests/verify-cv-facts-units-ranges.test.mjs — units, other currencies, ranges
// and bare magnitudes each make a claim the fact gate checks.
//
// metricClaims read counts against a noun list, percentages, multipliers and
// USD/EUR/GBP amounts. Everything else produced no claim, so the gate passed it
// whatever the sources said: "p99 latency 80 ms", "a 2 PB lake", "10k QPS",
// "CHF 3M", "INR 5 crore", "30M ARR", "from 30 to 60". In "40 → 400 deals"
// neither figure was read, and adding "deals" alone would still have read only
// the 400.
//
// Run:  node --test tests/verify-cv-facts-units-ranges.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { metricClaims, auditClaims } from '../verify-cv-facts.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const claims = (text) => [...metricClaims(text)].sort();

// ──────────────────────────────────────────────────────── each shape is a claim

test('a change written with an arrow claims both ends, with the noun', () => {
  assert.deepEqual(claims('Grew pipeline from 40 → 400 deals.'), ['40 deals', '400 deals']);
  assert.deepEqual(claims('Grew pipeline 40 -> 400 deals.'), ['40 deals', '400 deals']);
});

test('a latency, a storage size and a throughput are claims', () => {
  assert.deepEqual(claims('Cut p99 latency to 80 ms.'), ['80 ms']);
  assert.deepEqual(claims('Cut p99 latency to 80ms.'), ['80 ms']);
  assert.deepEqual(claims('Ran a 2 PB data lake.'), ['2 pb']);
  assert.deepEqual(claims('Moved 40 TB nightly.'), ['40 tb']);
  assert.deepEqual(claims('Served 10k QPS at peak.'), ['10k qps']);
});

test('an amount in CHF or INR is a claim, before or after the figure', () => {
  assert.deepEqual(claims('Owned a CHF 3M budget.'), ['chf3m']);
  assert.deepEqual(claims('Owned a 3M CHF budget.'), ['chf3m']);
  assert.deepEqual(claims('Closed INR 5 crore in revenue.'), ['₹5cr']);
  assert.deepEqual(claims('Closed ₹5 crore in revenue.'), ['₹5cr']);
});

test('a range with no unit claims both ends as bare numbers', () => {
  assert.deepEqual(claims('Grew the team from 30 to 60.'), ['30', '60']);
});

test('a range end borrows the unit of the other end', () => {
  assert.deepEqual(claims('Lifted retention from 30 to 60%.'), ['30%', '60%']);
  assert.deepEqual(claims('Cut latency from 300 to 80 ms.'), ['300 ms', '80 ms']);
  assert.deepEqual(claims('Grew the team from 30 to 60 engineers.'), ['30 engineers', '60 engineers']);
  assert.deepEqual(claims('Grew the team from 20 engineers to 40.'), ['20 engineers', '40 engineers']);
  assert.deepEqual(claims('Grew pipeline from 40 deals → 400.'), ['40 deals', '400 deals']);
  assert.deepEqual(auditClaims('Grew the team from 20 engineers to 40.', 'Managed 20 engineers. Delivered 40 projects.').invented, ['40 engineers']);
});

test('a unit figure about the addressed employer is not the candidate\'s claim', () => {
  assert.deepEqual(claims('You shipped 2 PB of data last quarter.'), []);
  assert.deepEqual(claims('I managed your 2 PB data lake.'), ['2 pb']);
  // "your" as the object of the candidate's verb leaves the figure theirs.
  assert.deepEqual(claims('Your team reduced costs by 40%.'), []);
  assert.deepEqual(auditClaims('Reduced your infrastructure costs by 40%.', 'Reduced infrastructure costs by 20%.').invented, ['40%']);
  assert.deepEqual(auditClaims('My team reduced your infrastructure costs by 40%.', 'Reduced infrastructure costs by 20%.').invented, ['40%']);
  assert.deepEqual(claims('Grew your ARR to 30M.'), ['30m']);
});

test('a magnitude with no noun is a bare claim', () => {
  assert.deepEqual(claims('Reached 30M ARR.'), ['30m']);
  assert.deepEqual(claims('Owned 50 accounts.'), ['50 accounts']);
});

test('years, posting figures and unitless words stay out', () => {
  assert.deepEqual(claims('Worked there from 2019 to 2021.'), []);
  assert.deepEqual(claims('I admire how your team grew from 30 to 60.'), []);
  assert.deepEqual(claims('Holds an MS degree.'), []);
  assert.deepEqual(claims('Shipped v1 → v2.'), []);
});

// ─────────────────────────────────────────────────── an unbacked claim blocks

test('each shape is invented when the source states another figure', () => {
  assert.deepEqual(auditClaims('Grew pipeline from 40 → 400 deals.', 'Closed 40 deals.').invented, ['400 deals']);
  assert.deepEqual(auditClaims('Cut p99 latency to 80 ms.', 'Cut p99 latency to 120 ms.').invented, ['80 ms']);
  assert.deepEqual(auditClaims('Ran a 2 PB data lake.', 'Ran a 2 TB data lake.').invented, ['2 pb']);
  assert.deepEqual(auditClaims('Owned a CHF 3M budget.', 'Owned a CHF 1M budget.').invented, ['chf3m']);
  assert.deepEqual(auditClaims('Grew the team from 30 to 60.', 'Grew the team from 30 to 45.').invented, ['60']);
  assert.deepEqual(auditClaims('Reached 30M ARR.', 'Reached $20M ARR.').invented, ['30m']);
});

test('each shape passes when the source states the same figure', () => {
  assert.deepEqual(auditClaims('Grew pipeline from 40 → 400 deals.', 'Grew pipeline from 40 to 400 deals.').invented, []);
  assert.deepEqual(auditClaims('Cut p99 latency to 80 ms.', 'p99 latency: 80ms').invented, []);
  assert.deepEqual(auditClaims('Owned a CHF 3M budget.', 'Budget: 3M CHF').invented, []);
  // A bare number is backed by the same number anywhere in the source.
  assert.deepEqual(auditClaims('Grew the team from 30 to 60.', 'Grew the team from 30 to 60 engineers.').invented, []);
  assert.deepEqual(auditClaims('Reached 30M ARR.', 'Reached $30M ARR.').invented, []);
  // A hyphenated range in the source backs a spelled-out one.
  assert.deepEqual(auditClaims('Mentored from 3 to 5 engineers.', 'Mentored 3-5 engineers.').invented, []);
});

// ────────────────────────────────────────────────────────────────── the CLI gate

function run({ source, generated }) {
  const dataRoot = mkdtempSync(join(tmpdir(), 'career-ops-units-ranges-'));
  writeFileSync(join(dataRoot, 'cv.md'), `# CV\n\n- ${source}\n`);
  writeFileSync(join(dataRoot, 'answers.md'), `${generated}\n`);
  try {
    const r = spawnSync(
      process.execPath,
      [join(ROOT, 'verify-cv-facts.mjs'), join(dataRoot, 'answers.md'), '--json'],
      {
        cwd: dataRoot,
        encoding: 'utf-8',
        timeout: 60_000,
        env: { ...process.env, CAREER_OPS_ROOT: dataRoot, CAREER_OPS_DATA_DIR: '' },
      },
    );
    assert.equal(r.error, undefined, `spawn failed: ${r.error?.message}`);
    return r;
  } finally {
    rmSync(dataRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

test('the CLI blocks every unbacked shape in one document', () => {
  const r = run({
    source: 'Closed 40 deals. Cut p99 latency to 120 ms. Ran a 2 TB lake. Owned a CHF 1M budget. Grew the team to 45.',
    generated: [
      'Grew pipeline from 40 → 400 deals.',
      'Cut p99 latency to 80 ms.',
      'Ran a 2 PB lake.',
      'Owned a CHF 3M budget.',
      'Grew the team from 30 to 60.',
    ].join('\n\n'),
  });
  assert.equal(r.status, 1, describeSpawn(r));
  const parsed = JSON.parse(r.stdout);
  assert.equal(parsed.verdict, 'block');
  assert.deepEqual(parsed.invented.sort(), ['2 pb', '30', '400 deals', '60', '80 ms', 'chf3m']);
});

test('the CLI passes the same document when the source backs it', () => {
  const r = run({
    source: 'Grew pipeline from 40 to 400 deals. Cut p99 latency to 80 ms. Ran a 2 PB lake. Owned a CHF 3M budget. Grew the team from 30 to 60 engineers.',
    generated: [
      'Grew pipeline from 40 → 400 deals.',
      'Cut p99 latency to 80 ms.',
      'Ran a 2 PB lake.',
      'Owned a CHF 3M budget.',
      'Grew the team from 30 to 60.',
    ].join('\n\n'),
  });
  assert.equal(r.status, 0, describeSpawn(r));
  assert.equal(JSON.parse(r.stdout).invented.length, 0);
});
