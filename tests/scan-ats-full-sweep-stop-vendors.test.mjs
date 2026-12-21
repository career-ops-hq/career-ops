// A supervisor SIGTERM must end a plain (non --json) sweep cleanly and nonzero;
// Paylocity boards with no postings are skipped until their jittered recheck;
// sustained HTTP 429 stops the source; --vendors / --skip-vendors pick sources.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir, platform } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs, SOURCES } from '../scan-ats-full.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SCAN = join(ROOT, 'scan-ats-full.mjs');
const FIRST = 'https://jobs.example/sandbox-co-0/jobs/1';
const guid = (i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;

function env(dir, extra = {}) {
  return {
    ...process.env, CAREER_OPS_ROOT: dir, CAREER_OPS_DATA_DIR: '', CAREER_OPS_PROFILE: '',
    CAREER_OPS_PORTALS: '', CAREER_OPS_PIPELINE: '', CAREER_OPS_SCAN_HISTORY: '', CAREER_OPS_TRACKER: '',
    CAREER_OPS_DNS_LOOKUPS_PER_MIN: '0', CAREER_OPS_HOST_PACING: '0', ...extra,
  };
}

function sandbox(name, vendor, list, preloadBody) {
  const dir = mkdtempSync(join(tmpdir(), `ats-sweep-${name}-`));
  writeFileSync(join(dir, 'portals.yml'), 'title_filter:\n  positive:\n    - director\n', 'utf-8');
  mkdirSync(join(dir, 'data', 'cache', 'ats-companies'), { recursive: true });
  writeFileSync(join(dir, 'data', 'cache', 'ats-companies', `${vendor}.json`), JSON.stringify(list), 'utf-8');
  writeFileSync(join(dir, 'data', 'pipeline.md'), '# Pipeline\n\n## Pendientes\n', 'utf-8');
  const fetched = join(dir, 'fetched.txt');
  writeFileSync(fetched, '', 'utf-8');
  const preload = join(dir, 'preload.mjs');
  writeFileSync(preload, `
import { appendFileSync } from 'node:fs';
import provider from ${JSON.stringify(pathToFileURL(join(ROOT, 'providers', `${vendor}.mjs`)).href)};
provider.fetchListing = undefined;
const log = (n) => appendFileSync(${JSON.stringify(fetched)}, n + '\\n');
${preloadBody}
globalThis.fetch = async () => { throw new Error('Unexpected network request'); };
`, 'utf-8');
  return { dir, preload, fetched };
}

const fetchedNames = (file) => readFileSync(file, 'utf-8').split('\n').filter(Boolean);
const checkpoint = (dir) => join(dir, 'data', 'cache', 'ats-full-checkpoint.json');

test('--vendors selects sources like --ats and --skip-vendors removes them', () => {
  const argv = (...a) => ['node', 'scan-ats-full.mjs', ...a];
  assert.deepEqual(parseArgs(argv('--vendors', 'paylocity,lever')).ats, ['paylocity', 'lever']);
  assert.equal(parseArgs(argv('--vendors=paylocity')).atsExplicit, true);
  const rest = parseArgs(argv('--skip-vendors', 'paylocity')).ats;
  assert.ok(rest.length === Object.keys(SOURCES).length - 1 && !rest.includes('paylocity') && rest.includes('greenhouse'));
  assert.deepEqual(parseArgs(argv('--ats', 'lever,paylocity', '--skip-vendors', 'paylocity')).ats, ['lever']);
  // History seeds are still a source when every directory is skipped.
  const historyOnly = parseArgs(argv('--history-seeds', '--skip-vendors', Object.keys(SOURCES).join(',')));
  assert.deepEqual(historyOnly.ats, []);
  assert.equal(historyOnly.historySeeds, true);
});

test('bad vendor flags exit 1 with a clear line', () => {
  for (const [args, re] of [
    [['--vendors', 'nope'], /unknown ATS source/],
    [['--skip-vendors', 'nope'], /unknown ATS source\(s\) in --skip-vendors/],
    [['--skip-vendors'], /--skip-vendors needs a source/],
    [['--ats', 'lever', '--vendors', 'lever'], /same option/],
    [['--vendors', 'paylocity', '--skip-vendors', 'paylocity'], /removed every source/],
  ]) {
    const r = spawnSync(process.execPath, [SCAN, ...args], { encoding: 'utf8', timeout: 30000, env: env(tmpdir()) });
    assert.equal(r.status, 1, `${args.join(' ')}\n${r.stderr}`);
    assert.match(r.stderr, re);
  }
});

test('SIGTERM during a plain sweep keeps matches, writes the checkpoint, and exits 143', { skip: platform() === 'win32' }, async () => {
  const list = Array.from({ length: 8 }, (_, i) => `sandbox-co-${i}`);
  const { dir, preload, fetched } = sandbox('term', 'greenhouse', list, `
provider.fetch = async (entry) => {
  log(entry.name);
  if (entry.name === 'sandbox-co-0') return [{ title: 'Director of Engineering', url: ${JSON.stringify(FIRST)}, company: 'Sandbox Co', location: 'Remote', postedAt: Date.now(), description: '' }];
  await new Promise(() => {});
};`);
  try {
    const result = await new Promise((resolve) => {
      const child = spawn(process.execPath, ['--import', pathToFileURL(preload).href, SCAN, '--ats', 'greenhouse', '--since', '7'], { cwd: dir, env: env(dir) });
      let err = '';
      let sent = false;
      const hard = setTimeout(() => child.kill('SIGKILL'), 20_000);
      // A plain run prints matches only at the end, so wait until the stub has
      // returned the match and the other workers are parked on hung boards.
      const poll = setInterval(() => {
        if (!sent && fetchedNames(fetched).length >= 3) { sent = true; clearInterval(poll); setTimeout(() => child.kill('SIGTERM'), 300); }
      }, 50);
      child.stderr.on('data', (b) => { err += b.toString(); });
      child.stdout.on('data', (b) => { err += b.toString(); });
      child.on('close', () => clearInterval(poll));
      child.on('close', (status, signal) => { clearTimeout(hard); resolve({ status, signal, err }); });
    });
    assert.equal(result.status, 143, result.err.slice(-600));
    assert.match(result.err, /SIGTERM: sweep stopped — 1 matches so far, saved to pipeline, checkpoint written \(continue with --resume\)/);
    assert.ok(readFileSync(join(dir, 'data', 'pipeline.md'), 'utf-8').split(/\s+/).some((token) => token === FIRST));
    assert.ok(existsSync(checkpoint(dir)));
    assert.equal(JSON.parse(readFileSync(checkpoint(dir), 'utf-8')).offers.length, 1);
    assert.ok(fetchedNames(fetched).length >= 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const PAYLOCITY_ROWS = Array.from({ length: 12 }, (_, i) => ({ guid: guid(i + 1), name: `Pay Co ${i}`, jobs: 1 }));
const emptyIds = new Set([1, 2, 3, 4, 5].map((i) => guid(i)));

test('Paylocity boards that were empty are skipped on the next sweep, with a stable recheck jitter', async () => {
  const { dir, preload, fetched } = sandbox('empty', 'paylocity', PAYLOCITY_ROWS, `
const empty = new Set(${JSON.stringify([...emptyIds])});
provider.fetch = async (entry) => {
  const id = String(entry.careers_url).split('/').pop();
  log(id);
  if (empty.has(id)) return [];
  return [];
};`);
  try {
    const run = () => spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, SCAN, '--ats', 'paylocity', '--since', '7'], { cwd: dir, encoding: 'utf8', timeout: 60_000, env: env(dir) });
    const first = run();
    assert.equal(first.status, 0, first.stderr);
    assert.equal(fetchedNames(fetched).length, 12, 'first sweep fetches every board');
    const store = readFileSync(join(dir, 'data', 'empty-boards.tsv'), 'utf-8').trim().split('\n');
    assert.equal(store.length, 1 + 12, 'every board that returned zero postings is remembered');
    writeFileSync(fetched, '', 'utf-8');
    const second = run();
    assert.equal(second.status, 0, second.stderr);
    assert.equal(fetchedNames(fetched).length, 0, 'second sweep skips all remembered empty boards');
    assert.match(second.stderr + second.stdout, /12 empty boards skipped/);
    // age every row past the longest jittered window (37.5 days)
    const old = new Date(Date.now() - 40 * 86_400_000).toISOString();
    writeFileSync(join(dir, 'data', 'empty-boards.tsv'), store.map((l, i) => (i === 0 ? l : l.split('\t').slice(0, 2).concat(old).join('\t'))).join('\n') + '\n', 'utf-8');
    const third = run();
    assert.equal(third.status, 0, third.stderr);
    assert.equal(fetchedNames(fetched).length, 12, 'boards past their recheck age are fetched again');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a board that returns postings is not remembered as empty', async () => {
  const { dir, preload, fetched } = sandbox('nonempty', 'paylocity', PAYLOCITY_ROWS.slice(0, 2), `
provider.fetch = async (entry) => {
  log(entry.name);
  return [{ title: 'Staff Engineer', url: 'https://recruiting.paylocity.com/Recruiting/Jobs/Details/' + entry.name.replace(/\\W/g, ''), company: entry.name, location: 'Remote', postedAt: Date.now() }];
};`);
  try {
    const r = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, SCAN, '--ats', 'paylocity', '--since', '7'], { cwd: dir, encoding: 'utf8', timeout: 60_000, env: env(dir) });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(readFileSync(join(dir, 'data', 'empty-boards.tsv'), 'utf-8').trim().split('\n').length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('sustained HTTP 429 stops Paylocity after a short run and keeps a resume point', async () => {
  const rows = Array.from({ length: 40 }, (_, i) => ({ guid: guid(i + 1), name: `Pay Co ${i}`, jobs: 1 }));
  const { dir, preload, fetched } = sandbox('r429', 'paylocity', rows, `
provider.fetch = async (entry) => {
  log(entry.name);
  const err = new Error('HTTP 429'); err.status = 429; throw err;
};`);
  try {
    const r = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, SCAN, '--ats', 'paylocity', '--since', '7'], { cwd: dir, encoding: 'utf8', timeout: 60_000, env: env(dir) });
    const n = fetchedNames(fetched).length;
    assert.ok(n >= 8 && n <= 10, `fetched ${n} boards before stopping`);
    assert.match(r.stderr + r.stdout, /boards in a row still answered HTTP 429/);
    assert.ok(existsSync(checkpoint(dir)), 'resume point kept');
    const store = join(dir, 'data', 'empty-boards.tsv');
    const rows = existsSync(store) ? readFileSync(store, 'utf-8').split('\n').slice(1).filter(Boolean) : [];
    assert.deepEqual(rows, [], 'a throttled board is never recorded as empty');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
