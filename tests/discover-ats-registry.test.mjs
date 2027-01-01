// tests/discover-ats-registry.test.mjs — discover-ats.mjs reads the employer
// registry (employers/boards) before guessing a board from the company name.
// Temp registry + injected HTTP context: no network, no shipped registry.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registryBoards, resolveCompany, probeRegistryBoard, guessOwnershipNote } from '../discover-ats.mjs';

const boardsDir = mkdtempSync(join(tmpdir(), 'discover-registry-'));
process.on('exit', () => rmSync(boardsDir, { recursive: true, force: true }));

const row = (ats, board, careersUrl, name, extra = {}) => JSON.stringify({
  ats, board, careers_url: careersUrl, name, ...extra,
  source: 'community', contribution: '2026-11-08-test', added: '2026-11-08',
});
function shard(ats, letter, lines) {
  mkdirSync(join(boardsDir, ats), { recursive: true });
  writeFileSync(join(boardsDir, ats, `${letter}.ndjson`), `${lines.join('\n')}\n`);
}

shard('breezy', 'a', [
  row('breezy', 'acme-labs', 'https://acme-labs.breezy.hr', 'Acme Labs, Inc.'),
  row('breezy', 'old-acme', 'https://old-acme.breezy.hr', 'Acme Labs', { retired: true }),
  '{not json',
  row('breezy', 'noname', 'https://noname.breezy.hr', '???'),
]);
shard('rippling', 'a', [row('rippling', 'acme-labs', 'https://ats.rippling.com/acme-labs/jobs', 'Acme Labs')]);
shard('phenom', 'b', [row('phenom', 'careers.branded.example', 'https://careers.branded.example', 'Branded Co')]);
shard('greenhouse', 'r', [row('greenhouse', 'registryonly', 'https://job-boards.greenhouse.io/registryonly', 'Registry Only Co')]);
shard('greenhouse', 'a', [row('greenhouse', 'a-b', 'https://job-boards.greenhouse.io/a-b', 'A B')]);
shard('greenhouse', 't', [
  row('greenhouse', 'twinco-one', 'https://job-boards.greenhouse.io/twinco-one', 'Twin Co'),
  row('greenhouse', 'twinco-two', 'https://job-boards.greenhouse.io/twinco-two', 'Twin Co'),
]);
shard('paylocity', 'r', [row('paylocity', 'restricted-co', 'https://recruiting.paylocity.com/Recruiting/Jobs/All/restricted-co', 'Restricted Co')]);
shard('workday', 'w', [row('workday', 'wdco/wd1/External', 'https://wdco.wd1.myworkdayjobs.com/External', 'Workday Co')]);

// A fake HTTP context: only the listed needles answer; everything else is a 404.
function fakeCtx(answers = {}) {
  const requested = [];
  const fetchJson = async (url) => {
    const u = String(url);
    requested.push(u);
    for (const [needle, body] of Object.entries(answers)) {
      if (u.includes(needle)) {
        if (body instanceof Error) throw body;
        return typeof body === 'function' ? body(u) : body;
      }
    }
    const err = new Error('HTTP 404 Not Found');
    err.status = 404;
    throw err;
  };
  const fetchText = async (url) => {
    requested.push(String(url));
    const err = new Error('HTTP 404 Not Found');
    err.status = 404;
    throw err;
  };
  return { ctx: { fetchJson, fetchText }, requested };
}
const ghJobs = (slug) => ({
  jobs: [{ id: 1, title: 'Engineer', absolute_url: `https://example.test/${slug}/1` }],
});

// ── registryBoards ─────────────────────────────────────────────────────
test('registryBoards: whole-name match, legal suffix aside; retired, excluded and corrupt rows skipped', () => {
  assert.deepEqual(registryBoards('Acme Labs', { boardsDir }), [
    { ats: 'breezy', board: 'acme-labs', careers_url: 'https://acme-labs.breezy.hr' },
  ]);
  assert.deepEqual(registryBoards('ACME LABS INC.', { boardsDir }).length, 1);
});

