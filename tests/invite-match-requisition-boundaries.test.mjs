import { pass, fail } from './helpers.mjs';
import { analyzeInvite, extractReqId, matchInvite } from '../invite-match.mjs';
import { extractReqNumber } from '../tracker-parse.mjs';

const reqId = extractReqId('Req ID: JR1234');
const row = (num, status, notes) => ({ num, company: 'Acme', role: `Engineer ${num}`, status, notes });

for (const wrongId of ['JR12345', 'XJR1234', 'JR1234-A', 'JR1234_2', 'X-JR1234', 'req_JR12345', 'r_JR1234-A', 'REQ-JR1234_2', 'req_JR1234-', 'r_JR1234_']) {
  const candidates = matchInvite({ company: 'Acme', reqId }, [
    row(1, 'Interview', `req ${wrongId}`),
    row(2, 'Applied', 'req JR1234'),
  ]);
  if (candidates[0].appNumber === 2 && candidates[1].matchConfidence === 1.07) {
    pass(`the exact requisition outranks an active row carrying ${wrongId}`);
  } else {
    fail(`partial requisition ${wrongId} received a bonus: ${JSON.stringify(candidates)}`);
  }
}

for (const notes of ['JR1234', 'req jr1234', 'req: (JR1234).', 'https://careers.example.com/jobs/JR1234?source=mail', 'req_JR1234', 'r_JR1234', 'REQ-JR1234', 'Older req_JR9999; current r_JR1234']) {
  const candidates = matchInvite({ company: 'Acme', reqId }, [row(1, 'Applied', notes)]);
  if (candidates[0].matchConfidence === 1.55) pass(`whole requisition still matches ${notes}`);
  else fail(`whole requisition lost its bonus: ${notes}`);
}

const hyphenated = matchInvite({ company: 'Acme', reqId: 'r-4821' }, [row(1, 'Applied', 'req R-4821 mentioned')]);
if (hyphenated[0].matchConfidence === 1.55) pass('existing case-insensitive hyphenated IDs retain their bonus');
else fail('existing hyphenated ID no longer matches');

const noReq = matchInvite({ company: 'Acme', reqId: null }, [row(1, 'Applied', 'req JR1234'), row(2, 'Interview', 'req JR12345')]);
if (noReq[0].appNumber === 2) pass('without a requisition signal, existing active-status ranking is preserved');
else fail('status ranking changed without a requisition signal');

for (const wrongId of ['JR1234', 'JR-1234', 'R-1234', 'req_JR1234', 'r_JR1234', 'REQ-JR1234']) {
  const candidates = matchInvite({ company: 'Acme', reqId: '1234' }, [row(1, 'Interview', `req ${wrongId}`), row(2, 'Applied', 'req 1234')]);
  if (candidates[0].appNumber === 2 && candidates[1].matchConfidence === 1.07) pass(`numeric 1234 does not boost the prefixed ID ${wrongId}`);
  else fail(`numeric 1234 falsely matches ${wrongId}: ${JSON.stringify(candidates)}`);
}

for (const notes of ['1234', 'req 1234', 'req_1234', 'r_1234', 'REQ-1234']) {
  const candidates = matchInvite({ company: 'Acme', reqId: '1234' }, [row(1, 'Applied', notes)]);
  if (candidates[0].matchConfidence === 1.55) pass(`whole numeric ID retains its bonus in ${notes}`);
  else fail(`whole numeric ID lost its bonus: ${notes}`);
}

for (const [reqId, notes] of [
  ['1234', 'req REQ-1234'],
  ['1234', 'req R_1234'],
  ['1234', 'job id REQ-1234'],
  ['1234', 'reference (REQ-1234)'],
  ['JR1234', 'req REQ-JR1234'],
  ['001234', 'req REQ-001234'],
  ['1234', 'job id JOBID-1234'],
]) {
  const candidates = matchInvite({ company: 'Acme', reqId }, [row(1, 'Interview', notes), row(2, 'Applied', `req ${reqId}`)]);
  if (candidates[0].appNumber === 2 && candidates[1].matchConfidence === 1.07) pass(`a separate label preserves the actual prefixed ID in ${notes}`);
  else fail(`an actual prefixed ID was stripped in ${notes}: ${JSON.stringify(candidates)}`);
}

for (const reqId of ['REQ-1234', 'R_1234']) {
  const candidates = matchInvite({ company: 'Acme', reqId }, [row(1, 'Applied', `req ${reqId}`)]);
  if (candidates[0].matchConfidence === 1.55) pass(`a separate label preserves an exact ${reqId} match`);
  else fail(`a separately labelled exact ${reqId} lost its bonus`);
}

