import test from 'node:test';
import assert from 'node:assert/strict';
import { canonicalize, extractSkills } from '../skill-extract.mjs';
import { keywordsFromJdText } from '../keyword-match.mjs';
import { classifySkillGaps } from '../jd-skill-gap.mjs';

const AMBIGUOUS = ['Rails', 'Swift', 'Rust', 'Scala', 'Spark', 'Spring', 'React'];

test('everyday prose is not read as a skill (#10689)', () => {
  for (const text of [
    'Subject matter expert in payment rails and infrastructure',
    'We value a swift response to customers',
    'Een breed scala aan taken in alle rust',
    'Swift and friendly communication is key',
    'Spark your career growth with us',
    'React to incidents quickly and calmly',
    'Spring into action with our team',
    'Spring 2026 cohort starts in March',
    '- Swift and friendly communication',
    'We value speed. Swift and friendly communication matters.',
  ]) {
    const found = [...extractSkills(text)].filter((skill) => AMBIGUOUS.includes(skill));
    assert.deepEqual(found, [], text);
  }
});

test('the capitalized name, clear phrases and sentence-start skills still count', () => {
  const cases = [
    ['Experience with Ruby on Rails', 'Rails'],
    ['ruby on rails developer', 'Rails'],
    ['Ruby on Rails', 'Ruby'],
    ['Experience with apache spark', 'Spark'],
    ['Swift language preferred', 'Swift'],
    ['We are looking for a Swift developer', 'Swift'],
    ['React is a plus', 'React'],
    ['Swift, Rust and Python', 'Rust'],
    ['Expert in Spring Boot and React', 'Spring'],
    ['Experience with Scala and Apache Spark', 'Scala'],
    ['- Rails developer', 'Rails'],
    ['React Native apps', 'React Native'],
    ['- React de préférence', 'React'],
  ];
  for (const [text, skill] of cases) assert.ok(extractSkills(text).has(skill), `${skill} in "${text}"`);
  assert.equal(extractSkills('React Native apps').has('React'), false);
});

test('canonicalize still resolves the lowercase spelling of the skill names', () => {
  for (const skill of AMBIGUOUS) assert.equal(canonicalize(skill.toLowerCase()), skill);
});

test('keyword-match does not take "payment rails" or "a swift response" as JD keywords', () => {
  const keywords = keywordsFromJdText('Requirements\n- Knowledge of payment rails\n- A swift response to customers\n- SQL');
  assert.deepEqual(keywords, ['SQL']);
});

test('the phrases need token boundaries', () => {
  assert.equal(extractSkills('Trust language experts').has('Rust'), false);
  assert.equal(extractSkills('offspring framework').has('Spring'), false);
  assert.ok(extractSkills('rust language').has('Rust'));
  assert.ok(extractSkills('spring framework').has('Spring'));
});

test('a version number names the technology, a seasonal year does not', () => {
  for (const [text, skill] of [
    ['React 18 and TypeScript', 'React'],
    ['Swift 5', 'Swift'],
    ['- Rust 1.80', 'Rust'],
  ]) assert.ok(extractSkills(text).has(skill), `${skill} in "${text}"`);
  assert.ok(extractSkills('React 18 and TypeScript').has('TypeScript'));
  assert.equal(extractSkills('Spring 2026 cohort starts in March').has('Spring'), false);
});

test('a known skill after and/or counts, ordinary prose does not', () => {
  const list = extractSkills('- React and node.js');
  assert.ok(list.has('React'));
  assert.ok(list.has('Node.js'));
  assert.equal(extractSkills('- Swift and friendly communication').has('Swift'), false);
});

test('React Native exclusion is case-insensitive and a separate React still counts', () => {
  const lower = extractSkills('React native apps');
  assert.ok(lower.has('React Native'));
  assert.equal(lower.has('React'), false);
  const both = extractSkills('React Native and React');
  assert.ok(both.has('React Native'));
  assert.ok(both.has('React'));
});

test('technical continuations after the name count', () => {
  for (const [text, skill] of [
    ['React hooks', 'React'],
    ['Spark jobs', 'Spark'],
    ['Swift for iOS', 'Swift'],
  ]) assert.ok(extractSkills(text).has(skill), `${skill} in "${text}"`);
});

test('with, expertise and knowledge after a bullet-opening skill count', () => {
  const cases = [
    ['- React with TypeScript', 'React'],
    ['- React expertise', 'React'],
    ['- Spark knowledge', 'Spark'],
    ['Spring with Hibernate', 'Spring'],
  ];
  for (const [text, skill] of cases) assert.ok(extractSkills(text).has(skill), `${skill} in "${text}"`);
  assert.ok(extractSkills('- React with TypeScript').has('TypeScript'));
});

