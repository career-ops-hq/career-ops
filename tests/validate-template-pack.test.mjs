// tests/validate-template-pack.test.mjs — the structural gate for a template
// pack (#5949). It reuses validateTemplate, atsLint and renderLint, so these
// tests cover the pack-level checks and that each of those three is wired in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { validatePack } from '../validate-template-pack.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

const CV = '<html><body><h1>{{NAME}}</h1><h2>{{SECTION_EXPERIENCE}}</h2>{{EXPERIENCE}}<h2>{{SECTION_EDUCATION}}</h2>{{EDUCATION}}</body></html>';
const COVER = '<html><body><h1>{{NAME}}</h1><p>{{ROLE_TITLE}}</p>{{OPENING}}</body></html>';

const baseEntry = (over = {}) => ({
  id: 'plain',
  displayName: 'Plain',
  kind: 'both',
  ats: true,
  atsRisk: 'none',
  files: { cv: 'templates/cv-template.plain.html', cover: 'templates/cover-letter-template.plain.html' },
  previews: { cv: 'previews/plain-cv.png', cover: 'previews/plain-cover.png' },
  ...over,
});
const basePack = (over = {}) => ({
  packVersion: 1,
  id: 'demo',
  name: 'career-ops-template-demo',
  displayName: 'Demo',
  description: 'A demo pack.',
  author: 'someone',
  license: 'MIT',
  version: '0.1.0',
  templates: [baseEntry()],
  ...over,
});

const dirs = [];
// Builds a pack on disk. `files` overrides or adds files by relative path; a
// null value removes the default.
function pack(manifest = basePack(), files = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'tpl-pack-'));
  dirs.push(dir);
  const all = {
    'pack.json': typeof manifest === 'string' ? manifest : JSON.stringify(manifest),
    'templates/cv-template.plain.html': CV,
    'templates/cover-letter-template.plain.html': COVER,
    'previews/plain-cv.png': 'png',
    'previews/plain-cover.png': 'png',
    ...files,
  };
  for (const [rel, body] of Object.entries(all)) {
    if (body === null) continue;
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), body);
  }
  return dir;
}
test.after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

const has = (problems, re) => assert.ok(problems.some((p) => re.test(p)), `expected ${re} in ${JSON.stringify(problems)}`);

test('a well-formed pack has no problems', () => {
  assert.deepEqual(validatePack(pack()), []);
});

test('a missing or invalid pack.json is reported', () => {
  has(validatePack(pack(basePack(), { 'pack.json': null })), /pack\.json/);
  has(validatePack(pack('{ nope')), /pack\.json.*invalid JSON/);
});

const MANIFEST_CASES = [
  ['an unsupported packVersion', { packVersion: 2 }, /packVersion/],
  ['an invalid id', { id: 'Demo', name: 'career-ops-template-Demo' }, /invalid pack id/],
  ['an id given as an array', { id: ['demo'] }, /invalid pack id/],
  ['a numeric id', { id: 123, name: 'career-ops-template-123' }, /invalid pack id/],
  ['a name that does not match the id', { name: 'career-ops-template-other' }, /name must equal/],
  ['an empty description', { description: '  ' }, /description/],
  ['a missing author', { author: undefined }, /author/],
  ['a missing license', { license: undefined }, /license/],
  ['a missing version', { version: undefined }, /version/],
  ['no templates', { templates: [] }, /templates must be a non-empty array/],
];
for (const [label, over, re] of MANIFEST_CASES) {
  test(`rejects ${label}`, () => has(validatePack(pack(basePack(over))), re));
}

