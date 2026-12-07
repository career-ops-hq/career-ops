// A scheduled full sweep passes --resume-if-compatible when a checkpoint file
// is present. --resume refuses a different --ats list or a changed portals.yml
// and exits 1, which would repeat on every later run. The scheduled flag warns
// and starts a fresh sweep instead.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdtempSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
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

function run(dir, preload, args, limit = 1) {
  return spawnSync(NODE, [
    '--import', pathToFileURL(preload).href,
    join(ROOT, 'scan-ats-full.mjs'),
    '--ats', 'greenhouse', '--limit', String(limit), '--since', '7', '--json',
    ...args,
  ], { cwd: dir, encoding: 'utf-8', timeout: 30_000, env: childEnv(dir) });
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
  const checkpointPath = join(shuffleDir, 'data', 'cache', 'ats-full-checkpoint.json');
  const original = readFileSync(checkpointPath, 'utf8');
  const checkpoint = JSON.parse(original);
  if (stopped.status !== 0 || !JSON.parse(stopped.stdout).stoppedEarly || checkpoint.shuffle !== true || checkpoint.current.resumeAt !== 1) {
    fail(`shuffled sweep did not stop with a checkpoint: ${stopped.stdout} ${stopped.stderr}`);
  }
  writeFileSync(fetched, '');
  const strict = run(shuffleDir, preload, ['--resume'], 2);
  const reason = /--shuffle/.test(strict.stderr) && !/rerun with the original flags/.test(strict.stderr);
  if (strict.status === 1 && reason && readFileSync(fetched, 'utf8') === '' && readFileSync(checkpointPath, 'utf8') === original) {
    pass('--resume rejects an interrupted shuffled sweep before fetching any boards');
  } else {
    fail(`--resume after --shuffle: status=${strict.status}\n${strict.stderr}`);
  }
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

function testBackup(label, check) {
  const dir = mkdtempSync(join(tmpdir(), 'ats-full-shuffle-backup-'));
  try {
    const { preload, fetched } = prepare(dir);
    const file = join(dir, 'data', 'cache', 'ats-full-checkpoint.json');
    const held = {
      ...baseCheckpoint, ats: ['greenhouse'], shuffle: true, current: null, liveness: true,
      offers: [{ url: 'https://example.test/held', title: 'Director', company: 'Acme', source: 'greenhouse-full' }],
      extraField: 'retained with the checkpoint',
    };
    writeCheckpoint(dir, held);
    check({ dir, file, backup: file + '.bak', held, fetched, scan: args => run(dir, preload, args) });
    pass(label);
  } catch (err) {
    fail(`${label}: ${err.message}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

testBackup('strict refusal and dry runs leave the shuffled checkpoint and any backup untouched', ({ file, backup, scan }) => {
  const original = readFileSync(file);
  for (const priorBackup of [false, true]) {
    if (priorBackup) writeFileSync(backup, 'prior backup');
    for (const args of [['--resume'], ['--dry-run'], ['--resume-if-compatible', '--dry-run']]) {
      const result = scan(args);
      assert.equal(result.status, args.includes('--resume') ? 1 : 0, result.stderr);
      assert.deepEqual(readFileSync(file), original);
      if (priorBackup) assert.equal(readFileSync(backup, 'utf8'), 'prior backup');
      else assert.equal(existsSync(backup), false);
    }
  }
});

testBackup('fresh starts back up only the latest shuffled checkpoint with offers, without importing its matches', ({ dir, backup, held, scan }) => {
  const pipeline = join(dir, 'data', 'pipeline.md');
  const originalPipeline = readFileSync(pipeline);
  let latest;
  for (const args of [[], ['--resume-if-compatible']]) {
    latest = { ...held, extraField: args.length ? 'second snapshot' : 'first snapshot' };
    writeCheckpoint(dir, latest);
    const result = scan(args);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout).offers, []);
    assert.deepEqual(readFileSync(pipeline), originalPipeline);
    assert.deepEqual(JSON.parse(readFileSync(backup, 'utf8')), latest);
  }
  for (const ineligible of [{ ...held, offers: [] }, { ...held, shuffle: undefined }]) {
    writeCheckpoint(dir, ineligible);
    const result = scan([]);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(readFileSync(backup, 'utf8')), latest);
  }
});

testBackup('a blocked backup leaves the original checkpoint in place before any board is fetched', ({ file, backup, fetched, scan }) => {
  const original = readFileSync(file);
  mkdirSync(backup);
  const result = scan(['--resume-if-compatible']);
  assert.equal(result.status, 1, result.stderr);
  assert.deepEqual(readFileSync(file), original);
  assert.equal(readFileSync(fetched, 'utf8'), '');
});
