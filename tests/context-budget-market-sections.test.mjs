// When a prompt does not fit, the budgeter trims sections of the shared modes by
// heading, and it knew only the headings of modes/_shared.md. A market's own rules
// were unknown, so they went first: with modes/zh all nine sections were cut, and
// "Austrian market rules (IMPORTANT)" went before the model-routing table.
// Run: node --test tests/context-budget-market-sections.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { compressSharedContext } from '../lib/context-budget.mjs';
import { MARKET_CONTEXT_MARK, assembleEvalModeText, resolveEvalModeFiles } from '../lib/eval-mode-files.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const MARKETS = readdirSync(join(ROOT, 'modes')).filter((name) => existsSync(join(ROOT, 'modes', name, '_shared.md')));
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8').trim();
const shared = (...markets) => assembleEvalModeText(
  resolveEvalModeFiles(ROOT, markets.map((name) => `modes/${name}`)), read).sharedContent;
const trim = (content, tokens = Number.MAX_SAFE_INTEGER) => compressSharedContext(content, tokens);

/**
 * The file's `## ` sections. A `## ` line inside a code fence is an example, not a
 * section: modes/ja/_shared.md shows a `## Writing Style` block to copy.
 */
function sectionsOf(text) {
  const sections = [''];
  let fence = null;
  for (const line of text.split(/(?<=\n)/)) {
    const marker = /^[ \t]*(`{3,}|~{3,})(.*)/.exec(line);
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = null;
    } else if (marker) {
      fence = marker[1];
    } else if (line.startsWith('## ')) {
      sections.push('');
    }
    sections[sections.length - 1] += line;
  }
  return sections;
}

test('every market set keeps its own rules, whatever has to go', () => {
  assert.ok(MARKETS.length > 20, `found ${MARKETS.length} market sets`);
  for (const market of MARKETS) {
    const { compressed, removed } = trim(shared(market));
    for (const heading of removed) {
      assert.match(heading, /\bATS\b|Writing Style|Voice DNA|Spend Tier|Company Type and (Compensation|Posted Pay)/i, `${market} lost "${heading}"`);
    }
    // What stays is the market's text, word for word.
    for (const section of sectionsOf(read(`modes/${market}/_shared.md`))) {
      const heading = /^## (.+)/.exec(section)?.[1].trim();
      if (!heading || !removed.includes(heading)) assert.ok(compressed.includes(section.trim()), `${market}: ${heading ?? 'text before the first heading'}`);
    }
  }
});

test('the model-routing table goes before a market rule', () => {
  assert.deepEqual(trim(shared('at'), 1).removed, ['Spend Tier (Model Routing)']);
  assert.ok(trim(shared('at')).compressed.includes('## Austrian market rules (IMPORTANT)'));
});

test('a translated writing section still goes first', () => {
  // Known by the English name in parentheses, then by "ATS".
  const { removed } = trim(shared('zh'));
  assert.deepEqual(removed.slice(0, 2), ['写作风格校准 (Writing Style Calibration)', '专业写作与 ATS 兼容性']);
});

test('a translated copy of the taxonomy under its earlier English name is still trimmable', () => {
  const { removed } = trim(shared('tr'));
  assert.ok(removed.some((heading) => heading.includes('(Company Type and Compensation Reliability)')), removed.join(', '));
});

test('the second market keeps its file label when the section before it goes', () => {
  const { compressed } = trim(shared('zh', 'de'));
  assert.ok(compressed.includes(`${MARKET_CONTEXT_MARK}[modes/de/_shared.md]\n`));
  assert.ok(compressed.includes('## Globale Regeln'));
});

test('an unknown heading in modes/_shared.md itself is still the first to go', () => {
  const { removed } = trim(`## Scoring System\nkeep\n\n## Something New\ncut\n${MARKET_CONTEXT_MARK}[modes/xx/_shared.md]\n## Something Local\nkeep\n`);
  assert.deepEqual(removed, ['Something New']);
});
