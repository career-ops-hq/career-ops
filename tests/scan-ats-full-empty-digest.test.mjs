// --md-out writes a dated digest for a completed sweep with no matches too, so a
// scheduled report is not silently missing. It never replaces a digest already
// written that day, and a dry run or a stopped sweep writes none.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));

function withSweep(run, { boards = 1, fail = false, cached = true, diskFull = false, noLinks = false, noMove = false, planted = false, capped = false, offers = 0, truncated = false, structural = null, retryFails = false, badRow = false, slowClock = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'ats-full-empty-digest-'));
  try {
    writeFileSync(join(dir, 'portals.yml'), 'title_filter:\n  positive:\n    - engineer\n');
    const cache = join(dir, 'data', 'cache', 'ats-companies');
    mkdirSync(cache, { recursive: true });
    if (cached) writeFileSync(join(cache, 'greenhouse.json'),
      JSON.stringify(Array.from({ length: boards }, (_, i) => `fictional-employer-${i}`)));
    const preload = join(dir, 'preload.mjs');
    writeFileSync(preload, `
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import provider from ${JSON.stringify(pathToFileURL(join(ROOT, 'providers', 'greenhouse.mjs')).href)};
import { fetchText } from ${JSON.stringify(pathToFileURL(join(ROOT, 'providers', '_http.mjs')).href)};
provider.fetchListing = undefined;
// Fails the board after its fetch returned.
const bad = [new Proxy({}, { get() { throw new Error('unreadable posting'); } })];
let calls = 0;
let retries = 0;
// A board read in part has had an answer. Upstream counts replies to tell that
// from a sweep that reached nothing, so send one faked reply through _http.mjs.
const reply = async () => {
  const blocked = globalThis.fetch;
  globalThis.fetch = async () => new Response('[]');
  try { await fetchText('https://boards.greenhouse.io/fictional'); } finally { globalThis.fetch = blocked; }
};
provider.fetch = async () => {
  if (${truncated || badRow || structural === 'retry'}) await reply();
  if (${retryFails} && retries++) throw new Error('HTTP 500');
  if (${badRow}) return bad;
  // 'first' cuts only the first board an offline run fetches; 'retry' is transient, then structural.
  const call = calls++;
  if (${structural === 'first'} && call === 0 && !process.env.CO_TEST_ONLINE) return Object.assign([], { workdayTruncated: 'structural' });
  if (!${fail} || process.env.CO_TEST_ONLINE) return Object.assign(Array.from({ length: ${offers} }, (_, i) => ({
    title: 'Engineer ' + i, url: 'https://boards.greenhouse.io/fictional/jobs/' + i, company: 'Fictional', location: 'Remote', postedAt: Date.now(),
  })), { icimsTruncated: ${capped}, workdayTruncated: ${structural === 'always'} || (${structural === 'retry'} && call) ? 'structural' : ${truncated || structural === 'retry'} ? 'transient' : undefined });
  const err = new TypeError('fetch failed');
  err.cause = Object.assign(new Error('getaddrinfo EAI_AGAIN'), { code: 'EAI_AGAIN' });
  throw err;
};
globalThis.fetch = async () => { throw new Error('Unexpected network request'); };
if (${slowClock}) {
  // Every reading is two seconds after the one before.
  const now = Date.now;
  let skew = 0;
  Date.now = () => now() + (skew += 2000);
}
if (${planted}) {
  const day = new Date();
  const date = [day.getFullYear(), day.getMonth() + 1, day.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
  fs.mkdirSync(${JSON.stringify(join(dir, 'digests'))}, { recursive: true });
  fs.writeFileSync(${JSON.stringify(join(dir, 'victim'))}, 'keep me\\n');
  fs.symlinkSync(${JSON.stringify(join(dir, 'victim'))}, ${JSON.stringify(join(dir, 'digests'))} + '/' + date + '.md.' + process.pid + '.tmp');
  syncBuiltinESMExports();
}
if (${noLinks}) {
  fs.linkSync = () => { throw Object.assign(new Error('operation not permitted, link'), { code: 'EPERM' }); };
  syncBuiltinESMExports();
}
if (${noMove}) {
  const real = fs.renameSync;
  fs.renameSync = (from, to) => {
    if (!String(to).includes('digests')) return real(from, to);
    throw Object.assign(new Error('input/output error, rename'), { code: 'EIO' });
  };
  syncBuiltinESMExports();
}
if (${diskFull}) {
  const real = fs.writeFileSync;
  fs.writeFileSync = (file, data, options) => {
    if (!String(file).includes('digests')) return real(file, data, options);
    real(file, '', options);
    throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });
  };
  syncBuiltinESMExports();
}
`);
    const out = join(dir, 'digests');
    const sweep = (extra = [], env = {}, { status = 0, errorLine } = {}) => {
      const result = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, join(ROOT, 'scan-ats-full.mjs'),
        '--ats', 'greenhouse', '--md-out', out, '--json', ...extra], {
        cwd: dir, encoding: 'utf8', timeout: 120000,
        // Each override outranks CAREER_OPS_ROOT, so an inherited one would reach real files.
        env: { ...process.env, CAREER_OPS_PORTALS: '', CAREER_OPS_SCAN_HISTORY: '', CAREER_OPS_PIPELINE: '', CAREER_OPS_TRACKER: '', CAREER_OPS_ROOT: dir, CAREER_OPS_DATA_DIR: '', CAREER_OPS_DNS_LOOKUPS_PER_MIN: '0', CAREER_OPS_HOST_PACING: '0', CAREER_OPS_CONNECTION_SCOPE: '0', ...env },
      });
      assert.equal(result.status, status, describeSpawn(result));
      if (errorLine) assert.equal(result.stderr.trim().split('\n').at(-1), errorLine, describeSpawn(result));
      if (errorLine && fail) assert.match(result.stderr, /^No markdown digest: every board failed \(1 of 1\)\.$/m);
      return JSON.parse(result.stdout);
    };
    run({ sweep, out, dir });
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('a completed sweep with no matches writes an empty dated digest', () => {
  withSweep(({ sweep, out }) => {
    const summary = sweep();
    assert.match(readFileSync(join(out, `${summary.date}.md`), 'utf8'), /^> 0 jobs \|/m);
  });
});

