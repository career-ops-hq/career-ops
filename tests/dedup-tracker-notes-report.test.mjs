// #9206: without a Report column, merge-tracker reads the last Report: link in Notes.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ROOT } from './helpers.mjs';

const first = '[1](../reports/001-acme.md)';
const second = '[2](../reports/002-acme.md)';

function dedup(t, ...notes) {
  const root = mkdtempSync(join(tmpdir(), 'dedup-notes-report-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const tracker = join(root, 'applications.md');
  writeFileSync(tracker, [
    '| # | Date | Company | Role | Score | Status | PDF | Notes |',
    '|---|---|---|---|---|---|---|---|',
    ...notes.map((note, i) =>
      `| ${i + 1} | 2026-03-02 | ExampleCorp | Platform Engineer | ${i ? '3.8' : '4.2'}/5 | Evaluated | ❌ | ${note} |`),
    '',
  ].join('\n'));
  execFileSync(process.execPath, [join(ROOT, 'dedup-tracker.mjs')], {
    cwd: root, env: { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_TRACKER: tracker },
  });
  const rows = readFileSync(tracker, 'utf8').split('\n').filter(line => /^\|\s*\d+\s*\|/.test(line));
  assert.equal(rows.length, 1);
  assert.match(rows[0], /^\| 1 \|.*\| 4\.2\/5 \|/);
  return rows[0].split('|')[8].trim();
}

test('the removed report stays accessible without replacing the higher-scored report', t => {
  const notes = dedup(t, `Report: ${first}.`, `Report: ${second}.`);
  assert.equal(notes, `Report: ${first}.; also evaluated in ${second}`);
});

test('inline report history preserves surrounding notes, parentheses and location', t => {
  const third = '[3](../reports/003-acme-(remote).md)';
  const notes = dedup(t, `Original Report: ${first}.`,
    `Reposted Report: ${second}. Report: ${third}.; Location: Berlin`);
  assert.deepEqual(notes.match(/Report: \[\d+\]/g), ['Report: [1]']);
  assert.ok(notes.includes('Reposted'));
  assert.ok(notes.includes(`also evaluated in ${second}`));
  assert.ok(notes.includes(`also evaluated in ${third}`));
  assert.ok(notes.endsWith('; Location: Berlin'));
});

test('different removed rows cannot displace the original report or repeat its history', t => {
  const notes = dedup(t, `Report: ${first}.`, `Report: ${second}.`, `Reposted Report: ${second}.`);
  assert.equal(notes, `Report: ${first}.; also evaluated in ${second}; Reposted`);
});

test('a final marker without a period stays readable when more notes follow', t => {
  const notes = dedup(t, `Report: ${first}`, `Report: ${second}.`);
  assert.equal(notes, `Report: ${first}.; also evaluated in ${second}`);
});

test('an unmatched bracket in prose cannot hide a later report from dedup', t => {
  const notes = dedup(t, `Report: ${first}.`, `[draft Report: ${second}.`);
  assert.equal(notes, `Report: ${first}.; [draft; also evaluated in ${second}`);
});

test('Report: inside a link title does not truncate the removed report or hide a later field', t => {
  const titled = '[2](../reports/002-acme.md "see Report: [draft]")';
  const third = '[3](../reports/003-acme.md)';
  const notes = dedup(t, `Report: ${first}.`, `Report: ${titled}. Report: ${third}.`);
  assert.equal(notes, `Report: ${first}.; also evaluated in ${titled}; also evaluated in ${third}`);
});

test('a marker inside a link label stays part of the original Markdown', t => {
  const labelled = String.raw`[see Report: [draft\]](../reports/002-acme.md)`;
  // The reader can still see the inner marker in the history link, so the
  // retained report must follow it just as it follows unrelated report prose.
  assert.equal(dedup(t, `Report: ${first}.`, `Report: ${labelled}.`),
    `also evaluated in ${labelled}; Report: ${first}.`);
});

test('a note separator inside a title does not break the link on repeated imports', t => {
  const titled = '[2](../reports/002-acme.md "review; see Report: [draft]")';
  const notes = dedup(t, `Report: ${first}.`, `Report: ${titled}.; Remote`, `Report: ${titled}.`);
  assert.equal(notes, `Report: ${first}.; also evaluated in ${titled}; Remote`);
});

test('a later run can add new prose without duplicating an existing history link', t => {
  const prior = `Report: ${first}.; also evaluated in ${second}`;
  assert.equal(dedup(t, prior, `Reposted Report: ${second}.`), `${prior}; Reposted`);
});

test('an unrelated report link stays intact and cannot become the last marker', t => {
  const receipt = 'Expense report: [receipt](https://example.org).';
  const notes = dedup(t, `Report: ${first}.`, `${receipt}; Report: ${second}.`);
  assert.ok(notes.includes(receipt));
  assert.ok(notes.indexOf(receipt) < notes.indexOf(`Report: ${first}.`));
  assert.ok(notes.includes(`also evaluated in ${second}`));
});

test('a row with no report can still inherit the only marked reference', t => {
  const notes = dedup(t, 'Report: pending', `Report: ${second}.`);
  assert.equal(notes, `Report: pending; Report: ${second}.`);
});

test('identical report links add no history and unrelated notes survive', t => {
  const notes = dedup(t, `Original Report: ${first}.`,
    `Original Report: ${first}.; Report: pending; See [job](https://example.org)`);
  assert.equal(notes, `Original Report: ${first}.; Report: pending; See [job](https://example.org)`);
});
