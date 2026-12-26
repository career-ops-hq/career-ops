// Opt-in CV content variants (#6792): data/cv-variants/<name>.md reorder,
// condense or omit what cv.md says, and never add a claim.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseCvExperience } from '../cv-title-check.mjs';
import { resolveVariant, checkVariant, auditCvVariants, variantForArchetype, attributionProblems } from '../lib/cv-variants.mjs';

const CV = `# Jane Doe

## Work Experience

### Acme Corp -- Sydney

**Senior Engineer**
2020-2024

- Cut deploy time from 2 weeks to 4 hours with GitHub Actions
- Led a team of 3 engineers

### Beta Ltd -- Remote

**Engineer**
2018-2020

- Built an NLP pipeline with 94% accuracy
`;

function workspace(variants = {}, cv = CV) {
  const root = mkdtempSync(join(tmpdir(), 'co-variants-'));
  writeFileSync(join(root, 'cv.md'), cv);
  mkdirSync(join(root, 'data', 'cv-variants'), { recursive: true });
  mkdirSync(join(root, 'config'), { recursive: true });
  for (const [file, text] of Object.entries(variants)) writeFileSync(join(root, 'data', 'cv-variants', file), text);
  return root;
}

const OMIT_AND_REORDER = `# Jane Doe

## Work Experience

### Beta Ltd -- Remote

**Engineer**
2018-2020

- Built an NLP pipeline with 94% accuracy

### Acme Corp -- Sydney

**Senior Engineer**
2020-2024

- Led a team of 3 engineers
`;

test('no variant named resolves to cv.md', () => {
  const root = workspace();
  assert.equal(resolveVariant(undefined, { root }), join(root, 'cv.md'));
});

test('a named variant resolves to its file, name normalised', () => {
  const root = workspace({ 'data-science.md': OMIT_AND_REORDER });
  assert.equal(resolveVariant('Data Science', { root }), join(root, 'data', 'cv-variants', 'data-science.md'));
});

test('a missing variant throws and does not fall back to cv.md', () => {
  assert.throws(() => resolveVariant('nope', { root: workspace() }), /nope/);
});

test('a variant that does not parse throws', () => {
  const root = workspace({ 'empty.md': '# Jane\n\nNothing here.\n' });
  assert.throws(() => resolveVariant('empty', { root }), /parse/);
});

test('reordering and omitting cv.md content is clean', () => {
  const root = workspace({ 'a.md': OMIT_AND_REORDER });
  assert.deepEqual(checkVariant('a', { root }).problems, []);
});

test('an added claim is a facts problem', () => {
  const root = workspace({ 'a.md': OMIT_AND_REORDER.replace('Led a team of 3 engineers', 'Led a team of 30 engineers and grew revenue 250%') });
  const types = checkVariant('a', { root }).problems.map((p) => p.type);
  assert.ok(types.includes('facts'), JSON.stringify(types));
});

test('config allowances do not support a variant claim (#6792)', () => {
  const root = workspace({ 'a.md': OMIT_AND_REORDER.replace('Led a team of 3 engineers', 'Led a team of 3 engineers and cut costs 40%') });
  writeFileSync(join(root, 'config', 'cv-facts.json'), JSON.stringify({ allow_metrics: ['40%'] }));
  const types = checkVariant('a', { root }).problems.map((p) => p.type);
  assert.ok(types.includes('facts'), JSON.stringify(types));
});

test('an inflated title is a title problem', () => {
  const root = workspace({ 'a.md': OMIT_AND_REORDER.replace('**Senior Engineer**', '**VP of Engineering**') });
  const problems = checkVariant('a', { root }).problems;
  const title = problems.find((p) => p.type === 'title');
  assert.ok(title, JSON.stringify(problems));
  assert.match(title.detail, /VP of Engineering/);
});

test('audit reports only variants with problems, and [] with none', () => {
  assert.deepEqual(auditCvVariants({ root: workspace() }), []);
  const root = workspace({ 'good.md': OMIT_AND_REORDER, 'bad.md': '# Jane\n' });
  const findings = auditCvVariants({ root });
  assert.deepEqual(findings.map((f) => f.name), ['bad']);
  assert.equal(findings[0].problems[0].type, 'parse');
});

test('a file name --variant cannot select is a name problem, and the audit still runs', () => {
  const root = workspace({ 'Back End.md': OMIT_AND_REORDER, 'bad.md': '# Jane\n' });
  const findings = auditCvVariants({ root });
  assert.deepEqual(findings.map((f) => f.problems[0].type), ['name', 'parse']);
  assert.match(findings[0].problems[0].detail, /back-end\.md/);
});

test('a job cv.md does not have is an added problem', () => {
  const root = workspace({ 'a.md': `${OMIT_AND_REORDER}
### Gamma Inc -- Perth

**Director**
2024-2025

- Ran a 40 person org
` });
  const added = checkVariant('a', { root }).problems.filter((p) => p.type === 'added');
  assert.equal(added.length, 1, JSON.stringify(added));
  assert.match(added[0].detail, /Gamma Inc/);
});

test('a date range rewritten from cv.md is an added problem', () => {
  const root = workspace({ 'a.md': OMIT_AND_REORDER.replace('2018-2020', '2017-2020') });
  const added = checkVariant('a', { root }).problems.filter((p) => p.type === 'added');
  assert.equal(added.length, 1, JSON.stringify(added));
  assert.match(added[0].detail, /2017-2020/);
});

test('a condensed variant (fewer bullets, one job) is clean', () => {
  const root = workspace({ 'a.md': '## Work Experience\n\n### Acme Corp -- Sydney\n\n**Senior Engineer**\n2020-2024\n\n- Led a team of 3 engineers\n' });
  assert.deepEqual(checkVariant('a', { root }).problems, []);
});

const PARTIAL = `## Work Experience

### Acme Corp -- Sydney

**Senior Engineer**
2020-2024

- Led a team of 3 engineers

### Beta Ltd -- Remote

Engineer, 2018-2020

- Built an NLP pipeline with 94% accuracy
`;

test('a variant with one present job that does not parse is rejected, not trusted', () => {
  const root = workspace({ 'p.md': PARTIAL });
  assert.throws(() => resolveVariant('p', { root }), /Beta Ltd/);
  const parse = checkVariant('p', { root }).problems.find((p) => p.type === 'parse');
  assert.ok(parse, 'expected a parse problem');
  assert.match(parse.detail, /Beta Ltd/);
});

test('an ambiguous title comparison (duplicate company and dates) is a problem with both titles', () => {
  const dup = `${OMIT_AND_REORDER}
### Acme Corp -- Sydney

**Staff Engineer**
2020-2024

- Led a team of 3 engineers
`;
  const root = workspace({ 'a.md': dup });
  const amb = checkVariant('a', { root }).problems.find((p) => p.type === 'ambiguous');
  assert.ok(amb, 'expected an ambiguous problem');
  assert.match(amb.detail, /Senior Engineer/);
  assert.match(amb.detail, /Staff Engineer/);
});

test('a fact-check coverage gap is a non-blocking facts problem', () => {
  const es = `## Experiencia

### Acme Corp -- Sydney

**Senior Engineer**
2020-2024

- Dirigi un equipo de ingenieros en la nube y mejore los procesos de entrega continua
`;
  const root = workspace({ 'a.md': es });
  const problems = checkVariant('a', { root }).problems;
  const cov = problems.find((p) => p.type === 'facts' && /could not cover/.test(p.detail));
  assert.ok(cov, JSON.stringify(problems));
});

test('a warn_phrases hit surfaces as a non-blocking advisory problem (#6792)', () => {
  const root = workspace({ 'a.md': OMIT_AND_REORDER });
  writeFileSync(join(root, 'config', 'cv-facts.json'), JSON.stringify({ warn_phrases: ['NLP'] }));
  const types = checkVariant('a', { root }).problems.map((p) => p.type);
  assert.deepEqual(types, ['advisory']);
});

const BULLET_AS_DATES = `# Jane Doe

## Work Experience

### Acme Corp -- Sydney

**CTO**
- Led a team of 3 engineers
`;

test('a job whose line after the title is a bullet, not dates, is rejected (#6792)', () => {
  const root = workspace({ 'bad.md': BULLET_AS_DATES });
  assert.throws(() => resolveVariant('bad', { root }), /could not be parsed/);
  assert.equal(checkVariant('bad', { root }).problems[0].type, 'parse');
});

test('a job whose line after the title is prose, not dates, is rejected (#6792)', () => {
  const root = workspace({ 'bad.md': BULLET_AS_DATES.replace('- Led a team of 3 engineers', 'Built a pipeline') });
  assert.throws(() => resolveVariant('bad', { root }), /could not be parsed/);
});

test('a `1)` ordered list item where the dates should be is rejected (#6792)', () => {
  const root = workspace({ 'bad.md': BULLET_AS_DATES.replace('- Led a team of 3 engineers', '1) Led a team of 3 engineers') });
  assert.throws(() => resolveVariant('bad', { root }), /could not be parsed/);
});

test('one unreadable variant is a read problem and the audit still checks the rest (#6792)', () => {
  const root = workspace({ 'bad.md': '# Jane\n' });
  mkdirSync(join(root, 'data', 'cv-variants', 'a.md'));
  const findings = auditCvVariants({ root });
  assert.deepEqual(findings.map((f) => [f.name, f.problems[0].type]), [['a', 'read'], ['bad', 'parse']]);
});

test('numeric prose where the dates should be is rejected, real date shapes are kept (#6792)', () => {
  const root = workspace({ 'bad.md': BULLET_AS_DATES.replace('- Led a team of 3 engineers', 'Built 3 pipelines') });
  assert.throws(() => resolveVariant('bad', { root }), /could not be parsed/);
  for (const prose of ['Presented quarterly results', 'Currently hiring']) {
    const r = workspace({ 'bad.md': BULLET_AS_DATES.replace('- Led a team of 3 engineers', prose) });
    assert.throws(() => resolveVariant('bad', { root: r }), /could not be parsed/, prose);
  }
  for (const dates of ["Jan '21 - Dec '23", 'Jan ’21 – Present', '2020-2024', '2019 – 2024', 'Mar 2021 - Present', '03/21 - 05/23', '2021年3月 - 至今', '**2020 -- 2024**', 'Current']) {
    const ok = workspace({ 'ok.md': BULLET_AS_DATES.replace('- Led a team of 3 engineers', `${dates}\n\n- Led a team of 3 engineers`) });
    assert.doesNotThrow(() => resolveVariant('ok', { root: ok }), dates);
  }
});

test('a bullet moved under another employer is an attribution problem (#6792)', () => {
  const moved = OMIT_AND_REORDER.replace('- Led a team of 3 engineers', '- Led a team of 3 engineers\n- Built an NLP pipeline with 94% accuracy');
  const root = workspace({ 'a.md': moved });
  const problems = checkVariant('a', { root }).problems;
  const attr = problems.find((p) => p.type === 'attribution');
  assert.ok(attr, JSON.stringify(problems));
  assert.match(attr.detail, /Acme Corp/);
  assert.match(attr.detail, /Beta Ltd/);
});

test('a reworded bullet moved under another employer is an attribution problem (#6792)', () => {
  const moved = OMIT_AND_REORDER.replace('- Led a team of 3 engineers', '- Led a team of 3 engineers\n- Built a NLP pipeline with 94% accuracy');
  const attr = checkVariant('a', { root: workspace({ 'a.md': moved }) }).problems.find((p) => p.type === 'attribution');
  assert.ok(attr);
  assert.match(attr.detail, /Beta Ltd/);
});

