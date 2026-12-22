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
import { verifyFacts, unreadCountClaims, printFactWarnings, newFactWarnings } from '../verify-cv-facts.mjs';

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

test('versions, ratios and bare scope numbers stay out of the count note', (t) => {
  // tests/verify-cv-facts-tool-fragments.test.mjs pins a clean pass for these
  // forms: "GPT-4", "70:20:10" and "across 3 regions" were left to the other
  // gates on purpose, so the count note must not turn them into a warning.
  const dir = mkdtempSync(join(tmpdir(), 'cv-unread-counts-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const source = join(dir, 'cv.md');
  writeFileSync(source, '# Jane Doe\n\n- Ran campaigns using Salesforce.\n- Ran ads using Google Ads and LinkedIn Ads.\n- Drafted content using GPT-4.\n');
  const opts = { sourcePaths: [source], configPath: join(dir, 'cv-facts.json') };
  for (const target of [
    '<p>Grew pipeline using Salesforce across 3 regions.</p>',
    '<p>Ran ads using a 70:20:10 budget split across Google Ads and LinkedIn Ads.</p>',
    '<p>Drafted content using GPT-4 so writers could focus on strategy.</p>',
  ]) {
    const r = verifyFacts(target, opts);
    assert.equal(r.verdict, 'pass', target);
    assert.deepEqual(r.unverifiableCounts, [], target);
  }
});

test('an unlisted count the sources never state is a note, not a block (#9684)', (t) => {
  // The lexicon-free reading cannot tell a counted noun from any other word
  // after a number, so it compares only a phrase a source counts too — and
  // says out loud that the rest went unchecked: a note, the invented list
  // stays empty and the exit code does not change.
  const dir = mkdtempSync(join(tmpdir(), 'cv-unread-counts-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const source = join(dir, 'cv.md');
  writeFileSync(source, '# Jane Doe\n\n- Ran campaigns using Salesforce.\n');
  const r = verifyFacts('<p>Operated 40 warehouses using Salesforce.</p>', {
    sourcePaths: [source], configPath: join(dir, 'cv-facts.json'),
  });
  assert.equal(r.verdict, 'warn');
  assert.deepEqual(r.invented, []);
  assert.deepEqual(r.unverifiableCounts, ['40 warehouses']);
});

test('a shared modifier does not make an unlisted count look compared (review)', (t) => {
  // CodeRabbit on #9688: a shared modifier ("regional") made an unlisted count
  // look like one the sources state, so it routed to the blocking list.
  const dir = mkdtempSync(join(tmpdir(), 'cv-unread-counts-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const source = join(dir, 'cv.md');
  writeFileSync(source, '# Jane Doe\n\n- Led 3 regional squads.\n- Ran campaigns using Salesforce.\n');
  const opts = { sourcePaths: [source], configPath: join(dir, 'cv-facts.json') };
  const note = verifyFacts('<p>Led 3 regional warehouses using Salesforce.</p>', opts);
  assert.equal(note.verdict, 'warn');
  assert.deepEqual(note.invented, []);
  assert.deepEqual(note.unverifiableCounts, ['3 regional warehouses']);
  const inflated = verifyFacts('<p>Led 30 regional squads using Salesforce.</p>', opts);
  assert.equal(inflated.verdict, 'block');
  assert.deepEqual(inflated.invented, ['30 regional squads']);
});

test('the note names the counted noun, not the final word (review)', () => {
  const printed = [];
  printFactWarnings({ unverifiableCounts: ['40 warehouses successfully'] }, (line) => printed.push(line));
  assert.ok(printed.some((line) => line.includes('no source counts warehouses')), JSON.stringify(printed));
});

test('#9684: an invented count whose noun no source counts is reported, not blocked', (t) => {
  // The repro from the issue: two bullets the source backs, one bullet backed
  // by nothing. "40 warehouses" shares no noun with the sources, so it is not
  // compared and not blocked — but it is printed, which is the whole ask.
  const html = `<!DOCTYPE html><html lang="en"><body>
<h1>Jane Doe</h1>
<ul>
<li>Author and publisher of 25 open source plugins for an e-commerce framework.</li>
<li>Led a team of 25 developers across four simultaneous projects.</li>
<li>Operated 40 warehouses across the region.</li>
</ul>
</body></html>`;
  const r = verifyFacts(html, sourceDir(t));
  assert.equal(r.verdict, 'warn');
  assert.deepEqual(r.invented, []);
  assert.deepEqual(r.unverifiableCounts, ['40 warehouses']);
  const printed = [];
  printFactWarnings(r, (line) => printed.push(line));
  assert.ok(
    printed.some((line) => line.includes('this CV states "40 warehouses"; no source counts warehouses')),
    `the note names the claim and its noun: ${JSON.stringify(printed)}`,
  );
});

test('#9684: the second check reports only the counts it adds', (t) => {
  const first = verifyFacts(CV(25), sourceDir(t));
  const second = verifyFacts(CV(25).replace('</ul>', '<li>Operated 40 warehouses across the region.</li></ul>'), sourceDir(t));
  const fresh = newFactWarnings(first, second);
  assert.equal(fresh?.unverifiableCounts?.includes('40 warehouses'), true);
  assert.equal(newFactWarnings(second, second), null, 'the same document adds nothing');
});

// --- Review of #9672: what the lexicon-free reading had to fix before entry ---

/** Write one source per entry and return the options that read them. */
function fileSources(t, files) {
  const dir = mkdtempSync(join(tmpdir(), 'cv-unread-review-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const sourcePaths = Object.entries(files).map(([name, text]) => {
    const path = join(dir, name);
    writeFileSync(path, text);
    return path;
  });
  return { sourcePaths, configPath: join(dir, 'cv-facts.json') };
}

test('an unread source count is read per file, not on the joined source text', (t) => {
  // unreadCountClaims() strips markup, and stripMarkup() runs latexBody on the
  // text it is given. On the join of every source, a "\documentclass" left by
  // one file (a preamble with no \begin{document} — per-file latexBody returns
  // it whole) turned the others into LaTeX text and cut each line at "%":
  // cv.md's "grew 60% and shipped 25 plugins" lost the plugins count, so the
  // inflated restatement passed for want of a phrase to compare with.
  const opts = fileSources(t, {
    'cv.md': '# Jane Doe\n\n- Grew 60% and shipped 25 plugins.\n- Led a team of 25 developers.\n',
    'preamble.tex': '\\documentclass{article}\n\\usepackage{geometry}\n',
  });
  assert.equal(verifyFacts('<p>Shipped 25 plugins.</p><p>Led a team of 25 developers.</p>', opts).verdict, 'pass');
  const inflated = verifyFacts('<p>Shipped 33 plugins.</p><p>Led a team of 25 developers.</p>', opts);
  assert.equal(inflated.verdict, 'block');
  assert.deepEqual(inflated.invented, ['33 plugins']);
});

test('a Markdown link around the counted noun is read as its label', (t) => {
  // "Published 25 [plugins](https://…)." puts brackets between the number and
  // its noun, so the source yielded no count while the same sentence without
  // the link did: the inflated target passed.
  assert.deepEqual(unreadCountClaims('Published 25 [plugins](https://example.invalid/plugins).').map(({ claim }) => claim),
    ['25 plugins']);
  const opts = fileSources(t, {
    'cv.md': '# Jane Doe\n\n- Published 25 [plugins](https://example.invalid/plugins).\n- Led a team of 25 developers.\n',
  });
  assert.equal(verifyFacts('<p>Published 25 plugins.</p>', opts).verdict, 'pass');
  const inflated = verifyFacts('<p>Published 33 plugins.</p>', opts);
  assert.equal(inflated.verdict, 'block');
  assert.deepEqual(inflated.invented, ['33 plugins']);
});

test('unread counts keep the assertion filters the lexicon path applies', (t) => {
  // "Your team maintains 33 plugins" is a figure about the addressed employer
  // and "this role requires 7 dashboards" cites the posting: neither asserts
  // anything about the candidate. A personal claim still needs its source.
  const opts = fileSources(t, {
    'cv.md': '# Jane Doe\n\n- Maintains 25 plugins for good.\n- Built 25 dashboards for good.\n- Led a team of 25 developers.\n',
  });
  assert.equal(verifyFacts('<p>Your team maintains 33 plugins.</p><p>Led a team of 25 developers.</p>', opts).verdict, 'pass');
  assert.equal(verifyFacts('<p>This role requires 7 dashboards.</p><p>Led a team of 25 developers.</p>', opts).verdict, 'pass');
  const personal = verifyFacts('<p>I maintain 33 plugins.</p><p>Led a team of 25 developers.</p>', opts);
  assert.equal(personal.verdict, 'block');
  assert.deepEqual(personal.invented, ['33 plugins']);
});

test('a shared modifier does not back an unread count; the counted noun does', (t) => {
  // cv.md "Hired 25 open roles" and CV "Built 25 open source plugins" share
  // only the modifier "open". A modifier is not a counted noun, so the two
  // counts are not compared: the CV count is a note (#9684), not a block on
  // the word "open". The counted noun has to agree — singular and plural
  // count as the same noun — and the same noun still backs a phrase or an
  // inflation.
  const opts = fileSources(t, {
    'cv.md': '# Jane Doe\n\n- Hired 25 open roles.\n- Led a team of 25 developers.\n',
  });
  const unlisted = verifyFacts('<p>Built 25 open source plugins.</p>', opts);
  assert.equal(unlisted.verdict, 'warn');
  assert.deepEqual(unlisted.invented, []);
  assert.deepEqual(unlisted.unverifiableCounts, ['25 open source plugins']);
  assert.equal(verifyFacts('<p>Built 25 roles.</p>', opts).verdict, 'pass');
  const inflated = verifyFacts('<p>Built 30 roles.</p>', opts);
  assert.equal(inflated.verdict, 'block');
  assert.deepEqual(inflated.invented, ['30 roles']);

  const plural = fileSources(t, {
    'cv.md': '# Jane Doe\n\n- Shipped 25 legacy plugins.\n- Led a team of 25 developers.\n',
  });
  assert.equal(verifyFacts('<p>Shipped 25 legacy plugin.</p>', plural).verdict, 'pass');
});

test('a plan in the answers supports its unread count, and a past claim does not', (t) => {
  const opts = fileSources(t, {
    'cv.md': '# Jane Doe\n\n- Maintains 25 plugins for good.\n- Led a team of 25 developers.\n',
  });
  const letter = (sentence) => `<p>Led a team of 25 developers.</p><p>${sentence}</p>`;
  const planTexts = ['I will publish 3 plugins.'];
  assert.equal(verifyFacts(letter('I will publish 3 plugins.'), { ...opts, planTexts }).verdict, 'pass');
  const absent = verifyFacts(letter('I will publish 3 plugins.'), opts);
  assert.equal(absent.verdict, 'block');
  assert.deepEqual(absent.invented, ['3 plugins']);
  const wrongNumber = verifyFacts(letter('I will publish 4 plugins.'), { ...opts, planTexts });
  assert.equal(wrongNumber.verdict, 'block');
  assert.deepEqual(wrongNumber.invented, ['4 plugins']);
  // Answers never support past experience, whatever they state.
  const past = verifyFacts(letter('I published 3 plugins.'), { ...opts, planTexts: ['I published 3 plugins.'] });
  assert.equal(past.verdict, 'block');
  assert.deepEqual(past.invented, ['3 plugins']);
});

test('a spelled-out count is normalized on the unread path too', (t) => {
  assert.deepEqual(unreadCountClaims('Published twenty-five plugins.').map(({ claim }) => claim), ['25 plugins']);
  const opts = fileSources(t, {
    'cv.md': '# Jane Doe\n\n- Published twenty-five plugins.\n- Led a team of 25 developers.\n',
  });
  assert.equal(verifyFacts('<p>Published 25 plugins.</p>', opts).verdict, 'pass');
  const inflated = verifyFacts('<p>Published 33 plugins.</p>', opts);
  assert.equal(inflated.verdict, 'block');
  assert.deepEqual(inflated.invented, ['33 plugins']);
});

test('a grouping period is a separator, not a decimal, as in normalizeClaim', (t) => {
  assert.deepEqual(unreadCountClaims('Published 1.200 widgets.').map(({ claim }) => claim), ['1200 widgets']);
  assert.deepEqual(unreadCountClaims('Published 1.5 widgets.').map(({ claim }) => claim), ['1.5 widgets']);
  const opts = fileSources(t, {
    'cv.md': '# Jane Doe\n\n- Published 1,200 widgets.\n- Led a team of 25 developers.\n',
  });
  assert.equal(verifyFacts('<p>Published 1.200 widgets.</p>', opts).verdict, 'pass');
  const inflated = verifyFacts('<p>Published 1.300 widgets.</p>', opts);
  assert.equal(inflated.verdict, 'block');
  assert.deepEqual(inflated.invented, ['1300 widgets']);
});

test('a hyphenated digit-word count reads as the words a source writes', (t) => {
  assert.deepEqual(unreadCountClaims('Ran 2-week sprints.').map(({ claim }) => claim), ['2 week sprints']);
  const opts = fileSources(t, {
    'cv.md': '# Jane Doe\n\n- Ran 2-week sprints.\n- Led a team of 25 developers.\n',
  });
  assert.equal(verifyFacts('<p>Ran 2 week sprints.</p>', opts).verdict, 'pass');
});

// --- Review round two: the noun, not the word that trails it ---

test('a trailing adverb is not the counted noun', (t) => {
  // "Shipped 25 plugins successfully" reads [plugins, successfully]: the
  // adverb is not what was counted, so the truthful target is not blocked on it.
  const opts = fileSources(t, {
    'cv.md': '# Jane Doe\n\n- Shipped 25 plugins successfully.\n- Led a team of 25 developers.\n',
  });
  assert.equal(verifyFacts('<p>Shipped 25 plugins.</p>', opts).verdict, 'pass');
  const inflated = verifyFacts('<p>Shipped 33 plugins.</p>', opts);
  assert.equal(inflated.verdict, 'block');
  assert.deepEqual(inflated.invented, ['33 plugins']);
});

test('a trailing participle is stepped over, not taken as a shared noun', (t) => {
  // "25 dashboards built" and "25 scripts built" both end in "built". The
  // participle is not a countable noun candidate: the counted nouns differ
  // (dashboard vs script), so the two counts are not compared — a note, not
  // a block on the shared word "built". The same noun with another number
  // still blocks.
  const opts = fileSources(t, {
    'cv.md': '# Jane Doe\n\n- Shipped 25 dashboards built.\n- Led a team of 25 developers.\n',
  });
  const other = verifyFacts('<p>Ran 25 scripts built.</p>', opts);
  assert.equal(other.verdict, 'warn');
  assert.deepEqual(other.invented, []);
  assert.equal(verifyFacts('<p>Shipped 25 dashboards built.</p>', opts).verdict, 'pass');
  const inflated = verifyFacts('<p>Shipped 33 dashboards built.</p>', opts);
  assert.equal(inflated.verdict, 'block');
  assert.deepEqual(inflated.invented, ['33 dashboards built']);
});

test('singular and plural are the same word when a phrase is brought into comparison', (t) => {
  // "Built 1 plugin" and "Built 33 plugins" are the same phrase; with the
  // comparison keyed on raw words they shared none, so the inflated count was
  // never compared.
  const opts = fileSources(t, {
    'cv.md': '# Jane Doe\n\n- Built 1 plugin.\n- Led a team of 25 developers.\n',
  });
  const inflated = verifyFacts('<p>Built 33 plugins.</p>', opts);
  assert.equal(inflated.verdict, 'block');
  assert.deepEqual(inflated.invented, ['33 plugins']);
});

test('a forward marker licenses only the counts that come after it', (t) => {
  // clauseBounds() does not split at a bare "and", so "I published 3 plugins
  // and will publish more" is one clause and the later "will" made the whole
  // clause a plan. The marker has to precede the count it is read for.
  const opts = fileSources(t, {
    'cv.md': '# Jane Doe\n\n- Published 25 plugins.\n- Led a team of 25 developers.\n',
  });
  const planTexts = ['I will publish 3 plugins.'];
  const past = verifyFacts('<p>Led a team of 25 developers.</p><p>I published 3 plugins and will publish more.</p>', { ...opts, planTexts });
  assert.equal(past.verdict, 'block');
  assert.deepEqual(past.invented, ['3 plugins']);
  assert.equal(verifyFacts('<p>Led a team of 25 developers.</p><p>I will publish 3 plugins.</p>', { ...opts, planTexts }).verdict, 'pass');
});

test('a colon label is not a ratio: Published: 33 plugins still blocks', (t) => {
  // The ratio exemption used to fire on any ": " before the number, so the
  // colon of a label dropped the count before comparison.
  const opts = fileSources(t, {
    'cv.md': '# Jane Doe\n\n- Published 25 plugins.\n- Led a team of 25 developers.\n',
  });
  assert.deepEqual(unreadCountClaims('Published: 33 plugins.').map(({ claim }) => claim), ['33 plugins']);
  const inflated = verifyFacts('<p>Published: 33 plugins.</p>', opts);
  assert.equal(inflated.verdict, 'block');
  assert.deepEqual(inflated.invented, ['33 plugins']);
});

test('a numeric range keeps its count: 10-15 warehouses is read as 15 warehouses', (t) => {
  // The version exemption fired on any dash, so the second number of a range
  // was dropped too. A hyphen after a LETTER is a version name (GPT-4); after
  // a digit it is a range.
  const opts = fileSources(t, { 'cv.md': '# Jane Doe\n\n- Ran campaigns using Salesforce.\n' });
  assert.deepEqual(unreadCountClaims('Led 10-15 warehouses.').map(({ claim }) => claim), ['15 warehouses']);
  const r = verifyFacts('<p>Led 10-15 warehouses using Salesforce.</p>', opts);
  assert.equal(r.verdict, 'warn');
  assert.ok(r.unverifiableCounts.includes('15 warehouses'));
});

test('a scope count is compared when a source counts the same noun', (t) => {
  // "over" no longer exempts the count outright: with a source that counts
  // plugins the number is compared (and a different one blocks).
  const opts = fileSources(t, {
    'cv.md': '# Jane Doe\n\n- Published 25 plugins.\n- Led a team of 25 developers.\n',
  });
  const inflated = verifyFacts('<p>Published over 33 plugins.</p>', opts);
  assert.equal(inflated.verdict, 'block');
  assert.deepEqual(inflated.invented, ['33 plugins']);
  assert.equal(verifyFacts('<p>Published over 25 plugins.</p>', opts).verdict, 'pass');
});

test('a quantity word is not a scope phrase: over 40 warehouses is noted, across 3 regions is not', (t) => {
  // "over" and "to" state a quantity ("over 40 warehouses", "up to 40
  // warehouses"), not a location the sources could not compare: the note must
  // see them. "across 3 regions" keeps the scope exemption.
  const opts = fileSources(t, { 'cv.md': '# Jane Doe\n\n- Ran campaigns using Salesforce.\n' });
  const over = verifyFacts('<p>Operated over 40 warehouses using Salesforce.</p>', opts);
  assert.equal(over.verdict, 'warn');
  assert.deepEqual(over.unverifiableCounts, ['40 warehouses']);
  const upTo = verifyFacts('<p>Grew the programme to up to 40 warehouses using Salesforce.</p>', opts);
  assert.equal(upTo.verdict, 'warn');
  assert.deepEqual(upTo.unverifiableCounts, ['40 warehouses']);
  const region = verifyFacts('<p>Grew pipeline using Salesforce across 3 regions.</p>', opts);
  assert.equal(region.verdict, 'pass');
  assert.deepEqual(region.unverifiableCounts, []);
  assert.deepEqual(
    unreadCountClaims('Operated over 40 warehouses.').map(({ claim, scopeCount }) => [claim, scopeCount]),
    [['40 warehouses', false]],
  );
});
