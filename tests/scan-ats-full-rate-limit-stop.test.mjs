// tests/scan-ats-full-rate-limit-stop.test.mjs — sustained Greenhouse
// throttling must park that source with a resumable checkpoint, instead of
// converting every remaining live board into an unreachable one, and the
// sweep must go on with the next source.
//
// Run: node --test tests/scan-ats-full-rate-limit-stop.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const CHECKPOINT_REL = join('data', 'cache', 'ats-full-checkpoint.json');

function makeSandbox(datasets) {
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-rate-limit-stop-'));
  writeFileSync(join(dir, 'portals.yml'), 'title_filter:\n  positive:\n    - engineer\n', 'utf8');
  mkdirSync(join(dir, 'data', 'cache', 'ats-companies'), { recursive: true });
  for (const [ats, companies] of Object.entries(datasets)) {
    writeFileSync(
      join(dir, 'data', 'cache', 'ats-companies', `${ats}.json`),
      JSON.stringify(companies),
      'utf8',
    );
  }
  return dir;
}

// A throttled board spends the provider's retry backoff (providers/_http.mjs
// RETRY_DEFAULTS: two waits of about 0.5 s and 1 s) before it counts as
// rate-limited. These checks are about parking and resuming, not about how
// long a retry waits, so every preload runs those short waits at once. Longer
// timers (the board watchdog, the exit backstop) keep their real delay.
const SKIP_RETRY_WAITS = `const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...args) => realSetTimeout(fn, ms < 2000 ? 0 : ms, ...args);
`;

function runIn(dir, { preloadBody, ats = 'greenhouse', args = [] }) {
  const preload = join(dir, 'preload.mjs');
  writeFileSync(preload, SKIP_RETRY_WAITS + preloadBody, 'utf8');
  const env = sandboxEnv(dir);
  return spawnSync(process.execPath, [
    '--import', pathToFileURL(preload).href,
    join(ROOT, 'scan-ats-full.mjs'),
    '--ats', ats, '--json', ...args,
  ], { cwd: ROOT, env, encoding: 'utf8', timeout: 30_000 });
}

