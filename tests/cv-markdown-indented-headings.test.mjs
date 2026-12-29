import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findExperienceSections, headingText, parseCompanyHeading } from '../lib/cv-markdown.mjs';

test('CV experience sections and company headings allow up to three leading spaces', () => {
  const entry = ['### Acme — Remote', '**Senior Engineer**', '2020 – 2024'];
  const indented = ['  ## Experience', '   ### Acme — Remote', ...entry.slice(1), ' ## Education', 'School'];
  assert.deepEqual(findExperienceSections(indented.join('\n')), [
    ['   ### Acme — Remote', ...entry.slice(1)],
  ]);
  assert.deepEqual(parseCompanyHeading(indented[1]), { company: 'Acme', location: 'Remote' });
});

test('four spaces or a leading tab still mark code rather than a heading', () => {
  assert.equal(headingText('    ## Experience', 2), null);
  assert.equal(headingText('\t## Experience', 2), null);
});
