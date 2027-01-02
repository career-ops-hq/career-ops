// Two additions can have one file name: batch workers name the TSV after the
// offer id, and ids start at 1 again with a new batch-input.tsv. Archiving the
// second one replaced the first in merged/, the only copy of that addition.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { NODE, ROOT, rmSync } from './helpers.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const addition = (num, company, score = '4.2') => 'num\tdate\tcompany\trole\tstatus\tscore\tpdf\treport\tnotes\n'
  + `${num}\t2026-10-01\t${company}\tPlatform Engineer\tEvaluated\t${score}/5\t❌\t[${num}](reports/00${num}-${company.toLowerCase()}-2026-10-01.md)\tok\n`;

function workspace(t) {
  const work = mkdtempSync(join(tmpdir(), 'cops-archive-collision-'));
  t.after(() => rmSync(work, { recursive: true, force: true }));
  const adds = join(work, 'adds');
  const merged = join(adds, 'merged');
  const tracker = join(work, 'applications.md');
  mkdirSync(adds);
  writeFileSync(tracker, [
    '# Applications Tracker', '',
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
    '|---|------|---------|------|-------|--------|-----|--------|-------|', '',
  ].join('\n'));
  return {
    merge(content, flags = []) {
      writeFileSync(join(adds, '1.tsv'), content);
      const r = spawnSync(NODE, [join(ROOT, 'merge-tracker.mjs'), ...flags], {
        encoding: 'utf-8', timeout: 30_000,
        env: {
          ...process.env, CAREER_OPS_ROOT: work, CAREER_OPS_DATA_DIR: '', CAREER_OPS_FOLLOWUPS: '',
          CAREER_OPS_TRACKER: tracker, CAREER_OPS_ADDITIONS: adds, CAREER_OPS_BATCH_STATE: join(work, 'batch-state.tsv'),
        },
      });
      assert.equal(r.status, 0, describeSpawn(r));
      assert.equal(existsSync(join(adds, '1.tsv')), false);
      return `${r.stdout}${r.stderr}`;
    },
    archive: () => Object.fromEntries(readdirSync(merged).sort().map((f) => [f, readFileSync(join(merged, f), 'utf-8')])),
    remove: (f) => rmSync(join(merged, f)),
    tracker: () => readFileSync(tracker, 'utf-8'),
  };
}

test('an addition for another report does not replace the archived one', (t) => {
  const ws = workspace(t);
  ws.merge(addition(1, 'Acme'));
  const out = ws.merge(addition(2, 'Globex'));
  ws.merge(addition(3, 'Initech'));
  assert.deepEqual(ws.archive(), {
    '1.2.tsv': addition(2, 'Globex'), '1.3.tsv': addition(3, 'Initech'), '1.tsv': addition(1, 'Acme'),
  });
  for (const company of ['Acme', 'Globex', 'Initech']) assert.match(ws.tracker(), new RegExp(`\\| ${company} \\|`));
  assert.match(out, /merged\/ already has a 1\.tsv for another report.*1\.2\.tsv/);
});

test('a new version for the same report still replaces the archived one', (t) => {
  const ws = workspace(t);
  ws.merge(addition(1, 'Acme'));
  ws.merge(addition(1, 'Acme', '4.6'));
  assert.deepEqual(ws.archive(), { '1.tsv': addition(1, 'Acme', '4.6') });
  // Also when the one it replaces was archived under a second name.
  ws.merge(addition(2, 'Globex'));
  ws.merge(addition(2, 'Globex', '3.9'));
  assert.deepEqual(ws.archive(), { '1.2.tsv': addition(2, 'Globex', '3.9'), '1.tsv': addition(1, 'Acme', '4.6') });
});

test('the archive identity is the report cell, not a report named in the notes', (t) => {
  const ws = workspace(t);
  const headed = (old) => 'num\tdate\tcompany\trole\tstatus\tscore\tpdf\tnotes\treport\n'
    + `1\t2026-10-01\tAcme\tPlatform Engineer\tEvaluated\t4.2/5\t❌\tsee [9](reports/${old}.md)\t[1](reports/001-acme-2026-10-01.md)\n`;
  ws.merge(headed('002-old'));
  ws.merge(headed('003-old'));
  assert.deepEqual(ws.archive(), { '1.tsv': headed('003-old') });
});

test('a matching report is replaced even past a gap in the numbered names', (t) => {
  const ws = workspace(t);
  for (const [n, company] of [[1, 'Acme'], [2, 'Globex'], [3, 'Initech']]) ws.merge(addition(n, company));
  ws.remove('1.2.tsv');
  ws.merge(addition(3, 'Initech', '3.1'));
  assert.deepEqual(ws.archive(), { '1.3.tsv': addition(3, 'Initech', '3.1'), '1.tsv': addition(1, 'Acme') });
});

test('a headerless archived addition is not replaced by a headed one for another report', (t) => {
  const ws = workspace(t);
  const headerless = '1\t2026-10-01\tAcme\tPlatform Engineer\tEvaluated\t4.2/5\t❌\t[1](reports/001-acme-2026-10-01.md)\tok\n';
  ws.merge(headerless, ['--allow-headerless']);
  ws.merge(addition(2, 'Globex'));
  assert.deepEqual(ws.archive(), { '1.2.tsv': addition(2, 'Globex'), '1.tsv': headerless });
});

test('an addition with no report link does not replace an archived report', (t) => {
  const ws = workspace(t);
  const skip = 'num\tdate\tcompany\trole\tstatus\tscore\tpdf\treport\tnotes\n'
    + '2\t2026-10-01\tGlobex\tPlatform Engineer\tSKIP\tN/A\t❌\t—\tdealbreaker\n';
  ws.merge(addition(1, 'Acme'));
  ws.merge(skip);
  assert.deepEqual(ws.archive(), { '1.2.tsv': skip, '1.tsv': addition(1, 'Acme') });
});

test('report names that differ after a parenthesis are different reports', (t) => {
  const ws = workspace(t);
  const remote = (num, company, v) => addition(num, company).replace(/reports\/[^)]*/, `reports/001-acme-(remote)-${v}.md`);
  ws.merge(remote(1, 'Acme', 'a'));
  ws.merge(remote(2, 'Globex', 'b'));
  assert.deepEqual(ws.archive(), { '1.2.tsv': remote(2, 'Globex', 'b'), '1.tsv': remote(1, 'Acme', 'a') });
});