test('a reworded bullet under its own employer is not an attribution problem (#6792)', () => {
  const own = OMIT_AND_REORDER.replace('Built an NLP pipeline with 94% accuracy', 'Built a NLP pipeline with 94% accuracy');
  assert.deepEqual(checkVariant('a', { root: workspace({ 'a.md': own }) }).problems.filter((p) => p.type === 'attribution'), []);
});

test('a similar bullet that cv.md also has under the variant\'s own employer is not a move (#6792)', () => {
  const cv = CV.replace('- Led a team of 3 engineers', '- Led a team of 3 engineers\n- Built an NLP pipeline with 94% accuracy and docs');
  const moved = OMIT_AND_REORDER.replace('- Led a team of 3 engineers', '- Led a team of 3 engineers\n- Built a NLP pipeline with 94% accuracy and docs');
  assert.deepEqual(checkVariant('a', { root: workspace({ 'a.md': moved }, cv) }).problems.filter((p) => p.type === 'attribution'), []);
});

test('a condensed variant with its own bullets has no attribution problem (#6792)', () => {
  const condensed = OMIT_AND_REORDER.replace('- Led a team of 3 engineers', '- Cut deploy time from 2 weeks to 4 hours with GitHub Actions');
  const root = workspace({ 'a.md': condensed });
  assert.deepEqual(checkVariant('a', { root }).problems.filter((p) => p.type === 'attribution'), []);
});

// Archetype mapping (#6792): cv.variants in config/profile.yml.
const withMap = (yaml, variants = { 'backend.md': OMIT_AND_REORDER }) => {
  const root = workspace(variants);
  writeFileSync(join(root, 'config', 'profile.yml'), yaml);
  return root;
};

test('a mapped archetype selects its variant, case and spacing normalised', () => {
  const root = withMap('cv:\n  variants:\n    backend: ["Backend Engineer", "Platform Engineer"]\n');
  assert.equal(variantForArchetype('  backend   ENGINEER ', { root }), 'backend');
});

test('an unmapped archetype, no cv.variants and no profile all select nothing', () => {
  assert.equal(variantForArchetype('Data Analyst', { root: withMap('cv:\n  variants:\n    backend: ["Backend Engineer"]\n') }), null);
  assert.equal(variantForArchetype('Backend Engineer', { root: withMap('cv:\n  template: modern\n') }), null);
  assert.equal(variantForArchetype('Backend Engineer', { root: workspace() }), null);
  assert.equal(variantForArchetype('', { root: workspace() }), null);
});

test('an archetype mapped by two variants throws naming both', () => {
  const root = withMap('cv:\n  variants:\n    a: ["Backend Engineer"]\n    b: ["backend engineer"]\n');
  assert.throws(() => variantForArchetype('Backend Engineer', { root }), /a.*b|b.*a/);
});

test('a non-list entry is ignored by the resolver and does not hide a valid mapping', () => {
  const root = withMap('cv:\n  variants:\n    a: "Backend Engineer"\n    b: ["Other"]\n');
  assert.equal(variantForArchetype('Backend Engineer', { root }), null);
  assert.equal(variantForArchetype('Other', { root }), 'b');
});

test('a mapped variant that is missing or unparseable stops through resolveVariant', () => {
  const root = withMap('cv:\n  variants:\n    ghost: ["Ghost"]\n    bad: ["Bad"]\n', { 'bad.md': '# Jane\n' });
  assert.throws(() => resolveVariant(variantForArchetype('Ghost', { root }), { root }), /ghost/);
  assert.throws(() => resolveVariant(variantForArchetype('Bad', { root }), { root }), /parse/);
});

test('auditCvVariants flags a mapping to a missing file, an invalid entry and a duplicate', () => {
  const root = withMap('cv:\n  variants:\n    ghost: ["Ghost"]\n    bad: "x"\n    a: ["Same"]\n    backend: ["same"]\n');
  const found = auditCvVariants({ root });
  const types = found.flatMap((f) => f.problems.map((p) => p.type));
  for (const t of ['map-missing', 'map-invalid', 'map-duplicate']) assert.ok(types.includes(t), JSON.stringify(found));
});

test('a healthy mapping adds no audit finding', () => {
  const root = withMap('cv:\n  variants:\n    backend: ["Backend Engineer"]\n');
  assert.deepEqual(auditCvVariants({ root }), []);
});

test('an equivalent date spelling still pairs the entry for attribution (#6792)', () => {
  const moved = OMIT_AND_REORDER.replace('2020-2024', '2020 – 2024').replace('- Led a team of 3 engineers', '- Led a team of 3 engineers\n- Built an NLP pipeline with 94% accuracy');
  const root = workspace({ 'a.md': moved });
  assert.ok(checkVariant('a', { root }).problems.some((p) => p.type === 'attribution'));
});

test('a default-root call reads the profile CAREER_OPS_PROFILE names', () => {
  const root = workspace({ 'backend.md': OMIT_AND_REORDER });
  const alt = join(root, 'alt-profile.yml');
  writeFileSync(alt, 'cv:\n  variants:\n    backend: ["Backend Engineer"]\n');
  const prev = { r: process.env.CAREER_OPS_ROOT, p: process.env.CAREER_OPS_PROFILE };
  process.env.CAREER_OPS_ROOT = root;
  process.env.CAREER_OPS_PROFILE = alt;
  try {
    assert.equal(variantForArchetype('Backend Engineer'), 'backend');
  } finally {
    for (const [k, v] of [['CAREER_OPS_ROOT', prev.r], ['CAREER_OPS_PROFILE', prev.p]]) v === undefined ? delete process.env[k] : (process.env[k] = v);
  }
});

test('a moved bullet is found whatever its wrapping (#6792)', () => {
  const cv = CV.replace('- Built an NLP pipeline with 94% accuracy', '- Built an NLP pipeline\n  with 94% accuracy');
  const moved = OMIT_AND_REORDER.replace('- Led a team of 3 engineers', '- Led a team of 3 engineers\n- Built an NLP pipeline with\n  94% accuracy');
  const root = workspace({ 'a.md': moved });
  writeFileSync(join(root, 'cv.md'), cv);
  assert.ok(checkVariant('a', { root }).problems.some((p) => p.type === 'attribution'));
});

test('an unindented continuation line is part of its bullet (#6792)', () => {
  const cv = CV.replace('- Built an NLP pipeline with 94% accuracy', '- Built an NLP pipeline\nwith 94% accuracy');
  const moved = OMIT_AND_REORDER.replace('- Led a team of 3 engineers', '- Led a team of 3 engineers\n- Built an NLP pipeline with 94% accuracy');
  const root = workspace({ 'a.md': moved });
  writeFileSync(join(root, 'cv.md'), cv);
  assert.ok(checkVariant('a', { root }).problems.some((p) => p.type === 'attribution'));
});

test('a numbered achievement moved under another employer is an attribution problem (#6792)', () => {
  const cv = CV.replace('- Built an NLP pipeline with 94% accuracy', '1. Built an NLP pipeline with 94% accuracy');
  const moved = OMIT_AND_REORDER.replace('- Led a team of 3 engineers', '- Led a team of 3 engineers\n2) Built an NLP pipeline with 94% accuracy');
  const root = workspace({ 'a.md': moved });
  writeFileSync(join(root, 'cv.md'), cv);
  assert.ok(checkVariant('a', { root }).problems.some((p) => p.type === 'attribution'));
});

test('prose with a year where the dates should be is rejected (#6792)', () => {
  for (const prose of ['Built a pipeline in 2021', 'Led the 2020 migration']) {
    const root = workspace({ 'bad.md': BULLET_AS_DATES.replace('- Led a team of 3 engineers', prose) });
    assert.throws(() => resolveVariant('bad', { root }), /could not be parsed/, prose);
  }
});

test('a dates line cv.md itself uses is accepted, in any language (#6792)', () => {
  const cv = CV.replace('2018-2020', 'Enero 2018 - Actualidad');
  const variant = OMIT_AND_REORDER.replace('2018-2020', 'Enero 2018 - Actualidad');
  const root = workspace({ 'es.md': variant });
  writeFileSync(join(root, 'cv.md'), cv);
  assert.doesNotThrow(() => resolveVariant('es', { root }));
  assert.deepEqual(checkVariant('es', { root }).problems.filter((p) => p.type === 'parse'), []);
});

test('a moved bullet that differs only by a final full stop is still an attribution problem (#6792)', () => {
  const moved = OMIT_AND_REORDER.replace('- Led a team of 3 engineers', '- Led a team of 3 engineers\n- Built an NLP pipeline with 94% accuracy.');
  const root = workspace({ 'a.md': moved });
  assert.ok(checkVariant('a', { root }).problems.some((p) => p.type === 'attribution'));
});

test('a condensed moved bullet that keeps the numbers is still an attribution problem (#6792)', () => {
  const cv = CV.replace('- Built an NLP pipeline with 94% accuracy', '- Led the design and delivery of an NLP pipeline reaching 94% accuracy across the whole platform');
  const moved = OMIT_AND_REORDER.replace('- Led a team of 3 engineers', '- Led a team of 3 engineers\n- Built an NLP pipeline, 94% accuracy');
  const root = workspace({ 'a.md': moved });
  writeFileSync(join(root, 'cv.md'), cv);
  assert.ok(checkVariant('a', { root }).problems.some((p) => p.type === 'attribution'));
});

const twoJobs = (acme, globex) => `# Jane Doe\n\n## Work Experience\n\n### Acme Corp -- Sydney\n\n**Senior Engineer**\n2020-2024\n\n- ${acme}\n\n### Globex -- Sydney\n\n**Engineer**\n2018-2020\n\n- ${globex}\n`;

test('a moved bullet with a changed metric is an attribution problem, not own-employer rewording (#6792)', () => {
  const cv = twoJobs('Reduced average API response latency by 30% with targeted database query optimisations', 'Reduced average API response latency by 40% with targeted database query optimisations');
  const variant = twoJobs('Reduced average API response latency by 40% with targeted database query optimisations', 'Reduced average API response latency by 40% with targeted database query optimisations');
  assert.equal(attributionProblems(variant, cv).length, 1);
  assert.match(attributionProblems(variant, cv)[0].detail, /Acme Corp/);
});

test('a deletion-only condensation of its own bullet is not an attribution problem (#6792)', () => {
  const cv = twoJobs('Built internal APIs in Python and Go', 'Built APIs in Python');
  assert.deepEqual(attributionProblems(twoJobs('Built APIs in Python', 'Built APIs in Python'), cv), []);
});

test('a moved bullet written with a • or – marker is an attribution problem (#6792)', () => {
  const cv = twoJobs('Reduced latency by 30% across the payment API platform', 'Built APIs in Python');
  for (const marker of ['•', '–']) {
    const variant = cv.replace('- Built APIs in Python', `- Built APIs in Python\n${marker} Reduced latency by 30% across the payment API platform`);
    assert.equal(attributionProblems(variant, cv).length, 1, marker);
  }
});

test('a moved bullet followed by an unindented label line is still an attribution problem (#6792)', () => {
  const cv = twoJobs('Reduced latency by 30% across the payment API platform', 'Built APIs in Python');
  const variant = cv.replace('- Built APIs in Python', '- Built APIs in Python\n- Reduced latency by 30% across the payment API platform\n**Stack:** Python, Go, Kubernetes, Terraform, AWS');
  assert.equal(attributionProblems(variant, cv).length, 1);
});

