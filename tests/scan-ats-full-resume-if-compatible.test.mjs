// A scheduled full sweep passes --resume-if-compatible when a checkpoint file
// is present. --resume refuses a different --ats list or a changed portals.yml
// and exits 1, which would repeat on every later run. The scheduled flag warns
// and starts a fresh sweep instead.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parsedScanHistory } from '../lib/scan-history-columns.mjs';
import { pass, fail, rmSync, ROOT, NODE } from './helpers.mjs';

function childEnv(dir) {
  return {
    ...process.env,
    CAREER_OPS_ROOT: dir,
    CAREER_OPS_DATA_DIR: '',
    CAREER_OPS_PROFILE: '',
    CAREER_OPS_PORTALS: '',
    CAREER_OPS_PIPELINE: '',
    CAREER_OPS_SCAN_HISTORY: '',
    CAREER_OPS_TRACKER: '',
    CAREER_OPS_DNS_LOOKUPS_PER_MIN: '0',
  };
}

function prepare(dir, companies = ['sandbox-co-0']) {
  writeFileSync(join(dir, 'portals.yml'), 'title_filter:\n  positive:\n    - director\n', 'utf-8');
  mkdirSync(join(dir, 'data', 'cache', 'ats-companies'), { recursive: true });
  writeFileSync(join(dir, 'data', 'cache', 'ats-companies', 'greenhouse.json'), JSON.stringify(companies), 'utf-8');
  writeFileSync(join(dir, 'data', 'pipeline.md'), '# Pipeline\n\n## Pendientes\n', 'utf-8');
  const fetched = join(dir, 'fetched.txt');
  const sinceFile = join(dir, 'since.txt');
  writeFileSync(fetched, '', 'utf-8');
  writeFileSync(sinceFile, '', 'utf-8');
  const preload = join(dir, 'preload.mjs');
  writeFileSync(preload, `
import { appendFileSync } from 'node:fs';
import provider from ${JSON.stringify(pathToFileURL(join(ROOT, 'providers', 'greenhouse.mjs')).href)};
provider.fetchListing = undefined;
provider.fetch = async (entry, ctx) => {
  appendFileSync(${JSON.stringify(fetched)}, entry.name + '\\n');
  appendFileSync(${JSON.stringify(sinceFile)}, String(ctx?.sinceMs ?? '') + '\\n');
  return [];
};
globalThis.fetch = async () => { throw new Error('Unexpected network request'); };
`, 'utf-8');
  return { preload, fetched, sinceFile };
}

function writeCheckpoint(dir, body) {
  writeFileSync(join(dir, 'data', 'cache', 'ats-full-checkpoint.json'), JSON.stringify(body), 'utf-8');
}

function run(dir, preload, args, limit = 1, env = childEnv(dir)) {
  return spawnSync(NODE, [
    '--import', pathToFileURL(preload).href,
    join(ROOT, 'scan-ats-full.mjs'),
    '--ats', 'greenhouse', '--limit', String(limit), '--since', '7', '--json',
    ...args,
  ], { cwd: dir, encoding: 'utf-8', timeout: 30_000, env });
}

const baseCheckpoint = {
  version: 1,
  limit: 1,
  includeUndated: false,
  current: { name: 'greenhouse', resumeAt: 0, datasetLen: 1 },
};

