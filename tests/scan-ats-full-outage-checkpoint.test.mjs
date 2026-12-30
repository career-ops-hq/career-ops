// tests/scan-ats-full-outage-checkpoint.test.mjs — a sweep stopped by the
// resolver circuit breaker must LEAVE its checkpoint on disk, and leave it
// pointing at where the sweep actually stopped (#2283).
//
// The end of main() deletes the checkpoint unconditionally ("sweep completed —
// the checkpoint's job is done"), and the outage `break` falls straight into
// that exit path, so the stop deliberately designed to be resumable destroyed
// the only file `--resume` reads.
//
// Driven end-to-end in a child process rather than against an exported helper:
// the bug is not in any single function but in the interaction between the
// breaker, the checkpoint writer, and the exit path, and only a whole run
// exercises all three. The child runs against a sandbox data root — pointed at
// by CAREER_OPS_ROOT, since scan-ats-full.mjs's paths follow the data root
// rather than the cwd (#3510) — with a stubbed `dns.lookup`, so no network is
// involved and the resolver's behaviour is exact:
//
//   EAI_AGAIN  — a resolver-level failure; trips the breaker  → checkpoint kept
//   ENOTFOUND  — NXDOMAIN, an ordinary dead board; no outage  → checkpoint deleted
//
// The ENOTFOUND arm is load-bearing. Without it a fix that simply never
// deleted the checkpoint would pass, and every clean sweep would leave a stale
// file behind that makes the next run warn and demand --resume.
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { pass, fail, run, formatRunFailure, lastRunFailure, NODE, ROOT } from './helpers.mjs';

console.log('\nscan-ats-full — a resolver-outage stop keeps its checkpoint (#2283)');

// Comfortably above RESOLVER_FAILURE_LIMIT (50) so the breaker trips with
// companies still unscanned, and comfortably below CHECKPOINT_EVERY (500) so
// the periodic checkpoint writer never fires. Any checkpoint on disk at the
// end of the outage arm therefore came from the outage path itself.
const COMPANIES = 120;
const CHECKPOINT_REL = join('data', 'cache', 'ats-full-checkpoint.json');

/**
 * Build a sandbox cwd holding everything a greenhouse-only sweep reads, plus
 * the launcher that stubs DNS before scan-ats-full.mjs loads.
 *
 * @returns {string} Sandbox directory.
 */
function makeSandbox() {
  // Laid out exactly like a real data root — portals.yml at the top,
  // data/cache/ beneath it — because that is what it is handed to the child as.
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-outage-'));
  // Minimal portals.yml: main() exits early without one. The filters never
  // matter here — no board is reachable, so no posting reaches them.
  writeFileSync(join(dir, 'portals.yml'), 'title_filter:\n  positive:\n    - director\n', 'utf-8');

  // A fresh dataset cache means loadCompanyList() returns these slugs instead
  // of downloading the real 8k-company directory.
  mkdirSync(join(dir, 'data', 'cache', 'ats-companies'), { recursive: true });
  writeFileSync(
    join(dir, 'data', 'cache', 'ats-companies', 'greenhouse.json'),
    JSON.stringify(Array.from({ length: COMPANIES }, (_, i) => `sandbox-co-${i}`)),
    'utf-8',
  );

  // Launcher: patch dns.lookup, then import the scanner. providers/_dns-cache.mjs
  // captures the real lookup at ITS import time and net.connect reads
  // dns.lookup at call time, so patching first makes the stub the resolver for
  // the whole run. Overwriting argv[1] is what makes scan-ats-full.mjs's
  // "invoked directly?" guard fire under an importing parent — preferred over
  // a --import preload so the test runs on any Node the project supports.
  const scanUrl = pathToFileURL(join(ROOT, 'scan-ats-full.mjs')).href;
  //
  // Every lookup fails, so every board spends the provider's retry backoff
  // (providers/_http.mjs RETRY_DEFAULTS: two waits of about 0.5 s and 1 s)
  // before it counts as failed. The checks below are about the breaker and the
  // checkpoint, not about how long a retry waits, so the launcher runs those
  // short waits at once. Longer timers (the board watchdog, the exit
  // backstop) keep their real delay.
  writeFileSync(join(dir, 'launch.mjs'), `
const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...args) => realSetTimeout(fn, ms < 2000 ? 0 : ms, ...args);
import dns from 'node:dns';
const code = process.env.STUB_DNS_CODE;
dns.lookup = (hostname, options, callback) => {
  const cb = typeof options === 'function' ? options : callback;
  const err = new Error('getaddrinfo ' + code + ' ' + hostname);
  err.code = code;
  err.syscall = 'getaddrinfo';
  err.hostname = hostname;
  process.nextTick(cb, err);
};
process.argv[1] = ${JSON.stringify(join(ROOT, 'scan-ats-full.mjs'))};
await import(${JSON.stringify(scanUrl)});
`, 'utf-8');
  return dir;
}

