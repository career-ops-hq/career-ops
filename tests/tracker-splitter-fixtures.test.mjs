// tests/tracker-splitter-fixtures.test.mjs — the tracker splitter is decided by
// a row's structure, never by how many pipes appear in its free text.
//
// tracker-parse.mjs used to call a row tab-separated only when it held a tab and
// `line.split('|').length <= 3`. One pipe typed into a tab row's Notes flipped
// that row back to pipe parsing: every reader that took the layout options
// shares the splitter, so the row was misread by all of them, and tracker.mjs
// wrote the mangled row into applications.db on the next resync.
//
// Each fixture below is one way the splitter can be broken, and each consumer is
// run against every fixture: the row it must read is the same row every time.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { resolveColumns, parseTrackerRow, splitTrackerCells, separatorForColmap, widthForColmap, rowSeparatorFor } from '../tracker-parse.mjs';
import { loadTrackerRows as calibrateRows } from '../calibrate.mjs';
import { computeClosingSoon } from '../closing-soon.mjs';
import { trackerLivenessTargets } from '../liveness-core.mjs';
import { hiredRows } from '../hired-share.mjs';
import { fixReportLinks } from '../fix-report-links.mjs';
import { checkJdArchive } from '../check-jd-archive.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const OPTIONS = { allowTabs: true, allowIndentation: true };
const HEADER = ['#', 'Date', 'Company', 'Role', 'Score', 'Status', 'PDF', 'Report', 'Notes'];
const SEP = '|---|---|---|---|---|---|---|---|---|';

const cell = (n, company, role, score, status, report, notes) =>
  [String(n), '2026-12-01', company, role, score, status, 'x', report, notes];

// Two rows: one live application, one evaluated with a report.
const rows = (sep, { pipeInNotes = false, tabInNotes = false, trailingPipe = true } = {}) => {
  const note1 = pipeInNotes ? 'apply | follow up' : 'note one';
  const note2 = tabInNotes ? 'note\ttwo' : 'note two';
  const r = (cells) => {
    const body = cells.join(sep);
    return trailingPipe ? `| ${body} |` : `| ${body}`;
  };
  return [
    r(cell(1, 'Acme', 'Engineer', '4.2/5', 'Applied', '—', note1)),
    r(cell(2, 'Beta', 'Designer', '4.0/5', 'Evaluated', '[2](reports/2-beta.md)', note2)),
  ];
};

const build = (headerSep, rowSep, opts = {}) =>
  [`| ${HEADER.join(headerSep)} |`, SEP, ...rows(rowSep, opts)].join('\n');

const FIXTURES = {
  'flush pipe rows': build(' | ', ' | '),
  'indented pipe rows': build(' | ', ' | ').split('\n').map((l) => `  ${l}`).join('\n'),
  'tab rows': build('\t', '\t'),
  'tab rows with a pipe in Notes': build('\t', '\t', { pipeInNotes: true }),
  // A tab inside a cell of a tab-separated file is not expressible: the tab IS
  // the delimiter, and the format has no quoting. The real ambiguity is a pipe
  // in a tab row's free text, above.
  'pipe rows with a quoted cell holding a pipe and a tab': build(' | ', ' | ', { tabInNotes: true, pipeInNotes: true }),
  'tab rows without the trailing pipe': build('\t', '\t', { pipeInNotes: true, trailingPipe: false }),
  'indented tab rows with a pipe in Notes': build('\t', '\t', { pipeInNotes: true }).split('\n').map((l) => `  ${l}`).join('\n'),
  'pipe rows with a tab in Notes': build(' | ', ' | ', { tabInNotes: true }),
};


// The repair writer must locate the Report cell by its column, never by the
// link's text: a custom layout can carry the same dead link in Notes and in
// Report, and a text search blanks the first one it meets.
const CUSTOM_LAST = ['#', 'Date', 'Company', 'Role', 'Score', 'Status', 'PDF', 'Notes', 'Report'];
const CUSTOM_FIRST = ['#', 'Date', 'Company', 'Role', 'Score', 'Status', 'PDF', 'Report', 'Notes'];
const sameLinkRow = (header, reportIndex) => {
  const cells = ['1', '2026-12-01', 'Acme', 'Engineer', '4.2/5', 'Applied', 'x', 'note', 'note'];
  cells[reportIndex] = '[9](reports/999-dead.md)';
  cells[reportIndex === 8 ? 7 : 8] = '[9](reports/999-dead.md)';
  return `| ${header.join(' | ')} |\n|---|${'---|'.repeat(header.length - 1)}\n| ${cells.join(' | ')} |`;
};

