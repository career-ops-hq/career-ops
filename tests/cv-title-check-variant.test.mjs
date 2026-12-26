// cv-title-check.mjs --variant <name> (#6792): checks a content variant's
// titles against cv.md. Without the flag nothing changes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CV = '## Work Experience\n\n### Acme Corp -- Sydney\n\n**Engineer**\n2020-2024\n\n- Led a team of 3 engineers\n';

function run(args, variants = {}, cv = CV) {
  const dir = mkdtempSync(join(tmpdir(), 'co-title-var-'));
  writeFileSync(join(dir, 'cv.md'), cv);
  mkdirSync(join(dir, 'data', 'cv-variants'), { recursive: true });
  for (const [f, t] of Object.entries(variants)) writeFileSync(join(dir, 'data', 'cv-variants', f), t);
  return spawnSync(process.execPath, [join(ROOT, 'cv-title-check.mjs'), ...args], {
    cwd: dir, encoding: 'utf-8', env: { ...process.env, CAREER_OPS_ROOT: dir, CAREER_OPS_PROFILE: join(dir, 'config', 'profile.yml') },
  });
}

test('an inflated variant title is reported with both strings, exit 0 (warn-only)', () => {
  const r = run(['--variant', 'a', '--summary'], { 'a.md': CV.replace('**Engineer**', '**CTO**') });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /"Engineer"/);
  assert.match(r.stdout, /"CTO"/);
});

test('a clean variant prints the no-drift line', () => {
  const r = run(['--variant', 'a', '--summary'], { 'a.md': CV });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /No title drift/);
});

test('a missing variant exits 1', () => {
  assert.equal(run(['--variant', 'nope']).status, 1);
});

test('--variant=<name> selects the variant too', () => {
  const r = run(['--variant=a', '--summary'], { 'a.md': CV.replace('**Engineer**', '**CTO**') });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /"CTO"/);
});

for (const form of [['--variant'], ['--variant='], ['--variant', ''], ['--variant', '--summary']]) {
  test(`${form[0]} with no name and a payload argument exits 1, not payload mode`, () => {
    const dir = mkdtempSync(join(tmpdir(), 'co-title-var-'));
    writeFileSync(join(dir, 'p.json'), '{"experience":[{"company":"Acme Corp","role":"Engineer","dates":"2020-2024"}]}');
    writeFileSync(join(dir, 'cv.md'), CV);
    const r = spawnSync(process.execPath, [join(ROOT, 'cv-title-check.mjs'), join(dir, 'p.json'), ...form], {
      cwd: dir, encoding: 'utf-8', env: { ...process.env, CAREER_OPS_ROOT: dir },
    });
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr, /--variant requires a value/);
  });
}

test('a bullet moved under another employer is reported in a variant run (#6792)', () => {
  const cv = `${CV}\n### Beta Ltd -- Remote\n\n**Engineer**\n2018-2020\n\n- Built an NLP pipeline with 94% accuracy\n`;
  const moved = `${CV}- Built an NLP pipeline with 94% accuracy\n`;
  const r = run(['--variant', 'a', '--summary'], { 'a.md': moved }, cv);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, /under Beta Ltd \(2018-2020\) in cv\.md/);
  assert.match(r.stdout, /❌ Moved to another employer/);
});

test('a reworded bullet moved under another employer fails the check (#6792)', () => {
  const cv = `${CV}\n### Beta Ltd -- Remote\n\n**Engineer**\n2018-2020\n\n- Built an NLP pipeline with 94% accuracy\n`;
  const moved = `${CV}- Built a NLP pipeline with 94% accuracy\n`;
  const r = run(['--variant', 'a', '--summary'], { 'a.md': moved }, cv);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, /Beta Ltd/);
});

// --archetype (#6792): the variant comes from cv.variants in config/profile.yml.
function runMapped(args, { map = 'backend: ["Backend Engineer"]', variants = { 'backend.md': CV } } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'co-title-arch-'));
  writeFileSync(join(dir, 'cv.md'), CV);
  mkdirSync(join(dir, 'data', 'cv-variants'), { recursive: true });
  mkdirSync(join(dir, 'config'), { recursive: true });
  for (const [f, t] of Object.entries(variants)) writeFileSync(join(dir, 'data', 'cv-variants', f), t);
  writeFileSync(join(dir, 'config', 'profile.yml'), `cv:\n  variants:\n    ${map.replace(/\n/g, '\n    ')}\n`);
  return spawnSync(process.execPath, [join(ROOT, 'cv-title-check.mjs'), ...args], {
    cwd: dir, encoding: 'utf-8', env: { ...process.env, CAREER_OPS_ROOT: dir, CAREER_OPS_PROFILE: join(dir, 'config', 'profile.yml') },
  });
}

