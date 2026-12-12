// tests/verify-cv-facts-structured-fields.test.mjs — the employer, degree and
// certification a CV builder emits as structure are claims (#5348).
//
// factClaims() reads an employer only after a prose trigger ("worked at",
// "joined", "Company:"). A built CV never phrases one that way: the employer is
// a `job-company` span, the degree an `edu-title` div, and in LaTeX the first
// argument of \resumeSubheading. A payload that swapped the employer to Google,
// the degree to a PhD from MIT and added a certification rendered and got
// "CV fact check passed".
//
// The fixtures are built with the real builders, so a change to their markup
// that the gate stops reading fails here rather than in a user's CV.
//
// Run:  node --test tests/verify-cv-facts-structured-fields.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import { structuredFieldClaims, verifyFacts } from '../verify-cv-facts.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const tmp = mkdtempSync(join(tmpdir(), 'career-ops-structured-facts-'));
process.on('exit', () => rmSync(tmp, { recursive: true, force: true }));

const CV = `# Jane Doe

## Experience

### Acme Corp — Remote
**Senior Software Engineer**
2019 – 2024

- Led a team of 4 engineers.

## Education
BS Computer Science, State University

## Certifications
AWS Certified Developer – Associate

## Skills
Python, Go
`;
const source = join(tmp, 'cv.md');
// The builders run their own fact check against the data root's cv.md, and they
// exit non-zero when it blocks. This test needs the document emitted either way,
// because it asserts the verdict itself below. An empty data root makes the
// builder skip that check — the same state CI is in, where cv.md is gitignored
// and absent. Without it the builder reads the contributor's real cv.md (or, if
// the root pointed at tmp, this fixture) and refuses to write the swapped-fact
// fixtures at all.
const EMPTY_DATA_ROOT = join(tmp, 'empty-data-root');
mkdirSync(EMPTY_DATA_ROOT, { recursive: true });
writeFileSync(source, CV);
const options = (extra = {}) => ({ sourcePaths: [source], configPath: join(tmp, 'none.json'), ...extra });

function build(script, payload, ext) {
  const input = join(tmp, `${script}-${Math.random().toString(36).slice(2)}.json`);
  const output = `${input}.${ext}`;
  writeFileSync(input, JSON.stringify(payload));
  const run = spawnSync(process.execPath, [join(ROOT, script), input, output], {
    encoding: 'utf-8',
    env: { ...process.env, CAREER_OPS_ROOT: EMPTY_DATA_ROOT },
  });
  assert.equal(run.status, 0, describeSpawn(run, `${script} failed`));
  return readFileSync(output, 'utf-8');
}

const htmlPayload = ({ company, role, degree, org, certs }) => ({
  candidate: { name: 'Jane Doe' },
  summary: 'Engineer.',
  experience: [{ company, role, dates: '2019 – 2024', bullets: ['Led a team of 4 engineers.'] }],
  skills: [{ category: 'Languages', items: 'Python, Go' }],
  education: [{ title: degree, org }],
  certifications: certs.map(title => ({ title })),
});

const texPayload = ({ company, role, degree, org }) => ({
  name: 'Jane Doe',
  contact_line: 'Remote',
  email: { url: 'jane@example.com', display: 'jane@example.com' },
  education: [{ institution: org, location: 'Boston', degree, dates: '2015 - 2019' }],
  experience: [{ company, role, location: 'Remote', dates: '2019 - 2024', bullets: ['Led a team of 4 engineers.'] }],
  projects: [{ name: 'Tooling', tech: 'Python', dates: '2023', bullets: ['Built internal tools.'] }],
  skills: [{ category: 'Languages', items: 'Python, Go' }],
});

const TRUE = {
  company: 'Acme Corp', role: 'Senior Software Engineer', degree: 'BS Computer Science',
  org: 'State University', certs: ['AWS Certified Developer – Associate'],
};

const kinds = (facts) => facts.map(({ kind, value }) => `${kind}=${value}`).sort();

test('a truthful built HTML CV passes', () => {
  const result = verifyFacts(build('build-cv-html.mjs', htmlPayload(TRUE), 'html'), options());
  assert.equal(result.verdict, 'pass', JSON.stringify(result));
});

