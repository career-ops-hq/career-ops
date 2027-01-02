// tests/localized-guardrails.test.mjs — every localized source-exclusivity rule
// names all the sources in the English table.
//
// #2395: "the ONLY sources" bounds nothing unless it says which files those are,
// and most localized tables list three of the eight. The names come from the
// English table, so a source added there must reach every locale's rule. File
// names stay in English in every translation, so this survives one.
//
// tests/prompt-rules-contract.test.mjs checks that the guardrails are there.

import { existsSync, readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { pass, fail, ROOT } from './helpers.mjs';

console.log('\nlocalized source-exclusivity rules');

const read = (...path) => readFileSync(join(ROOT, 'modes', ...path), 'utf8').replace(/\r\n/g, '\n');
const sourcesTable = read('_shared.md').match(/## Sources of Truth \(EXCLUSIVE\)\n[\s\S]*?\n(\| File \|[\s\S]*?)\n\n/)?.[1] ?? '';
const sourceNames = sourcesTable.split('\n').slice(2).map((row) => row.split('|')[1]?.trim()).filter(Boolean);

const unnamedSources = [];
for (const { name } of readdirSync(join(ROOT, 'modes'), { withFileTypes: true }).filter((entry) => entry.isDirectory())) {
  if (!existsSync(join(ROOT, 'modes', name, '_shared.md'))) continue;
  const lines = read(name, '_shared.md').split('\n');
  const rule = lines[lines.indexOf('<!-- guardrail:source-exclusivity -->') + 1];
  const missing = sourceNames.filter((source) => !rule.includes(source));
  if (missing.length) unnamedSources.push(`modes/${name}/_shared.md (${missing.join(', ')})`);
}
if (sourceNames.length < 6) {
  fail(`could not read the Sources of Truth table in modes/_shared.md (found ${sourceNames.length} rows)`);
} else if (unnamedSources.length === 0) {
  pass(`every localized source-exclusivity rule names all ${sourceNames.length} sources in the English table`);
} else {
  fail(`localized source-exclusivity rules leave sources unnamed: ${unnamedSources.join('; ')}`);
}