test('an empty sweep keeps the digest already written that day', () => {
  withSweep(({ sweep, out }) => {
    const { date } = sweep();
    const file = join(out, `${date}.md`);
    mkdirSync(out, { recursive: true });
    writeFileSync(file, 'earlier matches\n');
    assert.equal(sweep().date, date);
    assert.equal(readFileSync(file, 'utf8'), 'earlier matches\n');
  });
});

test('a dry run writes no digest', () => {
  withSweep(({ sweep, out }) => {
    sweep(['--dry-run']);
    assert.equal(existsSync(out), false);
  });
});

test('a stopped sweep with no matches writes no digest', () => {
  withSweep(({ sweep, out }) => {
    assert.equal(sweep().stoppedByOutage, true);
    assert.deepEqual(existsSync(out) ? readdirSync(out) : [], []);
  }, { boards: 120, fail: true });
});

test('a sweep whose company list could not be loaded writes no digest', () => {
  withSweep(({ sweep, out }) => {
    const summary = sweep([], {}, { status: 2, errorLine: 'Error: no company list could be downloaded (greenhouse), so nothing was read. See the errors above.' });
    assert.equal(summary.datasetStatus.greenhouse, 'empty');
    assert.match(summary.reportError ?? '', /could not be loaded/);
    assert.deepEqual(existsSync(out) ? readdirSync(out) : [], []);
  }, { cached: false });
});

test('a digest that could not be written whole is not left behind', () => {
  withSweep(({ sweep, out }) => {
    assert.match(sweep().reportError, /no space left/);
    assert.deepEqual(existsSync(out) ? readdirSync(out) : [], []);
  }, { diskFull: true });
});