/**
 * Run one sandboxed sweep to completion.
 *
 * @param {string} dir - Sandbox directory.
 * @param {string} dnsCode - Error code every dns.lookup call fails with.
 * @param {string[]} [extraArgs=[]] - Additional scanner flags.
 * @returns {string|null} Trimmed stdout, or null when the child did not finish.
 */
function sweep(dir, dnsCode, extraArgs = []) {
  const out = run(NODE, [join(dir, 'launch.mjs'), '--ats', 'greenhouse', '--json', ...extraArgs], {
    cwd: dir,
    // Pacing would only add wall-clock time to a run whose every lookup fails.
    // CAREER_OPS_ROOT is what actually isolates this sweep: cwd stays pinned too,
    // so a path that quietly went back to following the shell would still be
    // caught by tests/scan-data-paths-under-data-root.test.mjs rather than
    // silently reading this fixture through the other route.
    env: {
      ...process.env,
      CAREER_OPS_ROOT: dir,
      CAREER_OPS_DATA_DIR: '',
      STUB_DNS_CODE: dnsCode,
      CAREER_OPS_DNS_LOOKUPS_PER_MIN: '0', CAREER_OPS_HOST_PACING: '0',
    },
    timeout: 120_000,
  });
  if (out !== null) return out;
  // Exit 2 is a sweep that got no answer from any board, whether it ran to its
  // end or the breaker stopped it. Its result is on stdout all the same.
  const failure = lastRunFailure();
  return failure?.status === 2 ? failure.stdout.trim() : null;
}

/** Whether the last sweep exited 2 with the reason for the stop last on stderr. */
function stoppedWithNothingRead() {
  const failure = lastRunFailure();
  return failure?.status === 2
    && /^Error: no board answered \(\d+ tried\) before DNS failures stopped the sweep, so nothing was read\./.test(failure.stderr.trim().split('\n').at(-1));
}

