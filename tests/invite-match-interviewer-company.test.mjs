import { pass, fail } from './helpers.mjs';
import assert from 'node:assert/strict';
import { analyzeInvite, extractInterviewer, formatInviteNote } from '../invite-match.mjs';

function check(name, run) {
  try {
    run();
    pass(name);
  } catch (error) {
    fail(`${name}: ${error.message}`);
  }
}

// A short company name inside a person's name is not the company.
check('interviewer survives a company name that is a prefix of the first name', () => {
  assert.equal(extractInterviewer('You will be speaking with Robert Chen on Monday.', 'Ro'), 'Robert Chen');
});

check('interviewer survives a company name inside the first name', () => {
  assert.equal(extractInterviewer('Interviewer: Steven Park', 'Eve'), 'Steven Park');
});

check('interviewer survives a company name inside the surname', () => {
  assert.equal(extractInterviewer('Interviewer: Maria Adamson', 'Ada'), 'Maria Adamson');
});

// The company named as a whole word is still refused.
check('the company itself is still not read as the interviewer', () => {
  assert.equal(extractInterviewer('You will be speaking with Ro on Monday.', 'Ro'), null);
});

check('the company followed by more words is still refused', () => {
  assert.equal(extractInterviewer('Interviewer: Ro Hiring Team', 'Ro'), null);
});

check('a company name with regex metacharacters is matched literally', () => {
  assert.equal(extractInterviewer('Interviewer: C++ Labs Team', 'C++ Labs'), null);
  assert.equal(extractInterviewer('Interviewer: Cal Labs', 'C.. Labs'), 'Cal Labs');
});

check('a CJK company inside the candidate is still refused', () => {
  assert.equal(extractInterviewer('Interviewer: アクメ採用チーム', 'アクメ'), null);
});

// A Latin company glued to an unspaced-script word: the next character is a
// letter, but in those scripts it starts a new word.
check('a Latin company followed by CJK text is still refused', () => {
  assert.equal(extractInterviewer('Interviewer: Acme採用チーム', 'Acme'), null);
  assert.equal(extractInterviewer('Interviewer: 株式会社Acme', 'Acme'), null);
});

check('a Latin company followed by Thai text is still refused', () => {
  assert.equal(extractInterviewer('Interviewer: Acmeทีมสรรหา', 'Acme'), null);
});

check('a Latin company after a kana word ending in the long-vowel mark is still refused', () => {
  assert.equal(extractInterviewer('Interviewer: リクルーターAcme', 'Acme'), null);
  assert.equal(extractInterviewer('Interviewer: ﾏﾈｰｼﾞｬｰAcme', 'Acme'), null);
});

// The real path: a pasted invite from "Ro" records the interviewer in the note.
check('analyzeInvite keeps the interviewer for a short company name', () => {
  const text = 'Company: Ro\nWe would like to invite you to interview for the Senior Backend Engineer role. '
    + "You'll be speaking with Robert Chen on December 22, 2026.\n";
  const rows = [{ num: 1, date: '2026-12-01', company: 'Ro', role: 'Senior Backend Engineer', status: 'Applied', notes: '' }];
  const result = analyzeInvite(text, rows, { clarificationDraft: false });
  assert.equal(result.signals.company, 'Ro');
  assert.equal(result.signals.interviewer, 'Robert Chen');
  assert.equal(formatInviteNote(result.signals), 'Interview: 2026-12-22 with Robert Chen');
});