test('a filesystem without hard links still gets the digest, and keeps the earlier one', () => {
  withSweep(({ sweep, out }) => {
    const first = sweep();
    const file = join(out, `${first.date}.md`);
    assert.equal(first.reportError, undefined);
    assert.match(readFileSync(file, 'utf8'), /^> 0 jobs \|/m);
    writeFileSync(file, 'earlier matches\n');
    assert.equal(sweep().reportError, undefined);
    assert.equal(readFileSync(file, 'utf8'), 'earlier matches\n');
    assert.deepEqual(readdirSync(out), [`${first.date}.md`]);
  }, { noLinks: true });
});

test('without hard links, the digest appears only by moving the finished file into place', () => {
  withSweep(({ sweep, out }) => {
    assert.match(sweep().reportError ?? '', /input\/output error, rename/);
    assert.deepEqual(existsSync(out) ? readdirSync(out) : [], []);
  }, { noLinks: true, noMove: true });
});

test('an output path that is a file is reported, not read as a digest already written', () => {
  withSweep(({ sweep, out }) => {
    writeFileSync(out, 'not a directory\n');
    assert.match(sweep().reportError ?? '', /EEXIST|ENOTDIR/);
  });
});

test('a seed portfolio that could not be fetched writes no empty digest', () => {
  withSweep(({ sweep, out }) => {
    sweep(['--seeds', 'yc']);
    assert.deepEqual(existsSync(out) ? readdirSync(out) : [], []);
  });
});

// A Windows account may lack the right to create a symlink.
const canSymlink = (() => {
  const dir = mkdtempSync(join(tmpdir(), 'ats-full-symlink-'));
  try {
    symlinkSync(join(dir, 'target'), join(dir, 'link'));
    return true;
  } catch (err) {
    if (err.code === 'EPERM') return false;
    throw err;
  } finally { rmSync(dir, { recursive: true, force: true }); }
})();

test('a symlink planted at a guessable temporary name is not written through', { skip: canSymlink ? false : 'no symlink permission' }, () => {
  withSweep(({ sweep, out, dir }) => {
    const { date } = sweep();
    assert.equal(readFileSync(join(dir, 'victim'), 'utf8'), 'keep me\n');
    assert.match(readFileSync(join(out, `${date}.md`), 'utf8'), /^> 0 jobs \|/m);
  }, { planted: true });
});

test('a digest from a sweep that hit a page cap says its coverage is partial', () => {
  withSweep(({ sweep, out }) => {
    const summary = sweep();
    assert.equal(summary.cappedBoards, 1);
    assert.match(readFileSync(join(out, `${summary.date}.md`), 'utf8'), /^> Partial coverage: 1 board hit the page cap/m);
  }, { capped: true });
});

const STRUCTURAL_LINE = /^> Partial coverage: 1 Workday board hit a fixed search limit; some postings were not scanned\.$/m;

test('a digest from a sweep a Workday search limit cut short says its coverage is partial', () => {
  withSweep(({ sweep, out }) => {
    const summary = sweep();
    const digest = readFileSync(join(out, `${summary.date}.md`), 'utf8');
    assert.match(digest, /^> 0 jobs \|/m);
    assert.match(digest, STRUCTURAL_LINE);
  }, { structural: 'always' });
});

test('a board cut short transiently, then by the search limit, is named once', () => {
  withSweep(({ sweep, out }) => {
    const summary = sweep();
    const digest = readFileSync(join(out, `${summary.date}.md`), 'utf8');
    assert.equal(digest.match(/^> Partial coverage:.*$/gm).length, 1, digest);
    assert.match(digest, /^> Partial coverage: 1 board was only partly read\.$/m);
  }, { structural: 'retry' });
});

test('a continued sweep still names the board a search limit cut short before the stop', () => {
  withSweep(({ sweep, out }) => {
    assert.equal(sweep().outageCheckpointWritten, true);
    const summary = sweep(['--resume'], { CO_TEST_ONLINE: '1' });
    assert.equal(summary.resumed, true);
    assert.match(readFileSync(join(out, `${summary.date}.md`), 'utf8'), STRUCTURAL_LINE);
  }, { boards: 120, fail: true, structural: 'first' });
});

