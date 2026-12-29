// tests/known-job-new-link.test.mjs: a job the user already has stays out of
// data/pipeline.md when it is posted again under a new link, whichever scan
// meets it.
//
// scan.mjs compares postings by link and by company with title. The other
// scanners and importers compared links only, so an applied or queued job came
// back as new from each of them. They now ask scan.mjs's own check, through
// lib/admission-gate.mjs, and say how many postings it left out.
//
// Each command runs for real in a child process, on a data root of its own. The
// network and the browser are stubbed; a request that is not fails the run.
//
// Run:  node --test tests/known-job-new-link.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describeSpawn } from './helpers/describe-spawn.mjs';
import { buildKnownRoleGate, filterFingerprints } from '../scan-ats-full.mjs';
import { foldBoardResult } from '../scan-dayforce.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const href = (file) => JSON.stringify(pathToFileURL(join(ROOT, file)).href);

const TRACKER = [
  '| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |',
  '|---|---|---|---|---|---|---|---|---|---|',
  '| 1 | 2026-01-01 | Acme | Data Engineer | 4.0/5 | Applied | ❌ | — | — | https://old.example/acme/1 |',
  '',
].join('\n');
const PIPELINE = '# Pipeline\n\n## Pending\n\n- [ ] https://old.example/acme/2 | Acme | Queued Engineer\n\n## Processed\n';

function sandbox(t, files = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-known-job-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const all = { 'config/profile.yml': '{}\n', 'portals.yml': '{}\n', 'data/applications.md': TRACKER, 'data/pipeline.md': PIPELINE, ...files };
  for (const [file, text] of Object.entries(all)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
  return dir;
}

function run(dir, args) {
  const env = { ...process.env };
  // Every setting that could send the child to other files or change a verdict.
  for (const name of Object.keys(env)) if (name.startsWith('CAREER_OPS_') || name.startsWith('GEMINI_')) delete env[name];
  Object.assign(env, { CAREER_OPS_ROOT: dir, CAREER_OPS_DNS_LOOKUPS_PER_MIN: '0', CAREER_OPS_HOST_PACING: '0', GEMINI_API_KEY: '' });
  const result = spawnSync(process.execPath, args, { cwd: dir, encoding: 'utf8', timeout: 60_000, env });
  assert.equal(result.status, 0, describeSpawn(result));
  return result;
}

const read = (dir, file) => { try { return readFileSync(join(dir, file), 'utf8'); } catch { return ''; } };
/** The links a run added to the pipeline, without the one that was queued before. */
const added = (dir) => [...read(dir, 'data/pipeline.md').matchAll(/^- \[ \] (\S+)/gm)].map((m) => m[1]).filter((url) => url !== 'https://old.example/acme/2');

// ── the commands ─────────────────────────────────────────────────────

const FAKE_BROWSER = `
import { chromium } from ${JSON.stringify(import.meta.resolve('playwright'))};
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

// Four postings each: the applied job and the queued job under new links, one
// new job, and that new job again under a second link.
const TITLES = ['Data Engineer', 'Queued Engineer', 'Platform Engineer', 'Platform Engineer'];

// Gemini reads title and company from the header `<company> | <title>`.
const FAKE_GEMINI = `process.env.GEMINI_API_KEY = 'fake';
globalThis.fetch = async (url, init) => {
  if (!String(url).includes('generativelanguage')) throw new Error('unexpected request: ' + url);
  const [company, title] = JSON.parse(init.body).contents[0].parts[0].text.split('\\n')[1].split(' | ');
  return Response.json({ candidates: [{ content: { role: 'model', parts: [{ text: 'company: ' + company + '\\ntitle: ' + title }] } }] });
};`;

const COMMANDS = [
  {
    name: 'scan-hn',
    urls: [1, 2, 3, 4].map((n) => `https://news.ycombinator.com/item?id=9200${n}`),
    portals: 'hn_hiring:\n  keywords: ["Engineer"]\n',
    preload: (urls) => `import provider from ${href('providers/hackernews.mjs')};
${FAKE_GEMINI}
provider.fetch = async () => ${JSON.stringify(urls.map((url, i) => ({ title: `Acme | ${TITLES[i]} | Remote`, company: 'Acme', location: 'Remote', url })))};`,
    args: ['scan-hn.mjs'],
    says: /^Skipped: +3 same role already known$/m,
  },
  {
    name: 'scan-topdev',
    urls: [1, 2, 3, 4].map((n) => `https://topdev.vn/viec-lam/engineer-acme-8${n}`),
    portals: 'topdev_searches:\n  - keyword: engineer\n    max_pages: 1\n',
    preload: (urls) => `const API = () => ({});
const ROWS = ${JSON.stringify(urls.map((url, i) => ({ title: TITLES[i], href: url, company: 'Acme', location: 'Hanoi', texts: [] })))};
${FAKE_BROWSER}`,
    args: ['scan-topdev.mjs'],
    says: /^Same role known: +3$/m,
  },
  {
    name: 'scan-interamt',
    urls: [1, 2, 3, 4].map((n) => `https://interamt.de/koop/app/stelle?id=9${n}`),
    portals: 'interamt_searches: ["Engineer"]\n',
    preload: () => `const API = () => ({});
const ROWS = ${JSON.stringify(TITLES.map((title, i) => ({ title, id: `9${i + 1}`, company: 'Acme', modality: '', city: 'Berlin', publishedDate: '', deadline: '' })))};
${FAKE_BROWSER}`,
    args: ['scan-interamt.mjs', '--all'],
    says: /^Same role known: +3$/m,
  },
  {
    name: 'scan-dayforce',
    urls: [1, 2, 3, 4].map((n) => `https://jobs.dayforcehcm.com/en-US/acme/CANDIDATEPORTAL/jobs/6${n}`),
    portals: 'dayforce_boards:\n  - name: Acme\n    tenant: acme\n',
    preload: () => `const ROWS = [];
const JOBS = ${JSON.stringify(TITLES.map((jobTitle, i) => ({ jobPostingId: 61 + i, jobTitle })))};
const API = (url) => url.includes('/csrf') ? { csrfToken: 'x' } : JOBS.find((j) => url.includes(String(j.jobPostingId))) ?? { jobPostings: JOBS, offset: 0, count: 4, maxCount: 4 };
${FAKE_BROWSER}`,
    args: ['scan-dayforce.mjs'],
    says: /^Same role known: +3$/m,
  },
  {
    name: 'scan-ats-full',
    urls: [1, 2, 3, 4].map((n) => `https://job-boards.greenhouse.io/acme/jobs/4${n}`),
    portals: 'title_filter:\n  positive: [engineer]\n',
    files: { 'data/cache/ats-companies/greenhouse.json': '["acme"]' },
    preload: (urls) => `import provider from ${href('providers/greenhouse.mjs')};
provider.fetchListing = undefined;
provider.fetch = async () => ${JSON.stringify(urls.map((url, i) => ({ title: TITLES[i], url, company: 'acme', location: 'Remote', description: '' })))}.map((job) => ({ ...job, postedAt: Date.now() }));`,
    args: ['scan-ats-full.mjs', '--ats', 'greenhouse'],
    says: /^Same role known: +3 skipped \(company and title already in /m,
  },
  {
    name: 'openrouter-runner scan',
    urls: [1, 2, 3, 4].map((n) => `https://job-boards.greenhouse.io/acme/jobs/5${n}`),
    inline: (urls) => `import { addToPipeline } from ${href('openrouter-runner.mjs')};
await addToPipeline(${JSON.stringify(urls.map((url, i) => ({ url, company: 'Acme', role: TITLES[i] })))});`,
    says: /^Skipped: 3 same role already known$/m,
  },
];

