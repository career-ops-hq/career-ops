import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyLiveness } from '../liveness-core.mjs';

const FILLER = '\nWe build reliable systems and are looking for engineers to join our team for many years with great benefits, flexible hours and lots of growth. '.repeat(3);
const NOW = new Date('2026-12-03T12:00:00Z');

function classify(body, { requestedUrl = 'https://jobs.example.com/j/1', finalUrl = requestedUrl, applyControls = ['Apply now'] } = {}) {
  return classifyLiveness({ status: 200, requestedUrl, finalUrl, bodyText: `Senior Engineer\n${body}${FILLER}`, applyControls, now: NOW }).result;
}

for (const [label, body, want, opts] of [
  ['a Chinese conditional is not a closure', '如果该职位已关闭，请查看其他职位。', 'active'],
  ['a Chinese conditional with 若 is not a closure', '若此职位已招满，我们会通知您。', 'active'],
  ['a standalone Chinese closure still expires', '该职位已关闭。', 'expired'],
  ['a dated filled-position notice still expires (ISO)', 'The position has been filled on 2026-12-01.', 'expired'],
  ['a dated filled-position notice still expires (day month)', 'The position has been filled on 1 December 2026.', 'expired'],
  ['a channel-qualified fill stays live', 'The position has been filled on LinkedIn, apply here instead.', 'active'],
  ["last year's deadline is not this posting's deadline", "Last year's application deadline: 10 June 2025. Applications for this year's intake are open.", 'active'],
  ['unrelated last-year prose before a past deadline does not hide it', 'Last year we hired 50 engineers. Application deadline: 10 June 2025.', 'expired', { applyControls: [] }],
  ['unrelated last-year prose on the same line does not hide a past deadline', 'Last year we grew 3x; Application deadline: 10 June 2025', 'expired', { applyControls: [] }],
  ["last year's final application deadline stays excluded", "Last year's final application deadline: 10 June 2025.", 'active'],
  ['a current past application deadline still expires', 'Application deadline: 10 June 2025.', 'expired', { applyControls: [] }],
  // The labelled read sits below the apply-control check (#8339): a page that
  // still offers Apply is not closed by its date label alone.
  ['a past deadline with a live Apply control stays active', 'Application deadline: 10 June 2025.', 'active'],
  ['posted metadata then closed-on date with one space expires', 'Posted 27 Oct 2025 Closed on 26 Nov 2025', 'expired'],
  ['posted metadata then closed-on date with two spaces expires', 'Posted 27 Oct 2025  Closed on 26 Nov 2025', 'expired'],
  ['a posted note about another closure stays live', 'Posted a note that the office closed on 26 Nov 2025 for renovations.', 'active'],
  // The date can start on the next line: extracted text keeps the break between
  // "closed on" and its date, and main expired this form while the line-preserving
  // scan first read it as active (CodeRabbit on #8339).
  ['a closure notice wrapped before its date still expires', 'This posting was closed on\n15 December 2020', 'expired'],
  ['a wrapped closure about another subject stays live', 'The office was closed on\n15 December 2020 for renovations.', 'active'],
]) {
  test(label, () => assert.equal(classify(body, opts), want));
}

test('a closure notice on a lost-ID landing page beats sign-in copy', () => {
  const result = classify('This posting is closed. Please sign in to apply.', {
    requestedUrl: 'https://jobs.example.com/jobs/123456',
    finalUrl: 'https://jobs.example.com/jobs/closed',
    applyControls: [],
  });
  assert.equal(result, 'expired');
});

test('a sign-in wall on a lost-ID landing page stays uncertain', () => {
  const result = classify('Please sign in to apply.', {
    requestedUrl: 'https://jobs.example.com/jobs/123456',
    finalUrl: 'https://jobs.example.com/jobs/closed',
    applyControls: [],
  });
  assert.equal(result, 'uncertain');
});