test('a swapped employer, degree, institution and certification in built HTML block', () => {
  const html = build('build-cv-html.mjs', htmlPayload({
    ...TRUE, company: 'Google', degree: 'PhD Computer Science', org: 'MIT', certs: ['CKA'],
  }), 'html');
  const result = verifyFacts(html, options());
  assert.equal(result.verdict, 'block');
  assert.deepEqual(kinds(result.unsupportedFacts), [
    'certification=cka', 'education=mit', 'education=phd computer science', 'employer=google',
  ]);
});

test('dates swapped between two valid employers in built HTML block (#6255)', () => {
  const multiCv = `# Jane Doe

## Experience

### Acme Corp — Remote
**Senior Software Engineer**
2019 – 2024

- Led a team of 4 engineers.

### Beta LLC — Boston, MA
**Software Engineer**
2015 – 2018

- Built microservices in Go.

## Education
BS Computer Science, State University

## Certifications
AWS Certified Developer – Associate

## Skills
Python, Go
`;
  const multiSource = join(tmp, 'cv-multi.md');
  writeFileSync(multiSource, multiCv);

  const swappedHtml = build('build-cv-html.mjs', {
    ...htmlPayload(TRUE),
    experience: [
      { company: 'Acme Corp', role: 'Senior Software Engineer', dates: '2015 – 2018', bullets: ['Led team.'] },
      { company: 'Beta LLC', role: 'Software Engineer', dates: '2019 – 2024', bullets: ['Built services.'] },
    ],
  }, 'html');
  const result = verifyFacts(swappedHtml, options({ sourcePaths: [multiSource] }));
  assert.equal(result.verdict, 'block');
  assert.deepEqual(kinds(result.unsupportedFacts), [
    'employment-dates=acme corp: 2015 – 2018',
    'employment-dates=beta llc: 2019 – 2024',
  ]);
});

test('job-period matches regardless of dash style (hyphen, en-dash, em-dash, double-hyphen) (#6255)', () => {
  // Source has "2019 – 2024" (en-dash). Generated HTML with ASCII hyphen "2019 - 2024" must pass.
  const htmlHyphen = build('build-cv-html.mjs', {
    ...htmlPayload(TRUE),
    experience: [{ company: 'Acme Corp', role: 'Senior Software Engineer', dates: '2019 - 2024', bullets: ['Led a team of 4 engineers.'] }],
  }, 'html');
  assert.equal(verifyFacts(htmlHyphen, options()).verdict, 'pass');

  // Double hyphen "2019 -- 2024" must also pass.
  const htmlDoubleHyphen = build('build-cv-html.mjs', {
    ...htmlPayload(TRUE),
    experience: [{ company: 'Acme Corp', role: 'Senior Software Engineer', dates: '2019 -- 2024', bullets: ['Led a team of 4 engineers.'] }],
  }, 'html');
  assert.equal(verifyFacts(htmlDoubleHyphen, options()).verdict, 'pass');
});

test('an unsourced job title in built HTML warns and does not block', () => {
  const html = build('build-cv-html.mjs', htmlPayload({ ...TRUE, role: 'Principal Engineer' }), 'html');
  const result = verifyFacts(html, options());
  assert.equal(result.verdict, 'warn', 'titles warn, as cv-title-check.mjs does');
  assert.deepEqual(kinds(result.advisoryFacts), ['title=principal engineer']);
  assert.deepEqual(result.unsupportedFacts, []);
});

test('allow_facts accepts a verified structured field', () => {
  const config = join(tmp, 'allow.json');
  writeFileSync(config, JSON.stringify({ allow_facts: ['Google'] }));
  const html = build('build-cv-html.mjs', htmlPayload({ ...TRUE, company: 'Google' }), 'html');
  assert.equal(verifyFacts(html, options({ configPath: config })).verdict, 'pass');
});

