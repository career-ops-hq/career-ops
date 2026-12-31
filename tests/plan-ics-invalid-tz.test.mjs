// tests/plan-ics-invalid-tz.test.mjs — a --tz that is not a time zone is
// refused instead of being replaced by another zone.
//
// The zone decides which instant each wall-clock time in the plan is. A --tz
// Intl does not know (a typo such as "Europe/Pariss", or an empty value from an
// unset shell variable) was replaced by the profile's zone, or the machine's,
// with a one-line warning on stderr: every event moved by the difference
// between the two zones, the interview's included, at exit 0, and --out wrote
// the shifted calendar to disk.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT, NODE } from './helpers.mjs';

const PLAN = {
  company: 'Northwind Grocers',
  role: 'Data Analyst',
  interview: { start: '2026-12-10T09:00', minutes: 60 },
  blocks: [{ start: '2026-12-09T09:00', minutes: 90, title: 'SQL window functions' }],
};

function withDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'plan-ics-tz-'));
  try {
    // The profile's zone is the fallback a bad --tz fell through to.
    mkdirSync(join(dir, 'config'));
    writeFileSync(join(dir, 'config', 'profile.yml'), 'location:\n  timezone: America/New_York\n');
    const planPath = join(dir, 'plan.json');
    writeFileSync(planPath, JSON.stringify(PLAN));
    // Only the temp data root: an inherited CAREER_OPS_* setting could point the
    // CLI at the developer's own profile.
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('CAREER_OPS_')));
    const run = (...args) => spawnSync(NODE, [join(ROOT, 'plan-ics.mjs'), planPath, ...args], {
      cwd: dir, encoding: 'utf-8', timeout: 30000, env: { ...env, CAREER_OPS_ROOT: dir },
    });
    return fn(run, dir);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
  }
}

test('a --tz that is not a time zone exits 2 and writes no calendar', () => {
  withDir((run, dir) => {
    for (const [args, message] of [
      [['--tz', 'Europe/Pariss'], /--tz "Europe\/Pariss" is not an IANA time zone/],
      [['--tz=Mars/Olympus'], /--tz "Mars\/Olympus" is not an IANA time zone/],
      [['--tz', ''], /--tz requires a value/],
      [['--tz', '   '], /--tz requires a value/],
      [['--tz', '', '--help'], /--tz requires a value/],
    ]) {
      const out = join(dir, 'plan.ics');
      const r = run(...args, '--out', out);
      assert.equal(r.status, 2, `${JSON.stringify(args)}: exit ${r.status}\n${r.stderr}`);
      assert.match(r.stderr, message, JSON.stringify(args));
      assert.equal(existsSync(out), false, `${JSON.stringify(args)} wrote ${out}`);
      const printed = run(...args);
      assert.equal(printed.status, 2, `${JSON.stringify(args)} without --out: exit ${printed.status}`);
      assert.equal(printed.stdout, '', `${JSON.stringify(args)} printed a calendar`);
    }
  });
});

test('control: a real --tz places the times in that zone, and no --tz uses the profile zone', () => {
  withDir((run) => {
    const paris = run('--tz', 'Europe/Paris');
    assert.equal(paris.status, 0, paris.stderr);
    // 09:00 in Paris in December is 08:00 UTC.
    assert.match(paris.stdout, /DTSTART:20261210T080000Z\r\nDTEND:20261210T090000Z\r\nSUMMARY:Interview: Northwind Grocers/);
    const profile = run();
    assert.equal(profile.status, 0, profile.stderr);
    // 09:00 in New York in December is 14:00 UTC.
    assert.match(profile.stdout, /DTSTART:20261210T140000Z\r\nDTEND:20261210T150000Z\r\nSUMMARY:Interview: Northwind Grocers/);
  });
});
