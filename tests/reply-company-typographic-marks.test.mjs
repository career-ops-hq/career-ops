// tests/reply-company-typographic-marks.test.mjs — a company is found whether an
// email writes it with the characters on the keyboard or with the typographic
// ones a mail program puts in their place: a curly apostrophe, a no-break
// hyphen, a no-break space.

import { mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { spawnSync } from 'child_process';
import { checkCompanyMatch, matchCandidates } from '../reply-matcher.mjs';
import { analyzeInvite, selectApplyTarget } from '../invite-match.mjs';
import { pass, fail, rmSync, NODE, ROOT } from './helpers.mjs';

console.log('\nreply and invite matching — typographic marks in a company name');

const visible = (s) => s.replace(/[\u00a0\u2010-\u2019\u202f]/g, (c) => `<U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}>`);
function check(ok, label) {
  if (ok) pass(visible(label));
  else fail(visible(label));
}

const row = (num, company, role = 'Program Manager') => ({
  num, date: '2026-12-01', company, role, score: '4.2/5', status: 'Applied', pdf: '', report: '', notes: '',
});
const reply = (body) => ({ from: 'talent@mail.example', subject: 'Your application', body_snippet: body });

// --- The reply matcher: each mark, in the email and in the tracker ---

const SPELLINGS = [
  ["Lowe's", 'Lowe\u2019s'],
  ["Lowe's", 'Lowe\u2018s'],
  ['Coca-Cola', 'Coca\u2011Cola'],
  ['Coca-Cola', 'Coca\u2010Cola'],
  ['Home Depot', 'Home\u00a0Depot'],
  ['Home Depot', 'Home\u202fDepot'],
  ['A-B', 'A\u2011B'],
  ['A B', 'A\u00a0B'],
];
for (const [plain, typographic] of SPELLINGS) {
  for (const [inEmail, inTracker] of [[typographic, plain], [plain, typographic], [typographic, typographic]]) {
    const [match] = matchCandidates(
      [reply(`Thank you for applying to ${inEmail}. We have decided not to move forward.`)],
      [row(1, inTracker), row(2, 'Globex')],
    );
    check(match.application_num === 1 && match.signals.includes('company-name'),
      `reply: "${inEmail}" in the email finds the row "${inTracker}"`);
  }
}

// --- Two companies stay two companies ---

const DIFFERENT = [
  ['Thank you for applying to Coca Cola.', 'Coca-Cola'],
  ['Thank you for applying to Coca\u00a0Cola.', 'Coca-Cola'],
  ['Thank you for applying to Coca\u2011Cola.', 'Coca Cola'],
  ['Thank you for applying to Lowes.', 'Lowe\u2019s'],
  ['Thank you for applying to Lowe\u2019s.', 'Lowes'],
  ['Thank you for applying to Lowe\u2019sen.', "Lowe's"],
  // An en dash separates two names.
  ['Our clients are Acme\u2013Globex.', 'Acme-Globex'],
];
for (const [text, company] of DIFFERENT) {
  check(!checkCompanyMatch(text, company), `reply: "${text}" does not name "${company}"`);
}
check(checkCompanyMatch('A message from Meta\u2019s team', 'Meta'), 'reply: a curly possessive still names the company');

// "Lowe" and "Lowe's" are both tracked. The email is about Lowe's, so it must not
// be tied to the row "Lowe" alone, as it was while only that row matched.
const [both] = matchCandidates(
  [reply('Thank you for applying to Lowe\u2019s. We have decided not to move forward.')],
  [row(1, 'Lowe', 'Data Analyst'), row(2, "Lowe's")],
);
check(both.application_num === null, 'reply: a mail about "Lowe\u2019s" is not tied to the row "Lowe"');

// Web addresses are left out of the search for "Acme" from "Acme Inc.", up to
// their end: a curly apostrophe in one does not cut it short.
check(!checkCompanyMatch('See https://news.example/today\u2019s-acme-story', 'Acme Inc.'), 'reply: a web address does not name "Acme Inc."');
check(checkCompanyMatch('Thank you for applying to Lowe\u2019s.', "Lowe's Inc."), 'reply: "Lowe\u2019s" names "Lowe\'s Inc."');

// --- The invite reader: a typographic mark inside the name ---

const PHRASES = [
  (name) => `Thank you for applying to ${name}. We would like to talk.`,
  (name) => `We would like to invite you to an interview with ${name} for the Program Manager role.`,
  // "the role" is read as a company here. It finds no application.
  (name) => `Thank you for your interest in the role. Your interview with ${name} is confirmed.`,
  (name) => `Regards, the ${name} recruiting team`,
];
for (const [plain, typographic] of SPELLINGS.filter(([name]) => name.length > 3)) {
  for (const phrase of PHRASES) {
    const { candidates } = analyzeInvite(phrase(typographic), [row(1, plain), row(2, 'Globex')]);
    check(candidates.length === 1 && candidates[0].appNumber === 1 && candidates[0].nameScore === 1,
      `invite: "${phrase(typographic)}" finds the row "${plain}"`);
  }
}

// These mails name Acme in their last sentence. Plain text would give "Acme's hiring team", "our team" or "related questions".
for (const start of [
  'We would like to invite you to an interview with Acme\u2019s hiring team.',
  'We would like to invite you to an interview with our\u00a0team.',
  'We would like to invite you to an interview with Acme\u00a0on Monday.',
  'We would like to invite you to an interview with Acme on May\u00a05.',
  'If you have any interview\u2011related questions, reply here.',
]) {
  const { signals, candidates } = analyzeInvite(`${start} Thank you for applying to Acme.`, [row(1, 'Acme'), row(2, 'Globex')]);
  check(signals.company === 'Acme' && candidates[0]?.nameScore === 1, `invite: "${start} ..." still finds Acme`);
}

// An application found only in plain characters is shown, and changed only with --id:
// the mail may be about another company and just mention this one.
const REJECTED = 'Unfortunately, we have decided not to move forward.';
const INVITED = 'We would like to invite you to schedule your interview.';
for (const about of [
  'Your application to the New York Times.',
  'Your application to 3M.',
  'Thank you for applying to Initech.',
  'Thank you for considering Initech.',
  'Your application to Initech has been carefully reviewed by our hiring team over the past two weeks.',
  'Thank you for your interest in the role.',
]) {
  for (const end of [REJECTED, INVITED]) {
    const text = `${about} We know your interview with Coca\u2011Cola is still open. ${end}`;
    const result = analyzeInvite(text, [row(1, 'Coca-Cola')]);
    check(result.candidates[0]?.appNumber === 1 && result.needsConfirmation === true, `invite: "${text}" shows the row "Coca-Cola"`);
    check(!selectApplyTarget(result, null).target, `invite: "${text}" changes nothing without --id`);
    check(selectApplyTarget(result, 1).target?.appNumber === 1, `invite: "${text}" changes the row with --id`);
  }
}
// The message says what would change, and what is weak about the match.
for (const [text, company, says, not] of [
  [`Your application to Coca\u2011Cola. ${INVITED}`, 'Coca-Cola', 'set it to Interview', 'only similar'],
  [`Your application to Coca\u2011Cola. ${REJECTED}`, 'Coca-Cola', 'set it to Rejected', 'Check that it really is'],
  [`Your application to Coca\u2011Cola. ${REJECTED}`, 'Coca-Cola Bottling Partners', 'only similar', 'Check that it really is'],
  ['Your interview with Coca\u2011Cola was a pleasure.', 'Coca-Cola', 'Check that it really is an invitation', 'only similar'],
]) {
  const { error } = selectApplyTarget(analyzeInvite(text, [row(1, company)]), null);
  check(error?.includes(says) && !error.includes(not), `invite: "${text}" with the row "${company}" says "${says}"`);
}
const twoFound = analyzeInvite(`Your application to Coca\u2011Cola. ${REJECTED}`, [row(1, 'Coca-Cola'), row(2, 'Coca-Cola', 'Data Analyst')]);
check(twoFound.candidates.length === 2 && selectApplyTarget(twoFound, null).code === 3, 'invite: two rows found in plain characters stay ambiguous');

// A mail that finds its application as written works as before, without a question,
// also when a special character stands somewhere else in it.
for (const text of [`Thank you for applying to Coca-Cola. ${REJECTED}`, `Thank you for applying to Coca-Cola.\u00a0${REJECTED}`]) {
  const result = analyzeInvite(text, [row(1, 'Coca-Cola')]);
  check(!('needsConfirmation' in result) && selectApplyTarget(result, null).target?.appNumber === 1, `invite: "${text}" needs no --id`);
}

// The second reading still ranks by requisition id, and still tells the company
// from the interviewer.
const twoRows = [row(1, 'Coca-Cola'), { ...row(2, 'Coca-Cola'), notes: 'JR12345' }];
const again = analyzeInvite('Your interview with Coca\u2011Cola is confirmed.\nReq ID: JR12345\nInterviewer: Coca\u2011Cola', twoRows);
check(again.candidates[0]?.appNumber === 2, 'invite: the requisition id picks the row');
check(again.signals.interviewer === null, 'invite: the company is not named as the interviewer');

// Nothing tracked: the company is still reported.
check(analyzeInvite('Your interview with Coca\u2011Cola is confirmed.', []).signals.company === 'Coca-Cola', 'invite: an untracked company is still named');
check(analyzeInvite('Thank you for applying to Acme. Next is an interview with our\u00a0team.', []).signals.company === 'Acme', 'invite: the name read from the text as written is kept');

// The rest of the mail is read in plain characters too. A no-break space inside the
// refusal must not turn it into an interview now that the company is found.
const refusal = analyzeInvite('Thank you for taking the time to schedule your interview with Coca\u2011Cola for the Program Manager role. After careful thought, we have decided not to\u00a0move forward.', [row(1, 'Coca-Cola')]);
check(refusal.candidates[0]?.appNumber === 1 && refusal.classification === 'rejection', 'invite: a refusal with a no-break space stays a refusal');

// An application the text as written finds is kept, and so is a one-word name in
// lower case. Plain text would give "our team" for both.
for (const [name, tracked, found] of [['the Home Depot', 'Home Depot', 1], ['adidas', 'Globex', 0]]) {
  const { signals, candidates } = analyzeInvite(`Your application to ${name}. We would like to invite you to an interview with our\u00a0team.`, [row(1, tracked)]);
  check(signals.company === name && candidates.length === found, `invite: "${name}" stays the company`);
}

// The options hold for the plain reading too.
check(analyzeInvite('Please schedule your interview with Coca\u2011Cola.', [row(1, 'Coca-Cola')], { clarificationDraft: false }).clarificationDraft === null,
  'invite: no clarification draft when it is switched off');

// The draft for the employer names only what the text as written says.
for (const [from, says] of [['Coca\u2011Cola', '[company]'], ['Initech', 'Initech']]) {
  const { clarificationDraft: draft } = analyzeInvite(`Thank you for applying to ${from}. We know your interview with Coca\u2011Cola is still open. ${INVITED}`, [row(1, 'Coca-Cola')], { readReport: () => '' });
  check(draft?.subject === `Questions ahead of the [role] interview at ${says}` && !/Coca-Cola|Program Manager/.test(draft.body), `invite: the draft for "${from}" names ${says} (${draft?.subject})`);
}

// --- The commands ---

const dir = mkdtempSync(join(tmpdir(), 'co-typographic-'));
const tracker = join(dir, 'applications.md');
const APPLIED = '| 1 | 2026-12-01 | Coca-Cola | Program Manager | 4.2/5 | Applied | - | - | |';
const run = (script, args, input) => spawnSync(NODE, [script, ...args], {
  cwd: ROOT, encoding: 'utf-8', input, env: { ...process.env, CAREER_OPS_TRACKER: tracker, CAREER_OPS_FOLLOWUPS: '' },
});
const INVITE_MATCH = join(ROOT, 'invite-match.mjs');
const ICS_INTERVIEW = join(ROOT, 'ics-interview.mjs');
const saved = () => readFileSync(tracker, 'utf-8').split('\n').find((line) => line.startsWith('| 1 ')) ?? '';
try {
  writeFileSync(tracker, [
    '# Applications Tracker', '',
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
    '|---|------|---------|------|-------|--------|-----|--------|-------|',
    APPLIED, '',
  ].join('\n'));

  // The first run says what it found, that nothing was saved, and how to confirm it.
  const rejection = `Thank you for applying to Coca\u2011Cola. ${REJECTED}`;
  const asked = run(INVITE_MATCH, ['--apply'], rejection);
  check(asked.status === 2 && saved() === APPLIED, `invite --apply: the row is left as it is (exit ${asked.status}, row ${saved()})`);
  check(/found #1 Coca-Cola — Program Manager \(Applied\), but nothing was saved\. .*may be about another company/.test(asked.stderr) && asked.stderr.includes('run the same command again and add --id 1 to set it to Rejected.'),
    'invite --apply: the message names the application and how to confirm it');
  const json = JSON.parse(asked.stdout);
  check(json.needsConfirmation === true && !('applied' in json), 'invite --apply: the JSON does not say that anything was applied');

  // The name of the file may come from someone else, so it is not repeated: pasted
  // into a shell, it could run a command.
  const mail = join(dir, 'mail $(touch pasted).txt');
  writeFileSync(mail, rejection);
  const fromFile = run(INVITE_MATCH, ['--file', mail, '--apply', '--summary']);
  check(fromFile.stderr.includes('add --id 1') && !`${fromFile.stderr}${fromFile.stdout}`.includes('touch pasted'), 'invite --apply: the name of the file is not printed');
  check(fromFile.stdout.includes('may be about another company') && saved() === APPLIED, 'invite --summary: says to check the company');

  // Two applications at the company: the same warning, and none is chosen.
  const one = readFileSync(tracker, 'utf-8');
  writeFileSync(tracker, `${one}| 2 | 2026-12-02 | Coca-Cola | Data Analyst | 4.1/5 | Applied | - | - | |\n`);
  const two = run(INVITE_MATCH, ['--apply'], rejection);
  check(two.status === 3 && /found 2 applications, but nothing was saved\. .*may be about another company/.test(two.stderr) && two.stderr.includes('add --id <#>') && two.stderr.includes('#2\tCoca-Cola') && saved() === APPLIED,
    `invite --apply: two applications get the same warning (exit ${two.status}, ${two.stderr})`);
  writeFileSync(tracker, one);

  // Ordinary characters: a weak match gets the message it had before, and no other.
  const weak = run(INVITE_MATCH, ['--apply', '--summary'], 'Your interview with Coca-Cola was a pleasure.');
  check(weak.stderr.includes('did not meet the confidence bar') && !`${weak.stderr}${weak.stdout}`.includes('may be about another company') && !weak.stderr.includes('run the same command again'),
    `invite --apply: nothing new for ordinary characters (${weak.stderr})`);

  // --apply reads the date from the same text as the company: "reply by" with a
  // no-break space is still a deadline, not the interview date.
  const invite = 'Your interview for the Program Manager role, please reply\u00a0by December 20, 2026. Please schedule your interview. Thank you for applying to Coca\u2011Cola.';
  const applied = run(INVITE_MATCH, ['--apply', '--id', '1'], invite);
  check(applied.status === 0 && saved().includes('| Interview |') && saved().includes('Interview scheduled') && !saved().includes('2026-12-20'),
    `invite --apply --id: saved, and the reply deadline is not the interview date (exit ${applied.status}, row ${saved()})`);

  // ics-interview.mjs fills in its table row only for a company that is certain.
  const calendar = join(dir, 'invite.ics');
  writeFileSync(calendar, ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', 'UID:1@mail.example', 'DTSTART:20270111T140000Z', 'DTEND:20270111T150000Z', 'SUMMARY:Interview', 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n'));
  for (const [name, certain] of [['Coca-Cola', true], ['Coca\u2011Cola', false]]) {
    const { row: filled, match } = JSON.parse(run(ICS_INTERVIEW, [calendar, '--match', `Your interview with ${name} is confirmed.`]).stdout);
    check(match.candidates.length === 1 && (match.needsConfirmation === true) === !certain && filled.includes('Coca-Cola') === certain,
      `ics-interview: "${name}" is ${certain ? '' : 'not '}filled in (${filled})`);
    const summary = run(ICS_INTERVIEW, [calendar, '--summary', '--match', `Your interview with ${name} is confirmed.`]).stdout;
    check(summary.includes('Check that the invite is about this company') === !certain, `ics-interview --summary: "${name}" ${certain ? 'needs no' : 'gets a'} warning`);
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