for (const command of COMMANDS) {
  test(`${command.name}: a known job under a new link is left out and counted`, (t) => {
    const dir = sandbox(t, { ...(command.portals ? { 'portals.yml': command.portals } : {}), ...command.files });
    const args = [];
    if (command.preload) {
      const preload = join(dir, 'preload.mjs');
      writeFileSync(preload, `globalThis.fetch = async (url) => { throw new Error('unexpected request: ' + url); };\n${command.preload(command.urls)}\n`);
      args.push('--import', pathToFileURL(preload).href, join(ROOT, command.args[0]), ...command.args.slice(1));
    } else {
      args.push('--input-type=module', '-e', command.inline(command.urls));
    }
    const result = run(dir, args);
    assert.deepEqual(added(dir), [command.urls[2]], result.stdout);
    assert.match(result.stdout, command.says);
    // A row for a left-out link would keep that link out for good.
    const history = read(dir, 'data/scan-history.tsv');
    assert.ok(history.includes(command.urls[2]), 'the new job is recorded');
    for (const url of [command.urls[0], command.urls[1], command.urls[3]]) assert.ok(!history.includes(url), `${url} has a history row:\n${history}`);
  });
}

/** Run one of COMMANDS on other rows: a preload built from its own template. */
function runCommand(t, name, body, { files = {}, args = [] } = {}) {
  const command = COMMANDS.find((c) => c.name === name);
  const dir = sandbox(t, { ...(command.portals ? { 'portals.yml': command.portals } : {}), ...command.files, ...files });
  const preload = join(dir, 'preload.mjs');
  writeFileSync(preload, `globalThis.fetch = async (url) => { throw new Error('unexpected request: ' + url); };\n${body}\n`);
  return { dir, result: run(dir, ['--import', pathToFileURL(preload).href, join(ROOT, command.args[0]), ...command.args.slice(1), ...args]) };
}

test('a known job listed twice, with and without a slash at the end, gets no history row', (t) => {
  const url = 'https://topdev.vn/viec-lam/engineer-acme-81';
  const { dir, result } = runCommand(t, 'scan-topdev', `const API = () => ({});
const ROWS = ${JSON.stringify([url, `${url}/`].map((href) => ({ title: 'Data Engineer', href, company: 'Acme', location: 'Hanoi', texts: [] })))};
${FAKE_BROWSER}`);
  assert.deepEqual(added(dir), [], result.stdout);
  assert.match(result.stdout, /^Same role known: +2$/m);
  assert.ok(!existsSync(join(dir, 'data/scan-history.tsv')) || !read(dir, 'data/scan-history.tsv').includes(url), 'no history row');
});

