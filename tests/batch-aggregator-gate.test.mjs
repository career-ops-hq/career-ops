import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, delimiter } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { ROOT, getBash, installHeadlessLaunch, rmSync } from './helpers.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';
import { isAggregatorUrl } from '../url-key.mjs';

// A job is scored only from an employer or ATS URL. An aggregator row is held
// for the user, like a blacklisted one, before a report number or a worker is
// spent on it: the row may be the user's own pick (sync-batch-input.mjs --url).

const holdLine = (host) => `aggregator (${host}) - rerun in a session with "evaluate anyway" to evaluate, or queue the employer's URL`;

test('aggregator hosts a search query or a state job bank surfaces are on the list', () => {
  for (const url of [
    'https://passwp.com/job-listing/job/lab-technician-at-example-co-abc123',
    'https://illinoisjoblink.illinois.gov/jobs/1000001',
    'https://www.builtinchicago.org/job/x/1',
    'https://jobs.anitab.org/jobs/1',
    'https://www.jobs4women.net/job/1',
    'https://www.randstadusa.com/jobs/search/1/',
    'https://www.jobsinforex.com/job/1/example-role/',
    'https://www.indeed.com/viewjob?jk=1',
    'https://www.linkedin.com/jobs/view/1',
    'https://www.ziprecruiter.com/c/x/job/y',
    'https://www.glassdoor.com/job-listing/x',
    'https://www.adzuna.com/details/1',
    'https://www.simplyhired.com/job/x',
    'https://www.google.com/search?q=lab+jobs&ibp=htl;jobs',
    'https://www.google.com/search?q=lab+jobs&udm=8',
    'https://www.google.co.uk/search?q=lab+jobs&udm=8',
    'https://www.google.de/search?q=lab+jobs&udm=8',
    'https://www.google.com.au/search?q=lab+jobs&udm=8',
    'https://www.google.co.id/search?q=lab+jobs&udm=8',
  ]) assert.equal(isAggregatorUrl(url), true, url);
});

test('an employer or ATS URL is not an aggregator, lookalike hosts included', () => {
  for (const url of [
    'https://jobs.smartrecruiters.com/AbbVie/3743990017330136',
    'https://aah.wd115.myworkdayjobs.com/External/job/x/y_R287161',
    'https://careers.google.com/jobs/results/1',
    'https://www.google.com/about/careers/applications/jobs/results/1-engineer',
    'https://www.google.com/search?q=weather',
    'https://notrandstadusa.com/jobs/1',
    'https://passwp.com.example.org/jobs/1',
    'https://google.com.example.org/search?q=lab+jobs&udm=8',
  ]) assert.equal(isAggregatorUrl(url), false, url);
});

test('Google Jobs rejects lookalike suffixes and matches only Google search domains', () => {
  assert.equal(isAggregatorUrl('https://www.google.de/search?q=lab+jobs&udm=8'), true);
  for (const host of ['google.xyz', 'google.co.de', 'google.com.de']) {
    assert.equal(isAggregatorUrl(`https://${host}/search?q=lab+jobs&udm=8`), false, host);
  }
});

