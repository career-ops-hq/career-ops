// tests/scanners-report-what-they-wrote.test.mjs: a scanner or importer reports
// the postings it wrote, not the ones it meant to write.
//
// Each tool decides what is new from the pipeline as it was when it started. If a
// second scan adds one of those postings before this one saves, the shared writer
// skips it, but the tool still counted and named it as added.
//
// Every tool here finds two postings of its own. The preload adds the first one to
// data/pipeline.md at the moment the tool takes the pipeline lock, which is what a
// second scan finishing just before would have done. No network, no browser.
//
// Run:  node --test tests/scanners-report-what-they-wrote.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const href = (file) => JSON.stringify(pathToFileURL(join(ROOT, file)).href);

// A browser with one page, good enough for the three scanners that drive one.
const FAKE_BROWSER = `
import { chromium } from 'playwright';
const locator = { first() { return this; }, isVisible: async () => false, waitFor: async () => {}, click: async () => {}, evaluate: async () => {}, count: async () => 0 };
const answer = (body) => ({ ok: () => true, status: () => 200, json: async () => body });
const page = {
  goto: async () => {}, title: async () => '', content: async () => '', url: () => '', fill: async () => {},
  waitForSelector: async () => {}, waitForLoadState: async () => {}, waitForFunction: async () => {}, close: async () => {},
  locator: () => locator,
  $$eval: async () => ROWS,
  request: { get: async (url) => answer(API(String(url))), post: async (url) => answer(API(String(url))) },
};
const context = { newPage: async () => page, close: async () => {} };
chromium.launch = async () => ({ newContext: async () => context, close: async () => {} });
`;

const LINKEDIN = (id) => `https://www.linkedin.com/jobs/view/${id}`;

