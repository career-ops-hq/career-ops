// With GEMINI_API_KEY set, scan-hn asks Gemini for the company, title and location of a post
// that already passed the keywords. A post with two roles can come back as a list, and a value
// with a colon in it is not valid YAML. Such a post was dropped and counted nowhere, although
// a run without a key queued it. It is queued from its header line now.
// Run: node --test tests/scan-hn-unreadable-reply.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { ROOT, NODE } from './helpers.mjs';

const POSTS = {
  Acme: ['Software Engineer', 'Berlin', '```yaml\ncompany: Acme GmbH\ntitle: Software Engineer\nlocation: Berlin\n```'],
  Listed: ['Senior Software Engineer, Software Engineer', 'Remote', '- company: Listed\n  title: Senior Software Engineer\n- company: Listed\n  title: Software Engineer'],
  Colon: ['Software Engineer: Payments', 'Remote', 'company: Colon\ntitle: Software Engineer: Payments\nlocation: Remote'],
  Nested: ['Software Engineer', 'Remote', 'Nested:\n  title: Software Engineer\n  locations:\n    - Remote'],
  Empty: ['Software Engineer', 'Remote', 'company: null\ntitle: Software Engineer\nlocation: null'],
  Prose: ['Software Engineer', 'Remote', 'Here is what I found: the post is by Prose: a software company.'],
  Initech: ['Software Engineer', 'Remote', '[]'],
  Faraway: ['Software Engineer', 'Tokyo', '[]'],
};

/** Run the scanner on POSTS with canned Gemini replies, and read back what it queued. */
function scan(env, posts = Object.keys(POSTS)) {
  const dir = mkdtempSync(join(tmpdir(), 'co-hn-reply-'));
  try {
    mkdirSync(join(dir, 'data'));
    writeFileSync(join(dir, 'portals.yml'), 'hn_hiring:\n  keywords: [Software Engineer]\nlocation_filter:\n  allow: [Remote, Berlin]\n');
    writeFileSync(join(dir, 'data', 'blacklist.md'), '| Company | Since | Scope | Reason |\n|---|---|---|---|\n| Initech | 2026-01-01 | | |\n');
    const children = posts.map((name, id) => ({ id: id + 1, text: `${name} | ${POSTS[name][0]} | ${POSTS[name][1]} | https://${name.toLowerCase()}.example/jobs/1` }));
    writeFileSync(join(dir, 'fixture.json'), JSON.stringify({ children, replies: Object.fromEntries(posts.map((name) => [name, POSTS[name][2]])) }));
    const preload = join(dir, 'preload.mjs');
    writeFileSync(preload, `import { readFileSync } from 'node:fs';
const { children, replies } = JSON.parse(readFileSync(new URL('./fixture.json', import.meta.url), 'utf8'));
const json = (body) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (input, init) => {
  const url = String(input?.url ?? input);
  if (url.includes('/api/v1/search_by_date')) return json({ hits: [{ objectID: '42', title: 'Ask HN: Who is hiring? (December 2026)' }] });
  if (url.includes('/api/v1/items/42')) return json({ children });
  if (!url.includes('generativelanguage.googleapis.com')) throw new Error('network forbidden in test: ' + url);
  const prompt = JSON.parse(init.body).contents[0].parts[0].text;
  const text = replies[Object.keys(replies).find((name) => prompt.includes('\\n' + name + ' |'))];
  return json({ candidates: [{ content: { role: 'model', parts: [{ text }] }, finishReason: 'STOP', index: 0 }] });
};\n`);
    const clean = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(CAREER_OPS_|GEMINI_|PRIVACY_|DOTENV_|NODE_OPTIONS$)/i.test(key)));
    const run = spawnSync(NODE, ['--import', pathToFileURL(preload).href, join(ROOT, 'scan-hn.mjs')],
      { cwd: dir, encoding: 'utf8', timeout: 60000, env: { ...clean, CAREER_OPS_ROOT: dir, ...env } });
    assert.equal(run.status, 0, run.stdout + run.stderr);
    const pipeline = join(dir, 'data', 'pipeline.md');
    const rows = existsSync(pipeline) ? readFileSync(pipeline, 'utf8').split('\n').filter((line) => line.startsWith('- [ ] ')) : [];
    return { out: run.stdout, rows, urls: rows.map((row) => row.split(' ')[3]).sort() };
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

test('a post whose reply names no company or title is queued from its header line', () => {
  const { out, rows, urls } = scan({ GEMINI_API_KEY: 'test-key' });
  assert.deepEqual(urls, ['acme', 'colon', 'empty', 'listed', 'nested', 'prose'].map((name) => `https://${name}.example/jobs/1`), out);
  assert.match(rows.find((row) => row.includes('acme.example')), /\| Acme GmbH \|/, 'a readable reply still wins');
  assert.match(rows.find((row) => row.includes('listed.example')), /\| Listed \|.*Senior Software Engineer, Software Engineer/);
  assert.match(out, /New offers:\s+6\b/);
  // The header line goes through the same blacklist and location filter.
  assert.match(out, /Skipped:\s+1 blacklisted, 1 location filter/);
  assert.match(out, /AI replies unread:\s+7 of 8\b/);
});

test('a key does not lose a post that a run without one queues', () => {
  assert.deepEqual(scan({ GEMINI_API_KEY: 'test-key' }).urls, scan({ GEMINI_API_KEY: '' }).urls);
});

test('the summary has no such line when every reply was read', () => {
  const { out, urls } = scan({ GEMINI_API_KEY: 'test-key' }, ['Acme']);
  assert.deepEqual(urls, ['https://acme.example/jobs/1']);
  assert.doesNotMatch(out, /unread/);
});
