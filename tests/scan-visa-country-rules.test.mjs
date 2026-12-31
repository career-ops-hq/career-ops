// tests/scan-visa-country-rules.test.mjs — visa_filter reads whether a posting
// sponsors a visa; country_eligibility_filter (#2093) reads whether it is closed
// to the candidate's country. The wordings of a refusal are in
// tests/scan-visa-refusals.test.mjs.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildCountryEligibilityFilter, buildVisaFilter } from '../scan.mjs';

/** One assertion per description, so a failure names the wording. */
function check(filter, { pass = [], reject = [] }) {
  for (const text of pass) assert.equal(filter(text), true, String(text));
  for (const text of reject) assert.equal(filter(text), false, String(text));
}

test('a missing or disabled visa_filter lets everything through', () => {
  check(buildVisaFilter(null), { pass: ['no visa sponsorship, must be authorized', ''] });
  check(buildVisaFilter({ enabled: false, negative: ['no sponsorship'] }), { pass: ['no sponsorship offered'] });
});

test('visa_filter rejects a refusal and keeps a posting that says nothing', () => {
  check(buildVisaFilter({ enabled: true }), {
    pass: [
      'We happily provide visa sponsorship including H-1B',
      'A generic engineering role with a collaborative team',
      '',
      undefined,
      // Usually about relocation, not about sponsorship.
      'Local candidates only',
    ],
    reject: [
      'We are unable to sponsor visas for this role',
      'This role does not offer visa sponsorship',
      'Applicants must be authorized to work with no sponsorship',
      'Singapore citizens and permanent residents only',
    ],
  });
});

test('require_mention keeps only a posting that offers sponsorship', () => {
  check(buildVisaFilter({ enabled: true, require_mention: true }), {
    pass: [
      'We sponsor H-1B candidates',
      'We sponsor H1B candidates',
      'Relocation and visa sponsorship provided',
      'We handle your Employment Pass application via MOM',
      'S Pass sponsorship for foreign candidates',
      'We assist with your ONE Pass application',
      'Work Pass sponsorship provided for this role',
      'We support EU Blue Card applications for non-EU hires',
      'Skilled Worker visa provided',
    ],
    reject: [
      'A generic engineering role with a collaborative team',
      '',
      null,
      'no visa sponsorship available',
      // Not the S Pass and not the ONE Pass.
      'Free Class Pass to the downtown yoga studio each month',
      'The compiler makes one pass over the syntax tree',
    ],
  });
});

test('a positive list in the config replaces the built-in one', () => {
  check(buildVisaFilter({ enabled: true, require_mention: true, positive: ['tier 2 sponsorship'] }), {
    pass: ['We hold a Tier 2 sponsorship licence'],
    reject: ['We sponsor H-1B visas'],
  });
});

const COUNTRY = {
  exclusionary: ['must be located in the united states', 'us-based candidates only'],
  inclusive: ['united states or canada', 'north america'],
};

test('no country_eligibility_filter lets everything through', () => {
  check(buildCountryEligibilityFilter(null, 'Canada'), { pass: ['Must be located in the United States', ''] });
});

test('a US-only posting is rejected unless it also admits the candidate', () => {
  check(buildCountryEligibilityFilter(COUNTRY, 'Canada'), {
    pass: [
      '',
      undefined,
      null,
      'A generic remote engineering role with a collaborative team',
      'US-based candidates only, or anywhere else in North America.',
      'US-based candidates only. Note: our Canada office handles onboarding.',
    ],
    reject: ['This role is open to US-based candidates only.', 'Must be located in the United States.'],
  });
});

test('a candidate in the United States is never rejected as outside it', () => {
  check(buildCountryEligibilityFilter(COUNTRY, 'United States'), {
    pass: ['US-based candidates only, no exceptions.', 'Must be located in the United States'],
  });
});
