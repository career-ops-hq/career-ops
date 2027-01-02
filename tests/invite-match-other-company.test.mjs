// An email about an application at one company can mention another one: "Your
// application to Initech. We know your interview with Coca-Cola is still open."
// invite-match read Coca-Cola as the sender, and --apply changed its row.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeInvite, selectApplyTarget } from '../invite-match.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const REJECTED = 'Unfortunately, we have decided not to move forward.';
const INVITED = 'We would like to invite you to schedule your interview.';
const row = (company = 'Coca-Cola', role = 'Program Manager', num = 1) => ({ num, company, role, status: 'Applied', notes: '', date: '2026-12-01' });

const MENTIONED = 'We know your interview with Coca-Cola is still open.';
for (const [opening, name] of [
  ['Your application to Initech.', 'Initech'],
  ['Your application to the New York Times.', 'New York Times'],
  ['Your application to adidas Group.', 'adidas Group'],
  ['Your application to 3M.', '3M'],
  ['Thank you for applying to Home Depot.', 'Home Depot'],
  ['Thank you for applying to\nHome Depot.', 'Home Depot'],
  ['Thank you for your interest in the role. Your application to Initech is complete.', 'Initech'],
  ['Thank you for your interest in joining Initech.', 'Initech'],
  ['You applied for Data Engineer at the New York Times on December 3.', 'New York Times'],
  ['We have an update on the Data Engineer role at Initech.', 'Initech'],
  ['Subject: Your application to Initech\nYou told us about interviewing at Coca-Cola.', 'Initech'],
  ['Your application to Home\u00a0Depot.', 'Home Depot'],
  ['Thank you for applying to\r\nHome Depot.', 'Home Depot'],
  ['Thank you for your interest in working for Initech.', 'Initech'],
  ['Your application to Initech\nProgram Manager\n\n', 'Initech'],
  ['Your application to Initech\r\nData Engineer\r\nAtlanta, GA\r\n\r\n', 'Initech'],
  ['Thank you for applying for Software Engineer, Payments at Initech.', 'Initech'],
  ['Thank you for applying for Program Manager (Supply Chain) at Initech.', 'Initech'],
  ['Your application for Program Manager with Initech was reviewed.', 'Initech'],
  ['Your application was submitted to Initech.', 'Initech'],
  ['You applied with Initech.', 'Initech'],
  ['Thank you for your recent interview for the role at Initech.', 'Initech'],
  ['Following our last discussion about the position at Initech.', 'Initech'],
  ['Your application with Initech is complete.', 'Initech'],
  ['We have an update on the opportunity at Initech.', 'Initech'],
  ['Thank you for applying to Initech and for telling us about your interview with Coca-Cola.', 'Initech'],
  ['Thank you for applying to Initech, and good luck with your interview with Coca-Cola.', 'Initech'],
  ['Thank you for applying to Initech despite interviewing at Coca-Cola.', 'Initech'],
  ['Your application to US Bank.', 'US Bank'],
  ['Your application to Any.do.', 'Any.do'],
  ['Your application to the Washington Post.', 'Washington Post'],
  ['Your application to Initech.\nCompany-wide budget changes mean we cannot hire for this role before the summer of next year.\n', 'Initech'],
  ['Subject: An update on your recent application to Initech\nProgram Manager\n\n', 'Initech'],
  ['Your application to join Initech alongside your other plans.', 'Initech'],
  ['Your application to Bank of England.', 'Bank of England'],
  ['Your application to **Initech**.', 'Initech'],
  ['Your application to "Initech".', 'Initech'],
  ['Your application to _Initech_.', 'Initech'],
  ['Thank you for applying to <b>Initech</b>.', 'Initech'],
  ['> Thank you for applying to\n> Initech.', 'Initech'],
  ['Thank you for applying to Initech\u2019s Data Engineer role.', 'Initech'],
  ['Your application to Coca-Cola Bottling Partners.', 'Coca-Cola Bottling Partners'],
]) {
  for (const decision of [REJECTED, INVITED]) {
    for (const text of [`${opening} ${MENTIONED} ${decision}`, `${MENTIONED}\n${opening} ${decision}`]) {
      test(`asks first: ${JSON.stringify(text)}`, () => {
        const result = analyzeInvite(text, [row()]);
        assert.equal(result.candidates[0]?.appNumber, 1, 'the application is still shown');
        assert.equal(result.otherCompany, name);
        assert.equal(result.needsConfirmation, true);
        const refused = selectApplyTarget(result, null);
        assert.equal(refused.target, undefined);
        assert.equal(refused.code, 2);
        assert.ok(refused.error.includes(`it also names "${name}"`), refused.error);
        assert.equal(selectApplyTarget(result, 1).target?.appNumber, 1);
        if (result.clarificationDraft) assert.ok(!/Coca-Cola|Program Manager/.test(result.clarificationDraft.body), 'the draft names no company or role');
      });
    }
  }
}

