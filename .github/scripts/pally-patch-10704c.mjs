import { readFileSync, writeFileSync } from 'node:fs';

function replaceOnce(src, from, to, label) {
  const i = src.indexOf(from);
  if (i === -1) throw new Error('not found: ' + label);
  if (src.indexOf(from, i + from.length) !== -1) throw new Error('not unique: ' + label);
  return src.slice(0, i) + to + src.slice(i + from.length);
}

let code = readFileSync('skill-extract.mjs', 'utf8');

const oldConst = String.raw`// "In real time" is also the ordinary adverbial of the verb "react" ("React
// in real time to customer feedback"), so it names the skill only when the
// entry stops there ("- React in real time"); a clause that goes on in words
// ("to ...", "with ...", "as ...") is the verb.
const AMBIGUOUS_IN_REAL_TIME = /^real[ -]time\b(?!\s*[\p{L}\p{N}])/iu;`;

const newConst = String.raw`// "In real time" is also the ordinary adverbial of the verb "react" ("React
// in real time to customer feedback"), so for React it names the skill only
// when the entry stops there ("- React in real time"); a clause that goes on
// in words ("to ...", "with ...", "as ...") is the verb. A blank line ends
// the entry, so the lookahead only crosses horizontal whitespace: a separate
// paragraph ("- React in real time\n\nTypeScript") still counts. The other
// ambiguous names take "real-time" as a technical continuation ("- Rust in
// real-time embedded systems", "- Spark in real-time data pipelines").
const AMBIGUOUS_IN_REAL_TIME = /^real[ -]time\b/iu;
const AMBIGUOUS_IN_REAL_TIME_ENTRY = /^real[ -]time\b(?![ \t]*[\p{L}\p{N}])/iu;`;

code = replaceOnce(code, oldConst, newConst, 'real-time const');

code = replaceOnce(
  code,
  'function isProseAmbiguousOpener(text, wordEnd) {',
  'function isProseAmbiguousOpener(text, wordEnd, skillName) {',
  'opener signature',
);

const oldInAt = String.raw`  if (word === 'in' || word === 'at') {
    const rest = after.slice(first[0].length).trimStart();
    return !(isKnownSkillWord(first[1]) || AMBIGUOUS_IN_AT_TECH.test(rest) || AMBIGUOUS_IN_REAL_TIME.test(rest));
  }`;

const newInAt = String.raw`  if (word === 'in' || word === 'at') {
    const rest = after.slice(first[0].length).trimStart();
    if (isKnownSkillWord(first[1]) || AMBIGUOUS_IN_AT_TECH.test(rest)) return false;
    if (AMBIGUOUS_IN_REAL_TIME.test(rest)) {
      return skillName === 'React' && !AMBIGUOUS_IN_REAL_TIME_ENTRY.test(rest);
    }
    return true;
  }`;

code = replaceOnce(code, oldInAt, newInAt, 'in/at opener check');

code = replaceOnce(
  code,
  '    if (isProseAmbiguousOpener(text, wordEnd)) prose.add(skillStart);',
  '    if (isProseAmbiguousOpener(text, wordEnd, m[1])) prose.add(skillStart);',
  'opener call site',
);

writeFileSync('skill-extract.mjs', code);

let tests = readFileSync('tests/skill-extract-common-word-skills.test.mjs', 'utf8');
const marker = 'real-time check is React-only and stops at a blank line';
if (tests.includes(marker)) throw new Error('tests already patched');

tests += String.raw`

test('real-time check is React-only and stops at a blank line', () => {
  const paragraph = extractSkills('- React in real time\n\nTypeScript');
  assert.ok(paragraph.has('React'), 'React must survive a following paragraph');
  assert.ok(paragraph.has('TypeScript'));
  const crlf = extractSkills('- React in real time\r\n\r\nTypeScript');
  assert.ok(crlf.has('React'));
  assert.ok(extractSkills('- React in real time').has('React'));
  assert.deepEqual(
    [...extractSkills('- React in real time to customer feedback')].filter((skill) => AMBIGUOUS.includes(skill)),
    [],
  );
  assert.ok(extractSkills('- Rust in real-time embedded systems').has('Rust'));
  assert.ok(extractSkills('- Spark in real-time data pipelines').has('Spark'));
});
`;

writeFileSync('tests/skill-extract-common-word-skills.test.mjs', tests);
console.log('patched skill-extract.mjs and tests/skill-extract-common-word-skills.test.mjs');
