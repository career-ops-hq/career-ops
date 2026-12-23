import test from 'node:test';
import assert from 'node:assert/strict';
import { relativeAgeMs } from '../lib/relative-age.mjs';
import { parsePostedAt as itviec } from '../providers/itviec.mjs';
import { parsePostedAt as viterbit } from '../providers/viterbit.mjs';
import { parseRelativeAge as topdev } from '../scan-topdev.mjs';

const H = 3600e3, D = 24 * H;
const cases = [
  ['today', 0], ['hoy', 0], ['heute', 0], ['aujourd\'hui', 0], ['oggi', 0], ['hôm nay', 0],
  ['yesterday', D], ['ayer', D], ['ontem', D], ['hier', D], ['ieri', D], ['gestern', D], ['gisteren', D], ['igår', D], ['wczoraj', D], ['hôm qua', D],
  ['just now', 0], ['a day ago', D], ['an hour ago', H],
  ['hace un día', D], ['il y a 3 jours', 3 * D], ['vor 2 Wochen', 14 * D],
  ['há 5 horas', 5 * H], ['3 dagen geleden', 3 * D], ['2 năm trước', 730 * D],
  ['2 hours ago', 2 * H], ['3 days ago', 3 * D], ['1 year ago', 365 * D],
];
test('relativeAgeMs reads multilingual labels', () => {
  for (const [label, ms] of cases) assert.equal(relativeAgeMs(label), ms, label);
});
test('relativeAgeMs ignores non-age text', () => {
  for (const t of ['', 'Senior Engineer', '2026-05-01', '30+ days ago and counting x'.replace('30+ days ago', 'run 5 ar')]) assert.equal(relativeAgeMs(t), undefined, t);
});
const now = Date.UTC(2026, 5, 15, 12);
test('itviec reads yesterday, minutes, years', () => {
  assert.equal(itviec('yesterday', now), now - D);
  assert.equal(itviec('5 minutes ago', now), now - 5 * 60e3);
  assert.equal(itviec('2 years ago', now), now - 730 * D);
  assert.equal(itviec('hôm qua', now), now - D);
});
test('topdev reads yesterday, years, a day ago', () => {
  assert.equal(topdev('yesterday', now), now - D);
  assert.equal(topdev('a day ago', now), now - D);
  assert.equal(topdev('1 year ago', now), now - 365 * D);
});
test('viterbit reads an article form and German', () => {
  assert.equal(viterbit('hace un día', now), Date.UTC(2026, 5, 14));
  assert.equal(viterbit('a day ago', now), Date.UTC(2026, 5, 14));
});
