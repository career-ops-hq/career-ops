// tests/cv-markdown-linked-company.test.mjs — lib/cv-markdown.mjs reads a
// linked company heading (`### [Acme](https://acme.example) — Remote`) as its
// link text, as cv-title-check.mjs does since #8515.
//
// parseCompanyHeading() kept the link markup in the company name, so the ATS
// plain-text export wrote "Senior Engineer at [Acme](https://acme.example)"
// into text meant for pasting into an application form, and the web CV
// studio listed the company as the raw markup.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as cvMarkdown from '../lib/cv-markdown.mjs';
import { formatAtsText, parseCvMarkdown } from '../scripts/export-ats-text.mjs';

// A core-only checkout has no web/, so the CV studio's reader loads only when
// it is there (#3269).
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const WEB = existsSync(join(ROOT, 'web', 'src'));
const NO_WEB = !WEB && 'web/ is not present in this checkout';
const { parseBaseCv } = WEB
  ? await import(pathToFileURL(join(ROOT, 'web', 'src', 'lib', 'cv-studio', 'base-cv.mjs')).href)
  : {};

const { normalizePandocLine, parseCompanyHeading } = cvMarkdown;
const heading = (line) => parseCompanyHeading(normalizePandocLine(line));

const CV = [
  '# Jane Doe',
  '',
  '## Experience',
  '',
  '### [Acme](https://acme.example) — Remote',
  '**Senior Engineer**',
  '2022 – Present',
  '- Built the billing platform.',
  '',
  '### Globex — Berlin',
  '**Engineer**',
  '2019 – 2022',
  '- Ran the data pipelines.',
  '',
].join('\n');

test('a linked company heading is read as its link text', () => {
  assert.deepEqual(heading('### [Acme](https://acme.example) — Remote'), { company: 'Acme', location: 'Remote' });
  assert.deepEqual(heading('### [Acme](https://acme.example "Acme - home") -- Remote'), { company: 'Acme', location: 'Remote' });
  assert.deepEqual(heading('### [Acme](https://en.wikipedia.org/wiki/Acme_(company)) — New York, NY'), { company: 'Acme', location: 'New York, NY' });
  assert.deepEqual(heading('### **[Acme Health](https://acme.example)** --- New York, NY · Series B'), { company: 'Acme Health', location: 'New York, NY · Series B' });
  assert.deepEqual(heading('### Acme — [Remote](https://acme.example/remote)'), { company: 'Acme', location: 'Remote' });
  assert.equal(cvMarkdown.stripMarkdownLinks('[Acme](https://acme.example) and [Globex](https://globex.example)'), 'Acme and Globex');
});

test('a link after a literal backslash is still a link', () => {
  // `\\` is a literal backslash; only an odd run of backslashes escapes a bracket.
  assert.deepEqual(heading('### \\\\[Acme](https://acme.example) — Remote'), { company: '\\Acme', location: 'Remote' });
  assert.deepEqual(heading('### [Acme\\\\](https://acme.example) — Remote'), { company: 'Acme\\', location: 'Remote' });
  assert.equal(cvMarkdown.stripMarkdownLinks('\\\\[Acme](https://acme.example)'), '\\\\Acme');
  // Three: a literal backslash, then an escaped bracket.
  assert.deepEqual(heading('### \\\\\\[Acme\\](https://acme.example) — Remote'), { company: '\\[Acme](https://acme.example)', location: 'Remote' });
});

test('a link label keeps a trailing # or {…}, and the heading still drops its own', () => {
  assert.deepEqual(heading('### Acme — [Remote #](https://acme.example)'), { company: 'Acme', location: 'Remote #' });
  assert.deepEqual(heading('### Acme — [Remote {US}](https://acme.example)'), { company: 'Acme', location: 'Remote {US}' });
  assert.deepEqual(heading('### Acme — [Remote #](https://acme.example) ##'), { company: 'Acme', location: 'Remote #' });
  assert.deepEqual(heading('### [Acme](https://acme.example) — Remote ##'), { company: 'Acme', location: 'Remote' });
  assert.deepEqual(heading('### [Acme](https://acme.example) — Remote {#acme}'), { company: 'Acme', location: 'Remote' });
});

test('control: brackets without a link and plain headings stay as written', () => {
  assert.deepEqual(heading('### [Acme Labs] — Berlin'), { company: '[Acme Labs]', location: 'Berlin' });
  assert.deepEqual(heading('### Acme — Remote'), { company: 'Acme', location: 'Remote' });
  assert.equal(heading('### [Acme](https://acme.example)'), null, 'a heading without a separator is still not an entry');
  assert.deepEqual(heading('### Acme [EU] (Holdings) — Berlin'), { company: 'Acme [EU] (Holdings)', location: 'Berlin' });
  // Escaped brackets are literal text in Markdown, not a link.
  assert.deepEqual(heading('### \\[Acme\\](https://acme.example) — Remote'), { company: '[Acme](https://acme.example)', location: 'Remote' });
});

test('the ATS plain-text export names the company without link markup', () => {
  const text = formatAtsText(parseCvMarkdown(CV), { section: 'experience' });
  assert.match(text, /^Senior Engineer at Acme, Remote \(2022 - Present\)$/m);
  assert.match(text, /^Engineer at Globex, Berlin \(2019 - 2022\)$/m);
  assert.doesNotMatch(text, /\]\(/);
});

test('the web CV studio lists the company by its link text', { skip: NO_WEB }, () => {
  assert.deepEqual(parseBaseCv(CV, cvMarkdown).entries.map((entry) => entry.company), ['Acme', 'Globex']);
});