const TOOLS = [
  {
    name: 'scan-hn',
    urls: ['https://news.ycombinator.com/item?id=910001', 'https://news.ycombinator.com/item?id=910002'],
    portals: 'hn_hiring:\n  keywords: ["Engineer"]\n',
    preload: (urls) => `import provider from ${href('providers/hackernews.mjs')};
provider.fetch = async () => ${JSON.stringify([
    { title: 'Acme | Data Engineer | Remote', company: 'Acme', location: 'Remote', url: urls[0] },
    { title: 'Globex | Platform Engineer | Remote', company: 'Globex', location: 'Remote', url: urls[1] },
  ])};`,
    args: ['scan-hn.mjs'],
    says: [/^New offers: +1$/m, /^Skipped: +1 already seen$/m, /Success: 1 offers added/],
  },
  {
    name: 'scan-seek',
    urls: ['https://nz.seek.com/job/71', 'https://nz.seek.com/job/72'],
    portals: 'seek_searches:\n  - keyword: engineer\n    max_pages: 1\n',
    preload: () => `globalThis.fetch = async () => new Response('<script>window.SEEK_REDUX_DATA = ' + ${JSON.stringify(JSON.stringify({ jobs: [
      { id: 71, title: 'Data Engineer', advertiser: { description: 'Acme' }, location: 'Auckland' },
      { id: 72, title: 'Platform Engineer', advertiser: { description: 'Globex' }, location: 'Auckland' },
    ] }))} + ';</script>');`,
    args: ['scan-seek.mjs'],
    says: [/^New offers: +1$/m, /^Skipped: +1 already seen$/m],
    check: ({ data }) => {
      const [header, row] = data('scan-runs.tsv').trim().split('\n').map((line) => line.split('\t'));
      assert.deepEqual([row[header.indexOf('new_added')], row[header.indexOf('dupes')]], ['1', '1']);
    },
  },
  {
    name: 'scan-topdev',
    urls: ['https://topdev.vn/viec-lam/data-engineer-acme-81', 'https://topdev.vn/viec-lam/platform-engineer-globex-82'],
    portals: 'topdev_searches:\n  - keyword: engineer\n    max_pages: 1\n',
    preload: (urls) => `const API = () => ({});\nconst ROWS = ${JSON.stringify([
      { title: 'Data Engineer', href: urls[0], company: 'Acme', location: 'Hanoi', texts: [] },
      { title: 'Platform Engineer', href: urls[1], company: 'Globex', location: 'Hanoi', texts: [] },
    ])};\n${FAKE_BROWSER}`,
    args: ['scan-topdev.mjs'],
    says: [/^Duplicates: +1$/m, /^New offers: +1$/m, /^ {2}\+ Globex \| Platform Engineer/m],
    not: /^ {2}\+ Acme/m,
  },
  {
    name: 'scan-interamt',
    urls: ['https://interamt.de/koop/app/stelle?id=91', 'https://interamt.de/koop/app/stelle?id=92'],
    portals: 'interamt_searches: ["Engineer", "Data"]\n',
    preload: () => `const API = () => ({});\nconst ROWS = ${JSON.stringify([
      { title: 'Data Engineer', id: '91', company: 'Acme', modality: '', city: 'Berlin', publishedDate: '', deadline: '' },
      { title: 'Platform Engineer', id: '92', company: 'Globex', modality: '', city: 'Berlin', publishedDate: '', deadline: '' },
    ])};\n${FAKE_BROWSER}`,
    args: ['scan-interamt.mjs', '--all'],
    says: [/^Duplicates: +1$/m, /^New offers: +1$/m, /^ {2}\+ Globex \| Platform Engineer/m],
    not: /^ {2}\+ Acme/m,
  },
  {
    name: 'scan-dayforce',
    urls: ['https://jobs.dayforcehcm.com/en-US/acme/CANDIDATEPORTAL/jobs/61', 'https://jobs.dayforcehcm.com/en-US/acme/CANDIDATEPORTAL/jobs/62'],
    portals: 'dayforce_boards:\n  - name: Acme\n    tenant: acme\n',
    preload: () => `const ROWS = [];
const JOBS = [{ jobPostingId: 61, jobTitle: 'Data Engineer' }, { jobPostingId: 62, jobTitle: 'Platform Engineer' }];
const API = (url) => url.includes('/csrf') ? { csrfToken: 'x' } : JOBS.find((j) => url.includes(String(j.jobPostingId))) ?? { jobPostings: JOBS, offset: 0, count: 2, maxCount: 2 };
${FAKE_BROWSER}`,
    args: ['scan-dayforce.mjs'],
    says: [/^Duplicates: +1$/m, /^New offers: +1$/m, /^ {2}\+ Acme \| Platform Engineer/m],
    not: /^ {2}\+ Acme \| Data Engineer/m,
  },
  {
    // Lists its matches before it saves, so only the "saved" line can say it.
    name: 'scan-ats-full',
    urls: ['https://job-boards.greenhouse.io/acme/jobs/41', 'https://job-boards.greenhouse.io/acme/jobs/42'],
    // The third match has a link the writer refuses; it was never in the pipeline.
    portals: 'title_filter:\n  positive: [engineer]\n',
    files: () => ({ 'data/cache/ats-companies/greenhouse.json': '["acme"]' }),
    preload: (urls) => `import provider from ${href('providers/greenhouse.mjs')};
provider.fetchListing = undefined;
provider.fetch = async () => ${JSON.stringify([
      { title: 'Data Engineer', url: urls[0], company: 'Acme', location: 'Remote', description: '' },
      { title: 'Platform Engineer', url: urls[1], company: 'Acme', location: 'Remote', description: '' },
      { title: 'Software Engineer', url: 'javascript:alert(1)', company: 'Acme', location: 'Remote', description: '' },
    ])}.map((job) => ({ ...job, postedAt: Date.now() }));`,
    args: ['scan-ats-full.mjs', '--ats', 'greenhouse'],
    says: [/^New matches: +3$/m, /^ {2}1 of 3 already in the pipeline$/m, /^ {2}1 of 3 dropped: no safe http\(s\) URL$/m],
  },
  {
    name: 'linkedin-import',
    urls: [LINKEDIN(1000000001), LINKEDIN(1000000002)],
    args: ['linkedin-import.mjs', '--json'],
    input: (urls) => urls.join('\n'),
    says: [/"added":1,"already":1,"found":2,"message":"1 LinkedIn job added\. Open Pipeline to review it\. 1 was already in your list\."/],
  },
  {
    name: 'the LinkedIn alert folder',
    urls: [LINKEDIN(1000000001), LINKEDIN(1000000002)],
    inline: (dir) => `import { importMailDrop } from ${href('lib/linkedin-mail-drop.mjs')};
console.log(JSON.stringify(await importMailDrop(${JSON.stringify({ root: dir, dir: join(dir, 'drop') })})));`,
    files: (urls) => ({ 'drop/alert.txt': urls.join('\n') }),
    says: [/"added":1,"already":1,"found":2,.*"message":"1 LinkedIn job added\."/],
  },
  {
    name: 'openrouter-runner scan',
    urls: ['https://job-boards.greenhouse.io/acme/jobs/51', 'https://job-boards.greenhouse.io/globex/jobs/52'],
    inline: (_dir, urls) => `import { addToPipeline } from ${href('openrouter-runner.mjs')};
console.log('added ' + await addToPipeline(${JSON.stringify([
      { url: urls[0], company: 'Acme', role: 'Data Engineer' },
      { url: urls[1], company: 'Globex', role: 'Platform Engineer' },
    ])}));`,
    says: [/^added 1$/m],
  },
];

