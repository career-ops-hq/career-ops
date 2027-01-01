// tests/scan-cooldown-company-accents.test.mjs — a re-apply window holds whatever
// accents the board writes in the company name.
//
// A window saved for "Nestlé" did nothing when the board named the company "Nestle",
// so a role already applied to came back as new (#10932).
// Run: node --test tests/scan-cooldown-company-accents.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCooldownFilter, companyMatch } from '../scan.mjs';

const skipped = (saved, onBoard) => buildCooldownFilter(
  { [saved]: { last_apply_date: '2026-12-20', same_role_days: 90, applied_to: ['Data Engineer'] } },
  '2027-01-01',
)({ company: onBoard, title: 'Data Engineer' }).skip;

test('accents do not separate a company from its window', () => {
  for (const [saved, onBoard] of [
    ['Nestlé', 'Nestlé'],
    ['Nestlé', 'Nestle'],
    ['Nestle', 'Nestlé Deutschland'],
    ['Société Générale', 'Societe Generale'],
    ['Nestlé', 'Nestle\u0301'],
  ]) assert.equal(skipped(saved, onBoard), true, `${saved} / ${onBoard}`);
});

test('another company stays out of the window', () => {
  for (const [saved, onBoard] of [['Nestlé', 'Danone'], ['Nestlé', 'Nestor'], ['Żabka', 'Zabka']]) {
    assert.equal(skipped(saved, onBoard), false, `${saved} / ${onBoard}`);
  }
});

test('a missing company name matches nothing', () => {
  for (const missing of [undefined, null, '']) assert.equal(companyMatch(missing, 'Nestlé'), false);
});
