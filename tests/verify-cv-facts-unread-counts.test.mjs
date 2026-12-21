// tests/verify-cv-facts-unread-counts.test.mjs — a count whose noun the lexicon
// does not name must not pass silently (#9641).
//
// metricClaims() builds a count claim only when the counted noun is in
// cv-lexicons.mjs. "33 plugins" against a cv.md saying "25 open source plugins"
// produced no claim at all, so the gate said "CV fact check passed" and exited
// 0. diagnoseCoverage() could not see it either: its warning fires only when
// the document has NO recognised count, and the same CV said "25 developers".
//
// unreadCountClaims() is the lexicon-free reading of exactly those spans: the
// words of the counting phrase are kept as written and the source backs it only
// when it states the same number beside one of the same words.
//
// Run:  node --test tests/verify-cv-facts-unread-counts.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verifyFacts, unreadCountClaims } from '../verify-cv-facts.mjs';

const SOURCE = [
  '# Jane Doe',
  '',
  '- Author and publisher of 25 open source plugins for an e-commerce framework.',
  '- Led a team of 25 developers across four simultaneous projects.',
  '',
].join('\n');

function sourceDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'cv-unread-counts-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const source = join(dir, 'cv.md');
  writeFileSync(source, SOURCE);
  return { sourcePaths: [source], configPath: join(dir, 'cv-facts.json') };
}

const CV = (count) => `<!DOCTYPE html><html><body>
<h1>Jane Doe</h1>
<ul>
<li>Author and publisher of ${count} open source plugins for an e-commerce framework.</li>
<li>Led a team of 25 developers across four simultaneous projects.</li>
</ul>
</body></html>`;

test('#9641: an inflated count whose noun is outside the lexicon blocks', (t) => {
  const r = verifyFacts(CV(33), sourceDir(t));
  assert.equal(r.verdict, 'block');
  assert.deepEqual(r.invented, ['33 open source plugins']);
  assert.equal(r.coverage, null, 'a recognised count in the same document silences the coverage warning');
});

test('#9641: the same bullet with the source number passes', (t) => {
  const r = verifyFacts(CV(25), sourceDir(t));
  assert.equal(r.verdict, 'pass');
  assert.deepEqual(r.invented, []);
});

test('#9641: the source wording may drop modifiers, the number may not', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cv-unread-counts-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const source = join(dir, 'cv.md');
  writeFileSync(source, '# Jane Doe\n\n- Shipped 25 plugins for an e-commerce framework.\n- Led a team of 25 developers.\n');
  const opts = { sourcePaths: [source], configPath: join(dir, 'cv-facts.json') };
  // "25 open source plugins" in the CV, "25 plugins" in cv.md: the number and a
  // word of the phrase are shared, so the source backs it.
  const ok = verifyFacts('<p>Author of 25 open source plugins.</p><p>Led a team of 25 developers.</p>', opts);
  assert.equal(ok.verdict, 'pass');
  const inflated = verifyFacts('<p>Author of 33 open source plugins.</p><p>Led a team of 25 developers.</p>', opts);
  assert.equal(inflated.verdict, 'block');
  assert.deepEqual(inflated.invented, ['33 open source plugins']);
});

test('unreadCountClaims keeps the counting phrase, not the words after it', () => {
  const claims = (text) => unreadCountClaims(text).map(({ claim }) => claim);
  assert.deepEqual(claims('Author and publisher of 33 open source plugins for an e-commerce framework.'),
    ['33 open source plugins']);
  assert.deepEqual(claims('Built 12 Go microservices for payments.'), ['12 go microservices']);
  assert.deepEqual(claims('Co-authored 5 acquisitions that grew revenue from PLN 111.2m to PLN 200.0m.'),
    ['5 acquisitions']);
  assert.deepEqual(claims('Shipped 1,200 widgets.'), ['1200 widgets']);
  // A count the lexicon already read is that extractor's claim, not this one's.
  assert.deepEqual(claims('Led a team of 25 developers.'), []);
  assert.deepEqual(claims('Cut latency by 30%.'), [], 'percentages are reported in every language');
  // A LaTeX length glued to its number: the stripper drops the brace and the
  // backslash, leaving "7pt itemize" in a built CV.
  assert.deepEqual(claims('Technical Skills -7pt itemize [leftmargin=0.15in]'), []);
});

test('a document the coverage diagnostic flagged keeps its warning, not a block', () => {
  // No count in this document is recognised, so diagnoseCoverage() says so.
  // The lexicon-free reading stays out of that decision — it would block on a
  // document nobody could read.
  const r = verifyFacts('Toimitin 33 pluginia ja 25 kirjastoa.', {
    sourcePaths: [], configPath: 'config/__no_such_config__.json',
  });
  assert.notEqual(r.verdict, 'block');
  assert.equal(r.coverage?.reason, 'no-count-claims-recognized');
  assert.deepEqual(r.invented, []);
});

test('a count-shaped span no source counts is left alone', (t) => {
  // The lexicon-free reading cannot tell a counted noun from any other word
  // after a number, so it compares only a phrase a source counts too. A
  // version ("GPT-4 so writers …"), a ratio, or "across 3 regions" against a
  // cv.md that never counts regions stays a clean pass, as before.
  const dir = mkdtempSync(join(tmpdir(), 'cv-unread-counts-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const source = join(dir, 'cv.md');
  writeFileSync(source, '# Jane Doe\n\n- Ran campaigns using Salesforce.\n');
  const r = verifyFacts('<p>Grew pipeline using Salesforce across 3 regions.</p>', {
    sourcePaths: [source], configPath: join(dir, 'cv-facts.json'),
  });
  assert.equal(r.verdict, 'pass');
  assert.deepEqual(r.invented, []);
});
