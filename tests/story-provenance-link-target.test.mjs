// tests/story-provenance-link-target.test.mjs — a cv.md link's URL is not
// evidence for a story-bank figure.
//
// story-provenance-check.mjs matched a story's context words against raw
// cv.md, link targets included. "[a blog post](https://blog.example.com/
// checkout-latency-reduction)" put "checkout" and "latency" in cv.md, so a
// story's unverified "Cut checkout latency 40%" landed in supportedByResume
// ("cv.md supports the fact") instead of derived-unverified, in the checker's
// JSON and in match-star's paste-ready ATS warnings.
//
// Run:  node --test tests/story-provenance-link-target.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyStoryBank } from '../story-provenance-check.mjs';
import { formatAts, parseStories } from '../match-star.mjs';

const STORY = [
  '### [Performance] Checkout speed',
  '**S (Situation):** Checkout was slow.',
  '**T (Task):** Make it fast.',
  '**A (Action):** Profiled the service.',
  '**R (Result):** Cut checkout latency 40%.',
  '**Reflection:** Measure first.',
  '',
].join('\n');

const cv = (line) => [
  '# Jane Doe',
  '## Experience',
  '### Acme Corp — Remote',
  '**Staff Engineer**',
  '2019 – 2024',
  '- Led the platform engineering team.',
  line,
  '',
].join('\n');

const INLINE = cv('- Wrote [a blog post](https://blog.example.com/checkout-latency-reduction) about the work.');
const TITLED = cv('- Wrote [a blog post](https://blog.example.com/checkout-latency "Post") about the work.');
const REFERENCE = cv('- Wrote [a blog post][post] about the work.\n\n[post]: https://blog.example.com/checkout-latency-reduction');

for (const [name, text] of [['an inline', INLINE], ['a titled', TITLED], ['a reference', REFERENCE]]) {
  test(`the URL of ${name} link does not support a story figure`, () => {
    const out = classifyStoryBank(STORY, text);
    assert.deepEqual(out.supportedByResume, []);
    assert.deepEqual(out.derivedUnverified.map((c) => c.claim), ['40%']);
  });
}

test('the link text a reader sees still supports a story figure', () => {
  const out = classifyStoryBank(STORY, cv('- Wrote [a post on checkout latency](https://blog.example.com/p/1).'));
  assert.deepEqual(out.supportedByResume.map((c) => c.claim), ['40%']);
  assert.deepEqual(out.derivedUnverified, []);
});

test('match-star warns that a figure is not in cv.md when only a URL names its metric', () => {
  const [story] = parseStories(STORY);
  const out = formatAts({ ...story, provenance: null }, 'performance', { cvText: INLINE });
  assert.match(out, /"40%" is not in cv\.md \(derived-unverified\)/);
  assert.doesNotMatch(out, /supportedByResume/);
});