for (const [text, company = 'Coca-Cola', role = 'Program Manager'] of [
  ['Thank you for applying to Coca-Cola.'],
  ['Thank you for interviewing with Coca-Cola. Please apply to other roles that interest you.'],
  ['Thank you for interviewing with Coca-Cola for the Program Manager role. Your application with us stays on file.'],
  ['Thank you for interviewing with Coca-Cola. We value your interest in the\nProgram Manager role at Coca-Cola.'],
  ['Thank you for interviewing with Coca-Cola. We value your interest in the Data\nEngineer role.'],
  ['Thank you for your interest in Coca-Cola. We reviewed your application for Data Engineer II.'],
  ['Subject: Update on your application for Program Manager\n\nThank you for your interest in Coca-Cola.'],
  ['Thank you for interviewing with Coca-Cola. We appreciate your interest in our Summer 2027 Internship Program.'],
  ['Thank you for interviewing with Coca-Cola. We have no other position at this time.'],
  ['Thank you for interviewing with Coca-Cola. We reviewed your application for Chief of Staff.', 'Coca-Cola', 'Chief of Staff'],
  ['Thank you for your interest in the New York Times.', 'The New York Times'],
  ['Your interview with Coca-Cola for the Data Engineer role at 10am on January 12 went well.'],
  ['Thank you for interviewing with Coca-Cola. The position at our Berlin office is now filled. Feel free to apply to our Talent Pool.'],
  ['Thank you for interviewing with Coca-Cola. We reviewed your application for JR12345 Product Owner.'],
  ['Thank you for interviewing with Coca-Cola. You applied for the Senior Data Engineer position with us.'],
  ['Thank you for interviewing with Coca-Cola. Your current role at Initech is impressive.'],
  ['Thank you for applying to Coca-Cola. Your interest in Product Management impressed us.'],
  ['Thank you for interviewing with Coca-Cola. We hope you find a career with Coca-Cola or a role at Coca-Cola later, and your interest in AI is welcome.'],
  ['Thank you for interviewing with adidas Group. We value your interest in adidas Group.', 'adidas Group'],
  ['Thank you for interviewing with Acme Cloud Services. Your application to Acme was strong.', 'Acme Cloud Services'],
  ['Thank you for interviewing with Coca-Cola. We hope you will apply for another position at Coca-Cola in the future.'],
  ['Thank you for interviewing with Bank of America. We ask you to apply at Bank of America again in six months.', 'Bank of America'],
  ['Thank you for interviewing with Coca-Cola. We value your interest in the Senior Program Manager position in our Atlanta office.'],
  ['Thank you for interviewing with Coca-Cola. You will discuss the role with Sarah Lee, VP of Product.'],
  ['Thank you for interviewing with Coca-Cola. We talked about the role at 10AM PST and your most recent role at Initech.'],
  ['Thank you for interviewing with Coca-Cola. We value your interest in the Data platform team.'],
  ['Thank you for interviewing with Coca-Cola. You applied to Chief of Staff.', 'Coca-Cola', 'Chief of Staff'],
  ['Thank you for interviewing with Coca-Cola. See Coca-Cola Careers and your application to Coca-Cola Careers.'],
  ['Thank you for your recent interview for the role at Coca-Cola. Your interest in AI impressed us.'],
  ['Thank you for interviewing with Coca-Cola. Your current Senior Data Engineer role at Initech is impressive.'],
  ['Thank you for interviewing with Coca-Cola. Feel free to apply to Our Talent Community.'],
  ['Subject: Update about your interest in the Senior Data\n Platform Engineer role\n\nThank you for interviewing with Coca-Cola.'],
  ['Thank you for your application to Acme_Cloud.', 'Acme_Cloud'],
  ['Company: Coca-Cola\nWe value your interest in AI.'],
  ['Company: Acme Inc.\nThank you for your application to Acme.', 'Acme Inc.'],
]) {
  for (const decision of [REJECTED, INVITED]) {
    test(`saves as before: ${JSON.stringify(`${text} ${decision}`)}`, () => {
      const result = analyzeInvite(`${text} ${decision}`, [row(company, role)]);
      assert.ok(!('otherCompany' in result) && !('needsConfirmation' in result), JSON.stringify(result.otherCompany));
      assert.equal(selectApplyTarget(result, null).target?.appNumber, 1);
    });
  }
}

