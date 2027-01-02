// Delegated-authorship gate: a source-backed claim must not fail because an
// unrelated delegated-party statement shares generic words with it (#8457),
// while a claim to have personally built delegated work still blocks.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { delegatedAuthorshipClaims, verifyFacts } from '../verify-cv-facts.mjs';

// The fictional CV from #8457, verbatim.
const CONTRACTOR_BULLET = "- Member of the Management Board of the project companies; directly managed the Group's two housing projects (PLN 100m sales value): land purchase, permits, general contractor selection, marketing and sales.";
const ISSUE_CV = [
  '# Jane Example',
  '',
  '## Experience',
  '',
  '### Northwind Group S.A. — Wroclaw',
  '',
  '**Member of the Management Board**',
  '2015–2017',
  '',
  '- Co-authored 5 acquisitions, growing revenue from PLN 111.2m to PLN 200.0m in 2017, adding new sales niches and business competence',
  '- Co-authored the growth-by-acquisition strategy',
  "- Responsible for IT and the business management (ERP/CRM) system, which I implemented together with the Group's websites.",
  CONTRACTOR_BULLET,
  '',
  '## Skills',
  '',
  '- Leadership: M&A, P&L ownership',
  '',
].join('\n');
const ISSUE_CV_WITHOUT_CONTRACTOR = ISSUE_CV.replace(`${CONTRACTOR_BULLET}\n`, '');
const COMBINED_CLAIM = 'Co-authored the growth-by-acquisition strategy and 5 acquisitions that grew revenue from PLN 111.2m to PLN 200.0m by 2017, adding new sales niches and business competence.';
const REORDERED_CLAIM = "Implemented the business management (ERP/CRM) system together with the Group's websites.";
const ISSUE_HTML = `<!DOCTYPE html><html><body>
<h1>Jane Example</h1>
<h2>Experience</h2>
<h3>Northwind Group S.A. — Wroclaw</h3>
<p>Member of the Management Board · 2015–2017</p>
<ul>
<li>${COMBINED_CLAIM}</li>
<li>${REORDERED_CLAIM}</li>
</ul>
</body></html>`;

function sourceDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'cv-delegated-authorship-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const configPath = join(dir, 'cv-facts.json');
  writeFileSync(configPath, '{}');
  return {
    check(target, sourceText) {
      const source = join(dir, 'cv.md');
      writeFileSync(source, sourceText);
      return verifyFacts(target, { sourcePaths: [source], configPath });
    },
  };
}

const authorship = result => result.unsupportedFacts.filter(claim => claim.kind === 'authorship');

test('#8457: the issue CV passes with and without the unrelated contractor bullet', t => {
  const { check } = sourceDir(t);
  const withContractor = check(ISSUE_HTML, ISSUE_CV);
  const withoutContractor = check(ISSUE_HTML, ISSUE_CV_WITHOUT_CONTRACTOR);
  assert.deepEqual(authorship(withContractor), []);
  assert.equal(withContractor.verdict, withoutContractor.verdict);
  assert.notEqual(withContractor.verdict, 'block');
  assert.deepEqual(withContractor.unsupportedFacts, withoutContractor.unsupportedFacts);
});

test('#8457: an unrelated contractor statement is not delegation evidence for either claim', () => {
  for (const claim of [COMBINED_CLAIM, REORDERED_CLAIM]) {
    assert.deepEqual(delegatedAuthorshipClaims(claim, ISSUE_CV_WITHOUT_CONTRACTOR), []);
    assert.deepEqual(delegatedAuthorshipClaims(claim, ISSUE_CV), [], claim);
  }
});

test('#8457: the contractor bullet still blocks a claim to have built the housing projects', t => {
  const { check } = sourceDir(t);
  const source = ISSUE_CV.replace(
    CONTRACTOR_BULLET,
    "- Directly managed the general contractor that built the Group's two housing projects (PLN 100m sales value).",
  );
  const result = check("Built the Group's two housing projects (PLN 100m sales value).", source);
  assert.equal(result.verdict, 'block');
  assert.ok(authorship(result).some(claim => claim.value.includes('housing projects')), JSON.stringify(result));
});

