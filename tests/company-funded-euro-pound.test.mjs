import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCandidates, extractCompanyFromFundingTitle, extractFundingDetails } from '../company-funded.mjs';

test('euro and pound headlines give the company and the amount in its own symbol (#10690)', () => {
  const cases = [
    ['Acme raises €8M', 'Acme', '€8M', ''],
    ['Acme raises £4.8M to expand its clinics', 'Acme', '£4.8M', ''],
    ['Acme raises £12M Series A', 'Acme', '£12M', 'Series A'],
    ['OASYS NOW raises €3M to unlock hospital data without compromising patient privacy', 'OASYS NOW', '€3M', ''],
    ['Clean Slate Clinic raises £4.8M to expand its Australian model for at-home alcohol treatment', 'Clean Slate Clinic', '£4.8M', ''],
    ['Acme closes €25M Series B round', 'Acme', '€25M', 'Series B'],
    ['Acme raises €150M at €2B valuation', 'Acme', '€150M', ''],
  ];
  for (const [title, company, amount, round] of cases) {
    assert.equal(extractCompanyFromFundingTitle(title), company, title);
    const details = extractFundingDetails(title);
    assert.equal(details.amount, amount, title);
    if (round) assert.equal(details.round, round, title);
  }
  assert.equal(extractFundingDetails('Acme raises €150M at €2B valuation').amount, '€150M');
});

test('buildCandidates keeps a euro lead and scores it like the dollar one', () => {
  const leadFor = (title) => buildCandidates([
    { source: 'guardian', title, url: 'https://www.theguardian.com/business/1', published_at: '2026-11-01T00:00:00Z' },
  ], { now: new Date('2026-12-01T00:00:00Z') })[0];
  const usLead = leadFor('Acme raises $8M');
  const euLead = leadFor('Acme raises €8M');
  assert.equal(euLead?.company, 'Acme');
  assert.equal(euLead?.amount, '€8M');
  assert.equal(euLead.discovery_score, usLead.discovery_score);
});
