// tests/cover-footnote-url-scheme.test.mjs — a footnote URL in the cover-letter
// payload is written into an <a href="..."> in the generated HTML. The CV
// builder runs every URL through its scheme allowlist (build-cv-html.mjs
// normalizeUrl: mailto/tel/http/https only, javascript:/data: rejected); the
// cover-letter footnote path only ran escapeHtml(), so a javascript: or data:
// URL built an anchor that executes when the HTML is viewed/printed in a
// browser context (the tailoring model writes footnote URLs from the posting).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildHtml } from '../generate-cover-letter.mjs';

const payloadWithFootnoteUrl = (url) => ({
  candidate: { name: 'Jane Doe' },
  letter: {
    role_title: 'Engineer',
    opening: 'Hi',
    profile_intro: 'Intro',
    footnotes: [{ marker: '1', text: 'Source', url }],
  },
});

test('a footnote URL with a script-bearing scheme is not emitted as an anchor href', () => {
  for (const url of [
    'javascript:alert(document.domain)',
    'JAVASCRIPT:alert(1)',
    '  javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
  ]) {
    const html = buildHtml(payloadWithFootnoteUrl(url));
    assert.doesNotMatch(
      html,
      /href="\s*(?:javascript|data|vbscript):/i,
      `disallowed scheme reached an href for ${JSON.stringify(url)}`,
    );
    // No off-scheme anchor either: the URL text remains as escaped text only.
    assert.ok(!html.includes('href="' + url + '"'), `raw url href emitted for ${JSON.stringify(url)}`);
  }
});

test('a normal https footnote URL is still rendered as a link', () => {
  const html = buildHtml(payloadWithFootnoteUrl('https://example.com/report'));
  assert.match(html, /<a href="https:\/\/example\.com\/report">https:\/\/example\.com\/report<\/a>/);
});

test('a footnote URL without a scheme still gets https:// like the CV builder', () => {
  const html = buildHtml(payloadWithFootnoteUrl('example.com/report'));
  assert.match(html, /href="https:\/\/example\.com\/report"/);
});