test('co-authorship is read as co-authorship, not sole authorship', t => {
  const { check } = sourceDir(t);
  const source = [
    '- Co-authored the pricing strategy for the retail division.',
    '- Hired consultants who authored the pricing strategy research for the retail division.',
  ].join('\n');
  assert.deepEqual(authorship(check('Co-authored the pricing strategy for the retail division.', source)), []);

  // Joint authorship in the source does not support a sole-authorship claim.
  const sole = check('Authored the pricing strategy for the retail division.', source);
  assert.equal(sole.verdict, 'block');
  assert.deepEqual(authorship(sole).map(claim => claim.value), ['authored pricing strategy for the retail division']);

  // A flagged joint claim is reported with the verb the CV used.
  const delegatedOnly = 'Managed consultants who wrote the pricing strategy for the retail division.';
  const joint = delegatedAuthorshipClaims('Co-authored the pricing strategy for the retail division.', delegatedOnly);
  assert.deepEqual(joint.map(claim => claim.value), ['co-authored pricing strategy for the retail division']);
});

test('a hyphenated prefix other than co- keeps the execution verb', () => {
  const source = 'Managed contractors who built the kiosk integration layer.';
  assert.equal(delegatedAuthorshipClaims('Re-implemented the kiosk integration layer.', source).length, 1);
});

test('a reordered source statement backs the direct claim', t => {
  const { check } = sourceDir(t);
  const source = [
    '- Owned the kiosk integration layer, which I built with Node.js.',
    '- Managed contractors who built the kiosk analytics layer.',
  ].join('\n');
  assert.deepEqual(authorship(check('Built the kiosk integration layer with Node.js.', source)), []);
  const delegated = check('Built the kiosk analytics layer.', source);
  assert.equal(delegated.verdict, 'block');
  assert.ok(authorship(delegated).length, JSON.stringify(delegated));
});

test('a reordered generated statement is still checked for delegated work', () => {
  const source = '- Teammates built the kiosk integration layer.';
  const claims = delegatedAuthorshipClaims('Owned the kiosk integration layer, which I built.', source);
  assert.equal(claims.length, 1, JSON.stringify(claims));
});

test('a claim combining two source statements backs both halves', t => {
  const { check } = sourceDir(t);
  const source = [
    '- Built the kiosk login screen.',
    '- Built the kiosk payment flow.',
    '- Managed contractors who built the kiosk hardware enclosure and payment terminal mounts.',
  ].join('\n');
  assert.deepEqual(authorship(check('Built the kiosk login screen and payment flow.', source)), []);
  const delegated = check('Built the kiosk hardware enclosure.', source);
  assert.equal(delegated.verdict, 'block');
  assert.ok(authorship(delegated).length, JSON.stringify(delegated));
});

test('related work items that share generic words stay apart', t => {
  const { check } = sourceDir(t);
  const source = [
    "- Built the Group's sales dashboard.",
    "- Managed contractors who built the Group's sales website.",
  ].join('\n');
  assert.deepEqual(authorship(check("Built the Group's sales dashboard.", source)), []);
  const delegated = check("Built the Group's sales website.", source);
  assert.equal(delegated.verdict, 'block');
  assert.ok(authorship(delegated).some(claim => claim.value.includes('website')), JSON.stringify(delegated));
});

test('separate direct predicates cannot each supply part of delegated work', () => {
  const source = [
    '- Built the payments dashboard.',
    '- Built the billing API.',
    '- Hired contractors who built the payments API.',
  ].join('\n');
  assert.equal(delegatedAuthorshipClaims('Built the payments API.', source).length, 1);

  // Each predicate shares a phrase with the claim, and together they name
  // every word of the teammates' work item. Neither names it alone.
  const phrases = [
    '- Built the kiosk integration tests.',
    '- Built the integration layer for the web app.',
    '- Teammates built the kiosk integration layer.',
  ].join('\n');
  assert.equal(delegatedAuthorshipClaims('Built the kiosk integration layer.', phrases).length, 1);
});

