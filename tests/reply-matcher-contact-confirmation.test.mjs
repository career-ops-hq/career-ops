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

test('a valid sender subdomain supplies the sender-domain match', () => {
  const result = match({ ...reply, from: 'Taylor <taylor@recruiting-west.blueorchard.example>' });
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

test('a rejected mailbox preserves the parsed display name', () => {
  const quoted = String.raw`"Taylor \"TJ\" Jordan" <taylor>`;
  assert.deepEqual(parseFromHeader(quoted), { name: 'Taylor "TJ" Jordan', email: null });
  assert.deepEqual(parseFromHeader('"" <taylor>'), { name: '', email: null });
  assert.deepEqual(parseFromHeader('"   " <taylor> (Recruiting)'), { name: '', email: null });
  assert.deepEqual(parseFromHeader('Taylor <taylor> (Recruiting)'), { name: 'Taylor', email: null });
  assert.deepEqual(parseFromHeader('Taylor <taylor>'), { name: 'Taylor', email: null });
  assert.deepEqual(parseFromHeader('Taylor (Recruiting)'), { name: 'Taylor (Recruiting)', email: null });
});

test('a long title remains recognizable but cannot supply bounded corroboration', () => {
  const role = 'Senior Research Analyst for Worldwide Orchard Planning, Agricultural Forecasting and Regional Crop Research Coordination Programs';
  assert.equal(checkRoleMatchExact(role, role), true);
  assert.equal(checkRoleMatchExact(role, role, { bounded: true }), false);
});

test('a company name split across message fields can preserve ambiguity', () => {
  const companies = [
    { num: 1, company: 'CopperField', role: 'Research Analyst', notes: 'jobs@copperfield.example' },
    { num: 2, company: 'Field', role: 'Product Designer', notes: 'jobs@field.example' },
  ];
  const candidate = { ...reply, subject: 'An update from Copper', body_snippet: 'Field is reviewing your application.' };
  const [unresolved, corroborated, splitOnly] = [
    matchCandidates([candidate], companies)[0],
    matchCandidates([{ ...candidate, from: 'Taylor <taylor@field.example>' }], companies)[0],
    matchCandidates([candidate], [companies[0]])[0],
  ];
  assert.equal(unresolved.application_num, null);
  assert.deepEqual(unresolved.signals, ['ambiguous-match']);
  assert.equal(corroborated.application_num, 2);
  assert.ok(corroborated.signals.includes('sender-domain'));
  assert.equal(splitOnly.application_num, null);
  assert.deepEqual(splitOnly.signals, ['no-match']);
});

test('a split title can preserve ambiguity when one company spelling is inferred', () => {
  const companies = [
    { ...app, company: '푸른정원' },
    { num: 2, company: 'Cedar Grove', role: 'Product Designer' },
  ];
  const candidate = { ...reply, subject: 'Application for Research', body_snippet: 'Analyst. 푸른정원의 채용팀입니다. Cedar Grove is also mentioned.' };
  const [unresolved] = matchCandidates([candidate], companies, [], { includeContactConfirmation: true });
  assert.equal(unresolved.application_num, null);
  assert.deepEqual(unresolved.signals, ['ambiguous-match']);

  const [corroborated] = matchCandidates([{ ...candidate, subject: 'Application for Research Analyst' }], companies);
  assert.equal(corroborated.application_num, 1);
  assert.ok(corroborated.signals.includes('role-title'));
});

test('a split title preserves ambiguity between two applications at the same company', () => {
  const apps = [
    { num: 1, company: 'ORCHARDLAB', role: 'Cloud Architect' },
    { num: 2, company: 'Orchard Lab', role: 'Systems Architect' },
  ];
  const candidate = {
    ...reply,
    subject: 'An update for Cloud',
    body_snippet: 'Architect. Thank you from Orchard Lab.',
  };
  const [unresolved] = matchCandidates([candidate], apps, [], { includeContactConfirmation: true });
  assert.equal(unresolved.application_num, null);
  assert.deepEqual(unresolved.signals, ['ambiguous-match']);

  const [single] = matchCandidates([candidate], [apps[0]], [], { includeContactConfirmation: true });
  assert.equal(single.application_num, 1);
  assert.equal(single.contact_needs_confirmation, true);
  assert.ok(!single.signals.includes('role-title'));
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
