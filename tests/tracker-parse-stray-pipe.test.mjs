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
 * its right keep their own values. One cell stays out of Notes: one that was
 * certainly typed after the last column.
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveColumns, parseMarkdownLinks, parseTrackerRow, splitTrackerRow } from '../tracker-parse.mjs';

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

  // The extra cell is a piece of the note, unless it is certain that it was typed
  // after the last column.
  const START = '| 1 | 2026-12-01 | Acme | Backend Engineer | 4.2/5 | Applied | ✅ | [1](reports/1-acme.md) |';
  const JOB = 'https://acme.test/jobs/1';
  const FAQ = 'https://acme.test/faq';
  for (const [name, end, notes, url] of [
    // Text typed after the job link looks the same, so it is read like this too.
    ['a link in the note and words for the job link', ` see|${FAQ} | not available |`, `see | ${FAQ}`, 'not available'],
    ['a link in the note and no job link', ` see|${FAQ} | |`, `see | ${FAQ}`, ''],
    ['a link and a date in the note and no job link', ` see|${FAQ} Applied 2026-12-20 | |`, `see | ${FAQ} Applied 2026-12-20`, ''],
    ['a link in the note and a job link without https', ` see|${FAQ} | acme.test/jobs/1 |`, `see | ${FAQ}`, 'acme.test/jobs/1'],
    ['a link in the note', ` see|${FAQ} | ${JOB} |`, `see | ${FAQ}`, JOB],
    ['a link in the note and a dash for the job link', ` see|${FAQ} | — |`, `see | ${FAQ}`, '—'],
    ['a split note and no job link', ' C|C++ | |', 'C | C++', ''],
    ...['TBD', '❌', `<${JOB}>`, `Greenhouse: ${JOB}`, '[careers](acme.test/jobs/1)', 'acme.test/jobs/1 (closed)', 'local:jds/acme.md']
      .map((odd) => [`a link in the note and ${odd} for the job link`, ` see|${FAQ} | ${odd} |`, `see | ${FAQ}`, odd]),
  ]) {
    test(`${name} is read where it belongs`, () => {
      const row = START + end;
      const r = parse([HEADER, row], row);
      assert.equal(r.notes, notes);
      assert.equal(r.url, url);
    });
  }

  test('a cell that was certainly typed after the last column stays out of the note', () => {
    const header = '| # | Date | Company | Role | Notes | Score | Status | PDF | Report |';
    const row = '| 1 | 2026-12-01 | Acme | Backend Engineer | early | 4.2/5 | Applied | ✅ | — | ask Sam |';
    const r = parse([header, row], row);
    assert.deepEqual([r.notes, r.score, r.status, r.pdf, r.report], ['early', '4.2/5', 'Applied', '✅', '—']);
  });

  test('a report link in the PDF cell tells that a cell was typed at the end, another link does not', () => {
    const start = '| 1 | 2026-12-01 | Acme | Backend Engineer | 4.2/5 | Applied |';
    const header = '| # | Date | Company | Role | Score | Status | Notes | PDF | Report |';
    const read = (link) => {
      const row = `${start} early | ✅ | ${link} | ask Sam |`;
      const r = parse([header, row], row);
      return [r.notes, r.pdf, r.report];
    };
    assert.deepEqual(read('[1](reports/1-acme.md)'), ['early', '✅', '[1](reports/1-acme.md)']);
    assert.deepEqual(read('[cv](output/1.pdf)'), ['early | ✅', '[cv](output/1.pdf)', 'ask Sam']);
    // A web address is no report, whatever its path looks like.
    for (const web of ['[cv](https://acme.test/reports/1-guide.md)', 'https://acme.test/reports/1-guide.md']) {
      assert.deepEqual(read(web), ['early | ✅', web, 'ask Sam']);
    }
  });

  test('odd values further on do not make the end of a split note another cell', () => {
    const start = '| 1 | 2026-12-01 | Acme | Backend Engineer |';
    for (const [columns, end, field, value] of [
      ['Score | Notes | Status | Location | PDF | Contact | Report', '4/5 | see | [doc](notes/x.md) | Applied |  | yes |  | TBD', 'status', 'Applied'],
      ['PDF | Notes | Status | Location | Report | Score', '❌ | Bolt was | Applied | Interview |  | 7 | TBD', 'status', 'Interview'],
      ['Score | Notes | Status | Location | PDF | Contact | Report', '4/5 | Bolt was | Applied | Interview |  | pending |  | TBD', 'status', 'Interview'],
      ['Notes | Report | Score | Status | Location | PDF', 'early | [9](reports/9-bolt.md) | 7 | TBD |  |  | pending', 'report', '7'],
      // No way to read these fits every column, so they are read as a split note.
      ['Notes | Score | Status | Report', 'early |  | Applied | [cv](output/7.pdf) | 7', 'report', '7'],
      ['PDF | Notes | Status | Report | Score', ' | early | Applied | 7 | 4/5 | ✅', 'status', '7'],
    ]) {
      const header = `| # | Date | Company | Role | ${columns} |`;
      const row = `${start} ${end} |`;
      assert.equal(parse([header, row], row)[field], value, `${columns}: ${end}`);
    }
  });

  test('the status is found in its cell when a cell was typed at the end', () => {
    const header = '| # | Date | Company | Role | Score | Notes | Status | PDF | Report |';
    const row = '| 1 | 2026-12-01 | Acme | Backend Engineer | 4/5 | early | Applied | ✅ | [1](reports/1-acme.md) | ask Sam |';
    const r = parse([header, row], row);
    assert.deepEqual([r.notes, r.status, r.pdf], ['early', 'Applied', '✅']);
  });

  test('a cell that may be another one is not handed to a script that writes it', () => {
    const cells = (end, columns, header = HEADER) => splitTrackerRow(START + end, resolveColumns([header]), columns);
    // A second link: a piece of the note, or typed after the job link.
    const twoLinks = ` see|${FAQ} | ${JOB} |`;
    assert.equal(cells(twoLinks, ['url']), null);
    assert.equal(cells(twoLinks, ['notes'])[9], ' see', 'an entry goes where every reading has the note');
    assert.ok(cells(twoLinks, ['status']), 'Status is left of Notes, so it is where it was');
    // A link in the note with no job link reads like a job link with a cell after it.
    const oneLink = ` see|${FAQ} | |`;
    assert.equal(cells(oneLink, ['url']), null);
    assert.equal(cells(oneLink, ['notes'])[9], ' see');
    // A link does not tell its column, so it can't rule out either reading.
    const statusLate = '| # | Date | Company | Role | PDF | Notes | Report | Location | Status | Score |';
    const typedAtEnd = '| 1 | 2026-12-01 | Acme | Engineer | ❌ | early | [1](https://acme.test/r1) |  | Evaluated | TBD |  |';
    assert.equal(splitTrackerRow(typedAtEnd, resolveColumns([statusLate]), ['status']), null);
    // C++ may also be what the user typed in place of a job link.
    assert.equal(cells(` C|C++ | ${JOB} |`, ['notes'])[9], ' C');
    // A script that removes the row must not drop text, or miss its job link.
    assert.equal(cells(oneLink, null), null);
    assert.equal(cells(' called |  | ask Sam |', null), null);
    assert.equal(cells(` called | ${JOB} | ask Sam |`, null), null);
    const pdfLast = '| # | Date | Company | Role | Score | Status | Report | Notes | PDF |';
    const cv = START.replace(' ✅ |', '') + ' C|C++ | [cv](output/1.pdf) |';
    assert.equal(splitTrackerRow(cv, resolveColumns([pdfLast]), null), null);
    assert.ok(cells(` C|C++ | ${JOB} |`, null));
    assert.ok(cells(` called | ${JOB} |`, null));
  });

  test('without a column right of Notes every piece belongs to the note', () => {
    const header = HEADER.replace(' URL |', '');
    const row = `${START} called | ask Sam | see|${FAQ} |`;
    const colmap = resolveColumns([header, row]);
    assert.equal(parseTrackerRow(row, colmap).notes, `called | ask Sam | see | ${FAQ}`);
    assert.ok(splitTrackerRow(row, colmap, null));
  });

  test('the cells joined again are the line as it was', () => {
    for (const row of [
      '| 1 | 2026-12-01 | Acme | Backend Engineer | 4.2/5 | Applied | ✅ | — |  C|C++ |https://acme.test/jobs/1 |\r',
      '| 1 | 2026-12-01 | Acme | Backend Engineer | 4.2/5 | Applied | ✅ | — | a|b | c | https://acme.test/jobs/1',
      '| 1 | 2026-12-01 | Acme | Backend Engineer | 4.2/5 | Applied | ✅ | — | called | https://acme.test/jobs/1 | |',
    ]) {
      assert.equal(splitTrackerRow(row, resolveColumns([HEADER, row]), []).join('|'), row);
    }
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

describe('links that are never closed', () => {
  const MANY = '[x]('.repeat(4000);

  /** The links in `text`, and how many characters were read to find them. */
  const counted = (text) => {
    let reads = 0;
    const value = new Proxy(Object(text), {
      get(target, key) {
        if (typeof key === 'string' && /^\d+$/.test(key)) reads++;
        const got = Reflect.get(target, key);
        return typeof got === 'function' ? got.bind(target) : got;
      },
    });
    return { links: parseMarkdownLinks(value), reads };
  };

  test('the work grows with the cell, not with the square of the links', () => {
    const { links, reads } = counted(MANY);
    assert.deepEqual(links, []);
    // Fewer reads than characters would mean the count itself is broken.
    assert.ok(reads >= MANY.length && reads < 10 * MANY.length, `${reads} characters read in a cell of ${MANY.length}`);
  });

  test('a valid link inside a broken one is still found', () => {
    for (const [text, links] of [
      [`${MANY}[1](a.md)`, [['1', 'a.md']]],
      ['[x](broken [1](a-(b).md) and [2](c.md)', [['1', 'a-(b).md'], ['2', 'c.md']]],
      // `\\)` closes nothing, and `\\(` opens nothing.
      ['[x](a\\) [1](b.md)', [['1', 'b.md']]],
      ['[x](a\\( b.md) [1](c.md)', [['x', 'a('], ['1', 'c.md']]],
      // Closed after all: the outer link takes the inner one with it.
      ['[x](a [1](b.md))', [['x', 'a']]],
    ]) {
      assert.deepEqual(parseMarkdownLinks(text).map(({ label, target }) => [label, target]), links, text.slice(-60));
    }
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
