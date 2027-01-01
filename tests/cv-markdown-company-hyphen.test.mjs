// tests/cv-markdown-company-hyphen.test.mjs — parseCompanyHeading() must not
// read a spaced hyphen inside a company name as the separator when the heading
// has an em or en dash before the location, and a descriptor after "·" must
// not supply the separator either.
//
// `### Acme - Health — New York, NY` split on the first " - ", so the company
// was "Acme" and the location "Health — New York, NY" (in the ATS export, the
// CV studio and the title checks).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizePandocLine, parseCompanyHeading } from '../lib/cv-markdown.mjs';

const heading = (line) => parseCompanyHeading(normalizePandocLine(line));

test('an em or en dash separator wins over a hyphen inside the company name', () => {
  assert.deepEqual(heading('### Acme - Health — New York, NY'), { company: 'Acme - Health', location: 'New York, NY' });
  assert.deepEqual(heading('### Acme - Health --- New York, NY'), { company: 'Acme - Health', location: 'New York, NY' });
  assert.deepEqual(heading('### Acme - Health -- Remote'), { company: 'Acme - Health', location: 'Remote' });
  assert.deepEqual(heading('### Acme - Health, Inc. – Berlin'), { company: 'Acme - Health, Inc.', location: 'Berlin' });
});

test('a descriptor after · does not supply the separator', () => {
  assert.deepEqual(heading('### Acme - Austin, TX · Series B — fintech'), {
    company: 'Acme',
    location: 'Austin, TX · Series B — fintech',
  });
  assert.deepEqual(heading('### Acme — Austin, TX · Series B — fintech'), {
    company: 'Acme',
    location: 'Austin, TX · Series B — fintech',
  });
  assert.deepEqual(heading('### Acme - Health — New York, NY · Series B – fintech'), {
    company: 'Acme - Health',
    location: 'New York, NY · Series B – fintech',
  });
});

test('a middle dot before the separator stays in the company name', () => {
  assert.deepEqual(heading('### Acme · Labs — Berlin'), { company: 'Acme · Labs', location: 'Berlin' });
  assert.deepEqual(heading('### Acme · Labs - Berlin'), { company: 'Acme · Labs', location: 'Berlin' });
  assert.deepEqual(heading('### Acme · Labs — Berlin · Series B'), { company: 'Acme · Labs', location: 'Berlin · Series B' });
});

test('the spacing around a middle dot in the company name is kept as written', () => {
  assert.deepEqual(heading('### Acme·Labs — Berlin'), { company: 'Acme·Labs', location: 'Berlin' });
  assert.deepEqual(heading('### Acme·Labs - Berlin'), { company: 'Acme·Labs', location: 'Berlin' });
  assert.deepEqual(heading('### Acme·Labs — Berlin · Series B'), { company: 'Acme·Labs', location: 'Berlin · Series B' });
});

test('other headings keep their split', () => {
  assert.deepEqual(heading('### Acme -- Berlin'), { company: 'Acme', location: 'Berlin' });
  assert.deepEqual(heading('### Acme — Berlin'), { company: 'Acme', location: 'Berlin' });
  assert.deepEqual(heading('### Acme - Berlin'), { company: 'Acme', location: 'Berlin' });
  assert.equal(heading('### Acme'), null);
});