test('a direct predicate about another artifact does not explain the shared words', () => {
  // The direct bullet shares "retail division" with the claim and holds
  // "payments" and "API", but in the names of other artifacts.
  const source = [
    '- Built the billing API and payments dashboard for the retail division.',
    '- Teammates built the payments API for the retail division.',
  ].join('\n');
  for (const claim of [
    'Built the payments API for the retail division.',
    'Built the API for payments in the retail division.',
  ]) {
    assert.equal(delegatedAuthorshipClaims(claim, source).length, 1, claim);
  }
  assert.deepEqual(delegatedAuthorshipClaims('Built the payments dashboard for the retail division.', source), []);

  // Dropping "and" or a comma does not join two list items into one phrase.
  const listed = [
    '- Built the billing API, payments dashboard and admin tools.',
    '- Teammates built the API payments bridge.',
  ].join('\n');
  assert.equal(delegatedAuthorshipClaims('Built the API payments bridge.', listed).length, 1);
});

test('two listed items of one bullet do not join into a third', () => {
  const source = [
    '- Built the customer data warehouse and inventory management system.',
    '- Teammates built the warehouse inventory management system.',
  ].join('\n');
  // Dropping "and" leaves "... warehouse inventory management system" in a row.
  assert.equal(delegatedAuthorshipClaims('Built the warehouse inventory management system.', source).length, 1);
  for (const claim of [
    'Built the customer data warehouse and inventory management system.',
    'Built the inventory management system and customer data warehouse.',
    'Built the inventory management system.',
  ]) {
    assert.deepEqual(delegatedAuthorshipClaims(claim, source), [], claim);
  }
});

test('a one-word list item backs a reordered claim only as the whole item', () => {
  const contractors = '- Managed contractors who built SSO and RBAC training materials.';
  const source = `- Implemented SSO and RBAC.\n${contractors}`;
  assert.deepEqual(delegatedAuthorshipClaims('Implemented RBAC and SSO.', source), []);
  assert.equal(delegatedAuthorshipClaims('Built the SSO and RBAC training materials.', source).length, 1);

  // "SSO" inside the name of another artifact states nothing about SSO itself.
  const named = `- Built the SSO dashboard and RBAC.\n${contractors}`;
  assert.equal(delegatedAuthorshipClaims('Implemented RBAC and SSO.', named).length, 1);
});

test('a combined claim cannot pull in a delegated work item', () => {
  const source = [
    '- Built the kiosk login screen.',
    '- Built the kiosk payment flow.',
    '- Managed contractors who built the kiosk payment terminal.',
  ].join('\n');
  assert.deepEqual(delegatedAuthorshipClaims('Built the kiosk login screen and payment flow.', source), []);
  assert.equal(delegatedAuthorshipClaims('Built the kiosk login screen and payment terminal.', source).length, 1);
});

test('teammate attribution still blocks a direct claim beside the issue CV', t => {
  const { check } = sourceDir(t);
  const source = `${ISSUE_CV}\n- Teammates implemented the Group's customer portal.\n`;
  const result = check("Implemented the Group's customer portal.", source);
  assert.equal(result.verdict, 'block');
  assert.ok(authorship(result).some(claim => claim.value.includes('customer portal')), JSON.stringify(result));
  assert.deepEqual(authorship(check(ISSUE_HTML, source)), []);
});

test('a perfect tense auxiliary keeps the team as the author in either document', t => {
  const { check } = sourceDir(t);
  const personal = 'Built the payments dashboard.';
  const team = 'Our team built the payments dashboard.';
  for (const subject of ['Our team has', 'My teammates have', 'Our engineering team had also', 'Our team also has']) {
    const shared = `${subject} built the payments dashboard.`;
    const escalated = check(personal, shared);
    assert.equal(escalated.verdict, 'block', shared);
    assert.equal(authorship(escalated).length, 1, shared);
    assert.deepEqual(authorship(check(shared, team)), [], shared);
  }
  assert.deepEqual(authorship(check(personal, 'I have built the payments dashboard.')), []);
});

