// tests/fix-slugs.test.mjs — computeFixes() rewrites only the entries that have
// a suggested board, and leaves the rest of portals.yml as it was.
//
// The CLI has its own suites: fix-slugs-dry-run.test.mjs for what is written
// to disk, cli-flag-validation.test.mjs for the flags.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load } from 'js-yaml';
import { computeFixes, splitCompanyBlocks } from '../fix-slugs.mjs';

const DATE = { dateStr: '2026-07-08' };
const moved = (name, from, ats, slug) => ({ name, status: 'missing', ats: from, errorKind: 'slug_gone', suggested: { ats, slug } });
/** The companies in a portals.yml text, by name. Throws when it is not valid YAML. */
const companies = (text) => Object.fromEntries(load(text).tracked_companies.map((c) => [c.name, c]));

const PORTALS = `tracked_companies:

  # A live company — must stay untouched
  - name: Live Co
    careers_url: https://job-boards.greenhouse.io/livewco
    api: https://boards-api.greenhouse.io/v1/boards/livewco/jobs
    notes: "Some notes here."
    enabled: true

  - name: Migrated Co
    careers_url: https://jobs.lever.co/migratedco
    api: https://api.lever.co/v0/postings/migratedco
    notes: "Old lever board."
    enabled: true

  - name: Unresolved Co
    careers_url: https://job-boards.greenhouse.io/typo-slug
    enabled: true

  - name: No Notes Co
    careers_url: https://jobs.ashbyhq.com/nonotesco
    enabled: true
`;
const RESULTS = [
  { name: 'Live Co', status: 'live', ats: 'greenhouse', slug: 'livewco' },
  moved('Migrated Co', 'lever', 'ashby', 'top-hat'),
  { name: 'Unresolved Co', status: 'missing', ats: 'greenhouse', slug: 'typo-slug', errorKind: 'slug_gone' },
  moved('No Notes Co', 'ashby', 'greenhouse', 'nonotesnew'),
];

test('splitCompanyBlocks finds one block per company', () => {
  assert.deepEqual(splitCompanyBlocks(PORTALS).blocks.map((b) => b.name), ['Live Co', 'Migrated Co', 'Unresolved Co', 'No Notes Co']);
});

test('only an entry with a suggested board is fixed', () => {
  const { fixes } = computeFixes(PORTALS, RESULTS, DATE);
  const byName = Object.fromEntries(fixes.map((f) => [f.name, [f.newAts, f.careersUrlNew]]));
  assert.equal(fixes.length, 2);
  assert.deepEqual(byName, {
    'Migrated Co': ['ashby', 'https://jobs.ashbyhq.com/top-hat'],
    'No Notes Co': ['greenhouse', 'https://job-boards.greenhouse.io/nonotesnew'],
  });
});

test('a fix writes careers_url, api and a note, and the file stays valid YAML', () => {
  const { text } = computeFixes(PORTALS, RESULTS, DATE);
  const before = companies(PORTALS);
  const after = companies(text);
  assert.deepEqual(after['Live Co'], before['Live Co']);
  assert.equal(after['Migrated Co'].careers_url, 'https://jobs.ashbyhq.com/top-hat');
  assert.ok(!('api' in after['Migrated Co']), 'the old board\'s api field must go');
  assert.match(after['Migrated Co'].notes, /slug migrated lever->ashby 2026-07-08, verify-portals/);
  assert.equal(after['No Notes Co'].careers_url, 'https://job-boards.greenhouse.io/nonotesnew');
  assert.equal(after['No Notes Co'].api, 'https://boards-api.greenhouse.io/v1/boards/nonotesnew/jobs');
  assert.match(after['No Notes Co'].notes, /slug migrated ashby->greenhouse 2026-07-08, verify-portals/);
});

