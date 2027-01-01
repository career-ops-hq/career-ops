import { readFileSync, writeFileSync } from 'node:fs';

const file = 'skill-extract.mjs';
const original = readFileSync(file, 'utf8');

const marker = 'const REQUIREMENT_HEADING = ';
const lineStart = original.indexOf(marker);
if (lineStart === -1) throw new Error('REQUIREMENT_HEADING not found');
if (original.indexOf(marker, lineStart + 1) !== -1) throw new Error('REQUIREMENT_HEADING not unique');
const lineEnd = original.indexOf('\n', lineStart);
if (lineEnd === -1) throw new Error('newline after REQUIREMENT_HEADING not found');

const newRule = String.raw`const REQUIREMENT_HEADING = /^(?:what|who|whom|which)\b[^.!?,;]*$|^(?!\s*(?:i\s+(?:was|am|had|have|did)|i['’]m|(?:we|you|he|she|they|it)\s+(?:was|were|had|have|did))\b)[^.!?]*\b(?:(?:looking|searching|seeking|hiring)\s+(?:for|after)|(?:responsible|accountable)\s+for)$/i;`;

let updated = original.slice(0, lineStart) + newRule + original.slice(lineEnd);

const oldComment = '// prose filter is skipped for it.';
const newComment = String.raw`// prose filter is skipped for it. A sentence that only ends in the same words
// ("I was responsible for") is not a heading: it continues onto the next line,
// so a line that opens with a subject and a past-tense verb still wraps.`;
const commentStart = updated.indexOf(oldComment);
if (commentStart === -1) throw new Error('comment marker not found');
if (updated.indexOf(oldComment, commentStart + 1) !== -1) throw new Error('comment marker not unique');
updated = updated.slice(0, commentStart) + newComment + updated.slice(commentStart + oldComment.length);
writeFileSync(file, updated);

const testFile = 'tests/skill-extract-common-word-skills.test.mjs';
const tests = readFileSync(testFile, 'utf8');
if (tests.includes('a sentence ending in "for" still wraps')) throw new Error('regression test already present');

const addition = String.raw`
test('a sentence ending in "for" still wraps onto the next line', () => {
  const unwrapped = 'I was responsible for React performance and accessibility';
  assert.ok(extractSkills(unwrapped).has('React'));
  for (const eol of ['\n', '\r\n', '\r']) {
    const wrapped = 'I was responsible for' + eol + 'React performance and accessibility';
    assert.ok(extractSkills(wrapped).has('React'), JSON.stringify(wrapped));
    const gapWrapped = classifySkillGaps(['React'], '# Experience' + eol + wrapped);
    const gapUnwrapped = classifySkillGaps(['React'], '# Experience' + eol + unwrapped);
    assert.deepEqual(gapWrapped, gapUnwrapped);
    assert.deepEqual(gapWrapped.gap, []);
    assert.deepEqual(gapWrapped.supportedByResume, ['React']);
  }
  assert.deepEqual([...extractSkills(unwrapped)].filter((s) => AMBIGUOUS.includes(s)), ['React']);
});
`;

writeFileSync(testFile, tests.trimEnd() + '\n' + addition);
console.log('patched');
