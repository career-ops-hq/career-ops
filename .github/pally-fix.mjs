import { readFileSync, writeFileSync } from 'node:fs';

function patch(file, from, to) {
  const text = readFileSync(file, 'utf8');
  if (text.includes(to)) { console.log('already patched:', file); return; }
  if (!text.includes(from)) throw new Error('pattern not found in ' + file);
  writeFileSync(file, text.replace(from, to));
}

patch('skill-extract.mjs',
  String.raw`const REQUIREMENT_HEADING = /^(?:what|who|whom|which)\b[^.!?,;]*$|^(?:looking|searching|seeking|hiring)\s+(?:for|after)$|^(?:the\s+)?(?:skills?|requirements?|qualifications?|experience|role|position|candidate|profile)\b[^.!?,;]*\b(?:looking|searching|seeking|hiring)\s+(?:for|after)$/i;`,
  String.raw`const REQUIREMENT_HEADING = /^(?:what|who|whom|which)\b[^.!?,;]*$|^(?:looking|searching|seeking|hiring)\s+(?:for|after)$|^(?:the\s+)?(?:skills?|requirements?|qualifications?|experience)\b[^.!?,;]*\b(?:(?:you|we)\s+)?(?:need|needs|require|requires)\s*:?$|^(?:the\s+)?(?:skills?|requirements?|qualifications?|experience|role|position|candidate|profile)\b[^.!?,;]*\b(?:looking|searching|seeking|hiring)\s+(?:for|after)$/i;`);

const TEST = 'tests/skill-extract-common-word-skills.test.mjs';
const testText = readFileSync(TEST, 'utf8');
if (!testText.includes('requirement headings ending in need or require')) {
  const append = String.raw`

test('requirement headings ending in need or require stay sentence boundaries', () => {
  for (const text of [
    'Skills you need\nReact to incidents quickly',
    'Skills we need\nReact to incidents quickly',
    'Skills we require\nSwift and friendly communication',
    'Skills you need:\nSwift and friendly communication',
    'Requirements and skills you need\nSwift and friendly communication',
  ]) {
    assert.deepEqual([...extractSkills(text)].filter((skill) => AMBIGUOUS.includes(skill)), [], text);
  }
  assert.deepEqual(keywordsFromJdText('Skills you need\nReact to incidents quickly'), []);
  // True wrapped continuations after a verb still count.
  assert.ok(extractSkills('We use\nReact daily.').has('React'));
  assert.ok(extractSkills('We require\nReact daily.').has('React'));
});
`;
  writeFileSync(TEST, testText + append);
}