// The name each source writes when it read no employer is not a company: two
// such postings with one title are two employers' jobs.
for (const [name, body] of [
  ['scan-hn', `import provider from ${href('providers/hackernews.mjs')};
${FAKE_GEMINI}
provider.fetch = async () => [1, 2].map((n) => ({ title: 'Stealth Startup | Platform Engineer | Remote', company: 'Stealth Startup', location: 'Remote', url: 'https://news.ycombinator.com/item?id=9300' + n }));`],
  ['scan-topdev', `const API = () => ({});
const ROWS = [1, 2].map((n) => ({ title: 'Platform Engineer', href: 'https://topdev.vn/viec-lam/engineer-9' + n, company: '', location: 'Hanoi', texts: [] }));
${FAKE_BROWSER}`],
  ['scan-interamt', `const API = () => ({});
const ROWS = [1, 2].map((n) => ({ title: 'Platform Engineer', id: '7' + n, company: 'Interamt', modality: '', city: 'Berlin', publishedDate: '', deadline: '' }));
${FAKE_BROWSER}`],
]) {
  test(`${name}: two postings that name no employer are two jobs`, (t) => {
    const { dir, result } = runCommand(t, name, body);
    assert.equal(added(dir).length, 2, result.stdout);
  });
}

test('scan-hn without Gemini: two posts with one header line are two jobs', (t) => {
  const { dir, result } = runCommand(t, 'scan-hn', `import provider from ${href('providers/hackernews.mjs')};
provider.fetch = async () => [1, 2].map((n) => ({ title: 'Acme | Multiple Engineer roles | Remote', company: 'Acme', location: 'Remote', url: 'https://news.ycombinator.com/item?id=9400' + n }));`);
  assert.equal(added(dir).length, 2, result.stdout);
});

test('openrouter-runner scan: requisition numbers, aggregators and nameless boards count as in scan.mjs', (t) => {
  const board = (name, slug, extra = '') => `  - ${name ? `name: ${name}\n    ` : ''}api: https://boards-api.greenhouse.io/v1/boards/${slug}/jobs${extra}\n`;
  const dir = sandbox(t, {
    'portals.yml': `tracked_companies:\n${board('Globex', 'globex')}${board('TalentPool', 'talentpool', '\n    aggregator: true')}${board('', 'one')}${board('', 'two')}`,
  });
  const job = (n, requisition_id) => ({ title: 'Nurse', absolute_url: `https://job-boards.greenhouse.io/x/jobs/${n}`, requisition_id });
  const jobs = { globex: [job(1, 'R-1001'), job(2, 'R-1002'), job(3, 'R-1001')], talentpool: [job(4), job(5)], one: [job(6)], two: [job(7)] };
  const preload = join(dir, 'preload.mjs');
  // The runner checks each address before its request, so the lookup is stubbed too.
  writeFileSync(preload, `import { setHostResolver } from ${href('liveness-browser.mjs')};
setHostResolver(async () => ['93.184.216.34']);
const JOBS = ${JSON.stringify(jobs)};
globalThis.fetch = async (url) => new Response(JSON.stringify({ jobs: JOBS[String(url).split('/').at(-2)] }), { status: 200 });\n`);
  const result = run(dir, ['--import', pathToFileURL(preload).href, join(ROOT, 'openrouter-runner.mjs'), 'scan']);
  assert.deepEqual(added(dir).map((url) => Number(url.split('/').pop())).sort(), [1, 2, 4, 5, 6, 7], result.stdout + result.stderr);
  assert.match(result.stdout, /^Skipped: 1 same role already known$/m);
});

// ── the shared check ─────────────────────────────────────────────────

/** Verdicts of one gate per case, from a child that reads the sandbox's files. */
function verdicts(dir, cases) {
  const file = join(dir, 'cases.json');
  writeFileSync(file, JSON.stringify(cases));
  const result = run(dir, ['--input-type=module', '-e', `
    import { readFileSync } from 'node:fs';
    import { createAdmissionGate } from ${href('lib/admission-gate.mjs')};
    const cases = JSON.parse(readFileSync(${JSON.stringify(file)}, 'utf8'));
    console.log(JSON.stringify(cases.map(({ config = {}, options = {}, offers }) => {
      const gate = createAdmissionGate({ config, ...options });
      return offers.map((offer) => gate.check(offer));
    })));
  `]);
  return JSON.parse(result.stdout);
}

let next = 0;
const posting = (company, title, extra = {}) => ({ url: `https://jobs.example/${++next}`, company, title, location: 'Berlin', ...extra });