test('the organization slot of a built LaTeX CV blocks, the title slot warns', () => {
  assert.equal(verifyFacts(build('build-cv-latex.mjs', texPayload(TRUE), 'tex'), options()).verdict, 'pass');

  const swapped = verifyFacts(build('build-cv-latex.mjs', texPayload({ ...TRUE, company: 'Google', org: 'MIT' }), 'tex'), options());
  assert.equal(swapped.verdict, 'block');
  assert.deepEqual(kinds(swapped.unsupportedFacts), ['organization=google', 'organization=mit']);

  const retitled = verifyFacts(build('build-cv-latex.mjs', texPayload({ ...TRUE, role: 'Principal Engineer' }), 'tex'), options());
  assert.equal(retitled.verdict, 'warn');
  assert.deepEqual(kinds(retitled.advisoryFacts), ['title=principal engineer']);
});

test('a LaTeX escape inside a field is read as the character', () => {
  const claims = structuredFieldClaims(String.raw`\begin{document}
    \resumeSubheading
      {AT\&T Labs}{2019 - 2024}
      {R\&D Engineer}{Remote}
  \end{document}`);
  assert.deepEqual(kinds(claims), ['organization=at&t labs', 'title=r&d engineer']);
});

test('the \\resumeSubheading definition in a preamble is not a claim', () => {
  const tex = String.raw`\documentclass{article}
\newcommand{\resumeSubheading}[4]{\item #1 #2 #3 #4}
\begin{document}
\end{document}`;
  assert.deepEqual(structuredFieldClaims(tex), []);
});

test('a tool on the skills line blocks when the source never names it', () => {
  const html = build('build-cv-html.mjs', {
    ...htmlPayload(TRUE),
    skills: [{ category: 'Platforms', items: 'Kubernetes, Terraform' }],
  }, 'html');
  const result = verifyFacts(html, options());
  assert.equal(result.verdict, 'block');
  assert.deepEqual(kinds(result.unsupportedFacts), ['tool=kubernetes', 'tool=terraform']);
});

test('a nowrap span inside a title keeps its hyphenated word (#5632)', () => {
  // generate-pdf wraps hyphenated words in an unclassed nowrap span before the
  // gate runs; reading that span as a nested field dropped "Full-Stack".
  const claims = structuredFieldClaims(
    '<div class="job-role">Senior <span style="white-space:nowrap">Full-Stack</span> Engineer</div>');
  assert.deepEqual(kinds(claims), ['title=senior full-stack engineer']);
});

test('a nowrap span inside an edu-title keeps its word and separates edu-org (#5632)', () => {
  const claims = structuredFieldClaims(
    '<div class="edu-title">M.Sc. <span style="white-space:nowrap">Human-Computer</span> Interaction <span class="edu-org">State University</span></div>');
  assert.deepEqual(kinds(claims), [
    'education=m.sc. human-computer interaction',
    'education=state university',
  ]);
});

test('a span structured field containing a nowrap span does not close early (#5632)', () => {
  const claims = structuredFieldClaims(
    '<span class="job-company">The <span style="white-space:nowrap">Coca-Cola</span> Company</span>');
  assert.deepEqual(kinds(claims), ['employer=the coca-cola company']);
});

test('nested edu-org with inner nowrap span is completely removed from edu-title (#5632)', () => {
  const claims = structuredFieldClaims(
    '<div class="edu-title">M.Sc. <span style="white-space:nowrap">Human-Computer</span> Interaction <span class="edu-org">The <span style="white-space:nowrap">State-University</span> of New York</span></div>');
  assert.deepEqual(kinds(claims), [
    'education=m.sc. human-computer interaction',
    'education=the state-university of new york',
  ]);
});



test('a claim that spans markdown links reads the link text, not the link targets', () => {
  const linked = join(tmp, 'cv-linked.md');
  writeFileSync(linked, `${CV}
## Previous Experience
***[*Fabrikam*](https://fabrikam.example/) *(Director),* [*Contoso*](http://contoso.example/) *(Engineer)*
`);
  const html = build('build-cv-html.mjs', {
    candidate: { name: 'Jane Doe' },
    summary: 'Engineer.',
    experience: [
      { company: 'Acme Corp', role: 'Senior Software Engineer', dates: '2019 – 2024', bullets: ['Led a team of 4 engineers.'] },
      { company: 'Previous Experience', role: 'Fabrikam (Director), Contoso (Engineer)', dates: '', bullets: [] },
    ],
    skills: [{ category: 'Languages', items: 'Python, Go' }],
  }, 'html');
  const result = verifyFacts(html, { sourcePaths: [linked], configPath: join(tmp, 'none.json') });
  const flagged = [...result.unsupportedFacts, ...result.advisoryFacts].map(({ value }) => value);
  assert.deepEqual(flagged.filter(value => /fabrikam|contoso/.test(value)), []);
});

