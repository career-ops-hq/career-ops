import test from 'node:test';
import assert from 'node:assert/strict';
import { auditAts, extractHeadings, extractVisibleText } from '../verify-ats.mjs';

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

test('unterminated comment scanning remains linear on adversarial repeated HTML', () => {
  const t0 = performance.now();
  auditAts('<html><body>' + '<!-- '.repeat(20000) + '</body></html>');
  assert.ok(performance.now() - t0 < 1000);
});

test('unclosed section-title scanning remains linear on adversarial repeated HTML', () => {
  const t0 = performance.now();
  auditAts('<html><body>' + '<div class="section-title">'.repeat(20000) + '</body></html>');
  assert.ok(performance.now() - t0 < 1000);
});

test('balanced nested section-title scanning remains linear (no per-level subtree rescans)', () => {
  const N = 20000;
  const t0 = performance.now();
  const headings = extractHeadings('<div class="section-title">'.repeat(N) + 'Skills' + '</div>'.repeat(N));
  assert.ok(performance.now() - t0 < 1000);
  assert.ok(headings.includes('skills'));
});

test('a "<!--" inside a <style> string is CSS, not a comment: later multi-column rules still count', () => {
  const html = baseHtml('.a::before{content:"<!--"}').replace('</style>', '</style><style>.cv{column-count:2}</style>');
  assert.equal(auditAts(html).issues.some((i) => i.id === 'multi-column'), true);
});

test('</script-x> and </style-x> are not closing tags', () => {
  const html = baseHtml('body{font-family:Arial;}', '<script>const s="</script-x><table></table>";</script>');
  assert.equal(auditAts(html).issues.some((i) => i.id === 'layout-tables'), false);
});

test('an implicitly closed paragraph heading is still a heading', () => {
  const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"></head><body><p>jane@example.com +1 415 555 0100 ${'word '.repeat(70)}</p>` +
    '<p class="section-title">Experience<p>Details</p><p class="section-title">Education<p>Details</p><p class="section-title">Skills<p>Details</p></body></html>';
  assert.equal(auditAts(html).issues.some((i) => i.id === 'section-headings'), false);
});

test('an unfinished comment in one stylesheet does not consume the next one', () => {
  const html = baseHtml('/*').replace('</style>', '</style><style>.cv{column-count:2}</style>');
  assert.equal(auditAts(html).issues.some((i) => i.id === 'multi-column'), true);
});

test('a style attribute inside a stylesheet comment is not an inline style', () => {
  const html = baseHtml('/* <!-- <span style="color:#fff"> --> */');
  assert.equal(auditAts(html).issues.some((i) => i.id === 'hidden-text'), false);
  const real = baseHtml('body{font-family:Arial;}', '<span style="color:#fff">hidden</span>');
  assert.equal(auditAts(real).issues.some((i) => i.id === 'hidden-text'), true);
});

test('a literal "<" in heading text is text, not a tag that swallows the closing div', () => {
  const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"></head><body><p>jane@example.com +1 415 555 0100 ${'word '.repeat(70)}</p>` +
    '<div class="section-title">Experience (< 10 years)</div><div>x</div><div class="section-title">Education</div><div class="section-title">Skills</div></body></html>';
  assert.equal(auditAts(html).issues.some((i) => i.id === 'section-headings'), false);
  assert.ok(extractHeadings('<div class="section-title">Experience (< 10 years)</div>').some((h) => h.startsWith('experience')));
});

test('style-like text inside a quoted attribute does not make the strip eat real inline styles', () => {
  const body = '<a title="<style>">x</a><span style="color:#fff">hidden</span><a title="</style>">y</a>';
  assert.equal(auditAts(baseHtml('body{font-family:Arial;}', body)).issues.some((i) => i.id === 'hidden-text'), true);
});

test('a "<style>" inside an attribute is not a stylesheet: its text is not read as CSS', () => {
  const body = '<a title="<style>.cv{column-count:2}</style>">x</a>';
  assert.equal(auditAts(baseHtml('body{font-family:Arial;}', body)).issues.some((i) => i.id === 'multi-column'), false);
});

const TABLE = '<table><tr><td>x</td></tr></table>';
const hasLayoutTables = (body) => auditAts(baseHtml('body{font-family:Arial;}', body)).issues.some((i) => i.id === 'layout-tables');