test('the gate compares company and title by the rules of scan.mjs', (t) => {
  const dir = sandbox(t);
  const known = 'duplicate-role';
  const table = [
    ['the same title at another company is another job', {}, [posting('Globex', 'Data Engineer')], [null]],
    ['another title at the same company is another job', {}, [posting('Acme', 'Data Scientist')], [null]],
    ['a company alias counts as the same company', { config: { company_aliases: { Acme: ['Acme Holdings'] } } }, [posting('Acme Holdings', 'Data Engineer')], [known]],
    ['two cities are one job by default', {}, [posting('Globex', 'Nurse', { location: 'Berlin' }), posting('Globex', 'Nurse', { location: 'Munich' })], [null, known]],
    ['two cities are two jobs with dedup_include_location', { config: { scan_history: { dedup_include_location: true } } },
      [posting('Globex', 'Nurse', { location: 'Berlin' }), posting('Globex', 'Nurse', { location: 'Munich' }), posting('Globex', 'Nurse', { location: 'Berlin' })], [null, null, known]],
    ['two requisition numbers are two openings', {},
      [posting('Globex', 'Nurse', { requisitionId: 'R-1001' }), posting('Globex', 'Nurse', { requisitionId: 'R-1002' }), posting('Globex', 'Nurse', { requisitionId: 'R-1001' })], [null, null, known]],
    ['postings with no employer are compared by link', {}, ['', '', '—', '—'].map((company) => posting(company, 'Nurse')), Array(4).fill(null)],
    ['postings with no title are compared by link', {}, [undefined, undefined, '', '—', '(m/w/d)', '❤️', '⚙️'].map((title) => posting('Globex', title)), Array(7).fill(null)],
    ['a title in another script is a title', {}, [posting('Globex', '研究員'), posting('Globex', '研究員')], [null, known]],
    ['a stand-in for the employer is no employer', { options: { unnamedEmployers: ['HN'] } }, [posting('HN', 'Nurse'), posting('HN', 'Nurse')], [null, null]],
    ['jobs under the name of an aggregator are different employers\'', { config: { job_boards: [{ name: 'Talent Pool', aggregator: true }] } },
      [posting('Talent Pool', 'Nurse'), posting('Talent Pool', 'Nurse'), posting('talent-pool', 'Nurse'), posting('talent-pool', 'Nurse')], [null, null, null, null]],
    ['an aggregator is recognized by its alias, and by `company`', { config: { company_aliases: { 'Talent Pool Inc.': ['tp-jobs'] },
      tracked_companies: [{ name: 'Talent Pool Inc.', aggregator: true }, { company: 'Agency', aggregator: true }, null, { aggregator: true }] } },
      [posting('tp-jobs', 'Nurse'), posting('tp-jobs', 'Nurse'), posting('talent-pool', 'Nurse'), posting('Agency', 'Nurse'), posting('Agency', 'Nurse'), posting('Globex', 'Nurse'), posting('Globex', 'Nurse')], [null, null, null, null, null, null, known]],
    ['an entry without the mark is one employer', { config: { tracked_companies: [{ name: 'Talent Pool' }] } }, [posting('Talent Pool', 'Nurse'), posting('Talent Pool', 'Nurse')], [null, known]],
    ['a Telegram post is compared by link', {}, [{ ...posting('Acme', 'Data Engineer'), url: 'https://t.me/jobs_channel/41' }], [null]],
    ['two languages are two jobs with dedup_include_language', { config: { scan_history: { dedup_include_language: true } } },
      [posting('Globex', 'Nurse', { language: 'de' }), posting('Globex', 'Nurse', { language: 'en' }), posting('Globex', 'Nurse', { language: 'de' })], [null, null, known]],
    ['a posting a filter drops does not take the place of one that passes', { config: { location_filter: { allow: ['Berlin'] } } },
      [posting('Globex', 'Nurse', { location: 'Munich' }), posting('Globex', 'Nurse')], ['location', null]],
    ['results that are no job postings are compared by link', { options: { roles: null } }, [posting('Acme', 'Data Engineer')], [null]],
  ];
  const got = verdicts(dir, table.map(([, setup, offers]) => ({ ...setup, offers })));
  table.forEach(([name, , , want], i) => assert.deepEqual(got[i], want, name));
});

test('a job past the recheck window may come back under a new link', (t) => {
  const history = 'url\tfirst_seen\tportal\ttitle\tcompany\tstatus\nhttps://old.example/globex/1\t2025-01-01\tgreenhouse\tNurse\tGlobex\tadded\n';
  const dir = sandbox(t, { 'data/scan-history.tsv': history });
  const offers = [posting('Globex', 'Nurse')];
  assert.deepEqual(verdicts(dir, [{ offers }, { config: { scan_history: { recheck_after_days: 30 } }, offers }]), [['duplicate-role'], [null]]);
});

