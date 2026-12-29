import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const script = fileURLToPath(new URL('../close-stale.mjs', import.meta.url));
const row = (n, status = 'Applied', notes = '') =>
  `| ${n} | 2026-09-01 | Company ${n} | Engineer | 4/5 | ${status} | - | - | ${notes} |`;

function fixture(t, rows, history) {
  const root = mkdtempSync(join(tmpdir(), 'close-stale-moved-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const data = join(root, 'data');
  mkdirSync(data);
  const tracker = join(data, 'applications.md');
  const followups = join(data, 'follow-ups.md');
  const log = join(data, 'status-log.tsv');
  writeFileSync(tracker, [
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
    '|---|---|---|---|---|---|---|---|---|', ...rows, '',
  ].join('\n'));
  writeFileSync(followups, history.join('\n') + '\n');
  const env = { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_TRACKER: '', CAREER_OPS_DATA_DIR: '', CAREER_OPS_FOLLOWUPS: '' };
  function run(...args) {
    const result = spawnSync(process.execPath, [script, '--today', '2026-12-24', '--days', '60', ...args],
      { env, encoding: 'utf8', timeout: 30_000 });
    assert.equal(result.status, 0, describeSpawn(result));
    return JSON.parse(result.stdout);
  }
  return { tracker, followups, log, run };
}

test('cleanup protects direct and moved outreach, closing only genuinely stale rows', (t) => {
  const { tracker, followups, log, run } = fixture(t, [row(7), row(8), row(10)], [
    '| num | appNum | date | company | role | channel | contact | notes |',
    '|---|---|---|---|---|---|---|---|',
    '| 1 | 9 | 2026-12-23 | Company 7 | Engineer | Email | Jo | Checking in |',
    '| 2 | 8 | 2026-10-25 | Company 8 | Engineer | Email | Jo | At cutoff |',
    '| 3 | 11 | 2026-10-24 | Company 10 | Engineer | Email | Jo | Before cutoff |',
    '', '- moved #9 → #7 (2026-12-24)', '- moved #11 -> #10',
  ]);
  const before = readFileSync(tracker, 'utf8');
  const history = readFileSync(followups);
  const preview = run();
  assert.deepEqual(preview.candidates.map(r => r.num), [10]);
  assert.deepEqual(preview.skipped.map(r => [r.num, r.reason]), [[7, 'open-follow-up'], [8, 'open-follow-up']]);
  assert.equal(readFileSync(tracker, 'utf8'), before);
  assert.equal(existsSync(log), false);

  assert.equal(run('--confirm').metadata.closed, 1);
  const after = readFileSync(tracker, 'utf8');
  assert.equal(after, before.replace(row(10), row(10, 'Discarded', 'no response (auto-closed 2026-12-24, 60d)')));
  assert.equal(run('--confirm').metadata.closed, 0);
  assert.equal(readFileSync(tracker, 'utf8'), after);
  assert.equal(readFileSync(log, 'utf8'), '10\t2026-12-24\tApplied\tDiscarded\tclose-stale\t60d\n');
  assert.deepEqual(readFileSync(followups), history);
});

const moved = '- moved #9 -> #7';
const pin = '- next #9 2026-12-24 (set 2026-10-20)';
const direct = '- next #7 2026-12-24 (set 2026-10-20)';
const retired = '- cleared #9 2026-10-15';
const contact = '- 2026-10-20 · #9 Company 7 — checked in';

for (const [name, history, protectedRow] of [
  ['a pinned date follows a chain', ['- next #12 2026-12-24', '- moved #12 -> #9', moved], true],
  ['the kept pin wins over a later inherited pin', [direct, '- next #9 2026-11-01', moved], true],
  ['an expired kept pin wins over a future inherited pin', [pin, '- next #7 2026-11-01', moved], false],
  ['a moved retirement cancels a direct pin', [direct, retired, moved], false],
  ['reengagement lifts retirement and preserves a same-day pin', [retired, contact, pin, moved], true],
  ['same-day outreach does not undo retirement', [direct, contact, '- cleared #9 2026-10-20', moved], false],
  ['later inherited outreach supersedes a direct pin', [direct, '- 2026-10-21 · #9 Company 7 — checked in', moved], false],
  ['a direct retirement wins over an inherited one', [direct, retired, contact, '- cleared #7 2026-10-21', moved], false],
]) {
  test(name, (t) => {
    const { run } = fixture(t, [row(7)], history);
    const result = run();
    assert.deepEqual(result.candidates.map(r => r.num), protectedRow ? [] : [7]);
    assert.deepEqual(result.skipped.map(r => r.reason), protectedRow ? ['open-follow-up'] : []);
  });
}

test('a reused ID stops a redirect chain even when the live row is no longer Applied', (t) => {
  const { run } = fixture(t, [row(7), row(9, 'Rejected')], [
    '- 2026-12-23 · #12 Company 9 — checked in', '- moved #12 -> #9', pin, moved,
  ]);
  assert.deepEqual(run().candidates.map(r => r.num), [7]);
});