test('comment, script and style openers inside quoted attributes do not hide a real table', () => {
  for (const tag of ['!--', 'script', 'style']) {
    const close = tag === '!--' ? '-->' : `</${tag}>`;
    const open = tag === '!--' ? '<!--' : `<${tag}>`;
    assert.equal(hasLayoutTables(`<a title="${open}">x</a>${TABLE}<a title="${close}">y</a>`), true, tag);
  }
});

test('table-like text inside a quoted attribute or a comment is not a table', () => {
  assert.equal(hasLayoutTables('<a title="<table>">x</a>'), false);
  assert.equal(hasLayoutTables(`<!-- ${TABLE} -->`), false);
  assert.equal(hasLayoutTables(TABLE), true);
});

test('a ">" inside a quoted attribute does not end the tag early in visible text', () => {
  const html = baseHtml('body{}', '<a title="a>b">Visible</a>');
  assert.equal(extractVisibleText(html).includes('b"'), false);
});

test('long runs of unclosed "<" tags are scanned in linear time', () => {
  for (const unit of ['<a ', '<a "', '<div x=', '<style ', '<script ', '<h1 ', '<meta ']) {
    const html = `<html><body><p>jane@example.com +1 415 555 0100</p>${unit.repeat(60000)}`;
    const start = Date.now();
    auditAts(html);
    extractHeadings(html);
    const ms = Date.now() - start;
    assert.ok(ms < 3000, `${JSON.stringify(unit)} took ${ms}ms`);
  }
});

test('document declarations are not visible text, a literal "<" still is', () => {
  for (const decl of ['<!DOCTYPE html>', '<!doctype html>', '<?xml version="1.0"?>', '<![CDATA[ x ]]>']) {
    assert.equal(extractVisibleText(`${decl}<p>Hi</p>`), 'Hi', decl);
  }
  assert.equal(extractVisibleText('<!DOCTYPE html><p>Experience < 10 years</p>'), 'Experience < 10 years');
  assert.equal(extractVisibleText('<p>5 < 10 > 3</p>'), '5 < 10 > 3');
});

test('a doctype does not add to the visible-text length that earns the text-layer points', () => {
  const body = `<p>${'x'.repeat(290)}</p>`;
  const withDoctype = `<!DOCTYPE html>${body}`;
  assert.equal(extractVisibleText(withDoctype).length, 290);
});

test('declarations end where the HTML tokenizer ends them, by type', () => {
  const visible = (html) => extractVisibleText(html);
  // DOCTYPE: the first ">" ends it, even inside a quoted identifier.
  assert.equal(visible('<!DOCTYPE html PUBLIC "a>b"><p>Hi</p>'), 'b"> Hi');
  assert.equal(visible("<!DOCTYPE html SYSTEM 'a>b'><p>Hi</p>"), "b'> Hi");
  // Bogus comments: <!x>, <?xml ...>, and CDATA outside SVG/MathML end at the first ">".
  assert.equal(visible('<!ELEMENT x "a>b"><p>Hi</p>'), 'b"> Hi');
  assert.equal(visible('<?xml version="1.0"?><p>Hi</p>'), 'Hi');
  assert.equal(visible('<![CDATA[ a > b ]]><p>Hi</p>'), 'b ]]> Hi');
  // CDATA inside SVG/MathML runs to "]]>".
  assert.equal(visible('<p>A</p><svg><![CDATA[ a > b ]]></svg><p>B</p>'), 'A B');
  assert.equal(visible('<p>A</p><math><![CDATA[ a > b ]]></math><p>B</p>'), 'A B');
  // With no ">" the rest of the input is the comment.
  assert.equal(visible('<p>A</p><!x B C'), 'A');
  assert.equal(visible('<p>A</p><svg><![CDATA[ B C'), 'A');
});

test('abrupt and bang-terminated comments end like the tokenizer says', () => {
  assert.equal(extractVisibleText('<p>A</p><!--><p>B</p>'), 'A B');
  assert.equal(extractVisibleText('<p>A</p><!---><p>B</p>'), 'A B');
  assert.equal(extractVisibleText('<p>A</p><!-- hidden --!><p>B</p>'), 'A B');
  assert.equal(extractVisibleText('<p>A</p><!-- hidden --><p>B</p>'), 'A B');
});