test('registryBoards: never a substring match, never an empty key', () => {
  assert.deepEqual(registryBoards('The MIL Corporation', { boardsDir }), []);
  assert.deepEqual(registryBoards('!!!', { boardsDir }), []);
});

test('registryBoards: word boundaries and non-suffix words are kept; legal suffixes still fold', () => {
  assert.equal(registryBoards('A B', { boardsDir }).length, 1);
  assert.equal(registryBoards('A B, Inc.', { boardsDir }).length, 1);
  assert.deepEqual(registryBoards('AB', { boardsDir }), []);
  assert.deepEqual(registryBoards('The A B', { boardsDir }), []);
});

test('registryBoards: an own-domain board carries its system as provider', () => {
  assert.deepEqual(registryBoards('Branded Co', { boardsDir }), [
    { ats: 'phenom', board: 'careers.branded.example', careers_url: 'https://careers.branded.example', provider: 'phenom' },
  ]);
});

test('registryBoards: an unreadable registry gives no hint, not an error', () => {
  assert.deepEqual(registryBoards('Acme Labs', { boardsDir: join(boardsDir, 'absent') }), []);
});

// ── A company only the registry can resolve ────────────────────────────
test('resolveCompany: a company only the registry can resolve uses the live registry board', async () => {
  const { ctx, requested } = fakeCtx({
    '/v1/boards/registryonly/jobs': ghJobs('registryonly'),
  });
  const result = await resolveCompany({ name: 'Registry Only Co' }, { boardsDir, ctx, includeWorkday: false });
  assert.ok(result.resolved, JSON.stringify(result));
  assert.equal(result.resolved.careers_url, 'https://job-boards.greenhouse.io/registryonly');
  assert.equal(result.resolved.source, 'registry');
  assert.equal(result.resolved.guessed, false);
  assert.equal(result.resolved.registryChecked, true);
  assert.equal(result.resolved.jobCount, 1);
  // The registry board answered first, so no guessed slug was ever probed.
  assert.equal(requested.some((u) => u.includes('registry-only')), false, requested.join('\n'));
});

test('resolveCompany: a registry board that is empty is not treated as live', async () => {
  const { ctx } = fakeCtx({
    '/v1/boards/registryonly/jobs': { jobs: [] },
    '/v1/boards/registry-only-co/jobs': ghJobs('registry-only-co'),
  });
  const result = await resolveCompany({ name: 'Registry Only Co' }, { boardsDir, ctx, includeWorkday: false, vendors: ['gh'] });
  assert.ok(result.resolved, JSON.stringify(result));
  assert.equal(result.resolved.source, 'guess');
  assert.equal(result.resolved.guessed, true);
  assert.equal(result.resolved.careers_url, 'https://job-boards.greenhouse.io/registry-only-co');
  // The registry does list the company; its board is empty, not missing.
  assert.equal(result.resolved.registryBoard.careers_url, 'https://job-boards.greenhouse.io/registryonly');
  assert.equal(result.resolved.registryBoard.status, 'empty');
  assert.equal(guessOwnershipNote(result.resolved),
    'guess — the employer registry lists https://job-boards.greenhouse.io/registryonly, which lists no open jobs today; verify ownership');
});

test('resolveCompany: an unconfirmed registry board is reported when no guess resolves', async () => {
  const { ctx } = fakeCtx({});
  const result = await resolveCompany({ name: 'Registry Only Co' }, { boardsDir, ctx, includeWorkday: false, vendors: ['gh'] });
  assert.equal(result.resolved, undefined);
  assert.equal(result.unresolved.registryChecked, true);
  assert.equal(result.unresolved.registryBoards.length, 1);
  assert.equal(result.unresolved.registryBoards[0].careers_url, 'https://job-boards.greenhouse.io/registryonly');
  assert.equal(result.unresolved.registryBoards[0].status, 'error');
  assert.match(result.unresolved.registryBoards[0].error, /404/);
});

