import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { parseApplications } from '../../src/lib/tracker-table.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const ALIASES = {
  '#': 'num',
  date: 'date',
  company: 'company',
  via: 'via',
  role: 'role',
  score: 'score',
  status: 'status',
  pdf: 'pdf',
  report: 'report',
  notes: 'notes',
};

const TRACKER = `# Applications Tracker

| # | Date | Company | Via | Role | Score | Status | PDF | Report | Notes |
|---|------|---------|-----|------|-------|--------|-----|--------|-------|
| 1 | 2026-09-23 | Example | Agency | Frontend Engineer | 4.0/5 | Applied | ✅ | [001](../reports/001-example.md) | fixture |
`;

const markets = [
  ['DE', 'Datum', 'Firma', 'Rolle'], ['PL', 'Data', 'Firma', 'Rola'],
  ['PT', 'Data', 'Empresa', 'Vaga'], ['DA', 'Dato', 'Virksomhed', 'Rolle'],
  ['ID', 'Tanggal', 'Perusahaan', 'Role'], ['EN', 'Date', 'Company', 'Role'],
  ['ES', 'Fecha', 'Empresa', 'Puesto'],
];

test('parses header columns when the data root does not contain system files', (t) => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'career-ops-data-'));
  const systemRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'career-ops-system-'));
  t.after(() => {
    fs.rmSync(dataRoot, { recursive: true, force: true });
    fs.rmSync(systemRoot, { recursive: true, force: true });
  });
  fs.writeFileSync(path.join(systemRoot, 'tracker-aliases.json'), JSON.stringify(ALIASES));

  assert.deepEqual(parseApplications(TRACKER, dataRoot, systemRoot), [
    {
      n: '1',
      date: '2026-09-23',
      company: 'Example',
      via: 'Agency',
      role: 'Frontend Engineer',
      location: '',
      score: '4.0/5',
      status: 'Applied',
      pdf: '✅',
      report: '[001](../reports/001-example.md)',
      notes: 'fixture',
      applyLink: '',
      followUp: '',
      url: '',
    },
  ]);
});

test('ignores a data-root alias table that cannot map the required columns', (t) => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'career-ops-data-'));
  const systemRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'career-ops-system-'));
  t.after(() => {
    fs.rmSync(dataRoot, { recursive: true, force: true });
    fs.rmSync(systemRoot, { recursive: true, force: true });
  });
  fs.writeFileSync(path.join(dataRoot, 'tracker-aliases.json'), '{}');
  fs.writeFileSync(path.join(systemRoot, 'tracker-aliases.json'), JSON.stringify(ALIASES));

  const [row] = parseApplications(TRACKER, dataRoot, systemRoot);
  assert.equal(row.via, 'Agency');
  assert.equal(row.score, '4.0/5');
  assert.equal(row.status, 'Applied');
});

for (const [market, date, company, role] of markets) {
  test(`${market}: real shared aliases parse reordered tracker with Location and Via`, () => {
    const md = `| ${company} | Status | # | ${date} | Location | Via | ${role} | Score | PDF | Report | Notes |
|---|---|---|---|---|---|---|---|---|---|---|
| Acme | Applied | 41 | 2026-01-02 | Berlin | Example Agency | Engineer | 4.2/5 | ✅ | [41](reports/041.md) | keep this note |`;
    assert.deepEqual(parseApplications(md, root), [{
      n: '41', date: '2026-01-02', company: 'Acme', via: 'Example Agency', role: 'Engineer', location: 'Berlin',
      score: '4.2/5', status: 'Applied', pdf: '✅', report: '[41](reports/041.md)', notes: 'keep this note',
      applyLink: '', followUp: '', url: '',
    }]);
  });
}

test('headerless tracker keeps data whose cells contain localized header words', () => {
  const md = '| 41 | 2026-01-02 | Firma | Rolle | 4.2/5 | Applied | ✅ | [41](reports/041.md) | Status |';
  assert.deepEqual(parseApplications(md, root), [{
    n: '41', date: '2026-01-02', company: 'Firma', via: '', role: 'Rolle', location: '', score: '4.2/5',
    status: 'Applied', pdf: '✅', report: '[41](reports/041.md)', notes: 'Status',
    applyLink: '', followUp: '', url: '',
  }]);
});

test('reads a URL column and returns the href from a markdown link cell', () => {
  const href = 'https://boards.greenhouse.io/example/jobs/1';
  const workday = 'https://jobs.example.com/Engineer_(Remote)';
  const md = `| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |
|---|---|---|---|---|---|---|---|---|---|
| 7 | 2026-01-02 | Example | Engineer | 4.0/5 | Evaluated | ❌ | [7](reports/007.md) | fixture | [greenhouse](${href}) |
| 8 | 2026-01-03 | Example | Engineer | 4.0/5 | Evaluated | ❌ | [8](reports/008.md) | fixture | ${href} |
| 9 | 2026-01-04 | Example | Engineer | 4.0/5 | Evaluated | ❌ | [9](reports/009.md) | fixture | — |
| 10 | 2026-01-05 | Example | Engineer | 4.0/5 | Evaluated | ❌ | [10](reports/010.md) | fixture | [workday](${workday}) |`;
  const rows = parseApplications(md, root);
  assert.deepEqual(rows.map((row) => row.url), [href, href, '—', workday]);
});