test('with needs technical context to count as a skill qualifier', () => {
  for (const text of [
    '- React with empathy to customer concerns',
    'React with empathy to customer concerns',
    '- Spring with care and attention',
  ]) {
    assert.deepEqual([...extractSkills(text)].filter((skill) => AMBIGUOUS.includes(skill)), [], text);
  }
  assert.ok(extractSkills('- React with hooks').has('React'));
  assert.ok(extractSkills('- React with node.js').has('React'));
});

test('with recognizes multiword technical phrases but not empathy or care', () => {
  const cases = [
    ['- React with server-side rendering', 'React'],
    ['React with server-side rendering', 'React'],
    ['- React with server side rendering', 'React'],
    ['- React with client-side rendering', 'React'],
    ['- Spring with dependency injection', 'Spring'],
    ['Spring with dependency injection', 'Spring'],
    ['- Spring with dependency injection and testing', 'Spring'],
  ];
  for (const [text, skill] of cases) assert.ok(extractSkills(text).has(skill), `${skill} in "${text}"`);
  for (const text of [
    '- React with empathy to customer concerns',
    '- React with care and attention',
    '- Spring with care and attention',
    '- React with strong communication skills',
  ]) {
    assert.deepEqual([...extractSkills(text)].filter((skill) => AMBIGUOUS.includes(skill)), [], text);
  }
  const result = classifySkillGaps(['React'], '# Skills\n- React with server-side rendering');
  assert.deepEqual(result.existing, ['React']);
  assert.deepEqual(result.gap, []);
});

test('spaced list or annotation delimiters after a bullet-opening skill keep the skill', () => {
  const cases = [
    ['- React (required)', 'React'],
    ['- React [required]', 'React'],
    ['- React – 3+ years', 'React'],
    ['- React - 3+ years', 'React'],
    ['- React & TypeScript', 'React'],
    ['- React + TypeScript', 'React'],
    ['- React | TypeScript', 'React'],
    ['- React / TypeScript', 'React'],
  ];
  for (const [text, skill] of cases) assert.ok(extractSkills(text).has(skill), `${skill} in "${text}"`);
  assert.ok(extractSkills('- React & TypeScript').has('TypeScript'));
  assert.equal(extractSkills('- Spring - 2026').has('Spring'), false);
});

test('bare lowercase names in explicit skill lists still count', () => {
  for (const text of ['react, rust', 'Skills: react, rust', '- react\n- rust', 'react; rust']) {
    const found = extractSkills(text);
    assert.ok(found.has('React') && found.has('Rust'), text);
  }
  for (const text of ['payment rails', 'a swift response', 'spark your career', 'react to incidents']) {
    const found = [...extractSkills(text)].filter((skill) => AMBIGUOUS.includes(skill));
    assert.deepEqual(found, [], text);
  }
});

test('lowercase names count in parenthesized and slash lists and react.js is case-insensitive', () => {
  const cases = [
    ['Stack (react, rust)', 'React'],
    ['Stack (react, rust)', 'Rust'],
    ['Stack (react)', 'React'],
    ['- react.js', 'React'],
    ['- react / redux', 'React'],
    ['Stack (react / redux)', 'React'],
  ];
  for (const [text, skill] of cases) assert.ok(extractSkills(text).has(skill), `${skill} in "${text}"`);
  for (const text of [
    'react to incidents',
    'We react (quickly) to incidents',
    'react / respond to incidents',
  ]) {
    assert.deepEqual([...extractSkills(text)].filter((skill) => AMBIGUOUS.includes(skill)), [], text);
  }
});

test('classifySkillGaps sees lowercase names in a CV skills list', () => {
  const result = classifySkillGaps(['React', 'Rust'], '# Skills\nreact, rust\n');
  assert.deepEqual(result.existing, ['React', 'Rust']);
  assert.deepEqual(result.gap, []);
});


test('optional or required wording after the name still counts as the skill', () => {
  for (const [text, skill] of [
    ['Rust preferred', 'Rust'],
    ['Rust required', 'Rust'],
    ['Rust would be nice to have', 'Rust'],
    ['Rust would be a plus', 'Rust'],
    ['Rust a must', 'Rust'],
    ['- Rust preferred', 'Rust'],
    ['- Rust required', 'Rust'],
    ['- Rust a must', 'Rust'],
    ['- Rust would be nice to have', 'Rust'],
    ['- Spark required', 'Spark'],
  ]) assert.ok(extractSkills(text).has(skill), `${skill} in "${text}"`);
  for (const text of ['Spring would bring hiring back', 'Spark would light up the room']) {
    assert.deepEqual([...extractSkills(text)].filter((s) => AMBIGUOUS.includes(s)), [], text);
  }
});