test('a condensed moved bullet without numbers is an attribution problem, a short generic one is not (#6792)', () => {
  const cv = twoJobs('Built Python ingestion pipelines for weekly finance reporting', 'Led a team of engineers across two time zones');
  assert.equal(attributionProblems(cv.replace('- Led a team', '- Built Python ingestion pipelines\n- Led a team'), cv).length, 1);
  const generic = twoJobs('Led a team of engineers across two time zones', 'Built APIs in Python');
  // Not a move, but nothing in Globex backs it either: review it.
  assert.deepEqual(attributionProblems(generic.replace('- Built APIs in Python', '- Built APIs in Python\n- Led a team'), generic).map((p) => p.type), ['unverified']);
});

test('a moved bullet whose number only loses its thousands comma is an attribution problem (#6792)', () => {
  const cv = twoJobs('Grew the platform to 1,000 active users in six months', 'Built APIs in Python');
  const variant = cv.replace('- Built APIs in Python', '- Built APIs in Python\n- Grew the platform to 1000 active users in six months');
  assert.equal(attributionProblems(variant, cv).length, 1);
});

test('a figure that moved to another outcome held by another employer is an attribution problem (#6792)', () => {
  const pairs = [
    ['Cut latency 30%', 'Reduced costs 30%', 'Cut costs 30%'],
    ['Cut US latency 30%', 'Cut EU costs 30%', 'Cut US costs 30%'],
    ['Improved test coverage 30%', 'Grew revenue 30%', 'Improved revenue 30%'],
    ['Cut latency by 30% for US customers', 'Cut costs by 30%', 'Cut costs by 30% for US customers'],
  ];
  for (const [own, other, variant] of pairs) {
    assert.deepEqual(attributionProblems(twoJobs(variant, other), twoJobs(own, other)).map((p) => p.type), ['attribution'], variant);
  }
});

test('a figure that keeps its own outcome words, or is a metric change, is not an attribution problem (#6792)', () => {
  const cv = twoJobs('Cut latency 30% for US customers', 'Cut costs 30%');
  for (const variant of ['Cut latency 30%', 'Reduced latency by 30%']) {
    assert.deepEqual(attributionProblems(twoJobs(variant, 'Cut costs 30%'), cv), [], variant);
  }
  const both = twoJobs('Cut US latency 30% and EU costs 30%', 'Built APIs in Python');
  assert.deepEqual(attributionProblems(twoJobs('Cut EU costs 30%', 'Built APIs in Python'), both), []);
  assert.deepEqual(attributionProblems(twoJobs('Cut US costs 30%', 'Built APIs in Python'), both).map((p) => p.type), ['metric']);
  // Another job holds "costs" but with 12%, not the variant's 30%: no figure is shared.
  assert.deepEqual(attributionProblems(twoJobs('Cut costs 30%', 'Reduced costs 12%'), twoJobs('Cut latency 30%', 'Reduced costs 12%')), []);
  // A hyphenated term both jobs share is one word of each, not a move.
  for (const [acme, globex] of [['Built real-time pipeline for 1M events', 'Designed real-time dashboards for 1M users'], ['Led cross-functional team of 12', 'Led cross-functional team of 12']]) {
    const same = twoJobs(acme, globex);
    assert.deepEqual(attributionProblems(same, same), [], acme);
  }
});

// Two roles under one ### heading: each role's bullets belong to that role (#6792).
const TWO_ROLES = '# Jane Doe\n\n## Work Experience\n\n### Acme Corp -- Sydney\n\n**Senior Engineer**\n2022 – Present\n\n- Led a team of 4 engineers\n\n**Engineer**\n2019 – 2022\n\n- Built the onboarding tool\n';

test('a bullet moved from the senior role to the earlier role under one heading is an attribution problem (#6792)', () => {
  assert.deepEqual(attributionProblems(TWO_ROLES, TWO_ROLES), []);
  const variant = TWO_ROLES.replace('- Led a team of 4 engineers\n\n', '').replace('- Built the onboarding tool', '- Built the onboarding tool\n- Led a team of 4 engineers');
  assert.deepEqual(attributionProblems(variant, TWO_ROLES).map((p) => p.type), ['attribution']);
});

test('a bold Highlights line over bullets is not a role, so its bullets stay with the role above (#6792)', () => {
  const cv = '# Jane Doe\n\n## Work Experience\n\n### Acme Corp -- Sydney\n\n**Senior Engineer**\n2022 – Present\n\n**Highlights**\n\n- Shipped X\n\n**Engineer**\n2019 – 2022\n\n- Built the onboarding tool\n';
  assert.deepEqual(attributionProblems(cv, cv), []);
  const variant = cv.replace('**Highlights**\n\n- Shipped X\n\n', '').replace('- Built the onboarding tool', '- Built the onboarding tool\n- Shipped X');
  assert.deepEqual(attributionProblems(variant, cv).map((p) => p.type), ['attribution']);
});

test('concurrent roles with the same company and dates are not attribution problems (#6792)', () => {
  const cv = `# Jane Doe\n\n## Work Experience\n\n### Acme Corp -- Sydney\n\n**Senior Engineer**\n2020-2024\n\n- Led the platform team through two cloud migrations\n\n### Acme Corp -- Sydney\n\n**Board Advisor**\n2020-2024\n\n- Advised the board on cloud strategy and annual spend\n`;
  assert.deepEqual(attributionProblems(cv, cv), []);
});

test('an attribution problem names the dates of the entry the bullet came from (#6792)', () => {
  const cv = twoJobs('Reduced latency by 30% across the payment API platform', 'Built APIs in Python');
  const variant = cv.replace('- Built APIs in Python', '- Built APIs in Python\n- Reduced latency by 30% across the payment API platform');
  assert.match(attributionProblems(variant, cv)[0].detail, /under Acme Corp \(2020-2024\) in cv\.md/);
});

test('a bullet under a renamed employer that cv.md states under another is an attribution problem (#6792)', () => {
  const cv = twoJobs('Reduced latency by 30% across the payment API platform', 'Built APIs in Python');
  const renamed = cv.replace('### Acme Corp -- Sydney', '### Initech -- Sydney');
  const p = attributionProblems(renamed, cv);
  assert.equal(p.length, 1);
  assert.match(p[0].detail, /under Acme Corp \(2020-2024\)/);
});

test('an own-employer condensation that only adds function words is not an attribution problem (#6792)', () => {
  const cv = twoJobs('Built Python ETL pipelines for financial reporting', 'Built financial reporting pipelines in Python for regulatory reporting');
  const variant = cv.replace('- Built Python ETL pipelines for financial reporting', '- Built financial reporting pipelines in Python');
  assert.deepEqual(attributionProblems(variant, cv), []);
});

// CodeRabbit Majors on 45a05fd0 (discussion_r4749753411, discussion_r4749753416).
test('an achievement moved as a paragraph line is an attribution problem (#6792)', () => {
  const cv = twoJobs('Led the platform team', 'Built an NLP pipeline with 94% accuracy');
  const variant = cv.replace('- Led the platform team', '- Led the platform team\n\nBuilt an NLP pipeline with 94% accuracy');
  assert.equal(attributionProblems(variant, cv).length, 1);
});

test('a paragraph line kept under its own employer is not an attribution problem (#6792)', () => {
  const cv = twoJobs('Led the platform team', 'Built APIs in Python').replace('- Led the platform team', 'Owned delivery of the payments platform for 12 banks\n\n- Led the platform team');
  assert.deepEqual(attributionProblems(cv, cv), []);
});

test('the title and dates lines are not claims (#6792)', () => {
  const cv = twoJobs('Led the platform team', 'Built APIs in Python');
  assert.deepEqual(attributionProblems(cv, cv), []);
});

test('a metric borrowed from another clause of a longer own bullet is an attribution problem (#6792)', () => {
  const cv = twoJobs('Reduced API latency by 30% and cut infrastructure costs by 40%', 'Reduced API latency by 40%');
  const variant = cv.replace('- Reduced API latency by 30% and cut infrastructure costs by 40%', '- Reduced API latency by 40%');
  assert.equal(attributionProblems(variant, cv).length, 1);
});

test('dropping a whole clause from an own bullet is not an attribution problem (#6792)', () => {
  const cv = twoJobs('Reduced API latency by 30% and cut infrastructure costs by 40%', 'Reduced API latency by 40%');
  for (const kept of ['Reduced API latency by 30%', 'Cut infrastructure costs by 40%']) {
    const variant = cv.replace('- Reduced API latency by 30% and cut infrastructure costs by 40%', `- ${kept}`);
    assert.deepEqual(attributionProblems(variant, cv), [], kept);
  }
});

test('a bold-only claim line after the dates line is an attribution problem (#6792)', () => {
  const cv = twoJobs('Reduced latency by 30% across the payment API platform', 'Built APIs in Python');
  const variant = cv.replace('- Built APIs in Python', '**Reduced latency by 30% across the payment API platform**\n\n- Built APIs in Python');
  assert.equal(attributionProblems(variant, cv).length, 1);
});

test('a bold localised dates line ends the header; a bold-only claim after it is an attribution problem (#6792)', () => {
  const cv = twoJobs('Built APIs in Python', 'Reduced latency by 30% across the payment API platform').replace('2020-2024', '**Febrero 2021 – Actualidad**');
  assert.deepEqual(attributionProblems(cv, cv), []);
  const variant = cv.replace('- Built APIs in Python', '**Reduced latency by 30% across the payment API platform**\n\n- Built APIs in Python');
  assert.equal(attributionProblems(variant, cv).length, 1);
});

test('a short clause with a number moved from another employer is an attribution problem (#6792)', () => {
  const cv = twoJobs('Cut latency by 30% and costs by 40%', 'Built APIs in Python');
  const variant = cv.replace('- Built APIs in Python', '- Built APIs in Python\n- Cut latency by 30%');
  assert.equal(attributionProblems(variant, cv).length, 1);
});

test('an achievement put in the title slot is an attribution problem; a changed title alone is not (#6792)', () => {
  const cv = twoJobs('Reduced latency by 30% across the payment API platform', 'Built APIs in Python');
  assert.equal(attributionProblems(cv.replace('**Engineer**', '**Reduced latency by 30% across the payment API platform**'), cv).length, 1);
  assert.deepEqual(attributionProblems(cv.replace('**Engineer**', '**Senior Engineer**'), cv), []);
});

test('another employer\'s sentence appended to a bullet is an attribution problem (#6792)', () => {
  const cv = twoJobs('Built reliable distributed billing infrastructure', 'Maintained internal support tools');
  for (const joined of ['- Maintained internal support tools.\n  Built reliable distributed billing infrastructure.', '- Maintained internal support tools. Built reliable distributed billing infrastructure.']) {
    assert.equal(attributionProblems(cv.replace('- Maintained internal support tools', joined), cv).length, 1, joined);
  }
});

test('an own bullet soft-wrapped over two lines is not an attribution problem (#6792)', () => {
  const cv = twoJobs('Built an NLP pipeline for claims triage with 94% accuracy across three insurers', 'Built APIs in Python');
  const variant = cv.replace('- Built an NLP pipeline for claims triage with 94% accuracy across three insurers', '- Built an NLP pipeline for claims triage\n  with 94% accuracy across three insurers');
  assert.deepEqual(attributionProblems(variant, cv), []);
});

