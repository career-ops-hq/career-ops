import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { toRenderCv } from '../generate-rendercv.mjs';

const cli = fileURLToPath(new URL('../generate-rendercv.mjs', import.meta.url));
const themes = ['classic', 'ember', 'engineeringclassic', 'engineeringresumes', 'harvard', 'ink', 'moderncv', 'opal', 'sb2nov'];
const payload = {
  lang: 'vi',
  page_format: 'a4',
  candidate: { name: 'Nguyễn An', title: 'Engineer', phone: '0900000000', email: 'an@example.com' },
  summary: 'Software engineer experienced in developer tooling.',
  experience: [{ company: 'Example Studio', role: 'Engineer', dates: '2022–Present', bullets: ['Built C#Developer tooling.'] }],
  projects: [{ name: 'Build Tools', description: 'Developer tooling for internal builds.', tech: 'C++ and C#' }],
  education: [{ title: 'Computer Science', org: 'Example University', year: 2021 }],
  skills: [{ category: 'Languages', items: ['C++', 'C#'] }],
};
const options = { format: 'letter', theme: 'engineeringresumes', locale: 'vietnamese' };

function withFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'career-ops-rendercv-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const input = join(root, 'payload.json');
  writeFileSync(input, JSON.stringify(payload));
  writeFileSync(join(root, 'cv.md'), `# Nguyễn An

## Professional Summary

Software engineer experienced in developer tooling.

## Work Experience

### Example Studio

**Engineer**
2022–Present

- Built C#Developer tooling.

## Projects

### Build Tools

Developer tooling for internal builds. C++ and C#.

## Education

Computer Science, Example University (2021)

## Skills

Languages: C++, C#
`);
  const env = { ...process.env, CAREER_OPS_ROOT: root };
  delete env.CAREER_OPS_TRACKER;
  delete env.CAREER_OPS_PROFILE;
  return { root, input, env };
}

test('both help flags describe the exporter without a CV or Python', t => {
  const { root, env } = withFixture(t);
  const run = flag => spawnSync(process.execPath, [cli, flag], {
    cwd: root, encoding: 'utf8', env: { ...env, CAREER_OPS_ROOT: join(root, 'missing-workspace'),
      CAREER_OPS_RENDERCV_PYTHON: join(root, 'missing-python') },
  });
  const long = run('--help');
  const short = run('-h');
  assert.equal(long.status, 0, long.stderr);
  assert.equal(short.status, 0, short.stderr);
  assert.match(long.stdout, /^Usage: node generate-rendercv\.mjs/m);
  assert.equal(short.stdout, long.stdout);
});

test('maps the shared CV payload to typed RenderCV entries', () => {
  const { cv, design, locale } = toRenderCv(payload, { ...options, sectionOrder: ['skills', 'education'] });
  assert.equal(design.theme, 'engineeringresumes');
  assert.equal(design.page.size, 'us-letter');
  assert.equal(locale.language, 'vietnamese');
  assert.deepEqual(Object.keys(cv.sections), ['Professional Summary', 'Work Experience', 'Projects', 'Skills', 'Education']);
  assert.deepEqual(cv.sections['Work Experience'][0], {
    company: 'Example Studio', position: 'Engineer', location: undefined, date: '2022–Present', summary: undefined,
    highlights: ['Built C#text("\\u{23}")Developer tooling.'],
  });
  assert.equal(cv.custom_connections[0].placeholder, '0900000000');
  assert.equal(cv.sections.Education[0].date, '2021');
});

test('reports unsupported photos and contact schemes', () => {
  const withContact = candidate => ({ ...payload, candidate: { ...payload.candidate, ...candidate } });
  assert.throws(() => toRenderCv(withContact({ photo: 'photo.png' }), options), /without a photo/);
  assert.throws(() => toRenderCv(withContact({ portfolio: { url: 'ftp://example.com/' } }), options), /HTTP/);
});

test('checks the tailored facts before invoking Python and preserves an existing PDF', t => {
  const { root, input, env } = withFixture(t);
  writeFileSync(input, JSON.stringify({ ...payload, summary: 'Reduced failures by 496%.' }));
  const output = join(root, 'existing.pdf');
  writeFileSync(output, 'previous PDF');
  const result = spawnSync(process.execPath, [cli, input, output], {
    env: { ...env, CAREER_OPS_RENDERCV_PYTHON: join(root, 'missing-python') }, encoding: 'utf8',
  });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /fact check failed/i);
  assert.equal(readFileSync(output, 'utf8'), 'previous PDF');
});

test('renders the bundled themes through the opt-in CLI', {
  skip: !process.env.CAREER_OPS_RENDERCV_PYTHON && 'set CAREER_OPS_RENDERCV_PYTHON to exercise RenderCV',
  timeout: 90_000,
}, async t => {
  const { root, input, env } = withFixture(t);
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  for (const theme of themes) {
    const output = join(root, `${theme}.pdf`);
    const result = spawnSync(process.execPath, [cli, input, output, `--theme=${theme}`], { env, encoding: 'utf8' });
    assert.equal(result.status, 0, `${theme}: ${result.stdout}\n${result.stderr}`);
    assert.ok(existsSync(output));
    const task = getDocument({ data: new Uint8Array(readFileSync(output)), verbosity: 0 });
    try {
      const pdf = await task.promise;
      assert.equal(pdf.numPages, 1, theme);
      const page = await pdf.getPage(1);
      const chars = (await page.getTextContent()).items.map(item => item.str).join('').replace(/\s/gu, '');
      assert.match(chars, /NguyễnAn/u, theme);
      assert.match(chars, /ExampleStudio/u, theme);
      assert.match(chars, /C#Developer/u, theme);
      assert.ok(Math.abs(page.view[2] - 595.28) < 1, `${theme}: expected A4`);
    } finally {
      await task.destroy();
    }
  }
});
