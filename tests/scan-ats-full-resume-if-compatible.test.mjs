// A scheduled full sweep passes --resume-if-compatible when a checkpoint file
// is present. --resume refuses a different --ats list or a changed portals.yml
// and exits 1, which would repeat on every later run. The scheduled flag warns
// and starts a fresh sweep instead.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { pass, fail, rmSync, ROOT, NODE } from './helpers.mjs';
import { captureExit } from './helpers/capture-exit.mjs';
import { filterFingerprints, parseArgs, resumeRejected } from '../scan-ats-full.mjs';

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
    CAREER_OPS_DNS_LOOKUPS_PER_MIN: '0', CAREER_OPS_HOST_PACING: '0',
  };
}

function prepare(dir) {
  writeFileSync(join(dir, 'portals.yml'), 'title_filter:\n  positive:\n    - director\n', 'utf-8');
  mkdirSync(join(dir, 'data', 'cache', 'ats-companies'), { recursive: true });
  writeFileSync(join(dir, 'data', 'cache', 'ats-companies', 'greenhouse.json'), JSON.stringify(['sandbox-co-0']), 'utf-8');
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

function run(dir, preload, args) {
  return spawnSync(NODE, [
    '--import', pathToFileURL(preload).href,
    join(ROOT, 'scan-ats-full.mjs'),
    '--ats', 'greenhouse', '--limit', '1', '--since', '7', '--json',
    ...args,
  ], { cwd: dir, encoding: 'utf-8', timeout: 30_000, env: childEnv(dir) });
}

const baseCheckpoint = {
  version: 1,
  limit: 1,
  includeUndated: false,
  current: { name: 'greenhouse', resumeAt: 0, datasetLen: 1 },
};

// ── the decision ────────────────────────────────────────────────────
{
  const RUN = ['--ats', 'greenhouse', '--limit', '1', '--since', '7'];
  const filters = filterFingerprints({ title_filter: { positive: ['director'] } });
  const same = { ...baseCheckpoint, ats: ['greenhouse'], filters };
  const otherAts = { ...same, ats: ['lever'], current: { name: 'lever', resumeAt: 0, datasetLen: 1 } };
  const otherFilter = { ...same, filters: { ...filters, title_filter: 'stale-fingerprint' } };
  const decide = (cp, freshOnMismatch) => {
    const opts = parseArgs(['node', 'scan-ats-full.mjs', ...RUN]);
    const { value, stderr } = captureExit(() => resumeRejected(cp, opts, filters, { freshOnMismatch }));
    return { rejected: value, stderr };
  };
  for (const [label, cp, fresh, rejected, message] of [
    ['a matching checkpoint is resumed', same, false, false, /^$/],
    ['--resume-if-compatible starts fresh when the checkpoint lists a different ATS', otherAts, true, true, /ATS sources differ.*Starting a fresh sweep/],
    ['--resume-if-compatible starts fresh when portals.yml filters changed', otherFilter, true, true, /portals\.yml title_filter\)\. Starting a fresh sweep/],
    ['--resume refuses a different ATS', otherAts, false, true, /^Error: checkpoint was written with different settings/],
    ['--resume refuses changed portals.yml filters', otherFilter, false, true, /^Error: portals\.yml title_filter changed since the checkpoint/],
  ]) {
    const got = decide(cp, fresh);
    if (got.rejected === rejected && message.test(got.stderr)) pass(label);
    else fail(`${label}: ${JSON.stringify(got)}`);
  }
}

// ── the real sweep ──────────────────────────────────────────────────
const freshDir = mkdtempSync(join(tmpdir(), 'ats-full-soft-resume-'));
try {
  const { preload, fetched } = prepare(freshDir);
  writeCheckpoint(freshDir, { ...baseCheckpoint, ats: ['lever'], current: { name: 'lever', resumeAt: 0, datasetLen: 1 } });
  const result = run(freshDir, preload, ['--resume-if-compatible']);
  const names = readFileSync(fetched, 'utf-8').split('\n').filter(Boolean);
  const warned = /Starting a fresh sweep/.test(result.stderr || '');
  if (result.status === 0 && warned && names.includes('sandbox-co-0')) {
    pass('--resume-if-compatible sweeps from the start instead of exiting on a mismatch');
  } else {
    fail(`mismatched checkpoint did not start fresh: status=${result.status} warned=${warned} fetched=${names.join(',')}\n${(result.stderr || '').slice(-700)}`);
  }
} finally {
  rmSync(freshDir, { recursive: true, force: true });
}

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

// Only the filters differ, so nothing later in the run would stop it: a
// checkpoint for another ATS also ends at its unavailable company list.
const strictDir = mkdtempSync(join(tmpdir(), 'ats-full-strict-resume-'));
try {
  const { preload, fetched } = prepare(strictDir);
  writeCheckpoint(strictDir, { ...baseCheckpoint, ats: ['greenhouse'], filters: { title_filter: 'stale-fingerprint' } });
  const refused = run(strictDir, preload, ['--resume']);
  const names = readFileSync(fetched, 'utf-8').split('\n').filter(Boolean);
  if (refused.status === 1 && /changed since the checkpoint/.test(refused.stderr || '') && names.length === 0) {
    pass('--resume exits 1 on a mismatch before it fetches a board');
  } else {
    fail(`--resume did not refuse: status=${refused.status} fetched=${names.join(',')}\n${(refused.stderr || '').slice(-500)}`);
  }
} finally {
  rmSync(strictDir, { recursive: true, force: true });
}

// A changed company list also starts fresh, and a discarded checkpoint must not
// keep its own date window. --since 1 wrote cutoffMs one day back. This run
// asks for 7. Leaving that cutoff in place drops postings from three days ago.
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
    pass('--resume-if-compatible starts fresh when the company list changed, with its own date window');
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
