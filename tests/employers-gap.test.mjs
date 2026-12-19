// tests/employers-gap.test.mjs: employers-gap.mjs finds the boards an install
// knows that the registry does not, sets aside boards that are never public,
// and shares board addresses only.
//
// Run:  node --test tests/employers-gap.test.mjs
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectInstanceUrls, findGap, notPublicReason, shareList, boardsIn, loadRegistryIdentities, shareSuggestion } from '../employers-gap.mjs';

// The fixtures are the inbox and scan history under each temp root; a lane
// override from the developer's shell would point the reads elsewhere.
delete process.env.CAREER_OPS_PIPELINE;
delete process.env.CAREER_OPS_SCAN_HISTORY;

const known = new Set(['https://job-boards.greenhouse.io/vercel']);
const run = (urls, extra = {}) => findGap(urls.map((url) => ({ source: 's', url })), { known, aggregatorDomains: new Set(), ...extra });

test('a posting link counts as its board, and a board in the registry is not new', () => {
  const gap = run(['https://job-boards.greenhouse.io/vercel/jobs/123', 'https://jobs.lever.co/newco/abc-def']);
  assert.equal(gap.inRegistry.size, 1);
  assert.deepEqual(shareList(gap), ['https://jobs.lever.co/newco']);
});

test('a Greenhouse or Personio board the registry has on the other host is not new (stabilityai, 2026-12-15)', () => {
  // The US API serves EU-hosted Greenhouse boards, and their postings link to job-boards.eu:
  // the registry row and a posting link name one board on two hosts.
  const k = new Set(['https://job-boards.greenhouse.io/stabilityai', 'https://job-boards.eu.greenhouse.io/bitpanda', 'https://acme.jobs.personio.de']);
  const gap = run([
    'https://job-boards.eu.greenhouse.io/stabilityai/jobs/5046773101',
    'https://job-boards.greenhouse.io/bitpanda',
    'https://acme.jobs.personio.com/job/1',
    'https://jobs.eu.lever.co/frontier',
  ], { known: k });
  assert.equal(gap.inRegistry.size, 3);
  // Lever's EU and US hosts are two boards: an EU board is not on the US API.
  assert.deepEqual(shareList(gap), ['https://jobs.eu.lever.co/frontier']);
});

test('the same board through several links and files is one new board with every source', () => {
  const gap = findGap([
    { source: 'pipeline.md', url: 'https://jobs.ashbyhq.com/acmeco/1' },
    { source: 'scan-history', url: 'https://jobs.ashbyhq.com/acmeco/2' },
  ], { known, aggregatorDomains: new Set() });
  assert.equal(gap.fresh.size, 1);
  assert.deepEqual([...gap.fresh.values()][0].sources, new Set(['pipeline.md', 'scan-history']));
});

test('boards that are never public are set aside with a reason', () => {
  for (const board of ['referralsuseonly', 'notexternal', 'internalclickstop', 'coupanginternal', 'linkedinjobs', 'episodesixlinkedin']) {
    assert.ok(notPublicReason({ ats: 'greenhouse', board }), board);
  }
  assert.ok(notPublicReason({ ats: 'ashby', board: 'jobs-page-3f2a9c1e-1234-4abc-9def-0123456789ab' }));
  assert.ok(notPublicReason({ ats: 'personio', board: 'example-gmbh' }));
  const gap = run(['https://job-boards.greenhouse.io/referralsuseonly']);
  assert.equal(gap.fresh.size, 0);
  assert.equal(gap.setAside.size, 1);
});

test('a Workday site that names a channel is set aside, by its site and not only its tenant', () => {
  // A Workday board is tenant/data center/site; the site carries the channel. These four were
  // offered for sharing from one install's own files.
  for (const board of ['nkg/wd103/nkg-linkedin', 'relx/wd3/RELX_LinkedIn_Jobs', 'pfizer/wd1/internaljobs',
    'nttlimited/wd3/internal_employees_not_on_workday', 'philips/wd3/internal-job-postings-list-for-philips-contingent-workers',
    'relx/wd3/relx_referrals']) {
    assert.ok(notPublicReason({ ats: 'workday', board }), board);
  }
  // A public site stays, and the placeholder and UUID rules still read the tenant only.
  for (const board of ['relx/wd3/External', 'nvidia/wd5/NVIDIAExternalCareerSite', 'hpe/wd5/Jobsathpe', 'aveva/wd3/sample-careers']) {
    assert.equal(notPublicReason({ ats: 'workday', board }), null, board);
  }
  assert.ok(notPublicReason({ ats: 'workday', board: 'acme/wd5/External' }), 'placeholder tenant');
});