function runnerFixture({ url }) {
  const root = mkdtempSync(join(tmpdir(), 'batch-aggregator-run-'));
  const batch = join(root, 'batch');
  const bin = join(root, 'bin');
  mkdirSync(batch);
  mkdirSync(bin);
  copyFileSync(join(ROOT, 'batch/batch-runner.sh'), join(batch, 'batch-runner.sh'));
  installHeadlessLaunch(root);
  const shim = (path) => `export * from ${JSON.stringify(pathToFileURL(join(ROOT, path)).href)};\n`;
  writeFileSync(join(root, 'url-key.mjs'), shim('url-key.mjs'));
  writeFileSync(join(root, 'scan.mjs'), shim('scan.mjs'));
  // Without the resolver the runner takes the copy for a list-less install and runs no blacklist gate.
  writeFileSync(join(root, 'lib', 'blocklist-path.mjs'), shim('lib/blocklist-path.mjs'));
  writeFileSync(join(batch, 'company-scope.mjs'), shim('batch/company-scope.mjs'));
  writeFileSync(join(batch, 'batch-prompt.md'), 'Test prompt');
  const workBatch = batch;
  writeFileSync(join(workBatch, 'batch-input.tsv'), `id\turl\tsource\tnotes\n1\t${url}\ttest\tfirst\n`);
  writeFileSync(join(root, 'reserve-report-num.mjs'), 'process.stderr.write("reserve-report-num: lock timeout\\n");\nprocess.exitCode = 1;\n');
  for (const name of ['merge-tracker.mjs', 'reconcile-pipeline.mjs', 'verify-pipeline.mjs']) {
    writeFileSync(join(root, name), '// stub: the merge steps are not under test\n');
  }
  const marker = join(root, 'worker-ran');
  writeFileSync(join(bin, 'claude'), `#!/usr/bin/env bash\necho ran > "${marker.replace(/\\/g, '/')}"\nexit 0\n`, { mode: 0o755 });
  const env = { ...process.env, PATH: bin + delimiter + process.env.PATH };
  env.CAREER_OPS_ROOT = root;
  delete env.CAREER_OPS_DATA_DIR;
  delete env.CAREER_OPS_BLOCKLIST;
  delete env.CAREER_OPS_BLACKLIST;
  return {
    root, batch, marker, workBatch,
    run: (...args) => spawnSync(getBash(), [join(batch, 'batch-runner.sh'), '--model', 'test-model', ...args], { encoding: 'utf8', timeout: 60000, env }),
    state: () => {
      const path = join(workBatch, 'batch-state.tsv');
      return existsSync(path) ? readFileSync(path, 'utf8') : '';
    },
  };
}

const stateRow = (state, id) => state.split('\n').find((line) => line.startsWith(`${id}\t`))?.split('\t');