test('a team statement can still name the candidate’s own work', t => {
  const { check } = sourceDir(t);
  const mixed = 'Our team has built the dashboard, using the payments API, which I implemented.';
  assert.equal(check('Implemented the payments API.', mixed).verdict, 'pass');
  const team = 'Our team has built the payments dashboard, using the billing API, which I implemented.';
  for (const source of [team, team.replace(', using', ' using'), team.replace(', using', ' and')]) {
    assert.equal(check('Built the payments dashboard.', source).verdict, 'block', source);
    assert.equal(check('Implemented the billing API.', source).verdict, 'pass', source);
  }
});

test('a team prefix cannot hide a new personal claim in a relative clause', t => {
  const { check } = sourceDir(t);
  const source = 'Our team built the payments dashboard.';
  const target = 'Our team has built the payments dashboard, which I developed.';
  assert.equal(check(target, source).verdict, 'block');
  assert.equal(check(target.replace('which I', 'which we'), source).verdict, 'pass');
  assert.equal(check(target, 'I developed the payments dashboard.').verdict, 'pass');
});

test('a coordinated verb inherits the personal or team subject', t => {
  const { check } = sourceDir(t);
  const target = 'Implemented the billing API.';
  const source = 'Our team built the platform, which I developed and implemented the billing API.';
  assert.equal(check(target, source).verdict, 'pass');
  assert.equal(check(target, source.replace('which I', 'which we')).verdict, 'block');
  assert.equal(check(target, 'Our team built the platform and implemented the billing API.').verdict, 'block');
  assert.equal(check(source, 'Our team implemented the billing API.').verdict, 'block');
});

test('using a team artifact is not evidence of building it', t => {
  const { check } = sourceDir(t);
  for (const connector of ['using', 'with', 'via']) {
    const source = 'Our team built the billing API.\n'
      + `Our team built the payments dashboard, which I implemented ${connector} the billing API.`;
    assert.equal(check('Built the billing API.', source).verdict, 'block', connector);
    assert.equal(check('Implemented the payments dashboard.', source).verdict, 'pass', connector);
  }
});

test('an explicit subject ends the earlier personal claim', t => {
  const { check } = sourceDir(t);
  const target = 'Implemented the billing API.';
  const source = 'Our team built the payments platform, which I developed while we tested and implemented the billing API.';
  assert.equal(check(target, source).verdict, 'block');
  assert.equal(check(target, source.replace('while we', 'while I')).verdict, 'pass');
  assert.equal(check('Developed the payments platform.', source).verdict, 'pass');
  assert.equal(check(target, source.replace('we tested and ', 'we ')).verdict, 'block');
});

test('a tool can identify a one-word team deliverable without becoming authored work', t => {
  const { check } = sourceDir(t);
  for (const link of ['with', 'using', 'via']) {
    const claim = `Built dashboards ${link} Tableau.`;
    const team = `Our team built dashboards ${link} Tableau.`;
    assert.equal(check(claim, team).verdict, 'block', link);
    assert.equal(check(claim, team + '\nI built dashboards with Tableau.').verdict, 'pass', link);
    assert.deepEqual(delegatedAuthorshipClaims(claim, `Our team built reports ${link} Tableau.`), []);
    assert.deepEqual(delegatedAuthorshipClaims(claim, 'Our team built dashboards without Tableau.'), []);
    assert.equal(delegatedAuthorshipClaims(claim, team + '\nI built dashboards with Power BI.').length, 1);
  }
});

test('a relative clause can supply the work item before the tool', t => {
  const { check } = sourceDir(t);
  const claim = 'Built dashboards with Tableau.';
  const team = 'Our team built dashboards with Tableau.\n';
  assert.equal(check(claim, team + 'I maintained dashboards, which I built with Tableau.').verdict, 'pass');
  assert.equal(check(claim, team + 'I maintained dashboards, which we built with Tableau.').verdict, 'block');
  assert.equal(check(claim, team + 'I maintained reports, which I built with Tableau.').verdict, 'block');
  assert.equal(check(claim, team + 'I maintained dashboards with Tableau, which I built.').verdict, 'block');
});

