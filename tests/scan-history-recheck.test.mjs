// tests/scan-history-recheck.test.mjs — scan_history.recheck_after_days lets an
// old scan-history row go, so its URL can be offered again, and the scan summary
// says how many it let go.

import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { shouldDedupScanHistoryRow } from '../scan.mjs';
import { ROOT, ownRootEnv } from './helpers.mjs';

const pinned = (firstSeen, status, policy) => shouldDedupScanHistoryRow({ firstSeen, status }, { today: '2026-06-10', ...policy });

test('an added row is let go once it is older than recheck_after_days', () => {
  const policy = { recheckAfterDays: 30 };
  assert.equal(pinned('2026-06-01', 'added', policy), true);
  assert.equal(pinned('2026-05-12', 'added', policy), true, '29 days old');
  assert.equal(pinned('2026-05-11', 'added', policy), false, '30 days old');
  assert.equal(pinned('2026-05-01', 'added', {}), true, 'no recheck window configured');
});

test('a row with an impossible date or a permanent status is never let go', () => {
  const policy = { recheckAfterDays: 30 };
  assert.equal(pinned('2026-02-31', 'added', policy), true);
  assert.equal(pinned('2026-05-01', 'skipped_blocked_host', policy), true);
});

const root = mkdtempSync(join(tmpdir(), 'co-scan-recheck-'));
after(() => rmSync(root, { recursive: true, force: true }));

test('the scan summary counts the rows it let go', () => {
  mkdirSync(join(root, 'data'));
  writeFileSync(join(root, 'data', 'scan-history.tsv'), [
    'url\tfirst_seen\tportal\ttitle\tcompany\tstatus\tlocation',
    'https://jobs.example.com/1\t2020-01-01\tlever\tEngineer\tAcme\tadded\tRemote',
    'https://jobs.example.com/2\t2020-01-01\tlever\tAnalyst\tAcme\tskipped_blocked_host\tRemote',
    '',
  ].join('\n'));
  const summary = (portals) => {
    writeFileSync(join(root, 'portals.yml'), portals);
    const run = spawnSync(process.execPath, [join(ROOT, 'scan.mjs'), '--dry-run'], {
      cwd: root,
      env: ownRootEnv({
        CAREER_OPS_ROOT: root,
        CAREER_OPS_PORTALS: join(root, 'portals.yml'),
        CAREER_OPS_SCAN_HISTORY: join(root, 'data', 'scan-history.tsv'),
      }),
      encoding: 'utf8',
      timeout: 30_000,
    });
    assert.equal(run.status, 0, run.stderr);
    return run.stdout;
  };
  const base = 'title_filter:\n  positive: [Engineer]\ntracked_companies: []\n';
  assert.match(summary(`${base}scan_history:\n  recheck_after_days: 30\n`), /^Recheck eligible: +1 old scan-history URL/m);
  assert.doesNotMatch(summary(base), /Recheck eligible/);
});
