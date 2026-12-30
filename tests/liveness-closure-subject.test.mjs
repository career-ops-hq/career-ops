// tests/liveness-closure-subject.test.mjs — a closure sentence is read by its
// subject grammar, not by the two or three nouns a single pattern happened to
// list.
//
// Measured on main @ 561b29bf: "This posting has expired", "The posting is no
// longer available" and "This job listing is no longer available" came back
// active while their "this job" twins expired. On a page that still offers an
// Apply control the closed posting read active and stayed in every later scan;
// on a page that offers none it read uncertain. Workable, Teamtailor and the
// boards on the same layout write the notice with "posting", so the missing
// noun is not an edge case.
//
// Run: node --test tests/liveness-closure-subject.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyLiveness } from '../liveness-core.mjs';

const URL = 'https://careers.example.com/job/123';
const FILLER = '\nWe build reliable systems and are looking for engineers to join our team for many years with great benefits, flexible hours and lots of growth. '.repeat(3);
const NOW = new Date('2026-12-21T12:00:00Z');

const classify = (body, applyControls = ['Apply now']) =>
  classifyLiveness({ status: 200, requestedUrl: URL, finalUrl: URL, bodyText: `Senior Engineer\n${body}${FILLER}`, applyControls, now: NOW }).result;

test('a closure sentence closes the posting whichever noun names it', () => {
  for (const body of [
    'This job posting is no longer available.',
    'This job listing is no longer available.',
    'The posting is no longer available.',
    'That posting is no longer available.',
    'This posting has expired.',
    'This listing has expired.',
    'The posting has expired.',
    'This job listing has expired.',
    'This posting has been withdrawn.',
    'This posting is no longer open.',
    'This posting is unavailable.',
    'This job is unavailable.',
    'This posting is not available anymore.',
    'This job is not available anymore.',
    'The job you are looking for is no longer available.',
    'The posting you are looking for is no longer available.',
    'Posting no longer available.',
    'This job posting is no longer open for applications.',
  ]) {
    assert.equal(classify(body), 'expired', body);
  }
});

test('the closure is read with no Apply control on the page too', () => {
  // The same notices on a page whose controls were read and offered none.
  for (const body of ['This posting has expired.', 'The posting is no longer available.', 'Posting no longer available.']) {
    assert.equal(classify(body, []), 'expired', body);
  }
});

test('live copy about the region, the applicant group or the channel stays active', () => {
  for (const body of [
    'This posting is no longer available in your region.',
    'This posting is no longer available to external candidates.',
    'This posting is no longer available in this country.',
    'This opening is closed to external candidates.',
    'This posting is closed to external applicants; internal candidates can still apply.',
    'This posting is not available for remote work in the EU.',
    'This listing is no longer available in London; it remains open in Leeds.',
    'This posting is no longer advertised on LinkedIn; apply on our website.',
    'This posting is closed-loop control of the platform.',
    'This posting is not available in all states.',
    'The posting date is no longer visible in the header.',
  ]) {
    assert.equal(classify(body), 'active', body);
  }
});

test('a conditional that ends in closure wording stays active', () => {
  for (const body of [
    'Applications will be accepted until the position has been filled.',
    'We stop accepting applications once the posting has been filled.',
    'Apply until Friday. The position has been filled.',
  ]) {
    const want = body.startsWith('Apply until Friday') ? 'expired' : 'active';
    assert.equal(classify(body), want, body);
  }
});

test('applications closed for this posting is the same notice as applications closed', () => {
  assert.equal(classify('Applications for this job are now closed.'), 'expired');
  assert.equal(classify('Applications for this posting are closed.'), 'expired');
  // A group qualifier keeps it live copy.
  assert.equal(classify('Applications for this job are closed to agencies only.'), 'active');
  // A question is page boilerplate, not a statement about this posting.
  assert.equal(classify('Applications closed? Try another search.'), 'active');
});