function runTool(t, tool, { failing = '', emptied = false, flushFails = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-reports-written-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'data'), { recursive: true });
  mkdirSync(join(dir, 'config'), { recursive: true });
  const pipeline = join(dir, 'data', 'pipeline.md');
  writeFileSync(pipeline, '# Pipeline\n\n## Pending\n\n## Processed\n');
  writeFileSync(join(dir, 'config', 'profile.yml'), '{}\n');
  writeFileSync(join(dir, 'portals.yml'), tool.portals ?? '{}\n');
  for (const [file, text] of Object.entries(tool.files?.(tool.urls) ?? {})) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
  const preload = join(dir, 'preload.mjs');
  const other = `- [ ] ${tool.urls[0]} | Acme | Data Engineer\n\n`;
  writeFileSync(preload, `import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const mkdir = fs.mkdirSync;
let added = false;
const fsync = fs.fsyncSync;
let flushFails = ${flushFails};
fs.fsyncSync = (fd) => {
  if (flushFails && fs.fstatSync(fd).isDirectory()) { flushFails = false; throw Object.assign(new Error('flush failed'), { code: 'EIO' }); }
  return fsync(fd);
};
fs.mkdirSync = (path, ...rest) => {
  if (${JSON.stringify(Boolean(failing))} && String(path).endsWith(${JSON.stringify(`${failing}.lock`)})) throw Object.assign(new Error('no space left'), { code: 'ENOSPC' });
  if (${emptied} && added && String(path).endsWith('pipeline.md.lock')) fs.writeFileSync(${JSON.stringify(pipeline)}, '# Pipeline\\n\\n## Pending\\n');
  if (!added && String(path).endsWith('pipeline.md.lock')) {
    added = true;
    const text = fs.readFileSync(${JSON.stringify(pipeline)}, 'utf8');
    fs.writeFileSync(${JSON.stringify(pipeline)}, text.replace('## Processed', () => ${JSON.stringify(other)} + '## Processed'));
  }
  return mkdir(path, ...rest);
};
syncBuiltinESMExports();
globalThis.fetch = async (url) => { throw new Error('unexpected request: ' + url); };
${(tool.preload?.(tool.urls) ?? '').replace("from 'playwright'", `from ${JSON.stringify(import.meta.resolve('playwright'))}`)}
`);
  const what = tool.inline ? ['--input-type=module', '-e', tool.inline(dir, tool.urls)] : [join(ROOT, tool.args[0]), ...tool.args.slice(1)];
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^CAREER_OPS_|^GEMINI_API_KEY$/.test(key)) delete env[key];
  const result = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, ...what], {
    cwd: dir, encoding: 'utf8', timeout: 60_000, input: tool.input?.(tool.urls) ?? '',
    env: { ...env, CAREER_OPS_ROOT: dir, CAREER_OPS_PORTALS: join(dir, 'portals.yml'), CAREER_OPS_PROFILE: join(dir, 'config', 'profile.yml') },
  });
  return { result, data: (name) => readFileSync(join(dir, 'data', name), 'utf8') };
}

for (const tool of TOOLS) {
  test(`${tool.name} does not report a posting another scan added first`, (t) => {
    const { result, data } = runTool(t, tool);
    assert.equal(result.status, 0, describeSpawn(result));
    for (const url of tool.urls) assert.equal(data('pipeline.md').split(url).length, 2, `${url} is not in the pipeline once: ${describeSpawn(result)}`);
    for (const line of tool.says) assert.match(result.stdout, line);
    if (tool.not) assert.doesNotMatch(result.stdout, tool.not);
    tool.check?.({ data });
  });
}