for (const url of [
  'https://illinoisjoblink.illinois.gov/jobs/1000002',
  'https://passwp.com/job-listing/job/lab-technician-at-example-co-abc123',
  'https://www.indeed.com/viewjob?jk=abc',
]) {
  test(`an aggregator row (${new URL(url).hostname}) is held with no report number, worker or reservation`, () => {
    const f = runnerFixture({ url });
    try {
      const result = f.run();
      assert.ifError(result.error);
      const output = result.stdout + result.stderr;
      assert.equal(result.status, 0, describeSpawn(result));
      assert.doesNotMatch(output, /Report-number reservation/, 'the aggregator row reached the allocator');
      assert.equal(existsSync(f.marker), false, 'a worker was launched for an aggregator row');
      const row = stateRow(f.state(), 1);
      assert.ok(row, `no state row:\n${f.state()}`);
      assert.equal(row[2], 'needs_confirmation');
      assert.equal(row[5], '-');
      assert.equal(row[7], holdLine(new URL(url).hostname));
      assert.match(output, /Needs confirmation: 1/);
      const rerun = f.run();
      assert.equal(rerun.status, 0, describeSpawn(rerun));
      assert.match(rerun.stdout, /HOLD #1/);
      assert.doesNotMatch(rerun.stdout + rerun.stderr, /Report-number reservation/);
    } finally { rmSync(f.root, { recursive: true, force: true }); }
  });
}

test('a row the user queued with sync-batch-input.mjs --url is held with the reason, not skipped', () => {
  const url = 'https://www.indeed.com/viewjob?jk=abc';
  const f = runnerFixture({ url: 'http://localhost/unused' });
  try {
    const input = join(f.workBatch, 'batch-input.tsv');
    const pipeline = join(f.root, 'pipeline.md');
    rmSync(input, { force: true });
    writeFileSync(pipeline, `# Pipeline\n\n## Pending\n\n- [ ] ${url} | Example Co | Lab Technician\n\n## Processed\n`);
    const queued = spawnSync(process.execPath, [join(ROOT, 'sync-batch-input.mjs'), '--url', url,
      '--pipeline', pipeline, '--input', input, '--state', join(f.workBatch, 'batch-state.tsv')],
      { encoding: 'utf8', timeout: 60000, env: { ...process.env, CAREER_OPS_ROOT: f.root } });
    assert.equal(queued.status, 0, describeSpawn(queued));
    assert.ok(readFileSync(input, 'utf8').includes(url), 'the row was not queued');
    const result = f.run();
    assert.equal(result.status, 0, describeSpawn(result));
    assert.equal(existsSync(f.marker), false, 'a worker was launched for the held row');
    const row = f.state().split('\n').map((line) => line.split('\t')).find((cells) => cells[1] === url);
    assert.ok(row, `no state row:\n${f.state()}`);
    assert.equal(row[2], 'needs_confirmation');
    assert.equal(row[7], holdLine('www.indeed.com'));
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('a failed aggregator row that ran out of retries is held by a retry-failed run', () => {
  const url = 'https://illinoisjoblink.illinois.gov/jobs/1000001';
  const f = runnerFixture({ url });
  try {
    writeFileSync(join(f.workBatch, 'batch-state.tsv'),
      'id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\tscore\terror\tretries\n'
      + `1\t${url}\tfailed\ts\te\t071\t-\tJD fetch failed\t2\n`);
    const result = f.run('--retry-failed', '--max-retries', '9');
    assert.equal(result.status, 0, describeSpawn(result));
    assert.doesNotMatch(result.stdout + result.stderr, /Report-number reservation/);
    const row = stateRow(f.state(), 1);
    assert.equal(row[2], 'needs_confirmation');
    assert.equal(row[7], holdLine('illinoisjoblink.illinois.gov'));
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('a hold moves aside what an earlier failed attempt left, so the merge cannot pick it up', () => {
  const url = 'https://illinoisjoblink.illinois.gov/jobs/1000003';
  const f = runnerFixture({ url });
  try {
    writeFileSync(join(f.workBatch, 'batch-state.tsv'),
      'id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\tscore\terror\tretries\n'
      + `1\t${url}\tfailed\ts\te\t042\t-\tworker crashed\t1\n`);
    mkdirSync(join(f.root, 'reports'));
    writeFileSync(join(f.root, 'reports', '042-fabrikam-2026-01-31.md'), '# Fictional report\n');
    mkdirSync(join(f.batch, 'tracker-additions'));
    writeFileSync(join(f.batch, 'tracker-additions', '1.tsv'), 'fictional row\n');
    const result = f.run('--retry-failed', '--max-retries', '9');
    assert.equal(result.status, 0, describeSpawn(result));
    assert.equal(stateRow(f.state(), 1)[2], 'needs_confirmation');
    assert.equal(existsSync(join(f.batch, 'tracker-additions', '1.tsv')), false);
    assert.equal(existsSync(join(f.root, 'reports', '042-fabrikam-2026-01-31.md')), false);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('a hold keeps a report another offer holds, and one the tracker links to', () => {
  const aggregatorUrl = 'https://illinoisjoblink.illinois.gov/jobs/1000004';
  const cases = ['another offer', 'the tracker'].flatMap((owner) => [[owner, 'aggregator', aggregatorUrl], [owner, 'blacklist', 'http://localhost/jobs/1']]);
  for (const [owner, gate, url] of cases) {
    const f = runnerFixture({ url });
    try {
      const other = owner === 'another offer' ? '2\thttp://localhost/jobs/2\tcompleted\ts\te\t042\t4.0\t-\t0\n' : '';
      writeFileSync(join(f.workBatch, 'batch-state.tsv'),
        'id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\tscore\terror\tretries\n'
        + `1\t${url}\tfailed\ts\te\t042\t-\tworker crashed\t1\n${other}`);
      mkdirSync(join(f.root, 'reports'));
      const report = join(f.root, 'reports', '042-fabrikam-2026-01-31.md');
      writeFileSync(report, '# Fictional report\n');
      mkdirSync(join(f.root, 'data'));
      writeFileSync(join(f.root, 'data', 'applications.md'), '# Applications Tracker\n\n'
        + '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|------|---------|------|-------|--------|-----|--------|-------|\n'
        + (owner === 'the tracker' ? '| 1 | 2026-01-31 | Fabrikam | Lab Technician | 4.0/5 | Evaluated | - | [042](reports/042-fabrikam-2026-01-31.md) | - |\n' : ''));
      if (gate === 'blacklist') writeFileSync(join(f.root, 'data', 'blacklist.md'), '| localhost | 2026-03-01 | domain | Fixture host |\n');
      mkdirSync(join(f.batch, 'tracker-additions'));
      writeFileSync(join(f.batch, 'tracker-additions', '1.tsv'), 'fictional row\n');
      const result = f.run('--retry-failed', '--max-retries', '9');
      assert.equal(result.status, 0, describeSpawn(result));
      assert.equal(stateRow(f.state(), 1)[2], 'needs_confirmation');
      assert.match(stateRow(f.state(), 1)[7], new RegExp(`^${gate}`));
      assert.equal(existsSync(report), true, `${gate}: the report of ${owner} was moved aside`);
      assert.equal(existsSync(join(f.batch, 'tracker-additions', '1.tsv')), false);
    } finally { rmSync(f.root, { recursive: true, force: true }); }
  }
});

test('an aggregator row that is also blacklisted is held with the blacklist reason', () => {
  const f = runnerFixture({ url: 'https://www.indeed.com/viewjob?jk=abc' });
  try {
    writeFileSync(join(f.workBatch, 'batch-input.tsv'),
      'id\turl\tsource\tnotes\n1\thttps://www.indeed.com/viewjob?jk=abc\ttest\tFabrikam - Lab Technician\n');
    mkdirSync(join(f.root, 'data'));
    writeFileSync(join(f.root, 'data', 'blacklist.md'),
      '| Fabrikam | 2026-01-31 | company | fictional reason |\n');
    const result = f.run();
    assert.equal(result.status, 0, describeSpawn(result));
    const row = stateRow(f.state(), 1);
    assert.equal(row[2], 'needs_confirmation');
    assert.match(row[7], /^blacklist "Fabrikam"/);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('an employer URL is not blocked by the gate: the runner goes on to reserve a report number', () => {
  const f = runnerFixture({ url: 'http://localhost/jobs/1' });
  try {
    const result = f.run();
    assert.match(result.stdout + result.stderr, /Report-number reservation failed/, describeSpawn(result));
    assert.doesNotMatch(f.state(), /aggregator/);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

// rc 2 tells the operator to stop and repair state. The parallel collectors
// must not let a later child's ordinary failure replace it.
for (const [label, ids] of [['the scheduling loop', [1, 2, 3]], ['the final wait', [1, 2]]]) {
  test(`a parallel run keeps rc 2 when a later child returns 1 (${label})`, () => {
    const f = runnerFixture({ url: 'http://localhost/jobs/1' });
    try {
      const runner = join(f.batch, 'batch-runner.sh');
      const source = readFileSync(runner, 'utf8');
      const entry = '\nmain "$@"\n';
      assert.ok(source.endsWith(entry), 'the runner still ends by calling main');
      const stub = '\nprocess_offer() { if [[ "$1" == "1" ]]; then return 2; fi; return 1; }\n';
      writeFileSync(runner, source.slice(0, -entry.length) + stub + entry);
      writeFileSync(join(f.workBatch, 'batch-input.tsv'),
        'id\turl\tsource\tnotes\n' + ids.map((id) => `${id}\thttp://localhost/jobs/${id}\ttest\tfirst\n`).join(''));
      const result = f.run('--parallel', '2');
      assert.match(result.stdout + result.stderr, /a parallel worker failed fatally/, describeSpawn(result));
      assert.equal(result.status, 2, describeSpawn(result));
    } finally { rmSync(f.root, { recursive: true, force: true }); }
  });
}