function runSweep({ preloadBody, companies = 30, args = [] }) {
  const dir = makeSandbox({ greenhouse: companies });
  const result = runIn(dir, { preloadBody, args });
  return {
    result,
    checkpointPath: join(dir, CHECKPOINT_REL),
    readCheckpoint: () => JSON.parse(readFileSync(join(dir, CHECKPOINT_REL), 'utf8')),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

function sandboxEnv(dir) {
  const env = {
    ...process.env,
    CAREER_OPS_ROOT: dir,
    CAREER_OPS_DATA_DIR: '',
    CAREER_OPS_PROFILE: '',
    CAREER_OPS_PORTALS: '',
    CAREER_OPS_PIPELINE: '',
    CAREER_OPS_SCAN_HISTORY: '',
    CAREER_OPS_TRACKER: '',
    CAREER_OPS_DNS_LOOKUPS_PER_MIN: '0', CAREER_OPS_HOST_PACING: '0',
    CAREER_OPS_CONNECTION_SCOPE: '0',
  };
  delete env.CAREER_OPS_TRUST_PROXY_EGRESS;
  return env;
}

function throttledPreload(status) {
  return `globalThis.fetch = async () => new Response('{}', {
  status: ${status},
  headers: { 'content-type': 'application/json' },
});
`;
}

// Each board host answers its status: 200 is an empty board, another number is
// that HTTP status, and 'dns' is a refusing resolver (EREFUSED). Every other
// URL, the company directories included, answers 404. Every requested board
// slug is logged as "{host} {slug}".
function loggingPreload(logFile, greenhouseStatus, leverStatus = 200) {
  return `import { appendFileSync } from 'node:fs';
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const answer = (status, emptyBoard) => {
  if (status === 'dns') {
    const cause = Object.assign(new Error('queryA EREFUSED'), { code: 'EREFUSED' });
    return Promise.reject(Object.assign(new TypeError('fetch failed'), { cause }));
  }
  return status === 200 ? json(emptyBoard) : json({}, status);
};
globalThis.fetch = async (url) => {
  const href = String(url);
  const gh = href.match(/boards-api\\.greenhouse\\.io\\/v1\\/boards\\/([^/?]+)/);
  if (gh) {
    appendFileSync(${JSON.stringify(logFile)}, 'greenhouse ' + gh[1] + '\\n');
    return answer(${JSON.stringify(greenhouseStatus)}, { jobs: [] });
  }
  const lever = href.match(/api\\.lever\\.co\\/v0\\/postings\\/([^/?]+)/);
  if (lever) {
    appendFileSync(${JSON.stringify(logFile)}, 'lever ' + lever[1] + '\\n');
    return answer(${JSON.stringify(leverStatus)}, []);
  }
  return json({}, 404);
};
`;
}

function loggedSlugs(logFile, host) {
  if (!existsSync(logFile)) return [];
  return readFileSync(logFile, 'utf8').split('\n')
    .filter((line) => line.startsWith(`${host} `))
    .map((line) => line.slice(host.length + 1));
}

for (const status of [429, 403]) {
  test(`sustained HTTP ${status} parks Greenhouse and writes a resume checkpoint`, () => {
    const companies = Array.from({ length: 30 }, (_, i) => `throttled-co-${i}`);
    const { result, checkpointPath, readCheckpoint, cleanup } = runSweep({ preloadBody: throttledPreload(status), companies });
    try {
      assert.equal(result.status, 0, result.stderr);
      const summary = JSON.parse(result.stdout);
      assert.equal(summary.stoppedByOutage, true, JSON.stringify(summary));
      assert.equal(summary.outageCheckpointWritten, true, JSON.stringify(summary));
      assert.deepEqual(summary.parkedSources, ['greenhouse'], JSON.stringify(summary));
      // Every board of the streak is fetched again on resume, so none is
      // reported unreachable now (rateLimitRewind).
      assert.equal(summary.rateLimitedBoards, 0, JSON.stringify(summary));
      assert.equal(existsSync(checkpointPath), true);
      const checkpoint = readCheckpoint();
      assert.equal(checkpoint.current, null);
      const parked = checkpoint.parked?.greenhouse;
      assert.equal(parked?.name, 'greenhouse');
      assert.equal(Number.isInteger(parked?.resumeAt), true);
      // The first board already answered 429, so the streak, and the resume
      // point, start at the first company.
      assert.equal(parked.resumeAt, 0);
      assert.deepEqual(checkpoint.completedSources, []);
      assert.match(result.stderr, /throttling this client/i);
    } finally {
      cleanup();
    }
  });
}

test('a parked Greenhouse lets Lever run, and --resume finishes Greenhouse from its stop', () => {
  const greenhouse = Array.from({ length: 30 }, (_, i) => `gh-co-${i}`);
  const lever = Array.from({ length: 3 }, (_, i) => `lever-co-${i}`);
  const dir = makeSandbox({ greenhouse, lever });
  const logFile = join(dir, 'requests.log');
  try {
    const first = runIn(dir, { preloadBody: loggingPreload(logFile, 429), ats: 'greenhouse,lever' });
    assert.equal(first.status, 0, first.stderr);
    const summary = JSON.parse(first.stdout);
    assert.deepEqual(summary.parkedSources, ['greenhouse'], JSON.stringify(summary));
    assert.deepEqual(loggedSlugs(logFile, 'lever').sort(), lever, 'lever is swept after greenhouse is parked');
    const checkpoint = JSON.parse(readFileSync(join(dir, CHECKPOINT_REL), 'utf8'));
    assert.deepEqual(checkpoint.completedSources, ['lever']);
    const resumeAt = checkpoint.parked?.greenhouse?.resumeAt;
    assert.equal(Number.isInteger(resumeAt) && resumeAt >= 0 && resumeAt < 30, true, JSON.stringify(checkpoint.parked));

    writeFileSync(logFile, '', 'utf8');
    const resumed = runIn(dir, { preloadBody: loggingPreload(logFile, 200), ats: 'greenhouse,lever', args: ['--resume'] });
    assert.equal(resumed.status, 0, resumed.stderr);
    const resumedSummary = JSON.parse(resumed.stdout);
    assert.equal(resumedSummary.stoppedByOutage, false, JSON.stringify(resumedSummary));
    assert.deepEqual(resumedSummary.parkedSources, []);
    assert.deepEqual(loggedSlugs(logFile, 'lever'), [], 'a finished source is not swept again');
    const ghFetched = new Set(loggedSlugs(logFile, 'greenhouse'));
    assert.deepEqual([...ghFetched].sort(), greenhouse.slice(resumeAt).sort(), 'greenhouse continues from its parked offset');
    assert.equal(existsSync(join(dir, CHECKPOINT_REL)), false, 'a finished sweep removes its checkpoint');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function parkGreenhouse(dir, logFile) {
  const first = runIn(dir, { preloadBody: loggingPreload(logFile, 429), ats: 'greenhouse,lever' });
  assert.equal(first.status, 0, first.stderr);
  const checkpoint = JSON.parse(readFileSync(join(dir, CHECKPOINT_REL), 'utf8'));
  assert.equal(Number.isInteger(checkpoint.parked?.greenhouse?.resumeAt), true, JSON.stringify(checkpoint));
  writeFileSync(logFile, '', 'utf8');
  return checkpoint.parked.greenhouse.resumeAt;
}

test('--resume sweeps a parked source again from the first company when its list changed', () => {
  const dir = makeSandbox({
    greenhouse: Array.from({ length: 30 }, (_, i) => `gh-co-${i}`),
    lever: ['lever-co-0'],
  });
  const logFile = join(dir, 'requests.log');
  try {
    parkGreenhouse(dir, logFile);
    const changed = Array.from({ length: 31 }, (_, i) => `gh-new-${i}`);
    writeFileSync(join(dir, 'data', 'cache', 'ats-companies', 'greenhouse.json'), JSON.stringify(changed), 'utf8');
    const resumed = runIn(dir, { preloadBody: loggingPreload(logFile, 200), ats: 'greenhouse,lever', args: ['--resume'] });
    assert.equal(resumed.status, 0, resumed.stderr);
    assert.match(resumed.stderr, /company list changed since it was parked/);
    const summary = JSON.parse(resumed.stdout);
    assert.deepEqual(summary.parkedSources, [], JSON.stringify(summary));
    assert.deepEqual([...new Set(loggedSlugs(logFile, 'greenhouse'))].sort(), [...changed].sort());
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a parked source whose company list cannot be downloaded stays parked', () => {
  const dir = makeSandbox({
    greenhouse: Array.from({ length: 30 }, (_, i) => `gh-co-${i}`),
    lever: ['lever-co-0'],
  });
  const logFile = join(dir, 'requests.log');
  try {
    const resumeAt = parkGreenhouse(dir, logFile);
    // No cached list, and the directory download answers 404.
    rmSync(join(dir, 'data', 'cache', 'ats-companies', 'greenhouse.json'));
    const resumed = runIn(dir, { preloadBody: loggingPreload(logFile, 200), ats: 'greenhouse,lever', args: ['--resume'] });
    assert.equal(resumed.status, 0, resumed.stderr);
    const summary = JSON.parse(resumed.stdout);
    assert.deepEqual(summary.parkedSources, ['greenhouse'], JSON.stringify(summary));
    assert.equal(summary.stoppedByOutage, true, JSON.stringify(summary));
    assert.deepEqual(loggedSlugs(logFile, 'greenhouse'), []);
    const checkpoint = JSON.parse(readFileSync(join(dir, CHECKPOINT_REL), 'utf8'));
    assert.equal(checkpoint.parked?.greenhouse?.resumeAt, resumeAt, JSON.stringify(checkpoint));
    assert.equal(checkpoint.completedSources.includes('greenhouse'), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a resumed run that only a parked source leaves unfinished exits 0, whatever its boards did', () => {
  const dir = makeSandbox({
    greenhouse: Array.from({ length: 30 }, (_, i) => `gh-co-${i}`),
    lever: Array.from({ length: 90 }, (_, i) => `lever-co-${i}`),
  });
  const logFile = join(dir, 'requests.log');
  try {
    // Run 1: Greenhouse is parked, then a refusing resolver stops Lever.
    const first = runIn(dir, { preloadBody: loggingPreload(logFile, 429, 'dns'), ats: 'greenhouse,lever' });
    assert.equal(first.status, 0, first.stderr);
    rmSync(join(dir, 'data', 'cache', 'ats-companies', 'greenhouse.json'));
    // Run 2: every connection is refused, the directory download too, so
    // Greenhouse stays parked. No lookup fails: Lever runs to its end.
    const refuseAll = `globalThis.fetch = async () => {
  const cause = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
  throw Object.assign(new TypeError('fetch failed'), { cause });
};
`;
    const resumed = runIn(dir, { preloadBody: refuseAll, ats: 'greenhouse,lever', args: ['--resume'] });
    assert.equal(resumed.status, 0, resumed.stderr);
    const summary = JSON.parse(resumed.stdout);
    assert.deepEqual(summary.parkedSources, ['greenhouse'], resumed.stdout);
    assert.equal(summary.companiesScanned, 90, resumed.stdout);
    assert.doesNotMatch(resumed.stderr, /^Error: /m);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a stop inside a parked source keeps the resume point of the source interrupted before it', () => {
  // Run 1: Greenhouse is parked, then a refusing resolver stops the sweep
  // inside Lever, so the checkpoint holds both a parked Greenhouse and a
  // current Lever. Run 2 resumes Greenhouse first and the resolver stops it
  // too: Lever's resume point must still be in the checkpoint.
  const dir = makeSandbox({
    greenhouse: Array.from({ length: 90 }, (_, i) => `gh-co-${i}`),
    lever: Array.from({ length: 90 }, (_, i) => `lever-co-${i}`),
  });
  const logFile = join(dir, 'requests.log');
  try {
    const first = runIn(dir, { preloadBody: loggingPreload(logFile, 429, 'dns'), ats: 'greenhouse,lever' });
    assert.equal(first.status, 0, first.stderr);
    const firstCheckpoint = JSON.parse(readFileSync(join(dir, CHECKPOINT_REL), 'utf8'));
    assert.equal(firstCheckpoint.current?.name, 'lever', JSON.stringify(firstCheckpoint));
    assert.equal(Number.isInteger(firstCheckpoint.parked?.greenhouse?.resumeAt), true, JSON.stringify(firstCheckpoint));
    const leverResumeAt = firstCheckpoint.current.resumeAt;

    const resumed = runIn(dir, { preloadBody: loggingPreload(logFile, 'dns', 'dns'), ats: 'greenhouse,lever', args: ['--resume'] });
    // The resolver refused every lookup of this run, so no board answered: exit 2.
    assert.equal(resumed.status, 2, resumed.stderr);
    const checkpoint = JSON.parse(readFileSync(join(dir, CHECKPOINT_REL), 'utf8'));
    assert.equal(checkpoint.current?.name, 'greenhouse', JSON.stringify(checkpoint));
    assert.equal(checkpoint.parked?.lever?.resumeAt, leverResumeAt, JSON.stringify(checkpoint));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a checkpoint whose parked entry is malformed is not loaded', async () => {
  const { loadCheckpoint } = await import(pathToFileURL(join(ROOT, 'scan-ats-full.mjs')).href);
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-parked-checkpoint-'));
  try {
    const file = join(dir, 'cp.json');
    const base = { version: 1, current: null, completedSources: [], offers: [] };
    writeFileSync(file, JSON.stringify({ ...base, parked: { greenhouse: { name: 'greenhouse', resumeAt: 5, datasetLen: 30 } } }), 'utf8');
    assert.equal(loadCheckpoint(file)?.parked?.greenhouse?.resumeAt, 5);
    writeFileSync(file, JSON.stringify({ ...base, parked: { greenhouse: { name: 'lever', resumeAt: 5, datasetLen: 30 } } }), 'utf8');
    assert.equal(loadCheckpoint(file), null, 'an entry filed under another source name');
    writeFileSync(file, JSON.stringify({ ...base, parked: { greenhouse: { name: 'greenhouse', resumeAt: 'x', datasetLen: 30 } } }), 'utf8');
    assert.equal(loadCheckpoint(file), null, 'a non-numeric resume offset');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a successful listing that cannot match resets the sustained-throttle run', () => {
  const companies = Array.from({ length: 12 }, (_, i) => (
    i % 3 === 2 ? `ok-co-${i}` : `fail-co-${i}`
  ));
  const preloadBody = `const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json' },
});
globalThis.fetch = async (url) => {
  const slug = String(url).match(/boards\\/([^/]+)\\/jobs/)?.[1] || '';
  if (slug.startsWith('ok-co-')) {
    return json({ jobs: [{ title: 'Sales Lead', absolute_url: 'https://example.com/sales', first_published: new Date().toISOString() }] });
  }
  return json({}, 429);
};
`;
  const { result, cleanup } = runSweep({ preloadBody, companies });
  try {
    assert.equal(result.status, 0, result.stderr);
    const summary = JSON.parse(result.stdout);
    assert.equal(summary.stoppedByOutage, false, JSON.stringify(summary));
    assert.equal(summary.companiesScanned, 12, JSON.stringify(summary));
    assert.equal(summary.rateLimitedBoards, 8, JSON.stringify(summary));
  } finally {
    cleanup();
  }
});

test('a stopped directory sweep does not continue into VC seed scanning', () => {
  const companies = Array.from({ length: 30 }, (_, i) => `throttled-co-${i}`);
  const { result, cleanup } = runSweep({ preloadBody: throttledPreload(429), companies, args: ['--seeds', 'yc'] });
  try {
    assert.equal(result.status, 0, result.stderr);
    const summary = JSON.parse(result.stdout);
    assert.equal(summary.stoppedByOutage, true, JSON.stringify(summary));
    assert.doesNotMatch(result.stderr, /Y Combinator Portfolio/);
  } finally {
    cleanup();
  }
});

test('VC seed scanning still runs after a normally completed directory sweep', () => {
  const companies = Array.from({ length: 3 }, (_, i) => `ok-co-${i}`);
  const preloadBody = `const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json' },
});
globalThis.fetch = async (url) => {
  const href = String(url);
  if (href.includes('api.ycombinator.com')) return json({ companies: [], page: 1, totalPages: 1 });
  return json({ jobs: [{ title: 'Sales Lead', absolute_url: 'https://example.com/sales', first_published: new Date().toISOString() }] });
};
`;
  const { result, cleanup } = runSweep({ preloadBody, companies, args: ['--seeds', 'yc'] });
  try {
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /Y Combinator Portfolio/);
  } finally {
    cleanup();
  }});

test('a parked source resumes from the first board of the 429 streak, not past it', async () => {
  const live = Array.from({ length: 5 }, (_, i) => `live-co-${i}`);
  const throttled = Array.from({ length: 25 }, (_, i) => `slow-co-${i}`);
  const greenhouse = [...live, ...throttled];
  const dir = makeSandbox({ greenhouse, lever: [] });
  const logFile = join(dir, 'requests.log');
  // live-co-* answer an empty board, every other board 429.
  const preloadBody = `import { appendFileSync } from 'node:fs';
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (url) => {
  const slug = String(url).match(/boards-api\\.greenhouse\\.io\\/v1\\/boards\\/([^/?]+)/)?.[1];
  if (!slug) return json({}, 404);
  appendFileSync(${JSON.stringify(logFile)}, 'greenhouse ' + slug + '\\n');
  return slug.startsWith('live-co-') ? json({ jobs: [] }) : json({}, 429);
};
`;
  try {
    const first = runIn(dir, { preloadBody });
    assert.equal(first.status, 0, first.stderr);
    const summary = JSON.parse(first.stdout);
    assert.deepEqual(summary.parkedSources, ['greenhouse'], JSON.stringify(summary));
    assert.equal(summary.rateLimitedBoards, 0, JSON.stringify(summary));
    assert.equal(summary.companiesScanned, live.length, JSON.stringify(summary));
    const checkpoint = JSON.parse(readFileSync(join(dir, CHECKPOINT_REL), 'utf8'));
    assert.equal(checkpoint.parked?.greenhouse?.resumeAt, live.length, JSON.stringify(checkpoint.parked));

    writeFileSync(logFile, '', 'utf8');
    const resumed = runIn(dir, { preloadBody: loggingPreload(logFile, 200), args: ['--resume'] });
    assert.equal(resumed.status, 0, resumed.stderr);
    assert.deepEqual(loggedSlugs(logFile, 'greenhouse').sort(), throttled.sort(), 'every throttled board is fetched again');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('rateLimitRewind moves the resume point to the streak start and gives back its counts', async () => {
  const { rateLimitRewind } = await import(pathToFileURL(join(ROOT, 'scan-ats-full.mjs')).href);
  const tallies = new Map([
    [9, { deadSkipped: 1 }],
    [10, { errors: 1, rateLimited: 1 }],
    [11, { errors: 1, rateLimited: 1 }],
    [13, { deadSkipped: 1 }],
    [14, { droppedNoDate: 3 }],
  ]);
  assert.deepEqual(
    rateLimitRewind({ streak: [11, 10], tallies, resumeAt: 15 }),
    { resumeAt: 10, replayed: { errors: 2, rateLimited: 2, deadSkipped: 1, droppedNoDate: 3 } },
  );
  assert.deepEqual(rateLimitRewind({ streak: [], tallies, resumeAt: 7 }), { resumeAt: 7, replayed: {} });
  // Never moves the resume point forward.
  assert.equal(rateLimitRewind({ streak: [20], resumeAt: 18 }).resumeAt, 18);
});

// Greenhouse runs two workers, so one slow board can still be in flight while
// the other worker trips the breaker. Each case below puts board 0 or 1 in that
// position: everything from the streak start is fetched again on resume, so
// none of it may stay in this pass's counts.
function replaySweep(options) {
  return replaySweepAt(0, options);
}

// The same sweep, for a case whose 429 streak starts past the first board.
function replaySweepAt(resumeAt, { slow, slugs, portals, retired = [], missedOnce = [], gone = [] }) {
  const dir = makeSandbox({ greenhouse: slugs, lever: [] });
  if (portals) writeFileSync(join(dir, 'portals.yml'), portals, 'utf8');
  const missRows = [...retired.map((slug) => [slug, 3]), ...missedOnce.map((slug) => [slug, 1])];
  if (missRows.length) {
    const rows = missRows.map(([slug, misses]) => `greenhouse\thttps://job-boards.greenhouse.io/${slug}\t${misses}\t${new Date().toISOString()}`);
    writeFileSync(join(dir, 'data', 'dead-boards.tsv'), `ats\tboard\tmisses\tlast_checked\n${rows.join('\n')}\n`, 'utf8');
  }
  // `slow.slug` answers late; a `gone` board 404s and every other one 429s, at once.
  const preloadBody = `const SLOW = ${JSON.stringify(slow)};
const missed = new Set();
const json = (body, status) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (url) => {
  const slug = String(url).match(/boards-api\\.greenhouse\\.io\\/v1\\/boards\\/([^/?]+)/)?.[1];
  if (!slug) return json({}, 404);
  // A slug that is both answers 404 once, then late.
  if (${JSON.stringify(gone)}.includes(slug) && (slug !== SLOW.slug || !missed.has(slug))) {
    missed.add(slug);
    return json({}, 404);
  }
  if (slug !== SLOW.slug) return json({}, 429);
  await new Promise((resolve) => realSetTimeout(resolve, 500));
  return json(SLOW.body ?? {}, SLOW.status);
};
`;
  try {
    const result = runIn(dir, { preloadBody });
    assert.equal(result.status, 0, result.stderr);
    const summary = JSON.parse(result.stdout);
    const checkpoint = JSON.parse(readFileSync(join(dir, CHECKPOINT_REL), 'utf8'));
    assert.equal(checkpoint.parked?.greenhouse?.resumeAt, resumeAt, JSON.stringify(checkpoint.parked));
    const deadPath = join(dir, 'data', 'dead-boards.tsv');
    const misses = Object.fromEntries((existsSync(deadPath) ? readFileSync(deadPath, 'utf8') : '')
      .split('\n').slice(1).filter(Boolean)
      .map((line) => line.split('\t'))
      .map(([, board, count]) => [board.split('/').pop(), Number(count)]));
    return { summary, checkpoint, misses };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const SLOW_THEN_THROTTLED = Array.from({ length: 20 }, (_, i) => `board-${i}`);
const REPLAYED_JOBS = {
  jobs: [
    { title: 'Software Engineer', absolute_url: 'https://example.com/a', first_published: new Date().toISOString() },
    { title: 'Staff Engineer', absolute_url: 'https://example.com/b' },
  ],
};

test('a retired board skipped before the first 429 answers is not counted when it will be replayed', () => {
  const { summary } = replaySweep({
    slugs: SLOW_THEN_THROTTLED,
    slow: { slug: 'board-0', status: 429 },
    retired: ['board-1'],
  });
  assert.equal(summary.retiredBoardsSkipped, 0, JSON.stringify(summary));
  assert.equal(summary.companiesScanned, 0, JSON.stringify(summary));
});

test('a non-429 failure in the replayed range is not counted as unreachable', () => {
  const { summary } = replaySweep({ slugs: SLOW_THEN_THROTTLED, slow: { slug: 'board-1', status: 404 } });
  assert.equal(summary.unreachableBoards, 0, JSON.stringify(summary));
  assert.equal(summary.retiringBoards, 0, JSON.stringify(summary));
  assert.deepEqual(summary.unreachableByCause, {}, JSON.stringify(summary));
});

test('a successful board in the replayed range gives back its dropped-posting counts', () => {
  const { summary, checkpoint } = replaySweep({
    slugs: SLOW_THEN_THROTTLED,
    slow: { slug: 'board-1', status: 200, body: REPLAYED_JOBS },
  });
  assert.equal(summary.postingsDroppedNoDate, 0, JSON.stringify(summary));
  assert.equal(checkpoint.counters.droppedNoDate, 0, JSON.stringify(checkpoint.counters));
});

test('a board gated by domain_filter in the replayed range is not counted twice', () => {
  const { summary, checkpoint } = replaySweep({
    slugs: SLOW_THEN_THROTTLED,
    slow: { slug: 'board-1', status: 200, body: REPLAYED_JOBS },
    portals: 'title_filter:\n  positive:\n    - engineer\ndomain_filter:\n  - fintech\n',
  });
  assert.equal(summary.domainGatedBoards, 0, JSON.stringify(summary));
  assert.equal(checkpoint.counters.domainGatedPostings, 0, JSON.stringify(checkpoint.counters));
});

test('a 404 in the replayed range adds no strike toward retiring the board until it is replayed', () => {
  const slow = { slug: 'board-1', status: 404 };
  assert.equal(replaySweep({ slugs: SLOW_THEN_THROTTLED, slow }).misses['board-1'], undefined);
  assert.equal(replaySweep({ slugs: SLOW_THEN_THROTTLED, slow, missedOnce: ['board-1'] }).misses['board-1'], 1);
});

test('a board listed twice gets back both of its 404 strikes', () => {
  // board-0 stays in flight, so the resume point rewinds past both 404s.
  const slugs = ['board-0', 'twice', 'twice', ...SLOW_THEN_THROTTLED.slice(1)];
  const slow = { slug: 'board-0', status: 429 };
  assert.equal(replaySweep({ slugs, slow, gone: ['twice'] }).misses.twice, undefined);
  assert.equal(replaySweep({ slugs, slow, gone: ['twice'], missedOnce: ['twice'] }).misses.twice, 1);
});

// Paylocity also remembers empty boards and skips them, so a board that
// answered empty inside the replayed range has to be forgotten again, or the
// resumed run skips it and neither run counts it.
test('an empty board in the replayed range is fetched and counted by the resumed run', () => {
  const guid = (i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
  const rows = Array.from({ length: 20 }, (_, i) => ({ guid: guid(i), name: `Co ${i}`, jobs: 0 }));
  const dir = makeSandbox({ paylocity: rows });
  // While `throttle`, every board but the second answers 429, and the second
  // answers empty only after eight of them have used all four attempts, which
  // is what trips the breaker. Retry-After keeps the retry waits short.
  const preloadBody = (throttle) => `process.env.CAREER_OPS_PAYLOCITY_MIN_INTERVAL_MS = '0';
const empty = () => new Response('<script>window.pageData = {"Jobs":[]};</script>', { status: 200 });
let throttled = 0;
globalThis.fetch = async (url) => {
  const href = String(url);
  if (!href.startsWith('https://recruiting.paylocity.com/')) return new Response('{}', { status: 404 });
  if (!${throttle}) return empty();
  if (href.includes('${guid(1)}')) {
    while (throttled < 32) await new Promise((resolve) => realSetTimeout(resolve, 20));
    await new Promise((resolve) => realSetTimeout(resolve, 200));
    return empty();
  }
  throttled++;
  return new Response('', { status: 429, headers: { 'retry-after': '1' } });
};
`;
  try {
    const first = runIn(dir, { preloadBody: preloadBody(true), ats: 'paylocity' });
    assert.equal(first.status, 0, first.stderr);
    const parked = JSON.parse(first.stdout);
    assert.deepEqual(parked.parkedSources, ['paylocity'], JSON.stringify(parked));
    assert.equal(parked.companiesScanned, 0, JSON.stringify(parked));

    const resumed = runIn(dir, { preloadBody: preloadBody(false), ats: 'paylocity', args: ['--resume'] });
    assert.equal(resumed.status, 0, resumed.stderr);
    const summary = JSON.parse(resumed.stdout);
    assert.equal(summary.companiesScanned, rows.length, JSON.stringify(summary));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// A retired board that is due for its recheck must still be due when the
// resumed run reaches it, so a replayed 429 may not leave today's date on it.
test('a 429 in the replayed range leaves a retired board due for its recheck', () => {
  const dir = makeSandbox({ greenhouse: SLOW_THEN_THROTTLED, lever: [] });
  const deadPath = join(dir, 'data', 'dead-boards.tsv');
  const stale = new Date(Date.now() - 40 * 86_400_000).toISOString();
  writeFileSync(deadPath, `ats\tboard\tmisses\tlast_checked\ngreenhouse\thttps://job-boards.greenhouse.io/board-1\t3\t${stale}\n`, 'utf8');
  const logFile = join(dir, 'requests.log');
  try {
    const first = runIn(dir, { preloadBody: loggingPreload(logFile, 429) });
    assert.equal(first.status, 0, first.stderr);
    assert.ok(loggedSlugs(logFile, 'greenhouse').includes('board-1'), 'the due board was checked');
    assert.ok(readFileSync(deadPath, 'utf8').includes(stale), readFileSync(deadPath, 'utf8'));

    writeFileSync(logFile, '', 'utf8');
    const resumed = runIn(dir, { preloadBody: loggingPreload(logFile, 200), args: ['--resume'] });
    assert.equal(resumed.status, 0, resumed.stderr);
    assert.ok(loggedSlugs(logFile, 'greenhouse').includes('board-1'), 'the resumed run checks it again');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a success in the replayed range gives the board back the strike it cleared', () => {
  const slow = { slug: 'board-1', status: 200, body: { jobs: [] } };
  assert.equal(replaySweep({ slugs: SLOW_THEN_THROTTLED, slow, missedOnce: ['board-1'] }).misses['board-1'], 1);
});

// The breaker trips while another board is still in flight, and the rewind
// waits for that board. A stop in between has to write the rewound state.
test('a stop after the breaker trips checkpoints the start of the 429 streak', () => {
  const dir = makeSandbox({ greenhouse: SLOW_THEN_THROTTLED, lever: [] });
  const deadPath = join(dir, 'data', 'dead-boards.tsv');
  const stale = new Date(Date.now() - 40 * 86_400_000).toISOString();
  writeFileSync(deadPath, `ats\tboard\tmisses\tlast_checked\ngreenhouse\thttps://job-boards.greenhouse.io/board-1\t3\t${stale}\n`, 'utf8');
  // board-7 never answers. The other eight boards take three attempts each to
  // trip the breaker, and the signal follows.
  const preloadBody = `let throttled = 0;
globalThis.fetch = async (url) => {
  if (!String(url).includes('boards-api.greenhouse.io')) return new Response('{}', { status: 404 });
  if (String(url).includes('/board-7/')) return new Promise(() => {});
  if (++throttled === 24) realSetTimeout(() => process.emit('SIGTERM'), 300);
  return new Response('{}', { status: 429, headers: { 'content-type': 'application/json' } });
};
`;
  try {
    const result = runIn(dir, { preloadBody });
    assert.equal(result.status, 0, result.stderr);
    const summary = JSON.parse(result.stdout);
    assert.equal(summary.stoppedEarly, true, JSON.stringify(summary));
    assert.equal(summary.companiesScanned, 0, JSON.stringify(summary));
    assert.equal(summary.rateLimitedBoards, 0, JSON.stringify(summary));
    assert.deepEqual(summary.unreachableByCause, {}, JSON.stringify(summary));
    const checkpoint = JSON.parse(readFileSync(join(dir, CHECKPOINT_REL), 'utf8'));
    assert.deepEqual(checkpoint.counters.unreachableByCause, {}, JSON.stringify(checkpoint.counters));
    assert.equal(checkpoint.current?.resumeAt, 0, JSON.stringify(checkpoint.current));
    assert.equal(checkpoint.counters.totalCompaniesScanned, 0, JSON.stringify(checkpoint.counters));
    assert.equal(checkpoint.counters.totalRateLimitedBoards, 0, JSON.stringify(checkpoint.counters));
    assert.ok(readFileSync(deadPath, 'utf8').includes(stale), readFileSync(deadPath, 'utf8'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a replayed copy of a board listed twice keeps the strike the first copy added', () => {
  // Both copies are in flight together; only the second is in the replayed range.
  const slugs = ['twice', 'twice', ...SLOW_THEN_THROTTLED];
  const { checkpoint, misses } = replaySweepAt(1, { slugs, slow: { slug: 'twice', status: 429 }, gone: ['twice'] });
  assert.equal(misses.twice, 1, JSON.stringify(checkpoint.parked));
});

test('a stop after the breaker trips leaves replayed postings out of the partial result', () => {
  const dir = makeSandbox({ greenhouse: SLOW_THEN_THROTTLED, lever: [] });
  // board-0 never answers, so the rewind is still pending when the signal lands.
  const preloadBody = `let throttled = 0;
globalThis.fetch = async (url) => {
  const json = (body, status) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  if (!String(url).includes('boards-api.greenhouse.io')) return json({}, 404);
  if (String(url).includes('/board-0/')) return new Promise(() => {});
  if (String(url).includes('/board-1/')) return json(${JSON.stringify(REPLAYED_JOBS)}, 200);
  if (++throttled === 24) realSetTimeout(() => process.emit('SIGTERM'), 300);
  return json({}, 429);
};
`;
  try {
    const result = runIn(dir, { preloadBody });
    assert.equal(result.status, 0, result.stderr);
    const summary = JSON.parse(result.stdout);
    assert.equal(summary.companiesScanned, 0, JSON.stringify(summary));
    assert.equal(summary.postingsDroppedNoDate, 0, JSON.stringify(summary));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
