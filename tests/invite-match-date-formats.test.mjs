// tests/invite-match-date-formats.test.mjs: an interview date written with an
// ordinal day or a short month name, as invites often write it ("December
// 16th, 2026", "Tue, Dec 16, 2026", "Dec. 16, 2026", "Sept 16, 2026").
import { pass, fail } from './helpers.mjs';
import { extractDate, extractInterviewDate } from '../invite-match.mjs';

function eq(label, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) pass(label);
  else fail(`${label}: expected ${e}, got ${a}`);
}

eq('reads an ordinal day after a full month name',
  extractInterviewDate('Your interview is scheduled for Tuesday, December 16th, 2026 at 10am'), '2026-12-16');
eq('reads a short month name',
  extractInterviewDate('Your interview is scheduled for Tue, Dec 16, 2026 at 10am'), '2026-12-16');
eq('reads an ordinal day before the month',
  extractInterviewDate('Your interview is scheduled for 16th December 2026'), '2026-12-16');
eq('reads "16th of December"',
  extractInterviewDate('Your interview is on the 16th of December 2026.'), '2026-12-16');
eq('a dot after a short month does not end the sentence',
  extractInterviewDate('Your interview is scheduled for Dec. 16, 2026 at 10am.'), '2026-12-16');
eq('reads a day-first short month after a weekday',
  extractInterviewDate('Your interview is on Tue 16 Dec 2026 10:00.'), '2026-12-16');
eq('reads a dotted short month after "a.m."',
  extractInterviewDate('Interview scheduled for 10 a.m. Dec. 16th, 2026'), '2026-12-16');
eq('reads "Sept" as September', extractDate('interview on Sept 16, 2026'), '2026-09-16');
eq('skips an impossible ordinal date', extractDate('Interview on Feb 30th, 2026'), null);
eq('a month and year with no day is not a date', extractDate('Interview in May 2026'), null);

// A dot after a month name ends the sentence unless a day and a year follow.
eq('a dot after a month with no date after it still ends the sentence',
  extractInterviewDate('Interview scheduled for May. 2026-05-01 is the reply deadline.'), null);

// The cancellation check reads past "Dec." as well, so a later called-off
// mention is still skipped, as it is for "December 7, 2026".
eq('a cancelled "Dec. 7" mention is not the interview date',
  extractInterviewDate('Interview on a weekday.\nYour interview on Dec. 7, 2026 was cancelled.'), null);
eq('a cancelled "December 7" mention is not the interview date',
  extractInterviewDate('Interview on a weekday.\nYour interview on December 7, 2026 was cancelled.'), null);

// A dotted month in a day-first date keeps its year.
eq('reads a dotted short month after an ordinal day',
  extractInterviewDate('Interview scheduled for 16th of Dec. 2026'), '2026-12-16');
eq('reads a dotted short month after a bare day',
  extractInterviewDate('Interview scheduled for 16 Dec. 2026.'), '2026-12-16');
eq('a day-first month period before an ISO date still ends the sentence',
  extractInterviewDate('Interview scheduled for 5 May. 2026-05-01 is the reply deadline.'), null);

// The first cue is checked for a cancellation too, as the later ones are.
eq('a cancelled "Dec. 3" first mention is not the interview date',
  extractInterviewDate('Your interview on Dec. 3, 2026 was cancelled. Please expect a new invite.'), null);
eq('a cancelled "December 3" first mention is not the interview date',
  extractInterviewDate('Your interview on December 3, 2026 was cancelled. Please expect a new invite.'), null);
eq('a later confirmed date wins over a cancelled first mention',
  extractInterviewDate('Your interview on Dec. 3, 2026 was cancelled. Your interview is on Dec. 5, 2026 at 2 p.m.'), '2026-12-05');

// The first-pass check keeps a confirmed or a replacement date.
eq('a rescheduling notice keeps its new date',
  extractInterviewDate('We have rescheduled your interview for December 16, 2026.'), '2026-12-16');
eq('"not postponed or cancelled" keeps the date',
  extractInterviewDate('Your interview on December 3, 2026 is not postponed or cancelled. See you then.'), '2026-12-03');
eq('a date rescheduled away is still not the interview date',
  extractInterviewDate('Your interview on December 3, 2026 was rescheduled. A new invite will follow.'), null);
eq('a later clause cancelling another appointment keeps the date',
  extractInterviewDate('Your interview is on December 16, 2026, and the old appointment was cancelled.'), '2026-12-16');
eq('"and we cancelled it" still cancels the date',
  extractInterviewDate('Your interview is on December 16, 2026, and we cancelled it.'), null);
eq('a date rescheduled to another date is the old one, not the interview date',
  extractInterviewDate('Interview on a weekday.\nWe rescheduled your interview on December 3, 2026 to December 5, 2026.'), null);
eq('a move to another time keeps the date',
  extractInterviewDate('We rescheduled your interview for December 16, 2026 from 9 a.m. to 10 a.m.'), '2026-12-16');
eq('a move on the same day to another time keeps the date',
  extractInterviewDate('We rescheduled your interview on December 16, 2026 to 2 p.m.'), '2026-12-16');
eq('a date rescheduled to a day-first date is the old one',
  extractInterviewDate('Interview on a weekday.\nWe rescheduled your interview on December 3, 2026 to 5 December 2026.'), null);
eq('a date rescheduled to an ordinal day is the old one',
  extractInterviewDate('Interview on a weekday.\nWe rescheduled your interview on December 3, 2026 to 5th.'), null);
eq('an earlier clause cancelling another appointment keeps the date',
  extractInterviewDate('We cancelled the old appointment and your interview is on December 16, 2026.'), '2026-12-16');
eq('"and cancelled your interview on" still cancels the date',
  extractInterviewDate('We reviewed your file and cancelled your interview on December 16, 2026.'), null);
eq('"and" joining a second cancelled object still cancels the date',
  extractInterviewDate('Interview on a weekday.\nWe cancelled your screening and your interview on December 16, 2026.'), null);
eq('a move to an ordinal street keeps the date',
  extractInterviewDate('We rescheduled your interview for December 16, 2026, moved to 5th Avenue.'), '2026-12-16');
eq('a date rescheduled to an ordinal day with a time is the old one',
  extractInterviewDate('Interview on a weekday.\nWe rescheduled your interview on December 3, 2026 to 5th at noon.'), null);
{
  const started = Date.now();
  const date = extractInterviewDate(`Your interview on December 3, 2026 is not postponed${' '.repeat(5000)}really.`);
  eq('a long space run after a negated term keeps the date', date, '2026-12-03');
  eq('a long space run after a negated term is read quickly', Date.now() - started < 1000, true);
}
