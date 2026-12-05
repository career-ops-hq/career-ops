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

const ids = (html) => auditAts(html).issues.map((i) => i.id);

test('a self-closed SVG or MathML style/script does not open a raw-text element, an HTML one still does', () => {
  const v = extractVisibleText;
  assert.equal(v('<svg><style/></svg><p>X</p>'), 'X');
  assert.equal(v('<svg><script/></svg><p>X</p>'), 'X');
  assert.equal(v('<math><style/></math><p>X</p>'), 'X');
  assert.equal(v('<style/>x</style><p>X</p>'), 'X');
  assert.equal(v('<script/>x</script><p>X</p>'), 'X');
  // Inside an integration point the children are HTML again.
  assert.equal(v('<svg><foreignObject><style/>x</style></foreignObject></svg><p>X</p>'), 'X');
});

test('title, textarea and other text-mode elements are only text mode in HTML content', () => {
  const v = extractVisibleText;
  // Foreign elements: no RCDATA, so an unclosed one cannot swallow the rest.
  assert.equal(v('<svg><textarea>a</svg><p>X</p>'), 'a X');
  assert.equal(v('<svg><title>a</svg><p>X</p>'), 'a X');
  assert.equal(v('<math><title>a</math><p>X</p>'), 'a X');
  assert.equal(v('<svg><xmp>a</svg><p>X</p>'), 'a X');
  assert.equal(v('<svg><iframe>a</svg><p>X</p>'), 'a X');
  // HTML again: after a breakout tag, inside foreignObject and inside desc/title.
  assert.equal(v('<svg><p><textarea>a</svg><p>X</p>'), 'a</svg><p>X</p>');
  assert.equal(v('<svg><foreignObject><textarea>a</svg><p>X</p>'), 'a</svg><p>X</p>');
  assert.equal(v('<svg><desc><title>a</svg><p>X</p>'), 'a</svg><p>X</p>');
  assert.equal(v('<math><mi><textarea>a</math><p>X</p>'), 'a</math><p>X</p>');
  assert.equal(v('<math><annotation-xml encoding="text/html"><textarea>a</math><p>X</p>'), 'a</math><p>X</p>');
  assert.equal(v('<math><annotation-xml><textarea>a</math><p>X</p>'), 'a X');
  // An end tag leaves foreign content, so the next title is HTML.
  assert.equal(v('<svg></svg><textarea>a</p>X'), 'a</p>X');
  assert.equal(v('<svg><g></g></svg><title>a</p>X'), 'a</p>X');
  assert.equal(v('<svg><font size=1><textarea>a</svg><p>X</p>'), 'a</svg><p>X</p>');
});

test('stripping !important and trimming CSS values is linear on long whitespace runs', () => {
  const html = (css) => baseHtml(css);
  for (const css of [
    `p{column-count:2${' '.repeat(60000)}x}`,
    `p{color:red${' '.repeat(60000)}!important${' '.repeat(60000)}x}`,
    `p{color:red ${'! '.repeat(60000)}x}`,
  ]) {
    const start = Date.now();
    auditAts(html(css));
    const ms = Date.now() - start;
    assert.ok(ms < 1500, `${css.length} chars took ${ms}ms`);
  }
  const inline = Date.now();
  auditAts(baseHtml('', `<p style="color:red${' '.repeat(60000)}x">a</p>`));
  assert.ok(Date.now() - inline < 1500, 'inline style whitespace run');
  // Behaviour is unchanged for real declarations.
  assert.ok(ids(baseHtml('p{font-size:0 ! important}')).includes('hidden-text'));
  assert.ok(ids(baseHtml('p{font-size:0!IMPORTANT ;}')).includes('hidden-text'));
  assert.ok(ids(baseHtml('p{column-count:2 \n!important\t}')).includes('multi-column'));
  assert.ok(!ids(baseHtml('p{column-count:2 important}')).includes('multi-column'));
});

