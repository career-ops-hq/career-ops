// merge-tracker.mjs: which row an addition belongs to. A wrong match overwrites
// an evaluation, and applications.md has no backup; a missed one leaves two rows
// for one job.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { roleFuzzyMatch } from '../role-matcher.mjs';
import { COLUMNS, addition, only, trackerFixture, trackerLink } from './helpers/merge-fixture.mjs';

const byNumber = (rows) => rows.sort((a, b) => a['#'] - b['#']);

test('roles that share a long prefix or a brand word stay apart, and a repost updates its row (#751)', async (t) => {
  const f = trackerFixture(t, { rows: [
    [1, '2026-01-04', 'StreamCo', 'Full Stack Engineer 5, Ads Reporting', '4.4/5', 'Evaluated', '❌', trackerLink(1, '001-streamco'), 'existing'],
    [2, '2026-01-04', 'Uber', 'Senior Software Engineer, Consumer Fulfillment (UberEats)', '4.2/5', 'Evaluated', '❌', trackerLink(2, '002-uber'), 'existing'],
  ] });
  await f.merge({
    '003.tsv': addition({ num: 3, company: 'StreamCo', role: 'Full-Stack Engineer 5, AI Insights & Visualizations', score: '4.6/5', report: '[3](reports/003-streamco.md)' }),
    '004.tsv': addition({ num: 4, company: 'Uber', role: 'Senior Software Engineer, UberEats Feed', score: '4.1/5', report: '[4](reports/004-uber.md)' }),
    '005.tsv': addition({ num: 5, company: 'StreamCo', role: 'Full Stack Engineer 5, Ads Reporting', score: '4.5/5', report: '[5](reports/005-streamco.md)' }),
  });
  assert.deepEqual(only(byNumber(f.rows()), '#', 'Role', 'Score'), [
    ['1', 'Full Stack Engineer 5, Ads Reporting', '4.5/5'],
    ['2', 'Senior Software Engineer, Consumer Fulfillment (UberEats)', '4.2/5'],
    ['3', 'Full-Stack Engineer 5, AI Insights & Visualizations', '4.6/5'],
    ['4', 'Senior Software Engineer, UberEats Feed', '4.1/5'],
  ]);
});

test('a slashed acronym tells two openings apart, and a reworded repost keeps the title on the row', async (t) => {
  const f = trackerFixture(t, { rows: [
    [1, '2026-01-05', 'Globex', 'Senior Software Engineer, Infrastructure', 'N/A', 'Applied', '❌', '-', 'source=applied'],
    [2, '2026-01-08', 'Acme', 'Senior Platform Engineer, Observability', '3.9/5', 'Applied', '❌', trackerLink(2, '002-acme'), 'existing'],
  ] });
  await f.merge({
    '003.tsv': addition({ num: 3, company: 'Globex', role: 'Senior Software Engineer, Infrastructure (CI/CD)', score: '4.5/5', report: '[3](reports/003-globex.md)' }),
    '004.tsv': addition({ num: 4, date: '2026-01-09', company: 'Acme', role: 'Sr Platform Engineer, Observability (Remote)', score: '4.2/5', report: '[4](reports/004-acme.md)' }),
  });
  assert.deepEqual(only(byNumber(f.rows()), '#', 'Role', 'Score', 'Status'), [
    ['1', 'Senior Software Engineer, Infrastructure', 'N/A', 'Applied'],
    ['2', 'Senior Platform Engineer, Observability', '4.2/5', 'Applied'],
    ['3', 'Senior Software Engineer, Infrastructure (CI/CD)', '4.5/5', 'Evaluated'],
  ]);
});

test('the same entry number at one company is no match when the roles differ (#8091)', async (t) => {
  const [batch, compliance] = ['Staff Data Engineer, Batch Pipelines', 'Technical Program Manager, Compliance'];
  // Only the entry number may connect the two, or this checks another rule.
  assert.equal(roleFuzzyMatch(batch, compliance), false);
  const f = trackerFixture(t, { rows: [
    [7, '2026-02-01', 'Initech', batch, '3.6/5', 'Applied', '❌', trackerLink(21, '021-initech'), 'existing'],
  ] });
  await f.merge({ '007.tsv': addition({ num: 7, company: 'Initech', role: compliance, score: '4.4/5', report: '[22](reports/022-initech.md)' }) });
  assert.deepEqual(only(byNumber(f.rows()), 'Role', 'Score', 'Report'), [
    [batch, '3.6/5', trackerLink(21, '021-initech')],
    [compliance, '4.4/5', trackerLink(22, '022-initech')],
  ]);
});

test('the same report number at another company is no match (#912)', async (t) => {
  const f = trackerFixture(t, { rows: [
    [1, '2026-01-01', 'OtherCo', 'Staff Engineer', '4.0/5', 'Evaluated', '❌', trackerLink(1, '001-otherco'), 'original'],
  ] });
  await f.merge({ '001.tsv': addition({ num: 1, company: 'NewCo', role: 'New Role', score: '2.7/5', report: '[1](reports/001-newco.md)', notes: 'collision' }) });
  assert.deepEqual(only(byNumber(f.rows()), ...COLUMNS), [
    ['1', '2026-01-01', 'OtherCo', 'Staff Engineer', '4.0/5', 'Evaluated', '❌', trackerLink(1, '001-otherco'), 'original'],
    ['2', '2026-01-05', 'NewCo', 'New Role', '2.7/5', 'Evaluated', '❌', trackerLink(1, '001-newco'), 'collision'],
  ]);
});