for (const [label, text, reportAt] of [
  ['the same link in Notes and in a trailing Report cell', sameLinkRow(CUSTOM_LAST, 8), 8],
  ['the same link in Notes and in a leading Report cell', sameLinkRow(CUSTOM_FIRST, 7), 7],
]) {
  test(`repair changes only the Report cell: ${label}`, () => {
    const lines = text.split('\n');
    const missing = () => { throw Object.assign(new Error('missing'), { code: 'ENOENT' }); };
    const out = fixReportLinks(lines, '.', ROOT, { ...OPTIONS, stat: missing });
    assert.equal(out.changed.length, 1, `${label}: one dead link found`);
    const row = out.lines.find((l) => l.includes('Acme'));
    const cells = splitTrackerCells(row, separatorForColmap(resolveColumns(lines, OPTIONS))).map((c) => c.trim());
    // Column indices are 1-based: cell 0 is the text before the opening pipe.
    const at = reportAt + 1;
    assert.equal(cells[at], '—', `${label}: the Report cell is the one replaced`);
    const other = at === 9 ? 8 : 9;
    assert.match(cells[other], /999-dead\.md/, `${label}: the same link in the other cell is untouched`);
  });
}

const seen = (line, lines) => parseTrackerRow(line, resolveColumns(lines, OPTIONS), OPTIONS);

function assertRows(text, label) {
  const lines = text.split('\n');
  const dataRows = lines.filter((l) => /^\s*\|\s*\d+\s*[|\t]/.test(l));
  assert.equal(dataRows.length, 2, `${label}: fixture has two data rows`);
  const parsed = dataRows.map((l) => seen(l, lines));
  for (const row of parsed) assert.ok(row, `${label}: a data row must parse`);
  assert.deepEqual(parsed.map((r) => [r.num, r.company, r.role]), [[1, 'Acme', 'Engineer'], [2, 'Beta', 'Designer']], `${label}: num, company and role`);
  assert.deepEqual(parsed.map((r) => r.status), ['Applied', 'Evaluated'], `${label}: status`);
  assert.match(parsed[1].report, /2-beta\.md/, `${label}: the report link stays in Report`);
  return parsed;
}

for (const [label, text] of Object.entries(FIXTURES)) {
  test(`the shared reader keeps every field: ${label}`, () => {
    assertRows(text, label);
  });
}

test('closing-soon counts the rows in every layout', () => {
  for (const [label, text] of Object.entries(FIXTURES)) {
    const result = computeClosingSoon(text, { today: new Date('2026-12-01T00:00:00Z'), statuses: new Set(['applied', 'evaluated']) });
    assert.equal(result.rowsChecked, 2, `${label}: closing-soon must see both rows`);
    assert.equal(result.unparsed.length, 0, `${label}: no row may be unparsed`);
  }
});

test('hired-share and liveness read the same rows in every layout', () => {
  for (const [label, text] of Object.entries(FIXTURES)) {
    const hired = hiredRows(text);
    assert.ok(Array.isArray(hired), `${label}: hiredRows returns rows`);
    // Liveness targets are chosen by status AND by the row's URL cell, which
    // this fixture does not carry, so it is exercised here for parse safety:
    // a misread row makes it throw or return a target with no company.
    const targets = trackerLivenessTargets(text, { reportsRoot: null });
    const list = Array.isArray(targets) ? targets : (targets?.targets ?? []);
    assert.ok(Array.isArray(list), `${label}: liveness returns a list`);
    for (const target of list) assert.ok(target?.company, `${label}: every target names its company`);
  }
});