test('long runs of unfinished declarations are scanned in linear time', () => {
  for (const unit of ['<!', '<?', '<!x ', '<?x ', '<![CDATA[ ', '<!DOCTYPE "', '<!-- ', '<!--! ', '<svg><![CDATA[ ']) {
    const html = `<html><body><p>jane@example.com +1 415 555 0100</p>${unit.repeat(60000)}`;
    const start = Date.now();
    extractVisibleText(html);
    auditAts(html);
    const ms = Date.now() - start;
    assert.ok(ms < 3000, `${JSON.stringify(unit)} took ${ms}ms`);
  }
});

test('many unclosed CDATA starts followed by one far ">" stay linear', () => {
  const html = `<p>jane@example.com +1 415 555 0100</p>${'<![CDATA[ x '.repeat(60000)}>`;
  const start = Date.now();
  extractVisibleText(html);
  auditAts(html);
  const ms = Date.now() - start;
  assert.ok(ms < 3000, `took ${ms}ms`);
});

test('tags are read as the HTML tokenizer reads them', () => {
  const v = extractVisibleText;
  // A "/" inside an unquoted value is part of the value: <svg> is not self-closing,
  // so the CDATA after it is a section that runs to "]]>".
  assert.equal(v('<p>A</p><svg x=a/><![CDATA[ q > r ]]></svg><p>B</p>'), 'A B');
  // A real "/>" does self-close, so the CDATA is a bogus comment ending at the first ">".
  assert.equal(v('<p>A</p><svg x="a"/><![CDATA[ q > r ]]><p>B</p>'), 'A r ]]> B');
  // A quote opens a value only straight after "=".
  assert.equal(v("<a b'c>X</a>"), 'X');
  assert.equal(v('<a x=y"z>X</a>'), 'X');
  assert.equal(v('<a x = "a>b">X</a>'), 'X');
  // A tag the input ends inside is dropped with the rest of the input.
  assert.equal(v('<p>A</p><a href="x'), 'A');
  // "</>" is ignored and "</ x>" is a bogus comment.
  assert.equal(v('<p>A</p></><p>B</p>'), 'A B');
  assert.equal(v('A</ b>B'), 'A B');
});

test('script and text-mode elements follow the tokenizer', () => {
  const v = extractVisibleText;
  assert.equal(v('<script><!-- <script> </script> --></script><p>X</p>'), 'X');
  assert.equal(v('<script>var a = "</scripty>";</script><p>X</p>'), 'X');
  assert.equal(v('<script>a</script >b'), 'b');
  assert.equal(v('<title>t <b> u</title><p>X</p>').includes('<b>'), true);
  assert.equal(hasLayoutTables('<textarea><table></textarea>'), false);
  assert.equal(hasLayoutTables(`<textarea>x</textarea>${TABLE}`), true);
});

test('tags and script escapes stay linear', () => {
  for (const unit of ['<a x=', '<a x="', "<a x='", '<a /', '<script><!-- ', '<script><!-- <script> ', '<textarea>', '<title>']) {
    const html = `<html><body><p>jane@example.com +1 415 555 0100</p>${unit.repeat(60000)}`;
    const start = Date.now();
    extractVisibleText(html);
    auditAts(html);
    const ms = Date.now() - start;
    assert.ok(ms < 3000, `${JSON.stringify(unit)} took ${ms}ms`);
  }
});

test('script escapes end on "-->" only, "--!>" closes a comment and not script text', () => {
  const v = extractVisibleText;
  assert.equal(v('<script><!-- <script> --!> </script> x</script><p>X</p>'), 'X');
  assert.equal(v('<script><!-- --> </script><p>X</p>'), 'X');
  assert.equal(v('<script><!-- <script> --> </script><p>X</p>'), 'X');
  assert.equal(v('<script><!--> </script><p>X</p>'), 'X');
  assert.equal(v('<script><!---> </script><p>X</p>'), 'X');
  assert.equal(v('<script><!-- <script> </script> --> </script>x<p>X</p>'), 'x X');
});

test('many closed script, style and text-mode elements stay linear, with or without a far "<"', () => {
  for (const unit of ['<script>x</script>', '<script><!-- x </script>', '<style>x</style>', '<!-- x -->']) {
    for (const tail of ['', '<']) {
      const html = `<html><body><p>jane@example.com +1 415 555 0100</p>${unit.repeat(60000)}${tail}`;
      const start = Date.now();
      extractVisibleText(html);
      auditAts(html);
      const ms = Date.now() - start;
      assert.ok(ms < 3000, `${JSON.stringify(unit)} + ${JSON.stringify(tail)} took ${ms}ms`);
    }
  }
});
