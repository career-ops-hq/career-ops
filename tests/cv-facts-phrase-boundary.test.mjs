import test from 'node:test';
import assert from 'node:assert/strict';
import { auditClaims } from '../verify-cv-facts.mjs';

// A configured phrase used to be matched with a plain `includes`, so a short
// entry fired from inside an unrelated word: "TOC" matched "s(toc)k", "NGA"
// matched "e(nga)gement", "IB" matched "flex(ib)le". That made acronyms —
// exactly what a user needs to forbid when the phrase is an internal system
// name — impossible to configure. The match is now anchored at the start of a
// word and left open at the end.

function fires(phrase, text) {
  return auditClaims(text, '', { forbidden_phrases: [phrase] }).forbidden.length > 0;
}

test('a short entry does not fire from inside an unrelated word', () => {
  assert.equal(fires('TOC', 'Managed stock levels across the estate.'), false);
  assert.equal(fires('NGA', 'Drove engagement across business divisions.'), false);
  assert.equal(fires('IB', 'Built a flexible platform.'), false);
  assert.equal(fires('EUS', 'Zeus was the platform codename.'), false);
});

test('a short entry still fires as a word, including its plural', () => {
  assert.equal(fires('TOC', 'Reported through TOC dashboards.'), true);
  assert.equal(fires('TOC', 'Reported through TOCs weekly.'), true);
});

test('a configured stem still catches its inflections', () => {
  // The right side stays open on purpose: a user who forbids "patent" to catch
  // "patented" keeps that behaviour.
  assert.equal(fires('patent', 'We patented the approach.'), true);
  assert.equal(fires('leverage', 'I leveraged the platform.'), true);
});

test('matching stays case-insensitive, so an internal name is caught however it was capitalized', () => {
  assert.equal(fires('ADANA', 'Delivered the Adana platform.'), true);
  assert.equal(fires('adana', 'Delivered the ADANA platform.'), true);
});

test('an entry that does not start with a word character is matched as written', () => {
  // A word boundary in front of "$" would never hold.
  assert.equal(fires('$8.8M', 'The contract was $8.8M a year.'), true);
  assert.equal(fires('$8.8M', 'The contract was $6.0M a year.'), false);
});

test('a multi-word and a hyphenated phrase keep matching', () => {
  assert.equal(fires('self-starter', 'I am a self-starter.'), true);
  assert.equal(fires('Fortune 500', 'Served Fortune 500 clients.'), true);
  assert.equal(fires('Fortune 500', 'Served enterprise clients.'), false);
});

test('an empty or whitespace entry never fires', () => {
  assert.equal(fires('', 'Any text at all.'), false);
  assert.equal(auditClaims('Any text.', '', { forbidden_phrases: ['', null, undefined] }).forbidden.length, 0);
});

test('warn_phrases uses the same boundary rule as forbidden_phrases', async () => {
  const { verifyFacts } = await import('../verify-cv-facts.mjs');
  const { mkdtempSync, writeFileSync, mkdirSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const root = mkdtempSync(join(tmpdir(), 'cv-facts-boundary-'));
  try {
    mkdirSync(join(root, 'config'));
    const configPath = join(root, 'config', 'cv-facts.json');
    writeFileSync(configPath, JSON.stringify({
      allow_metrics: [], allow_facts: [], allow_swaps: [],
      forbidden_phrases: [], warn_phrases: ['TOC'],
    }));
    const cv = join(root, 'cv.md');
    writeFileSync(cv, '- Managed stock levels across the estate\n');
    const clean = verifyFacts('Managed stock levels across the estate', { sourcePaths: [cv], configPath });
    assert.equal(clean.warnings.some((w) => String(w).includes('TOC')), false);
    const hit = verifyFacts('Reported through TOC dashboards', { sourcePaths: [cv], configPath });
    assert.equal(hit.warnings.some((w) => String(w).includes('TOC')), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
