/**
 * tests/invite-match-negated-invite.test.mjs — an invite phrase that the email
 * negates ("we have decided not to invite you to interview") or puts off to some
 * future role ("we may invite you to interview in the future") is not an invite.
 * Read as a strong invite, a rejection let `invite-match.mjs --apply` move the
 * row to Interview.
 *
 * Run: node test-all.mjs --only invite-match-negated-invite
 */

import { mkdtempSync, writeFileSync, readFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { tmpdir } from 'os';
import { execFileSync } from 'child_process';
import { classifyEmail } from '../invite-match.mjs';
import { pass, fail, rmSync } from './helpers.mjs';

console.log('\ninvite-match.mjs — negated and future invite phrases');

const SCRIPT_PATH = join(dirname(fileURLToPath(import.meta.url)), '..', 'invite-match.mjs');

function expectClass(label, text, expected) {
  const { classification } = classifyEmail(text);
  if (classification === expected) pass(label);
  else fail(`${label}: expected ${expected}, got ${classification} for ${JSON.stringify(text)}`);
}

// A negation before the phrase, with only the words a refusal puts between them.
for (const text of [
  'We regret to inform you that we have decided not to invite you to interview for this role.',
  'We are unable to invite you to interview at this time.',
  'Unfortunately we will not be able to schedule your interview.',
  "We won't be able to schedule your interview for this position.",
  'We are not in a position to invite you to interview.',
  'We are no longer able to invite you to a phone screen.',
  'We will never invite you to interview again.',
  'We have decided not to invite you to interview with the team.',
  'We are not able at this time to invite you to interview.',
  'Unfortunately we cannot at this stage invite you to interview.',
  'You have not been selected to interview with the hiring manager.',
  'There will be no invitation to interview.',
  'We will not be extending an invitation to interview.',
  'We do not plan to invite you to interview.',
  'We will not, at this time, invite you to interview.',
  'We have decided not to invite you to\ninterview for this role.',
  'We will not proceed to invite you to interview.',
  'We would have liked to invite you to interview, but the role was filled.',
  "We'd hoped to invite you to interview later in the year.",
]) expectClass(`negated invite is not an invite: ${text}`, text, 'unknown');

// An invite deferred to a future role.
for (const text of [
  'The position has been filled. We may invite you to interview in the future.',
  'We will keep your details on file and may invite you to interview for future openings.',
  'We would like to invite you to interview for future opportunities that match your profile.',
  'In the future, we may invite you to interview.',
  'Should a future opening arise, we may invite you to interview.',
  'We may invite you to interview, should a future opening arise.',
  'We may invite you to interview, in the future, for other roles.',
  'We may invite you to interview should a suitable role open up.',
  'Should another position become available, we would like to invite you to interview.',
]) expectClass(`future-role invite is not an invite: ${text}`, text, 'unknown');

// Real invites keep their classification: a negation that does not govern the
// phrase, one after it, or one in another clause.
for (const [text, strength] of [
  ["Don't forget to schedule your interview using the link below.", 'strong'],
  ['If you have not yet, please schedule your interview here.', 'strong'],
  ['We would like to invite you to interview. We cannot wait to meet you.', 'strong'],
  ['We will not be able to meet on Monday, so please schedule your interview for Tuesday.', 'strong'],
  ['We decided not to invite you to interview for the PM role, but we invite you to interview for the CSM role.', 'strong'],
  ['Looking forward to interviewing with you next Tuesday.', 'weak'],
  ['In the future, please schedule your interview via the portal.', 'strong'],
  ['We are excited to invite you to interview, and we will keep you in mind for future roles too.', 'strong'],
  ['If you are unable to schedule your interview online, call us.', 'strong'],
  ['If you cannot schedule your interview using the link, reply here.', 'strong'],
  ['In the future we may change this format; for now, please schedule your interview below.', 'strong'],
  ['In the future, recruiters might reach out directly. For now, schedule your interview using this link.', 'strong'],
  ['Your interview is scheduled for Tuesday, a chance to discuss future opportunities at Fabrikam.', 'strong'],
  ["I'd like to set up a time to chat about the role and future opportunities on the team.", 'weak'],
]) {
  const r = classifyEmail(text);
  if (r.classification === 'invite' && r.phraseStrength === strength) pass(`invite kept (${strength}): ${text}`);
  else fail(`invite kept (${strength}): ${text}: got ${r.classification}/${r.phraseStrength}`);
}

// End to end: --apply on the rejection must leave the Applied row alone.
{
  const dir = mkdtempSync(join(tmpdir(), 'co-invitematch-negated-'));
  const tracker = join(dir, 'applications.md');
  const row = '| 1 | 2026-06-01 | Fabrikam | Customer Success Manager | 4.2/5 | Applied | ❌ | — | — |';
  writeFileSync(tracker, [
    '# Applications Tracker', '',
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
    '|---|------|---------|------|-------|--------|-----|--------|-------|',
    row, '',
  ].join('\n'));
  const email = [
    'From: Fabrikam Talent <talent@fabrikam.example>',
    'Subject: Your application to Fabrikam',
    '',
    'Thank you for applying for the Customer Success Manager role at Fabrikam. We regret to inform you that we have decided not to invite you to interview for this role.',
  ].join('\n');
  let status = 0;
  try {
    execFileSync(process.execPath, [SCRIPT_PATH, '--apply'], {
      encoding: 'utf-8',
      cwd: dirname(SCRIPT_PATH),
      env: { ...process.env, CAREER_OPS_TRACKER: tracker, CAREER_OPS_FOLLOWUPS: '' },
      input: email,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch (err) {
    status = err.status;
  }
  const after = readFileSync(tracker, 'utf-8');
  if (status !== 0 && after.includes(row)) pass('CLI: --apply on a "decided not to invite you" email leaves the Applied row unchanged');
  else fail(`CLI: --apply on a "decided not to invite you" email changed the tracker (exit ${status}): ${after.split('\n').find((l) => l.startsWith('| 1 '))}`);
  rmSync(dir, { recursive: true, force: true });
}