test('an unresolved entry keeps its exact text', () => {
  const { text } = computeFixes(PORTALS, RESULTS, DATE);
  assert.ok(text.includes('  - name: Unresolved Co\n    careers_url: https://job-boards.greenhouse.io/typo-slug\n    enabled: true'), text);
});

test('the same input gives the same result twice', () => {
  assert.deepEqual(computeFixes(PORTALS, RESULTS, DATE), computeFixes(PORTALS, RESULTS, DATE));
});

// A fix can add an api and a notes line, which moves every line below it.
test('several fixes in one file each land in their own entry', () => {
  const portals = `tracked_companies:

  - name: First Co
    careers_url: https://jobs.lever.co/firstco
    enabled: true

  - name: Second Co
    careers_url: https://jobs.lever.co/secondco
    enabled: true

  - name: Third Co
    careers_url: https://jobs.lever.co/thirdco
    enabled: true
`;
  const { text } = computeFixes(portals, [
    moved('First Co', 'lever', 'greenhouse', 'first-gh'),
    moved('Second Co', 'lever', 'greenhouse', 'second-gh'),
    moved('Third Co', 'lever', 'ashby', 'third-ashby'),
  ], DATE);
  const after = companies(text);
  assert.equal(after['First Co'].careers_url, 'https://job-boards.greenhouse.io/first-gh');
  assert.equal(after['First Co'].api, 'https://boards-api.greenhouse.io/v1/boards/first-gh/jobs');
  assert.equal(after['Second Co'].careers_url, 'https://job-boards.greenhouse.io/second-gh');
  assert.equal(after['Second Co'].api, 'https://boards-api.greenhouse.io/v1/boards/second-gh/jobs');
  assert.equal(after['Third Co'].careers_url, 'https://jobs.ashbyhq.com/third-ashby');
  assert.ok(!('api' in after['Third Co']));
});

const NOTE = '(slug migrated lever->ashby 2026-07-08, verify-portals)';
for (const { style, notes, want, keeps } of [
  { style: 'a block scalar', notes: '|\n      Line one of notes.\n      Line two of notes.', want: ['Line one of notes.', 'Line two of notes.', NOTE.slice(1, -1)] },
  { style: 'a plain value with quotes in it', notes: 'Some "quoted" unquoted text', want: `Some "quoted" unquoted text ${NOTE}` },
  { style: 'a single-quoted value', notes: "'It''s a single-quoted note'", want: `It's a single-quoted note ${NOTE}` },
  { style: 'a quoted value with a trailing comment', notes: '"Existing note" # do not remove this line', want: `Existing note ${NOTE}`, keeps: '# do not remove this line' },
]) {
  test(`the note is appended to ${style}`, () => {
    const portals = `tracked_companies:\n\n  - name: Notes Co\n    careers_url: https://jobs.lever.co/notesco\n    notes: ${notes}\n    enabled: true\n`;
    const { text } = computeFixes(portals, [moved('Notes Co', 'lever', 'ashby', 'notes-ashby')], DATE);
    const after = companies(text)['Notes Co'];
    if (Array.isArray(want)) for (const part of want) assert.ok(after.notes.includes(part), after.notes);
    else assert.equal(after.notes, want);
    assert.equal(after.enabled, true);
    if (keeps) assert.ok(text.includes(keeps), `the comment is gone:\n${text}`);
  });
}

test('a new notes field goes after an api field that was rewritten in place', () => {
  const portals = `tracked_companies:

  - name: Renamed GH Co
    careers_url: https://job-boards.greenhouse.io/oldslug
    api: https://boards-api.greenhouse.io/v1/boards/oldslug/jobs
    enabled: true
`;
  const { text } = computeFixes(portals, [moved('Renamed GH Co', 'greenhouse', 'greenhouse', 'newslug')], DATE);
  const fields = text.split('\n').map((line) => line.trim().split(':')[0]);
  assert.ok(fields.includes('api') && fields.indexOf('notes') > fields.indexOf('api'), text);
});