test('--archetype with a mapped archetype names the variant and checks it', () => {
  const r = runMapped(['--archetype', 'backend engineer', '--summary'], { variants: { 'backend.md': CV.replace('**Engineer**', '**CTO**') } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^Variant: backend \(from archetype "backend engineer"\)/m);
  assert.match(r.stdout, /"CTO"/);
});

test('--archetype with an unmapped archetype falls back to cv.md and exits 0', () => {
  const r = runMapped(['--archetype', 'Data Analyst', '--summary']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^Variant: none \(cv\.md\)/m);
});

test('--variant wins over the archetype mapping', () => {
  const r = runMapped(['--archetype', 'Backend Engineer', '--variant', 'other', '--summary'], { variants: { 'backend.md': CV, 'other.md': CV } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^Variant: other/m);
});

test('--archetype stops on a mapped variant that is missing or unparseable', () => {
  assert.equal(runMapped(['--archetype', 'Backend Engineer'], { variants: {} }).status, 1);
  assert.equal(runMapped(['--archetype', 'Backend Engineer'], { variants: { 'backend.md': '# Jane\n' } }).status, 1);
});

test('--archetype stops on an archetype mapped by two variants', () => {
  const r = runMapped(['--archetype', 'Backend Engineer'], { map: 'a: ["Backend Engineer"]\nb: ["Backend Engineer"]', variants: { 'a.md': CV, 'b.md': CV } });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /a.*b/);
});

test('--archetype without a value exits 1', () => {
  assert.equal(runMapped(['--archetype']).status, 1);
  assert.equal(runMapped(['--archetype', '--summary']).status, 1);
});

test('--archetype with no mapping prints parseable JSON without --summary', () => {
  const r = runMapped(['--archetype', 'Data Analyst']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), { variant: null });
});

test('--archetype=<name> selects the variant like the spaced form (#6792)', () => {
  const r = runMapped(['--archetype=backend engineer', '--summary']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^Variant: backend \(from archetype "backend engineer"\)/m);
});

test('a variant run reads the data root cv.md, not one in the working directory (#6792)', () => {
  const elsewhere = mkdtempSync(join(tmpdir(), 'co-title-cwd-'));
  writeFileSync(join(elsewhere, 'cv.md'), CV.replace('**Engineer**', '**CTO**'));
  const dir = mkdtempSync(join(tmpdir(), 'co-title-root-'));
  writeFileSync(join(dir, 'cv.md'), CV);
  mkdirSync(join(dir, 'data', 'cv-variants'), { recursive: true });
  writeFileSync(join(dir, 'data', 'cv-variants', 'a.md'), CV);
  const r = spawnSync(process.execPath, [join(ROOT, 'cv-title-check.mjs'), '--variant', 'a', '--summary'], {
    cwd: elsewhere, encoding: 'utf-8', env: { ...process.env, CAREER_OPS_ROOT: dir },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /No title drift/);
});

test('a variant entry with no {company, dates} match in cv.md fails and is named (#6792)', () => {
  const added = `${CV}\n### Brand New Co -- Remote\n\n**Founder**\n2024-Present\n\n- Founded the company\n`;
  const r = run(['--variant', 'a', '--summary'], { 'a.md': added });
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, /❌ Not in cv\.md: Brand New Co \(2024-Present\)/);
  assert.equal(run(['--variant', 'a', '--summary'], { 'a.md': CV }).status, 0);
});

test('a variant that pairs a metric with another outcome fails the check (#6792)', () => {
  const cv = CV.replace('- Led a team of 3 engineers', '- Reduced latency by 30% and costs by 40%');
  const r = run(['--variant', 'a', '--summary'], { 'a.md': cv.replace('latency by 30% and costs by 40%', 'latency by 40% and costs by 30%') }, cv);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, /❌ Metric paired with another outcome: Acme Corp/);
});

test('a new unsupported bullet is shown for review and does not fail the run (#6792)', () => {
  const r = run(['--variant', 'a', '--summary'], { 'a.md': `${CV}- Mentored junior designers\n` });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /Unverified, review before tailoring: .*mentored junior designers/i);
});