function assertFresh(label, checkpoint, flag) {
  const dir = mkdtempSync(join(tmpdir(), 'ats-full-soft-resume-'));
  try {
    const { preload, fetched } = prepare(dir);
    writeCheckpoint(dir, checkpoint);
    const result = run(dir, preload, [flag]);
    const names = readFileSync(fetched, 'utf-8').split('\n').filter(Boolean);
    const warned = /Starting a fresh sweep/.test(result.stderr || '');
    const refused = /Error: checkpoint was written with different settings|changed since the checkpoint/.test(result.stderr || '');
    if (result.status === 0 && warned && !refused && names.includes('sandbox-co-0')) {
      pass(label);
    } else {
      fail(`${label}: status=${result.status} warned=${warned} refused=${refused} fetched=${names.join(',')}\n${(result.stderr || '').slice(-700)}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

assertFresh(
  '--resume-if-compatible starts fresh when the checkpoint lists a different ATS',
  { ...baseCheckpoint, ats: ['lever'], current: { name: 'lever', resumeAt: 0, datasetLen: 1 } },
  '--resume-if-compatible',
);

assertFresh(
  '--resume-if-compatible starts fresh when portals.yml filters changed',
  { ...baseCheckpoint, ats: ['greenhouse'], filters: { title_filter: 'stale-fingerprint' } },
  '--resume-if-compatible',
);

assertFresh(
  '--resume-if-compatible starts fresh when the company list changed',
  {
    ...baseCheckpoint,
    ats: ['greenhouse'],
    current: { name: 'greenhouse', resumeAt: 0, datasetLen: 2, datasetHash: '0123456789abcdef' },
  },
  '--resume-if-compatible',
);

const matchDir = mkdtempSync(join(tmpdir(), 'ats-full-soft-match-'));
try {
  const { preload, fetched } = prepare(matchDir);
  writeCheckpoint(matchDir, {
    ...baseCheckpoint,
    ats: ['greenhouse'],
    current: { name: 'greenhouse', resumeAt: 1, datasetLen: 1 },
  });
  const matched = run(matchDir, preload, ['--resume-if-compatible']);
  const names = readFileSync(fetched, 'utf-8').split('\n').filter(Boolean);
  const resumed = /resuming at 1/.test(matched.stderr || '');
  const fresh = /Starting a fresh sweep/.test(matched.stderr || '');
  if (matched.status === 0 && resumed && !fresh && names.length === 0) {
    pass('--resume-if-compatible continues a checkpoint that matches this run');
  } else {
    fail(`matching checkpoint was not resumed: status=${matched.status} resumed=${resumed} fresh=${fresh} fetched=${names.join(',')}\n${(matched.stderr || '').slice(-700)}`);
  }
} finally {
  rmSync(matchDir, { recursive: true, force: true });
}

const datasetStrictDir = mkdtempSync(join(tmpdir(), 'ats-full-strict-dataset-'));
try {
  const { preload } = prepare(datasetStrictDir);
  writeCheckpoint(datasetStrictDir, {
    ...baseCheckpoint,
    ats: ['greenhouse'],
    current: { name: 'greenhouse', resumeAt: 0, datasetLen: 2, datasetHash: '0123456789abcdef' },
  });
  const refused = run(datasetStrictDir, preload, ['--resume']);
  if (refused.status === 1 && /company dataset changed since the checkpoint/.test(refused.stderr || '')) {
    pass('--resume still refuses a changed company list and exits 1');
  } else {
    fail(`--resume did not refuse a changed company list: status=${refused.status}\n${(refused.stderr || '').slice(-500)}`);
  }
} finally {
  rmSync(datasetStrictDir, { recursive: true, force: true });
}

const strictDir = mkdtempSync(join(tmpdir(), 'ats-full-strict-resume-'));
try {
  const { preload } = prepare(strictDir);
  writeCheckpoint(strictDir, { ...baseCheckpoint, ats: ['lever'], current: { name: 'lever', resumeAt: 0, datasetLen: 1 } });
  const refused = run(strictDir, preload, ['--resume']);
  if (refused.status === 1 && /different settings/.test(refused.stderr || '')) {
    pass('--resume still refuses a different ATS and exits 1');
  } else {
    fail(`--resume did not refuse: status=${refused.status}\n${(refused.stderr || '').slice(-500)}`);
  }
} finally {
  rmSync(strictDir, { recursive: true, force: true });
}

// A discarded checkpoint must not keep its own date window. --since 1 wrote
// cutoffMs one day back. This run asks for 7. Leaving that cutoff in place
// drops postings from three days ago.
const cutoffDir = mkdtempSync(join(tmpdir(), 'ats-full-cutoff-reset-'));
try {
  const { preload, fetched, sinceFile } = prepare(cutoffDir);
  const staleCutoff = Date.now() - 86_400_000;
  writeCheckpoint(cutoffDir, {
    ...baseCheckpoint,
    ats: ['greenhouse'],
    cutoffMs: staleCutoff,
    current: { name: 'greenhouse', resumeAt: 0, datasetLen: 2, datasetHash: '0123456789abcdef' },
  });
  const started = Date.now();
  const result = run(cutoffDir, preload, ['--resume-if-compatible']);
  const names = readFileSync(fetched, 'utf-8').split('\n').filter(Boolean);
  const sinceMs = Number(readFileSync(sinceFile, 'utf-8').split('\n').find(Boolean));
  const ageDays = (started - sinceMs) / 86_400_000;
  const companyList = /greenhouse company list/.test(result.stderr || '');
  const warned = /Starting a fresh sweep/.test(result.stderr || '');
  if (result.status === 0 && companyList && warned && names.includes('sandbox-co-0') && ageDays >= 6 && ageDays <= 8) {
    pass('--resume-if-compatible resets the date window when the company list discards the checkpoint');
  } else {
    fail(`discarded checkpoint kept a stale cutoff: status=${result.status} companyList=${companyList} warned=${warned} fetched=${names.join(',')} ageDays=${ageDays}\n${(result.stderr || '').slice(-700)}`);
  }
} finally {
  rmSync(cutoffDir, { recursive: true, force: true });
}

// A failed download with no cache is an empty list. That must not read as a
// changed dataset: the fresh sweep would finish nothing and delete the
// checkpoint, including offers the interrupted run had not saved yet.
function unavailableList(flag) {
  const dir = mkdtempSync(join(tmpdir(), 'ats-full-list-missing-'));
  try {
    const { preload, fetched } = prepare(dir);
    unlinkSync(join(dir, 'data', 'cache', 'ats-companies', 'greenhouse.json'));
    const offer = 'https://example.test/role';
    writeCheckpoint(dir, {
      ...baseCheckpoint,
      ats: ['greenhouse'],
      offers: [{ url: offer, title: 'Director', company: 'Acme', source: 'greenhouse-full' }],
      current: { name: 'greenhouse', resumeAt: 0, datasetLen: 1, datasetHash: '0123456789abcdef' },
    });
    const result = run(dir, preload, [flag]);
    const kept = JSON.parse(readFileSync(join(dir, 'data', 'cache', 'ats-full-checkpoint.json'), 'utf-8'));
    const names = readFileSync(fetched, 'utf-8').split('\n').filter(Boolean);
    const unavailable = /company list unavailable/.test(result.stderr || '');
    const discarded = /Starting a fresh sweep|company dataset changed/.test(result.stderr || '');
    if (result.status === 1 && unavailable && !discarded && kept?.offers?.[0]?.url === offer && names.length === 0) {
      pass(`${flag} keeps the checkpoint when the company list cannot be read`);
    } else {
      fail(`${flag} did not keep an unreadable company list: status=${result.status} unavailable=${unavailable} discarded=${discarded} fetched=${names.join(',')}\n${(result.stderr || '').slice(-700)}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

unavailableList('--resume-if-compatible');
unavailableList('--resume');

// A shuffled sweep's saved offset indexes a different list on a plain resume.
// Let the CLI write the real checkpoint after one board, without network or OS signals.
const shuffleDir = mkdtempSync(join(tmpdir(), 'ats-full-shuffled-stop-'));
try {
  const { preload, fetched } = prepare(shuffleDir, ['sandbox-co-0', 'sandbox-co-1', 'sandbox-co-2']);
  appendFileSync(preload, `
if (process.argv.includes('--shuffle')) {
  let started = 0;
  const fetchBoard = provider.fetch;
  provider.fetch = async (...args) => {
    if (++started === 1) return fetchBoard(...args);
    setImmediate(() => process.emit('SIGTERM'));
    return new Promise(() => {});
  };
}
`);
  const stopped = run(shuffleDir, preload, ['--shuffle'], 2);
  const checkpoint = JSON.parse(readFileSync(join(shuffleDir, 'data', 'cache', 'ats-full-checkpoint.json'), 'utf8'));
  if (stopped.status !== 0 || !JSON.parse(stopped.stdout).stoppedEarly || checkpoint.current.resumeAt !== 1) {
    fail(`shuffled sweep did not stop with a checkpoint: ${stopped.stdout} ${stopped.stderr}`);
  }
  writeFileSync(fetched, '');
  const strict = run(shuffleDir, preload, ['--resume'], 2);
  const reason = /--shuffle/.test(strict.stderr) && !/rerun with the original flags/.test(strict.stderr);
  if (strict.status === 1 && reason && readFileSync(fetched, 'utf8') === '') {
    pass('--resume rejects an interrupted shuffled sweep before fetching any boards');
  } else {
    fail(`--resume after --shuffle: status=${strict.status}\n${strict.stderr}`);
  }
  writeCheckpoint(shuffleDir, checkpoint);
  writeFileSync(fetched, '');
  const soft = run(shuffleDir, preload, ['--resume-if-compatible'], 2);
  const boards = readFileSync(fetched, 'utf8').trim().split('\n').sort();
  if (soft.status === 0 && /Starting a fresh sweep/.test(soft.stderr) && boards.join(',') === 'sandbox-co-0,sandbox-co-1') {
    pass('--resume-if-compatible starts the ordered sweep from its first board after --shuffle');
  } else {
    fail(`--resume-if-compatible after --shuffle: status=${soft.status} boards=${boards}\n${soft.stderr}`);
  }
} finally {
  rmSync(shuffleDir, { recursive: true, force: true });
}

// A crash after a periodic checkpoint can leave matches off both ledgers even
// when liveness was disabled. The fresh board list returns no offers.
const crashDir = mkdtempSync(join(tmpdir(), 'ats-full-shuffled-crash-'));
try {
  const { preload } = prepare(crashDir, ['sandbox-co-0', 'sandbox-co-1']);
  const url = 'https://example.test/jobs/checkpoint-only';
  const checkpoint = {
    ...baseCheckpoint, ats: ['greenhouse'], shuffle: true, liveness: false,
    offers: [{ url, company: 'Acme', title: 'Director', source: 'greenhouse-full' }],
  };
  const pipeline = join(crashDir, 'data', 'pipeline.md');
  const history = join(crashDir, 'data', 'scan-history.tsv');
  writeCheckpoint(crashDir, checkpoint);
  const recovered = run(crashDir, preload, ['--resume-if-compatible']);
  assert.equal(recovered.status, 0, recovered.stderr);
  const result = JSON.parse(recovered.stdout);
  assert.equal(result.postingsKept, 1);
  assert.equal(result.saved, true);
  assert.deepEqual(result.offers.map(o => o.url), [url]);
  const savedPipeline = readFileSync(pipeline, 'utf8');
  const savedHistory = readFileSync(history, 'utf8');
  assert.ok(savedPipeline.split('\n').some(line => line.split(' | ')[0] === '- [ ] ' + url));
  assert.deepEqual(parsedScanHistory(savedHistory).map(row => row.url), [url]);

  // Simulate another crash before the old checkpoint was replaced.
  writeCheckpoint(crashDir, checkpoint);
  const retry = run(crashDir, preload, ['--resume-if-compatible']);
  assert.equal(retry.status, 0, retry.stderr);
  const retried = JSON.parse(retry.stdout);
  assert.equal(retried.postingsKept, 0);
  assert.equal(retried.saved, false);
  assert.deepEqual(retried.offers, []);
  assert.equal(readFileSync(pipeline, 'utf8'), savedPipeline);
  assert.equal(readFileSync(history, 'utf8'), savedHistory);
  pass('a fresh sweep saves and reports a checkpoint-only match without liveness exactly once');

  // The original sweep may have died between its pipeline and history writes,
  // before any recovery attempt had a chance to record decisions.
  unlinkSync(history);
  writeCheckpoint(crashDir, checkpoint);
  const repaired = run(crashDir, preload, ['--resume-if-compatible']);
  assert.equal(repaired.status, 0, repaired.stderr);
  const repairReport = JSON.parse(repaired.stdout);
  assert.equal(repairReport.postingsKept, 0);
  assert.deepEqual(repairReport.offers, []);
  assert.equal(readFileSync(pipeline, 'utf8'), savedPipeline);
  assert.deepEqual(parsedScanHistory(readFileSync(history, 'utf8')).map(row => row.url), [url]);
  pass('a shuffled checkpoint repairs the missing history of an already saved match');

  // Stop a new --liveness sweep after it recovers another match, then finds
  // one that still needs verifying. Only the latter belongs in its checkpoint.
  const recoveredUrl = 'https://example.test/jobs/recovered-before-stop';
  const pendingUrl = 'https://example.test/jobs/awaiting-check';
  writeCheckpoint(crashDir, { ...checkpoint, offers: [{ ...checkpoint.offers[0], url: recoveredUrl }] });
  appendFileSync(preload, `
let started = 0;
provider.fetch = async () => {
  if (++started === 1) return [{ title: 'Director', company: 'Acme', url: ${JSON.stringify(pendingUrl)}, postedAt: Date.now() }];
  setImmediate(() => process.emit('SIGTERM'));
  return new Promise(() => {});
};
`);
  const stopped = run(crashDir, preload, ['--resume-if-compatible', '--liveness'], 2);
  assert.equal(stopped.status, 0, stopped.stderr);
  const partial = JSON.parse(stopped.stdout);
  assert.equal(partial.stoppedEarly, true);
  assert.equal(partial.saved, true);
  assert.equal(partial.postingsKept, 1);
  assert.deepEqual(partial.offers.map(o => o.url), [recoveredUrl]);
  const stoppedCheckpoint = JSON.parse(readFileSync(join(crashDir, 'data', 'cache', 'ats-full-checkpoint.json'), 'utf8'));
  assert.deepEqual(stoppedCheckpoint.offers.map(o => o.url), [pendingUrl]);
  pass('a stopped liveness sweep reports its saved recovery and checkpoints the unverified match');
} catch (err) {
  fail(`recovering a shuffled checkpoint without liveness: ${err.message}`);
} finally {
  rmSync(crashDir, { recursive: true, force: true });
}

// A stopped --liveness scan keeps its unverified matches only in its checkpoint.
// The active posting disappears from the boards. The expired one reappears
// in a new sweep that did not ask for liveness on its own matches.
function recoverHeldMatch(retryFlags, verdict, failHistory = false) {
  const dir = mkdtempSync(join(tmpdir(), 'ats-full-shuffled-held-'));
  const url = 'https://example.test/jobs/held';
  const urls = failHistory ? [url, 'https://example.test/jobs/second'] : [url];
  try {
    const { preload, fetched } = prepare(dir, ['sandbox-co-0', 'sandbox-co-1', 'sandbox-co-2']);
    const mode = join(dir, 'mode');
    writeFileSync(mode, 'interrupt');
    appendFileSync(preload, `
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
register('./liveness-hooks.mjs', import.meta.url);
const mode = readFileSync('mode', 'utf8');
const held = ${JSON.stringify(urls)}.map((url, i) => ({
  title: 'Director ' + i, company: 'Acme', postedAt: Date.now(), url,
}));
if (mode === 'interrupt') {
  let started = 0;
  provider.fetch = async () => {
    if (++started === 1) return held;
    setImmediate(() => process.emit('SIGTERM'));
    return new Promise(() => {});
  };
} else if (mode === 'expired') {
  const fetchBoard = provider.fetch;
  provider.fetch = async (...args) => { await fetchBoard(...args); return held; };
}
`);
    writeFileSync(join(dir, 'liveness-hooks.mjs'), `
export function resolve(specifier, context, nextResolve) {
  if (context.parentURL?.endsWith('/scan-ats-full.mjs')
      && ['./liveness-browser.mjs', './lib/hardened-chromium.mjs'].includes(specifier)) {
    return { url: new URL('./liveness-stub.mjs', import.meta.url).href, shortCircuit: true };
  }
  return nextResolve(specifier, context);
}
`);
    writeFileSync(join(dir, 'liveness-stub.mjs'), `
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
export const chromium = { launch: async () => ({ close: async () => {} }) };
export const newLivenessPage = async () => ({});
export async function checkUrlLiveness(page, url) {
  appendFileSync('fetched.txt', url + '\\n');
  const result = readFileSync('mode', 'utf8');
  if (result === 'fail') throw new Error('simulated liveness failure');
  if (result === 'stop-second') {
    if (url.endsWith('/second')) {
      // Windows cannot deliver SIGTERM to a Node handler via process.kill.
      if (process.platform === 'win32') process.emit('SIGTERM');
      else process.kill(process.pid, 'SIGTERM');
      await new Promise((_, reject) => setTimeout(() => reject(new Error('stop not handled')), 5000));
    }
    return { result: 'active' };
  }
  if (result === 'fail-history') {
    mkdirSync('data/scan-history.tsv');
    return { result: 'active' };
  }
  return { result };
}
`);
    const checkpoint = join(dir, 'data', 'cache', 'ats-full-checkpoint.json');
    const pipeline = join(dir, 'data', 'pipeline.md');
    const history = join(dir, 'data', 'scan-history.tsv');
    const initialPipeline = readFileSync(pipeline, 'utf8');
    const stopped = run(dir, preload, ['--shuffle', '--liveness'], 2);
    assert.equal(stopped.status, 0, stopped.stderr);
    assert.equal(JSON.parse(stopped.stdout).stoppedEarly, true);
    const original = readFileSync(checkpoint, 'utf8');
    assert.deepEqual(JSON.parse(original).offers.map(o => o.url), urls);
    assert.equal(readFileSync(pipeline, 'utf8'), initialPipeline);

    writeFileSync(mode, 'fail');
    const preview = run(dir, preload, [...retryFlags, '--dry-run'], 2);
    assert.equal(preview.status, 0, preview.stderr);
    const previewRequests = readFileSync(fetched, 'utf8').trim().split('\n');
    assert.equal(previewRequests.length, 2);
    for (const entry of previewRequests) assert.match(entry, /^sandbox-co-\d+$/);
    assert.equal(readFileSync(checkpoint, 'utf8'), original);
    writeFileSync(fetched, '');
    const failed = run(dir, preload, retryFlags, 2);
    assert.equal(failed.status, 1, failed.stderr);
    assert.equal(readFileSync(fetched, 'utf8').trim(), url);
    assert.equal(readFileSync(checkpoint, 'utf8'), original);
    assert.equal(readFileSync(pipeline, 'utf8'), initialPipeline);

    if (failHistory) {
      // The prior sweep may have checkpointed between sources with no active
      // offset. Its held offers and completed checks still belong to that sweep.
      const betweenSources = { ...JSON.parse(original), current: null };
      writeCheckpoint(dir, betweenSources);
      writeFileSync(mode, 'stop-second');
      writeFileSync(fetched, '');
      const runId = '123-1-12345678-1234-1234-1234-123456789abc';
      const interrupted = run(dir, preload, retryFlags, 2, { ...childEnv(dir), CAREER_OPS_SCAN_RUN: runId });
      assert.equal(interrupted.status, 0, `signal=${interrupted.signal}; ${interrupted.stderr}`);
      const report = JSON.parse(interrupted.stdout);
      assert.equal(report.stoppedEarly, true);
      assert.equal(report.checkpointAvailable, true);
      assert.deepEqual(report.offers, []);
      assert.equal(report.saved, false);
      assert.deepEqual(readFileSync(fetched, 'utf8').trim().split('\n'), urls);
      const preserved = JSON.parse(readFileSync(checkpoint, 'utf8'));
      assert.equal(preserved.current, null);
      assert.equal(preserved.shuffle, true);
      assert.deepEqual(preserved.offers, betweenSources.offers);
      assert.deepEqual(preserved.heldLiveness, [[url, true]]);
      assert.deepEqual(preserved.partialSave, { runId, saved: false, postingsKept: 0 });

      writeFileSync(mode, 'fail-history');
      writeFileSync(fetched, '');
      const partial = run(dir, preload, retryFlags, 2);
      assert.equal(partial.status, 1, partial.stderr);
      assert.equal(readFileSync(fetched, 'utf8').trim(), urls[1]);
      const savedPipeline = readFileSync(pipeline, 'utf8');
      for (const heldUrl of urls) assert.equal(savedPipeline.split(heldUrl).length - 1, 1);
      assert.deepEqual(JSON.parse(readFileSync(checkpoint, 'utf8')).offers.map(o => o.url), urls);
      rmdirSync(history);
    }
    writeFileSync(mode, failHistory ? 'fail' : verdict);
    writeFileSync(fetched, '');
    const recovered = run(dir, preload, retryFlags, 2);
    assert.equal(recovered.status, 0, recovered.stderr);
    if (!failHistory) {
      const result = JSON.parse(recovered.stdout);
      const expected = verdict === 'active' ? urls : [];
      assert.equal(result.postingsKept, expected.length);
      assert.deepEqual(result.offers.map(o => o.url), expected);
      assert.equal(result.saved, expected.length > 0);
    }
    const boards = readFileSync(fetched, 'utf8').trim().split('\n');
    if (!failHistory) assert.equal(boards.shift(), url);
    assert.equal(boards.length, 2);
    assert.ok(boards.every(name => name.startsWith('sandbox-co-')));
    for (const file of [pipeline, history]) {
      const saved = existsSync(file) ? readFileSync(file, 'utf8') : '';
      for (const heldUrl of urls) assert.equal(saved.split(heldUrl).length - 1, verdict === 'active' ? 1 : 0, file);
    }
    pass(failHistory ? 'SIGTERM preserves the old shuffled checkpoint and retries finish the interrupted recovery'
      : `${retryFlags.join(' ')} recovers a shuffled checkpoint's ${verdict} match before scanning`);
  } catch (err) {
    fail(`${retryFlags.join(' ')} recovering a held match: ${err.message}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

recoverHeldMatch(['--resume-if-compatible', '--liveness'], 'active');
recoverHeldMatch(['--shuffle'], 'expired');
recoverHeldMatch(['--liveness'], 'active', true);

// Stop on real lock contention, on either side of the pipeline commit. The
// losing writer must report exactly the roles it saved and leave a retry point.
for (const stage of ['pipeline', 'history']) {
  const dir = mkdtempSync(join(tmpdir(), 'ats-full-recovery-lock-'));
  try {
    const { preload } = prepare(dir);
    const pipeline = join(dir, 'data', 'pipeline.md');
    const history = join(dir, 'data', 'scan-history.tsv');
    const url = 'https://example.test/jobs/recovered';
    const competingUrl = 'https://example.test/jobs/other-writer';
    const urls = stage === 'history' ? [url, competingUrl] : [url];
    const offers = urls.map(url => ({ url, company: 'Acme', title: 'Director', source: 'greenhouse-full' }));
    writeCheckpoint(dir, { ...baseCheckpoint, ats: ['greenhouse'], shuffle: true, liveness: false, offers });

    const lockPreload = join(dir, 'hold-lock.mjs');
    writeFileSync(lockPreload, `
import './preload.mjs';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { acquirePipelineLock } from ${JSON.stringify(pathToFileURL(join(ROOT, 'pipeline-lock.mjs')).href)};
const historyStage = ${stage === 'history'};
const pipelineLock = await acquirePipelineLock(${JSON.stringify(pipeline)});
const historyLock = historyStage && await acquirePipelineLock(${JSON.stringify(history)});
if (historyLock) process.on('exit', () => historyLock.release());
else {
  process.once('SIGTERM', () => pipelineLock.release());
  // A slow stdout consumer can leave the old lock waiter running after the
  // stop report is written. Let that waiter settle before the exit callback.
  const write = process.stdout.write.bind(process.stdout);
  process.stdout.write = (chunk, done) => write(chunk, () => process.once('beforeExit', done));
}
const mkdir = fs.mkdirSync;
let signalled = false;
fs.mkdirSync = (...args) => {
  try { return mkdir(...args); }
  catch (err) {
    if (err.code === 'EEXIST' && historyStage && args[0] === pipelineLock.lockDir) {
      // Another writer commits one of the candidates after initial dedup.
      fs.appendFileSync(${JSON.stringify(pipeline)}, ${JSON.stringify('- [ ] ' + competingUrl + ' | Acme | Director\n')});
      pipelineLock.release();
    } else if (err.code === 'EEXIST' && !signalled && args[0] === (historyLock || pipelineLock).lockDir) {
      signalled = true;
      if (process.platform === 'win32') setImmediate(() => process.emit('SIGTERM'));
      else process.kill(process.pid, 'SIGTERM');
    }
    throw err;
  }
};
syncBuiltinESMExports();
`);
    const runId = '123-1-12345678-1234-1234-1234-123456789abc';
    const stopped = run(dir, lockPreload, ['--resume-if-compatible'], 1, {
      ...childEnv(dir), CAREER_OPS_SCAN_RUN: runId,
    });
    assert.equal(stopped.status, 0, stopped.stderr);
    const report = JSON.parse(stopped.stdout);
    const committed = stage === 'history';
    const rows = () => readFileSync(pipeline, 'utf8').split('\n')
      .filter(line => line.startsWith('- [ ] ')).map(line => line.slice(6).split(' | ')[0]).sort();
    assert.equal(report.stoppedEarly, true);
    assert.equal(report.checkpointAvailable, true);
    assert.equal(report.saved, committed);
    assert.equal(report.postingsKept, Number(committed));
    assert.deepEqual(report.offers.map(o => o.url), committed ? [url] : []);
    assert.deepEqual(rows(), committed ? [...urls].sort() : []);
    const checkpoint = JSON.parse(readFileSync(join(dir, 'data/cache/ats-full-checkpoint.json'), 'utf8'));
    assert.deepEqual(checkpoint.offers, offers);
    assert.deepEqual(checkpoint.partialSave, { runId, saved: report.saved, postingsKept: report.postingsKept });

    const retry = run(dir, preload, ['--resume-if-compatible']);
    assert.equal(retry.status, 0, retry.stderr);
    const resumed = JSON.parse(retry.stdout);
    assert.equal(resumed.saved, !committed);
    assert.equal(resumed.postingsKept, committed ? 0 : 1);
    assert.deepEqual(resumed.offers.map(o => o.url), committed ? [] : [url]);
    assert.deepEqual(rows(), [...urls].sort());
    assert.deepEqual(parsedScanHistory(readFileSync(history, 'utf8')).map(row => row.url).sort(), [...urls].sort());
    pass(`SIGTERM during shuffled recovery at the ${stage} lock reports committed rows and preserves a retry`);
  } catch (err) {
    fail(`SIGTERM during shuffled recovery at the ${stage} lock: ${err.message}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