test('another employer\'s claim appended after a comma, semicolon or "and" is an attribution problem (#6792)', () => {
  const cv = twoJobs('Built the billing platform in Go', 'Led a team of 8 engineers on migration');
  for (const joined of ['Built the billing platform in Go, leading a team of 8 engineers on migration', 'Built the billing platform in Go and led a team of 8 engineers on migration', 'Built the billing platform in Go; led a team of 8 engineers on migration']) {
    assert.equal(attributionProblems(cv.replace('- Built the billing platform in Go', `- ${joined}`), cv).length, 1, joined);
  }
});

test('own clauses joined into one bullet are not an attribution problem (#6792)', () => {
  const cv = twoJobs('Built the billing platform in Go\n- Cut costs by 40%', 'Led a team of 8 engineers on migration');
  const variant = cv.replace('- Built the billing platform in Go\n- Cut costs by 40%', '- Built the billing platform in Go, cut costs by 40%');
  assert.deepEqual(attributionProblems(variant, cv), []);
});

// CodeRabbit Majors on 0a8c1cca.
test('two employers\' bullets joined with a semicolon are an attribution problem (#6792)', () => {
  const cv = twoJobs('Built billing dashboards using Python SQL Docker Linux monitoring and automation', 'Built inventory synchronization services using Java');
  const joined = '- Built billing dashboards using Python SQL Docker Linux monitoring and automation; Built inventory synchronization services using Java';
  assert.equal(attributionProblems(cv.replace('- Built billing dashboards using Python SQL Docker Linux monitoring and automation', joined), cv).length, 1);
  assert.deepEqual(attributionProblems(cv, cv), []);
});

test('metrics swapped between outcomes are an attribution problem; a reword that keeps them is not (#6792)', () => {
  const cv = twoJobs('Reduced latency by 30% and costs by 40%', 'Reduced latency by 40% and costs by 30%');
  assert.equal(attributionProblems(cv.replace('- Reduced latency by 30% and costs by 40%', '- Reduced latency by 40% and costs by 30%'), cv).length, 1);
  assert.deepEqual(attributionProblems(cv, cv), []);
  assert.deepEqual(attributionProblems(cv.replace('- Reduced latency by 30% and costs by 40%', '- Cut latency by 30% and costs by 40%'), cv), []);
});

test('metrics swapped across "with" or "while" are an attribution problem (#6792)', () => {
  for (const [a, b] of [
    ['Reduced latency by 30% with costs down 40%', 'Reduced latency by 40% with costs down 30%'],
    ['Reduced latency by 30% while costs fell 40%', 'Reduced latency by 40% while costs fell 30%'],
    ['Grew revenue 20% after cutting churn 5%', 'Grew revenue 5% after cutting churn 20%'],
  ]) {
    const cv = twoJobs(a, b);
    assert.equal(attributionProblems(cv.replace(`- ${a}`, `- ${b}`), cv).length, 1, a);
    assert.deepEqual(attributionProblems(cv, cv), [], a);
  }
});

test('condensing or rewording an own bullet keeps its metrics valid (#6792)', () => {
  const cv = twoJobs('Reduced latency by 30% with costs down 40% across the platform', 'Built APIs in Python');
  for (const v of ['Reduced latency by 30% with costs down 40%', 'Reduced latency by 30%', 'Costs down 40%', 'Cut latency by 30% with costs down 40% across the platform']) {
    assert.deepEqual(attributionProblems(cv.replace('- Reduced latency by 30% with costs down 40% across the platform', `- ${v}`), cv), [], v);
  }
});

test('another employer\'s outcome with the same metric is an attribution problem (#6792)', () => {
  for (const [a, b] of [
    ['Reduced latency by 30% with caching', 'Reduced costs by 30% with caching'],
    ['Reworked onboarding, leading to 30% higher retention', 'Reworked onboarding, leading to 30% higher conversion'],
    ['Cut latency 30% on payments', 'Cut costs 30% on payments'],
  ]) {
    const cv = twoJobs(a, b);
    assert.equal(attributionProblems(cv.replace(`- ${a}`, `- ${b}`), cv).length, 1, a);
    assert.deepEqual(attributionProblems(cv, cv), [], a);
  }
});

test('own bullets joined into one are not moved when another employer has the joined wording (#6792)', () => {
  const cv = twoJobs('Built Kafka pipelines\n- Reduced latency by 30%', 'Built Kafka pipelines and reduced latency by 30%');
  assert.deepEqual(attributionProblems(cv.replace('- Built Kafka pipelines\n- Reduced latency by 30%', '- Built Kafka pipelines and reduced latency by 30%'), cv), []);
  assert.equal(attributionProblems(cv.replace('- Built Kafka pipelines\n- Reduced latency by 30%', '- Built Kafka pipelines and reduced costs by 30%'), cv).length, 1);
});

test('a metric does not borrow a word across "with" in its own bullet (#6792)', () => {
  const cv = twoJobs('Reduced latency by 30% with costs held steady', 'Reduced costs by 30%');
  assert.equal(attributionProblems(cv.replace('- Reduced latency by 30% with costs held steady', '- Reduced costs by 30%'), cv).length, 1);
  assert.deepEqual(attributionProblems(cv.replace('- Reduced latency by 30% with costs held steady', '- Reduced latency by 30%'), cv), []);
});

test('metrics swapped between outcomes under the same employer are a metric problem (#6792)', () => {
  const cv = twoJobs('Reduced latency by 30% and costs by 40%', 'Built APIs in Python');
  const p = attributionProblems(cv.replace('- Reduced latency by 30% and costs by 40%', '- Reduced latency by 40% and costs by 30%'), cv);
  assert.equal(p.length, 1);
  assert.equal(p[0].type, 'metric');
  assert.match(p[0].detail, /Acme Corp \(2020-2024\): "reduced latency by 40% and costs by 30%" pairs a figure with a different outcome than cv\.md/);
});

test('rewording that keeps each metric with its outcome is not a metric problem (#6792)', () => {
  for (const [o, v] of [
    ['Reduced latency by 30% and costs by 40%', 'Cut latency by 30% and costs by 40%'],
    ['Saved 40% of cloud spend', 'Saved cloud spend: 40% lower'],
    ['Improved conversion 12% across checkout', '12% conversion uplift'],
    ['Grew $2.5M ARR in two years', 'Grew ARR of $2.5M'],
    ['Reduced latency by 30% and costs by 40%', 'Reduced costs by 40%'],
  ]) {
    const cv = twoJobs(o, 'Built APIs in Python');
    assert.deepEqual(attributionProblems(cv.replace(`- ${o}`, `- ${v}`), cv), [], v);
  }
});

test('a single figure reworded or a dropped year is not a metric problem (#6792)', () => {
  for (const [o, v] of [['Shipped builds 40% faster', '40% reduction in build time'], ['Saved $2M migrating billing to AWS in 2021', 'Saved $2M migrating billing to AWS']]) {
    const cv = twoJobs(o, 'Built APIs in Python');
    assert.deepEqual(attributionProblems(cv.replace(`- ${o}`, `- ${v}`), cv), [], v);
  }
});

test('an outcome swap joined by "as", "after" or "so" is an attribution problem (#6792)', () => {
  for (const j of ['as', 'after', 'so']) {
    const cv = twoJobs(`Reduced latency by 30% ${j} costs fell`, 'Reduced costs by 30% overall');
    assert.equal(attributionProblems(cv.replace(`- Reduced latency by 30% ${j} costs fell`, `- Reduced costs by 30% ${j} latency fell`), cv).length, 1, j);
    assert.deepEqual(attributionProblems(cv, cv), [], j);
  }
});

test('a number-first own bullet reworded verb-first is not moved (#6792)', () => {
  const cv = twoJobs('30% of tickets resolved in week one', 'Resolved 30% of invoices in week one');
  assert.deepEqual(attributionProblems(cv.replace('- 30% of tickets resolved in week one', '- Resolved 30% of tickets in week one'), cv), []);
});

test('condensing or reordering a figure list is not a metric problem (#6792)', () => {
  for (const [o, v] of [
    ['Cut costs 20% in Q1 and 30% in Q2', 'Cut costs 30% in Q2'],
    ['Cut costs 20% in Q1 and 30% in Q2', 'Cut costs 30% in Q2 and 20% in Q1'],
    ['Delivered 3-5x throughput and 20% lower cost', 'Delivered 20% lower cost and 3-5x throughput'],
  ]) {
    const cv = twoJobs(o, 'Built APIs in Python');
    assert.deepEqual(attributionProblems(cv.replace(`- ${o}`, `- ${v}`), cv), [], v);
  }
});

test('a reversed "from X to Y" is a metric problem (#6792)', () => {
  for (const [o, v] of [['Raised coverage from 40% to 90%', 'Raised coverage from 90% to 40%'], ['Cut deploy time from 2 weeks to 4 hours', 'Cut deploy time from 4 hours to 2 weeks']]) {
    const cv = twoJobs(o, 'Built APIs in Python');
    const p = attributionProblems(cv.replace(`- ${o}`, `- ${v}`), cv);
    assert.equal(p.length, 1, v);
    assert.equal(p[0].type, 'metric', v);
  }
});

test('figures swapped across two of the employer\'s own bullets are a metric problem (#6792)', () => {
  const cv = twoJobs('Cut latency 30% on payments\n- Cut costs 40% on risk', 'Built APIs in Python');
  for (const v of ['Cut latency 40% and costs 30% on payments', 'Cut latency 40% on payments']) {
    assert.equal(attributionProblems(cv.replace('- Cut latency 30% on payments\n- Cut costs 40% on risk', `- ${v}`), cv).length, 1, v);
  }
});

test('another employer\'s figure paired with its other outcome is an attribution problem (#6792)', () => {
  const cv = twoJobs('Built APIs in Python', 'Cut latency by 30% and costs by 40%');
  const p = attributionProblems(cv.replace('- Built APIs in Python', '- Cut costs by 30%'), cv);
  assert.equal(p.length, 1);
  assert.match(p[0].detail, /under Globex/);
});

test('a valid job after an incomplete job of the same name keeps its own bullets (#6792)', () => {
  const cv = twoJobs('Built APIs in Python', 'Cut spend 30% across the cloud platform');
  const variant = cv.replace('### Acme Corp -- Sydney', '### Acme Corp -- Sydney\n\n- Built APIs in Python\n\n### Acme Corp -- Sydney')
    .replace('- Built APIs in Python\n\n### Globex', '- Cut spend 30% across the cloud platform\n\n### Globex');
  assert.equal(attributionProblems(variant, cv).length, 1);
});

test('a new bullet with no support in its own entry is reported as unverified; omissions and condensations are not (#6792)', () => {
  const [variant, cv] = variantOf('Built APIs in Python', 'Built APIs in Python\n- Mentored junior designers');
  const problems = attributionProblems(variant, cv);
  assert.equal(problems.length, 1);
  assert.equal(problems[0].type, 'unverified');
  assert.match(problems[0].detail, /Acme Corp.*mentored junior designers.*no support in cv\.md/i);
  assert.deepEqual(attributionProblems(...variantOf('Built internal APIs in Python and Go', 'Built APIs in Python')), []);
  assert.deepEqual(attributionProblems(...variantOf('Built APIs in Python\n- Led a team', 'Built APIs in Python')), []);
});

test('a new bullet that only shares words with another employer is unverified unless the attribution check flags it (#6792)', () => {
  const cv = twoJobs('Built APIs in Python', 'Mentored junior engineers');
  const variant = twoJobs('Built APIs in Python\n- Mentored junior designers', 'Mentored junior engineers');
  assert.deepEqual(attributionProblems(variant, cv).map((p) => p.type), ['unverified']);
  // The same bullet word for word from Globex is still a moved claim.
  const moved = twoJobs('Built APIs in Python\n- Mentored junior engineers', 'Mentored junior engineers');
  assert.deepEqual(attributionProblems(moved, cv).map((p) => p.type), ['attribution']);
});