test('agencies with non-Latin names are different agencies, and the same one updates its row (#1603)', async (t) => {
  const role = 'Backend Engineer, Payments Platform';
  const f = trackerFixture(t, {
    columns: ['#', 'Date', 'Company', 'Via', 'Role', 'Score', 'Status', 'PDF', 'Report', 'Notes'],
    rows: [[1, '2026-01-04', '?', 'リクルート', role, '4.0/5', 'Evaluated', '❌', trackerLink(1, '001-unknown'), 'agency listing']],
  });
  await f.merge({
    '002.tsv': addition({ num: 2, company: '?', role, score: '4.1/5', report: '[2](reports/002-unknown.md)', via: 'パーソル' }),
    '003.tsv': addition({ num: 3, company: '?', role, score: '4.2/5', report: '[3](reports/003-unknown.md)', via: 'リクルート' }),
  });
  assert.deepEqual(only(byNumber(f.rows()), 'Via', 'Score'), [['リクルート', '4.2/5'], ['パーソル', '4.1/5']]);
});

test('a non-Latin company does not take over the row of another one (#2429)', async (t) => {
  const role = 'Backend Engineer, Payments Platform';
  const f = trackerFixture(t, { rows: [
    [1, '2026-01-04', 'アクメ株式会社', role, '4.0/5', 'Evaluated', '❌', trackerLink(1, '001-acme'), 'first company'],
  ] });
  await f.merge({ '002.tsv': addition({ num: 2, company: 'グロベックス合同会社', role, score: '4.1/5', report: '[2](reports/002-globex.md)' }) });
  assert.deepEqual(only(byNumber(f.rows()), 'Company', 'Score'), [['アクメ株式会社', '4.0/5'], ['グロベックス合同会社', '4.1/5']]);
});

test('different req numbers keep one title on two rows; the same, one or none leave it to the title (#1524)', async (t) => {
  const f = trackerFixture(t, { rows: [
    [1, '2026-01-01', 'Fabrikam', 'Learning Development Designer III', '3.8/5', 'Evaluated', '❌', trackerLink(1, '001-fabrikam'), 'Req R_1000001'],
    [2, '2026-01-01', 'Fabrikam', 'Curriculum Program Coordinator', '3.5/5', 'Evaluated', '❌', trackerLink(2, '002-fabrikam'), 'no req number here'],
    [3, '2026-01-01', 'Northwind', 'Operations Analyst', '3.6/5', 'Evaluated', '❌', trackerLink(3, '003-northwind'), 'Job 2026-55501'],
  ] });
  await f.merge({
    '004.tsv': addition({ num: 4, company: 'Fabrikam', role: 'Learning Development Designer III', score: '4.5/5', report: '[4](reports/004-fabrikam.md)', notes: 'Req R_1000002' }),
    '005.tsv': addition({ num: 5, company: 'Fabrikam', role: 'Learning Development Designer III (Repost)', score: '3.0/5', report: '[5](reports/005-fabrikam.md)', notes: 'Req R_1000001' }),
    '006.tsv': addition({ num: 6, company: 'Fabrikam', role: 'Curriculum Program Coordinator II', score: '3.9/5', report: '[6](reports/006-fabrikam.md)', notes: 'no req number' }),
    '007.tsv': addition({ num: 7, company: 'Northwind', role: 'Operations Analyst', score: '3.2/5', report: '[7](reports/007-northwind.md)', notes: 'none on this side' }),
  });
  // A matched row takes the newer score, lower ones included.
  assert.deepEqual(only(byNumber(f.rows()), '#', 'Role', 'Score'), [
    ['1', 'Learning Development Designer III', '3.0/5'],
    ['2', 'Curriculum Program Coordinator', '3.9/5'],
    ['3', 'Operations Analyst', '3.2/5'],
    ['4', 'Learning Development Designer III', '4.5/5'],
  ]);
});

test('a row whose text holds `---` or "Empresa" is still found (#2265)', async (t) => {
  const f = trackerFixture(t, { rows: [
    [2, '2026-01-05', 'Acme Corp', 'Director, Data Platform', '4.3/5', 'Evaluated', '❌', trackerLink(2, '002-acme-corp'), 'URL slug says Senior-Engineer---Platform-Team.'],
    [1, '2026-01-05', 'Empresa Ejemplo', 'Data Lead', '3.9/5', 'Evaluated', '❌', trackerLink(1, '001-empresa-ejemplo'), 'Madrid hybrid.'],
  ] });
  const separator = f.text().split('\n')[3];
  const printed = await f.merge({
    '002.tsv': addition({ num: 2, date: '2026-01-06', company: 'Acme Corp', role: 'Director, Data Platform', score: '4.8/5', report: '[2](reports/002-acme-corp.md)' }),
    '001.tsv': addition({ num: 1, date: '2026-01-06', company: 'Empresa Ejemplo', role: 'Data Lead', score: '4.1/5', report: '[1](reports/001-empresa-ejemplo.md)' }),
  });
  assert.match(printed, /Existing: 2 entries/);
  assert.deepEqual(only(byNumber(f.rows()), 'Company', 'Score'), [['Empresa Ejemplo', '4.1/5'], ['Acme Corp', '4.8/5']]);
  assert.equal(f.text().split('\n')[3], separator, 'the separator row must survive');
});
