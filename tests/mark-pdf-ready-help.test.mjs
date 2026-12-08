// tests/mark-pdf-ready-help.test.mjs — mark-pdf-ready.mjs answers --help and
// -h with its usage at exit 0, as set-status.mjs does since #4066.
//
// The argument loop read `--help` as an unknown flag and `-h` as a report
// number, so both printed an error and exited 1.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('../mark-pdf-ready.mjs', import.meta.url));

const TRACKER = `# Applications Tracker

| # | Date | Company | Role | Score | Status | PDF | Report | Notes |
|---|------|---------|------|-------|--------|-----|--------|-------|
| 1 | 2026-06-01 | Acme | Backend Engineer | 4.2/5 | Evaluated | ❌ | [1](../reports/001-acme-2026-06-01.md) | — |
`;

function sandbox(t) {
  const root = mkdtempSync(join(tmpdir(), 'co-markpdf-help-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const tracker = join(root, 'applications.md');
  writeFileSync(tracker, TRACKER);
  return { root, tracker };
}

function run({ root, tracker }, args) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('CAREER_OPS_')));
  const result = spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: root,
    env: {
      ...env,
      CAREER_OPS_ROOT: root,
      CAREER_OPS_TRACKER: tracker,
      // Under tmpdir with the career-ops lock-name prefix, as tests/mark-pdf-ready.test.mjs uses.
      CAREER_OPS_TRACKER_LOCK: join(root, 'career-ops-merge-tracker-test.lock'),
    },
    encoding: 'utf8',
    timeout: 30_000,
  });
  assert.equal(result.error, undefined, result.error?.message);
  return result;
}

for (const args of [['--help'], ['-h'], ['1', '--help'], ['--json', '-h'], ['--dry-run', '--help', 'x']]) {
  test(`${args.join(' ')} prints the usage at exit 0 and writes nothing`, (t) => {
    const box = sandbox(t);
    const result = run(box, args);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^Usage: node mark-pdf-ready\.mjs <report#> \[--dry-run\] \[--json\]/);
    assert.match(result.stdout, /--help, -h/);
    assert.equal(result.stderr, '');
    assert.equal(readFileSync(box.tracker, 'utf8'), TRACKER);
  });
}

test('control: a report number still marks the row, and an unknown flag is still refused', (t) => {
  const box = sandbox(t);
  const bogus = run(box, ['1', '--bogus']);
  assert.equal(bogus.status, 1);
  assert.match(bogus.stderr, /Unknown flag: --bogus/);
  assert.equal(readFileSync(box.tracker, 'utf8'), TRACKER);

  const marked = run(box, ['1']);
  assert.equal(marked.status, 0, marked.stderr);
  assert.match(readFileSync(box.tracker, 'utf8'), /\| Evaluated \| ✅ \|/);
});