test('reads a header-mapped tracker narrower than the legacy eight columns', () => {
  // No PDF or Report column. parseTrackerRow reads this row; the web reader
  // used to drop it before the header map was consulted.
  const md = `| # | Date | Company | Role | Score | Status | Notes |
|---|---|---|---|---|---|---|
| 3 | 2026-01-02 | Example | Engineer | 4.0/5 | Applied | fixture |`;
  assert.deepEqual(parseApplications(md, root), [{
    n: '3', date: '2026-01-02', company: 'Example', via: '', role: 'Engineer', location: '', score: '4.0/5',
    status: 'Applied', pdf: '', report: '', notes: 'fixture', applyLink: '', followUp: '', url: '',
  }]);
});

test('still drops a headerless row shorter than the legacy eight columns', () => {
  assert.deepEqual(parseApplications('| 3 | 2026-01-02 | Example | Engineer | 4.0/5 | Applied | fixture |', root), []);
});

test('a header with unrecognized trailing columns still drops a seven-cell row', () => {
  // Eight header cells, the last one unknown to the alias table, so the mapped
  // width is seven. A row that lost its Date cell must not be read shifted.
  const md = `| # | Date | Company | Role | Score | Status | Notes | Custom |
|---|---|---|---|---|---|---|---|
| 4 | Example | Engineer | 4.0/5 | Applied | fixture | x |
| 5 | 2026-01-02 | Example | Engineer | 4.0/5 | Applied | fixture | x |`;
  assert.deepEqual(parseApplications(md, root).map((row) => row.n), ['5']);
});

for (const field of ['mtimeNs', 'ctimeNs']) {
  test(`reloads same-size header aliases when only ${field} advances`, (t) => {
    const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'career-ops-alias-stamp-'));
    t.after(() => fs.rmSync(dataRoot, { recursive: true, force: true }));
    const file = path.join(dataRoot, 'tracker-aliases.json');
    fs.writeFileSync(file, JSON.stringify(ALIASES));
    const originalStat = fs.statSync;
    let changed = false;
    t.mock.method(fs, 'statSync', (target, options) => {
      const st = originalStat(target, options);
      if (String(target) !== file) return st;
      // A one-nanosecond edit is lost in the numeric millisecond timestamp.
      return options?.bigint
        ? { ...st, mtimeNs: 1_700_000_000_000_000_000n, ctimeNs: 1_700_000_000_000_000_000n,
          [field]: 1_700_000_000_000_000_000n + (changed ? 1n : 0n) }
        : { ...st, mtimeMs: 1_700_000_000_000, ctimeMs: 1_700_000_000_000 };
    });

    assert.equal(parseApplications(TRACKER, dataRoot)[0].company, 'Example');
    const swapped = JSON.stringify({ ...ALIASES, company: 'role', role: 'company' });
    assert.equal(Buffer.byteLength(swapped), Buffer.byteLength(JSON.stringify(ALIASES)));
    fs.writeFileSync(file, swapped);
    changed = true;
    const [row] = parseApplications(TRACKER, dataRoot);
    assert.equal(row.company, 'Frontend Engineer');
    assert.equal(row.role, 'Example');
  });
}

test('reloads same-size aliases whose mtime was restored', (t) => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'career-ops-alias-utimes-'));
  t.after(() => fs.rmSync(dataRoot, { recursive: true, force: true }));
  const file = path.join(dataRoot, 'tracker-aliases.json');
  fs.writeFileSync(file, JSON.stringify(ALIASES));
  fs.utimesSync(file, 1_700_000_000, 1_700_000_000);
  assert.equal(parseApplications(TRACKER, dataRoot)[0].company, 'Example');
  const before = fs.statSync(file, { bigint: true });
  const swapped = JSON.stringify({ ...ALIASES, company: 'role', role: 'company' });
  const deadline = Date.now() + 2000;
  let after;
  do {
    fs.writeFileSync(file, swapped);
    fs.utimesSync(file, 1_700_000_000, 1_700_000_000);
    after = fs.statSync(file, { bigint: true });
  } while (after.ctimeNs === before.ctimeNs && Date.now() < deadline);
  if (after.ctimeNs === before.ctimeNs) {
    t.skip('this filesystem does not advance ctime after utimes');
    return;
  }
  assert.equal(after.mtimeNs, before.mtimeNs);
  assert.equal(after.size, before.size);
  const [row] = parseApplications(TRACKER, dataRoot);
  assert.equal(row.company, 'Frontend Engineer');
  assert.equal(row.role, 'Example');
});

test('Swedish headers match with a precomposed or a combining diaeresis', () => {
  for (const company of ['Företag', 'FÖRETAG', 'Fo\u0308retag']) {
    const md = [`| ${company} | Status | # | Datum | Roll | Score | PDF | Report |`, '|---|---|---|---|---|---|---|---|',
      '| Acme | Applied | 41 | 2026-01-02 | Engineer | 4.2/5 | ✅ | [41](reports/041-acme.md) |'].join('\n');
    const rows = parseApplications(md, root);
    assert.equal(rows.length, 1, JSON.stringify(company));
    assert.equal(rows[0].company, 'Acme', JSON.stringify(company));
    assert.equal(rows[0].role, 'Engineer', JSON.stringify(company));
  }
});
