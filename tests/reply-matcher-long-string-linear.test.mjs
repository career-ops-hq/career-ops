// tests/reply-matcher-long-string-linear.test.mjs
// For a tracker company with a legal form ("Acme Inc."), the matcher removes web
// and mail addresses from the mail before it looks for "Acme". The sender writes
// that mail, so a long string without a space (a tracking code, encoded text, a
// Chinese paragraph) must cost linear time. Before, the search started again at
// each character of it: 20,000 characters took seconds for every such row.
//
// Run:  node --test tests/reply-matcher-long-string-linear.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { checkCompanyMatch, matchCandidates } from '../reply-matcher.mjs';

// Ten times the input may take ten times as long, not a hundred. A slow runner
// alone does not fail it: the large run must also take over a second.
function assertLinear(label, run, small, large) {
  const time = (n) => {
    const started = performance.now();
    run(n);
    return performance.now() - started;
  };
  const smallRun = Math.max(time(small), 1);
  const largeRun = time(large);
  assert.ok(largeRun < 1000 || largeRun / smallRun < 40,
    `${label} scaled superlinearly: ${Math.round(smallRun)} ms for ${small}, ${Math.round(largeRun)} ms for ${large}`);
}

test('a long string without spaces is searched for addresses in linear time', () => {
  for (const [label, unit] of [
    ['letters', 'a'],
    ['digits', '1'],
    ['encoded text', 'aB3/x+Z9'],
    ['percent codes', '%3D'],
    ['dots', '.'],
    ['one-letter labels', 'a.'],
    ['numeric labels', '1.'],
    ['at signs', '@'],
    ['dashes', '-'],
    ['schemes without a slash', 'a:'],
    ['slashes', '://'],
    ['opening brackets', '('],
    ['hosts joined by a plus', '1.bb+'],
    ['hosts joined by an underscore', '中.bb_'],
    ['hosts with a port', 'aa.bb:1.'],
    ['ports without a host', ':1.1.'],
    ['Chinese text', '中'],
    ['Korean text', '가'],
    ['combining marks', '\u0301'],
  ]) {
    const build = (n) => unit.repeat(Math.ceil(n / unit.length));
    assertLinear(label, (n) => checkCompanyMatch(build(n), 'Acme Inc.'), 3000, 30000);
    assertLinear(`${label}, then an at sign`, (n) => checkCompanyMatch(`${build(n)}@`, 'Acme Inc.'), 3000, 30000);
  }
});

test('one mail is prepared once, not once for every tracker row', () => {
  const candidate = {
    message_id: 'm-1',
    from: 'Jobs <no-reply@mail.example>',
    subject: 'Your application',
    body_snippet: `Open https://jobs.example/ or use this code: ${'a'.repeat(20000)}`,
  };
  const time = (legalForm) => {
    const apps = Array.from({ length: 200 }, (_, i) => (
      { num: i + 1, company: `Firm${i}${legalForm}`, role: 'Data Analyst', status: 'Applied', notes: '' }));
    const started = performance.now();
    const [result] = matchCandidates([candidate], apps);
    assert.deepEqual(result.signals, ['no-match']);
    return performance.now() - started;
  };
  // Rows without a legal form never look for addresses. Both runs are on the
  // same machine, so a slow one alone does not fail this.
  const plain = Math.max(time(''), 1);
  const withLegalForm = time(' Inc.');
  assert.ok(withLegalForm < 1000 || withLegalForm / plain < 5,
    `200 rows took ${Math.round(plain)} ms, and ${Math.round(withLegalForm)} ms with a legal form`);
});

test('mails read one after another keep their own words', () => {
  const apps = [{ num: 1, company: 'Acme Inc.', role: 'Data Analyst', status: 'Applied', notes: '' }];
  const mail = (i) => ({
    message_id: `m-${i}`,
    from: `Jobs <no-reply@mail${i}.example>`,
    subject: `Update ${i}`,
    body_snippet: i % 2 ? `Thanks for applying to Acme, reference ${i}` : `See https://acme.example/${i}`,
  });
  const results = matchCandidates(Array.from({ length: 12 }, (_, i) => mail(i)), apps);
  assert.deepEqual(results.map(result => result.application_num), Array.from({ length: 12 }, (_, i) => (i % 2 ? 1 : null)));
});

test('a name inside an address does not count, a name beside one does', () => {
  for (const [text, expected] of [
    // Inside an address.
    ['Write to acme@mail.example', false],
    ['Write to jobs+acme@mail.example, please', false],
    ['See (www.acme.example) for details', false],
    ['See "acme.example/jobs?a=1,2;b=3" for details', false],
    ['See https://192.0.2.1/a,acme;acme', false],
    ['See jobs@mail.example,acme.example;https://192.0.2.1/acme', false],
    ['See 1https://192.0.2.1/acme', false],
    ['See jobs.example:https://192.0.2.1/acme', false],
    // Right behind another host or its port, without a space.
    ['See 1.example-https://192.0.2.1/acme', false],
    ['See jobs.example:8443acme.example', false],
    ['See jobs.example:8443.acme.example', false],
    ['See jobs.example:8443.1.acme.example', false],
    ['See jobs.example:8443-acme.example', false],
    ['See jobs.example_acme.example', false],
    // Beside an address.
    ['Acme,jobs@mail.example', true],
    ['jobs@mail.example;Acme', true],
    ['Acme <jobs@mail.example>', true],
    ['"Acme"(https://jobs.example/apply)', true],
    ['https://jobs.example/apply\nAcme', true],
    ['Acme/jobs.example', true],
    ['@Acme', true],
    ['Acme@ jobs', true],
    ['Acme... thanks', true],
    ['e.g. Acme', true],
  ]) {
    assert.equal(checkCompanyMatch(text, 'Acme Inc.'), expected, JSON.stringify(text));
  }
});

test('of a scheme name over 128 characters, the start stays as words', () => {
  const url = (length) => `acme-${'x'.repeat(length - 5)}://192.0.2.1/globex`;
  assert.equal(checkCompanyMatch(url(128), 'Acme Inc.'), false);
  assert.equal(checkCompanyMatch(url(140), 'Acme Inc.'), true);
  assert.equal(checkCompanyMatch(url(140), 'Globex Inc.'), false);
});