test('a filled role described by what fills it is live copy', () => {
  // CodeRabbit on #9675: the shared predicate took "is filled" and the guards
  // saw nothing wrong with "with opportunities", so live copy expired.
  for (const body of [
    'This role is filled with opportunities to learn.',
    'The position is filled with people who care about the product.',
  ]) {
    assert.equal(classify(body), 'active', body);
  }
  // The closure itself still reads as one, including the completed hire that
  // says who filled it (CodeRabbit on #9675: the first guard took that with it).
  assert.equal(classify('This posting has been filled.'), 'expired');
  assert.equal(classify('The position has been filled.'), 'expired');
  assert.equal(classify('The vacancy was filled with an internal candidate.'), 'expired');
  assert.equal(classify('The vacancy was filled with a highly experienced internal candidate.'), 'expired');
  assert.equal(classify('The role was filled with an external hire.'), 'expired');
  assert.equal(classify('The vacancy was filled with shortlisted candidates.'), 'expired');
  // A comma between adjectives is still the same phrase.
  assert.equal(classify('The vacancy was filled with an internal, experienced candidate.'), 'expired');
  // A person noun further down a descriptive phrase is not what fills the role.
  assert.equal(classify('This role is filled with opportunities for candidates to learn.'), 'active');
  assert.equal(classify('This role is filled with a passion for mentoring candidates.'), 'active');
  // A sentence end inside the phrase is not a phrase: the next sentence's
  // "Candidates" is not what filled this role.
  assert.equal(classify('This role is filled with challenges. Candidates should apply.'), 'active');
  assert.equal(classify('This role is filled with a great… Candidates should apply.'), 'active');
});

test('"is filled by" describes who does the job, not a closure', () => {
  // A live Twilio posting (Greenhouse, 2026-12-23) says "This position is filled
  // by a passionate engineer with customer facing experience ...", and
  // fetch-jd.mjs answered CLOSED_POSTING for it.
  for (const body of [
    'This position is filled by a passionate engineer with customer facing experience.',
    'The role is filled by someone who enjoys working with partners.',
    'The role is filled by an engineer who interviews candidates.',
    'This role is filled by a senior engineer\nCandidates should know Go.',
    'This opening is filled by a passionate engineer with customer facing experience.',
    'This vacancy is filled by a nurse who works nights.',
    'The role is filled by a person who enjoys working with partners.',
    'This position is filled by the person responsible for payroll.',
    // A "who" clause about the work is not a hire (review on #10174).
    'The role is filled by the person who handles payroll for our team.',
    'The role is filled by the person who owns our design reviews.',
    'This role is filled by a person who accepted responsibility early in a career.',
    'This role is filled by people who joined us straight from university.',
  ]) {
    assert.equal(classify(body), 'active', body);
  }
  // A completed hire still closes the posting.
  for (const body of [
    'This position is filled by an internal candidate.',
    'The position is filled by another applicant.',
    'This position is filled by the candidate who accepted our offer.',
    'This vacancy is filled by the applicant we interviewed first.',
    'This position is filled by the person who accepted our offer.',
    'This position is filled by a person who accepted our offer.',
    'This position is filled by the people who accepted our offer.',
    'The position is filled by the person that has accepted the offer.',
    'The position is filled by the individual who signed our contract.',
    'The role is filled by someone we hired last week.',
    'This opening is filled by the person whom we interviewed first.',
    'This opening is filled by an internal candidate.',
    'The role is filled by an internal transfer.',
    'This position is now filled by a colleague.',
    'This position was filled by a colleague.',
    'This position has been filled by the hiring team.',
    'The position is filled.',
  ]) {
    assert.equal(classify(body), 'expired', body);
  }
});

test('the opener scan stays linear on a long body', () => {
  // CodeRabbit on #9675: each line break tested the whole prefix before it.
  const time = (lines) => {
    const body = 'Une ligne de description du poste.\n'.repeat(lines) + 'Cette offre a expiré.';
    const started = performance.now();
    classify(body);
    return performance.now() - started;
  };
  const small = Math.max(time(4000), 1);
  const large = time(16000);
  // Four times the lines may take four times as long, not sixteen.
  assert.ok(large / small < 10, `opener scan scaled superlinearly: ${Math.round(small)} ms for 4000 lines, ${Math.round(large)} ms for 16000`);
});

