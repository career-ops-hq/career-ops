// A tracker header the alias table cannot read used to be replaced silently by
// the fixed legacy column order, which is right only for a headerless tracker.
// With an extra column (a Location, the #2274 case) every field after it shifts:
// Score was read from Location and Status from Score. A localized header was the
// common way in, because the alias table carried no Spanish score/status/notes/
// report labels at all.
//
// Now: the localized labels resolve, and a header that still cannot be read is
// refused by name instead of being guessed at. A headerless tracker, and any
// nine-column tracker, behave exactly as before.
// Run: node --test tests/tracker-localized-header-columns.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { resolveColumns, parseTrackerRow, LEGACY_COLMAP, HEADER_ALIASES } from '../tracker-parse.mjs';

const SPANISH_WITH_LOCATION = [
  '# Applications Tracker',
  '',
  '| # | Fecha | Empresa | Puesto | Ubicación | Puntuación | Estado | PDF | Informe | Notas | URL |',
  '|---|---|---|---|---|---|---|---|---|---|---|',
  '| 1 | 2026-12-01 | Acme Corp | Senior Engineer | Berlin | 4.2/5 | Applied | yes | [r](reports/1-a.md) | n1 | https://x.test/1 |',
  '',
];

const SPANISH_NINE = [
  '# Applications Tracker',
  '',
  '| # | Fecha | Empresa | Puesto | Puntuación | Estado | PDF | Informe | Notas |',
  '|---|---|---|---|---|---|---|---|---|',
  '| 1 | 2026-12-01 | Acme Corp | Senior Engineer | 4.2/5 | Applied | yes | [r](reports/1-a.md) | n1 |',
  '',
];

test('a localized header with a Location column reads each field from its own column', () => {
  const colmap = resolveColumns(SPANISH_WITH_LOCATION);
  const row = parseTrackerRow(SPANISH_WITH_LOCATION[4], colmap);
  assert.equal(row.score, '4.2/5', 'Score, not the Location cell');
  assert.equal(row.status, 'Applied', 'Status, not the Score cell');
  assert.equal(row.location, 'Berlin');
  assert.equal(row.company, 'Acme Corp');
  assert.equal(row.role, 'Senior Engineer');
  assert.equal(row.notes, 'n1');
  assert.equal(row.url, 'https://x.test/1');
});

test('a nine-column localized tracker reads exactly the fields it reads today', () => {
  const colmap = resolveColumns(SPANISH_NINE);
  const row = parseTrackerRow(SPANISH_NINE[4], colmap);
  assert.deepEqual(
    { num: row.num, date: row.date, company: row.company, role: row.role, score: row.score, status: row.status, pdf: row.pdf, notes: row.notes },
    { num: 1, date: '2026-12-01', company: 'Acme Corp', role: 'Senior Engineer', score: '4.2/5', status: 'Applied', pdf: 'yes', notes: 'n1' },
  );
  assert.equal(row.url ?? '', '', 'no URL column, so no URL');
});

test('a header the alias table cannot read is refused by name, not guessed at', () => {
  const lines = [
    '# Applications Tracker',
    '',
    '| # | Foo | Bar | Baz | Qux | Quux |',
    '|---|---|---|---|---|---|',
    '| 1 | 2026-12-01 | Acme | Eng | 4.2/5 | Applied |',
    '',
  ];
  assert.throws(() => resolveColumns(lines), (err) => {
    assert.match(err.message, /"foo"/);
    assert.match(err.message, /"bar"/);
    assert.match(err.message, /tracker-aliases\.json/);
    return true;
  });
});

test('a headerless legacy tracker still falls back to the fixed column order', () => {
  const lines = ['| 1 | 2026-12-01 | Acme | Eng | 4.2/5 | Applied | yes | r | note |'];
  assert.deepEqual(resolveColumns(lines), LEGACY_COLMAP);
  const row = parseTrackerRow(lines[0], resolveColumns(lines));
  assert.equal(row.score, '4.2/5');
  assert.equal(row.notes, 'note');
});

test('a readable English header with a column of the user\'s own still resolves', () => {
  const lines = [
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes | Contact |',
    '|---|---|---|---|---|---|---|---|---|---|',
    '| 1 | 2026-12-01 | Acme | Eng | 4.2/5 | Applied | yes | r | n1 | Sam |',
  ];
  const colmap = resolveColumns(lines);
  const row = parseTrackerRow(lines[2], colmap);
  assert.equal(row.score, '4.2/5');
  assert.equal(row.notes, 'n1', 'the user\'s own column is not folded into Notes');
});

test('the Spanish labels the guard depends on are in the shared alias table', () => {
  assert.equal(HEADER_ALIASES['puntuación'], 'score');
  assert.equal(HEADER_ALIASES['estado'], 'status');
  assert.equal(HEADER_ALIASES['notas'], 'notes');
  assert.equal(HEADER_ALIASES['informe'], 'report');
  assert.equal(HEADER_ALIASES['ubicación'], 'location');
});

test('a summary table under a headerless tracker is not read as the tracker header', () => {
  const lines = [
    '| 1 | 2026-12-01 | Acme | Eng | 4.2/5 | Applied | yes | r | note |',
    '| 2 | 2026-12-02 | Beta | Dev | 3.0/5 | Applied | no | r2 | note2 |',
    '',
    '| Metric | Value |',
    '|---|---|',
    '| Applied | 2 |',
  ];
  assert.deepEqual(resolveColumns(lines), LEGACY_COLMAP);
});

test('a nine-column header with one translated label keeps the default reading', () => {
  // `Ocena` is Score in Polish and is not in the alias table. The header still
  // has the nine columns the fixed layout names, so the other eight sit in
  // their own places and the positional reading is right - it reads exactly
  // what main reads. Only a header of another width is refused by name.
  const lines = [
    '| # | Date | Company | Role | Ocena | Status | PDF | Report | Notes |',
    '|---|---|---|---|---|---|---|---|---|',
    '| 1 | 2026-12-01 | Acme | Eng | 4.2/5 | Applied | yes | r | note |',
  ];
  assert.deepEqual(resolveColumns(lines), LEGACY_COLMAP);
  const row = parseTrackerRow(lines[2], resolveColumns(lines));
  assert.equal(row.company, 'Acme');
  assert.equal(row.score, '4.2/5');
  assert.equal(row.status, 'Applied');
});

test('a marked header that names only some fields still falls back to the legacy order', () => {
  // A subset header (here: no Score) has a positional reading that
  // readers have always used, and pipelines and trackers depend on it. Refusing
  // it would break them; only a label the alias table cannot read at all is
  // refused, because that has no positional reading to fall back on.
  const lines = [
    '| # | Date | Company | Role | Status | PDF | Report | Notes |',
    '|---|---|---|---|---|---|---|---|',
    '| 1 | 2026-12-01 | Acme | Eng | Applied | yes | r | note |',
  ];
  assert.deepEqual(resolveColumns(lines), LEGACY_COLMAP);
});

test('a bold header label reads as its plain label', () => {
  const lines = [
    '| # | Date | Company | Role | **Score** | Status | PDF | Report | Notes |',
    '|---|---|---|---|---|---|---|---|---|',
    '| 1 | 2026-12-01 | Acme | Eng | 4.2/5 | Applied | yes | r | note |',
  ];
  const row = parseTrackerRow(lines[2], resolveColumns(lines));
  assert.equal(row.score, '4.2/5');
  assert.equal(row.status, 'Applied');
  assert.equal(row.notes, 'note');
});
