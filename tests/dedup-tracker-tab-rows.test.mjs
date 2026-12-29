// tests/dedup-tracker-tab-rows.test.mjs
//
// A tracker row whose cells are tab-separated, or that is indented, is a live
// application: set-status.mjs, followup-cadence.mjs, close-stale.mjs and the
// dashboard all read one. dedup-tracker.mjs read the tracker with the pipe-only
// split, so a duplicate pair involving such a row was invisible: a run over a
// tracker holding one printed "1 entries loaded / 0 duplicates removed" while
// set-status could address both rows.
//
// Reading them is half the fix. This writer used to rebuild every row it touched
// as pipes, which is why it declined to read these rows at all; the write now
// keeps the row's own separator and closing-pipe style, so a merged keeper stays
// the row the user wrote.
import { pass, fail, run, formatRunFailure, NODE } from './helpers.mjs';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parseTrackerRow, resolveColumns } from '../tracker-parse.mjs';

console.log('\ndedup-tracker.mjs — tab-separated and indented rows');

const HEADER = '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |';
const SEP = '|---|------|---------|------|-------|--------|-----|--------|-------|';
const PIPE = (num, company, score, notes) =>
  `| ${num} | 2026-09-0${num} | ${company} | Fullstack Engineer | ${score} | Evaluated | ✅ | [${num}](reports/${num}.md) | ${notes} |`;
// Same row, cells separated by tabs, closing pipe kept.
const TAB = (num, company, score, notes) =>
  `| ${num}\t2026-09-0${num}\t${company}\tFullstack Engineer\t${score}\tEvaluated\t✅\t[${num}](reports/${num}.md)\t${notes} |`;

function dataRows(md) {
  return md.split('\n').filter((l) => l.trimStart().startsWith('|') && !l.includes('|---') && !l.startsWith('| #'));
}

function runDedup(rows) {
  const dir = mkdtempSync(join(tmpdir(), 'dedup-tabs-'));
  const tracker = join(dir, 'applications.md');
  writeFileSync(tracker, ['# Applications Tracker', '', HEADER, SEP, ...rows, ''].join('\n'));
  // Isolate the follow-up log too: each fixture merges #1 into #2, and an
  // inherited CAREER_OPS_FOLLOWUPS would take a fixture-generated
  // "moved #1 -> #2" entry into a developer's own file.
  const out = run(NODE, ['dedup-tracker.mjs'], {
    env: { ...process.env, CAREER_OPS_TRACKER: tracker, CAREER_OPS_FOLLOWUPS: join(dir, 'follow-ups.md') },
  });
  // A crashed child leaves the fixture untouched, so reading it without this
  // guard turns a crash into a vacuous pass.
  if (out === null) throw new Error(`dedup-tracker.mjs run failed: ${formatRunFailure()}`);
  return { out, md: readFileSync(tracker, 'utf-8') };
}

function readable(md) {
  const lines = md.split('\n');
  const colmap = resolveColumns(lines, { allowTabs: true, allowIndentation: true });
  return lines
    .filter((line) => line.trimStart().startsWith('|') && !line.includes('|---') && !line.startsWith('| #'))
    .map((line) => parseTrackerRow(line, colmap, { allowTabs: true, allowIndentation: true }));
}

// 1. A pipe row and the same offer written as a tab row are one application.
{
  const { md } = runDedup([
    PIPE(1, 'Acme Corp', '4.0/5', 'first'),
    TAB(2, 'Acme Corp', '4.2/5', 'second'),
  ]);
  const rows = dataRows(md);
  const keeper = rows[0] || '';
  const parsed = readable(md).filter(Boolean);
  const merged = parsed[0];
  if (rows.length === 1 && keeper.includes('\t') && !keeper.includes(' | ')
    && merged && merged.num === 2 && merged.notes.includes('first') && merged.notes.includes('second')) {
    pass('a duplicate written as a tab row is merged, and the keeper keeps its tabs');
  } else {
    fail(`pipe+tab duplicate not merged in place: rows=${JSON.stringify(rows)} parsed=${JSON.stringify(parsed.map(r => r && { num: r.num, notes: r.notes }))}`);
  }
}

// 2. An indented row is a row too.
{
  const { md } = runDedup([
    PIPE(1, 'Beta Ltd', '4.0/5', 'first'),
    '  ' + PIPE(2, 'Beta Ltd', '4.2/5', 'second'),
  ]);
  const rows = dataRows(md);
  if (rows.length === 1 && /4\.2\/5/.test(rows[0])) {
    pass('an indented duplicate row is merged, not skipped');
  } else {
    fail(`indented duplicate not merged: ${JSON.stringify(rows)}`);
  }
}

// 3. A pipe typed into a tab row's Notes must not move the columns the merge
// writes into: the reader folds it into Notes, so the writer has to as well.
// The row has no closing pipe: with one, three pipes make the line ambiguous
// with a pipe row and trackerRowSeparator reads it as pipes.
{
  const { md } = runDedup([
    PIPE(1, 'Gamma Inc', '4.0/5', 'first'),
    '| 2\t2026-09-02\tGamma Inc\tFullstack Engineer\t4.2/5\tEvaluated\t✅\t[2](reports/2.md)\tasked about C|C++',
  ]);
  const parsed = readable(md).filter(Boolean);
  const keeper = parsed[0];
  if (parsed.length === 1 && keeper && keeper.num === 2
    && keeper.report === '[2](reports/2.md)'
    && keeper.notes.replace(/ \| /g, '|').includes('asked about C|C++')
    && keeper.notes.includes('first')) {
    pass('a pipe in a tab row’s Notes does not move the cells the merge writes');
  } else {
    fail(`merge misplaced a cell on a tab row with a pipe in Notes: ${JSON.stringify(parsed.map(r => r && { num: r.num, report: r.report, notes: r.notes, pdf: r.pdf }))}`);
  }
}