test('a closure noun inside another subject is not a posting notice', () => {
  // CodeRabbit on #9675: the bare subject matched "requisition" inside a
  // procurement duty, and a closure about another posting closed this one.
  for (const body of [
    'Ensure each purchase requisition is closed after delivery.',
    'The previous posting has expired.',
    'The other posting is closed.',
    'The former posting has expired.',
    'The original posting is closed.',
  ]) {
    assert.equal(classify(body), 'active', body);
  }
  // The notice with no determiner still closes the posting it sits on.
  assert.equal(classify('Posting no longer available.'), 'expired');
});

test('a group or channel qualifier keeps the notice live on every path', () => {
  for (const body of [
    'This posting is unavailable for applicants outside Canada; Canadian applicants may apply.',
    'Applications for this job are closed to candidates outside Canada; Canadian candidates may apply.',
    'This posting is no longer being advertised on LinkedIn; apply on our website.',
    'The posting is no longer offered via LinkedIn; apply directly.',
    'This posting is not available anymore in London; it remains open in Leeds.',
  ]) {
    assert.equal(classify(body), 'active', body);
  }
  // Unqualified, the same wording is a closure.
  assert.equal(classify('This posting is not available anymore.'), 'expired');
  assert.equal(classify('This posting is no longer offered.'), 'expired');
});

test('a noun that only opens a wrapped line is no notice of its own', () => {
  // CodeRabbit on #9675: the bare-noun rule counted any line-start noun, so the
  // noun of a wrapped sentence read as a notice and closed a live posting.
  assert.equal(classify('The previous\nposting has expired.'), 'active');
  assert.equal(classify('If the\nposting is unavailable, contact recruiting.'), 'active');
});

test('a notice that does stand on its own line is still read', () => {
  assert.equal(classify('Posting no longer available.'), 'expired');
  // Under a heading, and after a finished sentence.
  assert.equal(classify('Job details\nPosting no longer available.'), 'expired');
  assert.equal(classify('Applications are reviewed weekly.\nPosting no longer available.'), 'expired');
});

test('a wrapped former subject stays active', () => {
  // CodeRabbit on #9675: `former` continues the subject the way `previous` does.
  assert.equal(classify('The former\nposting has expired.'), 'active');
  assert.equal(classify('The former posting has expired.'), 'active');
});

test('a blank line before the notice makes it stand alone', () => {
  // CodeRabbit on #9675: a paragraph break is not a wrapped line, and the
  // normalizer collapsed it to one.
  assert.equal(classify('Find your next opportunity with our engineering team\n\nPosting no longer available.'), 'expired');
});

test('a long title does not read as wrapped prose', () => {
  // CodeRabbit on #9675: a title is longer than six words and still no sentence.
  assert.equal(classify('Senior Platform Engineer, Distributed Systems, Remote United States (Hybrid)\nPosting no longer available.'), 'expired');
  // A long wrapped sentence is still a wrapped sentence.
  assert.equal(classify('Our team is growing and we have been hiring for this role since last year\nposting has expired.'), 'active');
});

test('a paragraph break does not split a closure sentence', () => {
  // santifer on #9675: the kept paragraph break reached the sentence patterns as
  // a newline, and the French notice expects a space.
  assert.equal(classify('Cette offre\n\na expiré.'), 'expired');
});

test('an upper-case condition above the noun still continues into it', () => {
  // santifer on #9675: "IF THE" is title case, so the title rule won before the
  // continuing-word rule and the conditional read as a notice.
  assert.equal(classify('IF THE\nPOSTING IS UNAVAILABLE, CONTACT RECRUITING.'), 'active');
});