test('a ticked-off job may come back after the recheck window, unless a report or the tracker knows it', (t) => {
  const url = 'https://old.example/globex/1';
  const ticked = {
    'data/scan-history.tsv': `url\tfirst_seen\tportal\ttitle\tcompany\tstatus\n${url}\t2025-01-01\tgreenhouse\tNurse\tGlobex\tadded\n`,
    'data/pipeline.md': `# Pipeline\n\n## Pending\n\n- [x] ${url} | Globex | Nurse\n`,
  };
  const config = { scan_history: { recheck_after_days: 30 } };
  const offers = [[{ ...posting('Globex', 'Nurse'), url }], [posting('Globex', 'Nurse')]];
  const got = (files, setup = { config }) => verdicts(sandbox(t, { ...ticked, ...files }), offers.map((list) => ({ ...setup, offers: list }))).flat();
  const kept = ['duplicate-role', 'duplicate-role'];
  assert.deepEqual(got({}), [null, null], 'only ticked off: its old and a new link both pass');
  assert.deepEqual(got({}, {}), ['seen', 'duplicate-role'], 'no window set');
  assert.deepEqual(got({ 'data/applications.md': TRACKER.replace('Acme', 'Globex').replace('Data Engineer', 'Nurse').replace('https://old.example/acme/1', '—') }), kept, 'applied to, with no link in the tracker');
  assert.deepEqual(got({ 'reports/001-globex.md': `# Evaluation\n\n**URL:** ${url}\n` }), kept, 'evaluated, with no tracker row');
});

test('a caller that may still drop a posting claims its company and title later', (t) => {
  const dir = sandbox(t);
  const result = run(dir, ['--input-type=module', '-e', `
    import { createAdmissionGate } from ${href('lib/admission-gate.mjs')};
    const gate = createAdmissionGate({ config: {} });
    const nurse = (n) => ({ url: 'https://jobs.example/later/' + n, company: 'Globex', title: 'Nurse', location: '' });
    const out = [gate.check(nurse(1), { claimRole: false }), gate.check(nurse(2), { claimRole: false })];
    gate.claimRole(nurse(2));
    out.push(gate.check(nurse(3)));
    console.log(JSON.stringify(out));
  `]);
  assert.deepEqual(JSON.parse(result.stdout), [null, null, 'duplicate-role']);
});

test('scan-interamt: a posting the date check drops does not hide a newer one', (t) => {
  const dir = sandbox(t, {
    'portals.yml': 'interamt_searches: ["Engineer"]\n',
    'data/scan-history.tsv': 'url\tfirst_seen\tportal\ttitle\tcompany\tstatus\nhttps://interamt.de/koop/app/stelle?id=1\t2026-06-01\tinteramt\tClerk\tStadt\tadded\n',
  });
  const row = (id, publishedDate) => ({ title: 'Platform Engineer', id, company: 'Globex', modality: '', city: 'Berlin', publishedDate, deadline: '' });
  const preload = join(dir, 'preload.mjs');
  writeFileSync(preload, `const API = () => ({});\nconst ROWS = ${JSON.stringify([row('95', '01.01.2026'), row('96', '15.06.2026')])};\n${FAKE_BROWSER}`);
  const result = run(dir, ['--import', pathToFileURL(preload).href, join(ROOT, 'scan-interamt.mjs')]);
  assert.match(result.stdout, /^Filtered by date: +1$/m, 'premise: the older one is dropped by its date');
  assert.deepEqual(added(dir), ['https://interamt.de/koop/app/stelle?id=96'], result.stdout);
});

test('plugins are compared by link only: the jobs of one mail share its subject as title', (t) => {
  const dir = sandbox(t);
  const result = run(dir, ['--input-type=module', '-e', `
    import { admitPluginJobs } from ${href('plugins.mjs')};
    const lead = (n) => ({ title: 'Data Engineer', url: 'https://jobs.example/mail/' + n, company: 'Acme' });
    const { jobs, counts } = admitPluginJobs([lead(1), lead(2), lead(3), lead(1)], { id: 'gmail', jobPostings: true });
    console.log(JSON.stringify([jobs.map((j) => j.url.slice(-1)), counts.duplicateRole]));
  `]);
  assert.deepEqual(JSON.parse(result.stdout), [['1', '2', '3'], 0]);
});

// ── Dayforce boards ──────────────────────────────────────────────────

test('foldBoardResult: a known job is counted once and never recorded', () => {
  const roles = new Set(['Data Engineer']);
  const seenRoles = { seenUrls: new Set(), has: (o) => roles.has(o.title), add: (o) => { roles.add(o.title); } };
  const lists = () => ({ titleSkipped: [], locationSkipped: [], contentSkipped: [], countryEligibilitySkipped: [], visaSkipped: [] });
  const acc = { seen: new Set(), ...lists(), dupeSkipped: [], newOffers: [], roleSkipped: new Map(), seenRoles };
  const url = (n) => `https://jobs.dayforcehcm.com/en-US/acme/CANDIDATEPORTAL/jobs/${n}`;
  foldBoardResult({ ...lists(), found: [{ url: url(1), title: 'Data Engineer' }, { url: url(2), title: 'Nurse' }] }, 'Board A', acc);
  foldBoardResult({ ...lists(), found: [{ url: url(1), title: 'Data Engineer' }], titleSkipped: [] }, 'Board B', acc);
  foldBoardResult({ ...lists(), found: [], titleSkipped: [{ url: url(1), title: 'Data Engineer' }] }, 'Board C', acc);
  assert.deepEqual([...acc.roleSkipped.values()].map((o) => o.url), [url(1)]);
  assert.deepEqual(acc.newOffers.map((o) => o.url), [url(2)]);
  assert.deepEqual([acc.dupeSkipped, acc.titleSkipped], [[], []], 'nothing that would write a history row for it');
});

