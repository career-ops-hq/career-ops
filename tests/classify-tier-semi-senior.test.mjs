// tests/classify-tier-semi-senior.test.mjs — "Semi Senior" is the mid rung in
// Spanish-language postings, between Junior and Senior. Its "senior" half read
// as the senior band, so skip_tiers: [senior] dropped mid-level postings and
// skip_tiers: [mid] kept them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyTier } from '../classify-tier.mjs';

test('Semi Senior is the mid rung, however it is written', () => {
  for (const title of [
    'Desarrollador Semi Senior',
    'Semi-Senior Backend Developer',
    'Analista de Datos Semi Sénior',
    'Analista SEMISENIOR',
  ]) {
    assert.equal(classifyTier(title), 'mid', title);
  }
});

test('the first level a title names still decides it', () => {
  assert.equal(classifyTier('Desarrollador Semi Senior / Senior'), 'mid');
  assert.equal(classifyTier('Desarrollador Senior / Semi Senior'), 'senior');
  assert.equal(classifyTier('Desarrollador Junior / Semi Senior'), 'entry');
});

test('a guard does not read Semi Senior as a senior role noun', () => {
  assert.equal(classifyTier('Trainee Program Semi Senior Analyst'), 'intern');
  assert.equal(classifyTier('Semi Senior, Office of the Intern Program Director'), 'mid');
});

test('Senior on its own is still senior', () => {
  assert.equal(classifyTier('Desarrollador Senior'), 'senior');
  assert.equal(classifyTier('Senior Semiconductor Engineer'), 'senior');
});