// The postings are saved before the scan history and the run log. When only one of
// those cannot be written, the run says so and still reports what it saved.
const SAVES_THEN_RECORDS = [
  ...['scan-hn', 'scan-seek', 'scan-topdev', 'scan-dayforce', 'scan-ats-full', 'openrouter-runner scan'].map((name) => [name, 'scan-history.tsv']),
  ['scan-seek', 'scan-runs.tsv'],
];

for (const [name, file] of SAVES_THEN_RECORDS) {
  const tool = TOOLS.find((entry) => entry.name === name);
  test(`${name} reports what it saved when ${file} cannot be written`, (t) => {
    const { result, data } = runTool(t, tool, { failing: file });
    assert.equal(result.status, 0, describeSpawn(result));
    for (const url of tool.urls) assert.equal(data('pipeline.md').split(url).length, 2, `${url} is not in the pipeline once: ${describeSpawn(result)}`);
    for (const line of tool.says) assert.match(result.stdout, line);
    assert.deepEqual(result.stderr.match(/^.*could not save.*$/gm), [`⚠️  could not save ${file}: no space left`]);
    assert.doesNotMatch(result.stdout, /saved to .*scan-history/);
  });
}

for (const name of new Set(SAVES_THEN_RECORDS.map(([tool]) => tool))) {
  const tool = TOOLS.find((entry) => entry.name === name);
  test(`${name} still fails when the postings themselves cannot be saved`, (t) => {
    const { result, data } = runTool(t, tool, { failing: 'pipeline.md' });
    assert.equal(result.status, 1, describeSpawn(result));
    assert.match(result.stderr, /no space left/);
    assert.doesNotMatch(result.stderr, /could not save/);
    for (const url of tool.urls) assert.ok(!data('pipeline.md').includes(url));
  });
}

for (const name of ['scan-topdev', 'scan-dayforce']) {
  test(`${name} warns once when the rows for skipped postings cannot be written either`, (t) => {
    const tool = TOOLS.find((entry) => entry.name === name);
    const { result } = runTool(t, { ...tool, portals: `${tool.portals}title_filter:\n  positive: ["platform"]\n` }, { failing: 'scan-history.tsv' });
    assert.equal(result.status, 0, describeSpawn(result));
    assert.match(result.stdout, /^Filtered by title: +1$/m);
    assert.match(result.stdout, /^New offers: +1$/m);
    assert.equal(result.stderr.match(/could not save scan-history\.tsv/g)?.length, 1, describeSpawn(result));
  });
}

test('scan-interamt does not call an offer it could not save new or a duplicate', (t) => {
  const tool = TOOLS.find(({ name }) => name === 'scan-interamt');
  const { result, data } = runTool(t, tool, { failing: 'pipeline.md' });
  assert.match(result.stdout, /^Duplicates: +0$/m, describeSpawn(result));
  assert.match(result.stdout, /^New offers: +0$/m);
  assert.match(result.stdout, /"Engineer": no space left/);
  assert.doesNotMatch(data('pipeline.md'), /interamt/);
});

test('scan-interamt counts an offer that is saved although the folder could not be flushed', { skip: process.platform === 'win32' && 'a folder cannot be opened to flush it' }, (t) => {
  const tool = TOOLS.find(({ name }) => name === 'scan-interamt');
  const { result, data } = runTool(t, tool, { flushFails: true });
  assert.match(result.stdout, /"Engineer": flush failed/, describeSpawn(result));
  assert.match(data('pipeline.md'), /Globex/);
  assert.match(result.stdout, /^New offers: +1$/m);
  assert.equal(result.stdout.match(/^ {2}\+ Globex/gm)?.length, 1);
});

test('scan-interamt names an offer once when a later keyword has to write it again', (t) => {
  const tool = TOOLS.find(({ name }) => name === 'scan-interamt');
  // The pipeline is emptied between the two keywords, so the second save adds both.
  const { result } = runTool(t, tool, { emptied: true });
  assert.match(result.stdout, /^Duplicates: +0$/m, describeSpawn(result));
  assert.match(result.stdout, /^New offers: +2$/m);
  assert.equal(result.stdout.match(/^ {2}\+ Globex/gm)?.length, 1);
});
