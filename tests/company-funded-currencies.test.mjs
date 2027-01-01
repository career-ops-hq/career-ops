import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildCandidates, extractCompanyFromFundingTitle, extractFundingDetails } from '../company-funded.mjs';

function candidate(title) {
  return buildCandidates([
    { title, source: 'guardian', published_at: '2026-11-01T00:00:00Z' },
  ], { now: new Date('2026-12-01T00:00:00Z') })[0];
}

test('euro and pound rounds keep their currency and earn the same score as dollar rounds', () => {
  const dollars = candidate('Acme raises $8M');
  for (const amount of ['€8M', '£4.8M']) {
    const result = candidate(`Acme raises ${amount} to expand its clinics`);
    assert.equal(result?.company, 'Acme');
    assert.equal(result.amount, amount);
    assert.equal(result.discovery_score, dollars.discovery_score);
    assert.equal(result.funding.confidence, dollars.funding.confidence);
  }
});

test('currency symbols work in the other funding headline forms', () => {
  for (const title of [
    'Acme announces €8M Series A',
    'Acme receives £4.8M in funding',
    'Founder raises €8M for startup Acme',
    'Acme hits £1B valuation',
    'Acme valued at €1B',
  ]) {
    assert.equal(extractCompanyFromFundingTitle(title), 'Acme', title);
  }
});

test('skip valuations and revenue when looking for the amount raised', () => {
  assert.equal(extractFundingDetails('Acme valued at €1B adds over £12M in funding').amount, '£12M');
  assert.equal(extractFundingDetails('Acme hits £5M ARR and raises €3M').amount, '€3M');
});

test('a fund for startups is not a funding round for the fund manager', () => {
  for (const phrase of ['raises €50M', 'raised €50M', 'closes £50M', 'secured over $50M']) {
    assert.equal(candidate(`Acme ${phrase} fund for startups`), undefined, phrase);
    assert.equal(candidate(`Acme ${phrase} funding round`)?.company, 'Acme', phrase);
  }
});