test('two applications at the mentioned company stay a choice, with the warning', () => {
  const result = analyzeInvite(`Your application to Initech. ${MENTIONED} ${REJECTED}`, [row(), row('Coca-Cola', 'Analyst', 2)]);
  const refused = selectApplyTarget(result, null);
  assert.equal(refused.code, 3);
  assert.equal(refused.candidates.length, 2);
  assert.match(refused.error, /it also names "Initech"/);
});

test('the warning about a refused call is kept', () => {
  const result = analyzeInvite(`Your application to Initech. ${MENTIONED} ${INVITED} We cannot set up a call.`, [row()]);
  assert.ok(result.refusedCall);
  assert.match(selectApplyTarget(result, null).error, /it also names "Initech".*We cannot set up a call\./);
});

test('a name with other characters than a plain name is not printed', () => {
  const result = analyzeInvite(`Your application to Initech\u001b[2J. ${MENTIONED} ${REJECTED}`, [row()]);
  const { error } = selectApplyTarget(result, null);
  assert.match(error, /may be about another company\./);
  assert.ok(!error.includes('\u001b'));
});

test('a mark inside the name of the other company stays', () => {
  for (const name of ['Initech_Labs', 'E*TRADE']) {
    assert.equal(analyzeInvite(`Your application to ${name}. ${MENTIONED} ${REJECTED}`, [row()]).otherCompany, name);
  }
});

// Growth, not a time limit: ten times the text may take ten times as long, not
// a hundred. A slow runner alone does not fail it.
test('a long email of application phrases is read in linear time', () => {
  const time = (unit, times) => {
    const started = performance.now();
    analyzeInvite(`Thank you for interviewing with Coca-Cola. ${unit.repeat(times)}`, [row()]);
    return performance.now() - started;
  };
  for (const unit of ['application to ', 'applying to A ', 'interest in\n', 'role at the ', 'x: interest in Acme at ', 'role at A ']) {
    time(unit, 500);
    const small = Math.max(time(unit, 500), 1);
    const large = time(unit, 5000);
    assert.ok(large < 1000 || large / small < 40,
      `"${unit.trim()}" scaled superlinearly: ${Math.round(small)} ms for 500, ${Math.round(large)} ms for 5,000`);
  }
});

test('--apply leaves the row alone until --id names it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'invite-other-company-'));
  try {
    const tracker = join(dir, 'applications.md');
    const before = '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|---|---|---|---|---|---|---|---|\n'
      + '| 1 | 2026-12-01 | Coca-Cola | Program Manager | 4.5/5 | Applied | ❌ |  |  |\n';
    writeFileSync(tracker, before);
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('CAREER_OPS')));
    const run = (...args) => spawnSync(process.execPath, [join(ROOT, 'invite-match.mjs'), '--apply', ...args], {
      input: `Your application to the New York Times. ${MENTIONED} ${REJECTED}`, encoding: 'utf-8', env: { ...env, CAREER_OPS_TRACKER: tracker },
    });
    const refused = run();
    assert.equal(refused.status, 2, refused.stderr);
    assert.match(refused.stderr, /found #1 Coca-Cola .*nothing was saved.*add --id 1 to set it to Rejected/);
    assert.equal(readFileSync(tracker, 'utf-8'), before);
    const confirmed = run('--id', '1');
    assert.equal(confirmed.status, 0, confirmed.stderr);
    assert.match(readFileSync(tracker, 'utf-8'), /\| Rejected \|/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