const ENTRY_CASES = [
  ['an invalid template id', { id: 'Plain' }, /invalid template id/],
  ['a template id given as an array', { id: ['plain'] }, /invalid template id/],
  ['an unknown kind', { kind: 'tex' }, /invalid kind/],
  ['a non-boolean ats', { ats: 'yes' }, /ats must be a boolean/],
  ['an unknown atsRisk', { atsRisk: 'high' }, /invalid atsRisk/],
  ['design-forward without a note', { atsRisk: 'design-forward' }, /atsRiskNote is required/],
  ['a cv file with the wrong name', { files: { cv: 'templates/resume.html', cover: 'templates/cover-letter-template.plain.html' } }, /does not match the filename convention/],
  ['a file path that escapes the pack', { files: { cv: '../outside/cv-template.plain.html', cover: 'templates/cover-letter-template.plain.html' } }, /outside the pack/],
  ['a file path with a .. segment that resolves inside the pack', { files: { cv: 'nested/../cv-template.plain.html', cover: 'templates/cover-letter-template.plain.html' } }, /files\.cv .* contains a `\.\.` segment/],
  ['a file path with a backslash .. segment', { files: { cv: 'templates\\..\\templates/cv-template.plain.html', cover: 'templates/cover-letter-template.plain.html' } }, /files\.cv .* contains a `\.\.` segment/],
  ['a preview path with a .. segment', { previews: { cv: 'previews/../previews/plain-cv.png', cover: 'previews/plain-cover.png' } }, /previews\.cv .* contains a `\.\.` segment/],
  ['an absolute file path', { files: { cv: '/etc/cv-template.plain.html', cover: 'templates/cover-letter-template.plain.html' } }, /outside the pack/],
  ['a missing files entry for the kind', { files: { cv: 'templates/cv-template.plain.html' } }, /files\.cover missing/],
  ['a missing preview entry', { previews: { cv: 'previews/plain-cv.png' } }, /previews\.cover/],
];
for (const [label, over, re] of ENTRY_CASES) {
  test(`rejects ${label}`, () => has(validatePack(pack(basePack({ templates: [baseEntry(over)] }))), re));
}

test('design-forward with a note is valid and skips the ATS lint', () => {
  const spaced = '<html><body><h1>{{NAME}}</h1><h2>Career Timeline</h2>{{EXPERIENCE}}{{EDUCATION}}</body></html>';
  const p = pack(
    basePack({ templates: [baseEntry({ ats: false, atsRisk: 'design-forward', atsRiskNote: 'two-column header', kind: 'cv', files: { cv: 'templates/cv-template.plain.html' }, previews: { cv: 'previews/plain-cv.png' } })] }),
    { 'templates/cv-template.plain.html': spaced },
  );
  assert.deepEqual(validatePack(p), []);
});

test('duplicate template ids are reported', () => {
  has(validatePack(pack(basePack({ templates: [baseEntry(), baseEntry()] }))), /duplicate template id/);
});

test('a declared file that does not exist is reported', () => {
  has(validatePack(pack(basePack(), { 'templates/cv-template.plain.html': null })), /missing file/);
});

test('a declared preview that does not exist is reported', () => {
  has(validatePack(pack(basePack(), { 'previews/plain-cover.png': null })), /previews\.cover.*not found/);
});

test('a preview that is a directory is rejected', () => {
  const dir = pack(basePack(), { 'previews/plain-cv.png': null });
  mkdirSync(join(dir, 'previews/plain-cv.png'));
  has(validatePack(dir), /previews\.cv.*not a file/);
});

// Symlinks need privileges on some platforms (Windows without developer mode).
// Skip only on a permission error; any other failure is a real failure.
function trySymlink(t, target, link) {
  try {
    symlinkSync(target, link);
    return true;
  } catch (err) {
    if (err?.code === 'EPERM' || err?.code === 'EACCES') { t.skip(`cannot create symlinks here: ${err.code}`); return false; }
    throw err;
  }
}

test('a preview symlink that points outside the pack is rejected', (t) => {
  const outside = mkdtempSync(join(tmpdir(), 'tpl-out-'));
  dirs.push(outside);
  writeFileSync(join(outside, 'p.png'), 'png');
  const dir = pack(basePack(), { 'previews/plain-cv.png': null });
  if (!trySymlink(t, join(outside, 'p.png'), join(dir, 'previews/plain-cv.png'))) return;
  has(validatePack(dir), /previews\.cv.*outside the pack/);
});

