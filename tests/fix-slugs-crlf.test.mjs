/**
 * tests/fix-slugs-crlf.test.mjs — fix-slugs must rewrite a CRLF portals.yml
 * the same way it rewrites an LF one.
 *
 * Splitting on "\n" left a "\r" on every line, so the field lookups did not
 * match: the old careers_url and api lines stayed beside the new careers_url,
 * the file ended with a duplicate key, and the line endings were mixed.
 */

import * as yaml from 'js-yaml';
import { computeFixes } from '../fix-slugs.mjs';
import { pass, fail } from './helpers.mjs';

console.log('\nfix-slugs.mjs — portals.yml with CRLF line endings');

const lf = [
  'tracked_companies:',
  '  - name: Foo',
  '    careers_url: https://job-boards.greenhouse.io/old',
  '    api: https://boards-api.greenhouse.io/v1/boards/old/jobs',
  '    enabled: true',
  '',
].join('\n');
const results = [{ name: 'Foo', status: 'missing', ats: 'greenhouse', suggested: { ats: 'lever', slug: 'foo' } }];

const expected = computeFixes(lf, results, { dateStr: '2026-10-12' }).text;
const crlf = computeFixes(lf.replace(/\n/g, '\r\n'), results, { dateStr: '2026-10-12' }).text;

if (crlf === expected.replace(/\n/g, '\r\n')) {
  pass('a CRLF file gets the same fix with its line endings kept');
} else {
  fail(`CRLF fix differs from the LF fix: ${JSON.stringify(crlf)}`);
}

let parsed = null;
try { parsed = yaml.load(crlf).tracked_companies[0]; } catch { /* reported below */ }
if (parsed?.careers_url === 'https://jobs.lever.co/foo' && !('api' in parsed)) {
  pass('the CRLF result parses with the new board and no leftover api key');
} else {
  fail('the CRLF result does not parse to the new board');
}
