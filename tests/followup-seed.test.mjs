#!/usr/bin/env node

/**
 * tests/followup-seed.test.mjs — regression tests for followup-seed.mjs (#1430).
 *
 * Marking a tracker row Applied used to leave data/follow-ups.md untouched
 * until the user ran the `followup` mode by hand — the seed step never ran on
 * its own. These tests drive followup-seed.mjs's CLI (via execFileSync)
 * end-to-end against sandboxed fixtures, plus a few
 * direct unit-level imports of the exported functions.
 *
 * Run: node test-all.mjs --only followup-seed
 */

import { execFileSync } from 'child_process';
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, rmSync, existsSync, utimesSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { pathToFileURL } from 'url';
import { pass, fail, ROOT } from './helpers.mjs';

console.log('\nfollowup-seed.mjs — pinned first follow-up on Applied');
const DEFAULT_CADENCE_PROFILE = join(ROOT, 'tests', 'fixtures', 'profile-default-cadence.yml');

// Pin the cadence source BEFORE followup-cadence.mjs is evaluated: it resolves
// its cadence at module load from CAREER_OPS_PROFILE and otherwise falls back
// to the USER's config/profile.yml, so a customized followup_cadence turned
// these date assertions red on a healthy install (#2268). The spawned
// followup-seed.mjs inherits the same pin through run()'s env.
//
// The import below must stay DYNAMIC: ESM hoists static imports above every
// statement here, so a static one would run the module first and the pin would
// do nothing.
//
// The pin is also RESTORED the moment that import resolves, and this is not
// tidiness. As a root suite this ran in its own process, so a leaked env var
// died with it; discovery runs every suite in ONE process, and
// providers/_profile-keywords.mjs reads CAREER_OPS_PROFILE at module scope to
// pick its fallback profile. Leaving the pin set poisons every provider suite
// that sorts after this one — they went red together with "no
// config/profile.yml target_roles to fall back to" while passing alone, which
// is the #3411 failure exactly, and the reason it is worth restoring in a
// `finally`: #3411's own restore turned out to be skippable on a throw.
// followup-cadence.mjs has captured its value by the time the import resolves,
// and run()'s child env sets CAREER_OPS_PROFILE explicitly rather than
// inheriting it, so nothing below needs the process-wide pin.
const PRIOR_PROFILE = process.env.CAREER_OPS_PROFILE;
process.env.CAREER_OPS_PROFILE = DEFAULT_CADENCE_PROFILE;

let cadence;
try {
  cadence = await import('../followup-cadence.mjs');
} finally {
  if (PRIOR_PROFILE === undefined) delete process.env.CAREER_OPS_PROFILE;
  else process.env.CAREER_OPS_PROFILE = PRIOR_PROFILE;
}

const { parseNextOverrides, resolveNextOverride, normalizeStatus, addDays, parseDate } = cadence;
const NODE = process.execPath;
const SCRIPT = join(ROOT, 'followup-seed.mjs');


// Mirror of followup-seed.mjs's todayStr(): the LOCAL date, not the UTC one.
// This helper used toISOString() too, so tests 1 and 4 asserted the seed's
// today against UTC's today. They agree only while the host is west of nothing
// — every US evening after 20:00 Eastern the two dates differ and both
// assertions would have gone red. The bug and its test were the same mistake.
function todayStr() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// --- sandbox helpers --------------------------------------------------------

function makeSandbox() {
  const dir = mkdtempSync(join(tmpdir(), 'co-seed-'));
  const tracker = join(dir, 'applications.md');
  const followups = join(dir, 'follow-ups.md');
  const lock = join(dir, `career-ops-followups-test-${Math.random().toString(36).slice(2)}.lock`);
  return { dir, tracker, followups, lock };
}

function writeTracker(sandbox, rows) {
  const header = [
    '# Applications Tracker',
    '',
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
    '|---|------|---------|------|-------|--------|-----|--------|-------|',
    ...rows,
    '',
  ].join('\n');
  writeFileSync(sandbox.tracker, header);
}

function trackerRow(num, date, company, role, score, status, notes) {
  return `| ${num} | ${date} | ${company} | ${role} | ${score} | ${status} | ❌ | — | ${notes} |`;
}

