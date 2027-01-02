// tests/token-optimizer.test.mjs — Unit tests for opt-in Caveman compression
// and context-budget integration.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildCavemanOutputRule,
  cavemanCompressMarkdown,
  isCavemanEnabled,
  pruneHeadlessOfertaSections,
  resolveCavemanMode,
} from '../lib/token-optimizer.mjs';
import { buildBudgetedPrompt } from '../lib/context-budget.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

test('resolveCavemanMode is opt-in by default and honors env precedence and aliases', () => {
  assert.equal(resolveCavemanMode({}), 'off');
  assert.equal(isCavemanEnabled({}), false);
  assert.equal(resolveCavemanMode({ CAREER_OPS_CAVEMAN: '0' }), 'off');
  assert.equal(resolveCavemanMode({ CAREER_OPS_CAVEMAN: 'off' }), 'off');
  assert.equal(resolveCavemanMode({ CAVEMAN_DEFAULT_MODE: 'manual' }), 'off');
  assert.equal(resolveCavemanMode({ CAREER_OPS_CAVEMAN: 'caveman' }), 'caveman');
  assert.equal(resolveCavemanMode({ CAREER_OPS_CAVEMAN: 'ultra' }), 'ultracave');
  assert.equal(resolveCavemanMode({ CAREER_OPS_CAVEMAN: 'ultracave', CAVEMAN_DEFAULT_MODE: 'off' }), 'ultracave');
  assert.equal(isCavemanEnabled({ CAREER_OPS_CAVEMAN: 'caveman' }), true);
  assert.equal(isCavemanEnabled({ CAREER_OPS_CAVEMAN: 'false' }), false);
  assert.equal(resolveCavemanMode({ CAREER_OPS_CAVEMAN: 'unknown-value' }), 'off');
});

test('cavemanCompressMarkdown shrinks prose while preserving code, quotes, headings, URLs, and negations verbatim', () => {
  const sample = [
    '---',
    'name: sample-doc',
    '---',
    '',
    '## Scoring System',
    '',
    '═══════════════════════════════════════════════════════',
    'You should always make sure to run the verification script in order to check that the output is valid.',
    'Furthermore, it is important to note that you must NEVER invent metrics or drop not/no/only rules.',
    'Keep exact status "Proceed with Caution" and URL https://openrouter.ai/api/v1/models intact.',
    'Inline command `node reserve-report-num.mjs --release 001` stays untouched.',
    '',
    '```bash',
    '# Comment inside fenced block must survive byte-for-byte',
    'node verify-cv-facts.mjs   --strict "the exact spacing"',
    '```',
  ].join('\n');

  const res = cavemanCompressMarkdown(sample, { mode: 'caveman' });
  assert.ok(res.afterTokens < res.beforeTokens, `expected token reduction (${res.beforeTokens} -> ${res.afterTokens})`);
  assert.ok(res.savedTokens > 15);
  assert.ok(res.text.includes('## Scoring System'));
  assert.ok(res.text.includes('"Proceed with Caution"'));
  assert.equal(res.text.match(/https?:\/\/\S+/)?.[0], 'https://openrouter.ai/api/v1/models');
  assert.ok(res.text.includes('`node reserve-report-num.mjs --release 001`'));
  assert.ok(res.text.includes('# Comment inside fenced block must survive byte-for-byte'));
  assert.ok(res.text.includes('node verify-cv-facts.mjs   --strict "the exact spacing"'));
  assert.ok(res.text.includes('NEVER'));
  assert.ok(res.text.includes('not/no/only'));
  assert.ok(!res.text.includes('══════════'));

  // Indented fenced code blocks (e.g. modes/pdf.md) must also stay verbatim.
  const indentedSample = [
    '- Step 1:',
    '  ```bash',
    '  echo "You should always utilize the tool in order to test"',
    '  ```',
    '- Outside prose should still utilize shorter wording.',
  ].join('\n');
  const indentedRes = cavemanCompressMarkdown(indentedSample, { mode: 'caveman' });
  assert.ok(indentedRes.text.includes('echo "You should always utilize the tool in order to test"'));
  assert.ok(indentedRes.text.includes('- Outside prose should still use shorter wording.'));

  // CRLF fenced code blocks (Windows line endings) must also stay verbatim,
  // including unquoted prose inside the fence and matching delimiter length.
  const crlfSample = [
    '- Step 1:',
    '  ````markdown',
    '  Please utilize the tool in order to verify output.',
    '  ```',
    '  inner backticks do not close outer fence',
    '  ````',
    '- Outside prose should still utilize shorter wording.',
  ].join('\r\n');
  const crlfRes = cavemanCompressMarkdown(crlfSample, { mode: 'caveman' });
  assert.ok(crlfRes.text.includes('Please utilize the tool in order to verify output.'));
  assert.ok(crlfRes.text.includes('inner backticks do not close outer fence'));
  assert.ok(crlfRes.text.includes('- Outside prose should still use shorter wording.'));
});