for (const [notes, actualId] of [
  ['req - REQ-1234', 'REQ-1234'],
  ['req- REQ-1234', 'REQ-1234'],
  ['req_ REQ-1234', 'REQ-1234'],
  ['req _ REQ-1234', 'REQ-1234'],
  ['job id - JOBID-1234', 'JOBID-1234'],
]) {
  const candidates = matchInvite({ company: 'Acme', reqId: extractReqId('Req ID: 1234') }, [row(1, 'Interview', notes), row(2, 'Applied', 'req 1234')]);
  if (extractReqNumber(notes) === actualId && candidates[0].appNumber === 2 && candidates[1].matchConfidence === 1.07) pass(`separated label retains the full canonical ID in ${notes}`);
  else fail(`a separator hid the label context in ${notes}: ${JSON.stringify(candidates)}`);

  const exact = matchInvite({ company: 'Acme', reqId: actualId }, [row(1, 'Applied', notes)]);
  if (exact[0].matchConfidence === 1.55) pass(`the full canonical ID still matches ${notes}`);
  else fail(`separated-label exact ${actualId} lost its bonus`);
}

// An id written with a separator is read whole. "R-12345" gave no id at all, and
// "202606-116491" gave "202606", so neither found the row that carries it.
for (const [text, id, otherId] of [
  ['Req ID: R-12345', 'R-12345', 'R-67890'],
  ['Requisition ID: R_1494379', 'R_1494379', 'R_1488728'],
  ['Requisition ID: REQ-2026-32061', 'REQ-2026-32061', 'REQ-2026-32062'],
  ['Job ID: 202606-116491', '202606-116491', '202606-116999'],
]) {
  const extracted = extractReqId(text);
  const candidates = matchInvite({ company: 'Acme', reqId: extracted }, [row(1, 'Responded', `Job ID ${otherId}`), row(2, 'Applied', `Job ID ${id}`)]);
  if (extracted === id && candidates[0].appNumber === 2) pass(`the whole ${id} is read and ranks its own row first`);
  else fail(`${text} was read as ${extracted}: ${JSON.stringify(candidates)}`);
}

// "Number" and "No." name the id as "ID" does. The email gave no id, so the row
// further along the pipeline ranked first instead of the one that carries it.
for (const text of [
  'Requisition Number: 48213', 'Requisition No. 48213', 'Req No: 48213', 'Req. No. 48213',
  'Job Number: 48213', 'Job number 48213', 'Job No. 48213', 'Job Requisition Number 48213',
]) {
  const { signals, candidates } = analyzeInvite(`Thank you for applying to Acme.\n${text}\nWe would like to invite you to interview.`,
    [row(1, 'Responded', 'req 51177'), row(2, 'Applied', 'req 48213')], { clarificationDraft: false });
  if (signals.reqId === '48213' && candidates[0].appNumber === 2) pass(`"${text}" finds the row that carries the id`);
  else fail(`"${text}" was read as ${signals.reqId}: ${JSON.stringify(candidates)}`);
}

// "no" is a word, and a number that is no id stays out.
for (const text of ['We have no job, no 12345', 'the job no 500 people wanted', 'Required: no 12345', 'your job, number 12345']) {
  const extracted = extractReqId(text);
  if (extracted === null) pass(`"${text}" names no id`);
  else fail(`"${text}" was read as ${extracted}`);
}

// A date after a label is not an id, and does not hide the id that follows it.
for (const [text, expected] of [['Job Number 2026-08-16', null], ['Job Number 2026-08-16; Job ID: 48213', '48213'], ['Job Number: 2026-08-16T09:00:00Z; Job ID: 48213', '48213'], ['Job ID: 2026-0816', '2026-0816']]) {
  const extracted = extractReqId(text);
  if (extracted === expected) pass(`"${text}" reads ${expected}`);
  else fail(`"${text}" was read as ${extracted}`);
}

// What follows the id is not part of it.
for (const text of ['Job ID: 43683-Data Engineer', 'Job ID: 43683 - 2 openings', 'Job ID: 43683-2 openings', 'Req ID: 43683_', 'Req ID: R-12345-678_']) {
  const extracted = extractReqId(text);
  const expected = text.endsWith('_') ? null : '43683';
  if (extracted === expected) pass(`"${text}" reads ${expected}`);
  else fail(`"${text}" was read as ${extracted}`);
}
