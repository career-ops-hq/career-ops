import test from 'node:test';
import assert from 'node:assert/strict';
import { detectTitle, prescore, scoreDomain, scoreTitle } from '../prescore.mjs';

for (const title of ['Truck Drivers', 'Cashiers', 'Staff Accountants', 'Delivery Drivers', 'Line Cooks']) {
  test('plural non-software title is classified: ' + title, () => {
    assert.equal(scoreDomain(title).score, 1);
  });
}

test('plural title with a tech noun is still software', () => {
  assert.equal(scoreDomain('Nurse Scheduling Platform Engineers').score, 5);
});

// A heading that IS the plural occupation is the confident title: its domain
// and title signals score (1 for a non-software role) instead of reading
// unknown (4) because the singular-only vocabulary missed it.
const CASHIERS_JD = '# Cashiers\n\nWe are hiring cashiers for the night shift.\n\n## Requirements\n- Till work\n- Register\n';

test('a plural occupation heading scores domain and title instead of unknown', () => {
  const result = prescore({ jdText: CASHIERS_JD, cvText: 'JavaScript', profile: { target_roles: { primary: ['Backend Engineer'] } } });
  assert.equal(result.signals.domain.score, 1);
  assert.equal(result.signals.title.score, 1);
});

test('the singular heading scores the same way', () => {
  const result = prescore({ jdText: CASHIERS_JD.replace('Cashiers', 'Cashier').replace('cashiers', 'a cashier'), cvText: 'JavaScript', profile: { target_roles: { primary: ['Backend Engineer'] } } });
  assert.equal(result.signals.domain.score, 1);
  assert.equal(result.signals.title.score, 1);
});

// Irregular plurals of denylist occupations are the same confident heading:
// the y-to-ies and double-s forms, not only the trailing-s forms.
for (const heading of ['Waitresses', 'Notaries']) {
  test('an irregular plural occupation heading scores domain and title: ' + heading, () => {
    const jd = '# ' + heading + '\n\nWe are hiring.\n\n## Requirements\n- Work\n';
    const result = prescore({ jdText: jd, cvText: 'JavaScript', profile: { target_roles: { primary: ['Backend Engineer'] } } });
    assert.equal(result.signals.domain.score, 1);
    assert.equal(result.signals.title.score, 1);
  });
}

// Plural acronyms classify like their singular aliases.
for (const title of ['SREs', 'SWEs', 'SWE']) {
  test('a plural acronym is a software occupation: ' + title, () => {
    assert.equal(scoreDomain(title).score, 5);
  });
}

// A denylisted occupation enumerated alongside the generic "engineer(s)" is a
// trade posting, not a software one: the tech noun must not override the
// occupation context.
test('a trade occupation enumerated with engineers stays non-software', () => {
  assert.equal(scoreDomain('HVAC Technician and Engineers').score, 1);
});

test('a tech noun with no denylisted occupation stays software', () => {
  assert.equal(scoreDomain('Platform Engineers').score, 5);
});

test('a trade modifier on a software title stays software', () => {
  assert.equal(scoreDomain('Nurse Scheduling Platform Engineer').score, 5);
});

// The exception looks for an occupation ENUMERATION: a conjunction inside a
// bracketed modifier does not make a software title a trade posting.
test('a conjunction inside a bracketed modifier stays software', () => {
  assert.equal(scoreDomain('Software Engineer (Nurse and Engineer Scheduling)').score, 5);
});

test('an enumeration with engineers first stays non-software', () => {
  assert.equal(scoreDomain('Engineers and HVAC Technician').score, 1);
});

test('an enumeration with qualified engineers stays non-software', () => {
  assert.equal(scoreDomain('HVAC Technician and Electrical Engineers').score, 1);
});

test('a bracketed occupation cannot pair with a top-level conjunction', () => {
  assert.equal(scoreDomain('(Plumber) and Engineers').score, 5);
});

test('a denylist term inside a domain modifier is not an enumerated role', () => {
  assert.equal(scoreDomain('Software Engineer and Architect for Nurse Scheduling').score, 5);
});

test('a comma-separated enumeration finds a later denylisted role', () => {
  assert.equal(scoreDomain('Nurses, Plumbers and Engineers').score, 1);
});

test('an irregular plural occupation enumerates with engineers', () => {
  assert.equal(scoreDomain('Notaries and Engineers').score, 1);
  assert.equal(scoreDomain('Notary and Engineers').score, 1);
});

test('a hyphenated or double-spaced occupation enumerates with engineers', () => {
  assert.equal(scoreDomain('HVAC-Technician and Engineers').score, 1);
  assert.equal(scoreDomain('HVAC  Technician and Engineers').score, 1);
});

// A leadership word anywhere in an SRE title keeps it off the engineer tier,
// including the explicit occupation spelling ("SRE Engineer Manager").
test('an SRE engineer management title is not the engineer role', () => {
  assert.equal(scoreTitle('SRE Engineer Manager', { primary: ['Site Reliability Engineer'], archetypes: [] }).score, 3);
});

test('a senior SRE title still matches the engineer role', () => {
  assert.equal(scoreTitle('Senior SRE', { primary: ['Site Reliability Engineer'], archetypes: [] }).score, 5);
});

// "Hiring Managers" heads a note about who is hiring, never the role itself:
// title selection moves past it to the first real role heading.
test('a hiring-managers heading is not selected as the title', () => {
  const jd = '# Hiring Managers\n# Backend Engineer\n\nYou will build services.\n';
  assert.equal(detectTitle(jd), 'Backend Engineer');
});

test('a manager role heading is still selected as the title', () => {
  const jd = '# Engineering Managers\n\nYou will lead teams.\n';
  assert.equal(detectTitle(jd), 'Engineering Managers');
});

test('a plural tech title compares as its singular target', () => {
  const plural = scoreTitle('Platform Engineers', { primary: ['Platform Engineer'] });
  const singular = scoreTitle('Platform Engineer', { primary: ['Platform Engineer'] });
  assert.equal(plural.score, singular.score);
  assert.equal(plural.score, 5);
});

test('a domain phrase after the role is not split at its "and"', () => {
  assert.equal(scoreDomain('Software Engineer for Hospitals and Nurses').score, 5);
  assert.equal(scoreDomain('Backend Developer in Banking and Plumbers Supply').score, 5);
});

test('a trade enumerated with engineers stays non-software', () => {
  assert.equal(scoreDomain('HVAC Technician and Engineers').score, 1);
  assert.equal(scoreDomain('Nurses, Plumbers and Engineers').score, 1);
  assert.equal(scoreDomain('Plumbers and Engineers - Remote').score, 1);
  assert.equal(scoreDomain('Director of Nurses and Engineers').score, 1);
});

for (const [plural, singular] of [
  ['SWEs', 'Software Engineer'],
  ['Data Analysts', 'Data Analyst'],
  ['Product Managers', 'Product Manager'],
]) {
  test('plural acronym or occupation matches singular target: ' + plural, () => {
    assert.equal(scoreTitle(plural, { primary: [singular] }).score, 5);
  });
}
