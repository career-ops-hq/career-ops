// tests/latex-locked-sections.test.mjs — cv.locked_sections on the LaTeX path (#10594)
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runLatexLockedSections } from '../generate-latex.mjs';
import { texToText } from '../lib/latex-locked-sections.mjs';

// The calls below run in this process, where a developer's own profile override
// would win over the fixture's profile.
const PROFILE_OVERRIDE = process.env.CAREER_OPS_PROFILE;
delete process.env.CAREER_OPS_PROFILE;
after(() => { if (PROFILE_OVERRIDE !== undefined) process.env.CAREER_OPS_PROFILE = PROFILE_OVERRIDE; });

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ALL = ['Professional Summary', 'Experience', 'Projects', 'Awards', 'Education', 'Skills'];

const CV = `# Jane Smith

## Professional Summary

Builds payment systems & tools; cut costs by 35%.

## Experience

### Example Corp — Berlin

**Backend Developer**

2021 - Present

- Built a **billing service** in Python
- Moved the ledger to C# and PostgreSQL

## Projects

### [Ledger CLI](https://example.com/ledger)

- Keeps books from the command line

## Awards

- Community Award, Example Foundation, 2023

## Education

### Example University — Berlin

BSc Computer Science, 2020

## Skills

- Languages: Python, SQL
`;

const PAYLOAD = {
  name: 'Jane Smith',
  contact_line: 'Berlin',
  email: { url: 'jane@example.com', display: 'jane@example.com' },
  linkedin: { url: 'https://example.com/in/jane', display: 'example.com/in/jane' },
  github: { url: 'https://example.com/jane', display: 'example.com/jane' },
  summary: 'Builds payment systems & tools; cut costs by 35%.',
  experience: [{
    company: 'Example Corp', role: 'Backend Developer', location: 'Berlin', dates: '2021 - Present',
    bullets: ['Built a **billing service** in Python', 'Moved the ledger to C# and PostgreSQL'],
  }],
  projects: [{ name: 'Ledger CLI', url: 'https://example.com/ledger', dates: '', bullets: ['Keeps books from the command line'] }],
  awards: [{ title: 'Community Award', org: 'Example Foundation', year: '2023' }],
  education: [{ institution: 'Example University', location: 'Berlin', degree: 'BSc Computer Science', dates: '2020' }],
  skills: [{ category: 'Languages', items: 'Python, SQL' }],
};

function workspace(t, { cv = CV, locked = ALL } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'latex-locked-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'config'));
  writeFileSync(join(root, 'cv.md'), cv);
  writeFileSync(join(root, 'config', 'profile.yml'), locked ? `cv:\n  locked_sections: ${JSON.stringify(locked)}\n` : 'cv: {}\n');
  return root;
}

const run = (script, args, root) => spawnSync(process.execPath, [join(ROOT, script), ...args], {
  cwd: root, encoding: 'utf-8', env: { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_PROFILE: '' },
});

/**
 * Build a .tex with the real builder and shipped template. cv.md is set aside
 * meanwhile: the builder's fact gate would stop some of the changes first.
 */
function build(root, change = () => {}) {
  const payload = structuredClone(PAYLOAD);
  change(payload);
  writeFileSync(join(root, 'cv.json'), JSON.stringify(payload));
  const cv = readFileSync(join(root, 'cv.md'), 'utf-8');
  rmSync(join(root, 'cv.md'));
  const result = run('build-cv-latex.mjs', [join(root, 'cv.json'), join(root, 'cv.tex')], root);
  writeFileSync(join(root, 'cv.md'), cv);
  assert.equal(result.status, 0, result.stderr);
  return readFileSync(join(root, 'cv.tex'), 'utf-8');
}

test('an untouched CV passes with every section locked', async (t) => {
  const root = workspace(t);
  assert.equal(await runLatexLockedSections(build(root), { root }), null);
});