test('a hyphenated term that matches its own entry only as CI/CD is not unverified (#6792)', () => {
  const cv = twoJobs('Built CI/CD tooling', 'Mentored junior engineers');
  assert.deepEqual(attributionProblems(twoJobs('Ran CI-CD', 'Mentored junior engineers'), cv), []);
});

test('a shared connective word alone is no support for a new bullet (#6792)', () => {
  const cv = twoJobs('Built APIs using Python', 'Mentored junior engineers');
  assert.deepEqual(attributionProblems(twoJobs('Mentored designers using Figma', 'Mentored junior engineers'), cv).map((p) => p.type), ['unverified']);
});

// Review round 3 (#6792): a figure's neighbours stop at a clause boundary, a
// reversed pair must be the same outcome, and years and p95-style tokens count.
const OTHER = 'Built APIs in Python';
const variantOf = (acme, v) => { const cv = twoJobs(acme, OTHER); return [cv.replace(`- ${acme}`, `- ${v}`), cv]; };

test('rewording that moves each figure beside its own outcome passes (#6792)', () => {
  for (const [a, v] of [
    ['Reduced latency by 40% and error rate by 10%', 'Delivered 40% lower latency and 10% lower error rate'],
    ['Served 2m users across 40 countries', 'Served users in 40 countries (2m total)'],
    ['Improved NPS 20 points to 65', 'Raised NPS to 65, up 20 points'],
    ['Launched 3 products in 2022', 'In 2022 launched 3 products'],
    ['Ran 24/7 support for 3 products', 'Ran support for 3 products 24/7'],
  ]) assert.deepEqual(attributionProblems(...variantOf(a, v)), [], v);
});

test('a from-to pair is reversed only against the same outcome (#6792)', () => {
  for (const [a, v] of [
    ['Grew team from 5 to 10\n- Cut open bugs from 10 to 5', 'Expanded team from 5 to 10'],
    ['Grew revenue from $1m to $2m\n- Cut costs from $2m to $1m', 'Expanded revenue from $1m to $2m'],
  ]) assert.deepEqual(attributionProblems(...variantOf(a, v)), [], v);
  assert.equal(attributionProblems(...variantOf('Grew team from 5 to 10', 'Grew team from 10 to 5')).length, 1);
});

test('a figure moved onto another outcome in the same entry is a metric problem (#6792)', () => {
  for (const [a, v] of [
    ['Shipped v2 in 2022 and v3 in 2023', 'Shipped v3 in 2022'],
    ['Launched 3 products in 2022 and 4 in 2023', 'Launched 4 products in 2022'],
    ['Cut p95 latency 30% and p99 latency 40%', 'Cut p95 latency 40%'],
    ['Reduced cloud costs 30% and staff costs 10%', 'Reduced staff costs 30%'],
    ['Reduced latency by 40% and error rate by 10%', 'Delivered 10% lower latency and 40% lower error rate'],
  ]) {
    const p = attributionProblems(...variantOf(a, v));
    assert.deepEqual(p.map((x) => x.type), ['metric'], v);
  }
});

test('a claim without a figure moved from another employer by partial reword is an attribution problem (#6792)', () => {
  const cv = twoJobs('Improved onboarding for new staff', 'Reduced customer churn across the enterprise segment');
  for (const v of ['Cut enterprise customer churn', 'Improved onboarding and reduced customer churn']) {
    assert.equal(attributionProblems(cv.replace('- Improved onboarding for new staff', `- ${v}`), cv).length, 1, v);
  }
  for (const v of ['Improved onboarding for new staff', 'Improved new staff onboarding', 'Enhanced onboarding for staff']) {
    assert.deepEqual(attributionProblems(cv.replace('- Improved onboarding for new staff', `- ${v}`), cv), [], v);
  }
});

test('a generic short clause the own entry supports is not a move (#6792)', () => {
  const cv = twoJobs('Led the team and built APIs in Python', 'Led the team and cut churn');
  assert.deepEqual(attributionProblems(cv.replace('Led the team and built APIs in Python', 'Built APIs in Python; led the team'), cv), []);
});

test('a bullet copied unchanged passes: units stay in from-to endpoints and grouping commas stay whole (#6792)', () => {
  for (const a of ['Cut deploys from 5 hours to 5 minutes', 'Reduced latency by 1,000 ms and managed 1 team.']) {
    const cv = twoJobs(a, OTHER);
    assert.deepEqual(attributionProblems(cv, cv), [], a);
  }
  const [v, cv] = variantOf('Cut deploys from 5 hours to 5 minutes', 'Cut deploys from 5 minutes to 5 hours');
  assert.deepEqual(attributionProblems(v, cv).map((x) => x.type), ['metric']);
});

test('merging or reordering plain figures passes, swapping the noun after a figure fails (#6792)', () => {
  for (const [a, v] of [
    ['Led migration of 12 services to AWS, cutting costs 30%', 'Cut costs 30% by migrating 12 services to AWS'],
    ['Led 4 squads\n- Delivered 12 features', 'Delivered 12 features across 4 squads'],
    ['Rolled out to 40 countries and 2m users', 'Rolled out to 2m users in 40 countries'],
  ]) assert.deepEqual(attributionProblems(...variantOf(a, v)), [], v);
  assert.deepEqual(attributionProblems(...variantOf('Led 12 engineers across 3 squads', 'Led 3 engineers across 12 squads')).map((x) => x.type), ['metric']);
});

test('a bare year condenses into a bullet, but a swapped identifier fails (#6792)', () => {
  assert.deepEqual(attributionProblems(...variantOf('Cut costs 30% after the 2022 migration', 'Cut costs 30%')), []);
  assert.deepEqual(attributionProblems(...variantOf('Cut costs 30% in 2022', 'Cut costs 30% in 2022')), []);
  assert.deepEqual(attributionProblems(...variantOf('Shipped v2 in 2022 and v3 in 2023', 'Shipped v3 in 2022')).map((x) => x.type), ['metric']);
});

test('"up from" and "down from" read as a from-to pair (#6792)', () => {
  const a = 'Grew ARR to $5m, up from $1m';
  assert.deepEqual(attributionProblems(...variantOf(a, 'Grew ARR from $5m to $1m')).map((x) => x.type), ['metric']);
  assert.deepEqual(attributionProblems(...variantOf(a, 'Grew ARR from $1m to $5m')), []);
  assert.deepEqual(attributionProblems(...variantOf(a, a)), []);
});

// Review round 8 (#6792)
test('merging segments or reordering around "by" keeps years and identifiers valid (#6792)', () => {
  for (const [a, v] of [
    ['Migrated 40 services to Kubernetes in 2022, cutting cloud spend 30%', 'Migrated 40 services to Kubernetes in 2022 cutting cloud spend 30%'],
    ['Migrated 40 services to Kubernetes in 2022, cutting cloud spend 30%', 'Cut cloud spend 30% by migrating 40 services to Kubernetes in 2022'],
    ['Upgraded platform from v2 to v3, cutting build time 50%', 'Upgraded platform to v3 cutting build time 50%'],
    ['Drove roadmap for 3 squads and 25 engineers, shipping 40 features in 2023', 'Drove roadmap for 25 engineers across 3 squads shipping 40 features in 2023'],
    ['Led 2022 platform rebuild\n- Cut costs 30%', 'Led 2022 platform rebuild that cut costs 30%'],
    ['Cut p95 latency to 120ms\n- Reduced error rate to 0.1%', 'Cut p95 latency to 120ms reducing error rate to 0.1%'],
    ['Moved 5TB to S3 and cut storage cost 40%', 'Moved 5TB to S3 cutting storage cost 40%'],
    ['Moved 5TB to S3 and cut storage cost 40%', 'Cut storage cost 40% by moving 5TB to S3'],
    ['Delivered Q3 roadmap with 8 features and grew NPS 12 points', 'Grew NPS 12 points and delivered 8 features on Q3 roadmap'],
    ['Exceeded FY24 quota at 128%, closing $3.1m', 'Exceeded FY24 quota at 128% closing $3.1m'],
    ['Doubled pipeline to $9m in FY24 and hit 3x coverage', 'Doubled pipeline to $9m in FY24 achieving 3x coverage'],
  ]) assert.deepEqual(attributionProblems(...variantOf(a, v)), [], v);
  for (const [a, v] of [['Cut p95 latency 30% and p99 latency 40%', 'Cut p95 latency 40%'], ['Shipped v2 in 2022 and v3 in 2023', 'Shipped v3 in 2022'], ['Launched 3 products in 2022 and 4 in 2023', 'Launched 4 products in 2022']]) {
    assert.deepEqual(attributionProblems(...variantOf(a, v)).map((x) => x.type), ['metric'], v);
  }
});

test('a list reordered around a shared head or tail phrase passes (#6792)', () => {
  for (const [a, v] of [
    ['Managed product team of 6 engineers and 2 designers', 'Managed team of 2 designers and 6 engineers'],
    ['Worked as the tech lead for 6 engineers and 2 designers', 'Tech lead for 2 designers and 6 engineers'],
    ['Increased conversion 12% and retention 8% for mobile users', 'Increased retention 8% and conversion 12% for mobile users'],
  ]) assert.deepEqual(attributionProblems(...variantOf(a, v)), [], v);
});

test('a figure the own entry lacks but another employer holds is an attribution problem (#6792)', () => {
  for (const [a, b, v] of [
    ['Reduced onboarding time by 20%', 'Reduced churn by 35%', 'Reduced onboarding time by 35%'],
    ['Reduced incident count', 'Reduced incidents 35%', 'Reduced incident count 35%'],
    ['Led platform migration for 12 services', 'Reduced incidents 35%', 'Led platform migration for 12 services reducing incidents 35%'],
    ['Closed $2.4m in new ARR across 14 enterprise accounts', 'Closed $1.1m in new ARR across 9 mid-market accounts', 'Closed $1.1m new ARR across 14 accounts'],
    ['Managed project budgets and risk registers for 6 concurrent projects', 'Maintained risk registers, budgets and status reports for programme steering committee', 'Managed budgets, risk registers and status reports across 6 concurrent projects'],
  ]) {
    const cv = twoJobs(a, b);
    assert.deepEqual(attributionProblems(cv.replace(`- ${a}`, `- ${v}`), cv).map((x) => x.type), ['attribution'], v);
  }
});

// Review round 9 (#6792)
test('a sentence boundary bounds a figure outcome, decimals stay whole (#6792)', () => {
  const a = 'Cut latency 30%. Reduced costs 40%';
  assert.deepEqual(attributionProblems(...variantOf(a, 'Cut latency 40%. Reduced costs 30%')).map((x) => x.type), ['metric']);
  for (const v of [a, 'Reduced costs 40%. Cut latency 30%']) assert.deepEqual(attributionProblems(...variantOf(a, v)), [], v);
  const d = 'Cut build time 2.5x. Saved $1.2m';
  assert.deepEqual(attributionProblems(...variantOf(d, d)), []);
});

test('a clause that drops the verb governing its figure cannot take another (#6792)', () => {
  const a = 'Increased latency 30% and cut costs 40%';
  assert.deepEqual(attributionProblems(...variantOf(a, 'Cut costs 40% and latency 30%')).map((x) => x.type), ['metric']);
  for (const v of [a, 'Cut costs 40% and increased latency 30%', 'Increased latency 30%', 'Cut costs 40%']) assert.deepEqual(attributionProblems(...variantOf(a, v)), [], v);
});