test('class, style and href come from real attributes, not from text inside another quoted value', () => {
  assert.deepEqual(
    extractHeadings(`<div title="x class='section-title'">Fake</div><div data-class="section-title">Nope</div>`),
    [],
  );
  assert.deepEqual(
    extractHeadings(`<div title=" class=section-title" class="section-title">Real</div>`),
    extractHeadings(`<div class="section-title">Real</div>`),
  );
  assert.ok(extractHeadings(`<div class="section-title">Real</div>`).length > 0);
  // The first of two class attributes wins, as in the tokenizer.
  assert.deepEqual(extractHeadings(`<div class="x" class="section-title">Nope</div>`), []);
  // An image whose alt text mentions cv-photo is still a content image.
  const photo = (attrs) => ids(baseHtml('', `<img ${attrs} src="x.png">`));
  assert.ok(!photo('class="cv-photo"').includes('images-text-baked'));
  assert.ok(photo(`alt="a class='cv-photo'"`).includes('images-text-baked'));
  assert.ok(photo('data-class="cv-photo"').includes('images-text-baked'));
  // A hidden-style attribute spelled inside another value is not an inline style.
  assert.ok(!ids(baseHtml('', `<p title="a style='font-size:0'">hello</p>`)).includes('hidden-text'));
  assert.ok(ids(baseHtml('', `<p style='font-size:0'>hello</p>`)).includes('hidden-text'));
  // A mailto written inside another value is not a link.
  const linkOnly = (a) => `<html><body><p>hello</p>${a}</body></html>`;
  assert.ok(ids(linkOnly(`<a title=" href='mailto:a@b.co'">t</a>`)).includes('email-missing'));
  assert.ok(!ids(linkOnly(`<a href='mailto:a@b.co'>t</a>`)).includes('email-missing'));
  assert.ok(!ids(linkOnly(`<a href=mailto:a@b.co>t</a>`)).includes('email-missing'));
});

test('a custom property keeps its braces and the declarations inside them in one declaration', () => {
  assert.ok(!ids(baseHtml('.a{--x:{column-count:2}}')).includes('multi-column'));
  assert.ok(!ids(baseHtml('.a{--x:{font-size:0}}')).includes('hidden-text'));
  assert.ok(!ids(baseHtml('.a{ --x : { column-count:2; } }')).includes('multi-column'));
  assert.ok(!ids(baseHtml('.a{--x:{y:{column-count:2}}}')).includes('multi-column'));
  // Declarations after the value, and ordinary rules, still count.
  assert.ok(ids(baseHtml('.a{--x:{y:z};column-count:2}')).includes('multi-column'));
  assert.ok(ids(baseHtml('.a{--x:{y:z}}.b{column-count:2}')).includes('multi-column'));
  assert.ok(ids(baseHtml('.a{--x:1;font-size:0}')).includes('hidden-text'));
  // Many custom blocks in one declaration stay linear.
  const start = Date.now();
  auditAts(baseHtml(`.a{--x:${'{}'.repeat(60000)}}`));
  assert.ok(Date.now() - start < 1500, 'custom blocks');
});

test('an end tag crosses integration points when a foreign element is innermost, and stops at them from HTML', () => {
  const v = extractVisibleText;
  // HTML element innermost: `</foreignObject>` cannot pass a special element, so it is ignored and the
  // following textarea is still HTML (RCDATA).
  assert.equal(v('<svg><foreignObject><div></foreignObject><textarea>a</p>X'), 'a</p>X');
  assert.equal(v('<svg><foreignObject><p></foreignObject><title>a</p>X'), 'a</p>X');
  // A closed div no longer blocks it: foreignObject closes, svg is innermost, so textarea is a foreign element.
  assert.equal(v('<svg><foreignObject><div></div></foreignObject><textarea>a</p>X'), 'a X');
  // Foreign element innermost: the end tag passes the integration point and closes the nearest match.
  assert.equal(v('<svg><foreignObject></foreignObject><textarea>a</svg>b</textarea>X'), 'a b X');
  // `</svg>` inside foreignObject's HTML children does not close svg.
  assert.equal(v('<svg><foreignObject><span></svg><textarea>a</p>X'), 'a</p>X');
});