test('a symlink that points outside the pack is rejected', (t) => {
  const outside = mkdtempSync(join(tmpdir(), 'tpl-out-'));
  dirs.push(outside);
  writeFileSync(join(outside, 'cv.html'), CV);
  const dir = pack(basePack(), { 'templates/cv-template.plain.html': null });
  if (!trySymlink(t, join(outside, 'cv.html'), join(dir, 'templates/cv-template.plain.html'))) return;
  has(validatePack(dir), /outside the pack/);
});

test('a template missing a required placeholder is reported', () => {
  has(validatePack(pack(basePack(), { 'templates/cv-template.plain.html': '<h1>{{NAME}}</h1>' })), /missing placeholder.*EXPERIENCE/);
});

test('renderLint findings fail a pack', () => {
  const bad = CV.replace('<body>', '<body><script>x()</script><img src="https://example.com/a.png">');
  const problems = validatePack(pack(basePack(), { 'templates/cv-template.plain.html': bad }));
  has(problems, /script-element/);
  has(problems, /remote-subresource/);
});

test('atsLint findings fail a pack that claims ats true', () => {
  const nested = '<html><body><h1>{{NAME}}</h1><table><tr><td><table><tr><td>{{EXPERIENCE}}{{EDUCATION}}</td></tr></table></td></tr></table></body></html>';
  has(validatePack(pack(basePack(), { 'templates/cv-template.plain.html': nested })), /nested-table/);
});

test('atsLint is not applied to a pack that does not claim ats', () => {
  const nested = '<html><body><h1>{{NAME}}</h1><table><tr><td><table><tr><td>{{EXPERIENCE}}{{EDUCATION}}</td></tr></table></td></tr></table></body></html>';
  const p = pack(
    basePack({ templates: [baseEntry({ ats: false, atsRisk: 'design-forward', atsRiskNote: 'nested layout', kind: 'cv', files: { cv: 'templates/cv-template.plain.html' }, previews: { cv: 'previews/plain-cv.png' } })] }),
    { 'templates/cv-template.plain.html': nested },
  );
  assert.deepEqual(validatePack(p), []);
});

test('the CLI exits 0 on a valid pack and 1 with problems on a bad one', () => {
  const ok = spawnSync('node', ['validate-template-pack.mjs', pack()], { cwd: ROOT, encoding: 'utf-8' });
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /template pack is valid/);
  const bad = spawnSync('node', ['validate-template-pack.mjs', pack(basePack({ packVersion: 9 }))], { cwd: ROOT, encoding: 'utf-8' });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /packVersion/);
});