test('a short abbreviation full stop does not end a segment (#6792)', () => {
  const a = 'Cut costs in the U.S. by 30% and latency by 20%';
  assert.deepEqual(attributionProblems(...variantOf(a, 'Cut costs in the U.S. by 20% and latency by 30%')).map((x) => x.type), ['metric']);
  for (const v of [a, 'Cut costs in the U.S. by 30%']) assert.deepEqual(attributionProblems(...variantOf(a, v)), [], v);
});

test('a sentence ending in a short ordinary word still splits (#6792)', () => {
  const a = 'Reduced latency by 30% in the app. Cut costs by 40%';
  assert.deepEqual(attributionProblems(...variantOf(a, 'Reduced latency by 40% in the app. Cut costs by 30%')).map((x) => x.type), ['metric']);
  assert.deepEqual(attributionProblems(...variantOf(a, a)), []);
});

test('a leading modifier does not decide which verb governs a figure (#6792)', () => {
  const a = 'Successfully increased throughput 30% and cut costs 40%';
  assert.deepEqual(attributionProblems(...variantOf(a, 'Cut costs 40% and throughput 30%')).map((x) => x.type), ['metric']);
  for (const v of [a, 'Cut costs 40% and increased throughput 30%']) assert.deepEqual(attributionProblems(...variantOf(a, v)), [], v);
});

test('a dropped governing verb is caught across separate source bullets (#6792)', () => {
  const cv = (...bs) => `# Jane Doe\n\n## Work Experience\n\n### Acme Corp -- Sydney\n\n**Senior Engineer**\n2020-2024\n\n${bs.map((b) => `- ${b}`).join('\n')}\n`;
  const src = cv('Increased latency 30%', 'Cut costs 40%');
  const run = (v) => attributionProblems(cv(v), src).map((x) => x.type);
  assert.deepEqual(run('Cut costs 40% and latency 30%'), ['metric']);
  assert.deepEqual(run('Cut costs 40% and increased latency 30%'), []);
});

test('a variant clause with a verb of its own is a reword, not a dropped verb (#6792)', () => {
  const a = 'Increased latency 30% and cut costs 40%';
  for (const v of ['Increased latency 30% while cutting costs 40%', 'Increased latency 30% and cutting costs 40%', 'Increased latency 30% and reduced costs 40%']) assert.deepEqual(attributionProblems(...variantOf(a, v)), [], v);
  const b = 'Increased throughput 30% and cut costs 40%';
  assert.deepEqual(attributionProblems(...variantOf(b, 'Cut costs 40% and boosted throughput 30%')), []);
  assert.deepEqual(attributionProblems(...variantOf(b, 'Successfully cut costs 40% and throughput 30%')).map((x) => x.type), ['metric']);
  assert.deepEqual(attributionProblems(...variantOf(b, 'Successfully cut costs 40% and increased throughput 30%')), []);
  const c = 'Led migration to AWS, cutting costs 30% and latency 20%';
  assert.deepEqual(attributionProblems(...variantOf(c, 'Cut costs 30% and latency 20%')), []);
});

test('ms and a lone capital letter do not count as abbreviations (#6792)', () => {
  const swap = (a, v) => attributionProblems(...variantOf(a, v)).map((x) => x.type);
  assert.deepEqual(swap('Cut latency 30% to 200 ms. Reduced costs 40%', 'Cut latency 40% to 200 ms. Reduced costs 30%'), ['metric']);
  assert.deepEqual(swap('Cut latency 30% on Plan B. Reduced costs 40%', 'Cut latency 40% on Plan B. Reduced costs 30%'), ['metric']);
});

test('an abbreviation full stop is not a sentence end in the whole-bullet split (#6792)', () => {
  for (const b of ['Worked at Acme Inc. delivering 3 products', 'Worked at Acme Ltd. delivering 3 products', 'Presented at Acme Corp. running 3 sessions',
    'Led delivery for Sr. managers across 5 teams', 'Partnered with Dr. Smith to deliver 3 products', 'Delivered 3 products vs. plan of 5. Cut costs 40%',
    'Worked at Acme Inc. Delivered 3 products']) assert.deepEqual(attributionProblems(...variantOf(b, b)), [], b);
});

test('a modifier or article opening a clause is not its verb (#6792)', () => {
  for (const [a, v] of [
    ['Delivered a major migration of 40 services and a significant redesign of 3 portals', 'Delivered migration of 40 services and redesign of 3 portals'],
    ['Built a scalable platform serving 2m users and a robust API handling 5k rps', 'Built platform serving 2m users and API handling 5k rps'],
    ['Delivered 40 services and a new billing system for 3 regions', 'Delivered 40 services and billing system for 3 regions'],
    ['Managed a large $2m budget and a distributed team of 12 engineers', 'Managed $2m budget and team of 12 engineers'],
    ['Reduced latency 30% and overall costs 40%', 'Reduced latency 30% and costs 40%'],
    ['Reduced latency by 30% and total costs by 40%', 'Reduced latency by 30% and costs by 40%'],
    ['Hired 12 engineers and a new head of data in 2022', 'Hired 12 engineers and head of data in 2022']]) assert.deepEqual(attributionProblems(...variantOf(a, v)), [], v);
});

test('a repeated figure is flagged only when no clause holding it supports the variant (#6792)', () => {
  const a = 'Increased revenue 20% and profit 30%, keeping profit 30% above target';
  assert.deepEqual(attributionProblems(...variantOf(a, a)), []);
});

// Review round 9 (#6792)
test('unchanged bullets with ! or ?, and swaps after an unlisted abbreviation (#6792)', () => {
  for (const b of ['Cut costs 40%! Reduced latency 30%', 'Why wait? Cut costs 40% and latency 30%']) assert.deepEqual(attributionProblems(...variantOf(b, b)), [], b);
  const swap = (a, v) => attributionProblems(...variantOf(a, v)).map((x) => x.type);
  for (const ab of ['approx.', 'est.', 'avg.', 'max.', 'incl.']) assert.deepEqual(swap(`Cut costs ${ab} 40% and latency 30%`, `Cut costs ${ab} 30% and latency 40%`), ['metric'], ab);
});

test('the variant lead verb skips adverbs, and only a source clause with the same outcome vetoes (#6792)', () => {
  assert.deepEqual(attributionProblems(...variantOf('Successfully increased throughput 30% and increased revenue 20%', 'Successfully increased throughput 30% and revenue 20%')), []);
  assert.deepEqual(attributionProblems(...variantOf('Increased latency 30% and cut costs 40%; served 30% of customers', 'Cut costs 40% and latency 30%')).map((x) => x.type), ['metric']);
});

// Review round 10 (#6792)
test('a sentence appended after a company suffix is checked on its own (#6792)', () => {
  const cv = twoJobs('Built billing services for Acme Inc.', 'Built billing tools');
  const v = cv.replace('for Acme Inc.', 'for Acme Inc. Built billing tools.');
  assert.deepEqual(attributionProblems(v, cv).map((x) => x.type), ['attribution']);
});

test('dropping an -ed modifier is not a dropped governing verb (#6792)', () => {
  assert.deepEqual(attributionProblems(...variantOf('Distributed systems serving 12 clients', 'Systems serving 12 clients')), []);
});

// Review round 11 (#6792)
test('a company suffix ends the sentence in every check (#6792)', () => {
  const run = (a, v) => attributionProblems(...variantOf(a, v)).map((x) => x.type);
  for (const [a, v] of [['Built billing tools for Acme Inc. Reduced latency 30%', 'Reduced latency 30%'], ['Built tools for Acme Co. Cut costs 30%', 'Cut costs 30%'],
    ['Cut costs 30% at Acme Inc. Grew revenue 20%', 'Grew revenue 20% and cut costs 30% at Acme Inc.'], ['Worked at Acme Inc. Delivered 3 products', 'Worked at Acme Inc. Delivered 3 products']]) assert.deepEqual(run(a, v), [], v);
  const cv = twoJobs('Worked at Acme Inc. Delivered 3 products', 'Delivered 3 products');
  assert.deepEqual(attributionProblems(cv, cv), []);
});

test('cut and reduced are one verb group in a moved-verb check (#6792)', () => {
  const run = (a, v) => attributionProblems(...variantOf(a, v)).map((x) => x.type);
  assert.deepEqual(run('Reduced latency 30% and cut costs 40%', 'Reduced latency 30% and costs 40%'), []);
  assert.deepEqual(run('Increased latency 30% and cut costs 40%', 'Increased latency 30% and costs 40%'), ['metric']);
});

test('a source clause with no verb of its own inherits the one before it (#6792)', () => {
  const cv = (...bs) => `# Jane Doe\n\n## Work Experience\n\n### Acme Corp -- Sydney\n\n**Senior Engineer**\n2020-2024\n\n${bs.map((b) => `- ${b}`).join('\n')}\n`;
  const src = cv('Increased revenue 20% and profit 30%', 'Cut costs 40%');
  const run = (v) => attributionProblems(cv(v), src).map((x) => x.type);
  assert.deepEqual(run('Cut costs 40% and profit 30%'), ['metric']);
  for (const v of ['Increased revenue 20% and profit 30%', 'Increased profit 30%', 'Grew profit 30%', 'Cut costs 40%']) assert.deepEqual(run(v), [], v);
});

// Review round 12 (#6792)
test('the variant governing verb is tracked per clause, and carried through figure-free source clauses (#6792)', () => {
  const cv = (...bs) => `# Jane Doe\n\n## Work Experience\n\n### Acme Corp -- Sydney\n\n**Senior Engineer**\n2020-2024\n\n${bs.map((b) => `- ${b}`).join('\n')}\n`;
  const check = (src, v) => attributionProblems(cv(v), cv(...src)).map((x) => x.type);
  const a = 'Increased throughput 30% and cut costs 40% and increased revenue 20%';
  assert.deepEqual(check([a], 'Increased throughput 30% and cut costs 40% and revenue 20%'), ['metric']);
  for (const v of [a, 'Increased throughput 30% and cut costs 40%']) assert.deepEqual(check([a], v), [], v);
  const b = ['Increased throughput and capacity 30%', 'Cut costs 40%'];
  assert.deepEqual(check(b, 'Cut costs 40% and capacity 30%'), ['metric']);
  for (const v of [b[0], 'Increased capacity 30%']) assert.deepEqual(check(b, v), [], v);
  assert.deepEqual(check(['Advanced analytics increased revenue 20%'], 'Increased revenue 20%'), []);
});

test('a full stop after a figure ends the sentence even before another figure (#6792)', () => {
  const a = 'Cut costs 40%. 30% latency reduction';
  assert.deepEqual(attributionProblems(...variantOf(a, 'Cut costs 30%. 40% latency reduction')).map((x) => x.type), ['metric']);
  assert.deepEqual(attributionProblems(...variantOf(a, a)), []);
  assert.deepEqual(attributionProblems(...variantOf('Cut costs 1.5x', 'Cut costs 1.5x')), []);
});

test('governors are read per source bullet, never across the join of two bullets (#6792)', () => {
  const cv = (...bs) => `# Jane Doe\n\n## Work Experience\n\n### Acme Corp -- Sydney\n\n**Senior Engineer**\n2020-2024\n\n${bs.map((b) => `- ${b}`).join('\n')}\n`;
  const src = cv('Increased throughput 2x', '40% reduction in costs', 'Cut latency 30%');
  assert.deepEqual(attributionProblems(cv('Cut latency 30% and costs 40%'), src).map((x) => x.type), []);
  assert.deepEqual(attributionProblems(cv('Cut latency 30%'), src), []);
});

