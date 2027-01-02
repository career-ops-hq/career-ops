/**
 * tracker-writers-stray-pipe.test.mjs — a script writes a cell where it read it.
 *
 * `parseTrackerRow` joins a note that a typed pipe has split (`asked about
 * C|C++`), so the columns right of Notes read correctly. The scripts that write
 * one cell split the raw line again without joining, and with Notes left of the
 * other columns they wrote one place off: `set-status.mjs 7 Applied` replaced
 * the score, exited 0 and logged the change.
 *
 * Disposable data roots; fictional data only. All run the script as a child
 * process, except the one that hands sync-pdf-flags its own logger.
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeSpawn } from './helpers/describe-spawn.mjs';
import { planExpiredDiscards, trackerLivenessTargets } from '../liveness-core.mjs';
import { syncTrackerPdfFlags } from '../sync-pdf-flags.mjs';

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
      left: Object.keys(files).filter((file) => existsSync(join(root, file))),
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
    const { rows } = run('set-status.mjs', ['--row', '7', 'Evaluated', '--note', 'called Ana'], LEFT,
      ['| 7 | 2026-12-01 | Acme | Engineer | C|C++ | 4/5 | Evaluated | ❌ | — |']);
    assert.deepEqual(rows, ['| 7 | 2026-12-01 | Acme | Engineer | C|C++; called Ana | 4/5 | Evaluated | ❌ | — |']);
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

  test('adds a note behind the part that is certainly the note', () => {
    // The extra cell is a piece of the note, or was typed after the job link.
    for (const end of [`see|https://acme.test/faq | ${JOB}`, 'see|https://acme.test/faq | ', 'see | acme.test/jobs/1 | ask Sam',
      `see | <${JOB}> | https://acme.test/careers`, 'see | Greenhouse | https://acme.test/careers']) {
      const { rows } = run('set-status.mjs', ['--row', '7', 'Applied', '--note', 'called Ana'], SHIPPED,
        [`| 7 | 2026-12-01 | Acme | Engineer | 4/5 | Evaluated | ❌ | — | ${end} |`]);
      assert.deepEqual(rows, [`| 7 | 2026-12-01 | Acme | Engineer | 4/5 | Applied | ❌ | — | ${end.replace('see', 'see; called Ana')} |`]);
    }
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

  test('dedup-tracker keeps another opening whose job link may be in the note', () => {
    const lines = [
      `| 7 | 2026-12-01 | Acme | Engineer | 4/5 | Evaluated | ❌ | — | early | ${JOB} |  |`,
      '| 8 | 2026-12-02 | Acme | Engineer | 4.4/5 | Evaluated | ❌ | — | later | https://acme.test/jobs/2 |',
    ];
    assert.deepEqual(run('dedup-tracker.mjs', [], SHIPPED, lines).rows, lines);
  });

  test('dedup-tracker still merges a row with one link in the note and one behind it', () => {
    const { rows } = run('dedup-tracker.mjs', [], SHIPPED, [
      `| 7 | 2026-12-01 | Acme | Engineer | 4/5 | Evaluated | ❌ | — | see|https://acme.test/faq | ${JOB} |`,
      `| 8 | 2026-12-02 | Acme | Engineer | 4.4/5 | Evaluated | ❌ | — | later | ${JOB} |`,
    ]);
    assert.deepEqual(rows, [`| 8 | 2026-12-02 | Acme | Engineer | 4.4/5 | Evaluated | ❌ | — | later; see | https://acme.test/faq | ${JOB} |`]);
  });

  test('dedup-tracker merges a row whose split note loses nothing', () => {
    const { rows } = run('dedup-tracker.mjs', [], SHIPPED, [
      `| 7 | 2026-12-01 | Acme | Engineer | 4/5 | Evaluated | ❌ | — | early | ${JOB} |`,
      `| 8 | 2026-12-02 | Acme | Engineer | 4.4/5 | Evaluated | ❌ | — | C|C++ | ${JOB} |`,
    ]);
    assert.deepEqual(rows, [`| 8 | 2026-12-02 | Acme | Engineer | 4.4/5 | Evaluated | ❌ | — | C | C++; early | ${JOB} |`]);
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
    for (const end of [`called | ${JOB} | ask Sam`, 'called |  | ask Sam', 'called | acme.test/jobs/1 | ask Sam']) {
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
    const row = '| 7 | 2026-01-01 | Acme | Engineer | 4/5 | ❌ | — | was|Applied | Applied |';
    const { rows, log, out } = run('close-stale.mjs', ['--today', '2026-12-20', '--confirm'], STATUS_LAST, [row]);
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

  test('sync-pdf-flags with a logger that has no warn still names it and writes the other rows', async () => {
    const header = '| # | Date | Company | Role | Score | Status | Report | Notes | PDF |';
    const report = '[7](../reports/007-acme.md)';
    const unclear = `| 7 | 2026-12-01 | Acme | Engineer | 4/5 | Evaluated | ${report} | hi | pending | ask Sam |`;
    const typo = `| 8 | 2026-12-01 | Beta | Engineer | 4/5 | Evaluated | [8](../reports/007-acme.md) | hi | ❌ |`;
    const root = mkdtempSync(join(tmpdir(), 'career-ops-stray-pipe-'));
    // In this process, so a workspace set in the caller's shell must not win.
    const env = Object.entries(process.env).filter(([key]) => key.startsWith('CAREER_OPS_'));
    for (const [key] of env) delete process.env[key];
    try {
      for (const dir of ['data', 'reports', 'output']) mkdirSync(join(root, dir));
      const appsFile = join(root, 'data', 'applications.md');
      const pdfManifest = join(root, 'data', 'pdf-index.tsv');
      writeFileSync(appsFile, [header, header.replace(/[^|]+/g, '---'), unclear, typo, ''].join('\n'));
      writeFileSync(join(root, 'output', '7-acme-cv.pdf'), '%PDF-1.4\n');
      writeFileSync(pdfManifest, '7\toutput/7-acme-cv.pdf\toutput/7-acme.html\ta4\t2026-12-01\n');
      const errors = [];
      const logger = { log() {}, error: (message) => errors.push(message) };
      assert.equal(await syncTrackerPdfFlags({ appsFile, pdfManifest, dataRoot: root, logger }), 0);
      assert.deepEqual(readFileSync(appsFile, 'utf-8').split('\n').slice(2, 4), [unclear, typo.replace('❌', '✅')]);
      assert.equal(errors.length, 2);
      assert.match(errors[0], /#7 Acme/);
      assert.match(errors[0], NOTICE);
      assert.match(errors[1], /#8 Beta .* links report 7/);
    } finally {
      Object.assign(process.env, Object.fromEntries(env));
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('set-status, when the row has a value it does not know', () => {
    const scoreRight = '| # | Date | Company | Role | PDF | Report | Notes | Score | Status |';
    const typed = [
      // Not a score this script knows the spelling of.
      [scoreRight, '| 7 | 2026-12-01 | Acme | Engineer | ❌ | — | early | 4 of 5 | Applied | Interview Tue with Bo |', ['Rejected']],
      // No status before `pending`, which belongs to the PDF column.
      [LEFT, '| 7 | 2026-12-01 | Acme | Engineer | early | 4/5 |  | pending Bo | — |  |', ['Rejected']],
    ];
    for (const [header, row, args] of typed) {
      const { rows, log, out } = run('set-status.mjs', ['--row', '7', ...args], header, [row], { status: 3 });
      assert.deepEqual(rows, [row]);
      assert.equal(log, '');
      assert.match(out, NOTICE);
    }
  });

  test('when both cells are empty, where no reader would find the value', () => {
    const row = '| 7 | 2026-12-01 | Acme | Engineer | 4/5 | ❌ | — | early | — | |';
    assert.deepEqual(run('normalize-statuses.mjs', [], STATUS_LAST, [row]).rows, [row]);
    assert.deepEqual(run('set-status.mjs', ['--row', '7', 'Applied'], STATUS_LAST, [row], { status: 3 }).rows, [row]);
  });

  test('when one odd value makes the wrong reading look right', () => {
    const start = '| 7 | 2026-01-01 | Acme | Engineer | 4/5 | ❌ | — |';
    for (const odd of ['❌', '4/5']) {
      const typed = `${start} hi | ${odd} | ask Sam |`;
      assert.deepEqual(run('set-status.mjs', ['--row', '7', 'Rejected'], STATUS_LAST, [typed], { status: 3 }).rows, [typed]);
      const split = `${start} was|Applied | ${odd} |`;
      assert.deepEqual(run('close-stale.mjs', ['--today', '2026-12-24', '--confirm'], STATUS_LAST, [split]).rows, [split]);
      const bold = `${start} was|**Applied** | ${odd} |`;
      assert.deepEqual(run('normalize-statuses.mjs', [], STATUS_LAST, [bold]).rows, [bold]);
    }
    // The 12 is a piece of the note, and the number was typed as `7.`.
    const { out } = run('set-status.mjs', ['--row', '12', 'Rejected'], '| Notes | # | Date | Company | Role | Score | Status | PDF | Report | URL |',
      [`| room|12 | 7. | 2026-09-01 | Acme | Engineer | — | Applied | ❌ | — | ${JOB} |`], { status: 2 });
    assert.match(out, /12/);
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

// The cells right of the company or the role stand one place off then, so the score is
// in the Status cell.
describe('a pipe typed left of Notes, in the company or the role', () => {
  const NO_NOTES = '| # | Date | Company | Role | Score | Status | PDF | Report |';
  const STATUS_FIRST = '| # | Date | Company | Role | Status | Score | PDF | Report | Notes |';
  const FEW = '| # | Date | Company | Role | Score | Status | Notes |';
  const START = '| 7 | 2026-12-01 | Acme |';
  const WIDE = /#7 (?:\(line \d+\) )?has a cell too many, and it is not clear which one/;
  const NO_STATUS = /#7 has "[^"]+" where its status should be/;

  for (const [name, header, row, message] of [
    ['the company', SHIPPED, `| 7 | 2026-12-01 | Acme|Labs | Engineer | TBD | Evaluated | ❌ | — | n | ${JOB} |`, WIDE],
    ['the role', SHIPPED, `${START} Dev|Ops | 4/5 | Evaluated | ❌ | — | n | ${JOB} |`, NO_STATUS],
    ['the role, twice', SHIPPED, `${START} Dev|Ops|QA | 4/5 | Evaluated | ❌ | — | n | ${JOB} |`, WIDE],
    ['the role, in a row that is not closed', SHIPPED, `${START} Dev|Ops | TBD | Evaluated | ❌ | — | n | ${JOB}`, WIDE],
    ['the role, with no score yet', SHIPPED, `${START} Dev|Ops |  | Evaluated | ❌ | — |  |  |`, WIDE],
    ['the role, with few other values', SHIPPED, `${START} Dev|Ops | TBD | Evaluated | — | — | n | ${JOB} |`, WIDE],
    ['the role, with a score out of 10', SHIPPED, `${START} Dev|Ops | 8/10 | Evaluated | — | — | n | ${JOB} |`, NO_STATUS],
    ['the role, in a table without Notes', NO_NOTES, `${START} Dev|Ops | TBD | Evaluated | ❌ | — |`, WIDE],
    ['the role, in a table with few columns', FEW, `${START} Dev|Ops | TBD | Evaluated | n |`, WIDE],
    ['the role, with Status left of Score', STATUS_FIRST, `${START} Dev|Ops | Evaluated |  | — | 7 | n |`, WIDE],
    // As wide as the table, since another cell is missing.
    ...['4/5', '4.2', '**4/5**', '~4/5 (est.)'].map((score) => [`the role, with the job link left out and ${score}`,
      SHIPPED, `${START} Dev|Ops | ${score} | Evaluated | ❌ | — | n |`, NO_STATUS]),
  ]) {
    test(`set-status leaves the row alone: ${name}`, () => {
      const { rows, log, out } = run('set-status.mjs', ['--row', '7', 'Applied'], header, [row], { status: 3 });
      assert.deepEqual(rows, [row]);
      assert.equal(log, '');
      assert.match(out, message);
    });
  }

  for (const [name, header, row, status = 'Evaluated'] of [
    ['a split note, and a score and a PDF cell in words', SHIPPED, `${START} Engineer | TBD | Evaluated | pending | — | C|C++ | ${JOB} |`],
    ['a split note and a score out of 10', SHIPPED, `${START} Engineer | 8/10 | Evaluated | yes | 7 | C|C++ | ${JOB} |`],
    ['a split note and a status in bold with a date', SHIPPED, `${START} Engineer | 4/5 | **Interview** 2026-12-03 | ❌ | — | C|C++ | ${JOB} |`, '**Interview** 2026-12-03'],
    ['a cell typed at the end of a table without Notes', NO_NOTES, `${START} Engineer | TBD | Evaluated | ❌ | — | ask Sam |`],
    ['the usual width and a status nobody knows', SHIPPED, `${START} Engineer | 4/5 | Ghosted | ❌ | — | n | ${JOB} |`, 'Ghosted'],
  ]) {
    test(`set-status still writes a row with ${name}`, () => {
      const { rows } = run('set-status.mjs', ['--row', '7', 'Applied'], header, [row]);
      assert.deepEqual(rows, [row.replace(status, 'Applied')]);
    });
  }

  test('normalize-statuses does not discard the job for a score that is not there', () => {
    for (const score of ['—', '', 'DUP']) {
      const row = `${START} Dev|Ops | ${score} | Applied | ❌ | — | n | ${JOB} |`;
      const { rows, out } = run('normalize-statuses.mjs', [], SHIPPED, [row]);
      assert.deepEqual(rows, [row]);
      assert.match(out, WIDE);
    }
  });

  test('dedup-tracker keeps both rows, also when the job link is left out', () => {
    const report = '[40](reports/040-acme.md)';
    for (const end of ['|  |  |', '| sent CV |']) {
      const all = [
        `| 1 | 2026-10-01 | Acme | Platform Engineer|Core | 3.9/5 | Applied | ❌ | ${report} ${end}`,
        `| 2 | 2026-10-02 | Acme | Platform Engineer | 4.4/5 | Evaluated | ❌ | ${report} | early |  |`,
      ];
      const { rows, out } = run('dedup-tracker.mjs', [], SHIPPED, all);
      assert.deepEqual(rows, all);
      assert.match(out, /Not merging #1: it has a cell too many/);
    }
  });
});

// A link inside a split note with the last cell left blank looks like a link in
// its own cell with a blank typed after it. Taking it for the row's own link acted
// on another application, so the row is read as a split note.
describe('a link that may be a piece of the note is not the link of the row', () => {
  const REPORT_LAST = '| # | Date | Company | Role | Score | Status | PDF | Notes | Report |';
  const UNCLEAR = '| 7 | 2026-12-01 | Acme | Engineer | 4/5 | Evaluated | ❌ | like | [9](../reports/009-bolt.md) |  |';
  const OWNER = '| 9 | 2026-12-01 | Bolt | Engineer | 4/5 | Evaluated | ❌ | x | [9](../reports/009-bolt.md) |';
  const files = {
    'reports/009-bolt.md': '# Bolt\n',
    'output/9-bolt-cv.pdf': '%PDF-1.4\n',
    'output/9-bolt.html': '<p>Bolt',
    'data/pdf-index.tsv': '# report\tpdf\thtml\tformat\tdate\n9\toutput/9-bolt-cv.pdf\toutput/9-bolt.html\ta4\t2026-12-01\n',
  };
  const DATED = '| 7 | 2026-09-01 | Acme | Engineer | 4/5 | Applied | ❌ | — | see | https://acme.test/faq | Applied 2026-12-20 |  |';

  test('close-stale keeps an application with a recent date in its note', () => {
    const rows = [DATED,
      '| 8 | 2026-09-01 | Bolt | Engineer | 4/5 | Applied | ❌ | — | see | https://acme.test/faq Applied 2026-12-20 |  |',
      `| 9 | 2026-09-01 | Cog | Engineer | 4/5 | Applied | ❌ | — | early | ${JOB} |  |`];
    const r = run('close-stale.mjs', ['--confirm', '--today', '2026-12-24'], SHIPPED, rows);
    assert.deepEqual(r.rows.slice(0, 2), rows.slice(0, 2));
    assert.match(r.rows[2], /\| Discarded \| ❌ \| — \| early; no response [^|]+ \| https:/, 'a stale one is still closed');
  });

  test('followup-seed counts from the date in the note', () => {
    const { out } = run('followup-seed.mjs', ['7'], SHIPPED, [DATED]);
    assert.match(out, /applied 2026-12-20/);
  });

  test('sync-pdf-flags and mark-pdf-ready tick only the row the report belongs to', () => {
    for (const [script, args] of [['sync-pdf-flags.mjs', []], ['mark-pdf-ready.mjs', ['9']]]) {
      const { rows } = run(script, args, REPORT_LAST, [UNCLEAR, OWNER], { files });
      assert.deepEqual(rows, [UNCLEAR, OWNER.replace('❌', '✅')], script);
    }
  });

  test('outcome records the result and keeps the CV of the other application', () => {
    const { rows, left } = run('outcome.mjs', ['7', 'rejected', '--clean-output'], REPORT_LAST, [UNCLEAR, OWNER], { files });
    assert.match(rows[0], /\| Rejected \| ❌ \| like; [^|]+ \| \[9\]/);
    assert.equal(rows[1], OWNER);
    assert.deepEqual(left, Object.keys(files));
  });

  test('a liveness sweep does not discard the row for a dead link in its note', () => {
    for (const url of ['', 'not available']) {
      const tracker = [SHIPPED, SHIPPED.replace(/[^|]+/g, '---'),
        `| 7 | 2026-12-01 | Acme | Engineer | 4/5 | Evaluated | ❌ | — | same team as | https://globex.test/jobs/1 | ${url} |`].join('\n');
      assert.deepEqual(trackerLivenessTargets(tracker).targets, [], url);
      assert.deepEqual(planExpiredDiscards(tracker, new Set(['https://globex.test/jobs/1']), {}), [], url);
    }
  });

  test('nor when two other cells of the row look wrong', () => {
    const start = '| 7 | 2026-12-01 | Acme | Engineer | 4/5 | Evaluated |';
    for (const [columns, end] of [
      ['Notes | URL | PDF | Report', 'see | https://acme.test/faq |  | [cv](output/7.pdf) | draft'],
      ['Notes | URL | PDF', 'see | https://acme.test/faq | ❌ | pending'],
      ['Notes | URL | Location | PDF', 'see | https://acme.test/faq | not available |  | yes'],
      ['Notes | Report | URL', 'see | [9](reports/009-bolt.md) | https://acme.test/faq | not available'],
      ['Notes | URL | PDF | Report', 'see | also | https://acme.test/faq | ❌ | [7](../reports/007-acme.md) | draft'],
      // The link is in its own cell here: a CV or a report kept online is not the job link.
      ...['[cv](https://acme.test/faq)', 'https://acme.test/faq'].flatMap((link) => [
        ['Notes | PDF | URL', `sent CV | ✅ | ${link} | acme.test/jobs/1`],
        ['Notes | Report | URL', `early |  | ${link} | not available`],
      ]),
    ]) {
      const header = `| # | Date | Company | Role | Score | Status | ${columns} |`;
      const tracker = [header, header.replace(/[^|]+/g, '---'), `${start} ${end} |`].join('\n');
      assert.deepEqual(trackerLivenessTargets(tracker).targets, [], columns);
      assert.deepEqual(planExpiredDiscards(tracker, new Set(['https://acme.test/faq']), {}), [], columns);
    }
  });

  test('close-stale does not close a row for a status in its note', () => {
    const header = '| # | Date | Company | Role | PDF | Notes | Status | Location | Report | Score |';
    const row = '| 7 | 2026-01-01 | Acme | Engineer | ❌ | Bolt was|Applied | Interview |  | 7 | TBD |';
    assert.deepEqual(run('close-stale.mjs', ['--confirm'], header, [row]).rows, [row]);
  });

  test('fix-report-links does not take the link of another cell for a dead report link', () => {
    const start = '| 7 | 2026-12-01 | Acme | Engineer | 4/5 | Applied |';
    for (const [columns, end] of [
      ['Notes | PDF | Report', 'early |  | [cv](../output/7.pdf) | 7'],
      ['Notes | PDF | Report', 'sent CV | ✅ | [cv](../output/7.pdf) | TBD'],
      ['PDF | Notes | URL | Report', '❌ | early |  | [careers](acme.test/jobs/1) | TBD'],
      // An empty cell typed at the end: the report and the CV are where they belong.
      ['Notes | Report | PDF', 'early | [report](../reports/acme.md) | [cv](../output/7.pdf) | '],
      ['Notes | Report | PDF', 'early | [7](https://acme.test/r7) | [cv](https://acme.test/cv.pdf) | '],
    ]) {
      const row = `${start} ${end} |`;
      const { rows } = run('fix-report-links.mjs', [], `| # | Date | Company | Role | Score | Status | ${columns} |`, [row]);
      assert.deepEqual(rows, [row]);
    }
  });

  test('nor when the cell of the link holds something else', () => {
    // The report of #9 is linked in the note of #7, whose own Report cell is no link.
    for (const odd of ['❌', 'TBD', 'reports/acme.md']) {
      const row = `| 7 | 2026-12-01 | Acme | Data Engineer | 4/5 | Applied | ❌ | like|[9](../reports/009-bolt.md) | ${odd} |`;
      const other = '| 9 | 2026-12-01 | Acme | Platform Engineer | 4.5/5 | Evaluated | ✅ | x | [9](../reports/009-bolt.md) |';
      for (const [script, args] of [['dedup-tracker.mjs', []], ['sync-pdf-flags.mjs', []], ['fix-report-links.mjs', []]]) {
        // Without its report file the link is dead, which is what fix-report-links looks for.
        const { rows } = run(script, args, REPORT_LAST, [row, other], { files: script === 'fix-report-links.mjs' ? {} : files });
        assert.equal(rows[0], row, `${script}: ${odd}`);
      }
      const { left } = run('outcome.mjs', ['7', 'rejected', '--clean-output'], REPORT_LAST, [row, other], { files });
      assert.deepEqual(left, Object.keys(files), odd);
    }
  });

  test('two PDF flags in a row: neither is replaced', () => {
    const header = '| # | Date | Company | Role | Score | Status | Report | Notes | PDF |';
    const row = '| 9 | 2026-12-01 | Bolt | Engineer | 4/5 | Evaluated | [9](../reports/009-bolt.md) | hi | ✅ | ❌ |';
    assert.deepEqual(run('mark-pdf-ready.mjs', ['9'], header, [row], { files, status: 3 }).rows, [row]);
    assert.deepEqual(run('sync-pdf-flags.mjs', [], header, [row], { files }).rows, [row]);
  });
});
