// tests/classify-tier-pleno.test.mjs — "Pleno" is the Portuguese and Spanish
// rung between Júnior and Sênior, and the one marker classify-tier.mjs still
// read as a title with no level word in it (#8990 review).
//
// The reading matters because `mid` is what a Pleno posting is, and because the
// guards around it have to agree: scan.mjs drops a posting whose tier is in
// `skip_tiers` without a log line, and the programme bridge has to treat Pleno
// the way it treats every other marker.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyTier } from '../classify-tier.mjs';

test('Pleno is the mid rung of the ladder', () => {
  assert.equal(classifyTier('Desenvolvedor Pleno'), 'mid');
  assert.equal(classifyTier('Analista Pleno'), 'mid');
  assert.equal(classifyTier('Pleno Backend Software Engineer'), 'mid');
  // The accented rungs on either side keep their own reading.
  assert.equal(classifyTier('Desenvolvedor Júnior'), 'entry');
  assert.equal(classifyTier('Desenvolvedor Sênior'), 'senior');
  // "A tiempo pleno" is full-time work, not the rung, so the senior word after
  // it still decides the title (#8990 review).
  assert.equal(classifyTier('Trabajo a tiempo pleno - Director de Ventas'), 'senior');
  // The same exclusion holds for the earlier-clause marker: full-time before a
  // programme bridge is not the mid rung either.
  assert.equal(classifyTier('A tiempo pleno, Jr. Program Director'), 'senior');
});

test('a Pleno programme bridge keeps the title at mid', () => {
  // Pleno is the mid band itself, so a bridge does not lift it the way "Intern
  // Program Director" lifts an intern title (#8990 review).
  assert.equal(classifyTier('Pleno Program Director'), 'mid');
  assert.equal(classifyTier('Pleno, Office of the Program Director'), 'mid');
  assert.equal(classifyTier('Mid-level Analyst, Office of the Pleno Program Director'), 'mid');
  // The bridge still lifts the junior markers it was written for.
  assert.equal(classifyTier('Junior Program Director'), 'senior');
});
