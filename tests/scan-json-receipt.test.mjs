import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs, { chmodSync, existsSync, fstatSync, lstatSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

import { atomicWriteFile, isIgnorableDirectoryFsyncError } from '../scan.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCAN = join(ROOT, 'scan.mjs');

function workspace(portals) {
  const root = mkdtempSync(join(tmpdir(), 'career-ops-scan-receipt-'));
  mkdirSync(join(root, 'data'), { recursive: true });
  mkdirSync(join(root, 'config'), { recursive: true });
  writeFileSync(join(root, 'portals.yml'), portals);
  writeFileSync(join(root, 'config', 'profile.yml'), '{}\n');
  return root;
}

function runJson(root, preload, flags = ['--dry-run', '--json']) {
  const args = preload ? ['--import', pathToFileURL(preload).href] : [];
  return spawnSync(process.execPath, [...args, SCAN, ...flags], {
    cwd: root,
    env: {
      ...process.env,
      CAREER_OPS_ROOT: root,
      CAREER_OPS_TRACKER: '',
      CAREER_OPS_PORTALS: join(root, 'portals.yml'),
      CAREER_OPS_PROFILE: join(root, 'config', 'profile.yml'),
      CAREER_OPS_PIPELINE: join(root, 'data', 'pipeline.md'),
      CAREER_OPS_SCAN_HISTORY: join(root, 'data', 'scan-history.tsv'),
    },
    encoding: 'utf-8',
    maxBuffer: 8 * 1024 * 1024,
  });
}

test('a completed keyword search is reported as scoped even without truncation', (t) => {
  const root = workspace(`tracked_companies:
  - name: Amazon keyword search
    careers_url: https://www.amazon.jobs/en/search
    provider: amazon
    amazon: {base_query: engineering}
  - name: Amazon regional board
    careers_url: https://www.amazon.jobs/en/search
    provider: amazon
    amazon: {loc_query: Germany}
  - name: Google keyword search
    provider: google
    google: {queries: ["data engineer"]}
`);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const preload = join(root, 'fetch.mjs');
  writeFileSync(preload, `globalThis.fetch = async (input) => {
    const url = new URL(input);
    if (url.hostname === 'www.amazon.jobs') return Response.json({ jobs: [], hits: 0 });
    if (url.hostname === 'www.google.com') return new Response('<html><body>No results</body></html>', {
      headers: { 'content-type': 'text/html' },
    });
    throw new Error('Unexpected request: ' + url.href);
  };`);
  const result = runJson(root, preload);
  assert.equal(result.status, 0, describeSpawn(result));
  const receipt = JSON.parse(result.stdout);
  assert.deepEqual(receipt.partial, []);
  assert.deepEqual(receipt.query_scoped, [
    { company: 'Amazon keyword search', provider: 'amazon', config: 'amazon.base_query', queries: ['engineering'] },
    { company: 'Google keyword search', provider: 'google', config: 'google.queries', queries: ['data engineer'] },
  ]);
  assert.match(result.stderr, /2 target\(s\) read through keyword queries only/);
});

test('atomicWriteFile replaces content without leaving a temporary file', () => {
  const root = mkdtempSync(join(tmpdir(), 'career-ops-atomic-'));
  try {
    const target = join(root, 'pipeline.md');
    writeFileSync(target, 'before\n');
    atomicWriteFile(target, 'after\n');
    assert.equal(readFileSync(target, 'utf-8'), 'after\n');
    assert.deepEqual(readdirSync(root), ['pipeline.md']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('atomicWriteFile preserves restrictive destination permissions', { skip: process.platform === 'win32' }, () => {
  const root = mkdtempSync(join(tmpdir(), 'career-ops-atomic-mode-'));
  try {
    const target = join(root, 'pipeline.md');
    writeFileSync(target, 'before\n');
    chmodSync(target, 0o600);
    atomicWriteFile(target, 'after\n');
    assert.equal(statSync(target).mode & 0o777, 0o600);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('atomicWriteFile preserves a destination symlink and replaces its target', { skip: process.platform === 'win32' }, () => {
  const root = mkdtempSync(join(tmpdir(), 'career-ops-atomic-symlink-'));
  try {
    const target = join(root, 'pipeline-target.md');
    const link = join(root, 'pipeline.md');
    writeFileSync(target, 'before\n');
    symlinkSync(target, link);
    atomicWriteFile(link, 'after\n');
    assert.equal(lstatSync(link).isSymbolicLink(), true);
    assert.equal(readFileSync(target, 'utf-8'), 'after\n');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('atomicWriteFile cannot be redirected through the old predictable temporary path', { skip: process.platform === 'win32' }, () => {
  const root = mkdtempSync(join(tmpdir(), 'career-ops-atomic-temp-link-'));
  try {
    const target = join(root, 'pipeline.md');
    const victim = join(root, 'victim.md');
    const predictableTemp = `${target}.tmp-${process.pid}`;
    writeFileSync(victim, 'untouched\n');
    symlinkSync(victim, predictableTemp);
    atomicWriteFile(target, 'pipeline\n');
    assert.equal(readFileSync(target, 'utf-8'), 'pipeline\n');
    assert.equal(readFileSync(victim, 'utf-8'), 'untouched\n');
    assert.equal(lstatSync(predictableTemp).isSymbolicLink(), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('atomicWriteFile flushes the folder before it throws an onReplaced error', { skip: process.platform === 'win32' }, (t) => {
  const root = mkdtempSync(join(tmpdir(), 'career-ops-atomic-callback-'));
  const fsync = fs.fsyncSync;
  t.after(() => {
    fs.fsyncSync = fsync;
    syncBuiltinESMExports();
    rmSync(root, { recursive: true, force: true });
  });
  for (const flushFails of [false, true]) {
    const steps = [];
    fs.fsyncSync = (fd) => {
      if (!fstatSync(fd).isDirectory()) return fsync(fd);
      steps.push('flush');
      if (flushFails) throw Object.assign(new Error('EIO: i/o error'), { code: 'EIO' });
      return fsync(fd);
    };
    syncBuiltinESMExports();
    const target = join(root, 'pipeline.md');
    assert.throws(() => atomicWriteFile(target, 'after\n', {
      onReplaced: () => { steps.push('callback'); throw new Error('callback failed'); },
    }), /^Error: callback failed$/);
    assert.deepEqual(steps, ['callback', 'flush']);
    assert.equal(readFileSync(target, 'utf-8'), 'after\n');
    assert.deepEqual(readdirSync(root), ['pipeline.md']);
  }
});

test('only unsupported directory fsync errors are ignored on Windows', () => {
  assert.equal(isIgnorableDirectoryFsyncError({ code: 'EPERM' }, 'win32'), true);
  assert.equal(isIgnorableDirectoryFsyncError({ code: 'EACCES' }, 'win32'), true);
  assert.equal(isIgnorableDirectoryFsyncError({ code: 'EINVAL' }, 'linux'), true);
  assert.equal(isIgnorableDirectoryFsyncError({ code: 'EPERM' }, 'darwin'), false);
  assert.equal(isIgnorableDirectoryFsyncError({ code: 'ENOSPC' }, 'win32'), false);
});

test('--json emits exactly one clean successful receipt', () => {
  const root = workspace('tracked_companies: []\njob_boards: []\n');
  try {
    const result = runJson(root);
    assert.equal(result.status, 0, describeSpawn(result));
    const receipt = JSON.parse(result.stdout);
    assert.match(receipt.date, /^\d{4}-\d{2}-\d{2}$/);
    assert.deepEqual(receipt, {
      version: 'careerops.scan.receipt@1',
      date: receipt.date,
      scanned: 0,
      skipped: 0,
      found: 0,
      filtered: 0,
      duplicates: 0,
      added: 0,
      added_urls: [],
      errors: [],
      failed_boards: [],
      recovered_boards: [],
      unverified_zero: [],
      partial: [],
      dry_run: true,
    });
    assert.match(result.stderr, /Portal Scan/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('--json returns exit 2 and structured errors for a partial failure', () => {
  const root = workspace([
    'tracked_companies:',
    '  - name: Broken Co',
    '    provider: provider-that-does-not-exist',
    'job_boards: []',
    '',
  ].join('\n'));
  try {
    const result = runJson(root);
    assert.equal(result.status, 2, describeSpawn(result));
    const receipt = JSON.parse(result.stdout);
    assert.equal(receipt.version, 'careerops.scan.receipt@1');
    assert.equal(receipt.dry_run, true);
    assert.deepEqual(receipt.errors, [{
      company: 'Broken Co',
      error: 'unknown provider: provider-that-does-not-exist',
    }]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const jobUrl = (id) => `https://job-boards.greenhouse.io/acme/jobs/${id}`;

// One stubbed board with the given [title, url] jobs. `whileAnswering` is what
// data/pipeline.md holds once the board has answered, which is after the scan
// has read it: a row in there is one a second scan added in the meantime.
function scanBoard(t, jobs, flags, whileAnswering = '') {
  const root = workspace('tracked_companies:\n  - name: Acme\n    careers_url: https://job-boards.greenhouse.io/acme\njob_boards: []\n');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const pipeline = join(root, 'data', 'pipeline.md');
  const text = (rows) => `# Pipeline\n\n## Pending\n\n${rows}## Processed\n`;
  writeFileSync(pipeline, text(''));
  const preload = join(root, 'fetch.mjs');
  const answer = jobs.map(([title, url], i) => ({ id: i + 1, title, absolute_url: url, location: { name: 'Remote' } }));
  writeFileSync(preload, `import { writeFileSync } from 'node:fs';
globalThis.fetch = async (input) => {
  if (new URL(input).hostname !== 'boards-api.greenhouse.io') throw new Error('unexpected request: ' + input);
  writeFileSync(${JSON.stringify(pipeline)}, ${JSON.stringify(text(whileAnswering))});
  return Response.json({ jobs: ${JSON.stringify(answer)}, meta: { total: ${jobs.length} } });
};
`);
  const result = runJson(root, preload, flags);
  assert.equal(result.status, 0, describeSpawn(result));
  const total = result.stderr.match(/^ {2}Total +(.*)$/m)[1].trim().split(/ +/).map(Number);
  const [fetched, ...columns] = total;
  assert.equal(columns.reduce((a, b) => a + b), fetched, `the columns do not add up: ${total}`);
  return {
    receipt: JSON.parse(result.stdout), stderr: result.stderr, saved: readFileSync(pipeline, 'utf-8'),
    column: { other: columns.at(-3), seen: columns.at(-2), new: columns.at(-1) }, why: describeSpawn(result),
  };
}

test('a posting another scan added in the meantime is not reported as new', (t) => {
  const jobs = [['Data Engineer', jobUrl(1)], ['Platform Engineer', jobUrl(2)]];
  const { receipt, stderr, saved, column, why } = scanBoard(t, jobs, ['--json'], `- [ ] ${jobUrl(1)} | Acme | Data Engineer\n\n`);
  assert.equal(saved.split(jobUrl(1)).length, 2, saved);
  assert.equal(saved.split(jobUrl(2)).length, 2, saved);
  assert.deepEqual([receipt.added, receipt.added_urls, receipt.duplicates], [1, [jobUrl(2)], 1], why);
  assert.deepEqual(column, { other: 0, seen: 1, new: 1 }, why);
  assert.match(stderr, /New offers added: +1$/m);
  assert.match(stderr, /^ {2}\+ Acme \| Platform Engineer /m);
  assert.doesNotMatch(stderr, /^ {2}\+ Acme \| Data Engineer /m);
});

test('an offer with no safe URL is named as dropped, not reported as new', (t) => {
  const jobs = [['Data Engineer', jobUrl(1)], ['Platform Engineer', 'javascript:alert(1)']];
  for (const flags of [['--json'], ['--dry-run', '--json']]) {
    const { receipt, stderr, column, why } = scanBoard(t, jobs, flags);
    assert.deepEqual([receipt.added, receipt.added_urls, receipt.duplicates], [1, [jobUrl(1)], 0], why);
    assert.deepEqual(column, { other: 1, seen: 0, new: 1 }, why);
    assert.match(stderr, /New offers added: +1 \(1 dropped: no safe http\(s\) URL\)\n {2}- Acme \| Platform Engineer$/m);
    assert.doesNotMatch(stderr, /^ {2}\+ Acme \| Platform Engineer /m);
  }
});

test('the receipt lists each added offer with what a reader needs to show it (#9444)', (t) => {
  const root = workspace('tracked_companies:\n  - name: Acme\n    careers_url: https://job-boards.greenhouse.io/acme\njob_boards: []\n');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const preload = join(root, 'fetch.mjs');
  const published = new Date(Date.now() - 2 * 86_400_000).toISOString();
  const jobs = [
    { id: 1, title: 'Data Engineer', absolute_url: jobUrl(1), location: { name: 'Berlin' }, first_published: published },
    { id: 2, title: 'Platform Engineer', absolute_url: jobUrl(2), location: { name: '' } },
  ];
  writeFileSync(preload, `globalThis.fetch = async (input) => {
  if (new URL(input).hostname !== 'boards-api.greenhouse.io') throw new Error('unexpected request: ' + input);
  return Response.json({ jobs: ${JSON.stringify(jobs)}, meta: { total: 2 } });
};
`);
  const result = runJson(root, preload, ['--dry-run', '--json', '--list-offers']);
  assert.equal(result.status, 0, describeSpawn(result));
  const receipt = JSON.parse(result.stdout);
  const byUrl = Object.fromEntries(receipt.added_offers.map((o) => [o.url, o]));
  assert.deepEqual(receipt.added_offers.map((o) => o.url).sort(), [...receipt.added_urls].sort());
  // Without --list-offers a receipt reader gets the URLs alone, as before.
  const plain = JSON.parse(runJson(root, preload).stdout);
  assert.equal('added_offers' in plain, false, 'offer details are opt-in');
  assert.deepEqual(plain.added_urls.sort(), [...receipt.added_urls].sort());
  assert.deepEqual(byUrl[jobUrl(1)], {
    url: jobUrl(1), company: 'Acme', title: 'Data Engineer', location: 'Berlin',
    posted_at: published.slice(0, 10), posted_ms: Date.parse(published), source: 'greenhouse-api',
  });
  assert.equal(byUrl[jobUrl(2)].location, '');
  assert.equal(byUrl[jobUrl(2)].posted_at, '');
  assert.equal('posted_ms' in byUrl[jobUrl(2)], false, 'an undated offer carries no exact time');
  assert.equal(readdirSync(join(root, 'data')).length, 0, 'a dry run writes nothing');
});

test('with a workplace policy, a listed offer keeps the evidence the policy read', async (t) => {
  const policy = { onsite_locations: ['Barcelona'], remote_countries: ['Spain'], remote_regions: ['Europe'] };
  const portals = (withPolicy) => [
    'location_filter:',
    '  allow: ["Barcelona", "Remote", "Spain"]',
    ...(withPolicy ? [`  workplace_policy: ${JSON.stringify(policy)}`] : []),
    'tracked_companies:',
    '  - name: Acme',
    '    careers_url: https://job-boards.greenhouse.io/acme',
    'job_boards: []',
    '',
  ].join('\n');
  const jobs = [{ id: 1, title: 'Data Engineer', absolute_url: jobUrl(1), location: { name: 'Remote' }, content: '<p>You can work remotely from Spain.</p>' }];
  const run = (withPolicy) => {
    const root = workspace(portals(withPolicy));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const preload = join(root, 'fetch.mjs');
    writeFileSync(preload, `globalThis.fetch = async (input) => {
  if (new URL(input).hostname !== 'boards-api.greenhouse.io') throw new Error('unexpected request: ' + input);
  return Response.json({ jobs: ${JSON.stringify(jobs)}, meta: { total: 1 } });
};
`);
    const result = runJson(root, preload, ['--dry-run', '--json', '--list-offers']);
    assert.equal(result.status, 0, describeSpawn(result));
    return JSON.parse(result.stdout).added_offers;
  };

  const [kept] = run(true);
  assert.equal(kept?.url, jobUrl(1), 'the policy keeps a remote role whose description names Spain');
  assert.match(kept.geography_evidence?.description ?? '', /remotely from Spain/);
  // The check a later save repeats: it passes only with the evidence.
  const { buildWorkplacePolicy } = await import('../providers/_country.mjs');
  const check = buildWorkplacePolicy(policy);
  const offer = { url: kept.url, title: kept.title, location: kept.location };
  assert.equal(check(offer.location, offer.title, { ...offer, geographyEvidence: kept.geography_evidence }).eligible, true);
  assert.equal(check(offer.location, offer.title, offer).eligible, false);

  assert.equal('geography_evidence' in run(false)[0], false, 'no policy, no evidence in the receipt');
});

test('a receipt larger than the pipe buffer drains completely', () => {
  const script = [
    `import { emitJsonReceipt } from ${JSON.stringify(new URL('../scan.mjs', import.meta.url).href)};`,
    "const added_urls = Array.from({ length: 20000 }, (_, i) => `https://example.invalid/very/long/job/posting/path/number/${i}`);",
    "emitJsonReceipt({ version: 'careerops.scan.receipt@1', added_urls }, 0);",
  ].join('\n');
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    encoding: 'utf-8',
    maxBuffer: 8 * 1024 * 1024,
  });
  assert.equal(result.status, 0, describeSpawn(result));
  const receipt = JSON.parse(result.stdout);
  assert.equal(receipt.added_urls.length, 20000);
  assert.ok(Buffer.byteLength(result.stdout) > 65536);
});

test('--json keeps a failed board when another entry with the same name recovers on retry', () => {
  // Two portals.yml entries may share a name. Failure state is kept per entry,
  // so the one that recovers on the transient retry does not erase the other.
  const root = workspace([
    'title_filter:',
    '  positive:',
    '    - "Engineer"',
    'tracked_companies:',
    '  - name: Acme',
    '    careers_url: https://self-hosted.example.com/broken',
    '    parser:',
    '      command: node',
    '      script: tests/providers/_fixture-local-parser.mjs',
    '      args: [invalid]',
    '  - name: Acme',
    '    careers_url: https://self-hosted.example.com/flaky',
    '    parser:',
    '      command: node',
    '      script: tests/fixtures/flaky-parser.mjs',
    'job_boards: []',
    '',
  ].join('\n'));
  const before = process.env.CO_TEST_PARSER_MARKER;
  process.env.CO_TEST_PARSER_MARKER = join(root, 'parser-runs');
  try {
    const result = runJson(root);
    const receipt = JSON.parse(result.stdout);
    assert.equal(receipt.failed_boards.length, 1, describeSpawn(result));
    assert.equal(receipt.failed_boards[0].company, 'Acme');
    assert.match(receipt.failed_boards[0].reason, /invalid JSON/);
    assert.deepEqual(receipt.recovered_boards, ['Acme']);
  } finally {
    if (before === undefined) delete process.env.CO_TEST_PARSER_MARKER;
    else process.env.CO_TEST_PARSER_MARKER = before;
    rmSync(root, { recursive: true, force: true });
  }
});

test('--dated-only drops an undated posting before the dedupe and counts it in filtered (#9444)', (t) => {
  const root = workspace('tracked_companies:\n  - name: Acme\n    careers_url: https://job-boards.greenhouse.io/acme\njob_boards: []\n');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const preload = join(root, 'fetch.mjs');
  const published = new Date(Date.now() - 2 * 86_400_000).toISOString();
  // Same company and role, undated first: without --dated-only it claims the
  // company+role key and the dated posting is the duplicate.
  const jobs = [
    { id: 1, title: 'Data Engineer', absolute_url: jobUrl(1), location: { name: 'Berlin' } },
    { id: 2, title: 'Data Engineer', absolute_url: jobUrl(2), location: { name: 'Berlin' }, first_published: published },
  ];
  writeFileSync(preload, `globalThis.fetch = async (input) => {
  if (new URL(input).hostname !== 'boards-api.greenhouse.io') throw new Error('unexpected request: ' + input);
  return Response.json({ jobs: ${JSON.stringify(jobs)}, meta: { total: 2 } });
};
`);
  const plain = JSON.parse(runJson(root, preload).stdout);
  assert.equal('filtered_undated' in plain, false, 'without the flag, no breakdown');
  assert.deepEqual(plain.added_urls, [jobUrl(1)], 'without the flag, the undated posting wins the key');
  const result = runJson(root, preload, ['--dry-run', '--json', '--dated-only']);
  assert.equal(result.status, 0, describeSpawn(result));
  const receipt = JSON.parse(result.stdout);
  assert.deepEqual(receipt.added_urls, [jobUrl(2)], 'dropped before the dedupe, so the dated posting is kept');
  assert.equal(receipt.filtered_undated, 1);
  assert.equal(receipt.filtered, plain.filtered + 1, 'the aggregate includes the undated drop');
});
// Each case fails one file operation that comes after the jobs are saved: on the
// file itself, or on its lock. The Map's held list has no offers here, so only its
// lock is touched; tests/scan-career-ops-index.test.mjs fails its write.
for (const { file, calls, warning, runRow, lock = false, partial = false } of [
  { file: 'portal-health.tsv', calls: ['writeFileSync', 'appendFileSync', 'openSync'], warning: 'save', runRow: true },
  { file: 'scan-runs.tsv', calls: ['writeFileSync', 'appendFileSync', 'openSync'], warning: 'save', runRow: false },
  { file: 'scan-runs.tsv', calls: ['appendFileSync'], warning: 'save', runRow: false, partial: true },
  { file: 'portal-health.tsv', calls: ['mkdirSync'], warning: 'save', runRow: true, lock: true },
  { file: 'scan-runs.tsv', calls: ['mkdirSync'], warning: 'save', runRow: false, lock: true },
  { file: 'portal-health.tsv', calls: ['readFileSync'], warning: 'read', runRow: true },
  { file: 'career-ops-map-held.jsonl', calls: ['mkdirSync'], warning: 'save', runRow: true, lock: true },
]) {
  test(`a scan that cannot ${warning} ${file}${lock ? ' (its lock)' : ''}${partial ? ' (after its bytes are written)' : ''} still reports the jobs it saved`, (t) => {
    const root = workspace('tracked_companies:\n  - name: Acme\n    careers_url: https://job-boards.greenhouse.io/acme\njob_boards: []\n');
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const url = 'https://job-boards.greenhouse.io/acme/jobs/1';
    if (warning === 'read') writeFileSync(join(root, 'data', file), 'timestamp\tcompany\tstatus\n');
    const preload = join(root, 'full-disk.mjs');
    writeFileSync(preload, `import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
for (const name of ${JSON.stringify(calls)}) {
  const call = fs[name];
  fs[name] = (path, ...rest) => {
    const reads = name === 'openSync' && (rest[0] === undefined || rest[0] === 'r');
    if (!reads && String(path).includes('${file}') && String(path).includes('.lock') === ${lock}) {
      if (${partial}) call(path, ...rest);
      throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
    }
    return call(path, ...rest);
  };
}
syncBuiltinESMExports();
globalThis.fetch = async (input) => {
  if (new URL(input).hostname !== 'boards-api.greenhouse.io') throw new Error('unexpected request: ' + input);
  return Response.json({ jobs: [{ id: 1, title: 'Data Engineer', absolute_url: '${url}', location: { name: 'Remote' } }], meta: { total: 1 } });
};
`);
    const result = runJson(root, preload, ['--json']);
    const data = (name) => (existsSync(join(root, 'data', name)) ? readFileSync(join(root, 'data', name), 'utf-8') : '');
    assert.equal(data('pipeline.md').split(url).length, 2, describeSpawn(result));
    assert.equal(data('scan-history.tsv').split(url).length, 2, describeSpawn(result));
    assert.equal(result.status, 0, describeSpawn(result));
    assert.deepEqual(JSON.parse(result.stdout).added_urls, [url]);
    assert.ok(result.stderr.includes(`could not ${warning} ${file}: ENOSPC`), describeSpawn(result));
    assert.equal(/\tcompleted\t/.test(data('scan-runs.tsv')), runRow, data('scan-runs.tsv'));
    assert.doesNotMatch(data('scan-runs.tsv'), /\tfailed\t/);
  });
}