// ── the full sweep ───────────────────────────────────────────────────

/** loadSeenRoles without files: company and title only. */
function rolesOf(...known) {
  const seen = new Set(known);
  const key = (o) => `${o.company}|${o.title}`;
  return { seenUrls: new Set(), has: (o) => seen.has(key(o)), add: (o) => { seen.add(key(o)); } };
}

test('the sweep gate claims a match at once, and under --liveness only once it is verified', () => {
  const nurse = (n) => ({ url: `https://jobs.example/sweep/${n}`, company: 'Globex', title: 'Nurse' });
  const applied = { url: 'https://jobs.example/sweep/0', company: 'Acme', title: 'Data Engineer' };

  const plain = buildKnownRoleGate(rolesOf('Acme|Data Engineer'), { blacklist: new Map() });
  assert.deepEqual([applied, nurse(1), nurse(2)].map((o) => plain.keeps(o)), [false, true, false]);
  assert.equal(plain.dropped, 2);

  const live = buildKnownRoleGate(rolesOf('Acme|Data Engineer'), { blacklist: new Map(), liveness: true });
  assert.deepEqual([applied, nurse(1), nurse(2)].map((o) => live.keeps(o)), [false, true, true], 'the first link may be dead');
  assert.deepEqual([nurse(2), nurse(3)].map((o) => live.keepsVerified(o)), [true, false]);
  assert.equal(live.dropped, 2);

  assert.equal(buildKnownRoleGate(rolesOf(), {}, 5).dropped, 5, 'a resumed run goes on counting');
});

test('the sweep: a blacklisted posting takes no place, and is counted as blacklisted', (t) => {
  const dir = sandbox(t, {
    'portals.yml': 'title_filter:\n  positive: [engineer]\n',
    'data/blacklist.md': '| Company | Since | Scope | Reason |\n|---|---|---|---|\n| blocked.example | 2026-01-01 | domain | |\n',
    'data/cache/ats-companies/greenhouse.json': '["globex"]',
  });
  const jobs = ['https://blocked.example/jobs/1', 'https://job-boards.greenhouse.io/globex/jobs/2']
    .map((url) => ({ title: 'Platform Engineer', url, company: 'globex', location: 'Remote', description: '' }));
  const preload = join(dir, 'preload.mjs');
  writeFileSync(preload, `import provider from ${href('providers/greenhouse.mjs')};
provider.fetchListing = undefined;
provider.fetch = async () => ${JSON.stringify(jobs)}.map((job) => ({ ...job, postedAt: Date.now() }));
globalThis.fetch = async (url) => { throw new Error('unexpected request: ' + url); };\n`);
  const result = run(dir, ['--import', pathToFileURL(preload).href, join(ROOT, 'scan-ats-full.mjs'), '--ats', 'greenhouse', '--json']);
  const out = JSON.parse(result.stdout);
  assert.deepEqual(added(dir), [jobs[1].url]);
  assert.deepEqual([out.postingsFilteredBlacklist, out.postingsDroppedKnownRole], [1, 0]);
});

test('the sweep: --resume leaves out a saved match that became known, and keeps its count', (t) => {
  const portals = { title_filter: { positive: ['engineer'] } };
  const match = (title, n) => ({ title, url: `https://job-boards.greenhouse.io/acme/jobs/7${n}`, company: 'acme', location: 'Remote', source: 'greenhouse-full', postedAt: Date.now() });
  const dir = sandbox(t, {
    'portals.yml': 'title_filter:\n  positive: [engineer]\n',
    'data/cache/ats-companies/greenhouse.json': '["acme"]',
    'data/cache/ats-full-checkpoint.json': JSON.stringify({
      version: 1, limit: null, includeUndated: false, ats: ['greenhouse'], filters: filterFingerprints(portals),
      cutoffMs: Date.now() - 3 * 86_400_000, current: { name: 'greenhouse', resumeAt: 0, datasetLen: 1 },
      offers: [match('Data Engineer', 1), match('Platform Engineer', 2)], counters: { droppedKnownRole: 4 },
    }),
  });
  const preload = join(dir, 'preload.mjs');
  writeFileSync(preload, `import provider from ${href('providers/greenhouse.mjs')};
provider.fetchListing = undefined;
provider.fetch = async () => [];
globalThis.fetch = async (url) => { throw new Error('unexpected request: ' + url); };\n`);
  const result = run(dir, ['--import', pathToFileURL(preload).href, join(ROOT, 'scan-ats-full.mjs'), '--ats', 'greenhouse', '--resume', '--json']);
  assert.deepEqual(added(dir), ['https://job-boards.greenhouse.io/acme/jobs/72'], result.stderr);
  assert.equal(JSON.parse(result.stdout).postingsDroppedKnownRole, 5);
});

