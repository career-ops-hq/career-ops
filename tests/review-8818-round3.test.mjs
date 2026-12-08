import test from 'node:test';
import assert from 'node:assert/strict';
import { parseYearsRequirement } from '../jd-years.mjs';
import { classifyTier } from '../classify-tier.mjs';
import { extractJdComp } from '../prescore.mjs';

test('bare "decades" in a preferred clause is not a figure, so the 10 stays preferred', () => {
  for (const t of [
    '10 years of experience (preferred over decades of unrelated experience)',
    '10 years of experience, preferred: decades of unrelated work',
  ]) {
    const r = parseYearsRequirement(t);
    assert.equal(r.status, 'preferred-only', t);
    assert.equal(r.min, null, t);
  }
});

test('a quantified decade in the preferred clause still counts as a figure', () => {
  const r = parseYearsRequirement('5 years of experience required; preferred: a decade of experience');
  assert.equal(r.status, 'stated');
  assert.equal(r.min, 5);
});

test('an earlier independent level marker survives a programme-director tail', () => {
  assert.equal(classifyTier('Intern, Apprenticeship Programme Director'), 'intern');
  assert.equal(classifyTier('Apprenticeship Programme Director'), 'senior');
  assert.equal(classifyTier('Intern Program Director'), 'senior');
});

test('"Jr." with a period bridges like "Jr"', () => {
  assert.equal(classifyTier('Jr. Talent Director'), 'senior');
  assert.equal(classifyTier('Jr Talent Director'), 'senior');
  assert.equal(classifyTier('Jr. Developer'), 'entry');
});

test('lakh figures accept horizontal Unicode spaces but not a line break', () => {
  const f = (t) => extractJdComp(t).annual.map((x) => [x.min, x.max]);
  for (const sp of ['\u00a0', '\u202f', '\u2009', '\u3000', ' ', '\t']) {
    assert.deepEqual(f(`₹18${sp}lakhs`), [[1_800_000, 1_800_000]], JSON.stringify(sp));
  }
  assert.notDeepEqual(f('₹18\nlakhs'), [[1_800_000, 1_800_000]]);
});