test('a variant identical to a cv.md with a linked employer heading passes (#6792)', () => {
  const cv = '# J\n\n## Experience\n\n### [Acme](https://example.com) — Remote\n**Engineer**\n2020 - 2024\n\n- Built APIs\n';
  const r = run(['--variant', 'a', '--summary'], { 'a.md': cv }, cv);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  // A linked heading with no dates is still reported.
  const lost = run(['--variant', 'a', '--summary'], { 'a.md': `${cv}\n### [Beta](https://example.com) — Remote\n**Dev**\n` }, cv);
  assert.equal(lost.status, 1, lost.stdout);
  assert.match(lost.stderr, /no title or dates found for Beta/);
});

test('dates on the title line are the header, not a claim (#6792)', () => {
  const beta = '\n### Beta — Remote\n**Dev**\n2015 - 2018\n\n- Audited 2020 - 2024 budgets\n';
  const job = (head) => `# J\n\n## Experience\n\n### Acme — Remote\n${head}\n\n- Built APIs\n${beta}`;
  const r = run(['--variant', 'a', '--summary'], { 'a.md': job('**Engineer** (2020 - 2024)') }, job('**Engineer**\n2020 - 2024'));
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

// Two roles under one ### heading, as cv.md writes a promotion (#6792).
const TWO_ROLES = '## Work Experience\n\n### Acme Corp -- Sydney\n\n**Senior Engineer**\n2022 – Present\n\n- Led a team of 4 engineers\n\n**Engineer**\n2019 – 2022\n\n- Built the onboarding tool\n';

test('a variant repeating both roles under one heading, as cv.md does, passes (#6792)', () => {
  const r = run(['--variant', 'a', '--summary'], { 'a.md': TWO_ROLES }, TWO_ROLES);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /No title drift/);
});

test('a variant keeping only the second role under its own heading passes (#6792)', () => {
  const variant = '## Work Experience\n\n### Acme Corp -- Sydney\n\n**Engineer**\n2019 – 2022\n\n- Built the onboarding tool\n';
  const r = run(['--variant', 'a', '--summary'], { 'a.md': variant }, TWO_ROLES);
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test('a variant repeating the heading for each role passes (#6792)', () => {
  const variant = '## Work Experience\n\n### Acme Corp -- Sydney\n\n**Senior Engineer**\n2022 – Present\n\n- Led a team of 4 engineers\n\n### Acme Corp -- Sydney\n\n**Engineer**\n2019 – 2022\n\n- Built the onboarding tool\n';
  const r = run(['--variant', 'a', '--summary'], { 'a.md': variant }, TWO_ROLES);
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test('a second role that cv.md lacks under the same heading fails and is named (#6792)', () => {
  const variant = `${TWO_ROLES}\n**Analyst**\n2015 – 2017\n\n- Ran the helpdesk\n`;
  const r = run(['--variant', 'a', '--summary'], { 'a.md': variant }, TWO_ROLES);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, /❌ Not in cv\.md: Acme Corp \(2015 – 2017\)/);
});

test('a title changed on the second role is reported as title drift (#6792)', () => {
  const r = run(['--variant', 'a', '--summary'], { 'a.md': TWO_ROLES.replace('**Engineer**', '**CTO**') }, TWO_ROLES);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /"Engineer"/);
  assert.match(r.stdout, /"CTO"/);
});

test('a later heading with no title or dates is reported even after an earlier heading yields two roles (#6792)', () => {
  const variant = `${TWO_ROLES}\n### Acme Corp -- Sydney\n\n- Built something with no title\n`;
  const r = run(['--variant', 'a', '--summary'], { 'a.md': variant }, TWO_ROLES);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /no title or dates found for Acme Corp/);
});

test('a bold Highlights line over bullets is not a role, so an identical variant passes (#6792)', () => {
  const cv = '## Work Experience\n\n### Acme Corp -- Sydney\n\n**Senior Engineer**\n2022 – Present\n\n**Highlights**\n\n- Shipped X\n\n**Engineer**\n2019 – 2022\n\n- Built the onboarding tool\n';
  const r = run(['--variant', 'a', '--summary'], { 'a.md': cv }, cv);
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test('a title in underscore bold is the header, not a claim (#6792)', () => {
  const cv = (title) => `# J\n\n## Experience\n\n### Acme — Remote\n${title}\n2020-2024\n\n- Built APIs\n\n### Beta — Remote\n**Dev**\n2015-2018\n\n- Audited 2020-2024 budgets\n`;
  const r = run(['--variant', 'a', '--summary'], { 'a.md': cv('__Engineer__') }, cv('**Engineer**'));
  assert.equal(r.status, 0, r.stdout + r.stderr);
});
