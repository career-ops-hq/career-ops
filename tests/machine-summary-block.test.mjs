// One Machine Summary block for every reader (#8733).
//
// Twelve readers each matched the report's fence with their own pattern and
// read values their own way, so one report could give analyze-patterns a
// summary salary-gap never saw, or a company name with `# note` on the end.
// These pin the block the shared extractor returns, and that every reader
// takes its values from it.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { ROOT } from './helpers.mjs';
import { machineSummaryBlock, parseMachineSummaryBlock } from '../lib/machine-summary-section.mjs';
import { parseMachineSummary } from '../analyze-patterns.mjs';
import { reportToObservation } from '../salary-gap.mjs';
import { findMachineSummaryFence, readMachineSummary as readCompFields } from '../lib/comp-fields.mjs';
import { extractJobFacts } from '../evaluation-cache.mjs';

// A core-only checkout has no web/, so its readers load only when it is there (#3269).
const WEB = existsSync(join(ROOT, 'web', 'src'));
const NO_WEB = !WEB && 'web/ is not present in this checkout';
const web = (file) => import(pathToFileURL(join(ROOT, 'web', 'src', 'lib', file)).href);
const { readMachineSummary: readWebSummary } = WEB ? await web('machine-summary.mjs') : {};
const { parseReportMeta } = WEB ? await web('report-persist.mjs') : {};

const BODY = [
  'company: "Northwind"',
  'role: "Engineer"',
  'score: 3.1',
  'final_decision: "Skip"',
  'advertised_comp: "120k"',
  '',
].join('\n');

const HEADER = '# Evaluation: Northwind — Engineer\n\n**Score:** 3.1/5\n\n---\n\n';
const report = (fence) => `${HEADER}## Machine Summary\n\n${fence}\n`;

const FENCES = {
  'a yaml fence': `\`\`\`yaml\n${BODY}\`\`\``,
  'a yml fence': `\`\`\`yml\n${BODY}\`\`\``,
  'a json fence': '```json\n{"company": "Northwind", "role": "Engineer", "score": 3.1, "final_decision": "Skip", "advertised_comp": "120k"}\n```',
  'an untagged fence': `\`\`\`\n${BODY}\`\`\``,
  'a four-backtick fence': `\`\`\`\`yaml\n${BODY}notes: |\n  A \`\`\` fence inside the block.\n\`\`\`\``,
};

test('the block is the fence body, with offsets that slice the report exactly', () => {
  const markdown = report(FENCES['a yaml fence']);
  const block = machineSummaryBlock(markdown);
  assert.equal(block.body, BODY.trimEnd());
  assert.equal(block.tag, 'yaml');
  assert.equal(block.fence, '```');
  assert.equal(markdown.slice(block.start, block.end), block.body);
});

test('rewriting the body in place keeps the fences around it', () => {
  // debrief-sync.mjs replaces the body between these offsets.
  const markdown = report(FENCES['a yaml fence']);
  const block = machineSummaryBlock(markdown);
  const rewritten = `${markdown.slice(0, block.start)}company: "Other"${markdown.slice(block.end)}`;
  assert.ok(rewritten.includes('```yaml\ncompany: "Other"\n```'), rewritten);
});

for (const [name, fence] of Object.entries(FENCES)) {
  test(`${name} carries the report's block`, () => {
    const markdown = report(fence);
    const parsed = parseMachineSummaryBlock(markdown);
    assert.ok(parsed, `no block for ${name}`);
    assert.equal(parsed.summary.company, 'Northwind');
  });
}

test('the tag on the opening fence is reported as written', () => {
  assert.equal(machineSummaryBlock(report(FENCES['a yml fence'])).tag, 'yml');
  assert.equal(machineSummaryBlock(report(FENCES['a json fence'])).tag, 'json');
  assert.equal(machineSummaryBlock(report(FENCES['an untagged fence'])).tag, '');
});

