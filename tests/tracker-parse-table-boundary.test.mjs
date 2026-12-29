/**
 * tracker-parse-table-boundary.test.mjs — the resolver's edges.
 *
 * `resolveTrackerTable` decides which table in the file is the tracker and where
 * it starts and stops. Three edges were wrong, and each one showed up as a
 * writer touching the wrong cell or a reader counting the wrong rows:
 *
 *   - an indented table's separator kept its indentation, so `allowIndentation`
 *     on its own resolved nothing and the caller fell back to the legacy map;
 *   - a header with a column the map does not name (`Contact`) was parsed before
 *     the reader knew the header's width, so the probe read a row as unreadable
 *     that the ordinary reader reads correctly;
 *   - the table had no end, so a caller scanning the file for rows read a second
 *     table pasted below the tracker as part of it.
 *
 * Plus the padding of an empty cell: `|   |` became `|   X   |` because the two
 * whitespace runs of one cell are the same run.
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveTrackerTable, resolveTrackerHeader, replaceTrackerCell } from '../tracker-parse.mjs';

const INDENTED = [
  '  | # | Company | Role | Score | Status |',
  '  |---|---|---|---|---|',
  '  | 1 | Acme | Dev | 4.0/5 | Evaluated |',
];

// A header that names a column the schema does not map, the way a user who
// added a Contact column writes it.
const WIDE_HEADER = [
  '| Notes | # | Company | Role | Score | Status | Contact |',
  '|---|---|---|---|---|---|---|',
  '| hello | 1 | Acme | Dev | 4 | New | Pat |',
];

describe('resolveTrackerTable: an indented table under allowIndentation alone', () => {
  test('resolves the separator even though its indentation is kept', () => {
    const table = resolveTrackerTable(INDENTED, { allowIndentation: true });
    assert.ok(table, 'an indented block resolves');
    assert.equal(table.rows, 1);
    assert.equal(table.separatorIdx, 1);
  });

  test('resolves the same table through the header helper', () => {
    const map = resolveTrackerHeader(INDENTED, { allowIndentation: true });
    assert.ok(map, 'the header resolves');
    assert.equal(map.company, 2);
    assert.equal(map.status, 5);
  });
});

describe('resolveTrackerTable: a header wider than the map', () => {
  test('counts the row it can read once it knows the header width', () => {
    const table = resolveTrackerTable(WIDE_HEADER, {});
    assert.ok(table, 'the table resolves');
    assert.equal(table.rows, 1, 'the unmapped Contact cell does not make the row unreadable');
  });

  test('reads the number and company from their own cells', () => {
    const table = resolveTrackerTable(WIDE_HEADER, {});
    assert.equal(table.map.contact, undefined, 'the map stays as the schema defines it');
    assert.equal(table.map.num, 2);
    assert.equal(table.map.company, 3);
  });
});

describe('resolveTrackerTable: where the table stops', () => {
  const WITH_EXAMPLE_BELOW = [
    '| # | Date | Company | Role | Score | Status |',
    '|---|---|---|---|---|---|',
    '| 1 | 2026-09-01 | Acme | Dev | 4.0/5 | Evaluated |',
    '| 2 | 2026-09-02 | Beta | Dev | 3.0/5 | Evaluated |',
    '  | # | Date | Company | Role | Score | Status |',
    '  |---|---|---|---|---|---|',
    '  | 9 | 2026-01-09 | Acme | Dev | 9.9/5 | Evaluated |',
  ];

  test('an indented example below does not take the tracker\'s place', () => {
    // A one-row tracker with an example under it tied on row count, and the
    // tie-break kept the later table: the tracker resolved to the example.
    const ONE_ROW = [
      '| # | Date | Company | Role | Score | Status |',
      '|---|---|---|---|---|---|',
      '| 1 | 2026-09-01 | Acme | Dev | 4.0/5 | Evaluated |',
      '  | # | Date | Company | Role | Score | Status |',
      '  |---|---|---|---|---|---|',
      '  | 9 | 2026-01-09 | Example Co | Example Role | 9.9/5 | Hired |',
    ];
    const table = resolveTrackerTable(ONE_ROW, { allowIndentation: true });
    assert.ok(table);
    assert.equal(table.headerIdx, 0, 'the real header is the tracker, not the indented example');
    assert.equal(table.rows, 1);
    assert.equal(table.endIdx, 3);
  });

  test('a larger indented example below does not displace the tracker', () => {
    // Three example rows against one live row: the row count alone would pick the
    // example, and every reader that slices by this boundary would then work on
    // example rows.
    const LARGER_EXAMPLE = [
      '| # | Date | Company | Role | Score | Status |',
      '|---|---|---|---|---|---|',
      '| 1 | 2026-09-01 | Acme | Dev | 4.0/5 | Evaluated |',
      '  | # | Date | Company | Role | Score | Status |',
      '  |---|---|---|---|---|---|',
      '  | 9 | 2026-01-09 | Example Co | Dev | 9.9/5 | Hired |',
      '  | 8 | 2026-01-08 | Example Co | Dev | 8.8/5 | Hired |',
      '  | 7 | 2026-01-07 | Example Co | Dev | 7.7/5 | Hired |',
    ];
    const table = resolveTrackerTable(LARGER_EXAMPLE, { allowIndentation: true });
    assert.ok(table);
    assert.equal(table.headerIdx, 0, 'the live tracker is the table, not the larger example');
    assert.equal(table.rows, 1);
    assert.equal(table.endIdx, 3);
  });

  test('an unreadable row inside the table does not end it', () => {
    // A placeholder or half-filled row must not hide the applications after it.
    const WITH_BAD_ROW = [
      '| # | Date | Company | Role | Score | Status |',
      '|---|---|---|---|---|---|',
      '| 1 | 2026-09-01 | Acme | Dev | 4.0/5 | Evaluated |',
      '| 8 | incomplete |',
      '| 2 | 2026-09-02 | Beta | Dev | 3.0/5 | Evaluated |',
    ];
    const table = resolveTrackerTable(WITH_BAD_ROW, {});
    assert.ok(table);
    assert.equal(table.rows, 2, 'both readable rows count');
    assert.equal(table.endIdx, 5, 'the table runs to the last table line');
  });

  test('ends before a second table pasted below the tracker', () => {
    const table = resolveTrackerTable(WITH_EXAMPLE_BELOW, { allowIndentation: true });
    assert.ok(table);
    assert.equal(table.rows, 2, 'the two live rows are the table');
    assert.equal(table.endIdx, 4, 'the table stops at the first line that is not one of its rows');
  });
});

describe('replaceTrackerCell: an empty cell keeps its width', () => {
  const MAP = { '#': 1, company: 2, role: 3, score: 4, status: 5, pdf: 6, report: 7 };
  const ROW = '| 1 | Acme | Dev | 4.0/5 | Evaluated |   | [1](reports/1.md) |';

  test('does not copy the padding to both sides of the new value', () => {
    const out = replaceTrackerCell(ROW, MAP, 6, '✅', {});
    assert.equal(out, '| 1 | Acme | Dev | 4.0/5 | Evaluated | ✅ | [1](reports/1.md) |');
  });

  test('a second pass writes the same line', () => {
    const once = replaceTrackerCell(ROW, MAP, 6, '✅', {});
    const twice = replaceTrackerCell(once, MAP, 6, '✅', {});
    assert.equal(twice, once, 'the cell does not grow on every writer pass');
  });

  test('a padded cell keeps its padding around the value', () => {
    const padded = '| 1 | Acme | Dev | 4.0/5 | Evaluated |  ✅  | [1](reports/1.md) |';
    const out = replaceTrackerCell(padded, MAP, 6, '—', {});
    assert.equal(out, '| 1 | Acme | Dev | 4.0/5 | Evaluated |  —  | [1](reports/1.md) |');
  });
});
