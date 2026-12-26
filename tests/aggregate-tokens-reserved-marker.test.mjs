// tests/aggregate-tokens-reserved-marker.test.mjs — the token summary never
// takes a job's company from its reservation marker.
//
// batch/aggregate-tokens.mjs reads the company from the first file in reports/
// with the job's number. A job that paused at a usage limit has a log but no
// report yet, only `002-RESERVED.md`, so it was listed as
// "Worker #2 (RESERVED, report 002)".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

test('a reservation marker is not read as the company in the token summary', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'aggregate-tokens-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  // The script reads the batch and reports/ beside itself, so it runs from a copy.
  for (const part of ['batch/aggregate-tokens.mjs', 'lib', 'utils']) {
    cpSync(join(ROOT, part), join(dir, part), { recursive: true });
  }
  mkdirSync(join(dir, 'batch', 'logs'));
  mkdirSync(join(dir, 'reports'));

  const row = (id, status, num) => [id, `https://example.com/jobs/${id}`, status, '-', '-', num, '-', '-', '0'].join('\t');
  writeFileSync(join(dir, 'batch', 'batch-state.tsv'), [
    'id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\tscore\terror\tretries',
    row(1, 'completed', '001'),
    row(2, 'paused_rate_limit', '002'),
    row(3, 'completed', '003'),
  ].join('\n') + '\n');
  for (const [num, id] of [['001', 1], ['002', 2], ['003', 3]]) {
    writeFileSync(join(dir, 'batch', 'logs', `${num}-${id}.log`), 'Usage: 1200 input tokens, 300 output tokens\n');
  }
  writeFileSync(join(dir, 'reports', '001-acme-2026-01-05.md'), '# Acme\n');
  writeFileSync(join(dir, 'reports', '002-RESERVED.md'), '');
  // A marker can still sit beside the report it was reserved for.
  writeFileSync(join(dir, 'reports', '003-RESERVED.md'), '');
  writeFileSync(join(dir, 'reports', '003-globex-2026-01-05.md'), '# Globex\n');

  const r = spawnSync(process.execPath, [join(dir, 'batch', 'aggregate-tokens.mjs')], { cwd: dir, encoding: 'utf8', timeout: 30_000 });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.stdout.match(/^Worker #.*$/gm), [
    'Worker #1 (Acme, report 001):',
    'Worker #2 (report 002):',
    'Worker #3 (Globex, report 003):',
  ]);
});
