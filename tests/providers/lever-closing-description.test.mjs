import assert from 'node:assert/strict';
import { test } from 'node:test';

import { normalizeLeverJob } from '../../browser-extract.mjs';
import { leverDescription } from '../../providers/lever.mjs';

const url = 'https://jobs.lever.co/example/engineer';

test('Lever retains HTML-only closing copy after the intro and requirements', () => {
  const posting = {
    descriptionPlain: 'Build services.',
    lists: [{ text: 'Requirements', content: '<p>Node.js experience.</p>' }],
    additionalPlain: '  ',
    additional: '<p>Visa sponsorship &amp; relocation offered.</p>',
  };
  const closing = 'Visa sponsorship & relocation offered.';
  for (const text of [leverDescription(posting), normalizeLeverJob(posting, url)?.text]) {
    assert.match(text, /Build services\.[\s\S]*Requirements[\s\S]*Node\.js experience\./);
    assert.ok(text.endsWith(closing));
  }
});

test('Lever prefers non-empty plain closing copy without duplicating the HTML', () => {
  const posting = { additionalPlain: 'Closing text.', additional: '<p>Alternate HTML.</p>' };
  assert.equal(leverDescription(posting), 'Closing text.');
  assert.equal(normalizeLeverJob(posting, url)?.text, 'Closing text.');
});
