import test from 'node:test';
import assert from 'node:assert/strict';
import { classifySkillGaps, extractJdSkills, extractJdSkillsByClass } from '../jd-skill-gap.mjs';

// The requirement under test sits between a heading and another requirement,
// so its unbulleted form is not an isolated line, which would close the block.
const jd = (line) => `## Requirements\n${line}\n- Experience with Kubernetes\n`;
const skillsOf = (line) => extractJdSkills(jd(line)).filter((s) => s !== 'Kubernetes').sort();

test('a sentence opener is not a skill in a bulleted requirement', () => {
  for (const marker of ['- ', '* ', '• ', '1. ', '1) ']) {
    assert.deepEqual(skillsOf(`${marker}Comfort with Python and SQL`), ['Python', 'SQL'], marker);
    assert.deepEqual(skillsOf(`${marker}Ownership of Terraform modules`), ['Terraform'], marker);
    assert.deepEqual(skillsOf(`${marker}Curiosity about Kafka internals`), ['Kafka'], marker);
    assert.deepEqual(skillsOf(`${marker}Ownership of Computer Vision models`), ['Computer Vision'], marker);
    assert.deepEqual(skillsOf(`${marker}Quiet work space away from distractions`), [], marker);
  }
});

test('a bulleted requirement reads the same as the unbulleted one', () => {
  for (const line of ['Comfort with Python and SQL', 'Previous experience with Docker', 'Willingness to learn Rust']) {
    assert.deepEqual(skillsOf(`- ${line}`), skillsOf(line), line);
  }
});

test('a known skill at the start of a requirement stays', () => {
  assert.deepEqual(skillsOf('- Python and SQL in production'), ['Python', 'SQL']);
  assert.deepEqual(skillsOf('- Kafka or Pulsar at scale'), ['Kafka', 'Pulsar']);
});

test('a requirement that opens "Excel at" or "Excel in" opens with the verb, not the tool', () => {
  for (const marker of ['- ', '']) {
    assert.deepEqual(skillsOf(`${marker}Excel at stakeholder management`), [], marker);
    assert.deepEqual(skillsOf(`${marker}Excel in a fast-paced environment`), [], marker);
    assert.deepEqual(skillsOf(`${marker}Excel modelling for the finance team`), ['Excel'], marker);
  }
});

test('a requirement that opens "Go above", "Go the" or "Go to" opens with the verb, not the language', () => {
  for (const marker of ['- ', '']) {
    assert.deepEqual(skillsOf(`${marker}Go above and beyond for our customers`), [], marker);
    assert.deepEqual(skillsOf(`${marker}Go the extra mile for a colleague`), [], marker);
    assert.deepEqual(skillsOf(`${marker}Go to market with new products`), [], marker);
    assert.deepEqual(skillsOf(`${marker}Go or Rust in production`), ['Go', 'Rust'], marker);
  }
});

test('wrapped Excel prose does not satisfy a spreadsheet requirement', () => {
  const cv = '## Experience\n- Excel at an advanced level\nof stakeholder management';
  assert.deepEqual(classifySkillGaps(['Excel'], cv), {
    existing: [], supportedByResume: [], gap: ['Excel'],
  });

  const cvWithExcel = '## Experience\n- Excel at an advanced level\n- Prepare weekly reports';
  assert.deepEqual(classifySkillGaps(['Excel'], cvWithExcel), {
    existing: [], supportedByResume: ['Excel'], gap: [],
  });
});

test('a prose qualifier after an Excel level does not satisfy a spreadsheet requirement', () => {
  const cv = '## Experience\n- Excel at an advanced level, especially in stakeholder management';
  assert.deepEqual(classifySkillGaps(['Excel'], cv), {
    existing: [], supportedByResume: [], gap: ['Excel'],
  });
});

test('wrapped Excel proficiency and spreadsheet examples satisfy a spreadsheet requirement', () => {
  for (const entry of [
    'Microsoft Word and\n• Excel at an advanced level\nof proficiency',
    '- Excel at an advanced level (pivot tables)',
    '- Excel at an advanced level, especially in creating pivot tables',
  ]) {
    assert.deepEqual(classifySkillGaps(['Excel'], `## Experience\n${entry}`), {
      existing: [], supportedByResume: ['Excel'], gap: [],
    }, entry);
  }
});

test('a wrapped Excel qualifier stays within its own item', () => {
  const sheet = '## Experience\n- Excel at an advanced level, especially in creating\npivot tables';
  assert.deepEqual(classifySkillGaps(['Excel'], sheet), {
    existing: [], supportedByResume: ['Excel'], gap: [],
  });
  const prose = '## Experience\n- Excel at an advanced level, especially in coordinating teams\n- Create pivot tables';
  assert.deepEqual(classifySkillGaps(['Excel'], prose), {
    existing: [], supportedByResume: [], gap: ['Excel'],
  });
});

test('an Excel proficiency subject must describe spreadsheet work', () => {
  const prose = '## Experience\n- Excel at an advanced level of proficiency in stakeholder management';
  assert.deepEqual(classifySkillGaps(['Excel'], prose), {
    existing: [], supportedByResume: [], gap: ['Excel'],
  });
  const sheet = '## Experience\n- Excel at an advanced level of proficiency in\ncreating workbooks';
  assert.deepEqual(classifySkillGaps(['Excel'], sheet), {
    existing: [], supportedByResume: ['Excel'], gap: [],
  });
});

test('a capitalized word followed by another one is a name, not an opener', () => {
  assert.ok(skillsOf('- Microsoft Excel and Word').includes('Microsoft'));
  assert.ok(skillsOf('- Apache Kafka in production').includes('Apache'));
});

test('a known phrase at the start of a requirement stays, bulleted or not', () => {
  for (const [line, phrase] of [
    ['Prompt engineering for internal tools', 'Prompt engineering'],
    ['Computer vision in production', 'Computer vision'],
  ]) {
    assert.deepEqual(skillsOf(`- ${line}`), [phrase], `bulleted: ${line}`);
    assert.deepEqual(skillsOf(line), [phrase], `unbulleted: ${line}`);
  }
});

test('the whole line still decides its class and its alternatives', () => {
  const byClass = extractJdSkillsByClass(
    '## Requirements\n- Comfort with Rust is a plus\n- Bonus points if you know Go\n- Ownership of Terraform modules\n',
  );
  assert.deepEqual(byClass.preferred.sort(), ['Go', 'Rust']);
  assert.deepEqual(byClass.required, ['Terraform']);
  const alternatives = extractJdSkillsByClass(jd('- One of Python or Go'));
  assert.equal(alternatives.hasAlternativeRequirements, true);
  assert.deepEqual(alternatives.required.filter((s) => s !== 'Kubernetes').sort(), ['Go', 'Python']);
});