test('compression preserves code spans delimited by matching backtick runs', () => {
  const literal = '``the literal `in order to`  label``';
  const triple = '```the literal ``in order to``  label```';
  for (const mode of ['caveman', 'ultracave']) {
    assert.equal(cavemanCompressMarkdown(`In order to test, emit ${literal} and ${triple}.`, { mode }).text,
      `to test, emit ${literal} and ${triple}.`);
  }
});

test('compression preserves a code span across lines of one paragraph', () => {
  for (const eol of ['\n', '\r\n']) {
    const literal = `\`the label${eol}in order to compare\``;
    assert.equal(cavemanCompressMarkdown(`In order to test, emit ${literal}.`).text, `to test, emit ${literal}.`);
  }
});

test('unmatched backticks leave prose compressible and do not consume a valid span', () => {
  const input = 'Keep unmatched `` in order to demonstrate `the exact  status`.\n\n'
    + 'In order to start a new paragraph, another `` follows.';
  assert.equal(cavemanCompressMarkdown(input).text,
    'Keep unmatched `` to demonstrate `the exact  status`.\n\n'
    + 'to start new paragraph, another `` follows.');
});

test('a stray backtick does not pair with one in the next block', () => {
  const lf = (text) => text.replaceAll('\r', ''); // A prose line loses its CR.
  for (const mode of ['caveman', 'ultracave']) {
    for (const eol of ['\n', '\r\n']) {
      for (const [before, next] of [
        ['', '## '], ['- ', '- '], ['1. ', '2. '], ['', '> '], ['> ', '> ## '], ['> ', '> - '], ['2. ', '3. '], ['- ', '2. '], ['## ', ''],
      ]) {
        const literal = [`${before}One stray \` marker.`, `${next}Keep \`in order to\` literal.`].join(eol);
        assert.equal(lf(cavemanCompressMarkdown(literal, { mode }).text), lf(literal), JSON.stringify(literal));
        // Two stray ones: nothing between them is code, so the prose is compressed and a heading stays one.
        const prose = [`${before}Stray \` in order to test.`, `${next}Keep the \` marker.`].join(eol);
        const { text } = cavemanCompressMarkdown(prose, { mode });
        assert.match(text, before.startsWith('#') ? /^## Stray ` in order to test\./ : /Stray ` to test\./, JSON.stringify(prose));
      }
    }
  }
  // So do two rows of a table.
  for (const table of ['| One ` | two |\n| --- | :-: |\n| Keep `in order to` | x |', 'One ` | two\n--- | ---\nthree ` | four\nfive | `in order to`',
    '- | One ` | two |\n  |---|---|\n  | `in order to` | x |']) {
    const prose = `${table}\n| In order to test | \` |`;
    assert.equal(cavemanCompressMarkdown(prose).text, prose.replace('In order to test', 'to test'), table);
  }
  // A fence, a rule and a line under a heading end the block too.
  for (const between of ['```\ncode\n```', '***', '---', '===']) {
    const text = `Stray \` in order to test.\n${between}\nOne more \` here.`;
    assert.equal(cavemanCompressMarkdown(text).text, text.replace('in order to', 'to'), between);
  }
});

test('a span on one line wins over a stray backtick on the line above it', () => {
  const text = 'One stray ` marker.\nKeep `in order to` literal.';
  assert.equal(cavemanCompressMarkdown(text).text, text);
});

test('a span over a line break is kept when a span on one line starts inside it', () => {
  const text = 'Emit ``the label\nin order to compare `x`` and `tail`.';
  assert.equal(cavemanCompressMarkdown(text).text, text);
});

test('a code span over a soft line break is kept in a list item and in a quote', () => {
  for (const [first, second] of [['- ', '  '], ['> ', '> '], ['> - ', '>   '], ['- > ', '  > '], ['- > ', ''], ['-\t', '\t'],
    // Marks that open nothing in the middle of a paragraph.
    ['', '| '], ['', '2. '], ['- ', '  2. '], ['', '    - '], ['> ', '=== '], ['', '#']]) {
    const text = `${first}Emit \`the label\n${second}in order to compare\`.`;
    assert.equal(cavemanCompressMarkdown(text).text, text, JSON.stringify(text));
  }
});

test('pruneHeadlessOfertaSections strips tool-only sections while keeping safety gates, DEAD_POSTING, market boundary, and all A-H report rules', () => {
  const rawOferta = readFileSync(join(ROOT, 'modes', 'oferta.md'), 'utf-8');
  const { text, prunedSections } = pruneHeadlessOfertaSections(rawOferta);

  assert.ok(prunedSections.length >= 4, `expected >=4 pruned sections, got ${prunedSections.join(', ')}`);
  assert.ok(!text.includes('node browser-extract.mjs <url>'), 'Liveness CLI instructions should be pruned');
  assert.ok(!text.includes('## Bounded Research Budget'));
  assert.ok(!text.includes('### 1b. Embed ATS keyword coverage'));
  assert.ok(text.includes('---DEAD_POSTING---'), 'DEAD_POSTING closure handoff must survive');
  assert.ok(text.includes('## Blacklist gate (#1742)'), 'Blacklist gate must survive');

  for (const required of [
    '## Integrity gate (always)',
    '## Dealbreaker gate',
    '## Agency confirmation gate (#1596, #4359)',
    '## Step 0 — Archetype Detection',
    '## Block A — Role Summary',
    '## Block B — Match with CV',
    '## Block G — Posting Legitimacy',
    '## Verdict (lead)',
    '## Risk Summary',
    '## Score Evidence',
    '## H) Draft Application Answers (draft)',
    '## Machine Summary',
  ]) {
    assert.ok(text.includes(required), `pruned oferta.md lost required section: ${required}`);
  }

  // Market-layer delimiter and regional preamble after Post-evaluation must never be cut.
  const withMarket = [
    rawOferta,
    '',
    '--- MARKET CONTEXT (canonical scoring rules still apply) ---',
    'Apply these regional overrides only when the hiring entity is in India.',
    '',
    '## Regional Overrides',
    'Keep regional rules intact.',
  ].join('\n');
  const marketResult = pruneHeadlessOfertaSections(withMarket);
  assert.ok(marketResult.text.includes('--- MARKET CONTEXT (canonical scoring rules still apply) ---'));
  assert.ok(marketResult.text.includes('Apply these regional overrides only when the hiring entity is in India.'));
  assert.ok(marketResult.text.includes('Keep regional rules intact.'));
});

test('buildBudgetedPrompt preserves default output and compacts system instructions without altering CV or JD when opted in', () => {
  const shared = readFileSync(join(ROOT, 'modes', '_shared.md'), 'utf-8');
  const oferta = readFileSync(join(ROOT, 'modes', 'oferta.md'), 'utf-8');
  const cv = '# Exact Candidate\n\n### Acme Corp — Austin, TX\n- Reduced latency by 42.7% across 19 services in order to save cost.';
  const jd = 'We are looking for a Staff Engineer who will basically utilize Rust and Kubernetes in order to scale.';

  const defaultRun = buildBudgetedPrompt({
    sharedContent: shared,
    ofertaContent: oferta,
    cvContent: cv,
    jdText: jd,
    jdInContext: true,
  });

  const baseline = buildBudgetedPrompt({
    sharedContent: shared,
    ofertaContent: oferta,
    cvContent: cv,
    jdText: jd,
    jdInContext: true,
    noCompress: true,
  });

  assert.equal(defaultRun.contextBody, baseline.contextBody, 'default buildBudgetedPrompt must stay byte-identical');
  assert.equal(typeof defaultRun.budgetReport.neededMaxTokens, 'number');

  const optimized = buildBudgetedPrompt({
    sharedContent: shared,
    ofertaContent: oferta,
    cvContent: cv,
    jdText: jd,
    jdInContext: true,
    cavemanMode: 'caveman',
    pruneGenerationSections: true,
    headlessToolless: true,
  });

  assert.ok(
    optimized.budgetReport.afterTokens < baseline.budgetReport.beforeTokens - 2500,
    `expected >2500 token savings, got ${baseline.budgetReport.beforeTokens} -> ${optimized.budgetReport.afterTokens}`
  );
  // Candidate CV and raw JD must NEVER be altered by Caveman compression.
  assert.ok(optimized.contextBody.includes(cv), 'cv.md must remain byte-exact');
  assert.ok(optimized.contextBody.includes(jd), 'JD text must remain byte-exact');
  assert.match(buildCavemanOutputRule('caveman'), /Caveman Output Rule/);
  assert.equal(buildCavemanOutputRule('off'), '');

  // Unknown market sections (e.g. modes/in/_shared.md) must survive proactive
  // generation-only pruning when under budget, while real allowlisted sections
  // outside fences are removed and fenced examples named "## Writing Style" survive.
  const fencedAndMarketShared = [
    shared,
    '',
    '## Example Template',
    '',
    '```markdown',
    '## Writing Style',
    'Keep this example heading and closing fence intact.',
    '```',
    '',
    '## Writing Style',
    '',
    'Real generation-only guidance that should be pruned.',
    '',
    '## Indian market rules (IMPORTANT)',
    '',
    'Notice periods of 60-90 days are standard; do not penalize.',
    '',
  ].join('\n');
  const fencedPrompt = buildBudgetedPrompt({
    sharedContent: fencedAndMarketShared,
    ofertaContent: oferta,
    cvContent: cv,
    jdText: jd,
    cavemanMode: 'caveman',
    pruneGenerationSections: true,
    headlessToolless: true,
  });
  assert.ok(
    fencedPrompt.contextBody.includes('Keep this example heading and closing fence intact.'),
    'fenced ## Writing Style example must survive proactive pruning'
  );
  assert.ok(
    !fencedPrompt.contextBody.includes('Real generation-only guidance that should be pruned.'),
    'real ## Writing Style section must be pruned'
  );
  assert.ok(
    fencedPrompt.contextBody.includes('## Indian market rules (IMPORTANT)'),
    'unknown market section must not be pruned by pruneGenerationSections'
  );
  assert.ok(
    fencedPrompt.contextBody.includes('Notice periods of 60-90 days'),
    'unknown market section body must survive'
  );
});
