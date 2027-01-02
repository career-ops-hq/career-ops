// tests/cover-letter-greeting.test.mjs: the greeting line of a cover letter, and
// field values that contain the template's own tokens.
//
// Run:  node --test tests/cover-letter-greeting.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { ROOT, NODE } from './helpers.mjs';
import { buildHtml } from '../generate-cover-letter.mjs';

const letter = (fields = {}) => buildHtml({
  candidate: { name: 'Jane Doe' },
  letter: { role_title: 'Head of Applied AI', opening: 'Opening sentence.', profile_intro: 'Profile intro.', ...fields },
});

test('the greeting prints above the opening', () => {
  assert.match(letter({ greeting: 'Dear Hiring Manager,' }),
    /<p class="greeting">Dear Hiring Manager,<\/p>\s*<p>Opening sentence\.<\/p>/);
});

test('the greeting is HTML-escaped', () => {
  assert.ok(letter({ greeting: 'Dear <O\'Brien> & "Co",' })
    .includes('<p class="greeting">Dear &lt;O&#39;Brien&gt; &amp; &quot;Co&quot;,</p>'));
});

test('a letter with no greeting prints no greeting line and no token', () => {
  const html = letter();
  assert.ok(html.includes('Opening sentence.'));
  assert.doesNotMatch(html, /class="greeting"|\{\{/);
});

test('a template token inside a field value stays as written', () => {
  // Both tokens are ones the template fills, so a second pass would blank them.
  const opening = 'See {{FOOTNOTES_BLOCK}} and {{CLOSING_BLOCK}} markers.';
  const html = letter({ opening });
  assert.ok(html.includes(opening));
  assert.ok(html.includes('Jane Doe') && html.includes('Head of Applied AI'));
});

test('--help documents --format and --report', () => {
  const run = spawnSync(NODE, [join(ROOT, 'generate-cover-letter.mjs'), '--help'], { encoding: 'utf8', timeout: 60_000 });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /\[--format letter\|a4\]/);
  assert.match(run.stdout, /--report/);
});
