// tests/liveness-deadline-extensions-rails.test.mjs: a labelled deadline that
// the page says it extended keeps the posting open until the new date, an
// unreadable extension keeps the verdict quiet, and a closure notice under a
// related-jobs rail never closes the posting (CodeRabbit on #8339).
//
// Run:  node --test tests/liveness-deadline-extensions-rails.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyLiveness, isClosureEvidence } from '../liveness-core.mjs';

const URL = 'https://example.com/jobs/1';
const NOW = new Date('2026-12-03T12:00:00Z');
const PAD = 'Senior engineer. We build things for customers. '.repeat(10);
const classify = (bodyText, applyControls = []) =>
  classifyLiveness({ status: 200, requestedUrl: URL, finalUrl: URL, bodyText, applyControls, now: NOW });

test('an extended deadline keeps the posting open until the new date', () => {
  for (const line of [
    'Closing date: 2026-11-30 (extended to 2026-12-31)',
    'Closing date: 2026-11-30, extended to 2026-12-31',
    'Closing date: 2026-11-30 - extended to 2026-12-31',
    'Closing date: 2026-11-30 (now extended to 2026-12-31)',
    'Bewerbungsfrist: 30.11.2026 (verlängert bis 31.12.2026)',
  ]) {
    const verdict = classify(PAD + '\n' + line);
    assert.notEqual(verdict.result, 'expired', line);
  }
});

test('an extension with an invalid replacement date does not fall back to the expired date', () => {
  const verdict = classify(PAD + '\nClosing date: 2026-11-30 (extended to 31/02/2027)');
  assert.notEqual(verdict.result, 'expired');
});

test('a following line starting with "Extended" does not mask an expired closing date', () => {
  const verdict = classify(PAD + '\nClosing date: 2026-11-30\nExtended health benefits from day one');
  assert.equal(verdict.result, 'expired');
  assert.equal(verdict.code, 'deadline_passed');
});

test('an extension that already passed still closes the posting', () => {
  const verdict = classify(PAD + '\nClosing date: 2026-11-30 (extended to 2026-12-01)');
  assert.equal(verdict.result, 'expired');
  assert.equal(verdict.code, 'deadline_passed');
});

test('an extension whose new date is unreadable keeps the verdict quiet', () => {
  const verdict = classify(PAD + '\nClosing date: 2026-11-30 (extended, new date to be announced)');
  assert.notEqual(verdict.result, 'expired');
});

test('an unqualified past deadline still expires the posting', () => {
  const verdict = classify(PAD + '\nClosing date: 2026-11-30');
  assert.equal(verdict.result, 'expired');
  assert.equal(verdict.code, 'deadline_passed');
});

test('a closure notice or deadline under broader related-jobs headings does not close the posting', () => {
  const rails = [
    '\n\nOfertas similares\n\nEsta oferta de empleo ya no está disponible',
    '\n\nOfertas similares: Esta oferta de empleo ya no está disponible',
    '\n\nEmpleos similares\n\nEsta vacante ha sido cubierta',
    '\n\nVacantes similares\n\nEsta vacante ha sido cubierta',
    '\n\nOfertas relacionadas\n\nEsta oferta de empleo ya no está disponible',
    '\n\nSimilar jobs\n\nThis posting is closed',
    '\n\n## Similar jobs at Acme\n\nThis posting is closed',
    '\n\nJobs you might be interested in\n\nClosing date: 2026-06-10',
    '\n\nRecommended roles\n\nClosing date: 2026-06-10',
    '\n\nAhnliche Jobs\n\nDiese Stellenanzeige ist leider nicht mehr verfügbar',
    '\n\nWeitere Stellenangebote\n\nDiese Stelle ist bereits besetzt.',
    '\n\nViệc làm tương tự\n\nHết hạn nộp 01/01/2020',
  ];
  for (const rail of rails) {
    const verdict = classify(PAD + rail);
    assert.notEqual(verdict.result, 'expired', rail);
  }
});

test('soft expiry and listing signals under a related-jobs rail are not closure evidence', () => {
  const baseline = classify(PAD);
  assert.equal(baseline.result, 'uncertain');
  assert.equal(baseline.code, 'no_apply_control');
  assert.equal(isClosureEvidence(baseline), false);
  for (const signal of ['Job Expired', '12 jobs found', 'Search for jobs page is loaded']) {
    const verdict = classify(PAD + '\n\nSimilar jobs\n\n' + signal);
    assert.equal(verdict.result, baseline.result, signal);
    assert.equal(verdict.code, baseline.code, signal);
    assert.equal(isClosureEvidence(verdict), false, signal);
  }
});

test('standalone soft expiry and listing signals still provide closure evidence', () => {
  for (const [signal, code] of [
    ['Job Expired', 'expired_body_soft'],
    ['Job\n\nExpired', 'expired_body_soft'],
    ['12 jobs found', 'listing_page'],
    ['Search for jobs page is loaded', 'listing_page'],
  ]) {
    for (const body of [signal, PAD + '\n\n' + signal + '\n\nSimilar jobs\n\nStaff Engineer']) {
      const verdict = classify(body);
      assert.equal(verdict.result, 'expired', body);
      assert.equal(verdict.code, code, body);
      assert.equal(isClosureEvidence(verdict), true, body);
    }
  }
});

test('a line-wrapped non-application deadline or verb-free Spanish reference does not expire', () => {
  for (const text of [
    'Project\ndeadline: 2026-06-10',
    'Buscamos reemplazo para la vacante cubierta el mes pasado.',
  ]) {
    assert.notEqual(classify(PAD + '\n' + text, ['Apply now']).result, 'expired', text);
  }
});

test('redirecting to a sign-in wall wins over unrelated closure copy on that page', () => {
  const verdict = classifyLiveness({
    status: 200,
    requestedUrl: 'https://acme.example.com/jobs/123456',
    finalUrl: 'https://acme.example.com/login',
    bodyText: PAD + '\nPlease sign in to continue.\nThis posting was closed on 2020-06-10',
    now: NOW,
  });
  assert.equal(verdict.result, 'uncertain');
  assert.equal(verdict.code, 'sign_in_required');
});

test('a standalone closure notice still closes the posting', () => {
  for (const notice of [
    'Esta oferta de empleo ya no está disponible',
    'This posting is closed',
  ]) {
    const verdict = classify(PAD + '\n' + notice);
    assert.equal(verdict.result, 'expired', notice);
    assert.equal(verdict.code, 'expired_body', notice);
  }
});
