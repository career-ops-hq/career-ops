// The four evaluators that run without an agent CLI save what they found the same
// way: a number from the shared allocator, a tracker addition from the shared
// builder, and the posting's address in the report. They parse arguments and call
// a model on import, so this reads their source, without its comment lines.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const EVALUATORS = ['gemini-eval.mjs', 'ollama-eval.mjs', 'openai-eval.mjs', 'openrouter-runner.mjs'];

// Whole-line comments only: cutting from `//` on would eat the rest of every https:// string.
const source = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .split('\n')
  .filter((line) => !/^\s*\/\//.test(line))
  .join('\n');

for (const file of EVALUATORS) {
  test(`${file} reserves, writes and releases through the shared helpers`, () => {
    const code = source(file);
    // No allocator of its own: two workers would pick the same number.
    assert.match(code, /reservedNumbers\s*=\s*await\s+reserveReportNumbers\s*\(/);
    assert.match(code, /await\s+releaseReportNumbers\s*\(\s*reservedNumbers\b/);
    assert.doesNotMatch(code, /function\s+nextReport(?:Number|Num)\s*\(/);

    // The addition goes to disk, never to the screen as a row to paste (#3707).
    assert.match(code, /import\s*\{[^}]*\btrackerTsvLine\b[^}]*\}\s*from\s*'\.\/lib\/tracker-addition\.mjs'/);
    assert.match(code, /write(?:File|FileSync)\([^;]{0,200}?trackerTsvLine\(\{/);
    assert.doesNotMatch(code, /Tracker entry \(add to|console\.log\(`[^`]*\|\s*\$\{num\}\s*\|/);

    // The score cell comes from the shared helper, not a copy that drifts (#3796).
    assert.match(code, /\bnormalizedTrackerScore\s*\(/);

    // The report holds a posting address, filled in, and there is a way to give one (#3795).
    assert.match(code, /\*\*URL:\*\*[^\n]*\$\{/);
    assert.match(code, /--posting-url|\bpostingUrl\b|\$\{input \|\| '\(pasted\)'\}/);
  });
}

test('openai-eval and ollama-eval fill the addition from the evaluation, and name the model', () => {
  const fields = new RegExp([
    'trackerTsvLine\\(\\{', 'num,', 'today,', 'company: tsvSafe\\(company\\),', 'role: tsvSafe\\(role\\),',
    'score: normalizedTrackerScore\\(score\\),', 'reportFile: filename,', 'notes: tsvSafe\\(`[^`]*\\$\\{modelName\\}[^`]*`\\),',
  ].join('\\s*'));
  for (const file of ['openai-eval.mjs', 'ollama-eval.mjs']) assert.match(source(file), fields, file);
});