for (const [name, change, expected] of [
  ['a dropped section', (p) => { delete p.awards; }, /'awards' was modified[\s\S]*Missing words: community award example foundation 2023/],
  ['a shortened bullet', (p) => { p.experience[0].bullets[1] = 'Moved the ledger to C#'; }, /'experience'[\s\S]*Missing words: and postgresql/],
  ['a paraphrased summary', (p) => { p.summary = 'Creates payment systems & tools; cut costs by 35%.'; }, /'summary'[\s\S]*Missing words: builds\nAdded words: creates/],
  ['an added skill', (p) => { p.skills[0].items += ', Rust'; }, /'skills'[\s\S]*Added words: rust/],
  ['swapped bullets', (p) => { p.experience[0].bullets.reverse(); }, /'experience'[\s\S]*out of order/],
  ['words moved between bullets', (p) => {
    p.experience[0].bullets = ['Built a billing service in PostgreSQL', 'Moved the ledger to C# and Python'];
  }, /'experience'[\s\S]*reworded, split, merged or out of order/],
]) {
  test(`${name} is reported`, async (t) => {
    const root = workspace(t);
    assert.match(await runLatexLockedSections(build(root, change), { root }), expected);
  });
}

test('changes to sections that are not locked are allowed', async (t) => {
  const root = workspace(t, { locked: ['Awards'] });
  const tex = build(root, (p) => { p.summary = 'Something else.'; p.experience[0].bullets.reverse(); });
  assert.equal(await runLatexLockedSections(tex, { root }), null);
});

test('no locked_sections, an empty list or no profile changes nothing', async (t) => {
  for (const locked of [null, []]) {
    assert.equal(await runLatexLockedSections('no sections here', { root: workspace(t, { locked }) }), null);
  }
  const root = workspace(t);
  rmSync(join(root, 'config'), { recursive: true });
  assert.equal(await runLatexLockedSections('no sections here', { root }), null);
});

test('a locked name that is in no source is reported', async (t) => {
  const root = workspace(t, { locked: ['Volunteering'] });
  assert.match(await runLatexLockedSections(build(root), { root }), /'volunteering' not found[\s\S]*'awards'/);
});

