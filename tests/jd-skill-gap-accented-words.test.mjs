// tests/jd-skill-gap-accented-words.test.mjs — a word with an accented letter
// must not be cut into a "skill" at that letter.
//
// SKILL_TOKEN_RE ended a token at (?!\w), and \w is ASCII only, so an accented
// letter counted as a word edge: "Experiência com Python" gave the skills
// "Experi" and "Python", "Gestión de proyectos" gave "Gesti", "Expérience avec
// Docker" gave "Exp". Every Spanish, Portuguese or French requirement line
// with a capitalized accented word reported such a fragment as a missing
// skill. The tokens next to it must still come out unchanged, and so must a
// token written right next to Chinese text.
import { test } from 'node:test';
import assert from 'node:assert';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT } from './helpers.mjs';

const { extractJdSkills } = await import(pathToFileURL(join(ROOT, 'jd-skill-gap.mjs')).href);

function skillsOf(line) {
  return extractJdSkills(`Requirements\n- ${line}\n`);
}

for (const [line, expected] of [
  ['Experiência com Python', ['Python']],
  ['Gestión de proyectos con Jira', ['Jira']],
  ['Expérience avec Docker', ['Docker']],
  ['Inglês fluente', []],
  ['Benefícios', []],
  ['Formação em Informática', []],
  ['Conocimientos de AWS, GCP o Azure', ['AWS', 'GCP', 'Azure']],
]) {
  test(`"${line}" yields ${JSON.stringify(expected)}, no fragment of an accented word`, () => {
    assert.deepStrictEqual(skillsOf(line), expected);
  });
}

test('a token right after an accented word still starts at its own capital', () => {
  // "é" then a space: the edge before "Kafka" is unchanged.
  assert.deepStrictEqual(skillsOf('Experiência sólida é Kafka'), ['Kafka']);
});

test('a skill written right next to Chinese text is still read', () => {
  // Chinese has no spaces between words: a Han character must stay an edge.
  assert.deepStrictEqual(extractJdSkills('任职要求\n- 熟悉Python\n- Docker\n'), ['Python', 'Docker']);
  assert.deepStrictEqual(skillsOf('熟悉Kubernetes和AWS'), ['Kubernetes', 'AWS']);
});

test('symbol-ending and dotted tokens keep their forms', () => {
  assert.deepStrictEqual(skillsOf('C++, C#, F#, Node.js and Docker.'), ['C++', 'C#', 'F#', 'Node.js', 'Docker']);
});
