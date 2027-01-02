// A `\|` inside a cell of data/active-interviews.md is text, not a column break.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pass, fail, ROOT } from './helpers.mjs';
import { parseActiveInterviews, splitTableRow } from '../process-quality.mjs';
import { parseActiveInterviewsWithLines } from '../tracker-sync-check.mjs';

const check = (name, actual, expected) => (JSON.stringify(actual) === JSON.stringify(expected)
  ? pass(name)
  : fail(`${name}: ${JSON.stringify(actual)} !== ${JSON.stringify(expected)}`));

check('an escaped pipe stays in its cell, unescaped', splitTableRow(String.raw`| a | SQL \| Python | c |`), ['a', 'SQL | Python', 'c']);
check('a pipe after an escaped backslash still separates', splitTableRow(String.raw`| C:\\| b |`), [String.raw`C:\\`, 'b']);
check('a last cell ending in an escaped pipe keeps it', splitTableRow(String.raw`| a | b \||`), ['a', 'b |']);
check('a doubled backslash inside a cell stays doubled', splitTableRow(String.raw`| \\server\x | b |`), [String.raw`\\server\x`, 'b']);
check('a row with no closing pipe can end in an escaped one', splitTableRow(String.raw`| a | b \|`), ['a', 'b |']);
check('other backslashes are left alone', splitTableRow(String.raw`| a\b | c\_d |`), [String.raw`a\b`, String.raw`c\_d`]);
const started = Date.now();
splitTableRow(`| ${'\\'.repeat(100_000)} |`);
check('a very long run of backslashes does not stall the split', Date.now() - started < 1000, true);
check('empty cells are kept', splitTableRow('| a |  | c |'), ['a', '', 'c']);

const table = [
  '| Company | Role | Round | Date/Time | Interviewer | Status | Notes |',
  '|---|---|---|---|---|---|---|',
  String.raw`| Acme | Engineer | R2 | 2026-07-01 | Ann | done | SQL \| Python round |`,
  '| Acme | Engineer | R3 | 2026-07-02 | Ann | done | stray | pipe |',
].join('\r\n');
check('a row with an escaped pipe is read, an unescaped stray pipe still drops the row',
  parseActiveInterviews(table).map((r) => r.Notes), ['SQL | Python round']);
check('tracker-sync-check reads the same rows, with their line numbers',
  parseActiveInterviewsWithLines(table).map((r) => [r.lineNum, r.row.Notes]), [[3, 'SQL | Python round']]);
// End to end: the dropped row was the newest round, so the company was reported
// as silent since the older one, with a blacklist row to paste.
// rejection-latency is run as a child: importing it here would check this runner's flags.
const dir = mkdtempSync(join(tmpdir(), 'escaped-pipe-'));
try {
  const profile = join(dir, 'profile.yml');
  writeFileSync(profile, 'rejection_latency:\n  courtesy_days: 30\n');
  const env = { ...process.env, CAREER_OPS_PROFILE: profile };
  const interviews = join(dir, 'active-interviews.md');
  const tracker = join(dir, 'applications.md');
  writeFileSync(interviews, [
    '| Company | Role | Round | Date/Time | Interviewer | Status | Notes |',
    '|---|---|---|---|---|---|---|',
    '| Acme | Engineer | R1 | 2026-05-01 | Ann | done | intro |',
    String.raw`| Acme | Engineer | R2 | 2026-07-01 | Ann | done | SQL \| Python round |`,
  ].join('\n'));
  writeFileSync(tracker, [
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
    '|---|---|---|---|---|---|---|---|---|',
    '| 1 | 2026-04-20 | Acme | Engineer | 4.0/5 | Interview | - | - | - |',
  ].join('\n'));
  const run = spawnSync(process.execPath, [join(ROOT, 'rejection-latency.mjs'),
    '--file', interviews, '--tracker', tracker, '--today', '2026-07-05'], { encoding: 'utf-8', env });
  const out = JSON.parse(run.stdout);
  check('a recent round with an escaped pipe in its notes counts',
    [out.metadata.interviewRows, out.flags.length], [2, 0]);
  writeFileSync(interviews, [
    '| Company | Role | Round | Date/Time | Interviewer | Status | Notes |',
    '|---|---|---|---|---|---|---|',
    String.raw`| Acme \| Labs | Engineer | R1 | 2026-05-01 | Ann | done | intro |`,
  ].join('\n'));
  writeFileSync(tracker, [
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
    '|---|---|---|---|---|---|---|---|---|',
    '| 1 | 2026-04-20 | Acme / Labs | Engineer | 4.0/5 | Interview | - | - | - |',
  ].join('\n'));
  const piped = JSON.parse(spawnSync(process.execPath, [join(ROOT, 'rejection-latency.mjs'),
    '--file', interviews, '--tracker', tracker, '--today', '2026-07-05'], { encoding: 'utf-8', env }).stdout);
  check('a pipe in a company name cannot cut the suggested blacklist row short',
    piped.flags.map((f) => f.blacklistSuggestion.split('|')[1].trim()), ['Acme / Labs']);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
