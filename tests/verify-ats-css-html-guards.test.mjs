import test from 'node:test';
import assert from 'node:assert/strict';
import { auditAts } from '../verify-ats.mjs';

const baseHtml = (css, body = '') =>
  `<!DOCTYPE html><html><head><meta charset="UTF-8"><style>${css}</style></head><body>` +
  `<p>jane@example.com +1 415 555 0100 ${'word '.repeat(70)}</p>` +
  `<div class="section-title">Experience</div>` +
  `<div class="section-title">Education</div>` +
  `<div class="section-title">Skills</div>${body}</body></html>`;

test('fractional rem font-size like 0.85rem is not flagged as hidden font-size:0, while 0.0rem is', () => {
  assert.equal(auditAts(baseHtml('p{font-size:0.85rem;}')).issues.some((i) => i.id === 'hidden-text'), false);
  assert.equal(auditAts(baseHtml('p{font-size:0.0rem;}')).issues.some((i) => i.id === 'hidden-text'), true);
});

test('CSS comments and custom properties do not trigger false layout, hidden-text, or font warnings', () => {
  const commented = baseHtml(
    '/* font-size:0; display:none; visibility:hidden; position:absolute; column-count:2; font-family:"Comic Sans MS"; */ body{font-family:Arial;}',
  );
  assert.equal(auditAts(commented).score, 95);
  assert.equal(
    auditAts(baseHtml(':root{--columns:2;}.g{grid-template-columns:1fr 2;}')).issues.some((i) => i.id === 'multi-column'),
    false,
  );
  assert.equal(
    auditAts(baseHtml('.a{column-count:1;}.b{column-count:2;}')).issues.some((i) => i.id === 'multi-column'),
    true,
  );
});

test('section-title extractor handles single-quoted/unquoted class attributes and nested markup', () => {
  const html =
    `<!DOCTYPE html><html><head><meta charset="UTF-8"></head><body>` +
    `<p>jane@example.com +1 415 555 0100 ${'word '.repeat(70)}</p>` +
    `<div class='section-title'><span>Work</span> <strong>Experience</strong></div>` +
    `<div class='section-title'><i>Education</i></div>` +
    `<div class=section-title><b>Skills</b></div></body></html>`;
  assert.equal(auditAts(html).issues.some((i) => i.id === 'section-headings'), false);
});

test('HTML comments cannot masquerade as layout tables, inline hidden text, or UTF-8 meta declarations', () => {
  const html = baseHtml('body{font-family:Arial;}', '<!-- <table></table> <span style="color:#fff"></span> -->')
    .replace('<meta charset="UTF-8">', '<!-- <meta charset="UTF-8"> -->');
  const result = auditAts(html);
  assert.equal(result.issues.some((i) => i.id === 'layout-tables'), false);
  assert.equal(result.issues.some((i) => i.id === 'hidden-text'), false);
  assert.equal(result.issues.some((i) => i.id === 'charset'), true);
});

test('comment and unclosed section-title scanning remains linear on adversarial repeated HTML', () => {
  const t0 = performance.now();
  auditAts('<html><body>' + '<!-- '.repeat(20000) + '<div class="section-title">'.repeat(20000) + '</body></html>');
  assert.ok(performance.now() - t0 < 1000);
});
