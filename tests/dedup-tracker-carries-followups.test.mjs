// tests/dedup-tracker-carries-followups.test.mjs — a removed duplicate's
// follow-ups and contacts follow the row that kept its place (#5663).
//
// dedup-tracker promotes an Applied status from the removed row onto the kept
// one, but the follow-ups already sent stayed under the removed row's number.
// followup-cadence groups strictly by appNum, so the kept row showed none and
// the cadence asked the user to nudge a recruiter they had already nudged.
import { pass, fail, rmSync, ROOT } from './helpers.mjs';
import assert from 'node:assert';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { parseFollowups, analyzeFromContent } from '../followup-cadence.mjs';
import { recordFollowupRedirects } from '../followup-seed.mjs';
import { rekeyContacts } from '../lib/contacts-rekey.mjs';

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
      env: { ...process.env, CAREER_OPS_ROOT: dir, CAREER_OPS_DATA_DIR: '', CAREER_OPS_TRACKER: tracker, CAREER_OPS_FOLLOWUPS: '' },
    });
    assert.strictEqual(r.status, 0, `dedup-tracker exited ${r.status}: ${r.stderr}`);
    const rows = readFileSync(tracker, 'utf-8').split('\n').filter(l => /^\|\s*\d+\s*\|/.test(l));
    return { rows, tracker: readFileSync(tracker, 'utf-8'), followups: readFileSync(join(dir, 'follow-ups.md'), 'utf-8'), contacts: contactLines.length ? readFileSync(join(dir, 'contacts.tsv'), 'utf-8') : '' };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

console.log('\ndedup-tracker — follow-ups move to the kept row');

const entryFor = (tracker, followups, num) => analyzeFromContent(tracker, followups).entries.find(e => e.num === num);