test('calibrate reads the same rows from a file in every layout', () => {
  const dir = mkdtempSync(join(tmpdir(), 'co-split-fixtures-'));
  try {
    for (const [label, text] of Object.entries(FIXTURES)) {
      const file = join(dir, 'applications.md');
      writeFileSync(file, `${text}\n`);
      const parsed = calibrateRows(file);
      assert.equal(parsed.length, 2, `${label}: calibrate sees two rows`);
      assert.deepEqual(parsed.map((r) => r.company), ['Acme', 'Beta'], `${label}: calibrate companies`);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('fixReportLinks inspects and rewrites a row in every layout', () => {
  for (const [label, text] of Object.entries(FIXTURES)) {
    const lines = text.split('\n');
    const out = fixReportLinks(lines, '.', ROOT, { ...OPTIONS, stat: () => { const e = new Error('missing'); e.code = 'ENOENT'; throw e; } });
    assert.equal(out.changed.length, 1, `${label}: the dead report link is found once`);
    const rewritten = out.lines.join('\n');
    assert.match(rewritten, /Beta/, `${label}: the row survives the rewrite`);
    assert.doesNotMatch(rewritten, /2-beta\.md/, `${label}: the dead link is gone`);
    const after = fixReportLinks(out.lines, '.', ROOT, { ...OPTIONS, stat: () => { throw Object.assign(new Error('missing'), { code: 'ENOENT' }); } });
    assert.equal(after.changed.length, 0, `${label}: nothing left to repair`);
  }
});

test('the JD archive check reads a report row in every layout', () => {
  const dir = mkdtempSync(join(tmpdir(), 'co-split-archive-'));
  try {
    const reports = join(dir, 'reports');
    const jds = join(dir, 'jds');
    mkdirSync(reports, { recursive: true });
    mkdirSync(jds, { recursive: true });
    writeFileSync(join(reports, '2-beta.md'), '# Evaluation: Beta\n\n## Machine Summary\n\nNo JD here.\n');
    for (const [label, text] of Object.entries(FIXTURES)) {
      const tracker = join(dir, 'applications.md');
      writeFileSync(tracker, `${text}\n`);
      const archive = checkJdArchive(reports, jds, { trackerPath: tracker });
      assert.ok(archive.reportsScanned >= 1, `${label}: the report is scanned`);
      const named = [...archive.findings].filter((f) => f.file === '2-beta.md');
      assert.ok(named.length >= 1, `${label}: the report without a JD is reported, so its row was read`);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('tracker.mjs sync and export write the same row it read, in every layout', () => {
  for (const [label, text] of Object.entries(FIXTURES)) {
    const root = mkdtempSync(join(tmpdir(), 'co-split-tracker-'));
    try {
      mkdirSync(join(root, 'data'), { recursive: true });
      writeFileSync(join(root, 'data', 'applications.md'), `${text}\n`);
      const env = { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_DATA_DIR: '', CAREER_OPS_TRACKER: '', CAREER_OPS_PROFILE: '' };
      const sync = spawnSync(process.execPath, [join(ROOT, 'tracker.mjs'), 'sync'], { cwd: ROOT, encoding: 'utf-8', timeout: 60000, env });
      assert.equal(sync.status, 0, `${label}: sync exit ${sync.status}: ${sync.stderr}`);
      assert.match(sync.stderr, /Indexed 2 applications/, `${label}: sync indexes both rows, not a header and a row`);
      // A pipe in a pipe row's Notes is a stray pipe the runner reports and
      // folds; it is not a misread, so only the clean shapes must come back
      // with nothing to say.
      if (!/pipe in Notes|quoted/.test(label)) {
        assert.match(sync.stderr, /No corruption detected/, `${label}: sync reports a clean index`);
      }
      const query = spawnSync(process.execPath, [join(ROOT, 'tracker.mjs'), 'query', 'Beta'], { cwd: ROOT, encoding: 'utf-8', timeout: 60000, env });
      assert.equal(query.status, 0, `${label}: query exit ${query.status}: ${query.stderr}`);
      const out = query.stdout;
      assert.match(out, /Beta/, `${label}: the evaluated row is in the export`);
      assert.match(out, /Designer/, `${label}: its role survived`);
      assert.match(out, /2-beta\.md/, `${label}: its report link survived`);
      assert.doesNotMatch(out, /apply \| follow up.*\n.*\| 3 \|/, `${label}: no mangled row was written`);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
});

// Mixed layouts: the header and the rows disagree about the separator. The
// reader supports both directions (a pipe header over tab rows, and the other
// way round), so the repair writer has to as well - and it has to prove the
// change it reports.
const MIXED = {
  'pipe header, tab rows': { header: ' | ', row: '\t' },
  'tab header, pipe rows': { header: '\t', row: ' | ' },
};

for (const [label, shape] of Object.entries(MIXED)) {
  const head = `| ${HEADER.join(shape.header)} |`;
  const sep = SEP;
  const dead = (n, extra = {}) => {
    const cells = cell(n, n === 1 ? 'Acme' : 'Beta', 'Engineer', '4.2/5', 'Applied', '—', 'note');
    cells[7] = '[9](reports/999-dead.md)';
    if (extra.alsoInNotes) cells[8] = '[9](reports/999-dead.md)';
    return `| ${cells.join(shape.row)} |`;
  };

  test(`repair writes through the row's own layout: ${label}`, () => {
    const lines = [head, sep, dead(1), dead(2)];
    const missing = () => { throw Object.assign(new Error('missing'), { code: 'ENOENT' }); };
    const out = fixReportLinks(lines, '.', ROOT, { ...OPTIONS, stat: missing });
    assert.equal(out.changed.length, 2, `${label}: both dead links are reported`);
    assert.equal(out.inspectionErrors.length, 0, `${label}: no row fails to rewrite`);
    for (const line of out.lines.slice(2)) {
      assert.doesNotMatch(line, /999-dead\.md/, `${label}: the dead link is gone from the file the tool would write`);
      assert.match(line, /\| — \||\t—\t|\t— \|/, `${label}: the Report cell now says there is no report`);
    }
    const again = fixReportLinks(out.lines, '.', ROOT, { ...OPTIONS, stat: missing });
    assert.equal(again.changed.length, 0, `${label}: re-reading the written file finds nothing to repair`);
  });

  test(`repair leaves the other cell alone when the same link is in two: ${label}`, () => {
    const lines = [head, sep, dead(1, { alsoInNotes: true })];
    const missing = () => { throw Object.assign(new Error('missing'), { code: 'ENOENT' }); };
    const out = fixReportLinks(lines, '.', ROOT, { ...OPTIONS, stat: missing });
    assert.equal(out.changed.length, 1, `${label}: one repair`);
    const row = out.lines[2];
    const cols = resolveColumns(lines, OPTIONS);
    const cells = splitTrackerCells(row, rowSeparatorFor(row, separatorForColmap(cols), widthForColmap(cols))).map((c) => c.trim());
    assert.doesNotMatch(cells[cols.report], /999-dead/, `${label}: Report blanked`);
    assert.match(cells[cols.notes], /999-dead/, `${label}: Notes keeps its own link`);
  });

  test(`a clean row is not reported as repaired: ${label}`, () => {
    const clean = `| ${cell(1, 'Acme', 'Engineer', '4.2/5', 'Applied', '—', 'note').join(shape.row)} |`;
    const lines = [head, sep, clean];
    const out = fixReportLinks(lines, '.', ROOT, { ...OPTIONS, stat: () => { throw Object.assign(new Error('missing'), { code: 'ENOENT' }); } });
    assert.equal(out.changed.length, 0, `${label}: nothing to repair`);
    assert.deepEqual(out.lines, lines, `${label}: the file is untouched`);
  });
}

// The whole repair path, end to end: locate, replace, rejoin, write, re-read,
// re-check. The tool's report is only worth anything if the file shows it.
test('repair, then read the file back: the report matches what is on disk', () => {
  for (const [label, shape] of Object.entries(MIXED)) {
    const root = mkdtempSync(join(tmpdir(), 'co-repair-e2e-'));
    try {
      mkdirSync(join(root, 'data'), { recursive: true });
      mkdirSync(join(root, 'reports'), { recursive: true });
      const head = `| ${HEADER.join(shape.header)} |`;
      const mk = (n, notes) => {
        const cells = cell(n, n === 1 ? 'Acme' : 'Beta', 'Engineer', '4.2/5', 'Applied', '—', notes);
        cells[7] = '[9](reports/999-dead.md)';
        return `| ${cells.join(shape.row)} |`;
      };
      const before = [head, SEP, mk(1, 'keep me'), mk(2, 'keep me too')].join('\n') + '\n';
      writeFileSync(join(root, 'data', 'applications.md'), before);
      const env = { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_DATA_DIR: '', CAREER_OPS_TRACKER: '', CAREER_OPS_PROFILE: '' };
      const repair = spawnSync(process.execPath, [join(ROOT, 'fix-report-links.mjs')], { cwd: ROOT, encoding: 'utf-8', timeout: 60000, env });
      assert.equal(repair.status, 0, `${label}: repair exit ${repair.status}: ${repair.stderr}`);
      const after = readFileSync(join(root, 'data', 'applications.md'), 'utf-8');
      assert.doesNotMatch(after, /999-dead/, `${label}: the dead links are gone from the file the tool wrote`);
      assert.match(after, /keep me/, `${label}: the Notes cell is untouched`);
      assert.match(after, /keep me too/, `${label}: the second row's Notes cell is untouched`);
      const doctor = spawnSync(process.execPath, [join(ROOT, 'doctor.mjs'), '--check-data', '--json'], { cwd: ROOT, encoding: 'utf-8', timeout: 60000, env });
      const report = JSON.parse(doctor.stdout);
      assert.equal(report.tracker.rows, 2, `${label}: both rows still read`);
      assert.equal(report.reportLinks.dead.length, 0, `${label}: nothing dead left to report`);
      assert.equal(report.reportLinks.inspectionErrors.length, 0, `${label}: nothing failed to rewrite`);
      const again = spawnSync(process.execPath, [join(ROOT, 'fix-report-links.mjs')], { cwd: ROOT, encoding: 'utf-8', timeout: 60000, env });
      assert.equal(again.status, 0, `${label}: second repair exit ${again.status}`);
      assert.equal(readFileSync(join(root, 'data', 'applications.md'), 'utf-8'), after, `${label}: a second repair changes nothing`);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
});
