// A competency tag that ends a bracketed group with a tool, as in
// "Cloud Infrastructure (AWS, Google Cloud, Azure)", blocked on "azure)":
// the comma split left the group's ")" on the last item (#9395).
//
// Run: node --test tests/verify-cv-facts-skill-brackets.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verifyFacts } from '../verify-cv-facts.mjs';

const tmp = mkdtempSync(join(tmpdir(), 'cv-skill-bracket-facts-'));
process.on('exit', () => rmSync(tmp, { recursive: true, force: true }));
const source = join(tmp, 'cv.md');
writeFileSync(source, `# Fixture Person

## Skills
- Cloud: AWS, Google Cloud, Azure, OCI
- AI: Claude, MCP
- Data: Spark, Databricks, Kafka
`);
const options = { sourcePaths: [source], configPath: join(tmp, 'absent.json') };

const tag = (text) => `<span class="competency-tag">${text}</span>`;
const blocked = (result) => result.unsupportedFacts.map((fact) => `${fact.kind}=${fact.value}`);

for (const text of [
  'Cloud Infrastructure (AWS, Google Cloud, Azure)',
  'AI Tooling (Claude, MCP)',
  'Data (Spark [Databricks], Kafka)',
  'Cloud Infrastructure [AWS, Azure]',
]) {
  test(`a sourced tool closing a bracketed group passes: ${text}`, () => {
    assert.deepEqual(blocked(verifyFacts(tag(text), options)), []);
  });
}

test('the same tag on a skills line passes', () => {
  const line = '<div class="skill-item"><span class="skill-category">Cloud: </span>Infrastructure (AWS, Azure)</div>';
  assert.deepEqual(blocked(verifyFacts(line, options)), []);
});

test('an unsourced tool closing a bracketed group still blocks, without the bracket', () => {
  assert.deepEqual(blocked(verifyFacts(tag('Cloud Infrastructure (AWS, Kubernetes)'), options)), ['tool=kubernetes']);
});
