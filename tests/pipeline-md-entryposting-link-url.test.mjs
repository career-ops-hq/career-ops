// tests/pipeline-md-entryposting-link-url.test.mjs — entryPosting() names the
// posting URL even when the pipeline cell holds it as a Markdown link.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { entryPosting, parsePipelineEntry } from '../lib/pipeline-md.mjs';

const posting = (line) => entryPosting(parsePipelineEntry(line));

test('entryPosting reads the URL out of a Markdown link cell', () => {
  assert.deepEqual(
    posting('- [ ] [posting](https://jobs.example.com/acme/11) | Acme | Engineer'),
    { url: 'https://jobs.example.com/acme/11', company: 'Acme', role: 'Engineer', location: '' },
  );
});

test('a link around a URL with parentheses keeps the URL parentheses', () => {
  assert.equal(
    posting('- [ ] [posting](https://example.com/jobs/(emea)) | Acme | Engineer').url,
    'https://example.com/jobs/(emea)',
  );
});

test('URL-first Markdown link rows still read their location cell', () => {
  assert.equal(
    posting('- [ ] [posting](https://jobs.example.com/acme/12) | Acme | Engineer | Berlin').location,
    'Berlin',
  );
});

test('a local:jds row keeps its reference', () => {
  assert.equal(posting('- [ ] local:jds/acme-engineer.md | Acme | Engineer').url, 'local:jds/acme-engineer.md');
});
