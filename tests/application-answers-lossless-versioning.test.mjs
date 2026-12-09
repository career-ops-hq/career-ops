import test from 'node:test';
import assert from 'node:assert/strict';

import {
  applicationAnswersContentHash,
  parseApplicationAnswersHistory,
  parseApplicationAnswersSection,
  upsertApplicationAnswersSection,
} from '../application-answers.mjs';

const addr = (value, extra = {}) => ({ date: '2026-07-01', fieldValues: [{ question: 'Address', answer: value }], ...extra });
const REPORT = '# Report\n';

test('multi-line field values hash and parse losslessly', () => {
  assert.notEqual(
    applicationAnswersContentHash(addr('123 Main St\nUnit 4')),
    applicationAnswersContentHash(addr('123 Main St\nUnit 5')),
  );
  const written = upsertApplicationAnswersSection(REPORT, addr('123 Main St\nUnit 4\n\nBuzzer 7'));
  const parsed = parseApplicationAnswersSection(written, { strict: true });
  assert.equal(parsed.fieldValues[0].answer, '123 Main St\nUnit 4\n\nBuzzer 7');
});

test('a changed continuation line is saved and the old text is archived whole', () => {
  const first = upsertApplicationAnswersSection(REPORT, addr('123 Main St\nUnit 4'));
  const second = upsertApplicationAnswersSection(first, addr('123 Main St\nUnit 5'));
  assert.equal(parseApplicationAnswersSection(second).fieldValues[0].answer, '123 Main St\nUnit 5');
  const history = parseApplicationAnswersHistory(second);
  assert.equal(history.length, 1);
  assert.equal(history[0].fieldValues[0].answer, '123 Main St\nUnit 4');
});

test('single-line values and key aliases keep the same hash', () => {
  assert.equal(
    applicationAnswersContentHash({ fieldValues: [{ question: 'Q', answer: 'A' }] }),
    applicationAnswersContentHash({ fields: [{ label: 'Q', value: 'A' }] }),
  );
});

test('a body edited by hand after sealing is archived, not overwritten silently', () => {
  const sealed = upsertApplicationAnswersSection(REPORT, addr('Answer A'));
  const edited = sealed.replace('Answer A', 'Answer B');
  const replayed = upsertApplicationAnswersSection(edited, addr('Answer A'));
  assert.equal(parseApplicationAnswersSection(replayed).fieldValues[0].answer, 'Answer A');
  const history = parseApplicationAnswersHistory(replayed);
  assert.equal(history.length, 1);
  assert.equal(history[0].fieldValues[0].answer, 'Answer B');
  assert.match(history[0].provenance, /edited after sealing/);
  assert.equal(history[0].contentHash, null);
  assert.match(history[0].observedHash, /^sha256:/);

  const next = upsertApplicationAnswersSection(edited, addr('Answer C'));
  assert.equal(parseApplicationAnswersHistory(next)[0].fieldValues[0].answer, 'Answer B');
});

test('an intact replay of sealed content is still a no-op', () => {
  const sealed = upsertApplicationAnswersSection(REPORT, addr('Answer A'));
  assert.equal(upsertApplicationAnswersSection(sealed, addr('Answer A')), sealed);
});

test('changed content on a submitted section needs an explicit state', () => {
  const submitted = upsertApplicationAnswersSection(REPORT, addr('Answer A', { state: 'submitted' }));
  assert.throws(() => upsertApplicationAnswersSection(submitted, addr('Answer B')), /explicit state/);
  const withdrawn = upsertApplicationAnswersSection(submitted, addr('Answer B', { state: 'filled' }));
  assert.equal(parseApplicationAnswersSection(withdrawn).state, 'filled');
  assert.equal(parseApplicationAnswersHistory(withdrawn)[0].state, 'submitted');
  // An identical replay without a state keeps the submitted state.
  assert.equal(upsertApplicationAnswersSection(submitted, addr('Answer A')), submitted);
});

test('an unchanged filled section replayed on a later date keeps its date and version', () => {
  const filled = upsertApplicationAnswersSection(REPORT, addr('Answer A'));
  const later = upsertApplicationAnswersSection(filled, addr('Answer A', { date: '2026-09-09' }));
  assert.equal(later, filled);
});

test('an unchanged legacy submitted section keeps its original date', () => {
  const sealed = upsertApplicationAnswersSection(REPORT, addr('Answer A', { state: 'submitted' }));
  const legacy = sealed.replace(/^\*\*Version:\*\*.*\n/m, '').replace(/^\*\*Content-Hash:\*\*.*\n/m, '');
  const replayed = upsertApplicationAnswersSection(legacy, addr('Answer A', { date: '2026-09-09' }));
  assert.equal(replayed, legacy);
});

test('a prior section with unreadable lines is not replaced by a lossy archive', () => {
  const sealed = upsertApplicationAnswersSection(REPORT, addr('Line one', { state: 'submitted' }));
  const broken = sealed.replace('Line one', 'Line one\nUnit 4');
  assert.throws(
    () => upsertApplicationAnswersSection(broken, addr('Other', { state: 'filled' })),
    /unreadable/,
  );
});