test('the CLI escapes control characters in a printed problem', () => {
  const m = basePack({ templates: [baseEntry({ files: { cv: 'templates/a\nb\u001b[31m.html', cover: 'templates/cover-letter-template.plain.html' } })] });
  const r = spawnSync('node', ['validate-template-pack.mjs', pack(m)], { cwd: ROOT, encoding: 'utf-8' });
  assert.equal(r.status, 1);
  assert.doesNotMatch(r.stderr, /[\u001b\u007f]/);
  for (const line of r.stderr.trimEnd().split('\n')) assert.match(line, /^✗ /, `unprefixed line: ${line}`);
  assert.match(r.stderr, /a\\x0ab\\x1b\[31m/);
});

test('the CLI exits 2 with usage when given no directory', () => {
  const r = spawnSync('node', ['validate-template-pack.mjs'], { cwd: ROOT, encoding: 'utf-8' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /Usage: node validate-template-pack\.mjs/);
});

test('--help prints usage and does not validate', () => {
  const r = spawnSync('node', ['validate-template-pack.mjs', '--help'], { cwd: ROOT, encoding: 'utf-8' });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /Usage: node validate-template-pack\.mjs/);
  assert.doesNotMatch(r.stdout, /✓/);
});

// The installer copies only the declared HTML, so a file it asks for beside
// itself never arrives and the CV renders without it (#5953).
const styled = (head) => pack(basePack(), {
  'templates/cv-template.plain.html': CV.replace('<body>', `<head>${head}</head><body>`),
  'templates/theme.css': 'body{color:red}',
});

test('a template that loads a local file is refused', () => {
  for (const head of [
    '<link rel="stylesheet" href="theme.css">',
    '<LINK REL="alternate STYLESHEET" HREF=./theme.css>',
    '<link rel="stylesheet" href="theme&#46;css">',
    '<style>@import "theme.css";</style>',
    '<style>@import url(theme.css);</style>',
    '<style>@import url("theme.css") screen;</style>',
    '</head><body><img src="theme.png">',
    '</head><body><img srcset="theme.png 2x">',
    '</head><body><div style="background:url(theme.png)">x</div>',
    '<style>body{background:url("../theme.png")}</style>',
    '<style>@font-face{font-family:x;src:url("./fonts/theme.woff2")}</style>',
    '<style>@font-face{font-family:x;src:url("fonts/dm-sans-latin.woff2")}</style>',
    '<style>@font-face{font-family:x;src:url("./fonts/../theme.css")}</style>',
    '</head><body><img src="./fonts/dm-sans-latin.woff2" alt="theme">',
    '</head><body><iframe srcdoc="<img src=theme.png>"></iframe>',
  ]) {
    has(validatePack(styled(head)), /cv-template\.plain\.html: local-file: .*(theme|dm-sans)/);
  }
});

test('a font spelling the renderer does not inline is refused', () => {
  for (const src of [
    "URL('./fonts/dm-sans-latin.woff2')",
    'url("./fonts/\\64 m-sans-latin.woff2")',
    'url(./fonts/dm-sans\\-latin.woff2)',
    "image-set('./fonts/dm-sans-latin.woff2' 1x)",
  ]) {
    has(validatePack(styled(`<style>@font-face{font-family:x;src:${src}}</style>`)), /cv-template\.plain\.html: local-file: .*dm-sans/);
  }
});

test('a #fragment is a local file when a local <base> points it at one', () => {
  for (const head of [
    '<base href="file:///tmp/theme.svg"></head><body><img src="#logo">',
    '<base href="theme.svg"></head><body><svg><image href="#logo"/></svg>',
  ]) {
    has(validatePack(styled(head)), /cv-template\.plain\.html: local-file: #logo/);
  }
  for (const head of [
    '</head><body><img src="#logo">',
    '<base href="https://example.com/"><style>p{fill:url(#theme)}</style>',
    '<base href="theme.svg"><style>p{filter:none;mask:url(#theme)}</style>',
  ]) {
    assert.deepEqual(validatePack(styled(head)).filter((p) => /local-file/.test(p)), [], head);
  }
});

// Chromium never requests an external <use> from a file: page, so renderLint has
// no request to report, but the graphic is missing from every render.
test('an svg <use> of another file is refused, and one of the same page is not', () => {
  for (const body of [
    '<svg><use href="theme.svg#mark"/></svg>',
    '<svg><use xlink:href="theme.svg#mark"/></svg>',
    '<svg><use href="theme.svg#mark" xlink:href="#mark"/></svg>',
    '<iframe srcdoc="<svg><use href=theme.svg#mark /></svg>"></iframe>',
  ]) {
    has(validatePack(styled(`</head><body>${body}`)), /cv-template\.plain\.html: local-file: theme\.svg#mark/);
  }
  for (const head of [
    '</head><body><svg><use href="#mark"/></svg>',
    '<base href="theme.svg"></head><body><svg><use href="#mark"/></svg>',
    '</head><body><svg><use href="#mark" xlink:href="theme.svg#mark"/></svg>',
    '</head><body><use href="theme.svg#mark"></use>',
  ]) {
    assert.deepEqual(validatePack(styled(head)).filter((p) => /local-file/.test(p)), [], head);
  }
});

test('an image named by a Windows drive path is a local file', () => {
  for (const src of ['C:\\pics\\a.png', 'c:/pics/a.png']) {
    has(validatePack(styled(`</head><body><img src="${src}">`)), /cv-template\.plain\.html: local-file: /);
  }
});

// The browser ignores a data: or javascript: <base>, so a relative file still
// resolves beside the template. Under any other base with no path, such as
// about:blank, it does not load at all.
test('a <base> that no relative URL resolves against does not hide a local file', () => {
  for (const base of ['data:text/plain,', 'DATA:text/plain,x', 'javascript:void(0)', 'vbscript:x', 'about:blank', 'urn:x', 'blob:x', 'mailto:a@example.com']) {
    has(validatePack(styled(`<base href="${base}"></head><body><img src="theme.png">`)), /cv-template\.plain\.html: local-file: theme\.png/);
  }
});

// Only the declared HTML is installed, so section partials never arrive: a
// template that declares them cannot be resolved, and one that merely ships
// them renders with the built-in sections instead.
test('a template that declares or ships section partials is refused', () => {
  for (const declared of ['sections: experience', 'sections: all', 'sections:']) {
    const dir = pack(basePack(), {
      'templates/cv-template.plain.html': `<!-- career-ops-template\n${declared}\n-->\n${CV}`,
      'templates/sections/experience.html': '<div></div>',
    });
    has(validatePack(dir), /cv-template\.plain\.html: sections: /);
  }
  const undeclared = pack(basePack(), { 'templates/sections/experience.html': '<div></div>' });
  has(validatePack(undeclared), /cv-template\.plain\.html: sections: /);
  const declaredOnly = pack(basePack(), { 'templates/cv-template.plain.html': `<!-- career-ops-template\nsections: experience\n-->\n${CV}` });
  has(validatePack(declaredOnly), /cv-template\.plain\.html: sections: /);
});

// The cover renderer never loads section partials, so a sections/ folder beside
// a cover template is unrelated to it; the CV renderer is the one that reads it.
test('a sections/ folder beside a cover-only pack is not a problem', () => {
  const coverOnly = basePack({
    templates: [baseEntry({ kind: 'cover', files: { cover: 'templates/cover-letter-template.plain.html' }, previews: { cover: 'previews/plain-cover.png' } })],
  });
  const dir = pack(coverOnly, { 'templates/sections/experience.html': '<div></div>' });
  assert.deepEqual(validatePack(dir).filter((p) => /sections/.test(p)), []);
});

test('a sections/ folder beside a pack that has a cv template is still refused', () => {
  const cvOnly = basePack({
    templates: [baseEntry({ kind: 'cv', files: { cv: 'templates/cv-template.plain.html' }, previews: { cv: 'previews/plain-cv.png' } })],
  });
  has(validatePack(pack(cvOnly, { 'templates/sections/experience.html': '<div></div>' })), /cv-template\.plain\.html: sections: /);
});

// A whole-value placeholder is the user's own URL; a placeholder with a file
// name after it ({{NAME}}.png) resolves to a file beside the template at render
// time, and only the template HTML is installed.
test('a placeholder used as the start of a local file name is a local file', () => {
  for (const head of [
    '</head><body><img src="{{NAME}}.png">',
    '</head><body><img src="{{NAME}}/photo.png">',
    '<style>p{background:url({{NAME}}.png)}</style>',
  ]) {
    has(validatePack(styled(head)), /cv-template\.plain\.html: local-file: .*\{\{NAME\}\}/);
  }
});

test('a font name too long for the filesystem is reported, and in a comment ignored, never thrown', () => {
  const long = `${'a'.repeat(300)}.woff2`;
  const active = `<style>@font-face{font-family:x;src:url('./fonts/${long}')}</style>`;
  has(validatePack(styled(active)), /cv-template\.plain\.html: local-file: /);
  assert.deepEqual(validatePack(styled(`<!-- url('./fonts/${long}') -->`)), []);
});

test('inline CSS, data: URLs, placeholders and the shipped fonts are not local files', () => {
  for (const head of [
    '<style>body{color:red}</style>',
    "<style>@font-face{font-family:x;src:url('./fonts/dm-sans-latin.woff2') format('woff2')}</style>",
    '<style>/* @import "theme.css"; */ p::after{content:"@import url(theme.css)"}</style>',
    '<style>@import url("data:text/css,body{}");</style>',
    '<link rel="stylesheet" href="data:text/css,body{}">',
    '<link rel="icon" href="theme.css">',
    '</head><body><img src="{{PHOTO}}"><a href="theme.html">x</a>',
    '</head><body><svg><rect fill="url(#theme)"/></svg>',
  ]) {
    assert.deepEqual(validatePack(styled(head)), [], head);
  }
});