// ── The guess note says what the registry board answered ───────────────
test('a guess names the registry board that did not answer instead of saying the registry has no row', async () => {
  const { ctx } = fakeCtx({ '/v1/boards/registry-only-co/jobs': ghJobs('registry-only-co') });
  const result = await resolveCompany({ name: 'Registry Only Co' }, { boardsDir, ctx, includeWorkday: false, vendors: ['gh'] });
  assert.equal(result.resolved.source, 'guess');
  assert.equal(result.resolved.registryBoard.careers_url, 'https://job-boards.greenhouse.io/registryonly');
  assert.equal(result.resolved.registryBoard.status, 'error');
  assert.equal(guessOwnershipNote(result.resolved),
    'guess — the employer registry lists https://job-boards.greenhouse.io/registryonly, which did not answer; verify ownership');
  // A company the registry really does not list keeps the plain sentence.
  assert.equal(guessOwnershipNote({ guessed: true }), 'guess — not in the employer registry; verify ownership');
  // A registry board or a hint is not a guess and carries no note.
  assert.equal(guessOwnershipNote({ guessed: false }), '');
});

// ── includeWorkday:false covers the registry too ────────────────────────
test('resolveCompany: includeWorkday:false never probes a Workday registry board', async () => {
  const { ctx, requested } = fakeCtx({});
  // allRegistrySystems stays at its default (true), so only includeWorkday
  // stands between this company and a Workday probe.
  const result = await resolveCompany({ name: 'Workday Co' }, { boardsDir, ctx, includeWorkday: false, vendors: ['gh'] });
  assert.equal(requested.some((u) => u.includes('myworkdayjobs')), false, requested.join('\n'));
  assert.equal(result.resolved, undefined);
  assert.equal(result.unresolved.registryBoards, undefined, 'the Workday board was not tried, so it is not reported');
});

// ── Several boards matching ────────────────────────────────────────────
test('resolveCompany: several registry boards are listed instead of chosen', async () => {
  const { ctx } = fakeCtx({
    '/v1/boards/twinco-one/jobs': ghJobs('twinco-one'),
    '/v1/boards/twinco-two/jobs': ghJobs('twinco-two'),
  });
  const result = await resolveCompany({ name: 'Twin Co' }, { boardsDir, ctx, includeWorkday: false });
  assert.equal(result.resolved, undefined);
  assert.match(result.unresolved.reason, /several boards in the employer registry match/i);
  assert.match(result.unresolved.reason, /listed instead of chosen/i);
  assert.equal(result.unresolved.registryBoards.length, 2);
  assert.deepEqual(result.unresolved.registryBoards.map((b) => b.careers_url).sort(), [
    'https://job-boards.greenhouse.io/twinco-one',
    'https://job-boards.greenhouse.io/twinco-two',
  ]);
  assert.ok(result.unresolved.registryBoards.every((b) => b.status === 'live' && b.jobCount === 1));
});

// ── Guesses are marked, and no registry match is said out loud ─────────
test('resolveCompany: a guessed board is marked guessed, and the reason names the registry miss', async () => {
  const { ctx } = fakeCtx({
    '/v1/boards/fresh-co/jobs': ghJobs('fresh-co'),
  });
  const result = await resolveCompany({ name: 'Fresh Co' }, { boardsDir, ctx, includeWorkday: false, vendors: ['gh'] });
  assert.ok(result.resolved, JSON.stringify(result));
  assert.equal(result.resolved.source, 'guess');
  assert.equal(result.resolved.guessed, true);
  assert.equal(result.resolved.registryChecked, true);

  const miss = await resolveCompany({ name: 'Fresh Co' }, { boardsDir, ctx: fakeCtx({}).ctx, includeWorkday: false, vendors: [] });
  assert.ok(miss.unresolved);
  assert.equal(miss.unresolved.registryChecked, true);
  assert.match(miss.unresolved.reason, /not in the employer registry/i);
});

