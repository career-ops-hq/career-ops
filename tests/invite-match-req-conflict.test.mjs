import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeInvite, selectApplyTarget } from '../invite-match.mjs';

const rows = [{ num: 23, company: 'Northwind Labs', role: 'Data Engineer',
  status: 'Applied', notes: 'Requisition ID: JR12345' }];
const rejection = 'Company: Northwind Labs\nRequisition ID: JR65432\nUnfortunately, we have decided not to move forward with your application.';

test('a different requisition cannot automatically reject the only company match', () => {
  const result = analyzeInvite(rejection, rows, { clarificationDraft: false });
  assert.equal(result.classification, 'rejection');
  assert.equal(selectApplyTarget(result, null).code, 2);
  assert.equal(selectApplyTarget(result, 23).target.appNumber, 23);
});

test('matching or absent requisition IDs retain the existing selection behavior', () => {
  for (const mail of [rejection.replace('JR65432', 'jr12345'), rejection.replace('Requisition ID: JR65432\n', '')]) {
    const result = analyzeInvite(mail, rows, { clarificationDraft: false });
    assert.equal(selectApplyTarget(result, null).target.appNumber, 23);
  }
});

test('a different requisition cannot automatically advance the only company match', () => {
  const mail = 'Company: Northwind Labs\nRequisition ID: JR65432\nWe would like to invite you to schedule your phone screen for next week.';
  const result = analyzeInvite(mail, rows, { clarificationDraft: false });
  assert.equal(result.classification, 'invite');
  assert.equal(selectApplyTarget(result, null).code, 2);
  assert.equal(selectApplyTarget(result, 23).target.appNumber, 23);
});
