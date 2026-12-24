/**
 * tracker-writers-stray-pipe.test.mjs — a script writes a cell where it read it.
 *
 * `parseTrackerRow` joins a note that a typed pipe has split (`asked about
 * C|C++`), so the columns right of Notes read correctly. The scripts that write
 * one cell split the raw line again without joining, and with Notes left of the
 * other columns they wrote one place off: `set-status.mjs 7 Applied` replaced
 * the score, exited 0 and logged the change.
 *
 * Child-process tests on disposable data roots; fictional data only.
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const CODE_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
// Notes left of the cells the scripts write.
const LEFT = '| # | Date | Company | Role | Notes | Score | Status | PDF | Report |';
const SHIPPED = '| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |';
const JOB = 'https://acme.test/jobs/1';

/** Run one script on a tracker made of `header` and `rows`; returns the data rows it left. */
function run(script, args, header, rows, { files = {}, status = 0 } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'career-ops-stray-pipe-'));
  try {
    for (const dir of ['data', 'reports', 'output']) mkdirSync(join(root, dir));
    const tracker = join(root, 'data', 'applications.md');
    const separator = header.includes('\t') ? null : header.replace(/[^|]+/g, '---');
    writeFileSync(tracker, ['# Applications Tracker', '', header, ...(separator ? [separator] : []), ...rows, ''].join('\n'));
    for (const [file, text] of Object.entries(files)) writeFileSync(join(root, file), text);
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('CAREER_OPS_')));
    const r = spawnSync(process.execPath, [join(CODE_ROOT, script), ...args], {
      cwd: CODE_ROOT, env: { ...env, CAREER_OPS_ROOT: root }, encoding: 'utf-8', timeout: 30_000,
    });
    assert.equal(r.status, status, describeSpawn(r));
    const log = join(root, 'data', 'status-log.tsv');
    return {
      rows: readFileSync(tracker, 'utf-8').split('\n').filter((line) => /^\|\s*\d/.test(line)),
      log: existsSync(log) ? readFileSync(log, 'utf-8') : '',
      out: `${r.stdout}${r.stderr}`,
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe('set-status on a row whose note holds a pipe', () => {
  test('writes the Status cell, and nothing else on the line', () => {
    const { rows, log } = run('set-status.mjs', ['--row', '7', 'Applied'], LEFT,
      ['| 7 | 2026-12-01 | Acme | Engineer | C|C++ | 4/5 | Evaluated | ❌ | — |']);
    assert.deepEqual(rows, ['| 7 | 2026-12-01 | Acme | Engineer | C|C++ | 4/5 | Applied | ❌ | — |']);
    assert.match(log, /^7\t[\d-]+\tEvaluated\tApplied\t/m);
  });

  test('leaves a row that already has the status alone', () => {
    const row = '| 7 | 2026-12-01 | Acme | Engineer | C|C++ | 4/5 | Applied | ❌ | — |';
    const { rows, log } = run('set-status.mjs', ['--row', '7', 'Applied', '--expect-status', 'Evaluated'], LEFT, [row]);
    assert.deepEqual(rows, [row]);
    assert.equal(log, '');
  });

  test('is not misled by a note that ends in a status', () => {
    const { rows } = run('set-status.mjs', ['--row', '7', 'Applied', '--expect-status', 'Evaluated'], LEFT,
      ['| 7 | 2026-12-01 | Acme | Engineer | was|Evaluated | 4/5 | Evaluated | ❌ | — |']);
    assert.deepEqual(rows, ['| 7 | 2026-12-01 | Acme | Engineer | was|Evaluated | 4/5 | Applied | ❌ | — |']);
  });

  test('works on a row without a closing pipe', () => {
    const { rows } = run('set-status.mjs', ['--row', '7', 'Applied'], LEFT,
      ['| 7 | 2026-12-01 | Acme | Engineer | a|b|c | 4/5 | Evaluated | ❌ | —']);
    assert.deepEqual(rows, ['| 7 | 2026-12-01 | Acme | Engineer | a|b|c | 4/5 | Applied | ❌ | —']);
  });

  test('works on a tab-separated row with a tab in its note', () => {
    const { rows } = run('set-status.mjs', ['--row', '7', 'Applied'], LEFT,
      ['| 7\t2026-12-01\tAcme\tEngineer\ta\tb\t4/5\tEvaluated\t❌\t— |']);
    assert.deepEqual(rows, ['| 7\t2026-12-01\tAcme\tEngineer\ta\tb\t4/5\tApplied\t❌\t— |']);
  });

  test('adds a note at the end of the whole note', () => {
    const { rows } = run('set-status.mjs', ['--row', '7', 'Evaluated', '--note', 'called Ana'], SHIPPED,
      [`| 7 | 2026-12-01 | Acme | Engineer | 4/5 | Evaluated | ❌ | — | C|C++ | ${JOB} |`]);
    assert.deepEqual(rows, [`| 7 | 2026-12-01 | Acme | Engineer | 4/5 | Evaluated | ❌ | — | C|C++; called Ana | ${JOB} |`]);
  });

  test('keeps a note out of the job link when it does not know the header', () => {
    const header = '| # | Fecha | Empresa | Puesto | Puntuación | Estado | PDF | Informe | Notas | URL |';
    const { rows } = run('set-status.mjs', ['--row', '7', 'Evaluated', '--note', 'called Ana'], header,
      [`| 7 | 2026-12-01 | Acme | Engineer | 4/5 | Evaluated | ❌ | — | early note | ${JOB} |`]);
    assert.deepEqual(rows, [`| 7 | 2026-12-01 | Acme | Engineer | 4/5 | Evaluated | ❌ | — | early note; called Ana | ${JOB} |`]);
  });

  test('keeps a note out of the job link when a cell was typed after the link', () => {
    for (const end of [`${JOB} | `, `${JOB} | ask Sam`, '— | ', '— | ask Sam', ' | ask Sam']) {
      const { rows } = run('set-status.mjs', ['--row', '7', 'Evaluated', '--note', 'called Ana'], SHIPPED,
        [`| 7 | 2026-12-01 | Acme | Engineer | 4/5 | Evaluated | ❌ | — | early note | ${end} |`]);
      assert.deepEqual(rows, [`| 7 | 2026-12-01 | Acme | Engineer | 4/5 | Evaluated | ❌ | — | early note; called Ana | ${end} |`]);
    }
  });

  test('writes the status of a row with a cell after the last column', () => {
    for (const extra of ['', 'ask Sam']) {
      const { rows } = run('set-status.mjs', ['--row', '7', 'Applied'], LEFT,
        [`| 7 | 2026-12-01 | Acme | Engineer | early note | 4/5 | Evaluated | ❌ | — | ${extra} |`]);
      assert.deepEqual(rows, [`| 7 | 2026-12-01 | Acme | Engineer | early note | 4/5 | Applied | ❌ | — | ${extra} |`]);
    }
  });

  test('refuses a cell that may be another one, and writes nothing', () => {
    // Notes and a link more than the table has: a piece of the note, or a cell
    // after the job link. The status is left of both, so it can still be set.
    const row = `| 7 | 2026-12-01 | Acme | Engineer | 4/5 | Evaluated | ❌ | — | see|https://acme.test/faq | ${JOB} |`;
    const refused = run('set-status.mjs', ['--row', '7', 'Applied', '--note', 'called Ana'], SHIPPED, [row], { status: 3 });
    assert.deepEqual(refused.rows, [row]);
    assert.equal(refused.log, '');
    assert.match(refused.out, /#7 has a cell too many, and it is not clear which one/);
    const { rows } = run('set-status.mjs', ['--row', '7', 'Applied'], SHIPPED, [row]);
    assert.deepEqual(rows, [row.replace('Evaluated', 'Applied')]);
  });
});

describe('the other tracker writers on a row whose note holds a pipe', () => {
  test('normalize-statuses rewrites the status, the score and the whole note', () => {
    const { rows } = run('normalize-statuses.mjs', [], LEFT,
      ['| 7 | 2026-12-01 | Acme | Engineer | C|C++ | **4/5** | applied 2026-12-02 | ❌ | — |']);
    assert.deepEqual(rows, ['| 7 | 2026-12-01 | Acme | Engineer | applied 2026-12-02; C|C++ | 4/5 | Applied | ❌ | — |']);
  });

  test('close-stale closes the row and tags the end of the note', () => {
    const { rows } = run('close-stale.mjs', ['--today', '2026-12-20', '--confirm'], LEFT,
      ['| 7 | 2026-01-01 | Acme | Engineer | C|C++ | 4/5 | Applied | ❌ | — |']);
    assert.match(rows[0], /^\| 7 \| 2026-01-01 \| Acme \| Engineer \| C\|C\+\+; [^|]+ \| 4\/5 \| Discarded \| ❌ \| — \|$/);
  });

  test('mark-pdf-ready ticks the PDF cell', () => {
    const { rows } = run('mark-pdf-ready.mjs', ['7'], LEFT,
      ['| 7 | 2026-12-01 | Acme | Engineer | C|C++ | 4/5 | Evaluated | ❌ | [7](../reports/007-acme.md) |'],
      { files: { 'reports/007-acme.md': '# Eval\n' } });
    assert.deepEqual(rows, ['| 7 | 2026-12-01 | Acme | Engineer | C|C++ | 4/5 | Evaluated | ✅ | [7](../reports/007-acme.md) |']);
  });

  test('sync-pdf-flags ticks the PDF cell', () => {
    const { rows } = run('sync-pdf-flags.mjs', [], LEFT,
      ['| 7 | 2026-12-01 | Acme | Engineer | C|C++ | 4/5 | Evaluated | ❌ | [7](../reports/007-acme.md) |'],
      { files: {
        'reports/007-acme.md': '# Eval\n',
        'output/7-acme-cv.pdf': '%PDF-1.4\n',
        'data/pdf-index.tsv': '# report\tpdf\thtml\tformat\tdate\n7\toutput/7-acme-cv.pdf\toutput/7-acme.html\ta4\t2026-12-01\n',
      } });
    assert.deepEqual(rows, ['| 7 | 2026-12-01 | Acme | Engineer | C|C++ | 4/5 | Evaluated | ✅ | [7](../reports/007-acme.md) |']);
  });

  test('fix-report-links clears the Report cell', () => {
    const { rows } = run('fix-report-links.mjs', [], LEFT,
      ['| 7 | 2026-12-01 | Acme | Engineer | C|C++ | 4/5 | Evaluated | ❌ | [7](../reports/007-gone.md) |']);
    assert.deepEqual(rows, ['| 7 | 2026-12-01 | Acme | Engineer | C|C++ | 4/5 | Evaluated | ❌ | — |']);
  });

  test('dedup-tracker moves status, notes and job link into their own cells', () => {
    const header = '| # | Date | Company | Role | Notes | Score | Status | PDF | Report | URL |';
    const { rows } = run('dedup-tracker.mjs', [], header, [
      `| 1 | 2026-10-01 | Acme | Platform Engineer | Go|Rust | 3.9/5 | Applied | ❌ | [40](reports/040-acme.md) | ${JOB} |`,
      '| 2 | 2026-10-02 | Acme | Platform Engineer | C|C++ | 4.4/5 | Evaluated | ❌ | [40](reports/040-acme.md) | — |',
    ]);
    assert.equal(rows.length, 1, 'premise: the two rows are one application');
    assert.match(rows[0], /^\| 2 \| 2026-10-02 \| Acme \| Platform Engineer \| C \| C\+\+.*Go \| Rust.* \| 4\.4\/5 \| Applied \| ❌ \| \[40\]\(reports\/040-acme\.md\) \| https:\/\/acme\.test\/jobs\/1 \|$/);
    assert.equal(rows[0].match(/C\+\+/g).length, 1, 'the note is not doubled');
  });

  test('dedup-tracker keeps text it cannot place, in a table without Notes or with a Location', () => {
    const start = '| 1 | 2026-10-01 | Acme | Platform Engineer | 3.9/5 | Applied | ❌ | [40](reports/040-acme.md) |';
    const other = '| 2 | 2026-10-02 | Acme | Platform Engineer | 4.4/5 | Evaluated | ❌ | [40](reports/040-acme.md) |';
    for (const [header, all] of [
      [SHIPPED.replace(' Notes | URL |', ''), [`${start} ask Sam |`, other]],
      [`${SHIPPED} Location |`, [`${start} early | acme.test/jobs/1 |  | ask Sam |`, `${other} later | — | Berlin |`]],
    ]) {
      const { rows, out } = run('dedup-tracker.mjs', [], header, all);
      assert.deepEqual(rows, all);
      assert.match(out, /Not merging #1: it has a cell too many/);
    }
  });

  test('dedup-tracker still merges the other rows of a group', () => {
    const wide = '| 3 | 2026-10-02 | Acme | Platform Engineer | 4.1/5 | Evaluated | ❌ | [40](reports/040-acme.md) | third | — | ask Sam |';
    const { rows } = run('dedup-tracker.mjs', [], SHIPPED, [
      `| 1 | 2026-10-01 | Acme | Platform Engineer | 3.9/5 | Applied | ❌ | [40](reports/040-acme.md) | early | ${JOB} |`,
      '| 2 | 2026-10-02 | Acme | Platform Engineer | 4.4/5 | Evaluated | ❌ | [40](reports/040-acme.md) | later | — |',
      wide,
    ]);
    assert.deepEqual(rows.map(row => row.split('|')[1].trim()), ['2', '3']);
    assert.equal(rows[1], wide);
  });

  test('dedup-tracker keeps both rows when one has a cell too many with text in it', () => {
    const kept = '| 2 | 2026-10-02 | Acme | Platform Engineer | 4.4/5 | Evaluated | ❌ | [40](reports/040-acme.md) | early | — |';
    for (const end of [`called | ${JOB} | ask Sam`, 'called |  | ask Sam', 'called | acme.test/jobs/1 | ask Sam', 'see|https://acme.test/faq | ']) {
      const all = [`| 1 | 2026-10-01 | Acme | Platform Engineer | 3.9/5 | Applied | ❌ | [40](reports/040-acme.md) | ${end} |`, kept];
      const { rows, out } = run('dedup-tracker.mjs', [], SHIPPED, all);
      assert.deepEqual(rows, all);
      assert.match(out, /Not merging #1: it has a cell too many/);
    }
  });
});

describe('a tracker writer leaves a cell alone that may be another one', () => {
  const REPORT_LAST = '| # | Date | Company | Role | Score | Status | PDF | Notes | Report |';
  const STATUS_LAST = '| # | Date | Company | Role | Score | PDF | Report | Notes | Status |';
  const NOTICE = /has a cell too many, and it is not clear which one/;

  test('normalize-statuses', () => {
    const row = '| 7 | 2026-12-01 | Acme | Engineer | 4/5 | ❌ | — | was|**Applied** | **Evaluated** |';
    const { rows, out } = run('normalize-statuses.mjs', [], STATUS_LAST,
      [row, '| 8 | 2026-12-01 | Globex | Engineer | 4/5 | ❌ | — | early | **Applied** |']);
    assert.deepEqual(rows, [row, '| 8 | 2026-12-01 | Globex | Engineer | 4/5 | ❌ | — | early | Applied |']);
    assert.match(out, NOTICE);
  });

  test('close-stale reports the row as skipped', () => {
    const row = `| 7 | 2026-01-01 | Acme | Engineer | 4/5 | Applied | ❌ | — | see|https://acme.test/faq | ${JOB} |`;
    const { rows, log, out } = run('close-stale.mjs', ['--today', '2026-12-20', '--confirm'], SHIPPED, [row]);
    assert.deepEqual(rows, [row]);
    assert.equal(log, '');
    assert.equal(JSON.parse(out).skipped[0].reason, 'extra-cell');
  });

  test('mark-pdf-ready and sync-pdf-flags', () => {
    // `pending` is no tick, so either cell may be the PDF one.
    const header = '| # | Date | Company | Role | Score | Status | Report | Notes | PDF |';
    const row = '| 7 | 2026-12-01 | Acme | Engineer | 4/5 | Evaluated | [7](../reports/007-acme.md) | hi | pending | ask Sam |';
    const files = {
      'reports/007-acme.md': '# Eval\n',
      'output/7-acme-cv.pdf': '%PDF-1.4\n',
      'data/pdf-index.tsv': '# report\tpdf\thtml\tformat\tdate\n7\toutput/7-acme-cv.pdf\toutput/7-acme.html\ta4\t2026-12-01\n',
    };
    for (const [script, args, status] of [['mark-pdf-ready.mjs', ['7'], 3], ['sync-pdf-flags.mjs', [], 0]]) {
      const { rows, out } = run(script, args, header, [row], { files, status });
      assert.deepEqual(rows, [row], script);
      assert.match(out, NOTICE, script);
    }
  });

  test('set-status, when the row has a value it does not know', () => {
    const scoreRight = '| # | Date | Company | Role | PDF | Report | Notes | Score | Status |';
    const typed = [
      // Not a score this script knows the spelling of.
      [scoreRight, '| 7 | 2026-12-01 | Acme | Engineer | ❌ | — | early | 4 of 5 | Applied | Interview Tue with Bo |', ['Rejected']],
      // No status before `pending`, which belongs to the PDF column.
      [LEFT, '| 7 | 2026-12-01 | Acme | Engineer | early | 4/5 |  | pending Bo | — |  |', ['Rejected']],
      // A job link without https://, also with only a blank cell after it.
      [SHIPPED, '| 7 | 2026-12-01 | Acme | Engineer | 4/5 | Evaluated | ❌ | — | early | acme.test/jobs/1 |  |', ['Evaluated', '--note', 'called Ana']],
      [SHIPPED, '| 7 | 2026-12-01 | Acme | Engineer | 4/5 | Evaluated | ❌ | — | early | acme.test/jobs/1 | ask Sam |', ['Evaluated', '--note', 'called Ana']],
    ];
    for (const [header, row, args] of typed) {
      const { rows, log, out } = run('set-status.mjs', ['--row', '7', ...args], header, [row], { status: 3 });
      assert.deepEqual(rows, [row]);
      assert.equal(log, '');
      assert.match(out, NOTICE);
    }
  });

  test('but still writes a score spelled another way', () => {
    const header = '| # | Date | Company | Role | PDF | Report | Notes | Score | Status |';
    const { rows } = run('set-status.mjs', ['--row', '7', 'Applied'], header,
      ['| 7 | 2026-12-01 | Acme | Engineer | ❌ | — | C|C++ | 4,2/5 | Evaluated |']);
    assert.deepEqual(rows, ['| 7 | 2026-12-01 | Acme | Engineer | ❌ | — | C|C++ | 4,2/5 | Applied |']);
  });

  test('fix-report-links', () => {
    const row = '| 7 | 2026-12-01 | Acme | Engineer | 4/5 | Applied | ❌ | early | [7](reports/007-gone.md) | [8](reports/008-gone.md) |';
    const { rows, out } = run('fix-report-links.mjs', [], REPORT_LAST, [row]);
    assert.deepEqual(rows, [row]);
    assert.match(out, NOTICE);
  });
});