test('a title the linked source does not hold is still flagged', () => {
  const linked = join(tmp, 'cv-linked2.md');
  writeFileSync(linked, `${CV}
## Previous Experience
[Fabrikam](https://fabrikam.example/) (Director)
`);
  const html = build('build-cv-html.mjs', {
    candidate: { name: 'Jane Doe' },
    summary: 'Engineer.',
    experience: [
      { company: 'Acme Corp', role: 'Senior Software Engineer', dates: '2019 – 2024', bullets: ['Led a team of 4 engineers.'] },
      { company: 'Previous Experience', role: 'Fabrikam (Vice President)', dates: '', bullets: [] },
    ],
    skills: [{ category: 'Languages', items: 'Python, Go' }],
  }, 'html');
  const result = verifyFacts(html, { sourcePaths: [linked], configPath: join(tmp, 'none.json') });
  const flagged = [...result.unsupportedFacts, ...result.advisoryFacts].map(({ value }) => value);
  assert.ok(flagged.some(value => /vice president/.test(value)));
});

test('emphasis in a second source file does not leave a stray asterisk in the first', () => {
  const a = join(tmp, 'cv-a.md');
  const b = join(tmp, 'digest-b.md');
  writeFileSync(a, `${CV}
## Previous Experience
***[*Fabrikam*](https://fabrikam.example/) *(Director),* [*Contoso*](http://contoso.example/) *(Engineer)*
`);
  writeFileSync(b, '# Digest\n\n**Led** the migration of 3 systems.\n');
  const html = build('build-cv-html.mjs', {
    candidate: { name: 'Jane Doe' },
    summary: 'Engineer.',
    experience: [
      { company: 'Acme Corp', role: 'Senior Software Engineer', dates: '2019 – 2024', bullets: ['Led a team of 4 engineers.'] },
      { company: 'Previous Experience', role: 'Fabrikam (Director), Contoso (Engineer)', dates: '', bullets: [] },
    ],
    skills: [{ category: 'Languages', items: 'Python, Go' }],
  }, 'html');
  const result = verifyFacts(html, { sourcePaths: [a, b], configPath: join(tmp, 'none.json') });
  const flagged = [...result.unsupportedFacts, ...result.advisoryFacts].map(({ value }) => value);
  assert.deepEqual(flagged.filter(value => /fabrikam|contoso/.test(value)), []);
});

for (const [label, linked] of [
  ['a target with nested parentheses', '[Fabrikam](https://en.wikipedia.org/wiki/Foo_(bar)) (Director), [Contoso](http://contoso.example/) (Engineer)'],
  ['a link title', '[Fabrikam](https://fabrikam.example/ "Fabrikam home") (Director), [Contoso](http://contoso.example/ \'Contoso\') (Engineer)'],
  ['reference-style links', '[Fabrikam][ml] (Director), [Contoso][] (Engineer)\n\n[ml]: https://fabrikam.example/ "Fabrikam"\n[Contoso]: http://contoso.example/'],
]) {
  test(`a claim spanning ${label} reads the link text`, () => {
    const linked_ = join(tmp, `cv-${Math.random().toString(36).slice(2)}.md`);
    writeFileSync(linked_, `${CV}\n## Previous Experience\n${linked}\n`);
    const html = build('build-cv-html.mjs', {
      candidate: { name: 'Jane Doe' },
      summary: 'Engineer.',
      experience: [
        { company: 'Acme Corp', role: 'Senior Software Engineer', dates: '2019 – 2024', bullets: ['Led a team of 4 engineers.'] },
        { company: 'Previous Experience', role: 'Fabrikam (Director), Contoso (Engineer)', dates: '', bullets: [] },
      ],
      skills: [{ category: 'Languages', items: 'Python, Go' }],
    }, 'html');
    const result = verifyFacts(html, { sourcePaths: [linked_], configPath: join(tmp, 'none.json') });
    const flagged = [...result.unsupportedFacts, ...result.advisoryFacts].map(({ value }) => value);
    assert.deepEqual(flagged.filter(value => /fabrikam|contoso/.test(value)), []);
  });
}

