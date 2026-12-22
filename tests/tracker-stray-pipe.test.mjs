/**
 * tracker-stray-pipe.test.mjs — a pipe typed into a Notes cell stays in Notes.
 *
 * The tracker is a markdown table the user edits by hand, and Notes is the
 * free-text column they type into. A `|` in that cell splits it into extra
 * cells, so every column to its right moves one place: the URL lands in Notes,
 * the note's tail lands in URL. sync counted that as clean ("No corruption
 * detected") and indexed the shifted row, so `query` and `history` served data
 * from the wrong columns while the file itself was still the user's.
 *
 * The parser already folds a stray pipe back into Notes, but only when Notes is
 * the LAST column (the legacy headerless layout). The shipped layout puts URL
 * after Notes, where the fold never ran.
 *
 * The fold joins the pieces with ' | ', which is how the legacy notes-last
 * layout has always rebuilt them; the point of these cases is that the text
 * survives and the columns after Notes keep their own values.
 *
 * Every case provisions a throwaway tracker and asserts the note keeps its
 * text, the columns after it keep their own values, and sync reports the row
 * instead of calling the file clean.
 */

import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runTracker } from '../tracker.mjs';
import { canonicalizeTrackerPath } from '../path-resolver.mjs';

let dir;

before(() => {
  dir = mkdtempSync(join(tmpdir(), 'career-ops-stray-pipe-'));
});

