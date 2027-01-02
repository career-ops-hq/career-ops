// tests/attach-pdf.test.mjs — attach-pdf.mjs adds a PDF made outside career-ops
// to its tracker row, and find.mjs then lists it.
//
// Run:  node --test tests/attach-pdf.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { attachedName, indexKeyFor, rowsMissingCv } from '../attach-pdf.mjs';
import { findMatches, parsePdfIndex, parseTrackerRows } from '../find.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SCRIPT = join(ROOT, 'attach-pdf.mjs');

const TRACKER = [
  '# Applications Tracker', '',
  '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
  '|---|------|---------|------|-------|--------|-----|--------|-------|',
  '| 1 | 2026-06-01 | Northwind Grocers | Data Analyst | 4.2/5 | Applied | ✅ | [1](../reports/001-northwind-grocers-2026-06-01.md) | |',
  '| 2 | 2026-05-12 | Larkspur Analytics | Analytics Engineer | N/A | Applied | ❌ | — | imported |',
  '',
].join('\n');

function makeRoot() {
  const root = mkdtempSync(join(tmpdir(), 'attach-pdf-test-'));
  for (const dir of ['data', 'reports', 'output', 'config']) mkdirSync(join(root, dir), { recursive: true });
  writeFileSync(join(root, 'data', 'applications.md'), TRACKER);
  writeFileSync(join(root, 'reports', '001-northwind-grocers-2026-06-01.md'), '# r\n');
  writeFileSync(join(root, 'config', 'profile.yml'), 'candidate:\n  full_name: Jane Doe\n');
  const pdf = join(root, 'old-cv.pdf');
  writeFileSync(pdf, '%PDF-1.4\n% fictional test file\n');
  return { root, pdf, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function run(root, args, extraEnv = {}) {
  const env = { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_TRACKER: '', CAREER_OPS_DATA_DIR: '' };
  delete env.CAREER_OPS_PDF_INDEX;
  delete env.CAREER_OPS_REPORTS_DIR;
  delete env.CAREER_OPS_PROFILE;
  Object.assign(env, extraEnv);
  return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf-8', env, timeout: 60_000 });
}

const index = (root) => readFileSync(join(root, 'data', 'pdf-index.tsv'), 'utf-8');

test('a row with no report gets its PDF under tracker:<#>, and find.mjs lists it', () => {
  const fx = makeRoot();
  try {
    const done = run(fx.root, ['2', fx.pdf]);
    assert.equal(done.status, 0, done.stderr);
    const name = 'larkspur-analytics-cv-jane-doe-2026-05-12.pdf';
    assert.ok(existsSync(join(fx.root, 'output', name)));
    assert.match(index(fx.root), new RegExp(`^tracker:2\\toutput/${name}\\t\\t\\t2026-05-12\\tcv$`, 'm'));
    const rows = parseTrackerRows(readFileSync(join(fx.root, 'data', 'applications.md'), 'utf-8'));
    const [hit] = findMatches(rows, 'Larkspur', parsePdfIndex(index(fx.root)));
    assert.equal(hit.pdfPath, `output/${name}`);
  } finally {
    fx.cleanup();
  }
});

test('a row with a report is indexed under its report and named by the standard', () => {
  const fx = makeRoot();
  try {
    const done = run(fx.root, ['1', fx.pdf, '--date=2026-06-03']);
    assert.equal(done.status, 0, done.stderr);
    const name = '001-northwind-grocers-cv-jane-doe-2026-06-03.pdf';
    assert.ok(existsSync(join(fx.root, 'output', name)));
    assert.match(index(fx.root), new RegExp(`^1\\toutput/${name}\\t`, 'm'));
  } finally {
    fx.cleanup();
  }
});

test('the file name carries the person CAREER_OPS_PROFILE names, not the one in the data root', () => {
  const fx = makeRoot();
  try {
    const profile = join(fx.root, 'partner-profile.yml');
    writeFileSync(profile, 'candidate:\n  full_name: Sam Partner\n');
    const env = { CAREER_OPS_PROFILE: profile };
    const withReport = run(fx.root, ['1', fx.pdf], env);
    assert.equal(withReport.status, 0, withReport.stderr);
    const noReport = run(fx.root, ['2', fx.pdf], env);
    assert.equal(noReport.status, 0, noReport.stderr);
    const names = [
      '001-northwind-grocers-cv-sam-partner-2026-06-01.pdf',
      'larkspur-analytics-cv-sam-partner-2026-05-12.pdf',
    ];
    assert.deepEqual(readdirSync(join(fx.root, 'output')).sort(), names);
    const pdfs = parsePdfIndex(index(fx.root));
    assert.equal(pdfs.get('1'), `output/${names[0]}`);
    assert.equal(pdfs.get('tracker:2'), `output/${names[1]}`);
  } finally {
    fx.cleanup();
  }
});

test('a CAREER_OPS_PROFILE that names no file leaves the name out, and a blank one counts as unset', () => {
  const fx = makeRoot();
  try {
    const gone = run(fx.root, ['2', fx.pdf, '--dry-run'], { CAREER_OPS_PROFILE: join(fx.root, 'no-such-profile.yml') });
    assert.equal(gone.status, 0, gone.stderr);
    assert.match(gone.stdout, /output\/larkspur-analytics-cv-2026-05-12\.pdf /);
    const blank = run(fx.root, ['2', fx.pdf, '--dry-run'], { CAREER_OPS_PROFILE: '  ' });
    assert.equal(blank.status, 0, blank.stderr);
    assert.match(blank.stdout, /output\/larkspur-analytics-cv-jane-doe-2026-05-12\.pdf /);
  } finally {
    fx.cleanup();
  }
});

test('the PDF header comment is kept, and attaching again supersedes the same slot', () => {
  const fx = makeRoot();
  try {
    assert.equal(run(fx.root, ['2', fx.pdf]).status, 0);
    assert.equal(run(fx.root, ['2', fx.pdf, '--date=2026-05-20']).status, 0);
    const text = index(fx.root);
    assert.ok(text.startsWith('# report\tpdf\thtml\tformat\tdate\tkind'));
    assert.equal(text.split('\n').filter((l) => l.startsWith('tracker:2\t')).length, 1);
    assert.match(text, /^tracker:2\toutput\/larkspur-analytics-cv-jane-doe-2026-05-20\.pdf\t/m);
  } finally {
    fx.cleanup();
  }
});

test('a cover letter and a CV for the same row coexist', () => {
  const fx = makeRoot();
  try {
    assert.equal(run(fx.root, ['2', fx.pdf]).status, 0);
    assert.equal(run(fx.root, ['2', fx.pdf, '--kind=cover']).status, 0);
    const text = index(fx.root);
    assert.match(text, /^tracker:2\t.*\tcv$/m);
    assert.match(text, /^tracker:2\t.*\tcover$/m);
    assert.equal(parsePdfIndex(text).get('tracker:2'), 'output/larkspur-analytics-cv-jane-doe-2026-05-12.pdf');
  } finally {
    fx.cleanup();
  }
});

test('it refuses to overwrite, a non-PDF, an unknown row, and a bad --kind', () => {
  const fx = makeRoot();
  try {
    assert.equal(run(fx.root, ['2', fx.pdf]).status, 0);
    const again = run(fx.root, ['2', fx.pdf]);
    assert.equal(again.status, 1);
    assert.match(again.stderr, /already exists/);

    const txt = join(fx.root, 'notes.pdf');
    writeFileSync(txt, 'not a pdf');
    assert.equal(run(fx.root, ['1', txt]).status, 1);
    assert.equal(run(fx.root, ['9', fx.pdf]).status, 1);
    assert.equal(run(fx.root, ['1', fx.pdf, '--kind=letter']).status, 2);
    assert.equal(readdirSync(join(fx.root, 'output')).length, 1);
  } finally {
    fx.cleanup();
  }
});

test('a directory is refused as not a PDF, not crashed on with EISDIR', () => {
  const fx = makeRoot();
  try {
    const dir = join(fx.root, 'cv-folder');
    mkdirSync(dir);
    const res = run(fx.root, ['1', dir]);
    assert.equal(res.status, 1, res.stderr);
    assert.match(res.stderr, /is not a PDF/);
    assert.doesNotMatch(res.stderr, /EISDIR/);
  } finally {
    fx.cleanup();
  }
});

test('an empty --date= is refused, not replaced by the row date', () => {
  const fx = makeRoot();
  try {
    const res = run(fx.root, ['2', fx.pdf, '--date=', '--dry-run']);
    assert.equal(res.status, 2);
    assert.match(res.stderr, /--date must be a real YYYY-MM-DD date/);
    assert.doesNotMatch(res.stdout, /Would copy/);
  } finally {
    fx.cleanup();
  }
});

test('two roles at one company on one day get two files, and attaching again still refuses', () => {
  const fx = makeRoot();
  try {
    writeFileSync(join(fx.root, 'data', 'applications.md'), TRACKER.replace(
      '| imported |\n',
      '| imported |\n| 3 | 2026-05-12 | Larkspur Analytics | Data Engineer | N/A | Applied | ❌ | — | imported |\n',
    ));
    const second = join(fx.root, 'second-cv.pdf');
    writeFileSync(second, '%PDF-1.4\n% another fictional test file\n');
    assert.equal(run(fx.root, ['2', fx.pdf]).status, 0);
    const res = run(fx.root, ['3', second]);
    assert.equal(res.status, 0, res.stderr);
    assert.deepEqual(readdirSync(join(fx.root, 'output')).sort(), [
      'larkspur-analytics-cv-jane-doe-2026-05-12.pdf',
      'larkspur-analytics-data-engineer-cv-jane-doe-2026-05-12.pdf',
    ]);
    const map = parsePdfIndex(index(fx.root));
    assert.equal(map.get('tracker:2'), 'output/larkspur-analytics-cv-jane-doe-2026-05-12.pdf');
    assert.equal(map.get('tracker:3'), 'output/larkspur-analytics-data-engineer-cv-jane-doe-2026-05-12.pdf');
    assert.equal(readFileSync(join(fx.root, 'output', 'larkspur-analytics-data-engineer-cv-jane-doe-2026-05-12.pdf'), 'utf-8'),
      readFileSync(second, 'utf-8'));

    const again = run(fx.root, ['2', fx.pdf]);
    assert.equal(again.status, 1);
    assert.match(again.stderr, /already exists/);
    assert.doesNotMatch(again.stderr, /--date/);
    const third = run(fx.root, ['3', second]);
    assert.equal(third.status, 1);
    assert.match(third.stderr, /already exists/);
    assert.equal(readdirSync(join(fx.root, 'output')).length, 2);
  } finally {
    fx.cleanup();
  }
});

test('--dry-run writes nothing', () => {
  const fx = makeRoot();
  try {
    const done = run(fx.root, ['2', fx.pdf, '--dry-run']);
    assert.equal(done.status, 0, done.stderr);
    assert.match(done.stdout, /Would copy/);
    assert.equal(readdirSync(join(fx.root, 'output')).length, 0);
    assert.equal(existsSync(join(fx.root, 'data', 'pdf-index.tsv')), false);
  } finally {
    fx.cleanup();
  }
});

test('--missing lists the rows with no CV', () => {
  const fx = makeRoot();
  try {
    const before = run(fx.root, ['--missing']);
    assert.equal(before.status, 0, before.stderr);
    assert.match(before.stdout, /#1 /);
    assert.match(before.stdout, /#2 /);
    assert.equal(run(fx.root, ['2', fx.pdf]).status, 0);
    const after = run(fx.root, ['--missing']);
    assert.doesNotMatch(after.stdout, /#2 /);
  } finally {
    fx.cleanup();
  }
});

test('helpers: index key, names, missing rows', () => {
  assert.equal(indexKeyFor({ trackerNum: 7, reportNum: null }), 'tracker:7');
  assert.equal(indexKeyFor({ trackerNum: 7, reportNum: '12' }), '12');
  const row = { trackerNum: 7, company: 'Café Ölund', reportNum: null };
  assert.equal(attachedName(row, { kind: 'cv', date: '2026-01-02', candidate: '', reportsDir: '/nonexistent' }), 'cafe-olund-cv-2026-01-02.pdf');
  const rows = [{ trackerNum: 1, reportNum: '1' }, { trackerNum: 2, reportNum: null }];
  assert.deepEqual(rowsMissingCv(rows, new Map([['tracker:2', 'x']])).map((r) => r.trackerNum), [1]);
  // A row that gained a report after its CV was attached is not missing (find.mjs reads both keys).
  assert.deepEqual(rowsMissingCv([{ trackerNum: 2, reportNum: '12' }], new Map([['tracker:2', 'x']])), []);
});

test('an index that cannot be written leaves no copy behind', () => {
  const fx = makeRoot();
  try {
    mkdirSync(join(fx.root, 'data', 'pdf-index.tsv'));
    const done = run(fx.root, ['2', fx.pdf]);
    assert.equal(done.status, 1, done.stdout);
    assert.match(done.stderr, /Nothing was attached/);
    assert.deepEqual(readdirSync(join(fx.root, 'output')), []);
  } finally {
    fx.cleanup();
  }
});

test('--missing counts only a CV that is still on disk', () => {
  // data/pdf-index.tsv records that a PDF was generated, not that it is still
  // there (#4777). sync-pdf-flags and merge-tracker decide presence from the
  // file, and --missing is the command a user walks an import with, so it has
  // to decide it the same way: after output/ is cleared, every row needs a CV.
  const fx = makeRoot();
  const indexed = '001-northwind-grocers-cv-jane-doe-2026-06-01.pdf';
  try {
    writeFileSync(join(fx.root, 'data', 'pdf-index.tsv'), [
      '# report\tpdf\thtml\tformat\tdate\tkind',
      `1\toutput/${indexed}\t\t\t2026-06-01\tcv`,
      '',
    ].join('\n'));

    const gone = run(fx.root, ['--missing']);
    assert.equal(gone.status, 0, gone.stderr);
    assert.match(gone.stdout, /#1 /, 'a row whose indexed PDF is gone still needs one');
    assert.match(gone.stdout, /#2 /);

    writeFileSync(join(fx.root, 'output', indexed), '%PDF-1.4\n');
    const present = run(fx.root, ['--missing']);
    assert.equal(present.status, 0, present.stderr);
    assert.doesNotMatch(present.stdout, /#1 /, 'the row with a CV on disk is not missing');
    assert.match(present.stdout, /#2 /);
  } finally {
    fx.cleanup();
  }
});

test('--missing warns about an indexed path outside the workspace, and lists the row', () => {
  const fx = makeRoot();
  try {
    writeFileSync(join(fx.root, 'data', 'pdf-index.tsv'), [
      '# report\tpdf\thtml\tformat\tdate\tkind',
      '1\t../elsewhere/001-northwind-grocers-cv.pdf\t\t\t2026-06-01\tcv',
      '',
    ].join('\n'));

    const done = run(fx.root, ['--missing']);
    assert.equal(done.status, 0, done.stderr);
    assert.match(done.stderr, /outside the workspace/);
    assert.match(done.stdout, /#1 /);
  } finally {
    fx.cleanup();
  }
});
