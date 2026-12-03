// tests/liveness-deadline-extensions-rails.test.mjs: a labelled deadline that
// the page says it extended keeps the posting open until the new date, an
// unreadable extension keeps the verdict quiet, and a closure notice under a
// related-jobs rail never closes the posting (CodeRabbit on #8339).
//
// Run:  node --test tests/liveness-deadline-extensions-rails.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyLiveness } from '../liveness-core.mjs';

const URL = 'https://example.com/jobs/1';
const NOW = new Date('2026-12-03T12:00:00Z');
const PAD = 'Senior engineer. We build things for customers. '.repeat(10);
const classify = (bodyText, applyControls = []) =>
  classifyLiveness({ status: 200, requestedUrl: URL, finalUrl: URL, bodyText, applyControls, now: NOW });

test('an extended deadline keeps the posting open until the new date', () => {
  const verdict = classify(PAD + '\nClosing date: 2026-11-30 (extended to 2026-12-31)');
  assert.notEqual(verdict.result, 'expired');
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

test('a closure notice under a related-jobs rail does not close the posting', () => {
  const rails = [
    '\n\nOfertas similares\n\nEsta oferta de empleo ya no está disponible',
    '\n\nEmpleos similares\n\nEsta vacante ha sido cubierta',
    '\n\nSimilar jobs\n\nThis posting is closed',
    '\n\nAhnliche Jobs\n\nDiese Stellenanzeige ist leider nicht mehr verfügbar',
  ];
  for (const rail of rails) {
    const verdict = classify(PAD + rail);
    assert.notEqual(verdict.result, 'expired', rail);
  }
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
