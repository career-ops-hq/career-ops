// tests/merge-tracker-crlf.test.mjs: merge-tracker.mjs rebuilds the tracker from
// lines split on LF and joined with LF, so a merge into a CRLF tracker left the
// file with bare LF among CRLF lines.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const HEAD = ['# Applications Tracker', '', '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |', '|---|------|---------|------|-------|--------|-----|--------|-------|'];
const ROW = '| 1 | 2026-01-01 | Acme | ML Engineer | 4.5/5 | Applied | ❌ | [1](reports/001-acme-2026-01-01.md) | a |';
const ADDITION = [
  'num\tdate\tcompany\trole\tstatus\tscore\tpdf\treport\tnotes',
  '2\t2026-01-03\tNewco\tBackend\tEvaluated\t4.1/5\t❌\t[2](reports/002-newco-2026-01-03.md)\tnote',
  '',
].join('\n');

function run(args, { additions = false, eol = '\r\n', seed = null } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'merge-crlf-'));
  try {
    mkdirSync(join(dir, 'data'), { recursive: true });
    mkdirSync(join(dir, 'reports'), { recursive: true });
    mkdirSync(join(dir, 'batch', 'tracker-additions'), { recursive: true });
    const apps = join(dir, 'data', 'applications.md');
    writeFileSync(apps, seed ?? [...HEAD, ROW, ''].join(eol));
    writeFileSync(join(dir, 'reports', '001-acme-2026-01-01.md'), '# R1\n\n**URL:** https://x.example/1\n');
    writeFileSync(join(dir, 'reports', '002-newco-2026-01-03.md'), '# R2\n\n**URL:** https://x.example/2\n');
    if (additions) writeFileSync(join(dir, 'batch', 'tracker-additions', '2.tsv'), ADDITION);
    const env = { ...process.env, CAREER_OPS_ROOT: dir, CAREER_OPS_TRACKER: apps, CAREER_OPS_PDF_INDEX: '' };
    const r = spawnSync(process.execPath, [join(ROOT, 'merge-tracker.mjs'), ...args], { cwd: dir, encoding: 'utf-8', timeout: 60_000, env });
    assert.equal(r.status, 0, describeSpawn(r, `merge-tracker ${args.join(' ')} exited ${r.status}\n\n`));
    return readFileSync(apps, 'utf-8');
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

const noBareLf = (out) => !/(^|[^\r])\n/.test(out);

test('a merged addition keeps every line CRLF', () => {
  const out = run([], { additions: true });
  assert.match(out, /Newco/);
  assert.ok(noBareLf(out), 'every line must still end in CRLF');
});

test('--migrate-via keeps every line CRLF', () => {
  const out = run(['--migrate-via']);
  assert.match(out, /\| Via \|/);
  assert.ok(noBareLf(out), 'every line must still end in CRLF');
});

test('--backfill-urls keeps every line CRLF', () => {
  const out = run(['--backfill-urls']);
  assert.match(out, /x\.example\/1/);
  assert.ok(noBareLf(out), 'every line must still end in CRLF');
});

test('an LF tracker stays LF', () => {
  const out = run(['--migrate-via'], { eol: '\n' });
  assert.match(out, /\| Via \|/);
  assert.ok(!out.includes('\r'));
});

test('a mostly-CRLF tracker with one bare-LF row: the new row is CRLF, the old row keeps its bytes', () => {
  const out = run([], { additions: true, seed: HEAD.join('\r\n') + '\r\n' + ROW + '\n' });
  const lines = out.split('\n');
  const row1 = lines.find(l => l.startsWith('| 1 |'));
  const row2 = lines.find(l => l.startsWith('| 2 |'));
  assert.ok(!row1.endsWith('\r'), 'the old LF row is untouched');
  assert.ok(row2.endsWith('\r'), 'the new row follows the CRLF majority');
});

test('a mostly-LF tracker with one CRLF line stays LF for new rows', () => {
  const out = run([], { additions: true, seed: HEAD.join('\n') + '\n' + ROW + '\r\n' });
  const row2 = out.split('\n').find(l => l.startsWith('| 2 |'));
  assert.ok(!row2.endsWith('\r'));
});

test('a CRLF tracker whose last row has no line break: that row gets its CR once a row follows it', () => {
  const out = run([], { additions: true, seed: HEAD.join('\r\n') + '\r\n' + ROW });
  assert.ok(noBareLf(out), 'every line must end in CRLF');
  assert.match(out, /Newco/);
});
