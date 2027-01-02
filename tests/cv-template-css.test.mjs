// tests/cv-template-css.test.mjs: CSS rules the shipped CV, résumé and cover
// letter templates must keep.
//
// They are read from the source because their effect depends on the fonts
// installed where the PDF is made, so a rendered check would pass on one machine
// and fail on the next. cv-cjk-pdf-font.test.mjs covers the order of the faces.
//
// Run:  node --test tests/cv-template-css.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (name) => readFileSync(new URL(`../templates/${name}`, import.meta.url), 'utf8');

// Every declaration of the rules that list `selector`, as one string.
function declarations(html, selector) {
  const css = html.replace(/\/\*[\s\S]*?\*\//g, '');
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, selectors]) => selectors.split(',').some((s) => s.trim().replace(/\s+/g, ' ') === selector))
    .map(([, , body]) => body.replace(/\s+/g, ' '))
    .join(' ');
}

// Headless Chromium prints fi, fl and ffi as single ligature glyphs, and a
// résumé parser then reads "verification" as "veriﬁcation".
for (const name of ['cover-letter-template.html', 'cv-template.html', 'resume-template.html']) {
  test(`${name} turns ligatures off for all text`, () => {
    for (const selector of ['*', 'body']) {
      const css = declarations(read(name), selector);
      assert.match(css, /font-variant-ligatures: none;/, selector);
      assert.match(css, /font-feature-settings: "liga" 0, "clig" 0, "dlig" 0;/, selector);
    }
  });
}

for (const name of ['cv-template.html', 'resume-template.html']) {
  const html = read(name);

  // The bundled web fonts are Latin only. Without a named system face, Japanese
  // and Chinese text prints as empty boxes.
  test(`${name} names Japanese and Simplified Chinese system fonts`, () => {
    assert.match(declarations(html, 'html[lang="ja"] body'), /font-family:[^;]*'Noto Sans CJK JP'/);
    for (const part of ['body', '.contact-row']) {
      assert.match(declarations(html, `html[lang="zh-CN"] ${part}`), /font-family:[^;]*'Noto Sans CJK SC'/, part);
    }
  });

  test(`${name} breaks Chinese lines strictly and wraps long mixed words`, () => {
    const css = declarations(html, 'html[lang="zh-CN"] body');
    assert.match(css, /line-break: strict;/);
    assert.match(css, /overflow-wrap: break-word;/);
  });

  // The photo is opt-in (#264): build-cv-html.mjs fills the slot only when the
  // profile names one. profile-photo.test.mjs covers that side.
  test(`${name} floats an optional photo from a slot before the header`, () => {
    assert.match(declarations(html, '.cv-photo'), /float: right;/);
    assert.match(declarations(html, 'html[lang="ar"] .cv-photo'), /float: left;/);
    assert.match(html, /\{\{PHOTO\}\}\s*<!-- HEADER -->/);
    assert.doesNotMatch(html, /<img[^>]*cv-photo/);
  });
}

test('resume-template.html keeps skill labels out of the Chinese heading font', () => {
  const html = read('resume-template.html');
  assert.match(declarations(html, 'html[lang="zh-CN"] .section-title'), /'Space Grotesk'/);
  for (const label of ['.competency-tag', '.skill-category']) {
    assert.doesNotMatch(declarations(html, `html[lang="zh-CN"] ${label}`), /'Space Grotesk'/, label);
  }
});
