// tests/reply-matcher-company-key-nfc.test.mjs — companyKey() compares company
// names in one Unicode form (#10221).
//
// checkCompanyMatch() normalizes to NFC (#10002), so a rejection that names
// "Nestlé" matches rows stored as NFC and as NFD (e + U+0301). The company
// count behind a role-less rejection uses companyKey(), which still compared
// raw code points: the two rows counted as two employers, and the reply ended
// as ambiguous-match with no row assigned instead of one company-wide rejection
// covering both.

import test from 'node:test';
import assert from 'node:assert/strict';
import { matchCandidates } from '../reply-matcher.mjs';

test('matchCandidates - one employer in NFC and NFD shares a company key and gets a company-wide rejection (#10221)', () => {
  const apps = [
    { num: 91, date: '2026-08-01', company: 'Nestlé', role: 'Backend Engineer', status: 'Applied', notes: '' },
    { num: 92, date: '2026-08-02', company: 'Nestle\u0301', role: 'Product Designer', status: 'Applied', notes: '' },
  ];
  const [result] = matchCandidates([{
    message_id: 'company-key-nfc-1',
    received_at: '2026-08-20',
    from: 'careers@nestle.example',
    subject: 'Nestlé application update',
    body_snippet: 'We will not be moving forward with your application.',
    signal: 'rejection',
  }], apps, []);

  assert.deepEqual(result.application_nums, [91, 92]);
  assert.equal(result.application_num, null);
  assert.equal(result.confidence, 'medium');
  assert.deepEqual(result.signals, ['company-wide-rejection']);
});