test('latex-tex compares with the user\'s own .tex, not with cv.md', async (t) => {
  const root = workspace(t, { locked: ['Skills'] });
  const own = readFileSync(join(ROOT, 'examples', 'latex-tex', 'resume-subheading.tex'), 'utf-8');
  const source = join(root, 'resume.tex');
  writeFileSync(source, own);
  const options = { root, extraSources: [source], compileOnly: true };
  assert.equal(await runLatexLockedSections(own, options), null);

  const head = own.lastIndexOf('\\section{', own.search(/\\section\{[^}]*Skills/) + 1);
  assert.ok(head > 0, 'the example has a skills section');
  const edited = own.slice(0, head) + own.slice(head).replace(/(\{: )(\w+)/, '$1Extra $2');
  assert.notEqual(edited, own);
  assert.match(await runLatexLockedSections(edited, options), /'skills'[\s\S]*Added words: extra/);
});

test('a locked section the user\'s own .tex never had does not block it', async (t) => {
  const root = workspace(t, { locked: ['Awards'] });
  const own = readFileSync(join(ROOT, 'examples', 'latex-tex', 'resume-subheading.tex'), 'utf-8');
  const source = join(root, 'resume.tex');
  writeFileSync(source, own);
  assert.equal(await runLatexLockedSections(own, { root, extraSources: [source], compileOnly: true }), null);
  assert.match(await runLatexLockedSections(own, { root, extraSources: [source] }), /'awards' was modified/);
});

test('commented-out LaTeX does not count as the section', async (t) => {
  const root = workspace(t, { locked: ['Awards'] });
  const tex = build(root).replace(/^(\s*)(\\resumeAwardHeading|\{\\textbf\{Community)/gm, '$1% $2');
  assert.match(await runLatexLockedSections(tex, { root }), /'awards' was modified/);
});

const TWO_JOBS = CV.replace('## Projects', `### Second Corp — Paris

**Data Developer**

2018 - 2020

- Wrote the nightly reports
- Ran the data warehouse

## Projects`);
const SECOND_JOB = {
  company: 'Second Corp', role: 'Data Developer', location: 'Paris', dates: '2018 - 2020',
  bullets: ['Wrote the nightly reports', 'Ran the data warehouse'],
};

for (const [name, change, expected] of [
  ['two untouched jobs pass', () => {}, null],
  ['dates swapped between jobs', ([a, b]) => { [a.dates, b.dates] = [b.dates, a.dates]; }, /moved between entries/],
  ['a bullet moved to another job', ([a, b]) => { b.bullets.unshift(a.bullets.pop()); }, /out of order: moved the ledger/],
  ['the first bullet moved to the job before', ([a, b]) => { a.bullets.push(b.bullets.shift()); }, /moved between entries/],
  ['jobs in another order', (jobs) => { jobs.reverse(); }, /moved between entries/],
  ['a bullet split in two', ([a]) => { a.bullets.splice(0, 1, 'Built a billing service', 'in Python'); }, /split, merged/],
  ['two bullets merged', ([a]) => { a.bullets = [a.bullets.join(' ')]; }, /split, merged/],
]) {
  test(`experience entries: ${name}`, async (t) => {
    const root = workspace(t, { cv: TWO_JOBS, locked: ['Experience'] });
    const tex = build(root, (p) => { p.experience.push(structuredClone(SECOND_JOB)); change(p.experience); });
    const issue = await runLatexLockedSections(tex, { root });
    if (expected) assert.match(issue, expected);
    else assert.equal(issue, null);
  });
}

test('reordered words outside an entry are reported', async (t) => {
  const root = workspace(t, { locked: ['Professional Summary'] });
  const tex = build(root, (p) => { p.summary = 'Builds tools & payment systems; cut costs by 35%.'; });
  assert.match(await runLatexLockedSections(tex, { root }), /order of the words changed/);
});

test('comments, tags and entities in cv.md are not expected as words', async (t) => {
  const cv = CV
    .replace('Builds payment systems & tools', '<!-- visibility: ask -->\nBuilds <b>payment</b> systems &amp; tools')
    .replace('- Languages', '- <br>Languages');
  const root = workspace(t, { cv, locked: ['Professional Summary', 'Skills'] });
  assert.equal(await runLatexLockedSections(build(root), { root }), null);
});

test('a comment is hidden whole, and a code span keeps the comment it shows', async (t) => {
  const cv = CV.replace('- Keeps books from the command line', '- Keeps books <!-- see `ledger` docs --> from the command line `<!-- raw -->`');
  const root = workspace(t, { cv, locked: ['Projects'] });
  const bullet = (text) => build(root, (p) => { p.projects[0].bullets = [text]; });
  assert.equal(await runLatexLockedSections(bullet('Keeps books from the command line `<!-- raw -->`'), { root }), null);
  assert.match(await runLatexLockedSections(bullet('Keeps books from the command line'), { root }), /Missing words: raw/);
});

test('Markdown formatting in a bullet is read as shown', async (t) => {
  for (const [source, shown] of [['See [docs][ref] now', 'See docs now'], ['An un**believ**able *re*write', 'An unbelievable rewrite'],
    ['See [docs][] and [Docs][REF]', 'See [docs][] and Docs'], ['Uses [docs][api\\_v2] now', 'Uses docs now'], ['Uses [docs][ API\\_V2 ] now', 'Uses docs now'],
    ['Served 10**k** users in 40**ms**', 'Served 10k users in 40ms'], ['Cut **H**2O and ***Q***1 use', 'Cut H2O and Q1 use'], ['Ran 3*4*5 grids', 'Ran 3*4*5 grids'],
    ['Uses [red][blue] components', 'Uses [red][blue] components'],
    ['Read <https://example.com/a*b*c> twice', 'Read https://example.com/a*b*c twice'], ['Read https://example.com/a*b*c?x=1&amp;y=2', 'Read https://example.com/a*b*c?x=1&y=2'],
    ['Grid 3\\*4*5 cells', 'Grid 3*4*5 cells'], ['Grid a\\*b*c cells', 'Grid a*b*c cells'], ['Read https://example.com/a\\_b now', 'Read https://example.com/a_b now'],
    ['Read `https://example.com/a*b` now', 'Read https://example.com/a*b now'], ['Cut H<sub>2</sub>O use', 'Cut H2O use'], ['![logo](a.png) Built it', 'Built it'], ['Used std::vector<int> daily', 'Used std::vector<int> daily'],
    ['Built `API`s and pre`fix`es', 'Built APIs and prefixes'], ['Ran 3*4 and 2 * 5 grids', 'Ran 3*4 and 2 * 5 grids'], ['One<br />Two <span class="x">three</span>', 'One Two three'], ['Kept a<b and c>d', 'Kept a<b and c>d']]) {
    const cv = CV.replace('- Keeps books from the command line', `- ${source}\n\n[ref]: https://example.com/docs\n[api\\_v2]: https://example.com/docs`);
    const root = workspace(t, { cv, locked: ['Projects'] });
    const bullet = (text) => build(root, (p) => { p.projects[0].bullets = [text]; });
    assert.equal(await runLatexLockedSections(bullet(shown), { root }), null, source);
    assert.match(await runLatexLockedSections(bullet(`${shown} fast`), { root }), /Added words: fast/, source);
  }
});

test('a URL shown in cv.md must stay visible or become a link', async (t) => {
  const url = 'https://example.com/ledger';
  const root = workspace(t, { cv: CV.replace('[Ledger CLI](https://example.com/ledger)', `Ledger CLI ${url}`), locked: ['Projects'] });
  assert.equal(await runLatexLockedSections(build(root), { root }), null);
  const without = build(root, (p) => { delete p.projects[0].url; });
  assert.match(await runLatexLockedSections(without, { root }), /Missing links: example\.com\/ledger/);
  const other = build(root, (p) => { p.projects[0].bullets[0] += ' https://example.com/other'; });
  assert.match(await runLatexLockedSections(other, { root }), /Added links: example\.com\/other/);
});

test('a section the template cannot render says so', async (t) => {
  const root = workspace(t, { cv: `${CV}\n## Certifications\n\n- Example Certificate\n`, locked: ['Certifications'] });
  assert.match(await runLatexLockedSections(build(root), { root }), /'certifications'[\s\S]*has no such section/);
});

test('text inside iffalse does not count', async (t) => {
  const root = workspace(t, { locked: ['Awards'] });
  const tex = build(root).replace(/(\\resumeAwardListStart\n)([\s\S]*?)(\\resumeAwardListEnd)/, '$1\\iffalse $2 \\fi $3');
  assert.match(await runLatexLockedSections(tex, { root }), /Missing words: community award/);
});

test('a one-line project item passes, and its description may not be split', async (t) => {
  const cv = CV.replace('### [Ledger CLI](https://example.com/ledger)\n\n- Keeps books from the command line',
    '- **Ledger CLI** (Open Source) -- Keeps books from the command line\n- **Tally** (Go) -- Counts things');
  const root = workspace(t, { cv, locked: ['Projects'] });
  const projects = (p, ledger) => {
    p.projects = [{ name: 'Ledger CLI', context: 'Open Source', dates: '', bullets: ledger },
      { name: 'Tally', context: 'Go', dates: '', bullets: ['Counts things'] }];
  };
  assert.equal(await runLatexLockedSections(build(root, (p) => projects(p, ['Keeps books from the command line'])), { root }), null);
  const split = build(root, (p) => projects(p, ['Keeps books', 'from the command line']));
  assert.match(await runLatexLockedSections(split, { root }), /split, merged/);
});

test('a bold project name ends the heading, whatever punctuation it holds', async (t) => {
  for (const [line, name, context] of [['**Ledger CLI:** Keeps books from the command line', 'Ledger CLI:'],
    ['**Ledger CLI - Pro** -- Keeps books from the command line', 'Ledger CLI - Pro'],
    ['**Ledger CLI**, Go -- Keeps books from the command line', 'Ledger CLI', 'Go'],
    ['**Ledger CLI** (Python (3.12)) -- Keeps books from the command line', 'Ledger CLI', 'Python (3.12)']]) {
    const cv = CV.replace('### [Ledger CLI](https://example.com/ledger)\n\n- Keeps books from the command line', `- ${line}`);
    const root = workspace(t, { cv, locked: ['Projects'] });
    const project = (bullets) => build(root, (p) => { p.projects = [{ name, context, dates: '', bullets }]; });
    assert.equal(await runLatexLockedSections(project(['Keeps books from the command line']), { root }), null, line);
    assert.match(await runLatexLockedSections(project(['Keeps books', 'from the command line']), { root }), /split, merged/, line);
  }
});

test('a linked, italic or code project name may hold a separator', async (t) => {
  for (const name of ['[Ledger: Pro](https://example.com/ledger)', '[**Ledger: Pro**](https://example.com/ledger)',
    '**[Ledger: Pro](https://example.com/ledger)**', '[`Ledger: Pro`](https://example.com/ledger)', '*Ledger: Pro*', '`Ledger: Pro`']) {
    const cv = CV.replace('### [Ledger CLI](https://example.com/ledger)\n\n- Keeps books from the command line',
      `- ${name} -- Keeps books from the command line`);
    const root = workspace(t, { cv, locked: ['Projects'] });
    const project = (title, bullet) => build(root, (p) => { p.projects = [{ name: title, dates: '', bullets: [bullet] }]; });
    assert.equal(await runLatexLockedSections(project('Ledger: Pro', 'Keeps books from the command line'), { root }), null, name);
    assert.match(await runLatexLockedSections(project('Ledger: Pro Keeps books', 'from the command line'), { root }), /split, merged/, name);
    assert.match(await runLatexLockedSections(project('Ledger', 'Pro Keeps books from the command line'), { root }), /split, merged/, name);
  }
});

test('a separator inside the description does not move the end of the heading', async (t) => {
  for (const [head, name] of [['**Ledger CLI:**', 'Ledger CLI:'], ['**Ledger CLI**:', 'Ledger CLI'],
    ['**Ledger CLI** --', 'Ledger CLI'], ['Ledger CLI:', 'Ledger CLI'], ['Ledger CLI -', 'Ledger CLI'], ['**Ledger CLI**', 'Ledger CLI']]) {
    const cv = CV.replace('### [Ledger CLI](https://example.com/ledger)\n\n- Keeps books from the command line',
      `- ${head} Keeps books -- from the command line`);
    const root = workspace(t, { cv, locked: ['Projects'] });
    const project = (title, bullet) => build(root, (p) => { p.projects = [{ name: title, dates: '', bullets: [bullet] }]; });
    assert.equal(await runLatexLockedSections(project(name, 'Keeps books -- from the command line'), { root }), null, head);
    assert.match(await runLatexLockedSections(project(`${name} Keeps`, 'books -- from the command line'), { root }), /split, merged/, head);
    // After a plain name, or with no separator, "Keeps books" could be part of
    // the name or its context.
    if (head === '**Ledger CLI**' || !head.startsWith('**')) continue;
    assert.match(await runLatexLockedSections(project(`${name} Keeps books`, 'from the command line'), { root }), /split, merged/, head);
  }
});

test('a code span inside a link keeps the link target hidden', async (t) => {
  const cv = CV.replace('- Keeps books from the command line', '- Keeps books with [`ledger`](docs/ledger.md)');
  const root = workspace(t, { cv, locked: ['Projects'] });
  const tex = build(root, (p) => { p.projects[0].bullets = ['Keeps books with `ledger`']; });
  assert.equal(await runLatexLockedSections(tex, { root }), null);
});

test('a heading may not take the start of a bullet', async (t) => {
  const root = workspace(t, { locked: ['Projects'] });
  const tex = build(root, (p) => { p.projects[0].name = 'Ledger CLI Keeps books'; p.projects[0].bullets = ['from the command line']; });
  assert.match(await runLatexLockedSections(tex, { root }), /split, merged/);
});

test('escaped characters, code spans and URL case are read as shown', async (t) => {
  const cv = CV.replace('- Keeps books from the command line', '- Keeps books from `ledger<T>` at https://example.com/~jane/Docs');
  const root = workspace(t, { cv, locked: ['Projects'] });
  const bullet = (text) => build(root, (p) => { p.projects[0].bullets = [text]; });
  assert.equal(await runLatexLockedSections(bullet('Keeps books from `ledger<T>` at https://example.com/~jane/Docs'), { root }), null);
  assert.match(await runLatexLockedSections(bullet('Keeps books from `ledger<T>` at https://example.com/~jane/docs'), { root }),
    /Missing links: example\.com\/~jane\/Docs[\s\S]*Added links: example\.com\/~jane\/docs/);
});

test('texToText keeps the text and drops layout', () => {
  const text = (tex) => texToText(tex).replace(/\s+/g, ' ').trim();
  assert.equal(text(String.raw`\vspace{-3pt}\href{https://example.com/a}{\textbf{R\&D}} 35\%`), 'R&D 35%');
  assert.equal(text(String.raw`\begin{itemize}[leftmargin=0.1in, label={}]\item One\\[4pt] Two\end{itemize}`), 'One Two');
  assert.equal(text(String.raw`a\textasciitilde{}b \textless{}T\textgreater{} x\textbar y`), 'a~b <T> x|y');
  assert.equal(text(String.raw`\begin{tabularx}{\textwidth}{@{}lX@{}}Go & Rust\end{tabularx}`), 'Go & Rust');
});

test('the CLI blocks before compiling, even with the fact check skipped', (t) => {
  const root = workspace(t);
  build(root, (p) => { delete p.awards; });
  const result = run('generate-latex.mjs', [join(root, 'cv.tex'), join(root, 'cv.pdf'), '--skip-fact-check'], root);
  assert.equal(result.status, 1);
  const report = JSON.parse(result.stdout);
  assert.equal(report.valid, false);
  assert.equal(report.compiled, false);
  assert.match(report.issues[0], /Locked section 'awards' was modified/);
});
