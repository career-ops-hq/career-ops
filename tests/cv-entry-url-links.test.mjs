// Awards and certifications entries take an optional `url` (#9340): a DOI or a
// certificate's verification page becomes a link on the title, the way a
// projects entry's name already is. Without a url the output stays exactly as
// before, and an unsafe scheme never becomes an href.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const payload = {
  lang: 'en',
  page_format: 'a4',
  candidate: { name: 'Test Candidate', email: 'test@example.com' },
  summary: 'Builds things.',
  experience: [{ company: 'Acme', role: 'Engineer', dates: '2021 – Present', bullets: ['Shipped it.'] }],
  certifications: [{ title: 'Cert A', org: 'Body', year: '2024', url: 'https://verify.example/cert-a' }],
  awards: [{ title: 'Gold Medal', org: 'Olympiad', year: '2019' }],
  skills: [{ category: 'Tools', items: ['Node.js'] }],
};

function run(input, { template } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'cv-entry-url-'));
  const inPath = join(dir, 'in.json');
  const outPath = join(dir, 'out.html');
  writeFileSync(inPath, JSON.stringify(input));
  const args = ['build-cv-html.mjs', inPath, outPath, ...(template ? [template] : [])];
  const r = spawnSync(process.execPath, args, { cwd: ROOT, encoding: 'utf8' });
  return { r, html: () => readFileSync(outPath, 'utf8') };
}

function markdown(input) {
  const dir = mkdtempSync(join(tmpdir(), 'cv-entry-url-md-'));
  const inPath = join(dir, 'in.json');
  const outPath = join(dir, 'out.md');
  writeFileSync(inPath, JSON.stringify(input));
  const r = spawnSync(process.execPath, ['build-cv-html.mjs', inPath, '--markdown', outPath], { cwd: ROOT, encoding: 'utf8' });
  return { r, md: () => readFileSync(outPath, 'utf8') };
}

test('a certification url renders the title as a link', () => {
  const { r, html } = run(payload);
  assert.equal(r.status, 0, describeSpawn(r));
  assert.match(html(), /<span class="cert-title"><a href="https:\/\/verify\.example\/cert-a">Cert A<\/a><\/span>/);
});

test('an award without a url keeps its plain title', () => {
  const { r, html } = run(payload);
  assert.equal(r.status, 0, describeSpawn(r));
  assert.match(html(), /<span class="award-title">Gold Medal<\/span>/);
  assert.doesNotMatch(html(), /<a href="[^"]*"[^>]*>Gold Medal/);
});

test('an award url renders the title as a link too', () => {
  const { r, html } = run({
    ...payload,
    awards: [{ ...payload.awards[0], url: 'https://awards.example/gold' }],
  });
  assert.equal(r.status, 0, describeSpawn(r));
  assert.match(html(), /<span class="award-title"><a href="https:\/\/awards\.example\/gold">Gold Medal<\/a><\/span>/);
});

test('the built-in builder (no section partials) links the title the same way', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cv-entry-url-tpl-'));
  const template = join(dir, 'template.html');
  copyFileSync(join(ROOT, 'templates/cv-template.html'), template);
  const { r, html } = run(payload, { template });
  assert.equal(r.status, 0, describeSpawn(r));
  assert.match(html(), /<span class="cert-title"><a href="https:\/\/verify\.example\/cert-a">Cert A<\/a><\/span>/);
  assert.match(html(), /<span class="award-title">Gold Medal<\/span>/);
});

test('an unsafe url is dropped, never rendered as an href', () => {
  const { r, html } = run({
    ...payload,
    certifications: [{ title: 'Cert A', org: 'Body', url: 'javascript:alert(1)' }],
    awards: [{ title: 'Gold Medal', url: 'data:text/html,<script>alert(1)</script>' }],
  });
  assert.equal(r.status, 0, describeSpawn(r));
  assert.doesNotMatch(html(), /href="(?:javascript|data):/i);
  assert.match(html(), /<span class="cert-title">Cert A<\/span>/);
  assert.match(html(), /<span class="award-title">Gold Medal<\/span>/);
});

test('the title is still escaped inside the link', () => {
  const { r, html } = run({
    ...payload,
    awards: [{ title: 'Gold <script>x</script> Medal', url: 'https://awards.example/gold' }],
  });
  assert.equal(r.status, 0, describeSpawn(r));
  assert.match(html(), /<a href="https:\/\/awards\.example\/gold">Gold &lt;script&gt;x&lt;\/script&gt; Medal<\/a>/);
});

test('the markdown output renders the title as a Markdown link', () => {
  const { r, md } = markdown({
    ...payload,
    awards: [{ ...payload.awards[0], url: 'https://awards.example/gold' }],
  });
  assert.equal(r.status, 0, describeSpawn(r));
  assert.match(md(), /- \*\*\[Cert A\]\(https:\/\/verify\.example\/cert-a\)\*\* — Body · 2024/);
  assert.match(md(), /- \*\*\[Gold Medal\]\(https:\/\/awards\.example\/gold\)\*\* — Olympiad · 2019/);
});

test('the markdown output leaves an entry without a url unchanged', () => {
  const { r, md } = markdown({
    ...payload,
    certifications: [{ title: 'Cert A', org: 'Body', year: '2024' }],
  });
  assert.equal(r.status, 0, describeSpawn(r));
  assert.match(md(), /- \*\*Cert A\*\* — Body · 2024/);
  assert.match(md(), /- \*\*Gold Medal\*\* — Olympiad · 2019/);
});
