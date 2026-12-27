/**
 * tracker-parse-stray-pipe.test.mjs — the shared reader keeps a pipe in Notes.
 *
 * `parseTrackerRow` in tracker-parse.mjs is how 45 scripts read the tracker:
 * dedup-tracker, funnel-velocity, find, generate-pdf, liveness-core, close-stale
 * and the rest. It split the row on every pipe, so a note reading
 * `asked about C|C++` gave notes `asked about C` and an EMPTY url - the URL cell
 * held `C++`, and `extractCellUrl` reads a non-link as "this row has no URL".
 * Every consumer then worked from shifted cells: a dedup decision, a status
 * count, a report lookup.
 *
 * The repair is the one tracker.mjs already makes for its own parser (#9704):
 * the extra cells fold back into Notes, and the columns the layout declares to
 * its right keep their own values.
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveColumns, parseTrackerRow } from '../tracker-parse.mjs';

const HEADER = '| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |';

function parse(lines, row) {
  return parseTrackerRow(row, resolveColumns(lines));
}

describe('a stray pipe in a Notes cell, read through parseTrackerRow', () => {
  test('keeps the note, the report link and the URL in the shipped layout', () => {
    const row = '| 1 | 2026-12-01 | Acme | Backend Engineer | 4.2/5 | Applied | ✅ | [1](reports/1-acme.md) | asked about C|C++ | https://acme.test/jobs/1 |';
    const r = parse([HEADER, row], row);
    assert.equal(r.notes, 'asked about C | C++', 'the whole note survives');
    assert.equal(r.report, '[1](reports/1-acme.md)', 'the report link keeps its column');
    assert.equal(r.url, 'https://acme.test/jobs/1', 'the URL is not the note tail');
  });

  test('keeps the URL on an unclosed row (no trailing pipe)', () => {
    const row = '| 1 | 2026-12-01 | Acme | Backend Engineer | 4.2/5 | Applied | ✅ | [1](reports/1-acme.md) | asked about C|C++ | https://acme.test/jobs/1';
    const r = parse([HEADER, row], row);
    assert.equal(r.notes, 'asked about C | C++');
    assert.equal(r.url, 'https://acme.test/jobs/1');
  });

  test('folds into Notes in the legacy headerless layout too', () => {
    const row = '| 1 | 2026-12-01 | Acme | Backend Engineer | 4.2/5 | Applied | ✅ | [1](reports/1-acme.md) | asked about C|C++ |';
    const r = parseTrackerRow(row, resolveColumns([row]));
    assert.equal(r.notes, 'asked about C | C++');
    assert.equal(r.url, '', 'the legacy layout has no URL column');
  });

  test('two pipes in one note both survive', () => {
    const row = '| 1 | 2026-12-01 | Acme | Backend Engineer | 4.2/5 | Applied | ✅ | [1](reports/1-acme.md) | remote|hybrid|onsite | https://acme.test/jobs/1 |';
    const r = parse([HEADER, row], row);
    assert.equal(r.notes, 'remote | hybrid | onsite');
    assert.equal(r.url, 'https://acme.test/jobs/1');
  });

  test('a trailing column no field claims is not folded into Notes', () => {
    // A user's own `| Contact |` column is a real column even though no field
    // maps to it, so a row is not "too wide" just because the map stops at
    // Notes. Folding on the map's highest index swallowed that column (the
    // merge-tracker Via-migration cases caught it in CI).
    const header = '| # | Date | Company | Role | Score | Status | PDF | Report | Notes | Contact |';
    const row = '| 7 | 2026-10-12 | Acme | Engineer | 4.0/5 | Applied | ❌ | — | Recruiter promised an interview | recruiter@example.test |';
    const r = parse([header, row], row);
    assert.equal(r.notes, 'Recruiter promised an interview', 'Notes keeps its own value');
  });

  test('a row with no stray pipe is untouched', () => {
    const row = '| 1 | 2026-12-01 | Acme | Backend Engineer | 4.2/5 | Applied | ✅ | [1](reports/1-acme.md) | asked about C++ | https://acme.test/jobs/1 |';
    const r = parse([HEADER, row], row);
    assert.equal(r.notes, 'asked about C++');
    assert.equal(r.url, 'https://acme.test/jobs/1');
    assert.equal(r.status, 'Applied');
    assert.equal(r.score, '4.2/5');
  });
});

describe('a stray pipe in Notes when Notes is left of the number', () => {
  // The column map comes from the header, so a layout that puts Notes before
  // the number is legal. There the fold rewrites cells on BOTH sides of the
  // number: the note's tail is joined into Notes, and the number that used to
  // sit at the note-tail's index moves back one place. Reading `num` from the
  // pre-fold split therefore read the note's tail ("C++") as the number and
  // dropped the row entirely.
  const REORDERED = '| Notes | # | Date | Company | Role | Score | Status | PDF | Report | URL |';
  const row = '| asked about C|C++ | 1 | 2026-12-01 | Acme | Backend Engineer | 4.2/5 | Applied | ✅ | [1](reports/1-acme.md) | https://acme.test/jobs/1 |';

  test('reads the number from the folded row, not the note tail', () => {
    const r = parse([REORDERED, row], row);
    assert.ok(r, 'the row is read at all');
    assert.equal(r.num, 1, 'the number comes from the folded cells');
    assert.equal(r.notes, 'asked about C | C++');
    assert.equal(r.url, 'https://acme.test/jobs/1');
  });
});