test('an article before a tool does not change who built the work item', t => {
  const { check } = sourceDir(t);
  const claim = 'Built dashboards with Tableau.';
  const team = 'Our team built dashboards with Tableau.\n';
  assert.equal(check(claim, team + 'I built dashboards with the Tableau tool.').verdict, 'pass');
  assert.equal(check(claim, team + 'I built dashboards using the Power BI tool.').verdict, 'block');
  assert.equal(check(claim, 'Our team built dashboards via the Tableau tool.').verdict, 'block');
});

test('keeping a tool in the rewrite preserves the work done with it', t => {
  const { check } = sourceDir(t);
  for (const tool of ['using', 'with', 'via', 'without']) {
    const source = `Our team has built the payments dashboard, which I implemented ${tool} the billing API.`;
    assert.equal(check(`Implemented the payments dashboard ${tool} the billing API.`, source).verdict, 'pass', tool);
    assert.equal(check('Built the billing API.', source).verdict, 'block', tool);
  }
});

test('excluding a tool cannot supply a claim to have built it', t => {
  const { check } = sourceDir(t);
  const source = 'Our team built the dashboard, which I built without the billing API.';
  assert.equal(check('Built the billing API.', source).verdict, 'block');
});

test('contractions preserve the author of a relative clause', t => {
  const { check } = sourceDir(t);
  const claim = 'Implemented the payments API.';
  for (const ending of ["'ve", '’ve', ' have']) {
    const source = 'Our team has built the dashboard, using the payments API, which I' + ending + ' implemented.';
    assert.equal(check(claim, source).verdict, 'pass', source);
    assert.equal(check(claim, source.replace('which I', 'which we')).verdict, 'block', source);
  }
});

test('a relative clause can name the author of an excluded tool', t => {
  const { check } = sourceDir(t);
  const source = 'Our team built the payments dashboard without the billing API, which I implemented.';
  assert.equal(check('Built the payments dashboard.', source).verdict, 'block');
  assert.equal(check('Implemented the billing API.', source).verdict, 'pass');
});

test('along with and together with can list two authored artifacts', t => {
  const { check } = sourceDir(t);
  for (const connector of ['along with', 'together with', 'with']) {
    const source = 'Our team built the payments dashboard.\nI built the billing API '
      + connector + ' the payments dashboard.';
    assert.equal(check('Built the billing API and payments dashboard.', source).verdict,
      connector === 'with' ? 'block' : 'pass', connector);
  }
});

test('a tool needs its own authorship evidence after a personal predicate', t => {
  const { check } = sourceDir(t);
  for (const connector of ['using', 'via', 'with', 'without']) {
    const source = 'Our team built the billing API.\nI built the dashboard ' + connector + ' the billing API';
    const claim = 'Implemented the billing API.';
    assert.equal(check(claim, source + ', which I implemented.').verdict, 'pass', connector);
    assert.equal(check(claim, source + ', which we implemented.').verdict, 'block', connector);
    assert.equal(check(claim, source + '.').verdict, 'block', connector);
  }
});

test('a tool clause keeps the stated author across coordinated verbs', t => {
  const { check } = sourceDir(t);
  const source = 'Our team built the billing service.\n'
    + 'I built the dashboard using an API, which we developed and implemented the billing service with.';
  const claim = 'Implemented the billing service.';
  assert.equal(check(claim, source).verdict, 'block');
  assert.equal(check(claim, source.replace('which we', 'which I')).verdict, 'pass');
});

test('adverb position around a perfect auxiliary does not change authorship', t => {
  const { check } = sourceDir(t);
  const claim = 'Implemented the billing API.';
  for (const phrase of ['also have', 'have also', 'already had', 'had already']) {
    const source = 'Our team built the dashboard using the billing API, which I ' + phrase + ' implemented.';
    assert.equal(check(claim, source).verdict, 'pass', phrase);
    assert.equal(check(claim, source.replace('which I', 'which we')).verdict, 'block', phrase);
  }
});