// ── --vendors restriction ──────────────────────────────────────────────
test('resolveCompany: a restricted vendor run does not probe a registry board on an excluded system', async () => {
  const { ctx, requested } = fakeCtx({});
  const result = await resolveCompany({ name: 'Restricted Co' }, {
    boardsDir, ctx, includeWorkday: false, vendors: ['gh'], allRegistrySystems: false,
  });
  assert.equal(result.unresolved.registryChecked, true);
  assert.equal(requested.some((u) => u.includes('paylocity')), false, requested.join('\n'));
  assert.match(result.unresolved.reason, /outside the probed systems/i);
});

test('resolveCompany: a guess under restricted vendors still names an outside-probed registry board', async () => {
  const { ctx, requested } = fakeCtx({
    '/v1/boards/restricted-co/jobs': ghJobs('restricted-co'),
  });
  const result = await resolveCompany({ name: 'Restricted Co' }, {
    boardsDir, ctx, includeWorkday: false, vendors: ['gh'], allRegistrySystems: false,
  });
  assert.equal(result.resolved.source, 'guess');
  assert.equal(requested.some((u) => u.includes('paylocity')), false, requested.join('\n'));
  assert.deepEqual(result.resolved.registryOutsideProbed, [
    'https://recruiting.paylocity.com/Recruiting/Jobs/All/restricted-co',
  ]);
  assert.equal(guessOwnershipNote(result.resolved),
    'guess — the employer registry lists https://recruiting.paylocity.com/Recruiting/Jobs/All/restricted-co, outside the probed systems; verify ownership');
});

test('registryBoards: repeated lookups reuse a normalized-name index', () => {
  const perfDir = mkdtempSync(join(tmpdir(), 'discover-registry-index-'));
  try {
    mkdirSync(join(perfDir, 'greenhouse'), { recursive: true });
    const lines = Array.from({ length: 12000 }, (_, i) =>
      row('greenhouse', `co-${i}`, `https://job-boards.greenhouse.io/co-${i}`, `Company ${i}`));
    writeFileSync(join(perfDir, 'greenhouse', 'c.ndjson'), `${lines.join('\n')}\n`);
    registryBoards('Warmup', { boardsDir: perfDir });
    const started = performance.now();
    for (let i = 0; i < 30; i++) registryBoards(`Missing ${i}`, { boardsDir: perfDir });
    const elapsed = performance.now() - started;
    assert.ok(elapsed < 250, `30 lookups took ${elapsed.toFixed(1)}ms; expected an indexed lookup`);
  } finally {
    rmSync(perfDir, { recursive: true, force: true });
  }
});