// Run followup-seed.mjs against a sandbox. Returns { code, stdout, stderr }.
function run(args, sandbox, extraEnv = {}) {
  const env = {
    ...process.env,
    CAREER_OPS_TRACKER: sandbox.tracker,
    CAREER_OPS_FOLLOWUPS: sandbox.followups,
    // Explicit, not inherited: the child resolves its cadence from this or
    // falls back to the user's real config/profile.yml (#2268).
    CAREER_OPS_PROFILE: DEFAULT_CADENCE_PROFILE,
    CAREER_OPS_FOLLOWUPS_LOCK: sandbox.lock,
    ...extraEnv,
  };
  try {
    const stdout = execFileSync(NODE, [SCRIPT, ...args], {
      cwd: ROOT, env, encoding: 'utf-8', timeout: 30000,
    });
    return { code: 0, stdout, stderr: '' };
  } catch (e) {
    return { code: e.status ?? 1, stdout: e.stdout || '', stderr: e.stderr || '' };
  }
}

function cleanup(sandbox) {
  rmSync(sandbox.dir, { recursive: true, force: true });
  rmSync(sandbox.lock, { recursive: true, force: true });
}

// ── Test 1: round-trip — pin date derives from notes, not the tracker date column ──
{
  const sb = makeSandbox();
  // Tracker date column (2026-05-01) is deliberately earlier than the notes'
  // "Applied 2026-06-20" — the seed must use the notes date, never the column.
  writeTracker(sb, [trackerRow(1, '2026-05-01', 'Acme', 'Engineer', '4.0/5', 'Applied', 'Applied 2026-06-20. Great team.')]);

  const res = run(['1', '--json'], sb);
  if (res.code !== 0) {
    fail(`1. round-trip seed exits 0 (got ${res.code})\n${res.stdout}${res.stderr}`);
  } else {
    pass('1. round-trip seed exits 0');
    const content = readFileSync(sb.followups, 'utf-8');
    const overrides = parseNextOverrides(content);
    const override = overrides.get(1);
    if (override) {
      pass('1. pin parses via parseNextOverrides');
      const resolved = resolveNextOverride(override, null);
      const expectedNext = addDays(parseDate('2026-06-20'), 7); // default applied_first
      if (resolved === expectedNext) pass(`1. resolved next date is applied-date + applied_first (${expectedNext})`);
      else fail(`1. resolved next date — expected ${expectedNext}, got ${resolved}`);
      if (override.setDate === todayStr()) pass('1. setDate is today');
      else fail(`1. setDate — expected ${todayStr()}, got ${override.setDate}`);
    } else {
      fail('1. pin parses via parseNextOverrides — no override found for #1');
    }
  }
  cleanup(sb);
}

// ── Test 2: seeded line matches OVERRIDE_RE, never starts with '|' ──────────
{
  const sb = makeSandbox();
  writeTracker(sb, [trackerRow(1, '2026-05-01', 'Acme', 'Engineer', '4.0/5', 'Applied', 'Applied 2026-06-20.')]);
  run(['1'], sb);
  const content = readFileSync(sb.followups, 'utf-8');
  const lines = content.split('\n').filter(l => l.trim().startsWith('- next'));
  if (lines.length === 1 && /^-\s+next\s+#\d+\s+\d{4}-\d{2}-\d{2}(\s+\(set\s+\d{4}-\d{2}-\d{2}\))?\s*$/i.test(lines[0])) {
    pass('2. seeded line matches OVERRIDE_RE');
  } else {
    fail(`2. seeded line matches OVERRIDE_RE — got: ${JSON.stringify(lines)}`);
  }
  if (!lines[0]?.startsWith('|')) pass('2. seeded line does not start with |');
  else fail('2. seeded line does not start with |');
  cleanup(sb);
}

