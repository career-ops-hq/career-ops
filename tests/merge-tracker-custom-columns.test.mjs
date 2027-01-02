// merge-tracker.mjs on a tracker with columns of the user's own and no Report
// column. A row narrower than its header cannot be read back, and an update must
// not wipe what the user typed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addition, trackerFixture } from './helpers/merge-fixture.mjs';

const columns = ['#', 'Date', 'Company', 'Role', 'Score', 'Status', 'Materials', 'Apply Link', 'Follow-up', 'Notes'];
const find = (f, company) => {
  const rows = f.rows().filter((row) => row.Company === company);
  assert.equal(rows.length, 1, f.text());
  return rows[0];
};

test('rows keep the header\'s width, the report link goes to Notes, and the user\'s own cells survive', async (t) => {
  const f = trackerFixture(t, { columns, rows: [
    [1, '2026-01-04', 'StreamCo', 'Platform Engineer', '4.4/5', 'Applied', '✅', 'https://apply.example/1', '2026-01-12', 'existing'],
  ] });
  const acme = { num: 3, company: 'Acme', role: 'Data Engineer', report: '[3](reports/003-acme.md)' };
  await f.merge({ '003.tsv': addition({ ...acme, score: '4.6/5' }) });
  const added = find(f, 'Acme');
  assert.deepEqual([added.Score, added.Status, added['Apply Link'], added['Follow-up']], ['4.6/5', 'Evaluated', '—', '—']);
  assert.match(added.Notes, /\[3\]\(\.\.\/reports\/003-acme\.md\)/);

  // The link in Notes is what finds the row again.
  await f.merge({ '003-again.tsv': addition({ ...acme, date: '2026-01-06', score: '4.8/5' }) });
  assert.equal(find(f, 'Acme').Score, '4.8/5');

  await f.merge({ '004.tsv': addition({ num: 4, date: '2026-01-07', company: 'StreamCo', role: 'Platform Engineer', score: '4.7/5', report: '[4](reports/004-streamco.md)' }) });
  const updated = find(f, 'StreamCo');
  assert.deepEqual([updated.Score, updated['Apply Link'], updated['Follow-up']], ['4.7/5', 'https://apply.example/1', '2026-01-12']);
});