test('clear phrases still count across a soft line break', () => {
  const cases = [
    ['Experience with ruby on\nrails development', 'Rails'],
    ['Experience with apache\nspark clusters', 'Spark'],
    ['Experience with spring\nboot', 'Spring'],
    ['ruby on\r\nrails', 'Rails'],
    ['ruby on \nrails', 'Rails'],
    ['swift\nlanguage preferred', 'Swift'],
  ];
  for (const [text, skill] of cases) assert.ok(extractSkills(text).has(skill), `${skill} in "${text}"`);
  assert.equal(extractSkills('ruby on\n\nrails development').has('Rails'), false);
  assert.equal(extractSkills('apache\n\nspark clusters').has('Spark'), false);
  assert.equal(extractSkills('We use spring\n\nboot app').has('Spring'), false);
  assert.equal(extractSkills('Trust\nlanguage experts').has('Rust'), false);
  assert.equal(extractSkills('offspring\nframework').has('Spring'), false);
});

test('classifySkillGaps sees a wrapped phrase in the CV text', () => {
  const result = classifySkillGaps(['Rails'], '# Experience\nExperience with ruby on\nrails development');
  assert.deepEqual(result.gap, []);
  const control = classifySkillGaps(['Rails'], '# Experience\nExperience with Ruby on Rails development');
  assert.deepEqual(control.gap, []);
});

test('non-English requirement markers after the name keep the skill', () => {
  const cases = [
    ['- React souhaité', 'React'],
    ['- React requis', 'React'],
    ['- React exigé', 'React'],
    ['- React obligatoire', 'React'],
    ['- React apprécié', 'React'],
    ['- React deseable', 'React'],
    ['- React requerido', 'React'],
    ['- React obrigatório', 'React'],
    ['- React desejável', 'React'],
  ];
  for (const [text, skill] of cases) assert.ok(extractSkills(text).has(skill), skill + ': ' + text);
});

test('wrapped mid-sentence ambiguous skills are not sentence openers', () => {
  const cases = [
    ['We build our services in Rust daily', 'Rust'],
    ['We build our services in\nRust daily', 'Rust'],
    ['We build our services in\r\nRust daily', 'Rust'],
    ['We build our services in\n  Rust daily', 'Rust'],
    ['in\nReact every day.', 'React'],
    ['We build services with\nRust daily', 'Rust'],
    ['We build services with Rust daily', 'Rust'],
    ['We build services in,\nReact daily', 'React'],
    ['We build services on\nSpring daily', 'Spring'],
    ['We build services in the\nRust ecosystem', 'Rust'],
  ];
  for (const [text, skill] of cases) assert.ok(extractSkills(text).has(skill), `${skill} in "${text}"`);

  for (const text of [
    'React to incidents quickly',
    '- React to incidents quickly',
    '- React daily',
    '- Rust daily',
    'Responsibilities\nReact to incidents quickly',
    'About us\nRust daily',
    'We build services in\n\nRust daily',
  ]) {
    assert.deepEqual([...extractSkills(text)].filter((skill) => AMBIGUOUS.includes(skill)), [], text);
  }

  assert.deepEqual(keywordsFromJdText('Requirements\nWe build our services in\nRust daily'), ['Rust']);
  const unwrapped = classifySkillGaps(['Rust'], '# Experience\nWe build our services in Rust daily');
  const wrapped = classifySkillGaps(['Rust'], '# Experience\nWe build our services in\nRust daily');
  assert.deepEqual(wrapped, unwrapped);
  assert.deepEqual(wrapped.gap, []);
});

test('requirement headings stay sentence boundaries, not wrapped lines', () => {
  for (const text of [
    'What we are looking for\nSwift and friendly communication',
    "What we're looking for\nSwift and friendly communication",
    'Who we are looking for\nSwift and friendly communication',
    'The skills we are looking for\nSwift and friendly communication',
    'What we want\nSwift and friendly communication',
    'What you will be responsible for\nReact to incidents quickly',
  ]) {
    assert.deepEqual([...extractSkills(text)].filter((skill) => AMBIGUOUS.includes(skill)), [], text);
  }
  assert.deepEqual(keywordsFromJdText('What we are looking for\nSwift and friendly communication'), []);
  // True wrapped continuations still count.
  assert.ok(extractSkills('We build services in\nRust daily').has('Rust'));
  assert.ok(extractSkills('We build our services in\nRust daily').has('Rust'));
  assert.deepEqual(keywordsFromJdText('Requirements\nWe build services in\nRust daily'), ['Rust']);
});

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