/** The applied job and a new one under two links, as a sweep's provider returns them. */
const SWEEP_JOBS = `const job = (title, n) => ({ title, url: 'https://jobs.example/sweep/' + n, company: 'acme', location: 'Remote', description: '', postedAt: Date.now() });
const JOBS = [job('Data Engineer', 1), job('Platform Engineer', 2), job('Platform Engineer', 3)];`;

/** A --liveness run over the applied job and three links of a new one. `answer` is what goto does at `url`. */
const livenessRun = (t, answer) => runCommand(t, 'scan-ats-full', `import provider from ${href('providers/greenhouse.mjs')};
import { chromium } from ${JSON.stringify(import.meta.resolve('playwright'))};
${SWEEP_JOBS}
JOBS.push(job('Platform Engineer', 4));
provider.fetchListing = undefined;
provider.fetch = async () => JOBS;
let at = '';
const page = {
  goto: async (url) => { at = url; ${answer} },
  url: () => at, title: async () => '', route: async () => {}, waitForTimeout: async () => {}, waitForLoadState: async () => {}, close: async () => {},
  evaluate: async (fn, args) => (args ? ['Apply now'] : 'Platform Engineer. Join the team and build the platform with us.'),
};
chromium.launch = async () => ({ newContext: async () => ({ newPage: async () => page, close: async () => {} }), close: async () => {} });`, { args: ['--liveness', '--json'] });

test('the sweep: --liveness keeps the second link of a new job when the first one is dead', (t) => {
  const { dir, result } = livenessRun(t, "return { status: () => (url.endsWith('/2') ? 404 : 200) };");
  assert.match(result.stderr, /expired +acme \| Platform Engineer/, 'premise: the first link is dead');
  assert.deepEqual(added(dir), ['https://jobs.example/sweep/3'], result.stderr);
  assert.equal(JSON.parse(result.stdout).postingsDroppedKnownRole, 2, 'the applied job and the third link');
});

test('the sweep: --liveness keeps a link found open over one it could not check', (t) => {
  const { dir, result } = livenessRun(t, "if (!url.endsWith('/3')) throw new Error('net::ERR_CONNECTION_RESET'); return { status: () => 200 };");
  assert.match(result.stderr, /uncertain +acme \| Platform Engineer[^]*active +acme \| Platform Engineer/, 'premise: the first link could not be checked, the second is open');
  assert.deepEqual(added(dir), ['https://jobs.example/sweep/3'], result.stderr);
});

test('the sweep: --liveness keeps one link when it could check none', (t) => {
  const { dir, result } = livenessRun(t, "throw new Error('net::ERR_CONNECTION_RESET');");
  assert.deepEqual(added(dir), ['https://jobs.example/sweep/2'], result.stderr);
});

const PAYLOCITY = {
  guid: (n) => `0000000${n}-0000-4000-8000-000000000000`,
  url: (n) => `https://recruiting.paylocity.com/Recruiting/Jobs/Details/${n}`,
};

test('the sweep: a Paylocity posting is compared by its link only', (t) => {
  // Two employers called their board "Careers". The directory lists the first;
  // the second is known only from the tracker.
  const dir = sandbox(t, {
    'portals.yml': 'title_filter:\n  positive: [engineer]\n',
    'data/cache/ats-companies/paylocity.json': JSON.stringify([{ guid: PAYLOCITY.guid(1), name: 'Careers' }]),
    'data/applications.md': TRACKER.replace(/https:\S+/, `https://recruiting.paylocity.com/Recruiting/Jobs/All/${PAYLOCITY.guid(2)}`).replace('Acme', 'Careers'),
  });
  const preload = join(dir, 'preload.mjs');
  writeFileSync(preload, `import provider from ${href('providers/paylocity.mjs')};
globalThis.fetch = async (url) => { throw new Error('unexpected request: ' + url); };
provider.fetch = async (entry) => [{ title: 'Platform Engineer', url: entry.careers_url.includes('${PAYLOCITY.guid(1)}') ? '${PAYLOCITY.url(1)}' : '${PAYLOCITY.url(2)}', company: entry.name, location: 'Remote', postedAt: Date.now() }];\n`);
  const result = run(dir, ['--import', pathToFileURL(preload).href, join(ROOT, 'scan-ats-full.mjs'), '--ats', 'paylocity', '--history-seeds']);
  assert.deepEqual(added(dir).sort(), [PAYLOCITY.url(1), PAYLOCITY.url(2)], result.stdout + result.stderr);
});

