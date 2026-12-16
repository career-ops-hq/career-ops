import assert from 'node:assert/strict';
import test from 'node:test';
import { checkRoleMatchExact, matchCandidates, parseFromHeader } from '../reply-matcher.mjs';

const app = { num: 1, company: 'BLUEORCHARD', role: 'Research Analyst', notes: 'jobs@blueorchard.example' };
const reply = {
  from: '"Taylor, Recruiting" <taylor@recruiting.example>',
  subject: 'Interview invitation',
  body_snippet: 'Greetings from Blue\nOrchard.',
};

function match(candidate) {
  return matchCandidates([candidate], [app], [], { includeContactConfirmation: true })[0];
}

test('a line-wrapped company spelling remains available for review', () => {
  const result = match(reply);
  assert.equal(result.application_num, app.num);
  assert.equal(result.contact_needs_confirmation, true);
});

test('a bounded title corroborates a line-wrapped company spelling', () => {
  const result = match({ ...reply, subject: 'Interview for Research Analyst' });
  assert.ok(result.signals.includes('role-title'));
  assert.equal(result.contact_needs_confirmation, false);
  assert.equal(checkRoleMatchExact('Meet the Research Analysts.', app.role, { bounded: true }), false);
});

test('the parsed contact mailbox supplies the sender-domain match', () => {
  const from = '"Taylor, Recruiting" <taylor@blueorchard.example>';
  const result = match({ ...reply, from });
  assert.equal(parseFromHeader(from).email, 'taylor@blueorchard.example');
  assert.ok(result.signals.includes('sender-domain'));
  assert.equal(result.contact_needs_confirmation, false);
});

test('trailing mailbox comments preserve the sender address', () => {
  const from = String.raw`"Taylor, Recruiting" <Taylor@BlueOrchard.example> (Recruiting (West)) (Team \) A)`;
  assert.deepEqual(parseFromHeader(from), { name: 'Taylor, Recruiting', email: 'taylor@blueorchard.example' });
  assert.deepEqual(parseFromHeader('Taylor@BlueOrchard.example (Recruiting)'), { name: '', email: 'taylor@blueorchard.example' });
  assert.equal(parseFromHeader('Taylor <taylor@blueorchard.example> (Recruiting').email, null);
  const result = match({ ...reply, from, body_snippet: 'Could you share your availability?' });
  assert.equal(result.application_num, app.num);
  assert.ok(result.signals.includes('sender-domain'));
});

test('a long title remains recognizable but cannot supply bounded corroboration', () => {
  const role = 'Senior Research Analyst for Worldwide Orchard Planning, Agricultural Forecasting and Regional Crop Research Coordination Programs';
  assert.equal(checkRoleMatchExact(role, role), true);
  assert.equal(checkRoleMatchExact(role, role, { bounded: true }), false);
});

test('a future title split across fields blocks attribution to an older role', () => {
  const result = matchCandidates([{
    ...reply,
    subject: 'Application for Research',
    body_snippet: 'Analyst at Blue Orchard. Thank you for applying.',
    received_at: '2026-06-20',
  }], [
    { ...app, notes: 'Applied 2026-06-24' },
    { ...app, num: 2, role: 'Product Designer', notes: 'Applied 2026-06-01' },
  ])[0];
  assert.equal(result.application_num, null);
  assert.deepEqual(result.signals, ['ambiguous-match']);
});

test('a future Korean title with a particle blocks attribution to an older role', () => {
  const company = '푸른정원';
  const result = matchCandidates([{
    ...reply,
    body_snippet: '푸른정원의 백엔드 개발자를 찾습니다.',
    received_at: '2026-06-20',
  }], [
    { ...app, company, role: '백엔드 개발자', notes: 'Applied 2026-06-24' },
    { ...app, num: 2, company, role: '제품 디자이너', notes: 'Applied 2026-06-01' },
  ])[0];
  assert.equal(result.application_num, null);
  assert.deepEqual(result.signals, ['ambiguous-match']);
});
