// tests/pdf-markdown-links.test.mjs — a markdown link in CV text prints as a
// link, not as raw `[label](address)`. Tailored payloads copy cv.md prose,
// build-cv-html.mjs escapes it, and normalizeTextForATS already converts the
// bold and italic markers left in it; links were the marker it missed.
//
// Run:  node --test tests/pdf-markdown-links.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeTextForATS } from '../generate-pdf.mjs';

const convert = (html) => normalizeTextForATS(html).html;

test('web and mail links become anchors and are counted', () => {
  const { html, replacements } = normalizeTextForATS(
    '<p>Built [Acme](https://acme.example) and [mail](mailto:jane@example.com).</p>');
  assert.equal(html, '<p>Built <a href="https://acme.example">Acme</a> and <a href="mailto:jane@example.com">mail</a>.</p>');
  assert.equal(replacements['markdown-link'], 2);
});

test('an address is never rewritten by the other text rules', () => {
  for (const url of [
    'https://acme.example/?q=_a_&amp;r=1',
    'https://acme.example/a–b—c',
    'https://acme.example/go-to-market',
    'https://acme.example/**x**',
    'https://acme.example/Foo_(bar)',
  ]) {
    assert.equal(convert(`<p>[Acme](${url})</p>`), `<p><a href="${url}">Acme</a></p>`);
  }
});

test('the label still gets every text rule', () => {
  assert.equal(convert('<p>[**Acme** — B2B](https://acme.example)</p>'),
    '<p><a href="https://acme.example"><strong>Acme</strong> - B2B</a></p>');
  assert.equal(convert('<p>**[Acme](https://acme.example)**</p>'),
    '<p><strong><a href="https://acme.example">Acme</a></strong></p>');
});

test('text already inside a link keeps the label only', () => {
  assert.equal(convert('<a href="https://x.example">see [Acme](https://acme.example)</a> [B](https://b.example)'),
    '<a href="https://x.example">see Acme</a> <a href="https://b.example">B</a>');
});

test('any other target, an image and plain brackets stay as written', () => {
  for (const s of ['[x](javascript:alert(1))', '[x](data:text/html,hi)', '[x](docs/a.md)', '![logo](https://a.example/l.png)', 'arr[i](n)', '[note] (2024)']) {
    assert.equal(convert(`<p>${s}</p>`), `<p>${s}</p>`);
  }
});

test('an address cannot break out of the attribute', () => {
  const s = '[x](https://a.example/"onclick="y)';
  assert.equal(convert(`<p>${s}</p>`), `<p>${s}</p>`);
});

test('elements that show markup as text are left alone', () => {
  const s = '<title>[Acme](https://acme.example)</title>';
  assert.equal(convert(s), s);
});

test('a stray anchor inside a title does not switch off later links', () => {
  assert.equal(
    convert('<title>CV <a></title><p>[Acme](https://acme.example)</p>'),
    '<title>CV <a></title><p><a href="https://acme.example">Acme</a></p>',
  );
});
