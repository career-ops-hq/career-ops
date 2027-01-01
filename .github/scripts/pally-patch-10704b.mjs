import { readFileSync, writeFileSync } from 'node:fs';

function replaceOnce(src, from, to, label) {
  const i = src.indexOf(from);
  if (i === -1) throw new Error('not found: ' + label);
  if (src.indexOf(from, i + from.length) !== -1) throw new Error('not unique: ' + label);
  return src.slice(0, i) + to + src.slice(i + from.length);
}

let code = readFileSync('skill-extract.mjs', 'utf8');

const oldInAt = String.raw`// A prepositional phrase after the name still names the technology when the
// context is technical ("- React in production", "- Rust at scale", "- React
// in the browser"); ordinary prose ("- React in a friendly team") does not.
const AMBIGUOUS_IN_AT_TECH = /^(?:production(?:[ -]grade)?|scale|enterprise|real[ -]time|the[ \t]+(?:browser|server|backend|frontend|cloud|web))\b/i;`;

const newInAt = String.raw`// A prepositional phrase after the name still names the technology when the
// context is technical ("- React in production", "- Rust at scale", "- React
// in the browser"); ordinary prose ("- React in a friendly team") does not.
const AMBIGUOUS_IN_AT_TECH = /^(?:production(?:[ -]grade)?|scale|enterprise|the[ \t]+(?:browser|server|backend|frontend|cloud|web))\b/i;

// "In real time" is also the ordinary adverbial of the verb "react" ("React
// in real time to customer feedback"), so it names the skill only when the
// entry stops there ("- React in real time"); a clause that goes on in words
// ("to ...", "with ...", "as ...") is the verb.
const AMBIGUOUS_IN_REAL_TIME = /^real[ -]time\b(?!\s*[\p{L}\p{N}])/iu;`;

code = replaceOnce(code, oldInAt, newInAt, 'in/at const');

const oldCheck = String.raw`  if (word === 'in' || word === 'at') {
    const rest = after.slice(first[0].length).trimStart();
    return !(isKnownSkillWord(first[1]) || AMBIGUOUS_IN_AT_TECH.test(rest));
  }`;

const newCheck = String.raw`  if (word === 'in' || word === 'at') {
    const rest = after.slice(first[0].length).trimStart();
    return !(isKnownSkillWord(first[1]) || AMBIGUOUS_IN_AT_TECH.test(rest) || AMBIGUOUS_IN_REAL_TIME.test(rest));
  }`;

code = replaceOnce(code, oldCheck, newCheck, 'in/at opener check');

writeFileSync('skill-extract.mjs', code);

let tests = readFileSync('tests/skill-extract-common-word-skills.test.mjs', 'utf8');
const marker = 'verb uses after in real time are not the skill';
if (tests.includes(marker)) throw new Error('tests already patched');

tests += String.raw`

test('verb uses after in real time are not the skill', () => {
  const text = '- React in real time to customer feedback';
  assert.deepEqual([...extractSkills(text)].filter((skill) => AMBIGUOUS.includes(skill)), []);
  assert.equal(keywordsFromJdText(text).includes('React'), false);
  const gaps = classifySkillGaps(['React'], '# Experience\n' + text);
  assert.equal(gaps.supportedByResume.includes('React'), false);
  assert.ok(gaps.gap.includes('React'));
  for (const prose of [
    'React in real-time to incidents',
    '- React in real time with live customer feedback',
    '- React in real time as alerts arrive',
  ]) {
    assert.deepEqual([...extractSkills(prose)].filter((skill) => AMBIGUOUS.includes(skill)), [], prose);
  }
  for (const entry of ['- React in real time', '- React in real-time.', '- React in real time (required)']) {
    assert.ok(extractSkills(entry).has('React'), entry);
  }
});
`;

writeFileSync('tests/skill-extract-common-word-skills.test.mjs', tests);
console.log('patched skill-extract.mjs and tests/skill-extract-common-word-skills.test.mjs');
