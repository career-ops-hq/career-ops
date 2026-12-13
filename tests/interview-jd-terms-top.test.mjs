// tests/interview-jd-terms-top.test.mjs — a --top that is not a positive
// integer is refused instead of silently changing the list length.
//
// The CLI read `safeIntFlag(flagValue(args, '--top'), DEFAULT_TOP)`, which
// falls back to 25 for anything that is not digits: `--top abc`, `--top 2.5`,
// `--top -3` and `--top ""` all listed 25 terms, and `--top 0` listed none,
// each at exit 0.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT, NODE } from './helpers.mjs';

function withRoot(fn) {
  const root = mkdtempSync(join(tmpdir(), 'jd-terms-top-'));
  try {
    mkdirSync(join(root, 'data'));
    writeFileSync(join(root, 'data', 'applications.md'), [
      '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
      '|---|------|---------|------|-------|--------|-----|--------|-------|',
      '',
    ].join('\n'));
    // Only the temp root: an inherited CAREER_OPS_* setting (CAREER_OPS_PORTALS,
    // CAREER_OPS_TRACKER, ...) would point the script at the developer's own files.
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('CAREER_OPS_')));
    const run = (...args) => spawnSync(NODE, [join(ROOT, 'interview-jd-terms.mjs'), ...args], {
      encoding: 'utf-8', timeout: 30000, env: { ...env, CAREER_OPS_ROOT: root },
    });
    return fn(run);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('a --top that is not a positive integer exits 1 and prints nothing', () => {
  withRoot((run) => {
    for (const value of ['abc', '2.5', '-3', '0', '10x']) {
      const r = run('--json', '--top', value);
      assert.equal(r.status, 1, `--top ${value}: exit ${r.status}\n${r.stdout}${r.stderr}`);
      assert.match(r.stderr, /--top must be a positive integer/, r.stderr);
      assert.equal(r.stdout, '', `--top ${value} printed a result`);
    }
    // The `=` form names its value explicitly, so a value that looks like a flag
    // is checked too instead of reaching the analysis as NaN.
    for (const args of [['--top=--json'], ['--json', '--top=abc'], ['--json', '--top=0']]) {
      const r = run(...args);
      assert.equal(r.status, 1, `${JSON.stringify(args)}: exit ${r.status}\n${r.stdout}${r.stderr}`);
      assert.match(r.stderr, /--top must be a positive integer/, r.stderr);
      assert.equal(r.stdout, '', `${JSON.stringify(args)} printed a result`);
    }
  });
});

test('an empty or blank --top exits 1, also ahead of --help', () => {
  withRoot((run) => {
    for (const args of [['--top', ''], ['--top', '  '], ['--top', '', '--help']]) {
      const r = run(...args);
      assert.equal(r.status, 1, `${JSON.stringify(args)}: exit ${r.status}\n${r.stdout}${r.stderr}`);
      assert.match(r.stderr, /--top requires a value/, r.stderr);
    }
  });
});

test('control: a positive --top, --top=N and no --top still run', () => {
  withRoot((run) => {
    for (const args of [['--json', '--top', '3'], ['--json', '--top=40'], ['--json', '--top', ' 7 '], ['--json']]) {
      const r = run(...args);
      assert.equal(r.status, 0, `${JSON.stringify(args)}: exit ${r.status}\n${r.stderr}`);
      JSON.parse(r.stdout);
    }
    const swallowed = run('--top', '--json');
    assert.equal(swallowed.status, 1, swallowed.stderr);
    assert.match(swallowed.stderr, /requires a value/, swallowed.stderr);
  });
});
