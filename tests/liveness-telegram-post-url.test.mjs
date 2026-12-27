// tests/liveness-telegram-post-url.test.mjs — a Telegram channel post
// permalink is the opt-in post_link_fallback stand-in vacancy url, not an
// employer posting page. Its 404/410, deletion or closure banner says nothing
// about the vacancy and must never close pending work.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyLiveness, isClosureEvidence, discardableExpiredUrls, planExpiredHistoryRows,
} from '../liveness-core.mjs';
import { checkUrlLiveness } from '../liveness-browser.mjs';
import { checkLivenessViaApi } from '../liveness-api.mjs';
import { processOffer } from '../batch-evaluate-gemini.mjs';

const TG = 'https://t.me/DotNetRuJobsFeed/5972';

test('HTTP 404/410 and closure banners on a Telegram post permalink are uncertain, not expired', () => {
  for (const status of [404, 410]) {
    const verdict = classifyLiveness({
      status, requestedUrl: TG, finalUrl: TG, bodyText: 'Not found', applyControls: [],
    });
    assert.deepEqual([verdict.result, verdict.code], ['uncertain', 'non_employer_post_url'], `HTTP ${status}`);
  }
  for (const bodyText of [
    'This job is no longer available.',
    'Вакансия закрыта',
    'This job has expired',
  ]) {
    const verdict = classifyLiveness({
      status: 200, requestedUrl: TG, finalUrl: TG, bodyText, applyControls: ['Apply'],
    });
    assert.equal(verdict.result, 'uncertain', bodyText);
    assert.equal(verdict.code, 'non_employer_post_url', bodyText);
  }
  const redirected = classifyLiveness({
    status: 404, requestedUrl: 'https://example.com/jobs/1', finalUrl: TG, bodyText: 'Not found', applyControls: [],
  });
  assert.deepEqual([redirected.result, redirected.code], ['uncertain', 'non_employer_post_url']);
});

test('a normal employer posting still closes on 404/410', () => {
  for (const status of [404, 410]) {
    const url = 'https://boards.greenhouse.io/acme/jobs/123';
    const verdict = classifyLiveness({ status, requestedUrl: url, finalUrl: url, bodyText: '', applyControls: [] });
    assert.deepEqual([verdict.result, verdict.code], ['expired', 'http_gone']);
  }
});

test('isClosureEvidence and the discard/record planners refuse a Telegram permalink even with an expired verdict', () => {
  const expired = { url: TG, result: 'expired', code: 'http_gone' };
  assert.equal(isClosureEvidence(expired), false);
  assert.equal(isClosureEvidence({ result: 'expired', code: 'http_gone' }, TG), false, 'verdict without url, explicit url');
  assert.equal(isClosureEvidence({ result: 'expired', code: 'http_gone' }, 'https://boards.greenhouse.io/acme/jobs/1'), true);
  assert.equal(isClosureEvidence({ result: 'expired', code: 'http_gone' }), true);
  assert.deepEqual(discardableExpiredUrls([expired]).closed, []);

  const history = [
    'url\tfirst_seen\tportal\ttitle\tcompany\tstatus\tlocation',
    `${TG}\t2026-08-24\tTelegram\tSenior .NET Developer\tAcme\tadded\t`,
  ].join('\n');
  assert.deepEqual(planExpiredHistoryRows(history, [expired]), []);
});

test('checkUrlLiveness short-circuits a Telegram permalink before touching the page', async () => {
  const verdict = await checkUrlLiveness(null, TG);
  assert.deepEqual([verdict.result, verdict.code], ['uncertain', 'non_employer_post_url']);
});

test('checkLivenessViaApi answers a Telegram permalink conservatively without a request', async () => {
  const original = globalThis.fetch;
  let called = false;
  globalThis.fetch = async () => { called = true; throw new Error('must not fetch'); };
  try {
    const verdict = await checkLivenessViaApi(TG);
    assert.deepEqual([verdict.result, verdict.code], ['uncertain', 'non_employer_post_url']);
    assert.equal(called, false);
  } finally {
    globalThis.fetch = original;
  }
});

test('batch-evaluate-gemini keeps a Telegram permalink pending as unconfirmed', async () => {
  const browser = {
    newPage: async () => ({
      url: () => TG,
      route: async () => {},
      goto: async () => ({ status: () => 410 }),
      waitForTimeout: async () => {},
      evaluate: async () => 'Job not found',
      close: async () => {},
    }),
  };
  const inputLine = `- [ ] ${TG} | Acme | Senior .NET Developer`;
  const result = await processOffer(
    browser,
    inputLine,
    1,
    async () => '---DEAD_POSTING---',
    async (_browser, url) => classifyLiveness({ status: 410, requestedUrl: url, finalUrl: url }),
  );
  assert.equal(result.processed, false);
  assert.equal(result.outcome, 'unconfirmed-dead-posting');
  assert.equal(result.line, inputLine);
});
