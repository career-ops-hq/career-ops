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
