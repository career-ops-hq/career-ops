// tests/browser-extract-jd-html-linear.test.mjs — jdHtmlToText() stripped
// <script>/<style> blocks with a lazy regex `.replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi,' ')`
// and the Workable path stripped <nav>/<header>/<footer> the same way. Both
// rescan to the end of the string at every opener with no closer, so a hostile
// ATS description of repeated unclosed openers is quadratic: measured 15 s at
// 640 KB. providers/_html-to-text.mjs already has a linear block stripper.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { jdHtmlToText, normalizeWorkableJob } from '../browser-extract.mjs';
import { startCpuTimer } from './helpers/cpu-time.mjs';

test('many unclosed script/style openers are stripped in linear time', () => {
  const hostile = '<script x>'.repeat(64000);
  const cpuMs = startCpuTimer();
  const out = jdHtmlToText(hostile);
  const ms = cpuMs();
  assert.ok(ms < 1500, `jdHtmlToText took ${ms}ms of CPU on 640 KB of openers — quadratic`);
  assert.equal(typeof out, 'string');
});

test('an opener with no > across a run of <nav openers is stripped in linear time', () => {
  // The hostile part is a run of <nav openers followed by one > at the end:
  // the lazy regex `[^>]*>` read to the end of the string at every opener.
  const hostile = '<nav '.repeat(40000) + '><p>body</p>';
  const cpuMs = startCpuTimer();
  const out = normalizeWorkableJob({ shortcode: 'abc', title: 'Engineer', description: hostile }, 'abc', 'https://example.com/job');
  const ms = cpuMs();
  assert.ok(ms < 1500, `normalizeWorkableJob took ${ms}ms of CPU on 200 KB of <nav openers — quadratic`);
  assert.equal(typeof out?.text, 'string', 'job should still parse');
});

test('a complete nav/header/footer block is still removed by normalizeWorkableJob', () => {
  const html = '<p>Keep</p><nav>Menu</nav><header>Top</header><footer>Foot</footer><p>End</p>';
  const out = normalizeWorkableJob({ shortcode: 'abc', title: 'Engineer', description: html }, 'abc', 'https://example.com/job');
  assert.ok(out, 'job should parse');
  assert.ok(!out.text.includes('Menu') && !out.text.includes('Top') && !out.text.includes('Foot'), `chrome survived: ${out.text}`);
  assert.ok(out.text.includes('Keep') && out.text.includes('End'), `body lost: ${out.text}`);
});

test('a complete script block is still removed', () => {
  const out = jdHtmlToText('<p>Hi</p><script>alert(1)</script><p>There</p>');
  assert.ok(!out.includes('alert'), 'script body survived');
  assert.ok(out.includes('Hi') && out.includes('There'));
});
