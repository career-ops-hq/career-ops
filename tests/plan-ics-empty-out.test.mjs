// tests/plan-ics-empty-out.test.mjs — an empty --out is refused instead of
// being read as "no --out".
//
// requireOperand refuses `--out=` and a swallowed flag, but not an empty string
// after the flag, which is what an unset shell variable produces. The CLI wrote
// the file only `if (out)`, so `--out ""` printed the calendar to stdout, wrote
// nothing, and exited 0: the caller asked for a file and got none.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT, NODE } from './helpers.mjs';

const PLAN = {
  company: 'Northwind Grocers',
  role: 'Data Analyst',
  blocks: [{ start: '2026-12-02T09:00', minutes: 60, title: 'SQL window functions' }],
};

function withDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'plan-ics-empty-out-'));
  try {
    const planPath = join(dir, 'plan.json');
    writeFileSync(planPath, JSON.stringify(PLAN));
    const run = (...args) => spawnSync(NODE, [join(ROOT, 'plan-ics.mjs'), planPath, '--tz', 'UTC', ...args], {
      cwd: dir, encoding: 'utf-8', timeout: 30000, env: { ...process.env, CAREER_OPS_ROOT: dir },
    });
    return fn(run, dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('an empty or blank --out exits 2 and prints no calendar', () => {
  withDir((run, dir) => {
    for (const args of [['--out', ''], ['--out', '  '], ['--out', '', '--help']]) {
      const r = run(...args);
      assert.equal(r.status, 2, `${JSON.stringify(args)}: exit ${r.status}\n${r.stderr}`);
      assert.match(r.stderr, /--out requires a value/, r.stderr);
      assert.equal(r.stdout, '', `${JSON.stringify(args)} printed the calendar`);
    }
    assert.deepEqual(readdirSync(dir), ['plan.json']);
  });
});

test('control: a real --out writes the file and no --out prints the calendar', () => {
  withDir((run, dir) => {
    const written = run('--out', join(dir, 'plan.ics'));
    assert.equal(written.status, 0, written.stderr);
    assert.ok(readdirSync(dir).includes('plan.ics'));
    const printed = run();
    assert.equal(printed.status, 0, printed.stderr);
    assert.match(printed.stdout, /^BEGIN:VCALENDAR/);
  });
});