// --- a resolver outage leaves a resumable checkpoint, and --resume uses it ---
{
  const dir = makeSandbox();
  try {
    // A history-derived Greenhouse board is present, but the directory sweep's
    // resolver breaker must stop the run before this second network phase.
    mkdirSync(join(dir, 'data'), { recursive: true });
    writeFileSync(
      join(dir, 'data', 'scan-history.tsv'),
      'url\tfirst_seen\tportal\ttitle\tcompany\tstatus\tlocation\n'
        + 'https://job-boards.greenhouse.io/history-co/jobs/1\t2026-09-01\tgreenhouse\tEngineer\tHistory Co\tadded\tRemote\n',
      'utf-8',
    );
    const out = sweep(dir, 'EAI_AGAIN');
    const cpPath = join(dir, CHECKPOINT_REL);
    let resumeAt = null;
    // No board answered before the stop, so cron must not see a clean run.
    if (stoppedWithNothingRead()) pass('an outage stop before any board answered exits 2, with the reason last on stderr');
    else fail(`an outage stop before any board answered did not exit 2 with its reason${formatRunFailure()}`);
    if (out === null) {
      fail(`outage sweep did not complete${formatRunFailure()}`);
    } else if (!existsSync(cpPath)) {
      fail('a resolver-outage stop deleted its own checkpoint — --resume has nothing to read');
    } else {
      const cp = JSON.parse(readFileSync(cpPath, 'utf-8'));
      // The source must NOT be marked complete, or --resume skips the rest of it.
      const incomplete = !(cp.completedSources || []).includes('greenhouse');
      // resumeAt is parallelEach's lowest unfinished index: everything below it
      // is done, so a resumed run neither skips nor redoes completed boards.
      const at = cp.current?.resumeAt;
      const usable = cp.current?.name === 'greenhouse'
        && Number.isInteger(at) && at > 0 && at < COMPANIES;
      if (incomplete && usable) {
        resumeAt = at;
        pass(`outage checkpoint survives and resumes at ${at}/${COMPANIES} with greenhouse still open`);
      } else {
        fail(`outage checkpoint unusable: incomplete=${incomplete} current=${JSON.stringify(cp.current)}`);
      }
      // Control for the --shuffle arm below: an unshuffled sweep writes no shuffle field.
      if (!Object.hasOwn(cp, 'shuffle')) pass('an unshuffled sweep writes no shuffle field to its checkpoint');
      else fail(`unshuffled checkpoint carries shuffle=${JSON.stringify(cp.shuffle)}`);

      // The interrupted run's own report must agree with what it checkpointed.
      // greenhouse starts at offset 0 here, so every board below resumeAt was
      // attempted and none above it was: the count it reports, the count it
      // stored, and the resume point are all the same number. A counter left at
      // the full slice shows up as companiesScanned > resumeAt — unattempted
      // boards reported as scanned, and double-counted again on resume.
      const result = JSON.parse(out);
      const stored = cp.counters?.totalCompaniesScanned;
      if (result.companiesScanned === at && stored === at) {
        pass(`interrupted run counts only what it attempted (${result.companiesScanned} = checkpoint ${stored} = resumeAt ${at})`);
      } else {
        fail(`interrupted counters disagree: companiesScanned=${result.companiesScanned} checkpoint=${stored} resumeAt=${at}`);
      }

      // A caller that reads only the JSON (the web UI does) must be able to
      // tell a resumable stop from a finished sweep without stat'ing the
      // checkpoint file itself.
      if (result.stoppedByOutage === true && result.outageCheckpointWritten === true) {
        pass('--json reports the run as stopped by the resolver breaker, with a checkpoint written');
      } else {
        fail(`--json hides the outage stop: stoppedByOutage=${result.stoppedByOutage} outageCheckpointWritten=${result.outageCheckpointWritten}`);
      }
    }

    // The point of keeping the file: --resume finishes the source, and the
    // company count comes out at COMPANIES rather than COMPANIES + resumeAt.
    // A checkpoint that stored the full slice instead of the attempted part
    // would double-count the portion the first run completed.
    if (resumeAt !== null) {
      // This second run tests checkpoint accounting, not history seeding. The
      // history fixture above exists only to prove the outage-stopped run never
      // starts that network phase; remove it before the clean resume.
      rmSync(join(dir, 'data', 'scan-history.tsv'), { force: true });
      const resumed = sweep(dir, 'ENOTFOUND', ['--resume']);
      if (resumed === null) {
        fail(`--resume after an outage stop failed${formatRunFailure()}`);
      } else {
        const { companiesScanned, resumed: wasResumed } = JSON.parse(resumed);
        if (!wasResumed || companiesScanned !== COMPANIES) {
          fail(`resumed run miscounted: resumed=${wasResumed} companiesScanned=${companiesScanned}, expected ${COMPANIES}`);
        } else if (existsSync(cpPath)) {
          // The clean-sweep case below never reads a checkpoint, so it cannot
          // catch a cleanup that only fails on the --resume path.
          fail('a completed resumed sweep left its checkpoint behind');
        } else {
          pass(`--resume continues the stopped source (${companiesScanned} scanned across both runs, no double count)`);
        }
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// --- a resumed run that the same outage stops again exits 2 again ---
// Under a scheduler every run after the first resumes. The boards the first run
// counted must not make the second, which also read nothing, look like success.
{
  const dir = makeSandbox();
  try {
    const first = sweep(dir, 'EAI_AGAIN');
    const again = first === null ? null : sweep(dir, 'EAI_AGAIN', ['--resume']);
    const exitedTwo = stoppedWithNothingRead();
    const result = again === null ? null : JSON.parse(again);
    if (result?.resumed === true && result.stoppedByOutage === true && exitedTwo
      && result.companiesScanned > JSON.parse(first).companiesScanned && existsSync(join(dir, CHECKPOINT_REL))) {
      pass(`a resumed run stopped by the same outage exits 2 and keeps its checkpoint (${result.companiesScanned} scanned)`);
    } else {
      fail(`a resumed outage stop looked like success: ${again === null ? 'no result' : `resumed=${result.resumed} stoppedByOutage=${result.stoppedByOutage} exit2=${exitedTwo}`}${formatRunFailure()}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// --- a filter edited since the checkpoint refuses --resume, by name ---
// The boards swept before the stop were filtered under the old portals.yml, so
// finishing the sweep under a new one would mix two configurations in one run.
{
  const dir = makeSandbox();
  try {
    const out = sweep(dir, 'EAI_AGAIN');
    const cpPath = join(dir, CHECKPOINT_REL);
    if (out === null || !existsSync(cpPath)) {
      fail(`filter-change arm has no outage checkpoint to resume${formatRunFailure()}`);
    } else {
      const before = readFileSync(cpPath, 'utf-8');
      writeFileSync(join(dir, 'portals.yml'), 'title_filter:\n  positive:\n    - director\n    - head of\n', 'utf-8');
      const resumed = sweep(dir, 'ENOTFOUND', ['--resume']);
      const failure = lastRunFailure();
      if (resumed !== null) {
        fail('--resume ran under a title_filter edited since the checkpoint');
      } else if (failure?.status !== 1 || !/portals\.yml title_filter changed since the checkpoint/.test(failure.stderr)) {
        fail(`filter-change refusal unclear: status=${failure?.status} stderr=${failure?.stderr?.slice(0, 300)}`);
      } else if (readFileSync(cpPath, 'utf-8') !== before) {
        fail('a refused --resume rewrote the checkpoint');
      } else {
        pass('--resume refuses a title_filter edited since the checkpoint, names it, and keeps the checkpoint');
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// --- a sweep that merely hit dead boards still cleans up after itself ---
{
  const dir = makeSandbox();
  try {
    const out = sweep(dir, 'ENOTFOUND');
    const cpPath = join(dir, CHECKPOINT_REL);
    const parsed = out === null ? null : JSON.parse(out);
    if (out === null) {
      fail(`clean sweep did not complete${formatRunFailure()}`);
    } else if (existsSync(cpPath)) {
      fail('a completed sweep left its checkpoint behind — the next run will demand --resume');
    } else if (parsed.stoppedByOutage !== false || parsed.outageCheckpointWritten !== false) {
      fail(`a completed sweep reported stoppedByOutage=${parsed.stoppedByOutage} outageCheckpointWritten=${parsed.outageCheckpointWritten}`);
    } else {
      pass('a completed sweep still deletes its checkpoint and reports no outage stop');
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// --- retired boards are reported separately, not as scanned companies ---
{
  const dir = makeSandbox();
  try {
    writeFileSync(
      join(dir, 'data', 'dead-boards.tsv'),
      `ats\tboard\tmisses\tlast_checked\ngreenhouse\thttps://job-boards.greenhouse.io/sandbox-co-0\t3\t${new Date().toISOString()}\n`,
      'utf-8',
    );
    const out = sweep(dir, 'ENOTFOUND');
    if (out === null) {
      fail(`retired-board count sweep did not complete${formatRunFailure()}`);
    } else {
      const result = JSON.parse(out);
      if (result.companiesScanned === COMPANIES - 1 && result.retiredBoardsSkipped === 1) {
        pass(`retired boards are excluded from companiesScanned (${result.companiesScanned}) and reported separately`);
      } else {
        fail(`retired-board counts are wrong: companiesScanned=${result.companiesScanned}, retiredBoardsSkipped=${result.retiredBoardsSkipped}`);
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// --- dead-board cache failures do not discard the sweep ---
{
  const dir = makeSandbox();
  try {
    // Force saveDeadBoards() to fail at its temporary-file write. The scanner
    // should keep its matches and summary even when this optional cache cannot
    // be persisted.
    mkdirSync(join(dir, 'data', 'dead-boards.tsv.tmp'));
    const out = sweep(dir, 'ENOTFOUND');
    if (out === null) {
      fail(`dead-board cache failure aborted the sweep${formatRunFailure()}`);
    } else if (
      JSON.parse(out).companiesScanned === COMPANIES
      && !existsSync(join(dir, 'data', 'dead-boards.tsv'))
    ) {
      pass('dead-board cache failure is best-effort and does not abort the sweep');
    } else {
      fail(`dead-board cache failure changed the scan count: ${JSON.parse(out).companiesScanned}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// --- an interrupted --shuffle sweep is not resumed without --shuffle (#8723) ---
// --limit below the list size is what makes sampleCompanies shuffle. The old
// refusal told users to rerun with the original flags, but dropping --shuffle
// made it go away and resumed at the saved offset of a different, unshuffled
// list, skipping some boards and scanning others twice.
{
  const dir = makeSandbox();
  try {
    const out = sweep(dir, 'EAI_AGAIN', ['--limit', '100', '--shuffle']);
    const cpPath = join(dir, CHECKPOINT_REL);
    if (out === null || !existsSync(cpPath)) {
      fail(`shuffle arm has no outage checkpoint to resume${formatRunFailure()}`);
    } else {
      const cp = JSON.parse(readFileSync(cpPath, 'utf-8'));
      if (cp.shuffle === true) pass('a --shuffle sweep records shuffle in its checkpoint');
      else fail(`shuffled sweep's checkpoint has shuffle=${JSON.stringify(cp.shuffle)}`);

      const resumed = sweep(dir, 'ENOTFOUND', ['--limit', '100', '--resume']);
      const failure = lastRunFailure();
      if (resumed !== null) {
        fail('--resume without --shuffle continued a shuffled sweep');
      } else if (failure?.status !== 1
        || !/written by a --shuffle sweep, which cannot be resumed/.test(failure.stderr)
        || /rerun with the original flags/.test(failure.stderr)) {
        fail(`shuffle refusal unclear: status=${failure?.status} stderr=${failure?.stderr?.slice(0, 300)}`);
      } else {
        pass('--resume refuses a checkpoint written by a --shuffle sweep, without advising a rerun');
      }

      const fresh = sweep(dir, 'ENOTFOUND', ['--limit', '100', '--resume-if-compatible']);
      if (fresh === null) {
        fail(`--resume-if-compatible failed on a shuffled checkpoint${formatRunFailure()}`);
      } else {
        const { resumed: wasResumed, companiesScanned } = JSON.parse(fresh);
        if (wasResumed === false && companiesScanned === 100) {
          pass('--resume-if-compatible starts a fresh sweep instead of resuming a shuffled one');
        } else {
          fail(`shuffled checkpoint was resumed: resumed=${wasResumed} companiesScanned=${companiesScanned}`);
        }
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