test('a reference definition does not swallow the next line as its title', () => {
  const linked = join(tmp, 'cv-refdef.md');
  writeFileSync(linked, `${CV}
## Previous Experience
[Fabrikam][ml]

[ml]: https://fabrikam.example/

(Director)
`);
  const html = build('build-cv-html.mjs', {
    candidate: { name: 'Jane Doe' },
    summary: 'Engineer.',
    experience: [
      { company: 'Acme Corp', role: 'Senior Software Engineer', dates: '2019 – 2024', bullets: ['Led a team of 4 engineers.'] },
      { company: 'Fabrikam', role: 'Director', dates: '', bullets: [] },
    ],
    skills: [{ category: 'Languages', items: 'Python, Go' }],
  }, 'html');
  const result = verifyFacts(html, { sourcePaths: [linked], configPath: join(tmp, 'none.json') });
  const flagged = [...result.unsupportedFacts, ...result.advisoryFacts].map(({ value }) => value);
  assert.deepEqual(flagged.filter(value => /director|fabrikam/.test(value)), []);
});

test('a reference definition title on the next line is not evidence', () => {
  const linked = join(tmp, 'cv-refdef2.md');
  writeFileSync(linked, `${CV}
## Previous Experience
[Fabrikam][ml]

[ml]: https://fabrikam.example/
(Director)
`);
  const html = build('build-cv-html.mjs', {
    candidate: { name: 'Jane Doe' },
    summary: 'Engineer.',
    experience: [
      { company: 'Acme Corp', role: 'Senior Software Engineer', dates: '2019 – 2024', bullets: ['Led a team of 4 engineers.'] },
      { company: 'Fabrikam', role: 'Director', dates: '', bullets: [] },
    ],
    skills: [{ category: 'Languages', items: 'Python, Go' }],
  }, 'html');
  const result = verifyFacts(html, { sourcePaths: [linked], configPath: join(tmp, 'none.json') });
  const flagged = [...result.unsupportedFacts, ...result.advisoryFacts].map(({ value }) => value);
  assert.ok(flagged.some(value => /director/.test(value)), 'the title text is not claimed as the role');
  assert.deepEqual(flagged.filter(value => /fabrikam/.test(value)), []);
});

for (const [label, linked] of [
  ['a nested-parenthesis target', '[Fabrikam](https://fabrikam.example/x_(Director))'],
  ['an escaped-parenthesis target', '[Fabrikam](https://fabrikam.example/x\\)(Director))'],
  ['an inline link title', '[Fabrikam](https://fabrikam.example/ "Director")'],
  ['a same-line reference-definition title', '[Fabrikam][ml]\n\n[ml]: https://fabrikam.example/ "Director"'],
  ['a reference-definition target on the line after its label', '[Fabrikam][ml]\n\n[ml]:\n  https://fabrikam.example/x_(Director)'],
  ['a reference-definition target in angle brackets holding a space', '[Fabrikam][ml]\n\n[ml]: <./fabrikam/x (Director).pdf>'],
]) {
  test(`a role that appears only in ${label} is not evidence`, () => {
    const source = join(tmp, `cv-meta-${Math.random().toString(36).slice(2)}.md`);
    writeFileSync(source, `${CV}\n## Previous Experience\n${linked}\n`);
    const html = build('build-cv-html.mjs', {
      candidate: { name: 'Jane Doe' },
      summary: 'Engineer.',
      experience: [
        { company: 'Acme Corp', role: 'Senior Software Engineer', dates: '2019 – 2024', bullets: ['Led a team of 4 engineers.'] },
        { company: 'Fabrikam', role: 'Director', dates: '', bullets: [] },
      ],
      skills: [{ category: 'Languages', items: 'Python, Go' }],
    }, 'html');
    const result = verifyFacts(html, { sourcePaths: [source], configPath: join(tmp, 'none.json') });
    const flagged = [...result.unsupportedFacts, ...result.advisoryFacts].map(({ value }) => value);
    assert.ok(flagged.some(value => /director/.test(value)), 'the metadata-only role is flagged');
    assert.deepEqual(flagged.filter(value => /fabrikam/.test(value)), []);
  });
}
