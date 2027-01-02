// tests/keyword-match-coverage.test.mjs — keyword-match.mjs: which keywords a CV
// covers, the percentage, the text it reads out of an HTML CV, and the command-line
// mistakes it refuses. Other tests/keyword-match-*.test.mjs files cover one rule each.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

import { analyzeCoverage, countOccurrences, extractKeywords, htmlToText, variantForms } from '../keyword-match.mjs';
import { ROOT } from './helpers.mjs';

test('coverage finds synonyms, symbols and odd spacing, and reports the rest as missing', () => {
  const cv = [
    'Senior engineer. Built Python services with FastAPI. Python remains my primary language.',
    'Deployed on k8s. Owned CI/CD pipelines. Wrote C++ modules and some JavaScript.',
    'Strong in machine  learning and PostgreSQL. Set up observability once.',
  ].join('\n');
  const present = ['Python', 'FastAPI', 'Kubernetes', 'CI/CD', 'C++', 'Machine Learning', 'Postgres', 'observability'];
  assert.deepEqual(analyzeCoverage([...present, 'Java', 'gRPC'], cv), {
    total: 10, presentCount: 8, coveragePct: 80, present, missing: ['Java', 'gRPC'],
  });
});

test('coverage rounds the percentage, counts a repeated keyword once, and is 0 with no keywords', () => {
  const { total, coveragePct } = analyzeCoverage(['Python', 'gRPC', 'Java', ' python ', ''], 'Built Python and gRPC services.');
  assert.deepEqual({ total, coveragePct }, { total: 3, coveragePct: 67 });
  assert.equal(analyzeCoverage([], 'Built Python services.').coveragePct, 0);
});

test('countOccurrences counts whole words only', () => {
  assert.equal(countOccurrences('java', 'javascript and java'), 1);
  assert.equal(countOccurrences('c++', 'C++, c++ and C'), 2);
});

test('variantForms adds a plural or a singular, but never cuts a short acronym', () => {
  assert.deepEqual(variantForms('pipeline'), ['pipeline', 'pipelines']);
  assert.deepEqual(variantForms('pipelines'), ['pipelines', 'pipeline']);
  assert.deepEqual(variantForms('aws'), ['aws']);
  assert.deepEqual(variantForms('k8s'), ['k8s']);
});

test('htmlToText keeps the visible text and decodes each entity once', () => {
  assert.equal(htmlToText('<style>.x{}</style><p>Python &amp; <b>gRPC</b></p>'), 'Python & gRPC');
  // A script tag inside a comment must not swallow the text up to the next script.
  assert.equal(htmlToText('<!--<script>--><p>Rust</p><script>x</script>'), 'Rust');
  // &amp;lt; is the text "&lt;", not a tag.
  assert.equal(
    htmlToText('<!--<script>x</script>--><script type="text/js">evil()</script>a &amp;lt;b&gt; c'),
    'a &lt;b> c',
  );
});

test('extractKeywords reads bullets and commas, and stops at the next heading', () => {
  assert.deepEqual(
    extractKeywords('- Before\n\n## Keywords extracted\n- Python\n- FastAPI, gRPC\n\n## Next\n- Rust'),
    ['Python', 'FastAPI', 'gRPC'],
  );
});

for (const [name, args, message] of [
  ['no report', [], /Usage:/],
  ['a mistyped flag', ['--jsno'], /Unknown option: --jsno/],
  ['a second report', ['first.md', 'second.md'], /Unexpected argument: second\.md/],
]) {
  test(`the command line refuses ${name} without a stack trace`, () => {
    const run = spawnSync(process.execPath, [join(ROOT, 'keyword-match.mjs'), ...args], { cwd: ROOT, encoding: 'utf8', timeout: 30_000 });
    assert.equal(run.status, 1, run.stderr);
    assert.match(run.stderr, message);
    assert.doesNotMatch(run.stderr, /\n\s+at\s/);
    assert.equal(run.stdout, '');
  });
}
