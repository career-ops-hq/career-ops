import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseBulldogjobPage } from '../../providers/bulldogjob.mjs';
import { buildWorkplaceFilter } from '../../scan.mjs';

const page = (jobs) => `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps: { jobs } } })}</script>`;
const row = (extra = {}) => ({
  id: '259687-devops-engineer-acme',
  position: 'DevOps Engineer',
  company: { name: 'Acme' },
  city: 'Warszawa',
  ...extra,
});

test('Bulldogjob remote flag reaches workplaceType independently of the location text', () => {
  const { rows } = parseBulldogjobPage(page([
    row({ remote: true }),
    row({ remote: false }),
    row({}),
  ]));
  const allow = ['remote'];
  const filter = buildWorkplaceFilter({ allow });
  const strict = buildWorkplaceFilter({ allow, include_unknown: false });
  assert.deepEqual(rows.map((j) => j.workplaceType), ['remote', undefined, undefined]);
  assert.deepEqual(rows.map((j) => filter(j.workplaceType)), [true, true, true]);
  assert.deepEqual(rows.map((j) => strict(j.workplaceType)), [true, false, false]);
  assert.deepEqual(rows.map((j) => j.location), ['Remote, Warszawa', 'Warszawa', 'Warszawa']);
});

test('unlabelled Bulldogjob rows leave workplaceType unset', () => {
  for (const extra of [{}, { remote: false }, { remote: null }, { remote: 'true' }, { remote: 1 }]) {
    const { rows } = parseBulldogjobPage(page([row(extra)]));
    assert.equal(Object.hasOwn(rows[0], 'workplaceType'), false);
  }
});