test('the sweep: --resume keeps two saved Paylocity matches of one board name', (t) => {
  const match = (n) => ({ title: 'Platform Engineer', url: PAYLOCITY.url(n), company: 'Careers', location: 'Remote', source: 'paylocity-full', postedAt: Date.now() });
  // As an earlier version wrote it: these two settings were not recorded.
  const { scan_history: _history, company_aliases: _aliases, ...filters } = filterFingerprints({ title_filter: { positive: ['engineer'] } });
  const dir = sandbox(t, {
    'portals.yml': 'title_filter:\n  positive: [engineer]\nscan_history:\n  dedup_include_location: true\n',
    'data/cache/ats-companies/greenhouse.json': '["acme"]',
    'data/cache/ats-full-checkpoint.json': JSON.stringify({
      version: 1, limit: null, includeUndated: false, ats: ['paylocity', 'greenhouse'], filters, cutoffMs: Date.now() - 3 * 86_400_000,
      completedSources: ['paylocity'], current: { name: 'greenhouse', resumeAt: 0, datasetLen: 1 }, offers: [match(1), match(2)], counters: {},
    }),
  });
  const preload = join(dir, 'preload.mjs');
  writeFileSync(preload, `import provider from ${href('providers/greenhouse.mjs')};
provider.fetchListing = undefined;
provider.fetch = async () => [];
globalThis.fetch = async (url) => { throw new Error('unexpected request: ' + url); };\n`);
  const result = run(dir, ['--import', pathToFileURL(preload).href, join(ROOT, 'scan-ats-full.mjs'), '--ats', 'paylocity,greenhouse', '--resume']);
  assert.deepEqual(added(dir).sort(), [PAYLOCITY.url(1), PAYLOCITY.url(2)], result.stdout + result.stderr);
});

test('buildKnownRoleGate: a Paylocity posting is kept and claims nothing, under --liveness too', () => {
  const job = { url: PAYLOCITY.url(1), company: 'careers', title: 'Nurse' };
  for (const liveness of [false, true]) {
    const gate = buildKnownRoleGate(rolesOf('careers|Nurse'), { liveness, blacklist: new Map() });
    assert.deepEqual([gate.keeps(job), gate.keepsVerified(job), gate.dropped], [true, true, 0]);
    const fresh = buildKnownRoleGate(rolesOf(), { liveness, blacklist: new Map() });
    const other = { ...job, url: 'https://jobs.lever.co/careers/1' };
    assert.deepEqual([job, other].map((offer) => fresh.keeps(offer) && (!liveness || fresh.keepsVerified(offer))), [true, true]);
  }
});

test('the sweep: a --seeds pass gets the check too', (t) => {
  const { dir, result } = runCommand(t, 'scan-ats-full', `import provider from ${href('providers/greenhouse.mjs')};
import ashby from ${href('providers/ashby.mjs')};
import lever from ${href('providers/lever.mjs')};
import { SEED_SOURCES } from ${href('seeds/vc-portfolios.mjs')};
${SWEEP_JOBS}
SEED_SOURCES.yc.fetch = async () => [{ name: 'Acme', slug: 'acme' }];
for (const p of [provider, ashby, lever]) p.fetch = async () => JOBS;`, { args: ['--seeds', 'yc', '--limit', '1', '--json'], files: { 'data/cache/ats-companies/greenhouse.json': '[]' } });
  assert.deepEqual(added(dir), ['https://jobs.example/sweep/2'], result.stderr);
  assert.equal(JSON.parse(result.stdout).postingsDroppedKnownRole, 2);
});

test('the sweep: a run that is stopped reports its count, and its checkpoint keeps it', (t) => {
  const { dir, result } = runCommand(t, 'scan-ats-full', `import provider from ${href('providers/greenhouse.mjs')};
${SWEEP_JOBS}
provider.fetchListing = undefined;
provider.fetch = async (entry) => {
  if (entry.name === 'acme') return JOBS;
  setTimeout(() => process.emit('SIGTERM'), 50);
  return new Promise(() => {});
};`, { args: ['--json'], files: { 'data/cache/ats-companies/greenhouse.json': '["acme", "globex"]' } });
  const out = JSON.parse(result.stdout);
  assert.deepEqual([out.stoppedEarly, out.postingsDroppedKnownRole], [true, 2], result.stderr);
  assert.equal(JSON.parse(read(dir, 'data/cache/ats-full-checkpoint.json')).counters.droppedKnownRole, 2);
});

test('the sweep: a posting seen under the other site of its provider stays out', (t) => {
  const { dir, result } = runCommand(t, 'scan-ats-full', `import provider from ${href('providers/greenhouse.mjs')};
${SWEEP_JOBS}
provider.fetchListing = undefined;
provider.dedupKey = ({ url }) => 'posting:' + url.split('/').pop();
provider.fetch = async () => [job('Site Reliability Engineer', 7), job('Support Engineer', 8)];`, {
    args: ['--json'],
    files: { 'data/scan-history.tsv': 'url\tfirst_seen\tportal\ttitle\tcompany\tstatus\nhttps://other-site.example/sweep/7\t2026-01-01\tgreenhouse-full\tAn Earlier Title\tacme\tadded\n' },
  });
  assert.deepEqual(added(dir), ['https://jobs.example/sweep/8'], result.stderr);
});