test('ordinary sentences ending in "looking for" or "responsible for" still wrap', () => {
  const cases = [
    'We are responsible for\nReact performance and accessibility',
    'You are responsible for\nReact performance and accessibility',
    'They are responsible for\nReact performance and accessibility',
    'We are looking for\nReact performance and accessibility',
    'They are looking for\nReact performance and accessibility',
    'The team was responsible for\nReact performance and accessibility',
    'Our team is responsible for\r\nReact performance and accessibility',
  ];
  for (const text of cases) assert.ok(extractSkills(text).has('React'), text);

  for (const text of [
    'What we are looking for\nSwift and friendly communication',
    "What we're looking for\nSwift and friendly communication",
    'Who we are looking for\nSwift and friendly communication',
    'The skills we are looking for\nSwift and friendly communication',
    'Looking for\nSwift and friendly communication',
    'What you will be responsible for\nReact to incidents quickly',
  ]) {
    assert.deepEqual([...extractSkills(text)].filter((skill) => AMBIGUOUS.includes(skill)), [], text);
  }

  assert.deepEqual(keywordsFromJdText('Requirements\nWe are responsible for\nReact performance and accessibility'), ['React']);
  const unwrapped = classifySkillGaps(['React'], '# Experience\nWe are responsible for React performance and accessibility');
  const wrapped = classifySkillGaps(['React'], '# Experience\nWe are responsible for\nReact performance and accessibility');
  assert.deepEqual(wrapped, unwrapped);
  assert.deepEqual(wrapped.gap, []);
});

test('indented requirement headings stay sentence boundaries', () => {
  for (const text of [
    '  Looking for\nSwift and friendly communication',
    '\tLooking for\nSwift and friendly communication',
    '  Looking for  \nSwift and friendly communication',
    '  Looking for\n  Swift and friendly communication',
    '    The skills we are looking for\nSwift and friendly communication',
    '  What we are looking for\nSwift and friendly communication',
    '  What you will be responsible for\nReact to incidents quickly',
  ]) {
    assert.deepEqual([...extractSkills(text)].filter((skill) => AMBIGUOUS.includes(skill)), [], text);
  }
  assert.deepEqual(keywordsFromJdText('  Looking for\nSwift and friendly communication'), []);
  const indentedHeading = classifySkillGaps(['Swift'], '# Requirements\n  Looking for\nSwift and friendly communication');
  const unindentedHeading = classifySkillGaps(['Swift'], '# Requirements\nLooking for\nSwift and friendly communication');
  assert.deepEqual(indentedHeading, unindentedHeading);
  // Indented wrapped continuations still count.
  assert.ok(extractSkills('  We build services in\n  Rust daily').has('Rust'));
  assert.ok(extractSkills('  in\n  React every day.').has('React'));
});

test('wrapped lines after common verbs keep skills', () => {
  const cases = [
    ['We use React daily.', 'React'],
    ['We use\nReact daily.', 'React'],
    ['It uses\nRust daily.', 'Rust'],
    ['We write\nRust daily.', 'Rust'],
    ['We know\nSwift well.', 'Swift'],
    ['Developers know\nRust daily.', 'Rust'],
    ['We use\nReact to incidents quickly', 'React'],
  ];
  for (const [text, skill] of cases) assert.ok(extractSkills(text).has(skill), `${skill} in "${text}"`);

  assert.deepEqual(keywordsFromJdText('Requirements\nWe use\nReact daily.'), ['React']);
  assert.deepEqual([...extractSkills('We use\n\nReact daily.')].filter((s) => AMBIGUOUS.includes(s)), []);
  assert.deepEqual([...extractSkills('We use\n- React daily.')].filter((s) => AMBIGUOUS.includes(s)), []);
});

test('bulleted requirement wording keeps ambiguous skills', () => {
  const cases = [
    ['- Rust proficiency', 'Rust'],
    ['- React proficiency required', 'React'],
    ['- Scala background preferred', 'Scala'],
    ['- Rust mastery', 'Rust'],
    ['- React tuning', 'React'],
  ];
  for (const [text, skill] of cases) assert.ok(extractSkills(text).has(skill), `${skill} in "${text}"`);
  assert.deepEqual([...extractSkills('- Swift and friendly communication')].filter((s) => AMBIGUOUS.includes(s)), []);
  assert.deepEqual(
    keywordsFromJdText('Requirements\n- Rust proficiency\n- React proficiency required\n- Scala background preferred'),
    ['React', 'Rust', 'Scala'],
  );
  for (const [skill, text] of [
    ['Rust', '- Rust proficiency'],
    ['React', '- React proficiency required'],
    ['Scala', '- Scala background preferred'],
  ]) {
    const gaps = classifySkillGaps([skill], `# Skills\n${text}`);
    assert.deepEqual(gaps.existing, [skill]);
    assert.deepEqual(gaps.gap, []);
  }
});

test('extraction time stays linear on repeated wrapped line starts', () => {
  const unit = 'We build things.\nReact rocks daily here ok.\n';
  const input = unit.repeat(Math.ceil(110000 / unit.length));
  const started = performance.now();
  extractSkills(input);
  const elapsed = performance.now() - started;
  assert.ok(elapsed < 1500, `110k repeated wrapped line starts took ${elapsed.toFixed(0)}ms`);
});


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