test('a contracted subject starts its own claim after a shared clause', t => {
  const { check } = sourceDir(t);
  const team = 'Our team built the billing service.';
  const claim = 'Implemented the billing service.';
  for (const subject of ["I've", 'I’ve', 'I have', "I'd", 'I’d', 'I had']) {
    const mixed = 'Owned an API, which we built, and ' + subject + ' implemented the billing service.';
    assert.equal(check(mixed, team).verdict, 'block', subject);
    assert.equal(check(claim, team + '\n' + mixed).verdict, 'pass', subject);
    assert.equal(check(claim, team + '\n' + mixed.replace('and I', 'and we')).verdict, 'block', subject);
  }
});

test('a conditional clause is not evidence of completed work', t => {
  const { check } = sourceDir(t);
  const claim = 'Implemented the billing API.';
  const source = 'Our team built the dashboard using the billing API, which ';
  for (const subject of ["I'd have", 'I’d have', 'I’d also have', 'I would have']) {
    const direct = 'Our team built the billing API, and ' + subject + ' implemented the billing API if assigned.';
    assert.equal(check(claim, direct).verdict, 'block', subject);
    assert.equal(check(claim, source + subject + ' implemented if I had been assigned to it.').verdict, 'block', subject);
  }
  for (const subject of ["I'd", 'I’d already', "I've", 'I also have']) {
    assert.equal(check(claim, source + subject + ' implemented.').verdict, 'pass', subject);
  }
});

test('a contrast ends a hypothetical without changing the author', t => {
  const { check } = sourceDir(t);
  const team = 'Our team built the billing API.';
  const claim = 'Implemented the billing API.';
  for (const subject of ['I would have', 'I’d have']) {
    const start = subject + ' built the dashboard if asked, but ';
    for (const pronoun of ['', 'I ']) {
      const contrast = start + pronoun + 'implemented the billing API instead.';
      assert.equal(check(claim, team + '\n' + contrast).verdict, 'pass', contrast);
      assert.equal(check(contrast, team).verdict, 'block', contrast);
    }
    const shared = subject + ' built the dashboard and implemented the billing API if asked.';
    assert.equal(check(claim, team + '\n' + shared).verdict, 'block', shared);
  }
  const plural = 'We would have built the dashboard, but implemented the billing API instead.';
  assert.equal(check(claim, team + '\n' + plural).verdict, 'block');
});

test('a contrast can state completed work with a modifier or retain a condition', t => {
  const { check } = sourceDir(t);
  const claim = 'Implemented the billing API.';
  const team = 'Our team built the billing API.';
  for (const start of ['I would have built the dashboard if asked', 'Our team built the platform, which I’d have developed']) {
    for (const modifier of ['', 'actually ']) {
      const work = start + ', but ' + modifier + 'implemented the billing API';
      assert.equal(check(claim, team + '\n' + work + ' instead.').verdict, 'pass', work);
      assert.equal(check(work + ' instead.', team).verdict, 'block', work);
      for (const condition of [' only if assigned', ' if asked']) {
        assert.equal(check(claim, team + '\n' + work + condition + '.').verdict, 'block', work + condition);
      }
    }
  }
});

test('a condition on an artifact does not qualify the work that created it', t => {
  const { check } = sourceDir(t);
  const team = 'Our team built the billing API.';
  const claim = 'Implemented the billing API.';
  for (const detail of [
    ', which notifies users only if required', ' that notifies users if asked',
    ', which can notify users only if required', ' that notified users if asked',
    ', which automatically notifies users only if required', ' that can notify users if asked',
  ]) {
    const personal = 'I implemented the billing API' + detail + '.';
    assert.equal(check(claim, team + ' ' + personal).verdict, 'pass', personal);
    assert.equal(check(personal, team).verdict, 'block', personal);
  }
  const mixed = 'Our team built the platform, which I developed only if assigned while we tested and implemented the billing API.';
  assert.equal(check(claim, team + '\n' + mixed).verdict, 'block');
});

test('a demonstrative before the artifact keeps the condition on the work', t => {
  const { check } = sourceDir(t);
  for (const item of ['billing API', 'payments dashboard']) {
    const claim = 'Developed the ' + item + '.';
    const source = 'Our team built the platform, which I developed into that ' + item;
    assert.equal(check(claim, source + ' only if assigned.').verdict, 'block', source);
    assert.equal(check(claim, source + '.').verdict, 'pass', source);
  }
});
