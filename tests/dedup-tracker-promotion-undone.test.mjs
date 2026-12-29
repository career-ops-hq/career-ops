// tests/dedup-tracker-promotion-undone.test.mjs — a promotion from a cluster
// that the merge then abandons must not reach the status log.
//
// dedup-tracker promotes a more advanced status onto the kept row before it
// merges Notes and copies the posting URL. Either of those can still put the
// row back and skip the cluster ("would not read back"). The promotion used to
// be recorded before that happened, so the ledger got a line, and the hooks
// ran, for a status change the tracker never kept.
//
// Fixture: keeper #7 (Evaluated) and donor #9 (Applied) are one report
// identity, and the donor's Notes cell carries a pipe. The promotion happens
// first, then the merged Notes fail their read-back, so the cluster is
// abandoned and both rows stay as they were.
import { pass, fail, rmSync, ROOT } from './helpers.mjs';
import assert from 'node:assert';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

const DEDUP = join(ROOT, 'dedup-tracker.mjs');
const ok = (name, fn) => { try { fn(); pass(name); } catch (e) { fail(`${name} — ${e.message}`); } };

const HEADER = '| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |';
const SEP = '|---|---|---|---|---|---|---|---|---|---|';

function run() {
  const dir = mkdtempSync(join(tmpdir(), 'dedup-promotion-undone-'));
  const tracker = join(dir, 'applications.md');
  try {
    writeFileSync(tracker, ['# Applications Tracker', '', HEADER, SEP,
      '| 7 | 2026-10-01 | Acme | Platform Engineer | 4.5/5 | Evaluated | ❌ | [40](reports/040-acme.md) |  |  |',
      '| 9 | 2026-01-02 | Acme | Platform Engineer | 4.0/5 | Applied | ❌ | [40](reports/040-acme.md) |  | [posting](https://acme.example/jobs/a|b) |',
      // A second, unrelated pair that really is removed: the status log is only
      // written on a run that removed something, so without it this test could
      // not see the undone promotion at all.
      '| 20 | 2026-09-01 | Globex | Data Engineer | 4.2/5 | Evaluated | ❌ | [41](reports/041-globex.md) |  |  |',
      '| 21 | 2026-09-02 | Globex | Data Engineer | 4.1/5 | Evaluated | ❌ | [41](reports/041-globex.md) |  |  |',
      ''].join('\n'));
    const r = spawnSync(process.execPath, [DEDUP], {
      encoding: 'utf-8',
      // The fixture removes a row, so the run writes a follow-up move: keep it in
      // the sandbox instead of appending to the developer's own log (coderabbit
      // on #10432).
      env: { ...process.env, CAREER_OPS_TRACKER: tracker, CAREER_OPS_FOLLOWUPS: join(dir, 'follow-ups.md') },
    });
    assert.strictEqual(r.status, 0, `dedup-tracker exited ${r.status}: ${r.stderr}`);
    const rows = readFileSync(tracker, 'utf-8').split('\n').filter(l => /^\|\s*\d+\s*\|/.test(l));
    const logPath = join(dir, 'status-log.tsv');
    const ledger = (() => { try { return readFileSync(logPath, 'utf-8'); } catch { return ''; } })();
    return { rows, ledger, out: `${r.stdout}${r.stderr}` };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

console.log('\ndedup-tracker — a promotion the merge undid is not recorded');

ok('the cluster is abandoned at the URL read-back, both rows stay', () => {
  const { rows, out } = run();
  assert.strictEqual(rows.length, 3, `the #7/#9 pair must both survive, #21 is removed: ${rows.join(' / ')}`);
  assert.match(out, /Skipping merge into #7/, `premise: the merge is abandoned after the promotion, got ${out}`);
});

ok('no status-log line is written for a promotion that was undone', () => {
  const { ledger } = run();
  const promotionLine = ledger.split('\n').find(l => l.includes('\tdedup-tracker\t'));
  assert.strictEqual(promotionLine, undefined,
    `the ledger must not record the undone promotion, got ${JSON.stringify(promotionLine)}`);
});
