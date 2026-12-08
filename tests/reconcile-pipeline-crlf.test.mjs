// tests/reconcile-pipeline-crlf.test.mjs: reconcile-pipeline.mjs must rewrite a
// CRLF data/pipeline.md with CRLF, not turn the whole file into LF.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const SCRIPT = join(dirname(dirname(fileURLToPath(import.meta.url))), 'reconcile-pipeline.mjs');
const URL_ = 'https://jobs.example.test/4521';

function reconcile(t, eol) {
  const root = mkdtempSync(join(tmpdir(), 'career-ops-reconcile-crlf-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ['data', 'batch', 'reports']) mkdirSync(join(root, dir));
  const pipeline = join(root, 'data', 'pipeline.md');
  writeFileSync(pipeline, [
    '# Pipeline', '', '## Pending', '',
    `- [ ] ${URL_} | Example | Engineer`,
    '- [ ] https://jobs.example.test/pending | Other | Analyst',
    '', '## Processed', '', '',
  ].join(eol));
  const state = join(root, 'batch', 'batch-state.tsv');
  writeFileSync(state, `id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\tscore\terror\tretries\n1\t${URL_}\tcompleted\t2026-09-01\t2026-09-01\t42\t4.2/5\t\t0\n`);
  writeFileSync(join(root, 'reports', '042-example-2026-09-01.md'), '**Score:** 4.2/5\n');
  const result = spawnSync(process.execPath, [SCRIPT, '--pipeline', pipeline, '--state', state], {
    cwd: root,
    env: { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_DATA_DIR: root, CAREER_OPS_TRACKER: '' },
    encoding: 'utf8',
    timeout: 15_000,
  });
  assert.equal(result.status, 0, describeSpawn(result, '\n'));
  return readFileSync(pipeline, 'utf8');
}

test('a CRLF pipeline.md stays CRLF after a reconcile', (t) => {
  const out = reconcile(t, '\r\n');
  assert.ok(out.includes('- [x]'), 'the finished row moved to Processed');
  assert.equal(out.replace(/\r\n/g, '').includes('\n'), false, JSON.stringify(out));
  assert.ok(out.includes('\r\n'));
});

test('an LF pipeline.md stays LF after a reconcile', (t) => {
  const out = reconcile(t, '\n');
  assert.ok(out.includes('- [x]'));
  assert.equal(out.includes('\r'), false);
});