test('unmatched and ignored end tags inside SVG, MathML and integration points stay linear', () => {
  const n = 60000;
  for (const html of [
    `<svg>${'<g>'.repeat(n)}${'</x>'.repeat(n)}`,
    `<svg><foreignObject>${'<span>'.repeat(n)}${'</svg>'.repeat(n)}`,
    `<svg><foreignObject>${'<div>'.repeat(n)}${'</foreignObject>'.repeat(n)}`,
    `<svg><foreignObject>${'<i>'.repeat(n)}${'</b>'.repeat(n)}`,
    `<math>${'<mi>'.repeat(n)}${'</mo>'.repeat(n)}`,
  ]) {
    const start = Date.now();
    extractVisibleText(html);
    auditAts(html);
    const ms = Date.now() - start;
    assert.ok(ms < 3000, `${html.slice(0, 30)} took ${ms}ms`);
  }
});

// "html" means the textarea is an HTML RCDATA element (its markup stays text); "foreign"
// means it is a foreign element (its children are real elements). Cases follow
// https://html.spec.whatwg.org/multipage/parsing.html ("in body" end tags, foreign content).
test('HTML parsing rules read tags inside integration points and mixed foreign stacks', () => {
  const T = '<textarea><b>Q</b></textarea>';
  const kind = (markup) => (extractVisibleText(markup + T).includes('<b>') ? 'html' : 'foreign');
  // </dialog> is an in-scope block end tag: it pops through an open p.
  assert.equal(kind('<svg><foreignObject><dialog><p>Text</dialog></foreignObject>'), 'foreign');
  assert.equal(kind('<svg><foreignObject><dialog><p>Text</dialog>'), 'html');
  // An end tag whose nearest match is an HTML entry is read with the HTML rules.
  assert.equal(kind('<math><mtext><dialog><svg></dialog>'), 'html');
  assert.equal(kind('<math><mtext><div><svg></div></mtext>'), 'foreign');
  assert.equal(kind('<svg><foreignObject><ul><svg></ul>'), 'html');
  assert.equal(kind('<svg><foreignObject><p><ul><svg></ul>'), 'html');
  // A start tag that closes a paragraph finds the p below inline elements.
  assert.equal(extractVisibleText('<svg><foreignObject><p><span>x<div>y</div></span></p><p>z'), 'x y z');
  // html, head, body, frame and frameset start tags are ignored, never pushed.
  assert.equal(kind('<svg><foreignObject><head></foreignObject>'), 'foreign');
  assert.equal(kind('<svg><foreignObject><body><frameset></foreignObject>'), 'foreign');
  // Legacy <image> is <img>, a void element.
  assert.equal(kind('<svg><desc><image></desc>'), 'foreign');
  assert.equal(kind('<svg><foreignObject><image></foreignObject>'), 'foreign');
});

test('blocked, ignored and closing end tags in mixed stacks stay linear', () => {
  const n = 60000;
  for (const html of [
    `<svg><foreignObject>${'<p><span><div>'.repeat(n / 3)}`,
    `<svg><foreignObject>${'<dialog><p>'.repeat(n / 2)}${'</dialog>'.repeat(n)}`,
    `<math><mtext>${'<div><svg>'.repeat(n / 2)}${'</div>'.repeat(n)}`,
    `<svg><foreignObject>${'<head><image><body>'.repeat(n / 3)}`,
    `<svg><foreignObject>${'<span>'.repeat(n)}${'<div>'.repeat(10)}`,
  ]) {
    const start = Date.now();
    extractVisibleText(html);
    auditAts(html);
    const ms = Date.now() - start;
    assert.ok(ms < 3000, `${html.slice(0, 30)} took ${ms}ms`);
  }
});