test('real employers whose names look like test words are not set aside', () => {
  for (const board of ['sandboxaq', 'testgorilla', 'employeenavigator', 'democracyforward', 'finitestate', 'modemobile', 'internationalsos']) {
    assert.equal(notPublicReason({ ats: 'greenhouse', board }), null, board);
  }
});

test('the template examples are set aside', () => {
  const templateBoards = boardsIn('careers_url: https://example-co.jobs.personio.de\ncareers_url: https://jobs.ashbyhq.com/templateco');
  const gap = run(['https://jobs.ashbyhq.com/templateco/123'], { templateBoards });
  assert.deepEqual(shareList(gap), []);
  assert.match([...gap.setAside.values()][0].why, /template/);
});

test('what is shared is board addresses only, sorted and without duplicates', () => {
  const gap = run(['https://jobs.lever.co/zeta/1?utm=x', 'https://jobs.lever.co/alpha/2', 'https://jobs.lever.co/zeta/3']);
  assert.deepEqual(shareList(gap), ['https://jobs.lever.co/alpha', 'https://jobs.lever.co/zeta']);
});

test('an install: portals, pipeline and scan history by default; applications and reports only when asked', () => {
  const root = mkdtempSync(join(tmpdir(), 'gap-'));
  try {
    mkdirSync(join(root, 'data')); mkdirSync(join(root, 'reports'));
    writeFileSync(join(root, 'portals.yml'), 'tracked_companies:\n  - careers_url: https://jobs.lever.co/p1\n');
    writeFileSync(join(root, 'data/pipeline.md'), '- [ ] https://jobs.lever.co/p2/abc | Role\n');
    writeFileSync(join(root, 'data/scan-history.tsv'), 'url\tfirst_seen\nhttps://jobs.lever.co/p3/x\t2026-11-01\n');
    writeFileSync(join(root, 'data/applications.md'), '| 1 | https://jobs.lever.co/p4/y |\n');
    writeFileSync(join(root, 'reports/001-x.md'), '**URL:** https://jobs.lever.co/p5/z\n');
    const base = collectInstanceUrls({ root }).map((u) => u.source);
    assert.deepEqual([...new Set(base)].sort(), ['pipeline.md', 'portals.yml', 'scan-history']);
    const all = collectInstanceUrls({ root, includeApplied: true }).map((u) => u.source);
    assert.ok(all.includes('applications.md') && all.includes('reports'));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the real registry loads and a board from it is known', () => {
  const ids = loadRegistryIdentities(fileURLToPath(new URL('../employers/boards', import.meta.url)));
  assert.ok(ids.size > 1000);
  assert.ok(ids.has('https://job-boards.greenhouse.io/vercel'));
});

test('API URLs from portals.yml read as their board', async () => {
  const { readBoard } = await import('../employers-gap.mjs');
  const cases = {
    'https://boards-api.greenhouse.io/v1/boards/acme/jobs': 'https://job-boards.greenhouse.io/acme',
    'https://api.lever.co/v0/postings/acme?mode=json': 'https://jobs.lever.co/acme',
    'https://api.ashbyhq.com/posting-api/job-board/acme?includeCompensation=true': 'https://jobs.ashbyhq.com/acme',
    'https://apply.workable.com/api/v3/accounts/acme/jobs': 'https://apply.workable.com/acme',
    'https://api.smartrecruiters.com/v1/companies/Acme/postings': 'https://careers.smartrecruiters.com/Acme',
  };
  for (const [api, board] of Object.entries(cases)) assert.equal(readBoard(api).careers_url, board, api);
});

test('a LinkedIn "liboard" copy is set aside', () => {
  assert.ok(notPublicReason({ ats: 'greenhouse', board: 'rithumliboard' }));
});

test('a retired row still counts as known, so a board we took out is never proposed again', () => {
  const dir = mkdtempSync(join(tmpdir(), 'reg-'));
  try {
    mkdirSync(join(dir, 'lever'));
    writeFileSync(join(dir, 'lever/g.ndjson'), JSON.stringify({ ats: 'lever', region: 'us', board: 'goneco', careers_url: 'https://jobs.lever.co/goneco', name: 'Gone', source: 'community', contribution: 'x', added: '2026-11-01', retired: true, retired_reason: 'policy' }) + '\n');
    const ids = loadRegistryIdentities(dir);
    const gap = findGap([{ source: 's', url: 'https://jobs.lever.co/goneco/123' }], { known: ids, aggregatorDomains: new Set() });
    assert.deepEqual(shareList(gap), []);
    assert.equal(gap.inRegistry.size, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('with checks, only boards that list jobs are shared; empty, gone and unchecked are set aside', async () => {
  const { settle } = await import('../employers-gap.mjs');
  const gap = run(['https://jobs.lever.co/liveco', 'https://jobs.lever.co/emptyco', 'https://jobs.lever.co/goneco', 'https://jobs.lever.co/odd']);
  const checks = new Map([
    ['https://jobs.lever.co/liveco', { status: 'live', jobs: 3 }],
    ['https://jobs.lever.co/emptyco', { status: 'empty', jobs: 0 }],
    ['https://jobs.lever.co/goneco', { status: 'gone', detail: 'HTTP 404' }],
    ['https://jobs.lever.co/odd', { status: 'unchecked', detail: 'timeout' }],
  ]);
  settle(gap, { checks });
  assert.deepEqual(shareList(gap), ['https://jobs.lever.co/liveco']);
  assert.equal(gap.setAside.size, 3);
  assert.match(gap.setAside.get('https://jobs.lever.co/odd').why, /could not confirm.*timeout/);
});

test('offline, a company the registry has on another system is set aside (it moved)', async () => {
  const { settle } = await import('../employers-gap.mjs');
  const gap = run(['https://job-boards.greenhouse.io/doctolib', 'https://jobs.lever.co/brandnew']);
  settle(gap, { slugs: new Map([['doctolib', new Set(['ashby'])]]) });
  assert.deepEqual(shareList(gap), ['https://jobs.lever.co/brandnew']);
  assert.match([...gap.setAside.values()][0].why, /ashby/);
});

test('checkBoards asks the provider and reads 404 as gone, other errors as unchecked', async () => {
  const { checkBoards } = await import('../employers-gap.mjs');
  const provider = { id: 'fake', fetch: async (e) => {
    if (e.careers_url.endsWith('/live')) return [{}, {}];
    if (e.careers_url.endsWith('/empty')) return [];
    if (e.careers_url.endsWith('/gone')) throw Object.assign(new Error('HTTP 404'), { status: 404 });
    throw Object.assign(new Error('HTTP 503'), { status: 503 });
  } };
  const resolveProvider = (e) => (e.careers_url.includes('nobody') ? null : { provider });
  const urls = ['live', 'empty', 'gone', 'flaky', 'nobody'].map((s) => ({ careers_url: `https://x.test/${s}` }));
  const out = await checkBoards(urls, { providers: new Map(), ctx: {}, resolveProvider });
  assert.deepEqual([...out.values()].map((c) => c.status).sort(), ['empty', 'gone', 'live', 'unchecked', 'unchecked']);
});

test('a board whose own name marks a channel copy or a sourcing board is set aside', async () => {
  const { settle, NOT_PUBLIC_NAME } = await import('../employers-gap.mjs');
  for (const n of ['Stone - Linkedin', 'Stone - Indeed', 'Coursera Sourcing', 'Acme Referrals', 'Acme | Glassdoor']) assert.ok(NOT_PUBLIC_NAME.test(n), n);
  for (const n of ['Pulse Healthcare', 'Holonomy', 'LILT', 'Indeed', 'Internal Medicine Partners LLC'.replace('Internal ', ''), 'Seekr']) assert.ok(!NOT_PUBLIC_NAME.test(n), n);
  const gap = run(['https://job-boards.greenhouse.io/stone', 'https://job-boards.greenhouse.io/holonomy']);
  settle(gap, { checks: new Map([
    ['https://job-boards.greenhouse.io/stone', { status: 'live', jobs: 297, name: 'Stone - Linkedin' }],
    ['https://job-boards.greenhouse.io/holonomy', { status: 'live', jobs: 3, name: 'Holonomy' }],
  ]) });
  assert.deepEqual(shareList(gap), ['https://job-boards.greenhouse.io/holonomy']);
});

test('a board too large to read in one page counts as live', async () => {
  const { checkBoards } = await import('../employers-gap.mjs');
  const provider = { id: 'fake', fetch: async () => { throw new Error('body exceeded maxBytes (5242880)'); } };
  const out = await checkBoards([{ careers_url: 'https://x.test/big' }], { providers: new Map(), ctx: {}, resolveProvider: () => ({ provider }) });
  assert.equal(out.get('https://x.test/big').status, 'live');
});

test('a ClearCompany board, whose id is always a GUID, is not set aside as a UUID', async () => {
  const { readBoard } = await import('../employers-gap.mjs');
  const p = readBoard('https://careers-api.clearcompany.com/v1/3f2a9c1e-1234-4abc-9def-0123456789ab');
  assert.ok(!('error' in p), JSON.stringify(p));
  assert.equal(notPublicReason(p), null);
  assert.ok(notPublicReason({ ats: 'ashby', board: '3f2a9c1e-1234-4abc-9def-0123456789ab' }));
});

test('the CLI reads the install through the data-root helper, not the working directory', () => {
  const src = readFileSync(new URL('../employers-gap.mjs', import.meta.url), 'utf8');
  assert.match(src, /getCareerOpsRoot\(\)/);
  assert.doesNotMatch(src, /process\.cwd\(\)/);
});

test('--extra and --out resolve relative paths from the data root, in both flag forms', async () => {
  const { existsSync } = await import('node:fs');
  const script = fileURLToPath(new URL('../employers-gap.mjs', import.meta.url));
  const base = mkdtempSync(join(tmpdir(), 'employers-gap-root-'));
  try {
    const dataRoot = join(base, 'data');
    const cwd = join(base, 'elsewhere');
    mkdirSync(dataRoot); mkdirSync(cwd);
    writeFileSync(join(dataRoot, 'extra.txt'), 'https://jobs.lever.co/rootco-board\n');
    writeFileSync(join(cwd, 'cwd-extra.txt'), 'https://jobs.lever.co/cwdco-board\n');
    const env = { ...process.env, CAREER_OPS_ROOT: dataRoot, CAREER_OPS_DATA_DIR: '', CAREER_OPS_PORTALS: '' };
    const go = (...args) => spawnSync(process.execPath, [script, '--offline', ...args], { cwd, env, encoding: 'utf8', timeout: 30_000 });
    for (const [label, args] of [['space', ['--extra', 'extra.txt', '--out', 'space.out']], ['equals', ['--extra=extra.txt', '--out=eq.out']]]) {
      const r = go(...args);
      assert.equal(r.status, 0, `${label}: ${r.stderr}`);
      const outName = label === 'space' ? 'space.out' : 'eq.out';
      assert.ok(existsSync(join(dataRoot, outName)), `${label}: --out lands in the data root`);
      assert.ok(!existsSync(join(cwd, outName)), `${label}: --out does not land in the working directory`);
      assert.match(readFileSync(join(dataRoot, outName), 'utf8'), /rootco-board/, label);
    }
    // ./ names the working directory on purpose; absolute paths are used as given.
    const dot = go('--extra=./cwd-extra.txt', '--out=./dot.out');
    assert.equal(dot.status, 0, dot.stderr);
    assert.match(readFileSync(join(cwd, 'dot.out'), 'utf8'), /cwdco-board/);
    const abs = go(`--extra=${join(cwd, 'cwd-extra.txt')}`, `--out=${join(base, 'abs.out')}`);
    assert.equal(abs.status, 0, abs.stderr);
    assert.match(readFileSync(join(base, 'abs.out'), 'utf8'), /cwdco-board/);
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('unknown flags reject with USAGE before provider checks while plain --help exits 0', () => {
  const script = fileURLToPath(new URL('../employers-gap.mjs', import.meta.url));
  const bad = spawnSync(process.execPath, [script, '--offlin'], { encoding: 'utf8', timeout: 30_000 });
  assert.equal(bad.status, 1, bad.stdout + bad.stderr);
  assert.match(bad.stderr, /unrecognized flag\(s\): --offlin/);
  assert.match(bad.stderr, /Usage: node employers-gap\.mjs/);

  const help = spawnSync(process.execPath, [script, '--help'], { encoding: 'utf8', timeout: 30_000 });
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /Usage: node employers-gap\.mjs/);
});

describe('the share suggestion at the end of a scan', () => {
  const DAY = 86_400_000;
  /** A user's root with these tracked boards, and a one-row registry. */
  const setup = (boards) => {
    const root = mkdtempSync(join(tmpdir(), 'co-share-'));
    mkdirSync(join(root, 'data'));
    writeFileSync(join(root, 'portals.yml'), ['tracked_companies:', ...boards.map((u, i) => `  - name: Co${i}\n    careers_url: ${u}`)].join('\n') + '\n');
    const boardsDir = join(root, 'registry', 'lever');
    mkdirSync(boardsDir, { recursive: true });
    writeFileSync(join(boardsDir, 'k.ndjson'), JSON.stringify({ ats: 'lever', board: 'knownco', name: 'KnownCo', careers_url: 'https://jobs.lever.co/knownco' }) + '\n');
    const opts = { root, boardsDir: join(root, 'registry'), templatePath: join(root, 'none.yml') };
    return { root, opts, state: () => JSON.parse(readFileSync(join(root, 'data', 'share-companies.json'), 'utf8')) };
  };

  test('it counts the boards the registry lacks, records that it was shown, and stays quiet for 30 days', () => {
    const { root, opts, state } = setup(['https://jobs.lever.co/knownco', 'https://jobs.lever.co/newco', 'https://jobs.ashbyhq.com/otherco']);
    const t0 = new Date('2026-12-16T10:00:00Z');
    const first = shareSuggestion({ ...opts, now: t0 });
    assert.equal(first?.count, 2);
    assert.match(first.line, /^🤝 Share: you track 2 job boards the career-ops registry doesn't have yet\. How to share them: employers\/README\.md#share-a-company-you-know$/);
    assert.equal(state().shown_at, t0.toISOString());
    assert.equal(shareSuggestion({ ...opts, now: new Date(t0.getTime() + 29 * DAY) }), null);
    // Past 30 days, the same boards are not suggested again.
    assert.equal(shareSuggestion({ ...opts, now: new Date(t0.getTime() + 31 * DAY) }), null);
    rmSync(root, { recursive: true, force: true });
  });

  test('past 30 days it comes back only when there are boards it did not count before', () => {
    const { root, opts } = setup(['https://jobs.lever.co/newco']);
    const t0 = new Date('2026-12-16T10:00:00Z');
    assert.equal(shareSuggestion({ ...opts, now: t0 })?.count, 1);
    writeFileSync(join(root, 'portals.yml'), 'tracked_companies:\n  - name: A\n    careers_url: https://jobs.lever.co/newco\n  - name: B\n    careers_url: https://jobs.lever.co/laterco\n');
    assert.equal(shareSuggestion({ ...opts, now: new Date(t0.getTime() + 10 * DAY) }), null);
    const again = shareSuggestion({ ...opts, now: new Date(t0.getTime() + 31 * DAY) });
    assert.match(again?.line ?? '', /you track 2 job boards/);
    rmSync(root, { recursive: true, force: true });
  });

  test('nothing new, or no registry on disk: no line and no file', () => {
    const { root, opts } = setup(['https://jobs.lever.co/knownco']);
    assert.equal(shareSuggestion(opts), null);
    assert.equal(shareSuggestion({ ...opts, boardsDir: join(root, 'missing') }), null);
    assert.equal(existsSync(join(root, 'data', 'share-companies.json')), false);
    rmSync(root, { recursive: true, force: true });
  });

  test('--answer records yes or no next to what was shown, and refuses anything else', () => {
    const { root, opts, state } = setup(['https://jobs.lever.co/newco']);
    shareSuggestion(opts);
    const env = { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_DATA_DIR: '' };
    const no = spawnSync(process.execPath, [fileURLToPath(new URL('../employers-gap.mjs', import.meta.url)), '--answer', 'no'], { encoding: 'utf8', env });
    assert.equal(no.status, 0, no.stderr);
    assert.equal(state().answer, 'no');
    assert.deepEqual(state().boards, ['https://jobs.lever.co/newco']);
    const bad = spawnSync(process.execPath, [fileURLToPath(new URL('../employers-gap.mjs', import.meta.url)), '--answer', 'maybe'], { encoding: 'utf8', env });
    assert.equal(bad.status, 1);
    assert.equal(state().answer, 'no');
    rmSync(root, { recursive: true, force: true });
  });
});