test('docs and usage describe Workday as registry match or hint, never hint-only', () => {
  const mode = readFileSync(new URL('../modes/discover.md', import.meta.url), 'utf8');
  const source = readFileSync(new URL('../discover-ats.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(mode, /fires only for companies carrying a\s+hint/i);
  assert.doesNotMatch(source, /resolves from a coordinate hint — a name alone can't locate a Workday site/i);
  assert.doesNotMatch(source, /Workday only fires when a company carries a coordinate hint/i);
  assert.doesNotMatch(source, /a name alone can't resolve a Workday board/i);
});

const wdJobs = { jobPostings: [{ title: 'Engineer', externalPath: '/job/External/Engineer_R1' }] };

test('resolveCompany: a live Workday hint wins over one live registry match', async () => {
  const { ctx, requested } = fakeCtx({
    '/wday/cxs/preferred/Careers/jobs': wdJobs,
    '/wday/cxs/wdco/External/jobs': wdJobs,
  });
  const result = await resolveCompany({
    name: 'Workday Co',
    workday: 'https://preferred.wd5.myworkdayjobs.com/Careers',
  }, { boardsDir, ctx, includeWorkday: true, vendors: ['gh'] });
  assert.equal(result.resolved?.source, 'hint');
  assert.equal(result.resolved.careers_url, 'https://preferred.wd5.myworkdayjobs.com/Careers');
  assert.equal(requested[0]?.includes('/wday/cxs/preferred/Careers/jobs'), true, requested.join('\n'));
  assert.equal(requested.some((u) => u.includes('/wday/cxs/wdco/External/jobs')), false, requested.join('\n'));
});

test('resolveCompany: a live Workday hint wins over several registry matches', async () => {
  const { ctx, requested } = fakeCtx({
    '/wday/cxs/preferred/Careers/jobs': wdJobs,
  });
  const result = await resolveCompany({
    name: 'Twin Co',
    workday: 'https://preferred.wd5.myworkdayjobs.com/Careers',
  }, { boardsDir, ctx, includeWorkday: true, vendors: ['gh'] });
  assert.equal(result.resolved?.source, 'hint');
  assert.equal(result.resolved.careers_url, 'https://preferred.wd5.myworkdayjobs.com/Careers');
  assert.equal(requested[0]?.includes('/wday/cxs/preferred/Careers/jobs'), true, requested.join('\n'));
  assert.equal(requested.some((u) => u.includes('/v1/boards/twinco-')), false, requested.join('\n'));
});

test('resolveCompany: an explicit slug wins over one live registry match', async () => {
  const { ctx, requested } = fakeCtx({
    '/v1/boards/explicit-co/jobs': ghJobs('explicit-co'),
    '/v1/boards/registryonly/jobs': ghJobs('registryonly'),
  });
  const result = await resolveCompany({ name: 'Registry Only Co', slug: 'explicit-co' }, {
    boardsDir, ctx, includeWorkday: false, vendors: ['gh'],
  });
  assert.equal(result.resolved?.careers_url, 'https://job-boards.greenhouse.io/explicit-co');
  assert.equal(result.resolved.source, 'guess');
  assert.equal(requested[0]?.includes('/v1/boards/explicit-co/jobs'), true, requested.join('\n'));
  assert.equal(requested.some((u) => u.includes('/v1/boards/registryonly/jobs')), false, requested.join('\n'));
});

test('resolveCompany: an explicit slug wins over several registry matches', async () => {
  const { ctx, requested } = fakeCtx({
    '/v1/boards/explicit-twinco/jobs': ghJobs('explicit-twinco'),
  });
  const result = await resolveCompany({ name: 'Twin Co', slug: 'explicit-twinco' }, {
    boardsDir, ctx, includeWorkday: false, vendors: ['gh'],
  });
  assert.equal(result.resolved?.careers_url, 'https://job-boards.greenhouse.io/explicit-twinco');
  assert.equal(result.resolved.source, 'guess');
  assert.equal(requested[0]?.includes('/v1/boards/explicit-twinco/jobs'), true, requested.join('\n'));
  assert.equal(requested.some((u) => u.includes('/v1/boards/twinco-')), false, requested.join('\n'));
});

test('probeRegistryBoard: a full Avature first page is one request — the page cap is on the entry', async () => {
  const cards = Array.from({ length: 6 }, (_, i) => `
    <article class="article article--result">
      <h3 class="title"><a class="link" href="https://acme.avature.net/careers/JobDetail/Role-${i}/${100 + i}">Role ${i}</a></h3>
    </article>`).join('');
  const html = `<div class="list-controls"></div>${cards}`;
  let calls = 0;
  const ctx = {
    sleep: async () => {},
    fetchText: async () => {
      calls += 1;
      if (calls === 1) return html;
      const err = new Error('HTTP 503 Service Unavailable');
      err.status = 503;
      throw err;
    },
    fetchJson: async () => { throw new Error('unexpected JSON request'); },
  };
  const board = { ats: 'avature', board: 'acme', careers_url: 'https://acme.avature.net/careers/SearchJobs' };
  const result = await probeRegistryBoard({ name: 'Acme' }, board, ctx);
  assert.equal(result.status, 'match', JSON.stringify(result));
  assert.equal(result.jobCount, 6);
  assert.equal(calls, 1);
});