test('a company-suffix sentence boundary resets the inherited governor (#6792)', () => {
  const cv = (...bs) => `# Jane Doe\n\n## Work Experience\n\n### Acme Corp -- Sydney\n\n**Senior Engineer**\n2020-2024\n\n${bs.map((b) => `- ${b}`).join('\n')}\n`;
  const src = cv('Increased throughput 2x at Acme Inc. Costs down 40%', 'Cut latency 30%');
  const run = (v) => attributionProblems(cv(v), src).map((x) => x.type);
  assert.deepEqual(run('Cut latency 30% and costs 40%'), []);
  for (const v of ['Increased throughput 2x at Acme Inc. Costs down 40%', 'Increased throughput 2x', 'Cut latency 30%']) assert.deepEqual(run(v), [], v);
  assert.deepEqual(run('Increased throughput 40% at Acme Inc. Costs down 2x'), ['metric']);
});

// Review round 13 (#6792)
test('a clause holding a metric and a year still has its governor checked (#6792)', () => {
  const a = 'Increased throughput 30% in 2023 and cut costs 40% in 2023';
  assert.deepEqual(attributionProblems(...variantOf(a, 'Cut costs 40% in 2023 and throughput 30% in 2023')).map((x) => x.type), ['metric']);
  for (const v of [a, 'Increased throughput 30% in 2023', 'Cut costs 40% in 2023']) assert.deepEqual(attributionProblems(...variantOf(a, v)), [], v);
});

test('the company-suffix boundary resets the governor on the variant side too (#6792)', () => {
  const cv = (...bs) => `# Jane Doe\n\n## Work Experience\n\n### Acme Corp -- Sydney\n\n**Senior Engineer**\n2020-2024\n\n${bs.map((b) => `- ${b}`).join('\n')}\n`;
  const src = cv('Built tools for Acme Inc.', 'Distributed systems serving 12 clients');
  assert.deepEqual(attributionProblems(cv('Built tools for Acme Inc. Systems serving 12 clients'), src).map((x) => x.type), []);
});

test('a localised dates line wrapped in single * or _ is parsed (#6792)', () => {
  for (const m of ['*', '_', '**']) {
    const cv = twoJobs('Built APIs in Python', 'Reduced latency by 30% across the payment API platform').replace('2020-2024', `${m}Febrero 2021 – Actualidad${m}`);
    assert.deepEqual(attributionProblems(cv, cv), [], m);
    const variant = cv.replace('- Built APIs in Python', '- Built APIs in Python\n- Reduced latency by 30% across the payment API platform');
    assert.equal(attributionProblems(variant, cv).length, 1, m);
  }
});

// Review round 14 (#6792)
test('a company-suffix boundary is found through Markdown emphasis (#6792)', () => {
  for (const acme of ['Built billing services for Acme Inc.', 'Built billing services for **Acme Inc.**', 'Built billing services for _Acme Inc._']) {
    const cv = twoJobs(acme.replace(/[*_]/g, ''), 'Built billing tools');
    const v = cv.replace(acme.replace(/[*_]/g, ''), `${acme} Built billing tools.`);
    assert.deepEqual(attributionProblems(v, cv).map((x) => x.type), ['attribution'], acme);
  }
});

test('a full stop after a figure with a unit ends the sentence before another figure (#6792)', () => {
  const cv = (...bs) => `# Jane Doe\n\n## Work Experience\n\n### Acme Corp -- Sydney\n\n**Senior Engineer**\n2020-2024\n\n${bs.map((b) => `- ${b}`).join('\n')}\n`;
  const src = cv('Increased throughput 2x. 40% reduction in costs', 'Cut latency 30%');
  assert.deepEqual(attributionProblems(cv('Cut latency 30% and costs 40%'), src).map((x) => x.type), []);
  assert.deepEqual(attributionProblems(...variantOf('Cut costs approx. 40% and latency 30%', 'Cut costs approx. 30% and latency 40%')).map((x) => x.type), ['metric']);
});

test('an indented employer heading still owns its bullets for attribution (#6792)', () => {
  const cv = twoJobs('Built APIs in Python', 'Reduced latency by 30% across the payment API platform')
    .replace('### Acme Corp', '  ### Acme Corp');
  const variant = twoJobs('Built APIs in Python', 'Reduced latency by 30% across the payment API platform').replace('### Acme Corp', '  ### Acme Corp')
    .replace('- Built APIs in Python\n\n###', '- Built APIs in Python\n- Reduced latency by 30% across the payment API platform\n\n###');
  assert.equal(attributionProblems(variant, cv).length, 1);
  assert.match(attributionProblems(variant, cv)[0].detail, /Acme Corp/);
});

test('a repeated percentage does not hide a moved metric (#6792)', () => {
  const cv = twoJobs('Cut US latency 30% and EU costs 30%', 'Built APIs in Python');
  const variant = twoJobs('Cut US costs 30%', 'Built APIs in Python');
  assert.deepEqual(attributionProblems(variant, cv).map((x) => x.type), ['metric']);
});

test('a metric keeps the outcome it measured when a segment holds two figures (#6792)', () => {
  const cv = twoJobs('Processed 12 orders at 40% margin and 8 refunds at 20% margin', 'Built APIs in Python');
  const bad = twoJobs('Processed 12 orders at 20% margin', 'Built APIs in Python');
  const good = twoJobs('Processed 12 orders at 40% margin', 'Built APIs in Python');
  assert.deepEqual(attributionProblems(bad, cv).map((x) => x.type), ['metric']);
  assert.deepEqual(attributionProblems(good, cv), []);
});

test('a reordered bullet keeps a figure that repeats in another bullet, a moved one still fails (#6792)', () => {
  const acme = 'Managed product team of 6 engineers and 2 designers\n- Mentored 2 interns';
  for (const v of ['Managed product team of 2 designers and 6 engineers', 'Managed team of 2 designers and 6 engineers']) {
    assert.deepEqual(attributionProblems(...variantOf(acme, `${v}\n- Mentored 2 interns`)), [], v);
  }
  const moved = attributionProblems(...variantOf('Cut US latency 30% and EU costs 30%', 'Cut US costs 30%'));
  assert.deepEqual(moved.map((x) => x.type), ['metric']);
});

test('a repeated figure in separate bullets keeps only the outcome each one measured (#6792)', () => {
  for (const [acme, v] of [
    ['Cut US latency 30%\n- Cut EU costs 30%', 'Cut US costs 30%'],
    ['Cut EU costs 30%\n- Cut US latency 30%', 'Cut EU latency 30%'],
  ]) assert.deepEqual(attributionProblems(...variantOf(acme, v)).map((x) => x.type), ['metric'], v);
  assert.deepEqual(attributionProblems(...variantOf('Cut US latency 30%\n- Cut EU costs 30%', 'Cut EU costs 30%\n- Cut US latency 30%')), []);
});

test('a later role with inline or bracketed dates owns its own bullets (#6792)', () => {
  for (const lead of ['**Lead** (2021 - 2023)', '**Lead**\n(2021 - 2023)']) {
    const cv = (a, b) => `# J\n\n## Experience\n\n### Acme — Remote\n**Engineer**\n2019 - 2021\n\n${a}\n\n${lead}\n\n${b}\n`;
    const source = cv('- Built billing APIs', '- Cut costs 30%');
    assert.deepEqual(attributionProblems(source, source), [], lead);
    const moved = cv('- Built billing APIs\n- Cut costs 30%', '');
    assert.deepEqual(attributionProblems(moved, source).map((p) => p.type), ['attribution'], lead);
    // The later role kept alone under its own heading is its own entry.
    const alone = `# J\n\n## Experience\n\n### Acme — Remote\n${lead}\n\n- Cut costs 30%\n`;
    assert.deepEqual(attributionProblems(alone, source), [], lead);
  }
});

test('a bold claim right after a later role\'s inline dates is checked, not read as header (#6792)', () => {
  const cv = (bold) => `# J\n\n## Experience\n\n### Acme — Remote\n**Engineer**\n2019 - 2021\n\n- Built billing APIs\n\n**Lead** (2021 - 2023)\n\n${bold}- Ran releases\n\n### Beta — Remote\n**Dev**\n2015 - 2018\n\n- Launched the onboarding tool for clinics\n`;
  assert.deepEqual(attributionProblems(cv('**Launched the onboarding tool for clinics**\n\n'), cv('')).map((p) => p.type), ['attribution']);
});

test('a comparative another job uses with the same figure is not a moved outcome (#6792)', () => {
  const cv = (own) => `# J\n\n## Experience\n\n### Acme — Remote\n**Engineer**\n2019 - 2021\n\n- ${own}\n\n### Beta — Remote\n**Dev**\n2015 - 2018\n\n- Delivered a 30% lower error rate across production systems\n`;
  const source = cv('Reduced latency by 30%');
  assert.deepEqual(attributionProblems(cv('Achieved 30% lower latency'), source), []);
  assert.deepEqual(attributionProblems(cv('Achieved 30% lower error rate'), source).map((p) => p.type), ['attribution']);
});

test('concurrent roles with the same dates keep their bullets apart (#6792)', () => {
  const role = (title, ...bullets) => `### Acme — Remote\n**${title}**\n2020 - 2022\n\n${bullets.map((b) => `- ${b}`).join('\n')}\n\n`;
  const doc = (...roles) => `# J\n\n## Experience\n\n${roles.join('')}`;
  const types = (v, s) => attributionProblems(v, s).map((p) => p.type);
  const platform = role('Platform Engineer', 'Managed 4 engineers');
  const source = doc(platform, role('Support Engineer', 'Answered customer tickets'));
  assert.deepEqual(types(source, source), []);
  assert.deepEqual(types(doc(role('Support Engineer', 'Answered customer tickets')), source), []);
  assert.deepEqual(types(doc(role('Support Engineer', 'Managed 4 engineers')), source), ['attribution']);
  // A title that names neither role cannot say whose bullet it is: review it, do not block.
  assert.deepEqual(types(doc(role('Engineer', 'Managed 4 engineers')), source), ['unverified']);
  // A bullet both roles hold belongs to either.
  const both = doc(platform, role('Support Engineer', 'Managed 4 engineers'));
  assert.deepEqual(types(doc(role('Support Engineer', 'Managed 4 engineers')), both), []);
});

// A comparative on the variant side must agree with the verb cv.md gives the same figure (#6792).
test('a comparative that reverses the source direction is a metric problem, with no other employer (#6792)', () => {
  const solo = (b) => `# Jane Doe\n\n## Work Experience\n\n### Acme Corp -- Sydney\n\n**Senior Engineer**\n2020-2024\n\n- ${b}\n`;
  assert.deepEqual(attributionProblems(solo('Achieved 30% lower latency'), solo('Increased latency by 30%')).map((x) => x.type), ['metric']);
  assert.deepEqual(attributionProblems(...variantOf('Increased latency by 30%', 'Achieved 30% lower latency')).map((x) => x.type), ['metric']);
});

test('a comparative in the source direction is not a metric problem (#6792)', () => {
  assert.deepEqual(attributionProblems(...variantOf('Reduced latency by 30%', 'Achieved 30% lower latency')), []);
});

test('a source verb outside the verb groups is not read as a direction (#6792)', () => {
  assert.deepEqual(attributionProblems(...variantOf('Improved latency by 30%', 'Achieved 30% lower latency')), []);
});