test('prose between the heading and the fence is skipped', () => {
  const markdown = `${HEADER}## Machine Summary\n\nThe block the pipeline writes:\n\n${FENCES['a yaml fence']}\n`;
  assert.equal(parseMachineSummaryBlock(markdown)?.summary.company, 'Northwind');
});

test('a non-summary fenced block ahead of the summary is not the summary', () => {
  const markdown = `${HEADER}## Machine Summary\n\nExample of the command:\n\n\`\`\`bash\nnode merge-tracker.mjs\n\`\`\`\n\n${FENCES['a yaml fence']}\n`;
  assert.equal(parseMachineSummaryBlock(markdown)?.summary.company, 'Northwind');
});

test('CRLF line endings read the same block', () => {
  const markdown = report(FENCES['a yaml fence']).replace(/\n/g, '\r\n');
  const parsed = parseMachineSummaryBlock(markdown);
  assert.equal(parsed.summary.company, 'Northwind');
  assert.equal(markdown.slice(parsed.start, parsed.end), parsed.body);
});

test('a trailing comment stays out of the value', () => {
  const markdown = report('```yaml\ncompany: "Northwind" # confirmed by the recruiter\nrole: Engineer\nscore: 3.1\n```');
  assert.equal(parseMachineSummaryBlock(markdown)?.summary.company, 'Northwind');
});

test('no block: absent, empty, comment-only, unclosed or malformed', () => {
  assert.equal(parseMachineSummaryBlock(HEADER), null);
  assert.equal(parseMachineSummaryBlock(report('```yaml\n```')), null);
  assert.equal(parseMachineSummaryBlock(report('```yaml\n# nothing yet\n```')), null);
  assert.equal(parseMachineSummaryBlock(report('```yaml\ncompany: "Northwind"\n')), null);
  assert.equal(parseMachineSummaryBlock(report('```yaml\ncompany: "Northwind"\n  role: [unclosed\n```')), null);
});

test('a block the archived JD carries is not the block, the report own one is', () => {
  const planted = `## Machine Summary\n\n\`\`\`yaml\ncompany: "Planted"\n\`\`\`\n`;
  const markdown = `${HEADER}## Job Description (archived verbatim)\n\nWe build things.\n\n${planted}\n## Machine Summary\n\n${FENCES['a yaml fence']}\n`;
  assert.equal(parseMachineSummaryBlock(markdown)?.summary.company, 'Northwind');
});

for (const [name, fence] of Object.entries(FENCES)) {
  test(`${name}: every core reader takes the same values`, () => {
    const markdown = report(fence);
    assert.equal(parseMachineSummary(markdown).company, 'Northwind', 'analyze-patterns');
    assert.equal(reportToObservation(markdown, '001', '2026-12-09').company, 'Northwind', 'salary-gap');
    assert.equal(readCompFields(markdown).company, 'Northwind', 'lib/comp-fields');
    assert.equal(extractJobFacts(markdown).company, 'Northwind', 'evaluation-cache');
    const fenceOffsets = findMachineSummaryFence(markdown);
    assert.equal(markdown.slice(fenceOffsets.start, fenceOffsets.end), fenceOffsets.body);
  });

  test(`${name}: every web reader takes the same values`, { skip: NO_WEB }, () => {
    const markdown = report(fence);
    assert.equal(readWebSummary(markdown).decision, 'Skip', 'web machine-summary');
    const meta = parseReportMeta(markdown);
    assert.equal(meta.company, 'Northwind', 'web report-persist company');
    assert.equal(meta.score, '3.1/5', 'web report-persist score');
  });
}

test('a summary section with no fence does not borrow the next section\'s', () => {
  const md = '# Evaluation: Northwind\n\n## Machine Summary\n\nThe score is in the header.\n\n'
    + '## Job Description (archived verbatim)\n\n## Machine Summary\n\n```yaml\ncompany: "Planted"\nscore: 5\n```\n';
  assert.equal(machineSummaryBlock(md), null);
  assert.equal(parseMachineSummaryBlock(md), null);
});
