// merge-tracker.mjs: a row's PDF cell shows ✅ for its own report's PDF only.
// Additions whose PDF exists, or is listed and gone, are in merge-tracker.test.mjs (#4777).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addition, only, trackerFixture, trackerLink } from './helpers/merge-fixture.mjs';

const INDEX = '# report\tpdf\thtml\tformat\tdate\n';
const role = 'Backend Engineer, Payments';

test('with nothing to merge, a row turns ✅ only when the index lists its own report (#1429)', async (t) => {
  for (const [listed, pdf] of [['022', '✅'], ['023', '❌'], [null, '❌']]) {
    const f = trackerFixture(t, { rows: [[8, '2026-01-05', 'Globex', 'Analyst', '3.8/5', 'Evaluated', '❌', trackerLink(22, '022-globex'), 'ok']] });
    f.write('output/cv.pdf', '%PDF-1.4\n');
    if (listed) f.write('data/pdf-index.tsv', `${INDEX}${listed}\toutput/cv.pdf\t\tletter\t2026-01-05\n`);
    await f.merge();
    assert.deepEqual(only(f.rows(), 'PDF'), [[pdf]], `listed: ${listed}`);
  }
});

test('a re-evaluation clears a ✅ that belonged to the report before it, or to none (#2594)', async (t) => {
  for (const [report, listed] of [[trackerLink(1, '001-acme'), '1\toutput/acme-1.pdf\t\t\t2026-01-04\n'], ['—', '']]) {
    const f = trackerFixture(t, { rows: [[3, '2026-01-04', 'Acme', role, '4.5/5', 'Evaluated', '✅', report, 'first']] });
    f.write('data/pdf-index.tsv', INDEX + listed);
    await f.merge({ '002.tsv': addition({ num: 2, date: '2026-02-01', company: 'Acme', role, score: '3.9/5', report: '[2](reports/002-acme.md)' }) });
    assert.deepEqual(only(f.rows(), '#', 'PDF', 'Report'), [['3', '❌', trackerLink(2, '002-acme')]], `from ${report}`);
  }
});
