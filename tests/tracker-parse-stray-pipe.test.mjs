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

  test('a row with no stray pipe is untouched', () => {
    const row = '| 1 | 2026-12-01 | Acme | Backend Engineer | 4.2/5 | Applied | ✅ | [1](reports/1-acme.md) | asked about C++ | https://acme.test/jobs/1 |';
    const r = parse([HEADER, row], row);
    assert.equal(r.notes, 'asked about C++');
    assert.equal(r.url, 'https://acme.test/jobs/1');
    assert.equal(r.status, 'Applied');
    assert.equal(r.score, '4.2/5');
  });
});
