// tests/strip-tracking-params.test.mjs — pipeline rows carry no click tracking.
//
// stripTrackingParams (url-key.mjs) drops the TRACKING_PARAMS names and a
// `source`/`src`/`ref` whose value names a referral channel, and leaves every
// other part of the URL as written. formatPipelineOffer (scan.mjs) applies it,
// so a scanned row is written without them. Dedup must not notice: the
// stripped and unstripped spellings share one canonicalJobKey and one
// normalizeUrl key wherever they shared one before.
//
// Run:  node --test tests/strip-tracking-params.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stripTrackingParams, canonicalJobKey } from '../url-key.mjs';
import { formatPipelineOffer } from '../scan.mjs';

const STRIPPED = [
  ['utm params', 'https://jobs.example.com/j/7?utm_source=li&utm_medium=social&utm_campaign=x', 'https://jobs.example.com/j/7'],
  ['greenhouse gh_src, gh_jid kept', 'https://job-boards.greenhouse.io/acme/jobs/123?gh_jid=123&gh_src=abc', 'https://job-boards.greenhouse.io/acme/jobs/123?gh_jid=123'],
  ['workday source=LinkedIn', 'https://acme.wd5.myworkdayjobs.com/Ext/job/Remote/Eng_R1?source=LinkedIn', 'https://acme.wd5.myworkdayjobs.com/Ext/job/Remote/Eng_R1'],
  ['numbered channel value', 'https://acme.wd1.myworkdayjobs.com/Ext/job/X_R2?source=Linkedin1', 'https://acme.wd1.myworkdayjobs.com/Ext/job/X_R2'],
  ['ashby src with an encoded board label', 'https://jobs.ashbyhq.com/acme/aabf9a4b-18ef-4932-ac20-4ed07eacd6ca?src=Job+Boards%3A+LinkedIn', 'https://jobs.ashbyhq.com/acme/aabf9a4b-18ef-4932-ac20-4ed07eacd6ca'],
  ['ref naming a board', 'https://acme.com/careers/job?gh_jid=55&ref=trueup', 'https://acme.com/careers/job?gh_jid=55'],
  ['functional params keep order and encoding', 'https://jobs.example.com/d?jobId=9&source=linkedin&lang=en-us&q=a%20b', 'https://jobs.example.com/d?jobId=9&lang=en-us&q=a%20b'],
  ['fragment survives', 'https://jobs.example.com/d?utm_source=x#apply', 'https://jobs.example.com/d#apply'],
  ['tracking in the fragment stays, tracking in the query goes', 'https://jobs.example.com/d?utm_source=x#apply?utm_medium=y', 'https://jobs.example.com/d#apply?utm_medium=y'],
];

for (const [name, input, expected] of STRIPPED) {
  test(`stripTrackingParams strips: ${name}`, () => {
    assert.equal(stripTrackingParams(input), expected);
  });
}

const UNCHANGED = [
  ['ashby source id', 'https://jobs.ashbyhq.com/acme/1b2c?source=rLVNdemx1O'],
  ['a board-specific src value', 'https://jobs.example.com/j/7?src=board'],
  ['source naming something that is not a channel', 'https://jobs.example.com/j/7?source=alert'],
  ['a second question mark makes the query ambiguous', 'https://jobs.slalom.com/en_US/careersmarketplace/JobDetail?jobId=3522?source=LinkedIn&src=LinkedIn'],
  ['no query', 'https://jobs.example.com/j/7'],
  ['a question mark inside the fragment is not a query', 'https://jobs.example.com/j#apply?step=1&utm_source=x'],
  ['unknown params', 'https://careers.footlocker.com/jobs/72655?lang=en-us&iis=Job%2BBoard&iisn=LinkedIn'],
  ['a local JD reference', 'local:jds/acme-eng.md'],
  ['not a URL', 'N/A'],
];

for (const [name, input] of UNCHANGED) {
  test(`stripTrackingParams leaves alone: ${name}`, () => {
    assert.equal(stripTrackingParams(input), input);
  });
}

test('stripping never changes the dedup key', () => {
  for (const [, input, expected] of STRIPPED) {
    assert.equal(canonicalJobKey(expected), canonicalJobKey(input), input);
  }
});

test('formatPipelineOffer writes the URL without tracking params', () => {
  const line = formatPipelineOffer({
    url: 'https://acme.wd5.myworkdayjobs.com/Ext/job/Remote/Eng_R1?source=LinkedIn&utm_medium=x',
    company: 'Acme',
    title: 'Engineer',
  });
  assert.equal(line, '- [ ] https://acme.wd5.myworkdayjobs.com/Ext/job/Remote/Eng_R1 | Acme | Engineer');
});