test('a heading above the closure copy is no closure subject', () => {
  // CodeRabbit on #9675: flattening paragraph breaks joined "Job details" to the
  // next paragraph, so the dated closure read "Job ... closed on Nov 26".
  assert.equal(classify('Senior Engineer\nJob details\n\nOur warehouse was closed on Nov 26.'), 'active');
  // The French notice set as its own paragraph is still read.
  assert.equal(classify('Cette offre\n\na expiré.'), 'expired');
});

test('a notice split over a paragraph break is still one sentence', () => {
  // CodeRabbit on #9675: joining line breaks turned a paragraph break into two
  // spaces, which a pattern spelled with one space rejects.
  assert.equal(classify('Job\n\nnot found.'), 'expired');
  assert.equal(classify('Stillingen er\n\nbesatt.'), 'expired');
});

test('a French condition set off by a paragraph break still guards the notice', () => {
  // CodeRabbit on #9675: the condition could not cross the line break.
  assert.equal(classify('Si le poste\n\nest pourvu, cette annonce sera retirée.'), 'active');
});

test('a French condition that ends before the paragraph break does not guard the notice', () => {
  // Pre-push gate on #9675: closing the paragraph break up joined the contact
  // line to the closure, and "si besoin Cette offre a expiré" read as one
  // French condition, so the expired notice stayed live.
  for (const body of [
    'Contactez-nous si besoin\n\nCette offre a expiré.',
    'Contactez-nous si besoin\n\nCette offre\n\na expiré.',
    'Une question ? Contactez-nous si besoin.\n\nCette offre a expiré.',
  ]) {
    assert.equal(classify(body), 'expired', body);
  }
  // The condition in the closure's own sentence still guards it.
  assert.equal(classify('Si le poste\n\nest pourvu, cette annonce sera retirée.'), 'active');
  assert.equal(classify('Une fois que le poste\n\nest pourvu, cette annonce sera retirée.'), 'active');
});

test('a condition opener that ends its line still opens the condition', () => {
  // CodeRabbit on #9675: the clause was cut at every line break, so an opener
  // left alone on a line ("Si" / "le poste est pourvu, ...") lost its condition
  // and the live posting read expired.
  assert.equal(classify('Si\nle poste est pourvu, cette annonce sera retirée.'), 'active');
  assert.equal(classify('Une fois que\nle poste est pourvu, cette annonce sera retirée.'), 'active');
  assert.equal(classify('Lorsque\nle poste est pourvu, cette annonce sera retirée.'), 'active');
  assert.equal(classify("Lorsqu'\nle poste est pourvu, cette annonce sera retirée."), 'active');
  // A line that ends with the condition's own words is still a boundary.
  assert.equal(classify('Contactez-nous si besoin\n\nCette offre a expiré.'), 'expired');
});

test('a sign-in redirect still reads a notice set under a paragraph break', () => {
  // CodeRabbit on #9675: the guard before the sign-in verdict read the text with
  // its paragraph breaks kept, so joining them left two spaces and a notice set
  // under a break missed. The page then read as a sign-in wall, not a closure.
  const wall = (body) => classifyLiveness({
    status: 200,
    requestedUrl: 'https://boards.example.com/acme/jobs/1234567',
    finalUrl: 'https://boards.example.com/acme/portal',
    bodyText: body,
    applyControls: ['Apply now'],
    now: NOW,
  }).result;
  assert.equal(wall('Please sign in to continue.\nJob\n\nnot found.'), 'expired');
  assert.equal(wall('Please sign in to continue.\nCette offre\n\na expiré.'), 'expired');
  assert.equal(wall('Please sign in to continue.\nThis posting has expired.'), 'expired');
  // The bare notice the same PR adds is read here too, not only the sentence.
  assert.equal(wall('Please sign in to continue.\nPosting no longer available.'), 'expired');
  assert.equal(wall('Please sign in to continue.\nThis posting is no longer available.'), 'expired');
  // A sign-in page that states no closure is still a sign-in page.
  assert.equal(wall('Please sign in to continue.\nSign in to view your saved jobs.'), 'uncertain');
});
