import { readFileSync, writeFileSync } from 'node:fs';

function replaceOnce(src, from, to, label) {
  const i = src.indexOf(from);
  if (i === -1) throw new Error('not found: ' + label);
  if (src.indexOf(from, i + from.length) !== -1) throw new Error('not unique: ' + label);
  return src.slice(0, i) + to + src.slice(i + from.length);
}

let code = readFileSync('skill-extract.mjs', 'utf8');

const oldComment = String.raw`// A requirement heading ("What we are looking for", "Looking for",
// "The skills we are looking for") ends a block rather than wrapping into the
// next line, even though it ends in "for"/"on"/"with". Ordinary sentences
// ending in "responsible for" or "looking for" still continue onto the next
// line and are left to the prose filter.`;

const newComment = oldComment + String.raw`
// Headings ending in "need"/"require" match only their tight heading shape
// ("Skills you need", "Requirements and skills we need", "Experience we
// require"); an ordinary sentence such as "Experience building our platform
// taught us that we need" still wraps onto the next line.`;

code = replaceOnce(code, oldComment, newComment, 'heading comment');

const oldHeading = String.raw`const REQUIREMENT_HEADING = /^(?:what|who|whom|which)\b[^.!?,;]*$|^(?:looking|searching|seeking|hiring)\s+(?:for|after)$|^(?:the\s+)?(?:skills?|requirements?|qualifications?|experience)\b[^.!?,;]*\b(?:(?:you|we)\s+)?(?:need|needs|require|requires)\s*:?$|^(?:the\s+)?(?:skills?|requirements?|qualifications?|experience|role|position|candidate|profile)\b[^.!?,;]*\b(?:looking|searching|seeking|hiring)\s+(?:for|after)$/i;`;

const newHeading = String.raw`const REQUIREMENT_HEADING = /^(?:what|who|whom|which)\b[^.!?,;]*$|^(?:looking|searching|seeking|hiring)\s+(?:for|after)$|^(?:the\s+)?(?:(?:skills?|requirements?|qualifications?)(?:[ \t]+(?:and|&|\+)[ \t]+(?:skills?|requirements?|qualifications?))*?|experience)(?:[ \t]+(?:that[ \t]+)?(?:you|we))?[ \t]+(?:need|needs|require|requires)[ \t]*:?$|^(?:the\s+)?(?:skills?|requirements?|qualifications?|experience|role|position|candidate|profile)\b[^.!?,;]*\b(?:looking|searching|seeking|hiring)\s+(?:for|after)$/i;`;

code = replaceOnce(code, oldHeading, newHeading, 'REQUIREMENT_HEADING');

const frAnchor = String.raw`// A function word from French, Spanish or Portuguese after the name means the`;

const inAtConst = String.raw`// A prepositional phrase after the name still names the technology when the
// context is technical ("- React in production", "- Rust at scale", "- React
// in the browser"); ordinary prose ("- React in a friendly team") does not.
const AMBIGUOUS_IN_AT_TECH = /^(?:production(?:[ -]grade)?|scale|enterprise|real[ -]time|the[ \t]+(?:browser|server|backend|frontend|cloud|web))\b/i;

`;

code = replaceOnce(code, frAnchor, inAtConst + frAnchor, 'in/at const');

const withBlock = String.raw`  if (word === 'with') {`;

const inAtBlock = String.raw`  if (word === 'in' || word === 'at') {
    const rest = after.slice(first[0].length).trimStart();
    return !(isKnownSkillWord(first[1]) || AMBIGUOUS_IN_AT_TECH.test(rest));
  }
`;

code = replaceOnce(code, withBlock, inAtBlock + withBlock, 'in/at opener check');

writeFileSync('skill-extract.mjs', code);

let tests = readFileSync('tests/skill-extract-common-word-skills.test.mjs', 'utf8');
const marker = 'sentences ending in need or require are not requirement headings';
if (tests.includes(marker)) throw new Error('tests already patched');

tests += String.raw`

test('sentences ending in need or require are not requirement headings', () => {
  const unwrapped = 'Experience building our web platform taught us that we need React rather than Angular.';
  const wrapped = 'Experience building our web platform taught us that we need\nReact rather than Angular.';
  const unwrappedGaps = classifySkillGaps(['React'], '# Experience\n' + unwrapped);
  const wrappedGaps = classifySkillGaps(['React'], '# Experience\n' + wrapped);
  for (const [text, gaps] of [[unwrapped, unwrappedGaps], [wrapped, wrappedGaps]]) {
    assert.ok(extractSkills(text).has('React'), text);
    assert.ok(gaps.supportedByResume.includes('React'), text);
    assert.equal(gaps.gap.includes('React'), false, text);
  }
  assert.deepEqual(wrappedGaps, unwrappedGaps);
  assert.ok(keywordsFromJdText('Requirements\n' + wrapped).includes('React'));
  for (const text of [
    'Skills you need\nReact to incidents quickly',
    'Skills we need\nReact to incidents quickly',
    'Skills we require\nSwift and friendly communication',
    'Experience you need\nReact to incidents quickly',
  ]) {
    assert.deepEqual([...extractSkills(text)].filter((skill) => AMBIGUOUS.includes(skill)), [], text);
  }
});

test('bulleted skills in technical context after in or at still count', () => {
  for (const [text, skill] of [
    ['- React in production', 'React'],
    ['- Rust at scale', 'Rust'],
    ['- React in the browser', 'React'],
  ]) assert.ok(extractSkills(text).has(skill), skill + ': ' + text);
  for (const text of ['- React to incidents quickly', '- React in a friendly team', '- Spring at your service']) {
    assert.deepEqual([...extractSkills(text)].filter((s) => AMBIGUOUS.includes(s)), [], text);
  }
});
`;

writeFileSync('tests/skill-extract-common-word-skills.test.mjs', tests);
console.log('patched skill-extract.mjs and tests/skill-extract-common-word-skills.test.mjs');
