import { test } from 'node:test';
import assert from 'node:assert/strict';
import { linkedInJobsFromText, planLinkedInImport, linkedInOfferFields } from '../lib/linkedin-import.mjs';

const A = '4000000021';
const B = '4000000022';
const C = '4000000023';
const D = '4000000024';
const E = '4000000025';

test('a job URL followed by a colon in prose still yields the job', () => {
  const text = `Apply here: https://www.linkedin.com/jobs/view/${A}/: see the listing`;
  assert.deepEqual(linkedInJobsFromText(text).map((job) => job.id), [A]);
});

test('a job URL inside parentheses followed by a colon still yields the job', () => {
  const text = `(https://www.linkedin.com/jobs/view/${B}): details below`;
  assert.deepEqual(linkedInJobsFromText(text).map((job) => job.id), [B]);
});

test('a job URL in markdown bold or code style still yields the job', () => {
  const bold = `**https://www.linkedin.com/jobs/view/${C}**`;
  const code = '`https://www.linkedin.com/jobs/view/' + D + '`';
  assert.deepEqual(linkedInJobsFromText(`${bold}\n${code}`).map((job) => job.id), [C, D]);
});

test('the same stripping applies on the link line of a pasted card', () => {
  const text = [
    'Senior Widget Director',
    'Example Corp',
    'Dallas, TX',
    `View job: https://www.linkedin.com/jobs/view/${A}/:`,
  ].join('\n');
  const plan = planLinkedInImport(text, '');
  assert.deepEqual(plan.added.map((job) => job.id), [A]);
  const fields = linkedInOfferFields(text, { id: A });
  assert.deepEqual(fields, {
    title: 'Senior Widget Director',
    company: 'Example Corp',
    location: 'Dallas, TX',
  });
});

test('every trailing mark in the trimming set is dropped from a job URL', () => {
  const text = 'https://www.linkedin.com/jobs/view/' + E + '/),.;:!?]}*`';
  assert.deepEqual(linkedInJobsFromText(text).map((job) => job.id), [E]);
});

test('a long run of trailing marks before a non-mark is scanned without backtracking', () => {
  const text = `https://www.linkedin.com/jobs/view/${E}?trk=${'*'.repeat(50000)}x`;
  assert.deepEqual(linkedInJobsFromText(text).map((job) => job.id), [E]);
});