test('a digest with matches says when part of the search is missing', () => {
  withSweep(({ sweep, out }) => {
    const summary = sweep(['--seeds', 'yc']);
    assert.equal(summary.postingsKept, 1);
    assert.equal(summary.incompleteSearch, true);
    assert.match(readFileSync(join(out, `${summary.date}.md`), 'utf8'), /^> Incomplete search:/m);
  }, { offers: 1 });
  withSweep(({ sweep, out }) => {
    const summary = sweep();
    assert.equal(summary.incompleteSearch, undefined);
    assert.doesNotMatch(readFileSync(join(out, `${summary.date}.md`), 'utf8'), /Incomplete search/);
  }, { offers: 1 });
});

test('a short --since window is not rounded away', () => {
  withSweep(({ sweep, out }) => {
    const summary = sweep(['--since', '0.001']);
    assert.match(readFileSync(join(out, `${summary.date}.md`), 'utf8'), /^> 0 jobs \| since 0\.001d \|/m);
  });
});

test('a continued sweep names the date window it searched', () => {
  withSweep(({ sweep, out, dir }) => {
    assert.equal(sweep().outageCheckpointWritten, true);
    const file = join(dir, 'data', 'cache', 'ats-full-checkpoint.json');
    const checkpoint = JSON.parse(readFileSync(file, 'utf8'));
    for (const days of [10, 3.5, 0.25]) {
      writeFileSync(file, JSON.stringify({ ...checkpoint, cutoffMs: Date.now() - days * 86_400_000 }));
      const summary = sweep(['--resume'], { CO_TEST_ONLINE: '1' });
      assert.equal(summary.resumed, true);
      const digest = join(out, `${summary.date}.md`);
      assert.ok(readFileSync(digest, 'utf8').includes(`> 0 jobs | since ${days}d |`), readFileSync(digest, 'utf8'));
      rmSync(digest);
    }
  }, { boards: 120, fail: true });
});

test('a sweep where every board failed writes no digest', () => {
  withSweep(({ sweep, out }) => {
    const summary = sweep([], {}, { status: 2, errorLine: 'Error: no board answered (1 tried), so nothing was read. --verbose lists the errors.' });
    assert.equal(summary.unreachableBoards, 1);
    assert.equal(summary.boardsRead, 0);
    assert.deepEqual(existsSync(out) ? readdirSync(out) : [], []);
  }, { fail: true });
});

test('a board read in part counts as read although it also counts as an error', () => {
  for (const retryFails of [false, true]) {
    withSweep(({ sweep, out }) => {
      const summary = sweep();
      assert.equal(summary.unreachableBoards, 1);
      assert.equal(summary.boardsRead, 1);
      assert.equal(summary.partlyReadBoards, 1);
      const digest = readFileSync(join(out, `${summary.date}.md`), 'utf8');
      assert.match(digest, /^> 1 jobs \|/m);
      assert.match(digest, /^> Partial coverage: 1 board was only partly read\.$/m);
    }, { offers: 1, truncated: true, retryFails });
  }
});

test('a board that fails after its fetch returned counts as read', () => {
  withSweep(({ sweep, out }) => {
    const summary = sweep();
    assert.equal(summary.unreachableBoards, 1);
    assert.equal(summary.boardsRead, 1);
    assert.equal(summary.partlyReadBoards, 1);
    assert.match(readFileSync(join(out, `${summary.date}.md`), 'utf8'), /^> Partial coverage: 1 board was only partly read\.$/m);
  }, { badRow: true });
});

test('a sweep that discards a stale checkpoint still names the --since window', () => {
  withSweep(({ sweep, out, dir }) => {
    assert.equal(sweep(['--since', '0.001']).outageCheckpointWritten, true);
    const list = join(dir, 'data', 'cache', 'ats-companies', 'greenhouse.json');
    writeFileSync(list, JSON.stringify([...JSON.parse(readFileSync(list, 'utf8')), 'fictional-employer-new']));
    const summary = sweep(['--since', '0.001', '--resume-if-compatible'], { CO_TEST_ONLINE: '1' });
    assert.equal(summary.resumed, false);
    assert.match(readFileSync(join(out, `${summary.date}.md`), 'utf8'), /^> 0 jobs \| since 0\.001d \|/m);
  }, { boards: 120, fail: true, slowClock: true });
});
