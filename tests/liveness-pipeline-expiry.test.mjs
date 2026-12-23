// tests/liveness-pipeline-expiry.test.mjs — closed postings must leave the open
// Pending rows of data/pipeline.md.
//
// Run:  node --test tests/liveness-pipeline-expiry.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pendingPipelineUrls, planPendingExpiry } from '../liveness-core.mjs';

const PIPELINE = [
  '# Pipeline',
  '',
  '## Pending',
  '',
  '- [ ] https://a.example/job/1 | Acme | Analyst | posted: 2026-09-01',
  '- [ ] https://b.example/job/2 | Beta | Manager',
  '- [x] https://c.example/job/3 | Gamma | Lead',
  '- [ ] local:jds/x.md | Delta | Director',
  '- [ ] https://a.example/job/1 | Acme | Analyst | duplicate',
  '',
  '## Processed',
  '',
  '- [ ] https://a.example/job/1 | Acme | in Processed, never touched',
  '',
].join('\n');

test('pendingPipelineUrls lists open Pending http(s) rows once each', () => {
  assert.deepEqual(pendingPipelineUrls(PIPELINE), ['https://a.example/job/1', 'https://b.example/job/2']);
});

test('planPendingExpiry closes only matching open Pending rows and keeps every line', () => {
  const { text, closed } = planPendingExpiry(PIPELINE, ['https://a.example/job/1', 'https://c.example/job/3'], '2026-11-04');
  assert.deepEqual(closed, ['https://a.example/job/1', 'https://a.example/job/1']);
  const lines = text.split('\n');
  assert.equal(lines.length, PIPELINE.split('\n').length);
  assert.equal(lines[4], '- [x] https://a.example/job/1 | Acme | Analyst | posted: 2026-09-01 | closed 2026-11-04');
  assert.equal(lines[5], '- [ ] https://b.example/job/2 | Beta | Manager');
  assert.equal(lines[6], '- [x] https://c.example/job/3 | Gamma | Lead');
  assert.equal(lines[12], '- [ ] https://a.example/job/1 | Acme | in Processed, never touched');
});

test('planPendingExpiry with no closed URLs returns the text unchanged', () => {
  const { text, closed } = planPendingExpiry(PIPELINE, [], '2026-11-04');
  assert.equal(text, PIPELINE);
  assert.deepEqual(closed, []);
});

test('a tab after ## still opens or closes the Pending section', () => {
  const text = [
    '##\tPending',
    '- [ ] https://a.example/job/1 | Acme',
    '##\tProcessed',
    '- [ ] https://b.example/job/2 | Beta',
    '',
  ].join('\n');
  assert.deepEqual(pendingPipelineUrls(text), ['https://a.example/job/1']);
});

test('a Pending URL the Skip writer rejects is not a liveness target', () => {
  const long = `https://jobs.example/${'a'.repeat(2048)}`;
  const text = `## Pending\n\n- [ ] ${long} | Acme | Analyst\n- [ ] https://b.example/job/2 | Beta | Manager\n`;
  assert.deepEqual(pendingPipelineUrls(text), ['https://b.example/job/2']);
});

// The Skip writer (applyInboxSkip) closes rows in the first Pending section
// only, like scan.mjs, sync-batch-input.mjs and the inbox. A row under a
// second Pending heading was checked and reported as closing, then left open.
test('only the first Pending section is swept, the one the Skip writer can close', () => {
  const text = [
    '## Pending',
    '- [ ] https://a.example/job/1 | Acme | Analyst',
    '',
    '## Processed',
    '- [x] https://c.example/job/3 | Gamma | Lead',
    '',
    '## Pendientes',
    '- [ ] https://b.example/job/2 | Beta | Manager',
    '',
  ].join('\n');
  assert.deepEqual(pendingPipelineUrls(text), ['https://a.example/job/1']);
  const { closed } = planPendingExpiry(text, ['https://a.example/job/1', 'https://b.example/job/2'], '2026-12-05');
  assert.deepEqual(closed, ['https://a.example/job/1']);
});

test('every URL the sweep lists is one the writer closes', () => {
  const text = '## Pending\n- [ ] https://a.example/job/1 | Acme\n## Pending\n- [ ] https://b.example/job/2 | Beta\n';
  const urls = pendingPipelineUrls(text);
  assert.deepEqual(planPendingExpiry(text, urls, '2026-12-05').closed, urls);
});