ok('the log is left as written and a redirect sends the removed row\'s follow-ups to the kept row', () => {
  const rowsIn = [
    '| 1 | 9 | 2026-01-10 | Acme | Platform Engineer | Email | Jo | first nudge |',
    '| 2 | 12 | 2026-01-11 | Globex | Data Engineer | Email | Al | other app |',
  ];
  const { rows, tracker, followups } = run(rowsIn);
  assert.strictEqual(rows.filter(l => /^\|\s*(7|9)\s*\|/.test(l)).length, 1, 'premise: #9 was removed');
  for (const line of rowsIn) assert.ok(followups.includes(line), `entry rewritten or lost: ${line}`);
  assert.match(followups, /^- moved #9 → #7 \(\d{4}-\d{2}-\d{2}\)$/m);
  assert.strictEqual(entryFor(tracker, followups, 7).followupCount, 1, 'kept row #7 owns the follow-up');
  assert.strictEqual(entryFor(tracker, followups, 12).followupCount, 1, 'other applications are untouched');
});

ok('legacy bullets and a pin follow the redirect, and the kept row is not re-seeded', () => {
  const { tracker, followups } = run([
    '- 2026-01-10 · #9 Acme — called',
    '- next #9 2026-02-01 (set 2026-01-10)',
  ]);
  assert.match(followups, /· #9 Acme — called/, 'bullet left as written');
  assert.match(followups, /^- next #9 2026-02-01 \(set 2026-01-10\)$/m, 'pin left as written');
  const entry = entryFor(tracker, followups, 7);
  assert.strictEqual(entry.followupCount, 1);
  assert.strictEqual(entry.nextFollowupDate, '2026-02-01', 'the removed row\'s pin carries over');
});

ok('the kept row\'s own pin wins over the removed row\'s', () => {
  const { tracker, followups } = run([
    '- next #9 2026-02-01 (set 2026-01-10)',
    '- next #7 2026-03-01 (set 2026-01-10)',
  ]);
  assert.strictEqual(entryFor(tracker, followups, 7).nextFollowupDate, '2026-03-01');
});

ok('a transfer that fails is kept and completed by the next run', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dedup-pending-test-'));
  try {
    const tracker = join(dir, 'applications.md');
    writeFileSync(tracker, ['# Applications Tracker', '', HEADER, SEP,
      '| 7 | 2026-10-01 | Acme | Platform Engineer | 4.5/5 | Evaluated | ❌ | [40](reports/040-acme.md) |  |',
      '| 9 | 2026-01-02 | Acme | Platform Engineer | 4.0/5 | Applied | ❌ | [40](reports/040-acme.md) |  |',
      ''].join('\n'));
    const fu = join(dir, 'follow-ups.md');
    mkdirSync(fu); // unreadable as a file, so the transfer fails
    const env = { ...process.env, CAREER_OPS_TRACKER: tracker, CAREER_OPS_FOLLOWUPS: '' };
    const go = () => spawnSync(process.execPath, [DEDUP], { encoding: 'utf-8', env });
    const first = go();
    assert.match(`${first.stdout}${first.stderr}`, /follow-ups were not moved/);
    assert.ok(existsSync(join(dir, '.dedup-pending-moves.json')), 'pending moves are kept');
    rmSync(fu, { recursive: true, force: true });
    writeFileSync(fu, [...FU_HEADER, '| 1 | 9 | 2026-01-10 | Acme | Platform Engineer | Email | Jo | nudge |', ''].join('\n'));
    go();
    assert.match(readFileSync(fu, 'utf-8'), /^- moved #9 → #7 /m, 'the next run completes the move');
    assert.ok(!existsSync(join(dir, '.dedup-pending-moves.json')), 'pending file is cleared');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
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

ok('a follow-up notice that cannot be built is reported apart from the delete', () => {
  const dir = mkdtempSync(join(tmpdir(), 'delete-notice-test-'));
  try {
    const tracker = join(dir, 'applications.md');
    writeFileSync(tracker, ['# Applications Tracker', '', HEADER, SEP,
      '| 9 | 2026-01-02 | Acme | Platform Engineer | 4.0/5 | Applied | ❌ | [40](reports/040-acme.md) |  |',
      ''].join('\n'));
    writeFileSync(join(dir, 'follow-ups.md'), [...FU_HEADER,
      '| 1 | 9 | 2026-01-10 | Acme | Platform Engineer | Email | Jo | nudge |', ''].join('\n'));
    mkdirSync(join(dir, 'contacts.tsv')); // reading it as a file fails
    const env = { ...process.env, CAREER_OPS_TRACKER: tracker, CAREER_OPS_FOLLOWUPS: '', CAREER_OPS_TRACKER_DB: join(dir, 'a.db') };
    const r = spawnSync(process.execPath, [join(ROOT, 'tracker.mjs'), 'delete', '--num', '9'], { encoding: 'utf-8', env });
    const out = `${r.stdout}${r.stderr}`;
    assert.strictEqual(r.status, 0, out);
    assert.match(out, /Removed application 9/);
    assert.match(out, /follow-up notice incomplete: could not read contacts/);
    assert.match(out, /1 follow-up entry for #9 .* will belong to no application/, 'the count from the readable file is kept');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

async function redirectsFor(logLines, moves) {
  const dir = mkdtempSync(join(tmpdir(), 'redirect-chain-test-'));
  try {
    const log = join(dir, 'follow-ups.md');
    writeFileSync(log, [...FU_HEADER, ...logLines, ''].join('\n'));
    await recordFollowupRedirects(moves, { followupsPath: log, lockDir: join(dir, 'followups-test.lock') });
    return readFileSync(log, 'utf-8');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

try {
  const chain = await redirectsFor(
    ['| 1 | 12 | 2026-01-10 | Acme | Platform Engineer | Email | Jo | nudge |'],
    [{ from: 12, to: 9 }, { from: 9, to: 7 }],
  );
  assert.match(chain, /^- moved #12 → #9 /m);
  assert.match(chain, /^- moved #9 → #7 /m, 'a row holding only inherited history still gets its redirect');
  pass('a chain inside one batch reaches the kept row');
} catch (e) { fail(`chain in one batch — ${e.message}`); }

try {
  const later = await redirectsFor(['- moved #12 → #9 (2026-12-01)'], [{ from: 9, to: 7 }]);
  assert.match(later, /^- moved #9 → #7 /m, 'a chain built over two runs reaches the kept row');
  pass('a redirect recorded earlier counts as history for the next move');
} catch (e) { fail(`chain across runs — ${e.message}`); }

try {
  const retired = await redirectsFor(['- cleared #9 2026-01-20 — no contact on file'], [{ from: 9, to: 7 }]);
  assert.match(retired, /^- moved #9 → #7 /m, 'a removed row with only a retirement still gets its redirect');
  pass('a retirement line counts as history');
} catch (e) { fail(`retirement history — ${e.message}`); }

try {
  const dir = mkdtempSync(join(tmpdir(), 'rekey-chain-test-'));
  try {
    const file = join(dir, 'contacts.tsv');
    writeFileSync(file, ['Jo\tAcme\trecruiter\t\t\t\t\t12\t', 'Al\tAcme\tpeer\t\t\t\t\t9\t', 'Cy\tGlobex\tpeer\t\t\t\t\t5\t', ''].join('\n'));
    await rekeyContacts(file, [{ from: 12, to: 9 }, { from: 9, to: 7 }]);
    const cells = readFileSync(file, 'utf-8').split('\n').filter(Boolean).map(l => l.split('\t')[7]);
    assert.deepStrictEqual(cells, ['7', '7', '5']);
    pass('contacts resolve to the final kept row when a batch holds a chain');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
} catch (e) { fail(`contacts chain — ${e.message}`); }

try {
  const dir = mkdtempSync(join(tmpdir(), 'rekey-live-test-'));
  try {
    const file = join(dir, 'contacts.tsv');
    writeFileSync(file, ['Jo\tAcme\trecruiter\t\t\t\t\t9\t', 'Al\tGlobex\tpeer\t\t\t\t\t12\t', ''].join('\n'));
    const res = await rekeyContacts(file, [{ from: 9, to: 7 }, { from: 12, to: 9 }], { live: new Set([9]) });
    const cells = readFileSync(file, 'utf-8').split('\n').filter(Boolean).map(l => l.split('\t')[7]);
    assert.strictEqual(res.moved, 1);
    assert.deepStrictEqual(cells, ['9', '9']);
    pass('rekeyContacts does not move contacts belonging to a live application');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
} catch (e) { fail(`rekey live guard — ${e.message}`); }

ok('a stale pending contact move does not rewrite contacts for a reused live number', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dedup-stale-pending-test-'));
  try {
    const tracker = join(dir, 'applications.md');
    writeFileSync(tracker, ['# Applications Tracker', '', HEADER, SEP,
      '| 7 | 2026-10-01 | Acme | Platform Engineer | 4.5/5 | Applied | ❌ | [40](reports/040-acme.md) |  |',
      '| 9 | 2026-12-01 | Globex | Backend Engineer | 4.2/5 | Applied | ❌ | [42](reports/042-globex.md) |  |',
      ''].join('\n'));
    writeFileSync(join(dir, 'contacts.tsv'), 'Pat\tGlobex\trecruiter\t\t\t\t\t9\tnew app contact\n');
    writeFileSync(join(dir, '.dedup-pending-moves.json'), JSON.stringify({ contacts: [{ from: 9, to: 7 }], followups: [] }));
    const r = spawnSync(process.execPath, [DEDUP], {
      encoding: 'utf-8',
      env: { ...process.env, CAREER_OPS_TRACKER: tracker, CAREER_OPS_FOLLOWUPS: '' },
    });
    assert.strictEqual(r.status, 0, `${r.stdout}${r.stderr}`);
    const cols = readFileSync(join(dir, 'contacts.tsv'), 'utf-8').trim().split('\t');
    assert.strictEqual(cols[7], '9', 'contact for reused #9 must stay on #9');
    assert.ok(!existsSync(join(dir, '.dedup-pending-moves.json')), 'stale pending move is cleared');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

ok('tracker delete counts follow-ups inherited via redirect and skips reused numbers', () => {
  const dir = mkdtempSync(join(tmpdir(), 'delete-redirect-notice-test-'));
  try {
    const tracker = join(dir, 'applications.md');
    writeFileSync(tracker, ['# Applications Tracker', '', HEADER, SEP,
      '| 8 | 2026-11-01 | Initech | SRE | 4.1/5 | Applied | ❌ | [43](reports/043-initech.md) |  |',
      '| 9 | 2026-01-02 | Acme | Platform Engineer | 4.0/5 | Applied | ❌ | [40](reports/040-acme.md) |  |',
      ''].join('\n'));
    writeFileSync(join(dir, 'follow-ups.md'), [...FU_HEADER,
      '| 1 | 5 | 2026-01-05 | Acme | Platform Engineer | Email | Jo | chained |',
      '| 2 | 7 | 2026-01-08 | Acme | Platform Engineer | Email | Jo | redirected |',
      '| 3 | 8 | 2026-01-09 | Initech | SRE | Email | Al | reused live app |',
      '| 4 | 9 | 2026-01-10 | Acme | Platform Engineer | Email | Jo | direct |',
      '- moved #5 → #7 (2026-01-06)',
      '- moved #7 → #9 (2026-01-09)',
      '- moved #8 → #9 (2026-01-09)',
      ''].join('\n'));
    const env = { ...process.env, CAREER_OPS_TRACKER: tracker, CAREER_OPS_FOLLOWUPS: '', CAREER_OPS_TRACKER_DB: join(dir, 'a.db') };
    const go = (...a) => { const r = spawnSync(process.execPath, [join(ROOT, 'tracker.mjs'), 'delete', '--num', '9', ...a], { encoding: 'utf-8', env }); return `${r.stdout}${r.stderr}`; };
    assert.match(go('--dry-run'), /3 follow-up entries for #9 .* will belong to no application/);
    assert.match(go(), /3 follow-up entries for #9 .* will belong to no application/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