// A bullet cv.md keeps inside an HTML comment is retired, not evidence (#6792).
test('a bullet inside a cv.md HTML comment is no source for a variant bullet (#6792)', () => {
  const acme = (b) => `# Jane Doe\n\n## Work Experience\n\n### Acme Corp -- Sydney\n\n**Senior Engineer**\n2020-2024\n\n- ${b}\n`;
  const cv = (beta) => `${acme('Built onboarding tools for staff')}\n### Beta Ltd -- Remote\n\n**Engineer**\n2015-2019\n\n${beta}\n`;
  const variant = acme('Built onboarding tooling for staff');
  assert.deepEqual(attributionProblems(variant, cv('<!--\n- Built onboarding tooling for staff\n-->')), []);
  assert.deepEqual(attributionProblems(variant, cv('- Built onboarding tooling for staff')).map((x) => x.type), ['attribution']);
});

// A number word and its digits are one figure to the fact gate, so spelling a figure out is not a move (#6792).
test('a number word and its digits are the same figure when a moved figure is checked (#6792)', () => {
  const cv = twoJobs('Led three platform engineers', 'Mentored 3 design engineers');
  assert.deepEqual(attributionProblems(cv.replace('Led three platform engineers', 'Led 3 platform engineers'), cv), []);
  const only = twoJobs('Led three platform engineers', 'Mentored 12 design engineers');
  assert.deepEqual(attributionProblems(only.replace('Led three platform engineers', 'Led 12 platform engineers'), only).map((x) => x.type), ['attribution']);
});

// With no cv.md there is nothing to compare against: one source problem, not every role as added (#6792).
test('a variant with no cv.md is one source problem and is not compared (#6792)', () => {
  const root = workspace({ 'a.md': OMIT_AND_REORDER });
  rmSync(join(root, 'cv.md'));
  const problems = checkVariant('a', { root }).problems;
  assert.deepEqual(problems.map((p) => p.type), ['source'], JSON.stringify(problems));
  assert.match(problems[0].detail, /cv\.md/);
  assert.ok(!existsSync(join(root, 'cv.md')));
});

test('a comparative cv.md already has, or one beside a verb going the source way, reverses nothing (#6792)', () => {
  const cv = (bullet) => `## Work Experience\n\n### Acme Corp\n**Engineer**\n2020-2024\n\n- ${bullet}\n`;
  for (const [source, variant] of [
    ['Cut costs by more than 30%', 'Cut costs by more than 30%'],
    ['Cut cloud costs by more than 30% across teams', 'Cut cloud costs more than 30%'],
    ['Reduced build times 30% for larger teams', 'Reduced build times 30% for larger teams'],
    ['Reduced build times 30% for larger teams', 'Delivered build times 30% better for larger teams'],
    ['Increased uptime with less than 5% errors', 'Increased uptime with less than 5% errors'],
    ['Reduced costs by 30% more than planned', 'Costs reduced by 30% more than planned'],
    ['Reduced build times by 30% with larger teams', 'Delivered 30% lower build times for larger teams'],
    ['Reduced latency by 30% at increased throughput', 'Delivered 30% lower latency at higher throughput'],
  ]) assert.deepEqual(attributionProblems(cv(variant), cv(source)), [], variant);
});

const acmeOnly = (...bullets) => `## Work Experience\n\n### Acme Corp\n**Engineer**\n2020-2024\n\n${bullets.map((b) => `- ${b}`).join('\n')}\n`;
const typesOf = (variant, ...source) => attributionProblems(acmeOnly(variant), acmeOnly(...source)).map((p) => p.type);

test('a verb that reverses a figure is a metric problem, and a same-direction verb is not (#6792)', () => {
  assert.deepEqual(typesOf('Reduced latency 30%', 'Increased latency 30%'), ['metric']);
  assert.deepEqual(typesOf('Reduced API latency by 30% for customers', 'Increased API latency by 30%'), ['metric']);
  assert.deepEqual(typesOf('Decreased latency 30%', 'Reduced latency 30%'), []);
  assert.deepEqual(typesOf('Increased infrastructure savings 30%', 'Reduced infrastructure costs 30%'), ['unverified']);
  assert.deepEqual(typesOf('Increased infrastructure savings by more than 30%', 'Reduced infrastructure costs by more than 30%'), ['unverified']);
  assert.deepEqual(typesOf('Increased savings 30%', 'Reduced costs 30%'), ['unverified']);
  assert.deepEqual(typesOf('Saved 30% on infrastructure costs', 'Reduced infrastructure costs 30%'), []);
  assert.deepEqual(typesOf('Reduced latency by more than 30%', 'Increased latency by more than 30%'), ['metric']);
  assert.deepEqual(typesOf('Increased API throughput 30%', 'Reduced API latency 30%', 'Increased API throughput 30%'), []);
});

test('a bound cv.md does not give a figure is a metric problem (#6792)', () => {
  assert.deepEqual(typesOf('Reduced costs by more than 30%', 'Reduced costs by 30%'), ['metric']);
  assert.deepEqual(typesOf('Kept errors to less than 5%', 'Kept errors to 5%'), ['metric']);
  assert.deepEqual(typesOf('Reduced costs by more than 30 percent', 'Reduced costs by 30%'), ['metric']);
  assert.deepEqual(typesOf('Reduced costs by 30 percent', 'Reduced costs by 30%'), []);
  assert.deepEqual(typesOf('Reduced costs by 30%', 'Reduced costs by 30 per cent'), []);
  assert.deepEqual(typesOf('Reduced costs by more than 30%', 'Reduced costs by less than 30%'), ['metric']);
  assert.deepEqual(typesOf('Reduced costs by less than 30%', 'Reduced costs by more than 30%'), ['metric']);
  for (const source of ['Reduced costs by more than 30%', 'Reduced costs by over 30%', 'Reduced costs by 30%+', 'Reduced costs by more than **30%**', 'More than 30% reduced costs']) assert.deepEqual(typesOf('Reduced costs by more than 30%', source), [], source);
});

test('dropping a negation is not condensing (#6792)', () => {
  assert.deepEqual(typesOf('Launched the billing dashboard', 'Never launched the billing dashboard'), ['negation']);
  assert.deepEqual(typesOf('Launched the billing dashboard', 'Did not launch the billing dashboard'), ['negation']);
  // Another claim with the same verb does not cancel the denial.
  assert.deepEqual(typesOf('Launched the billing dashboard', 'Never launched the billing dashboard', 'Launched the CRM'), ['negation']);
  assert.deepEqual(typesOf('Launched the billing dashboard', 'Never launched the billing dashboard. Launched the CRM.'), ['negation']);
  assert.deepEqual(typesOf('Launched the billing dashboard', 'Never launched the billing dashboard but launched the CRM'), ['negation']);
  assert.deepEqual(typesOf('Launched the billing dashboard', 'Launched the CRM without launching the billing dashboard'), ['negation']);
  assert.deepEqual(typesOf('Launched the billing dashboard without delay', 'Never launched the billing dashboard'), ['negation']);
  assert.deepEqual(typesOf('Delivered downtime deployments', 'Delivered zero-downtime deployments'), ['negation']);
  assert.deepEqual(typesOf('Launched the billing dashboard', "Didn't launch the billing dashboard"), ['negation']);
  for (const [variant, ...source] of [
    ['Never launched the billing dashboard', 'Never launched the billing dashboard'],
    ['Cut costs 30%', 'Cut costs 30% without downtime'],
    ['Cut costs', 'Cut costs, not quality'],
    ['Launched the billing dashboard', 'Never launched the legacy billing dashboard for the finance operations team', 'Avoided downtime when we launched the billing dashboard'],
    ['Launched the billing dashboard', 'Never launched the legacy billing dashboard', 'Launched the billing dashboard for the new CRM operations team'],
    ['Launched the CRM', 'Never launched the billing dashboard but launched the CRM'],
    ['Reduced costs by more than **30%**', 'Reduced costs by more than **30%**'],
    ['Managed **more than $1,500,000** in spend', 'Managed **more than $1,500,000** in spend'],
    ['Migrated 12 services without losing data', 'Migrated 12 services with no data loss'],
    ['Delivered 12 deployments and avoided downtime', 'Delivered 12 deployments with no downtime'],
    ['Launched the billing dashboard', 'Never launched the CRM. Launched the billing dashboard.'],
    ['Delivered zero-downtime deployments', 'Delivered deployments with zero downtime'],
    ['Delivered a not-for-profit portal for 3 charities', 'Delivered a not-for-profit portal for 3 charities'],
    ['Migrated 12 services and cut downtime 30%', 'Migrated 12 services with no data loss', 'Cut downtime 30%'],
    ['Migrated 12 services and cut downtime 30%', 'Migrated 12 services with no downtime', 'Cut downtime 30%'],
    ['Migrated 12 services with zero downtime', 'Migrated 12 services with no downtime'],
    ['Cut costs 30%', 'Not only cut costs 30% but also grew revenue'],
    ['Launched the CRM', 'Never launched the billing dashboard', 'Launched the CRM'],
  ]) assert.deepEqual(typesOf(variant, ...source), [], variant);
});

test('a job cv.md keeps in an HTML comment is added, and a visible copy still matches (#6792)', () => {
  const beta = '### Beta Ltd\n**Analyst**\n2015-2019\n';
  const variant = `${acmeOnly('Led work')}\n${beta}`;
  const added = (cv) => checkVariant('v', { root: workspace({ 'v.md': variant }, cv) }).problems.filter((p) => p.type === 'added').length;
  assert.equal(added(`${acmeOnly('Led work')}\n<!--\n${beta}-->\n`), 1);
  assert.equal(added(`${acmeOnly('Led work')}\n<!--\n${beta}-->\n\n${beta}`), 0);
});

test('a later role dated in another language is its own role (#6792)', () => {
  for (const dates of ['Enero 2018 - Actualidad', 'März 2018 – heute', 'Июнь 2018 - настоящее время', '(Enero 2018 - Marzo 2020)']) {
    const role = `**Analyst**\n${dates}\n\n- Built tools\n`;
    const root = workspace({ 'v.md': `## Work Experience\n\n### Acme Corp\n${role}` }, `${acmeOnly('Led work')}\n${role}`);
    assert.deepEqual(checkVariant('v', { root }).problems.filter((p) => ['parse', 'added', 'attribution'].includes(p.type)), [], dates);
  }
  assert.equal(parseCvExperience(`${acmeOnly('Led work')}\n**Migration**\n2021 - Built the pipeline\n`).length, 1);
});

// main reads `### Title — Employer` with bold dates as a swapped heading (#9637); the roles after it share that employer.
test('a swapped heading binds its bullets, and a later role, to the employer (#6792)', () => {
  const cv = `## Work Experience

### Delivery Manager — Acme Agency

**Lyon | January 2021 – December 2025**

- Managed 4 engineers

**Engineer**
2018-2020

- Built billing tools

### Beta Ltd -- Remote

**Analyst**
2015-2017

- Reported on churn
`;
  assert.deepEqual(parseCvExperience(cv).map((e) => [e.company, e.title]),
    [['Acme Agency', 'Delivery Manager'], ['Acme Agency', 'Engineer'], ['Beta Ltd', 'Analyst']]);
  assert.deepEqual(attributionProblems(cv, cv), []);
  assert.notDeepEqual(attributionProblems(cv, cv.replace('- Reported on churn', '- Managed 4 engineers')), []);
});
