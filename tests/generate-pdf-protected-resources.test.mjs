/** Moving protected render scratch files must preserve local resource URLs. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { SANDBOX_DATA_ROOT } from './helpers.mjs';
import { toolRequired } from './required-tools.mjs';
import { renderHtmlToPdf } from '../generate-pdf.mjs';

const PDF = Buffer.from('%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n'
  + '2 0 obj\n<< /Type /Pages /Count 1 >>\nendobj\n%%EOF');

test('protected rendering writes the browser-normalized HTML only to private scratch', {
  skip: process.platform === 'win32' && 'Protected writes require POSIX',
}, async () => {
  const root = mkdtempSync(join(SANDBOX_DATA_ROOT, 'protected-resource-stub-'));
  let scratch;
  let transformed = false;
  const normalized = '<!doctype html><html><head><base href="file:///normalized/"></head><body>CV</body></html>';
  try {
    await renderHtmlToPdf('<p>CV</p>', join(root, 'cv.pdf'), {
      workspaceRoot: root, noClobber: true, format: 'a4',
      launchBrowser: async () => ({
        async newContext(options) {
          assert.equal(options.javaScriptEnabled, false);
          return {
            async newPage() { return {
              async route() {},
              async evaluate(_callback, value) {
                if (!value) return;
                assert.equal(value.baseHref, pathToFileURL(root + '/').href);
                assert.ok(value.html.includes('<p>CV</p>'));
                transformed = true;
                return normalized;
              },
              async goto(url) {
                scratch = fileURLToPath(url);
                assert.equal(transformed, true);
                assert.notEqual(dirname(scratch), root);
                assert.equal(readFileSync(scratch, 'utf8'), normalized);
              },
              async pdf() { return PDF; },
              async close() {},
            }; },
            async close() {},
          };
        },
        async close() {},
      }),
    });
    assert.deepEqual(readFileSync(join(root, 'cv.pdf')), PDF);
    assert.equal(existsSync(scratch), false);
    assert.equal(existsSync(dirname(scratch)), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('protected local images and styles retain browser base-URL semantics', {
  skip: process.platform === 'win32' && 'Protected writes require POSIX',
}, async t => {
  let browser;
  try { browser = await chromium.launch({ headless: true }); }
  catch (error) {
    if (toolRequired('browser')) throw error;
    t.skip(`Chromium unavailable: ${error.message.split('\n')[0]}`);
    return;
  }
  const root = mkdtempSync(join(SANDBOX_DATA_ROOT, 'protected-resources-'));
  const inputDir = join(root, 'input');
  // Inside the CV directory: pdfRequestAllowed() only lets assets under baseDir
  // load, so a base that leaves it is refused whether or not it resolves.
  const assets = join(inputDir, 'assets');
  const encodedAssets = join(inputDir, 'a&b');
  const resources = '<link rel="stylesheet" href="theme.css"><img id="photo" src="photo.svg"><p id="probe">CV</p>';
  const document = head => `<!doctype html><html><head>${head}</head><body>${resources}<script>window.ran = true</script></body></html>`;
  const cases = [
    ['default head', document(''), inputDir, 'CSS1Compat'],
    ['relative base resolves against the input directory', document('<base href="assets/">'), inputDir, 'CSS1Compat'],
    ['unquoted relative base resolves against the input directory', document('<base href=assets/>'), inputDir, 'CSS1Compat'],
    ['commented base', document('<!-- <base href="file:///missing/"> -->'), inputDir, 'CSS1Compat'],
    ['base-like raw text', document('<style>/* <base href="file:///missing/"> */</style>'), inputDir, 'CSS1Compat'],
    ['missing head and doctype', resources, inputDir, 'BackCompat'],
    ['encoded base attribute resolves against the input directory', document('<base href="a&amp;b/">'), inputDir, 'CSS1Compat'],
    ['the first base is removed like the ordinary render', document('<base href="assets/"><base href="file:///missing/">'), inputDir, 'CSS1Compat'],
    ['absolute base resolves against the input directory', document(`<base href="${pathToFileURL(assets + '/').href}">`), inputDir, 'CSS1Compat'],
  ];
  // Each directory looks different, so the loaded colour and image width show
  // which directory the relative references resolved against. RENDER_CSP sets
  // base-uri 'none', so a <base> element cannot show that through baseURI.
  const looks = new Map([
    [inputDir, { color: 'rgb(0, 128, 0)', width: 1 }],
    [assets, { color: 'rgb(0, 0, 128)', width: 2 }],
    [encodedAssets, { color: 'rgb(128, 0, 0)', width: 3 }],
  ]);
  try {
    for (const [dir, { color, width }] of looks) {
      mkdirSync(dir);
      writeFileSync(join(dir, 'theme.css'), `#probe { color: ${color}; }`);
      writeFileSync(join(dir, 'photo.svg'), `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${width}"><rect width="${width}" height="${width}" fill="red"/></svg>`);
    }
    for (const [index, [name, html, expectedDirectory, compatMode]] of cases.entries()) {
      await t.test(name, async () => {
        let observed;
        const output = join(root, `cv-${index}.pdf`);
        await renderHtmlToPdf(html, output, {
          workspaceRoot: root, baseDir: inputDir, noClobber: true, format: 'a4',
          launchBrowser: async () => ({
            async newContext(options) {
              const context = await browser.newContext(options);
              const newPage = context.newPage.bind(context);
              context.newPage = async () => {
                const page = await newPage();
                const pdf = page.pdf.bind(page);
                page.pdf = async options => {
                  observed = await page.evaluate(() => ({
                    base: document.baseURI,
                    image: document.querySelector('#photo').naturalWidth,
                    color: getComputedStyle(document.querySelector('#probe')).color,
                    compatMode: document.compatMode,
                    scriptRan: window.ran === true,
                  }));
                  return pdf(options);
                };
                return page;
              };
              return context;
            },
            async close() {}, // The suite owns this shared browser.
          }),
        });
        const expected = looks.get(expectedDirectory);
        assert.equal(observed.image, expected.width);
        assert.equal(observed.color, expected.color);
        assert.equal(observed.compatMode, compatMode);
        assert.equal(observed.scriptRan, false);
        // The document itself stays in the private scratch directory.
        assert.match(observed.base, /career-ops-render-[^/]+\/\.career-ops-render-[0-9a-f-]+\.html$/);
        assert.equal(readFileSync(output).subarray(0, 5).toString(), '%PDF-');
      });
    }
  } finally {
    await browser.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('a strict overflow draft is published through the protected writer', {
  skip: process.platform === 'win32' && 'Protected writes require POSIX',
}, async () => {
  // A page tree that counts three pages: --max-pages=1 with --strict-pages
  // rejects the render and keeps it as a sibling draft.
  const THREE_PAGES = Buffer.from('%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n'
    + '2 0 obj\n<< /Type /Pages /Count 3 >>\nendobj\n%%EOF');
  const root = mkdtempSync(join(SANDBOX_DATA_ROOT, 'protected-overflow-'));
  try {
    await assert.rejects(
      () => renderHtmlToPdf('<p>CV</p>', join(root, 'cv.pdf'), {
        workspaceRoot: root, noClobber: true, format: 'a4', maxPages: 1, strictPages: true,
        launchBrowser: async () => ({
          async newContext(options) {
            assert.equal(options.javaScriptEnabled, false);
            return {
              async newPage() { return {
                async route() {},
                async evaluate(_callback, value) {
                  if (!value) return;
                  return '<!doctype html><html><head></head><body>CV</body></html>';
                },
                async goto() {},
                async pdf() { return THREE_PAGES; },
                async close() {},
              }; },
              async close() {},
            };
          },
          async close() {},
        }),
      }),
      /strict page budget/,
    );
    assert.equal(existsSync(join(root, 'cv.pdf')), false);
    assert.deepEqual(readFileSync(join(root, 'cv.overflow.pdf')), THREE_PAGES);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('protected rendering reports a manifest row it could not write', {
  skip: process.platform === 'win32' && 'Protected writes require POSIX',
}, async () => {
  const root = mkdtempSync(join(SANDBOX_DATA_ROOT, 'protected-manifest-'));
  // data/pdf-index.tsv as a directory: the row cannot be written.
  mkdirSync(join(root, 'data', 'pdf-index.tsv'), { recursive: true });
  const marker = join(root, 'delivered');
  const previousMarker = process.env.CAREER_OPS_PDF_DELIVERY_MARKER;
  process.env.CAREER_OPS_PDF_DELIVERY_MARKER = marker;
  try {
    await assert.rejects(() => renderHtmlToPdf('<p>CV</p>', join(root, 'cv.pdf'), {
      workspaceRoot: root, noClobber: true, format: 'a4',
      launchBrowser: async () => ({
        async newContext() {
          return {
            async newPage() { return {
              async route() {},
              async evaluate(_callback, value) {
                if (!value) return;
                return '<!doctype html><html><head></head><body>CV</body></html>';
              },
              async goto() {},
              async pdf() { return PDF; },
              async close() {},
            }; },
            async close() {},
          };
        },
        async close() {},
      }),
    }), /data\/pdf-index\.tsv/);
    assert.deepEqual(readFileSync(join(root, 'cv.pdf')), PDF, 'the published PDF is kept for recovery');
    assert.equal(existsSync(marker), false, 'the delivery marker is not written for an incomplete registration');
  } finally {
    if (previousMarker === undefined) delete process.env.CAREER_OPS_PDF_DELIVERY_MARKER;
    else process.env.CAREER_OPS_PDF_DELIVERY_MARKER = previousMarker;
    rmSync(root, { recursive: true, force: true });
  }
});

test('protected styles rewrite CSS URL tokens only, with image-set() and xlink:href', {
  skip: process.platform === 'win32' && 'Protected writes require POSIX',
}, async t => {
  let browser;
  try { browser = await chromium.launch({ headless: true }); }
  catch (error) {
    if (toolRequired('browser')) throw error;
    t.skip(`Chromium unavailable: ${error.message.split('\n')[0]}`);
    return;
  }
  const root = mkdtempSync(join(SANDBOX_DATA_ROOT, 'protected-css-'));
  const inputDir = join(root, 'input');
  let scratch = '';
  try {
    mkdirSync(inputDir);
    for (const name of ['photo.png', 'photo2.png', 'photo image.png']) writeFileSync(join(inputDir, name), Buffer.from('x'));
    writeFileSync(join(inputDir, 'photo.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"><rect width="1" height="1" fill="red"/></svg>');
    writeFileSync(join(inputDir, 'theme.css'), 'p { color: green; }');
    const html = `<!doctype html><html><head><style>
      #a { background-image: url(photo.png); }
      #b { content: "see url(photo.png)"; }
      /* url(photo.png) in a comment */
      #c { background-image: image-set("photo.png" 1x, "photo2.png" 2x); }
      #e { background-image: \\url(photo.png); }
      #f { background-image: \\75 rl(photo.png); }
      #g { background-image: url(photo\\20 image.png); }
      #h { color: red; } \\
      #nbsp { background-image: url("\\a0 photo.png"); }
      @\\69mport "theme.css";
      @import "theme.css";
    </style></head><body>
      <p id="a">a</p><p id="b">b</p>
      <div id="d" style="background-image: url(photo.png); content: 'url(photo.png)'"></div>
      <div id="crlf" style="background-image: u\\72&#13;&#10;l(photo2.png)"></div>
      <div id="crlfstr" style="background-image: url(&quot;photo\\&#13;&#10;.png&quot;)"></div>
      <img id="nbspimg" src="&#160;photo.png" width="1" height="1">
      <svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">
        <image id="img" xlink:href="photo.svg" width="1" height="1"/>
        <filter><feImage id="fei" xlink:href="photo.svg"/></filter>
      </svg>
    </body></html>`;
    await renderHtmlToPdf(html, join(root, 'cv.pdf'), {
      workspaceRoot: root, baseDir: inputDir, noClobber: true, format: 'a4',
      launchBrowser: async () => ({
        async newContext(options) {
          const context = await browser.newContext(options);
          const newPage = context.newPage.bind(context);
          context.newPage = async () => {
            const page = await newPage();
            const goto = page.goto.bind(page);
            page.goto = async (url, options) => {
              scratch = readFileSync(fileURLToPath(url), 'utf8');
              return goto(url, options);
            };
            return page;
          };
          return context;
        },
        async close() {},
      }),
    });
    const href = (name) => pathToFileURL(join(inputDir, name)).href;
    assert.ok(scratch.includes(`#nbsp { background-image: url("${href('\u00a0photo.png')}"); }`), 'a leading NBSP is part of the CSS url(), not trimmed away');
    assert.ok(scratch.includes(`<img id="nbspimg" src="${href('\u00a0photo.png')}"`), 'a leading NBSP in src is part of the path');
    assert.ok(scratch.includes(`#a { background-image: url("${href('photo.png')}"); }`), 'a relative url() is rewritten');
    assert.ok(scratch.includes('#b { content: "see url(photo.png)"; }'), 'a url( inside a string is not a URL token');
    assert.ok(scratch.includes('/* url(photo.png) in a comment */'), 'a url( inside a comment is not a URL token');
    assert.ok(scratch.includes(`image-set("${href('photo.png')}" 1x, "${href('photo2.png')}" 2x)`), 'image-set string candidates are rewritten');
    assert.ok(scratch.includes(`#e { background-image: \\url("${href('photo.png')}"); }`), 'an escaped identifier \\url( names the url() token and keeps its spelling');
    assert.ok(scratch.includes(`#f { background-image: \\75 rl("${href('photo.png')}"); }`), 'a hex-escaped identifier \\75 rl( names the url() token and keeps its spelling');
    assert.ok(scratch.includes(`@import "${href('theme.css')}";`), 'the @import string is rewritten');
    assert.ok(scratch.includes(`@\\69mport "${href('theme.css')}";`), 'an escaped @import keyword is decoded and keeps its spelling');
    assert.ok(scratch.includes(`^ url("${href('photo image.png')}")`) || scratch.includes(`url("${href('photo image.png')}")`), 'a hex escape in an unquoted url() keeps the space in the name');
    assert.ok(scratch.includes('#h { color: red; } \\\n'), 'a backslash before a newline does not stall the scanner');
    assert.ok(scratch.includes('u\\72') && scratch.includes(`(&quot;${href('photo2.png')}&quot;)`), 'a CRLF after a hex escape is consumed as one whitespace');
    assert.ok(scratch.includes(`<div id="crlfstr" style="background-image: url(&quot;${href('photo.png')}&quot;)"></div>`),
      'a backslash-CRLF line continuation inside a quoted url() is part of the string');
    assert.ok(scratch.includes(`style="background-image: url(&quot;${href('photo.png')}&quot;); content: 'url(photo.png)'"`), 'an inline style rewrites its url() and leaves the string alone');
    assert.ok(scratch.includes(`<image id="img" xlink:href="${href('photo.svg')}"`), 'an SVG <image> xlink:href is rewritten');
    assert.ok(scratch.includes(`<feImage id="fei" xlink:href="${href('photo.svg')}"`), 'an SVG <feImage> xlink:href is rewritten');
  } finally {
    await browser.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('ordinary and protected renders resolve resources identically when the HTML has a base element', {
  skip: process.platform === 'win32' && 'Protected writes require POSIX',
}, async t => {
  let browser;
  try { browser = await chromium.launch({ headless: true }); }
  catch (error) {
    if (toolRequired('browser')) throw error;
    t.skip(`Chromium unavailable: ${error.message.split('\n')[0]}`);
    return;
  }
  const root = mkdtempSync(join(SANDBOX_DATA_ROOT, 'protected-vs-ordinary-'));
  const inputDir = join(root, 'input');
  const assets = join(inputDir, 'assets');
  try {
    for (const [dir, color, width] of [[inputDir, 'rgb(0, 128, 0)', 1], [assets, 'rgb(0, 0, 128)', 2]]) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'theme.css'), `#probe { color: ${color}; }`);
      writeFileSync(join(dir, 'photo.svg'), `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${width}"><rect width="${width}" height="${width}" fill="red"/></svg>`);
    }
    const html = '<!doctype html><html><head><base href="assets/"><link rel="stylesheet" href="theme.css"></head>'
      + '<body><img id="photo" src="photo.svg"><p id="probe">CV</p></body></html>';
    const observe = async (noClobber, output) => {
      let observed;
      await renderHtmlToPdf(html, output, {
        workspaceRoot: root, baseDir: inputDir, noClobber, format: 'a4',
        launchBrowser: async () => ({
          async newContext(options) {
            const context = await browser.newContext(options);
            const newPage = context.newPage.bind(context);
            context.newPage = async () => {
              const page = await newPage();
              const pdf = page.pdf.bind(page);
              page.pdf = async options => {
                observed = await page.evaluate(() => ({
                  image: document.querySelector('#photo').naturalWidth,
                  color: getComputedStyle(document.querySelector('#probe')).color,
                }));
                return pdf(options);
              };
              return page;
            };
            return context;
          },
          async close() {},
        }),
      });
      return observed;
    };
    const ordinary = await observe(false, join(root, 'ordinary.pdf'));
    const protectedRun = await observe(true, join(root, 'protected.pdf'));
    assert.deepEqual(protectedRun, ordinary, 'both paths resolve the base element the same way');
    assert.deepEqual(protectedRun, { image: 1, color: 'rgb(0, 128, 0)' }, 'references resolve against the input HTML directory');
  } finally {
    await browser.close();
    rmSync(root, { recursive: true, force: true });
  }
});


// Runs the page-side protected HTML rewriter without Chromium: the stub
// page.evaluate invokes the real callback with a minimal DOMParser exposing
// only <style> elements, which is all the CSS URL rewriter reads.
async function rewriteCssInProtectedRender(css, root, inputDir) {
  const styles = [];
  const PreviousDOMParser = globalThis.DOMParser;
  globalThis.DOMParser = class {
    parseFromString(html) {
      styles.length = 0;
      for (const match of html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) styles.push({ textContent: match[1] });
      return {
        querySelector: () => null,
        querySelectorAll: (selector) => (selector === 'style' ? styles : []),
        doctype: null,
        documentElement: {
          get outerHTML() {
            return '<html><head>'
              + styles.map((style) => `<style>${style.textContent}</style>`).join('')
              + '</head><body></body></html>';
          },
        },
      };
    }
  };
  let scratchHtml = '';
  try {
    await renderHtmlToPdf(`<!doctype html><html><body><style>${css}</style></body></html>`, join(root, 'cv.pdf'), {
      workspaceRoot: root, baseDir: inputDir, noClobber: true, format: 'a4',
      launchBrowser: async () => ({
        async newContext() {
          return {
            async newPage() { return {
              async route() {},
              async evaluate(callback, value) {
                if (value === undefined || value === null) return undefined;
                return await callback(value);
              },
              async goto(url) { scratchHtml = readFileSync(fileURLToPath(url), 'utf8'); },
              async pdf() { return PDF; },
              async close() {},
            }; },
            async close() {},
          };
        },
        async close() {},
      }),
    });
  } finally {
    if (PreviousDOMParser === undefined) delete globalThis.DOMParser;
    else globalThis.DOMParser = PreviousDOMParser;
  }
  return scratchHtml;
}

test('protected CSS rewriting output is unchanged for balanced image-set and string/comment content', {
  skip: process.platform === 'win32' && 'Protected writes require POSIX',
}, async () => {
  const root = mkdtempSync(join(SANDBOX_DATA_ROOT, 'protected-css-normal-'));
  const inputDir = join(root, 'input');
  mkdirSync(inputDir);
  const href = (name) => pathToFileURL(join(inputDir, name)).href;
  try {
    const html = await rewriteCssInProtectedRender([
      '#a { background-image: url(photo.png); }',
      '#b { content: \'see image-set("x.png" 1x)\'; }',
      '/* image-set(y.png) */',
      '#c { background-image: image-set("photo.png" 1x, url(photo2.png) 2x); }',
    ].join('\n'), root, inputDir);
    assert.ok(html.includes(`#a { background-image: url("${href('photo.png')}"); }`), 'url() is rewritten');
    assert.ok(html.includes('#b { content: \'see image-set("x.png" 1x)\'; }'), 'image-set( inside a string stays as written');
    assert.ok(html.includes('/* image-set(y.png) */'), 'image-set( inside a comment stays as written');
    assert.ok(html.includes(`#c { background-image: image-set("${href('photo.png')}" 1x, url("${href('photo2.png')}") 2x); }`),
      'balanced image-set() candidates are rewritten as before');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('protected CSS indexing skips /* inside an unquoted url() token', {
  skip: process.platform === 'win32' && 'Protected writes require POSIX',
}, async () => {
  const root = mkdtempSync(join(SANDBOX_DATA_ROOT, 'protected-css-url-comment-'));
  const inputDir = join(root, 'input');
  mkdirSync(inputDir);
  const href = (name) => pathToFileURL(join(inputDir, name)).href;
  try {
    // CSS Syntax 3: inside an unquoted url(), `/*` is URL content, not a
    // comment start, so the group boundary scan must not stop there and
    // must still index the later image-set() group.
    const html = await rewriteCssInProtectedRender(
      'a { background: url(foo/*bar) }\nb { background: image-set("photo.png" 1x) }',
      root, inputDir);
    assert.ok(html.includes(`a { background: url("${href('foo/*bar')}") }`), '/* is URL content inside an unquoted url() token');
    assert.ok(html.includes(`b { background: image-set("${href('photo.png')}" 1x) }`), 'a later image-set() group is indexed after a url() holding /*');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('protected CSS image-set() splitting skips /* inside an unquoted url() token', {
  skip: process.platform === 'win32' && 'Protected writes require POSIX',
}, async () => {
  const root = mkdtempSync(join(SANDBOX_DATA_ROOT, 'protected-css-image-set-url-comment-'));
  const inputDir = join(root, 'input');
  mkdirSync(inputDir);
  const href = (name) => pathToFileURL(join(inputDir, name)).href;
  try {
    // CSS Syntax 3: the `/*` inside an unquoted url() is URL content, so the
    // image-set() candidate splitter must not stop there and must rewrite the
    // string candidate that follows it.
    const html = await rewriteCssInProtectedRender(
      'a { background: image-set(url(foo/*bar) 1x, "photo.png" 2x) }',
      root, inputDir);
    assert.ok(html.includes(`a { background: image-set(url("${href('foo/*bar')}") 1x, "${href('photo.png')}" 2x) }`),
      'the string candidate after a url() holding /* is still rewritten');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('protected CSS rewriting handles many unmatched image-set( groups in linear time', {
  skip: process.platform === 'win32' && 'Protected writes require POSIX',
}, async () => {
  const root = mkdtempSync(join(SANDBOX_DATA_ROOT, 'protected-css-rescan-'));
  const inputDir = join(root, 'input');
  mkdirSync(inputDir);
  const href = (name) => pathToFileURL(join(inputDir, name)).href;
  // 40k unmatched opens (~440 KB): rescanning the suffix per open is
  // quadratic (tens of seconds); a single boundary scan stays well under 5 s.
  const css = 'a{background-image:image-set("ok.png" 1x)}'
    + 'image-set('.repeat(40000)
    + 'x{background-image:url(photo.png)}'
    + 'b{content:"image-set("}'
    + 'c{background-image:-webkit-image-set("ok.png" 2x)}';
  try {
    const startedAt = Date.now();
    const html = await rewriteCssInProtectedRender(css, root, inputDir);
    const elapsed = Date.now() - startedAt;
    assert.ok(elapsed < 5000, `unmatched CSS groups were rescanned (${elapsed}ms)`);
    assert.ok(html.includes(`a{background-image:image-set("${href('ok.png')}" 1x)}`), 'the leading balanced image-set() is rewritten');
    assert.ok(html.includes(`c{background-image:-webkit-image-set("${href('ok.png')}" 2x)}`), 'the trailing balanced -webkit-image-set() is rewritten');
    assert.ok(html.includes(`x{background-image:url("${href('photo.png')}")}`), 'url() after the unmatched opens is still rewritten');
    assert.ok(html.includes('b{content:"image-set("}'), 'the string after the unmatched opens is unchanged');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
