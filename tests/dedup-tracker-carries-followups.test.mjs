// tests/dedup-tracker-carries-followups.test.mjs — a removed duplicate's
// follow-ups and contacts follow the row that kept its place (#5663).
//
// dedup-tracker promotes an Applied status from the removed row onto the kept
// one, but the follow-ups already sent stayed under the removed row's number.
// followup-cadence groups strictly by appNum, so the kept row showed none and
// the cadence asked the user to nudge a recruiter they had already nudged.
import { pass, fail, rmSync, ROOT } from './helpers.mjs';
import assert from 'node:assert';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { parseFollowups } from '../followup-cadence.mjs';

const DEDUP = join(ROOT, 'dedup-tracker.mjs');
const ok = (name, fn) => { try { fn(); pass(name); } catch (e) { fail(`${name} — ${e.message}`); } };

const HEADER = '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |';
const SEP = '|---|---|---|---|---|---|---|---|---|';
const FU_HEADER = ['# Follow-ups', '', '| num | appNum | date | company | role | channel | contact | notes |', '|---|---|---|---|---|---|---|---|'];

function run(followupLines, contactLines = []) {
  const dir = mkdtempSync(join(tmpdir(), 'dedup-followups-test-'));
  const tracker = join(dir, 'applications.md');
  try {
    writeFileSync(tracker, ['# Applications Tracker', '', HEADER, SEP,
      '| 7 | 2026-10-01 | Acme | Platform Engineer | 4.5/5 | Evaluated | ❌ | [40](reports/040-acme.md) |  |',
      '| 9 | 2026-01-02 | Acme | Platform Engineer | 4.0/5 | Applied | ❌ | [40](reports/040-acme.md) |  |',
      '| 12 | 2026-10-02 | Globex | Data Engineer | 4.0/5 | Applied | ❌ | [41](reports/041-globex.md) |  |',
      ''].join('\n'));
    writeFileSync(join(dir, 'follow-ups.md'), [...FU_HEADER, ...followupLines, ''].join('\n'));
    if (contactLines.length) writeFileSync(join(dir, 'contacts.tsv'), contactLines.join('\n') + '\n');
    const r = spawnSync(process.execPath, [DEDUP], {
      encoding: 'utf-8',
      env: { ...process.env, CAREER_OPS_TRACKER: tracker, CAREER_OPS_FOLLOWUPS: '' },
    });
    assert.strictEqual(r.status, 0, `dedup-tracker exited ${r.status}: ${r.stderr}`);
    const rows = readFileSync(tracker, 'utf-8').split('\n').filter(l => /^\|\s*\d+\s*\|/.test(l));
    return { rows, followups: readFileSync(join(dir, 'follow-ups.md'), 'utf-8'), contacts: contactLines.length ? readFileSync(join(dir, 'contacts.tsv'), 'utf-8') : '' };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

console.log('\ndedup-tracker — follow-ups move to the kept row');

ok('table rows of the removed row are re-attributed to the kept row', () => {
  const { rows, followups } = run([
    '| 1 | 9 | 2026-01-10 | Acme | Platform Engineer | Email | Jo | first nudge |',
    '| 2 | 12 | 2026-01-11 | Globex | Data Engineer | Email | Al | other app |',
  ]);
  assert.strictEqual(rows.filter(l => /^\|\s*(7|9)\s*\|/.test(l)).length, 1, 'premise: #9 was removed');
  const mine = parseFollowups(followups).filter(f => f.appNum === 7);
  assert.strictEqual(mine.length, 1, `kept row #7 must own the follow-up, got ${JSON.stringify(parseFollowups(followups))}`);
  assert.strictEqual(parseFollowups(followups).filter(f => f.appNum === 9).length, 0);
  assert.strictEqual(parseFollowups(followups).filter(f => f.appNum === 12).length, 1, 'other applications are untouched');
});

ok('legacy bullets and a pin move too, and the kept row is not re-seeded', () => {
  const { followups } = run([
    '- 2026-01-10 · #9 Acme — called',
    '- next #9 2026-02-01 (set 2026-01-10)',
  ]);
  assert.match(followups, /· #7 Acme — called/);
  assert.match(followups, /^- next #7 2026-02-01 \(set 2026-01-10\)$/m);
  assert.doesNotMatch(followups, /#9\b/);
  assert.strictEqual((followups.match(/^- next #7 /gm) || []).length, 1, 'exactly one pin for the kept row');
});

ok('contacts of the removed row are re-keyed to the kept row', () => {
  const { contacts } = run([], [
    '# name\tcompany\ttype\ttitle\tphone\temail\tlinkedin\ttracker#\tnotes',
    'Jo Lee\tAcme\trecruiter\tRecruiter\t\tjo@acme.test\t\t9\tspoke Monday',
    'Al Roe\tGlobex\tpeer\t\t\t\t\t12\t',
    'Cy Wu\tAcme\tpeer\t\t\t\t\t-\t',
  ]);
  const rows = contacts.split('\n').filter(l => l && !l.startsWith('#')).map(l => l.split('\t')[7]);
  assert.deepStrictEqual(rows, ['7', '12', '-'], `got ${JSON.stringify(rows)}`);
  assert.match(contacts, /^# name\tcompany/, 'comment line kept');
});

ok('tracker delete names the follow-ups it leaves behind, dry run and real', () => {
  const dir = mkdtempSync(join(tmpdir(), 'delete-followups-test-'));
  try {
    const tracker = join(dir, 'applications.md');
    writeFileSync(tracker, ['# Applications Tracker', '', HEADER, SEP,
      '| 9 | 2026-01-02 | Acme | Platform Engineer | 4.0/5 | Applied | ❌ | [40](reports/040-acme.md) |  |',
      ''].join('\n'));
    writeFileSync(join(dir, 'follow-ups.md'), [...FU_HEADER,
      '| 1 | 9 | 2026-01-10 | Acme | Platform Engineer | Email | Jo | nudge |', ''].join('\n'));
    writeFileSync(join(dir, 'contacts.tsv'), 'Jo Lee\tAcme\trecruiter\t\t\t\t\t9\t\n');
    const env = { ...process.env, CAREER_OPS_TRACKER: tracker, CAREER_OPS_FOLLOWUPS: '', CAREER_OPS_TRACKER_DB: join(dir, 'a.db') };
    const go = (...a) => { const r = spawnSync(process.execPath, [join(ROOT, 'tracker.mjs'), 'delete', '--num', '9', ...a], { encoding: 'utf-8', env }); return `${r.stdout}${r.stderr}`; };
    assert.match(go('--dry-run'), /1 follow-up entry for #9 .* and 1 contact for #9 .* will belong to no application/);
    assert.match(go(), /1 follow-up entry for #9 .* and 1 contact for #9 .* will belong to no application/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
