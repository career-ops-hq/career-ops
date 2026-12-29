// tests/reply-company-typographic-marks.test.mjs — a company is found whether an
// email writes it with the characters on the keyboard or with the typographic
// ones a mail program puts in their place: a curly apostrophe, a no-break
// hyphen, a no-break space.

import { mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { spawnSync } from 'child_process';
import { checkCompanyMatch, matchCandidates } from '../reply-matcher.mjs';
import { analyzeInvite } from '../invite-match.mjs';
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

// A company that is named but not tracked stays the company. The other one in the
// mail does not take its place, so --apply cannot reach that row.
for (const [text, tracked] of [
  ['We know your interview with Coca\u2011Cola is still open. Thank you for applying to Initech. Unfortunately, we have decided not to move forward.', 'Coca-Cola'],
  ['We would like to invite you to an interview with a member of our\u00a0team. Thank you for applying to Initech.', 'Bank of America'],
]) {
  const { signals, candidates } = analyzeInvite(text, [row(1, tracked)]);
  check(signals.company === 'Initech' && candidates.length === 0, `invite: "${text}" does not find the row "${tracked}"`);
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

// --apply reads the date from the same text as the company: "reply by" with a
// no-break space is still a deadline, not the interview date.
const dir = mkdtempSync(join(tmpdir(), 'co-typographic-'));
try {
  const tracker = join(dir, 'applications.md');
  writeFileSync(tracker, [
    '# Applications Tracker', '',
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
    '|---|------|---------|------|-------|--------|-----|--------|-------|',
    '| 1 | 2026-12-01 | Coca-Cola | Program Manager | 4.2/5 | Applied | - | - | |', '',
  ].join('\n'));
  const run = spawnSync(NODE, [join(ROOT, 'invite-match.mjs'), '--apply'], {
    cwd: ROOT,
    encoding: 'utf-8',
    env: { ...process.env, CAREER_OPS_TRACKER: tracker, CAREER_OPS_FOLLOWUPS: '' },
    input: 'Your interview for the Program Manager role, please reply\u00a0by December 20, 2026. Please schedule your interview. Thank you for applying to Coca\u2011Cola.',
  });
  const saved = readFileSync(tracker, 'utf-8').split('\n').find((line) => line.startsWith('| 1 ')) ?? '';
  check(run.status === 0 && saved.includes('| Interview |') && saved.includes('Interview scheduled') && !saved.includes('2026-12-20'),
    `invite --apply: the reply deadline is not saved as the interview date (exit ${run.status}, row ${saved})`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