// ── Test 3: idempotency + --force appends a second pin (last wins) ─────────
{
  const sb = makeSandbox();
  writeTracker(sb, [trackerRow(1, '2026-05-01', 'Acme', 'Engineer', '4.0/5', 'Applied', 'Applied 2026-06-20.')]);
  const first = run(['1', '--json'], sb);
  const second = run(['1', '--json'], sb);
  if (second.code === 0 && JSON.parse(second.stdout).seeded === false) {
    pass('3. second seed is a no-op (seeded:false)');
  } else {
    fail(`3. second seed is a no-op — code ${second.code}, stdout ${second.stdout}`);
  }

  // Pre-existing table row for the appNum should also block seeding.
  const sb2 = makeSandbox();
  writeTracker(sb2, [trackerRow(2, '2026-05-01', 'Globex', 'Manager', '4.0/5', 'Applied', 'Applied 2026-06-01.')]);
  const tableHeader = [
    '# Follow-ups',
    '',
    '| num | appNum | date | company | role | channel | contact | notes |',
    '|---|---|---|---|---|---|---|---|',
    '| 1 | 2 | 2026-06-10 | Globex | Manager | email | recruiter@globex.com | sent |',
    '',
  ].join('\n');
  writeFileSync(sb2.followups, tableHeader);
  const blocked = run(['2', '--json'], sb2);
  if (blocked.code === 0 && JSON.parse(blocked.stdout).seeded === false) {
    pass('3. pre-existing table row blocks seeding');
  } else {
    fail(`3. pre-existing table row blocks seeding — code ${blocked.code}, stdout ${blocked.stdout}`);
  }
  cleanup(sb2);

  const forced = run(['1', '--force', '--json'], sb);
  if (forced.code === 0 && JSON.parse(forced.stdout).seeded === true) {
    pass('3. --force appends a fresh pin');
  } else {
    fail(`3. --force appends a fresh pin — code ${forced.code}, stdout ${forced.stdout}`);
  }
  const content = readFileSync(sb.followups, 'utf-8');
  const overrides = parseNextOverrides(content);
  const pinLines = content.split('\n').filter(l => l.trim().startsWith('- next #1 '));
  if (pinLines.length === 1) pass('3. forced seed replaces prior pins for #1');
  else fail(`3. forced seed replaces prior pins for #1 — got ${pinLines.length}`);
  // parseNextOverrides keeps the LAST pin per app.
  const lastPin = pinLines[pinLines.length - 1];
  const lastDateMatch = lastPin.match(/#1\s+(\d{4}-\d{2}-\d{2})/);
  if (overrides.get(1)?.date === lastDateMatch?.[1]) pass('3. parseNextOverrides returns the LAST pin');
  else fail(`3. parseNextOverrides returns the LAST pin — got ${JSON.stringify(overrides.get(1))} vs last line ${lastPin}`);
  cleanup(sb);
}

// ── Test 4: date resolution order and its LABEL ──
// --date > notes > the `date` column > today, and every result says which one
// it was. The column was previously excluded outright; #2607 made it the
// fallback because the thing it was excluded in favour of — today — silently
// resets an old application's follow-up clock.
{
  const sb = makeSandbox();
  // Column date is 2026-01-01: it must not outrank --date or a notes date.
  writeTracker(sb, [trackerRow(1, '2026-01-01', 'Acme', 'Engineer', '4.0/5', 'Applied', 'Applied 2026-06-20.')]);
  const withDate = run(['1', '--date', '2026-06-25', '--json'], sb);
  const parsed = JSON.parse(withDate.stdout);
  if (parsed.appliedDate === '2026-06-25') pass('4. --date beats notes date');
  else fail(`4. --date beats notes date — got ${parsed.appliedDate}`);
  if (parsed.appliedDate !== '2026-01-01') pass('4. tracker date column does not outrank --date or notes');
  else fail('4. tracker date column does not outrank --date or notes — got column date');

  // --date=value syntax (#5197)
  const withEqDate = run(['1', '--date=2026-06-25', '--json'], sb);
  const parsedEq = JSON.parse(withEqDate.stdout);
  if (parsedEq.appliedDate === '2026-06-25') pass('4. --date=X equals syntax works identically');
  else fail(`4. --date=X equals syntax failed — got ${parsedEq.appliedDate}`);
  cleanup(sb);

  // Unit-level: resolveAppliedDate directly. Returns {appliedDate, appDateSource}
  // so a caller can tell a measured date from a proxy or a guess.
  const mod = await import(pathToFileURL(SCRIPT).href);
  const rowWithNotes = { notes: 'Applied 2026-06-20. Some other text.', date: '2026-01-01' };
  const fromNotes = mod.resolveAppliedDate(rowWithNotes, null);
  if (fromNotes.appliedDate === '2026-06-20' && fromNotes.appDateSource === 'notes') pass('4. resolveAppliedDate: notes beat the date column, labelled "notes"');
  else fail(`4. resolveAppliedDate: notes beat the date column — got ${JSON.stringify(fromNotes)}`);
  const explicit = mod.resolveAppliedDate(rowWithNotes, '2026-07-01');
  if (explicit.appliedDate === '2026-07-01' && explicit.appDateSource === 'explicit') pass('4. resolveAppliedDate: explicit date wins over notes');
  else fail(`4. resolveAppliedDate: explicit date wins over notes — got ${JSON.stringify(explicit)}`);

  // A note with no apply date at all now yields the evaluation date, labelled.
  const rowNoNotes = { notes: 'no date here', date: '2026-01-01' };
  const fallback = mod.resolveAppliedDate(rowNoNotes, null);
  if (fallback.appliedDate === '2026-01-01' && fallback.appDateSource === 'evaluation-date') pass('4. resolveAppliedDate: falls back to the evaluation date, labelled');
  else fail(`4. resolveAppliedDate: falls back to the evaluation date — got ${JSON.stringify(fallback)}`);

  // ...and today survives only as the last resort, when there is no usable
  // column date either. Still labelled, so it is never mistaken for measured.
  const rowNothing = { notes: 'no date here', date: '' };
  const lastResort = mod.resolveAppliedDate(rowNothing, null);
  if (lastResort.appliedDate === todayStr() && lastResort.appDateSource === 'today') pass('4. resolveAppliedDate: today is the last resort, and is labelled');
  else fail(`4. resolveAppliedDate: today last resort — got ${JSON.stringify(lastResort)}`);

  // THE PATH THAT SHIPPED UNCOVERED (#2610 review): notes that DO carry
  // application dates, every one of which belongs to another row. The matcher
  // correctly returns null, and that used to fall through to today unlabelled —
  // so a three-week-old application looked brand new and its follow-up clock
  // reset with nothing on screen to say so. The case above only covers notes
  // with no dates at all, which is why this one was never exercised.
  const rowAllForeign = {
    notes: 'Same posting as #140 (applied 2026-07-20); sibling #141 applied 2026-07-21. Not yet submitted.',
    date: '2026-01-01',
  };
  const allForeign = mod.resolveAppliedDate(rowAllForeign, null);
  if (allForeign.appliedDate === '2026-01-01' && allForeign.appDateSource === 'evaluation-date') {
    pass('4. resolveAppliedDate: notes whose apply dates are ALL cross-references fall back to the evaluation date, labelled');
  } else {
    fail(`4. resolveAppliedDate: all-cross-referenced notes — expected the labelled evaluation date, got ${JSON.stringify(allForeign)}`);
  }
  if (allForeign.appliedDate !== todayStr()) pass('4. resolveAppliedDate: a foreign-dates-only note does not silently reset the clock to today');
  else fail('4. resolveAppliedDate: a foreign-dates-only note reset the follow-up clock to today');
}

// ── Test 5: missing file gets exact canonical header; append preserves bytes ──
{
  const sb = makeSandbox();
  writeTracker(sb, [trackerRow(1, '2026-05-01', 'Acme', 'Engineer', '4.0/5', 'Applied', 'Applied 2026-06-20.')]);
  run(['1'], sb);
  const content = readFileSync(sb.followups, 'utf-8');
  const expectedHeader = [
    '# Follow-ups',
    '',
    '| num | appNum | date | company | role | channel | contact | notes |',
    '|---|---|---|---|---|---|---|---|',
  ].join('\n');
  if (content.startsWith(expectedHeader)) pass('5. missing file created with exact canonical header');
  else fail(`5. missing file created with exact canonical header — got:\n${content.slice(0, 200)}`);

  // Now append a second app; prior bytes (header + first pin) must be preserved exactly.
  const before = readFileSync(sb.followups, 'utf-8');
  writeTracker(sb, [
    trackerRow(1, '2026-05-01', 'Acme', 'Engineer', '4.0/5', 'Applied', 'Applied 2026-06-20.'),
    trackerRow(2, '2026-05-01', 'Globex', 'Manager', '4.0/5', 'Applied', 'Applied 2026-06-15.'),
  ]);
  run(['2'], sb);
  const after = readFileSync(sb.followups, 'utf-8');
  if (after.startsWith(before)) pass('5. appending to existing file preserves prior bytes exactly');
  else fail('5. appending to existing file preserves prior bytes exactly');
  cleanup(sb);
}

// ── Test 6: impossible calendar date rejected ───────────────────────────────
{
  const sb = makeSandbox();
  writeTracker(sb, [trackerRow(1, '2026-05-01', 'Acme', 'Engineer', '4.0/5', 'Applied', 'Applied 2026-06-20.')]);
  const res = run(['1', '--date', '2026-02-31'], sb);
  if (res.code === 1) pass('6. --date 2026-02-31 exits 1');
  else fail(`6. --date 2026-02-31 exits 1 — got ${res.code}`);
  cleanup(sb);
}

// ── Test 7: non-Applied row rejected without --force, accepted with --force ──
{
  const sb = makeSandbox();
  writeTracker(sb, [trackerRow(1, '2026-05-01', 'Acme', 'Engineer', '4.0/5', 'Evaluated', 'no applied date yet')]);
  const res = run(['1'], sb);
  if (res.code === 1) pass('7. non-Applied row rejected without --force (exit 1)');
  else fail(`7. non-Applied row rejected without --force — got ${res.code}`);
  const forced = run(['1', '--force', '--json'], sb);
  if (forced.code === 0 && JSON.parse(forced.stdout).seeded === true) pass('7. non-Applied row succeeds with --force');
  else fail(`7. non-Applied row succeeds with --force — code ${forced.code}, stdout ${forced.stdout}`);
  cleanup(sb);
}

// ── Test 8: --backfill seeds only unpinned Applied rows; re-run seeds 0 ────
{
  const sb = makeSandbox();
  writeTracker(sb, [
    trackerRow(1, '2026-05-01', 'Acme', 'Engineer', '4.0/5', 'Applied', 'Applied 2026-06-01.'),   // Applied, unpinned
    trackerRow(2, '2026-05-01', 'Globex', 'Manager', '4.0/5', 'Applied', 'Applied 2026-06-05.'),  // Applied, will be pre-pinned
    trackerRow(3, '2026-05-01', 'Initech', 'Analyst', '3.0/5', 'Evaluated', 'not applied'),        // Evaluated
    trackerRow(4, '2026-05-01', 'Umbrella', 'Scientist', '2.0/5', 'Rejected', 'Applied 2026-04-01. rejected'), // Rejected
  ]);
  // Pre-seed #2 with a pin so backfill must skip it.
  run(['2'], sb);

  const res = run(['--backfill', '--json'], sb);
  if (res.code !== 0) fail(`8. --backfill exits 0 (got ${res.code})\n${res.stdout}${res.stderr}`);
  else {
    const parsed = JSON.parse(res.stdout);
    if (parsed.seeded.length === 1 && parsed.seeded[0].appNum === 1) pass('8. --backfill seeds exactly the 1 unpinned Applied row');
    else fail(`8. --backfill seeds exactly the 1 unpinned Applied row — got ${JSON.stringify(parsed.seeded)}`);
    if (parsed.skipped.some(s => s.appNum === 2)) pass('8. --backfill skips the already-pinned Applied row');
    else fail(`8. --backfill skips the already-pinned Applied row — got ${JSON.stringify(parsed.skipped)}`);
  }

  const rerun = run(['--backfill', '--json'], sb);
  const rerunParsed = JSON.parse(rerun.stdout);
  if (rerun.code === 0 && rerunParsed.seeded.length === 0) pass('8. re-run backfill seeds 0');
  else fail(`8. re-run backfill seeds 0 — got ${JSON.stringify(rerunParsed)}`);
  cleanup(sb);
}

// ── Test 9: lock held by a live pid → exit 4 ────────────────────────────────
{
  const sb = makeSandbox();
  writeTracker(sb, [trackerRow(1, '2026-05-01', 'Acme', 'Engineer', '4.0/5', 'Applied', 'Applied 2026-06-20.')]);
  mkdirSync(sb.lock, { recursive: true });
  writeFileSync(join(sb.lock, 'owner.json'), JSON.stringify({ pid: process.pid, token: 'x', startedAt: new Date().toISOString() }));
  const res = run(['1'], sb, { CAREER_OPS_FOLLOWUPS_LOCK_TIMEOUT_MS: '200' });
  if (res.code === 4) pass('9. lock held by live pid → exit 4');
  else fail(`9. lock held by live pid → exit 4 — got ${res.code}\n${res.stdout}${res.stderr}`);
  cleanup(sb);
}

// ── Test 10: stale-pin harmlessness — pin still parses after status flips to Rejected ──
{
  const sb = makeSandbox();
  writeTracker(sb, [trackerRow(1, '2026-05-01', 'Acme', 'Engineer', '4.0/5', 'Applied', 'Applied 2026-06-20.')]);
  run(['1'], sb);
  // Flip status to Rejected — the pin is inert (cadence analysis only consumes
  // actionable statuses), but the pin line itself must still parse fine.
  writeTracker(sb, [trackerRow(1, '2026-05-01', 'Acme', 'Engineer', '4.0/5', 'Rejected', 'Applied 2026-06-20. rejected after onsite')]);
  const content = readFileSync(sb.followups, 'utf-8');
  const overrides = parseNextOverrides(content);
  if (overrides.has(1)) pass('10. stale pin still parses via parseNextOverrides');
  else fail('10. stale pin still parses via parseNextOverrides');
  if (normalizeStatus('Rejected') === 'rejected') pass('10. normalizeStatus(Rejected) === rejected (not actionable)');
  else fail(`10. normalizeStatus(Rejected) — got ${normalizeStatus('Rejected')}`);
  cleanup(sb);
}

// ── Test 11: impossible "Applied" date in notes → INVALID_DATE, no garbage pin ──
{
  const sb = makeSandbox();
  writeTracker(sb, [trackerRow(1, '2026-05-01', 'Acme', 'Engineer', '4.0/5', 'Applied', 'Applied 2026-02-31. Bad date.')]);
  const res = run(['1', '--json'], sb);
  if (res.code === 1) pass('11. impossible notes date → exit 1');
  else fail(`11. impossible notes date → exit 1 — got ${res.code}\n${res.stdout}${res.stderr}`);
  if ((res.stdout + res.stderr).includes('impossible')) pass('11. error names the invalid date problem');
  else fail(`11. error names the invalid date problem — got\n${res.stdout}${res.stderr}`);
  // An explicit valid --date must rescue the row (notes date is skipped entirely).
  const rescued = run(['1', '--date', '2026-06-20', '--json'], sb);
  let rescuedOk = false;
  try { rescuedOk = rescued.code === 0 && JSON.parse(rescued.stdout).seeded === true; } catch { /* fall through */ }
  if (rescuedOk) pass('11. explicit --date rescues a row with bad notes date');
  else fail(`11. explicit --date rescues — got code ${rescued.code}\n${rescued.stdout}${rescued.stderr}`);
  cleanup(sb);
}

// ── Test 12: backfill skips (not aborts on) a row with an impossible notes date ──
{
  const sb = makeSandbox();
  writeTracker(sb, [
    trackerRow(1, '2026-05-01', 'Acme', 'Engineer', '4.0/5', 'Applied', 'Applied 2026-02-31. Bad date.'),
    trackerRow(2, '2026-05-02', 'Globex', 'Engineer', '4.2/5', 'Applied', 'Applied 2026-06-20.'),
  ]);
  const res = run(['--backfill', '--json'], sb);
  if (res.code === 0) pass('12. backfill with one bad-notes row exits 0');
  else fail(`12. backfill with one bad-notes row exits 0 — got ${res.code}\n${res.stdout}${res.stderr}`);
  try {
    const out = JSON.parse(res.stdout);
    if (out.seeded.length === 1 && out.seeded[0].appNum === 2) pass('12. good row still seeded');
    else fail(`12. good row still seeded — got ${JSON.stringify(out.seeded)}`);
    if (out.skipped.length === 1 && out.skipped[0].appNum === 1 && out.skipped[0].reason === 'invalid-notes-date') {
      pass('12. bad row skipped with reason invalid-notes-date');
    } else {
      fail(`12. bad row skipped with reason invalid-notes-date — got ${JSON.stringify(out.skipped)}`);
    }
  } catch (e) {
    fail(`12. backfill JSON parses — ${e.message}\n${res.stdout}`);
  }
  cleanup(sb);
}

// ── Test 13: --date combined with --backfill is a usage error ──
{
  const sb = makeSandbox();
  writeTracker(sb, [trackerRow(1, '2026-05-01', 'Acme', 'Engineer', '4.0/5', 'Applied', 'Applied 2026-06-20.')]);
  const res = run(['--backfill', '--date', '2026-06-20'], sb);
  if (res.code === 1) pass('13. --backfill --date → exit 1');
  else fail(`13. --backfill --date → exit 1 — got ${res.code}\n${res.stdout}${res.stderr}`);
  if (res.stderr.includes('--date cannot be combined with --backfill')) pass('13. usage error explains the rejection');
  else fail(`13. usage error explains the rejection — got\n${res.stderr}`);
  cleanup(sb);
}

// ── Test 14: an orphaned recover guard does not block stale-lock recovery ───
// A process killed between creating `<lock>.recover` and cleaning it up leaves
// the guard behind forever. Because the guard is the ticket required to run
// stale-lock recovery at all, an abandoned one permanently disables recovery:
// every later seed run times out at exit 4 until someone deletes the directory
// under tmpdir by hand. tracker-utils.mjs and pipeline-lock.mjs both age the
// guard out for exactly this reason; followup-seed.mjs was the outlier.
{
  const sb = makeSandbox();
  writeTracker(sb, [trackerRow(1, '2026-05-01', 'Acme', 'Engineer', '4.0/5', 'Applied', 'Applied 2026-06-20.')]);
  const guard = `${sb.lock}.recover`;
  mkdirSync(sb.lock, { recursive: true });   // ownerless: no owner.json
  mkdirSync(guard, { recursive: true });     // the SIGKILLed predecessor's leftover
  // Both an hour old. Backdating explicitly keeps the test off the wall clock:
  // an age of 3_600_000ms clears the configured staleMs of 10 by five orders of
  // magnitude, so the outcome cannot hinge on how long the retry loop happens
  // to take.
  const anHourAgo = new Date(Date.now() - 3_600_000);
  utimesSync(sb.lock, anHourAgo, anHourAgo);
  utimesSync(guard, anHourAgo, anHourAgo);
  const res = run(['1'], sb, {
    CAREER_OPS_FOLLOWUPS_LOCK_STALE_MS: '10',
    CAREER_OPS_FOLLOWUPS_LOCK_TIMEOUT_MS: '3000',
  });
  if (res.code === 0) pass('14. orphaned recover guard does not block stale-lock recovery');
  else fail(`14. orphaned recover guard does not block stale-lock recovery — got ${res.code}\n${res.stdout}${res.stderr}`);
  if (existsSync(sb.followups)) pass('14. the seed actually ran after recovery');
  else fail('14. the seed actually ran after recovery — follow-ups.md was never written');
  cleanup(sb);
}

// ── Test 15: a guard still inside its age window is respected ───────────────
// Guards the fix against the vacuous implementation. Removing the guard
// unconditionally would also pass test 14 while destroying the mutual
// exclusion the guard exists to provide — two processes would run recovery on
// the same lock at once. A fresh guard means a sibling is inside its recovery
// window right now, so the lock must be left alone even though it is old
// enough to reclaim.
{
  const sb = makeSandbox();
  writeTracker(sb, [trackerRow(1, '2026-05-01', 'Acme', 'Engineer', '4.0/5', 'Applied', 'Applied 2026-06-20.')]);
  const guard = `${sb.lock}.recover`;
  mkdirSync(sb.lock, { recursive: true });
  const twoHoursAgo = new Date(Date.now() - 7_200_000);
  utimesSync(sb.lock, twoHoursAgo, twoHoursAgo);   // reclaimable, if the guard were free
  mkdirSync(guard, { recursive: true });           // deliberately left at "now"
  // staleMs 60_000 against a 400ms timeout pins the boundary: the guard cannot
  // reach 60s of age inside this run no matter how the retry loop is scheduled,
  // so "fresh" stays true for the whole window rather than expiring mid-test.
  const res = run(['1'], sb, {
    CAREER_OPS_FOLLOWUPS_LOCK_STALE_MS: '60000',
    CAREER_OPS_FOLLOWUPS_LOCK_TIMEOUT_MS: '400',
  });
  if (res.code === 4) pass('15. a guard inside its age window is respected → exit 4');
  else fail(`15. a guard inside its age window is respected → exit 4 — got ${res.code}\n${res.stdout}${res.stderr}`);
  if (existsSync(guard)) pass('15. the live guard survives');
  else fail('15. the live guard survives — it was removed');
  cleanup(sb);
}

// ── Test 16: an ownerless lock inside the grace period is not stolen (#2306) ─
// The follow-ups lock is ownerless for the instant between its `mkdirSync` and
// its `owner.json` write. Judging it on `age > staleMs` alone lets a caller
// with a small staleMs delete a lock created microseconds earlier and walk
// straight into the read-check-append critical section beside its owner.
{
  const sb = makeSandbox();
  writeTracker(sb, [trackerRow(1, '2026-05-01', 'Acme', 'Engineer', '4.0/5', 'Applied', 'Applied 2026-06-20.')]);
  // Ownerless for 100ms: past the caller's staleMs (so the unfloored code
  // reclaims it immediately) but far inside the floor. Pinning both sides of
  // the relation keeps the test off the wall clock — against a directory
  // created "just now" this would instead depend on whether a sub-millisecond
  // age drifts past a 1ms threshold before the retry loop looks again.
  //
  // The floor itself is widened to 30s via CAREER_OPS_OWNERLESS_GRACE_MS
  // (#4537): at the production 1s default, the child's own startup cost —
  // execFileSync, Node boot, the module graph behind followup-seed.mjs, plus
  // up to 300ms of retries — could itself eat past 900ms of the window on a
  // loaded CI runner, so the lock read as aged-out before the child ever
  // looked, and this test failed by measuring exactly the race it exists to
  // forbid. 30s leaves no realistic startup cost a chance to cross it, and
  // test 17 below (recovery past the floor) is unaffected — it keeps the
  // production default so the floor's other edge stays covered.
  mkdirSync(sb.lock, { recursive: true });
  const heldSince = new Date(Date.now() - 100);
  utimesSync(sb.lock, heldSince, heldSince);
  const res = run(['1'], sb, {
    CAREER_OPS_FOLLOWUPS_LOCK_STALE_MS: '10',
    CAREER_OPS_FOLLOWUPS_LOCK_TIMEOUT_MS: '300',
    CAREER_OPS_OWNERLESS_GRACE_MS: '30000',
  });
  if (res.code === 4) pass('16. ownerless lock inside the grace period is not stolen → exit 4');
  else fail(`16. ownerless lock inside the grace period is not stolen → exit 4 — got ${res.code}\n${res.stdout}${res.stderr}`);
  if (existsSync(sb.lock)) pass('16. the untouched lock directory survives');
  else fail('16. the untouched lock directory survives — it was removed');
  cleanup(sb);
}

// ── Test 17: an ownerless lock older than the grace period still recovers ───
// Guards the fix against the vacuous implementation: a floor that never lets
// an ownerless lock age out would deadlock every writer behind a real orphan.
{
  const sb = makeSandbox();
  writeTracker(sb, [trackerRow(1, '2026-05-01', 'Acme', 'Engineer', '4.0/5', 'Applied', 'Applied 2026-06-20.')]);
  mkdirSync(sb.lock, { recursive: true });
  const when = new Date(Date.now() - 60_000);
  utimesSync(sb.lock, when, when);                  // a real orphan, not a new lock
  const res = run(['1'], sb, {
    CAREER_OPS_FOLLOWUPS_LOCK_STALE_MS: '10',
    CAREER_OPS_FOLLOWUPS_LOCK_TIMEOUT_MS: '2000',
  });
  if (res.code === 0) pass('17. ownerless lock older than the grace period is still recovered');
  else fail(`17. ownerless lock older than the grace period is still recovered — got ${res.code}\n${res.stdout}${res.stderr}`);
  cleanup(sb);
}

// ── Test 18: the pin's (set …) stamp is the LOCAL date, not UTC ──────────────
{
  // Two zones 26 hours apart, so their wall-clock dates can never both equal
  // the UTC date: at any instant UTC+14 and UTC-12 are on different days.
  // A UTC stamp is identical in both, so "the two differ" is a complete test
  // that cannot pass by accident of when it runs. Asserting against the host's
  // own today would go green trivially in CI, where TZ is UTC — which is
  // exactly how this bug survived: two existing assertions did just that.
  const setDates = ['Etc/GMT-14', 'Etc/GMT+12'].map((TZ) => { // POSIX sign: UTC+14, UTC-12
    const sb = makeSandbox();
    writeTracker(sb, [trackerRow(1, '2026-05-01', 'Acme', 'Engineer', '4.0/5', 'Applied', 'Applied 2026-06-20.')]);
    // --date pins the applied date, so nextDate is fixed and only the (set …)
    // stamp — the thing under test — can vary between the two runs.
    const res = run(['1', '--date', '2026-06-20'], sb, { TZ });
    const override = res.code === 0
      ? parseNextOverrides(readFileSync(sb.followups, 'utf-8')).get(1)
      : null;
    cleanup(sb);
    return override?.setDate ?? null;
  });

  if (setDates.every(Boolean)) pass('18. both zone runs seeded a pin');
  else fail(`18. both zone runs seeded a pin — got ${JSON.stringify(setDates)}`);

  if (setDates[0] && setDates[1] && setDates[0] !== setDates[1]) {
    pass(`18. (set …) differs between UTC+14 and UTC-12, i.e. it is local (${setDates[0]} vs ${setDates[1]})`);
  } else {
    fail(`18. (set …) is the same in UTC+14 and UTC-12 — still stamping UTC (${setDates[0]} vs ${setDates[1]})`);
  }

  // …and each is genuinely that zone's calendar day, not merely different.
  ['Etc/GMT-14', 'Etc/GMT+12'].forEach((TZ, i) => {
    if (!setDates[i]) return;
    const expected = new Date().toLocaleDateString('en-CA', { timeZone: TZ });
    if (setDates[i] === expected) pass(`18. (set …) matches the ${TZ} calendar day`);
    else fail(`18. (set …) for ${TZ} — expected ${expected}, got ${setDates[i]}`);
  });
}

// ── Test: --help and -h print usage and exit 0 (#5197) ──
{
  const sb = makeSandbox();
  const resHelp = run(['--help'], sb);
  if (resHelp.code === 0 && /^Usage:/m.test(resHelp.stdout)) pass('--help prints usage and exits 0');
  else fail(`--help failed — code ${resHelp.code}, stdout: ${resHelp.stdout}`);
  const resH = run(['-h'], sb);
  if (resH.code === 0 && /^Usage:/m.test(resH.stdout)) pass('-h prints usage and exits 0');
  else fail(`-h failed — code ${resH.code}, stdout: ${resH.stdout}`);
  cleanup(sb);
}