after(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** A tracker file plus the db path beside it, in the given layout. */
function sandbox(name, header, row) {
  const root = join(dir, name);
  mkdirSync(root, { recursive: true });
  const tracker = join(root, 'applications.md');
  writeFileSync(tracker, [header, row, ''].join('\n'));
  return { tracker, db: join(root, 'applications.db') };
}

async function sync(sb) {
  let stdout = '';
  let stderr = '';
  const code = await runTracker('sync', [], {
    mdPath: canonicalizeTrackerPath(sb.tracker),
    dbPath: sb.db,
    stdout: { write: (s) => { stdout += s; } },
    stderr: { write: (s) => { stderr += s; } },
  });
  return { code, stdout, stderr };
}

async function queryCsv(sb) {
  let stdout = '';
  const code = await runTracker('query', ['--csv'], {
    mdPath: canonicalizeTrackerPath(sb.tracker),
    dbPath: sb.db,
    stdout: { write: (s) => { stdout += s; } },
    stderr: { write: () => {} },
  });
  assert.equal(code, 0, 'query --csv should succeed');
  const [head, ...rows] = stdout.trim().split('\n');
  const cols = head.split(',');
  return rows.map((line) => {
    // Notes is the only free-text column here, so a comma inside it is not
    // quoted by the csv writer; split from the left and keep the tail whole.
    const cells = line.split(',');
    return Object.fromEntries(cols.map((c, i) => [c, i === cols.length - 1
      ? cells.slice(i).join(',')
      : cells[i]]));
  });
}

const HEADER = '| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |';
const SEPARATOR = '|---|---|---|---|---|---|---|---|---|---|';

describe('a stray pipe in a Notes cell', () => {
  test('stays in Notes in the shipped layout, and the URL keeps its own column', async () => {
    const sb = sandbox(
      'shipped',
      [HEADER, SEPARATOR].join('\n'),
      '| 1 | 2026-12-01 | Acme | Backend Engineer | 4.2/5 | Applied | ✅ | [1](reports/1-acme.md) | asked about C|C++ | https://acme.test/jobs/1 |',
    );
    const { stderr } = await sync(sb);
    const [row] = await queryCsv(sb);
    assert.equal(row.notes, 'asked about C | C++', 'the whole note survives, pipe included');
    assert.equal(row.report, 'reports/1-acme.md', 'the report link stays in its column');
    assert.match(stderr, /stray pipe/i, 'sync names the row instead of reporting a clean file');
  });

  test('stays in Notes when the layout carries columns after URL', async () => {
    const sb = sandbox(
      'wide',
      [
        '| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL | Via | Location |',
        '|---|---|---|---|---|---|---|---|---|---|---|---|',
      ].join('\n'),
      '| 1 | 2026-12-01 | Acme | Backend Engineer | 4.2/5 | Applied | ✅ | [1](reports/1-acme.md) | asked about C|C++ | https://acme.test/jobs/1 | LinkedIn | Berlin, DE |',
    );
    const { stderr } = await sync(sb);
    const [row] = await queryCsv(sb);
    assert.equal(row.notes, 'asked about C | C++', 'the whole note survives, pipe included');
    assert.equal(row.report, 'reports/1-acme.md', 'the report link stays in its column');
    assert.match(stderr, /stray pipe/i, 'sync names the row instead of reporting a clean file');
  });

  test('two pipes in the same note are both kept', async () => {
    const sb = sandbox(
      'two-pipes',
      [HEADER, SEPARATOR].join('\n'),
      '| 1 | 2026-12-01 | Acme | Backend Engineer | 4.2/5 | Applied | ✅ | [1](reports/1-acme.md) | remote|hybrid|onsite | https://acme.test/jobs/1 |',
    );
    await sync(sb);
    const [row] = await queryCsv(sb);
    assert.equal(row.notes, 'remote | hybrid | onsite');
  });

  test('an unclosed row (no trailing pipe) folds the same way', async () => {
    // A hand-edited row need not end with a pipe; the fold counts the trailing
    // empty part a closed row carries, so an unclosed row must be given it.
    const sb = sandbox(
      'unclosed',
      [HEADER, SEPARATOR].join('\n'),
      '| 1 | 2026-12-01 | Acme | Backend Engineer | 4.2/5 | Applied | ✅ | [1](reports/1-acme.md) | asked about C|C++ | https://acme.test/jobs/1',
    );
    const { stderr } = await sync(sb);
    const [row] = await queryCsv(sb);
    assert.equal(row.notes, 'asked about C | C++', 'the note survives on an unclosed row too');
    assert.equal(row.report, 'reports/1-acme.md', 'the report link keeps its column');
    assert.match(stderr, /stray pipe/i, 'sync names the row');
  });

  test('an unclosed row with no stray pipe is left alone', async () => {
    const sb = sandbox(
      'unclosed-clean',
      [HEADER, SEPARATOR].join('\n'),
      '| 1 | 2026-12-01 | Acme | Backend Engineer | 4.2/5 | Applied | ✅ | [1](reports/1-acme.md) | asked about C++ | https://acme.test/jobs/1',
    );
    const { stderr } = await sync(sb);
    const [row] = await queryCsv(sb);
    assert.equal(row.notes, 'asked about C++');
    assert.equal(row.report, 'reports/1-acme.md');
    assert.doesNotMatch(stderr, /stray pipe/i);
    assert.match(stderr, /No corruption detected/i, 'a clean file is called clean, not merely not-stray');
  });

  test('a layout with no Notes column reports the row instead of calling it clean', async () => {
    // Nothing can be folded when the header has no free-text column, so the row
    // must reach the diagnostics: every column after the pipe is shifted, and
    // silence is what made this defect invisible in the first place.
    const sb = sandbox(
      'no-notes',
      ['| # | Date | Company | Role | Score | Status | PDF | Report | URL |', '|---|---|---|---|---|---|---|---|---|'].join('\n'),
      '| 1 | 2026-12-01 | Acme | Backend Engineer | 4.2/5 | Applied | ✅ | [1](reports/1-acme.md) | https://acme.test/a|b |',
    );
    const { stderr } = await sync(sb);
    assert.match(stderr, /more cells than the header/i, 'sync reports the shifted row');
    assert.doesNotMatch(stderr, /No corruption detected/i, 'the file is not called clean');
  });

  test('a row with no stray pipe is still reported clean', async () => {
    const sb = sandbox(
      'clean',
      [HEADER, SEPARATOR].join('\n'),
      '| 1 | 2026-12-01 | Acme | Backend Engineer | 4.2/5 | Applied | ✅ | [1](reports/1-acme.md) | asked about C++ | https://acme.test/jobs/1 |',
    );
    const { stderr } = await sync(sb);
    const [row] = await queryCsv(sb);
    assert.equal(row.notes, 'asked about C++');
    assert.doesNotMatch(stderr, /stray pipe/i, 'a clean row is not reported as a stray pipe');
    assert.doesNotMatch(stderr, /more cells than the header/i, 'a clean row is not reported as ragged');
    assert.match(stderr, /No corruption detected/i, 'the clean file is reported clean');
    assert.doesNotMatch(stderr, /Corruption detected in/i, 'and not as corrupt');
  });
});