// An example table above the real header is not part of the tracker. Read as a
// row it can match a live application and, with a higher score, be kept over it:
// the merge then deletes the real row and keeps the example.
{
  const EXAMPLE = [
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
    '|---|------|---------|------|-------|--------|-----|--------|-------|',
    // Status Evaluated, like the live row: a more advanced status would keep the
    // two apart on report identity and hide the defect.
    '| 9 | 2026-01-09 | Acme Corp | Fullstack Engineer | 9.9/5 | Evaluated | ✅ | — | example |',
    '',
    HEADER, SEP,
    PIPE(1, 'Acme Corp', '4.0/5', 'live'),
    '',
  ].join('\n');
  const dir = mkdtempSync(join(tmpdir(), 'dedup-example-'));
  const tracker = join(dir, 'applications.md');
  writeFileSync(tracker, EXAMPLE);
  const out = run(NODE, ['dedup-tracker.mjs'], {
    env: { ...process.env, CAREER_OPS_TRACKER: tracker, CAREER_OPS_FOLLOWUPS: join(dir, 'follow-ups.md') },
  });
  const md = readFileSync(tracker, 'utf-8');
  if (out !== null && md.includes('| 1 | 2026-09-01 | Acme Corp') && md.includes('| 9 | 2026-01-09 | Acme Corp')) {
    pass('an example row above the header is never kept over the live application');
  } else {
    fail(`example row was treated as the keeper: ${JSON.stringify(md.split('\n').filter(l => l.includes('Acme Corp')))}`);
  }
  rmSync(dir, { recursive: true, force: true });
}

// Merged Notes that carry enough pipes to shift a tab row's cells must not be
// committed with the donor already removed: the merge is skipped and both rows
// stay, because a keeper that no longer reads is the application lost.
{
  // A tab row reads while it holds at most two pipes (its opening and its
  // closing one). The keeper's Notes are empty; the donor's carry a pipe, and the
  // merge puts that pipe into the keeper, which flips the separator detector.
  const keeperNotes = '';
  const donorNotes = 'd|e';
  const { md } = runDedup([
    PIPE(1, 'Theta Ltd', '4.0/5', donorNotes),
    TAB(2, 'Theta Ltd', '4.2/5', keeperNotes),
  ]);
  const rows = dataRows(md);
  const parsed = readable(md).filter(Boolean);
  const keeper = parsed.find(r => r.num === 2);
  const keptBoth = rows.length === 2;
  const keeperReads = keeper && keeper.company === 'Theta Ltd' && keeper.role === 'Fullstack Engineer';
  if (keptBoth && keeperReads) {
    pass('a merge whose Notes would shift the keeper’s cells is skipped, and both rows stay');
  } else {
    fail(`keeper corrupted or donor removed: rows=${JSON.stringify(rows)} parsed=${JSON.stringify(parsed.map(r => r && { num: r.num, company: r.company, role: r.role }))}`);
  }
}

// A second table pasted BELOW the tracker is not part of it either. The row scan
// started at the tracker's separator but ran to the end of the file, so an
// indented example table under the real one was read as more applications: the
// example's higher score made it the keeper and the live row it matched was
// deleted (coderabbit Major on #10432).
//
// The live table holds a duplicate pair as well, so the case says both things at
// once: the pair inside the tracker is merged, and the example below it is not
// read at all. Without the pair, "nothing removed" would also be what a run that
// picked the example table as the tracker prints.
{
  const EXAMPLE_BELOW = [
    '# Applications Tracker',
    '',
    HEADER,
    SEP,
    PIPE(1, 'Acme Corp', '4.0/5', 'first'),
    PIPE(2, 'Acme Corp', '4.2/5', 'second'),
    '  ' + HEADER,
    '  ' + SEP,
    '  | 9 | 2026-01-09 | Acme Corp | Fullstack Engineer | 9.9/5 | Evaluated | ✅ | — | example |',
    '',
  ].join('\n');
  const dir = mkdtempSync(join(tmpdir(), 'dedup-below-'));
  const tracker = join(dir, 'applications.md');
  writeFileSync(tracker, EXAMPLE_BELOW);
  const out = run(NODE, ['dedup-tracker.mjs'], {
    env: { ...process.env, CAREER_OPS_TRACKER: tracker, CAREER_OPS_FOLLOWUPS: join(dir, 'follow-ups.md') },
  });
  const md = readFileSync(tracker, 'utf-8');
  const liveRows = md.split('\n').filter((l) => /^\| [12] \|/.test(l));
  const example = md.includes('| 9 | 2026-01-09 | Acme Corp');
  const merged = liveRows.length === 1 && liveRows[0].includes('first') && liveRows[0].includes('second');
  if (out !== null && merged && example) {
    pass('a duplicate inside the tracker is merged, and an example table below it is not read');
  } else {
    fail(`live pair not merged or example disturbed: live=${JSON.stringify(liveRows)} example=${example} out=${JSON.stringify((out || '').slice(-200))}`);
  }
  rmSync(dir, { recursive: true, force: true });
}
