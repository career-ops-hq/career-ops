// tests/aggregate-tokens-state-and-steps.test.mjs — the token report the runner
// prints at the end of every batch must count every offer and every step once.
//
// Two ways it did not:
//
// 1. It read the state file with `lines.slice(1)`, dropping the first line as the
//    header whatever that line was. A state file without its header row (an
//    older file, or one a tool rewrote) lost its first offer's tokens entirely:
//    the report is the only record of what a run spent, so the run's total came
//    out low with nothing to show the offer was missing.
//
// 2. It took a step name from the worker's breakdown block verbatim, so a log
//    that printed `Evaluation:` got its own row beside `evaluation:`, and the
//    aggregate listed a step reading "(zero-token by design)" next to a phantom
//    one carrying the tokens.
//
// Run:  node --test tests/aggregate-tokens-state-and-steps.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { rmSync } from './helpers.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const HEADER = 'id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\tscore\terror\tretries';
const row = (id, status, num) => [id, `https://example.com/jobs/${id}`, status, '-', '-', num, '-', '-', '0'].join('\t');

/** A copy of the script beside a data root it reads, since it resolves paths from itself. */
function fixture({ stateLines, logs }) {
  const dir = mkdtempSync(join(tmpdir(), 'aggregate-tokens-'));
  for (const part of ['batch/aggregate-tokens.mjs', 'lib', 'utils']) cpSync(join(ROOT, part), join(dir, part), { recursive: true });
  mkdirSync(join(dir, 'batch', 'logs'), { recursive: true });
  mkdirSync(join(dir, 'reports'), { recursive: true });
  writeFileSync(join(dir, 'batch', 'batch-state.tsv'), stateLines.join('\n') + '\n');
  for (const [name, text] of Object.entries(logs)) writeFileSync(join(dir, 'batch', 'logs', name), text);
  writeFileSync(join(dir, 'reports', '001-acme-2026-01-05.md'), '# Acme\n');
  writeFileSync(join(dir, 'reports', '002-globex-2026-01-05.md'), '# Globex\n');
  const run = spawnSync(process.execPath, [join(dir, 'batch', 'aggregate-tokens.mjs')], { cwd: dir, encoding: 'utf8', timeout: 60_000 });
  return { dir, run, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

const proseLog = 'Usage: 1200 input tokens, 300 output tokens\n';

test('a state file with no header row still reports every offer\'s tokens', (t) => {
  const f = fixture({
    stateLines: [row(1, 'completed', '001'), row(2, 'completed', '002')],
    logs: { '001-1.log': proseLog, '002-2.log': proseLog },
  });
  t.after(f.cleanup);
  assert.equal(f.run.status, 0, f.run.stderr);
  assert.deepEqual(f.run.stdout.match(/^Worker #\d+.*$/gm), [
    'Worker #1 (Acme, report 001):',
    'Worker #2 (Globex, report 002):',
  ], `every offer in the file is reported: ${f.run.stdout}`);
  assert.match(f.run.stdout, /total:\s+3\.0k tokens/, `both offers are counted: ${f.run.stdout}`);
});

test('a capitalised step name lands in that step instead of a second row', (t) => {
  const f = fixture({
    stateLines: [HEADER, row(1, 'completed', '001'), row(2, 'completed', '002')],
    logs: {
      '001-1.log': proseLog,
      '002-2.log': 'Token breakdown:\n  Evaluation: 2.0k prompt / 0.4k completion\n  total: 2.4k\n\n',
    },
  });
  t.after(f.cleanup);
  assert.equal(f.run.status, 0, f.run.stderr);
  assert.doesNotMatch(f.run.stdout, /Evaluation:/, `one row per step: ${f.run.stdout}`);
  assert.match(f.run.stdout, /evaluation:\s+2\.0k prompt \/ 0\.4k completion/, `the tokens stay with the step: ${f.run.stdout}`);
});

test('the report total counts each offer once', (t) => {
  const f = fixture({
    stateLines: [HEADER, row(1, 'completed', '001'), row(2, 'completed', '002')],
    logs: { '001-1.log': proseLog, '002-2.log': proseLog },
  });
  t.after(f.cleanup);
  assert.equal(f.run.status, 0, f.run.stderr);
  const aggregate = f.run.stdout.split('=== Aggregated Token Breakdown ===')[1] ?? '';
  assert.match(aggregate, /total:\s+3\.0k tokens/, `1200+300 twice is 3.0k: ${aggregate}`);
});

test('two custom steps that differ only by case stay apart', (t) => {
  // Only the three steps the report starts with are folded. A worker's own
  // step names are its own: merging them case-insensitively would overwrite
  // one row's tokens with the other's.
  const f = fixture({
    stateLines: [HEADER, row(1, 'completed', '001'), row(2, 'completed', '002')],
    logs: {
      '001-1.log': 'Token breakdown:\n  Job Analysis: 1.0k prompt / 0.1k completion\n  job analysis: 0.5k prompt / 0.2k completion\n  total: 1.8k\n\n',
      '002-2.log': proseLog,
    },
  });
  t.after(f.cleanup);
  assert.equal(f.run.status, 0, f.run.stderr);
  assert.match(f.run.stdout, /Job Analysis:\s+1\.0k prompt \/ 0\.1k completion/, `the first row keeps its tokens: ${f.run.stdout}`);
  assert.match(f.run.stdout, /job analysis:\s+0\.5k prompt \/ 0\.2k completion/, `and the second its own: ${f.run.stdout}`);
});
