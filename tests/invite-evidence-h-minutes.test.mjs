// tests/invite-evidence-h-minutes.test.mjs — lib/invite-evidence.mjs reads
// the minutes after an "h" ("9h30"), as it already reads them after ":" or ".".
//
// The time pattern accepted "14h" as a time but stopped at the "h" in "14h30",
// so an invite for half past two was stored as 14:00.
import test from 'node:test';
import assert from 'node:assert/strict';
import { inviteEvidence, parseProposedTime, formatWallTime } from '../lib/invite-evidence.mjs';

const REF = new Date('2026-11-01T09:00:00');
const when = (t) => formatWallTime(parseProposedTime(t, REF));

test('minutes after an h are read', () => {
  assert.equal(when('20 November 2026 at 9h30'), '2026-11-20T09:30');
  assert.equal(when('am 05.11.2026 um 14h30'), '2026-11-05T14:30');
  assert.equal(when('on 13-11-2026 at 10h15 - 11h00'), '2026-11-13T10:15');
});

test('an hour with an h and no minutes still reads as that hour', () => {
  assert.equal(when('20 November 2026 at 14h'), '2026-11-20T14:00');
  assert.equal(when('20 November 2026 at 9:30'), '2026-11-20T09:30');
  assert.equal(when('20 November 2026 at 9.30'), '2026-11-20T09:30');
});

test('an invite with an h time keeps its minutes', () => {
  const e = inviteEvidence({
    from: 'Camille Martin <camille@acme.example>',
    subject: 'Interview invitation',
    text: 'We would like to invite you to an interview on 20 November 2026 at 9h30.',
    date: REF,
  });
  assert.equal(e.invite, true);
  assert.equal(e.when, '2026-11-20T09:30');
});
