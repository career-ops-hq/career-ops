import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, delimiter } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { ROOT, getBash, rmSync, installHeadlessLaunch } from './helpers.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';

// #8735: batch workers evaluated companies on the candidate's own
// data/blacklist.md. The runner now holds a matching posting before it
// reserves a report number or launches a worker, and the worker prompt checks
// the JD's company again (Step 1.4).

const read = (path) => readFileSync(join(ROOT, path), 'utf8').replace(/\r\n/g, '\n');
const TABLE = [
  '| Company | Since | Scope | Reason |',
  '|---------|-------|-------|--------|',
  '| Fabrikam | 2026-01-15 | company | Rescinded an offer |',
  '| contoso.test | 2026-02-01 | domain | Whole group is off the list |',
  '| localhost | 2026-03-01 | domain | Fixture host |',
].join('\n') + '\n';

// The runner fixture mirrors batch-runner-reserve-failure.test.mjs: the
// allocator always fails, so reaching it proves the gate let the posting
// through, and a held posting must never reach it.
function runnerFixture({ blacklist, notes = 'first', brokenResolver = false }) {
  const root = mkdtempSync(join(tmpdir(), 'batch-blacklist-run-'));
  const batch = join(root, 'batch');
  const bin = join(root, 'bin');
  mkdirSync(batch);
  mkdirSync(bin);
  copyFileSync(join(ROOT, 'batch/batch-runner.sh'), join(batch, 'batch-runner.sh'));
  installHeadlessLaunch(join(batch, '..'));
  // The gate imports the real matchers from the project root.
  const shim = (path) => `export * from ${JSON.stringify(pathToFileURL(join(ROOT, path)).href)};\n`;
  writeFileSync(join(root, 'scan.mjs'), shim('scan.mjs'));
  writeFileSync(join(root, 'lib', 'blocklist-path.mjs'), shim('lib/blocklist-path.mjs'));
  // A resolver that cannot load is the case where the gate must not guess.
  if (brokenResolver) writeFileSync(join(root, 'scan.mjs'), 'throw new Error("resolver unavailable");\n');
  writeFileSync(join(batch, 'company-scope.mjs'), shim('batch/company-scope.mjs'));
  writeFileSync(join(batch, 'batch-prompt.md'), 'Test prompt');
  // localhost is refused by the JD prefetch guard, so nothing touches the network.
  writeFileSync(join(batch, 'batch-input.tsv'), `id\turl\tsource\tnotes\n1\thttp://localhost/jobs/1\ttest\t${notes}\n`);
  if (blacklist) {
    mkdirSync(join(root, 'data'));
    writeFileSync(join(root, 'data', 'blacklist.md'), blacklist);
  }
  writeFileSync(join(root, 'reserve-report-num.mjs'), 'process.stderr.write("reserve-report-num: lock timeout\\n");\nprocess.exitCode = 1;\n');
  for (const name of ['merge-tracker.mjs', 'reconcile-pipeline.mjs', 'verify-pipeline.mjs']) {
    writeFileSync(join(root, name), '// stub: the merge steps are not under test\n');
  }
  const marker = join(root, 'worker-ran');
  writeFileSync(join(bin, 'claude'), `#!/usr/bin/env bash\necho ran > "${marker.replace(/\\/g, '/')}"\nexit 0\n`, { mode: 0o755 });
  const env = { ...process.env, PATH: bin + delimiter + process.env.PATH };
  env.CAREER_OPS_ROOT = root;
  delete env.CAREER_OPS_DATA_DIR;
  // The list the gate reads is the subject here, so the caller's own override
  // must not leak in; a test that wants one sets it in .env or on run().
  delete env.CAREER_OPS_BLOCKLIST;
  delete env.CAREER_OPS_BLACKLIST;
  return {
    root, batch, marker,
    run: (extraEnv = {}) => spawnSync(getBash(), [join(batch, 'batch-runner.sh'), '--model', 'test-model'], { encoding: 'utf8', timeout: 60000, env: { ...env, ...extraEnv } }),
    state: () => {
      const path = join(batch, 'batch-state.tsv');
      return existsSync(path) ? readFileSync(path, 'utf8') : '';
    },
    artifacts: () => ['reports', 'output', 'batch/tracker-additions']
      .flatMap((d) => (existsSync(join(root, d)) ? readdirSync(join(root, d)) : [])),
  };
}

const stateRow = (state, id) => state.split('\n').find((line) => line.startsWith(`${id}\t`))?.split('\t');

for (const [scope, opts, entry] of [
  ['domain', { blacklist: TABLE }, 'localhost'],
  ['company', { blacklist: TABLE.replace(/^\| localhost .*\n/m, ''), notes: 'Fabrikam - Staff Engineer' }, 'Fabrikam'],
]) {
  test(`a ${scope}-scope hit holds the posting with no report number, worker or artifact`, () => {
    const f = runnerFixture(opts);
    try {
      const result = f.run();
      assert.ifError(result.error);
      const output = result.stdout + result.stderr;
      assert.equal(result.status, 0, describeSpawn(result));
      assert.doesNotMatch(output, /Report-number reservation/, 'the held posting reached the allocator');
      assert.equal(existsSync(f.marker), false, 'a worker was launched for a blacklisted posting');
      assert.deepEqual(f.artifacts(), []);
      const row = stateRow(f.state(), 1);
      assert.ok(row, `no state row:\n${f.state()}`);
      assert.equal(row[2], 'needs_confirmation');
      assert.equal(row[5], '-');
      assert.equal(row[6], '-');
      assert.match(row[7], new RegExp(`^blacklist "${entry}"`));
      assert.match(output, /Needs confirmation: http:\/\/localhost\/jobs\/1 — blacklist/);

      const rerun = f.run();
      assert.match(rerun.stdout + rerun.stderr, /HOLD #1: needs confirmation/, 'a plain rerun must not release the hold');
      assert.equal(existsSync(f.marker), false);
    } finally { rmSync(f.root, { recursive: true, force: true }); }
  });
}

// scan.mjs loads DATA_ROOT/.env before it resolves the list, so an override that
// lives only there has to count for the runner too (#8638 review).
const HOLD_LIST = '| Company | Since | Scope | Reason |\n|---|---|---|---|\n| Fabrikam | 2026-01-15 | company | Rescinded an offer |\n';

function listFile(f, name, table) {
  mkdirSync(join(f.root, 'lists'), { recursive: true });
  const path = join(f.root, 'lists', name);
  writeFileSync(path, table);
  return path;
}

test('an override set only in DATA_ROOT/.env still holds the posting', () => {
  const f = runnerFixture({ blacklist: null, notes: 'Fabrikam - Staff Engineer' });
  try {
    const list = listFile(f, 'do-not-apply.md', HOLD_LIST);
    writeFileSync(join(f.root, '.env'), `CAREER_OPS_BLOCKLIST=${list}\n`);
    const result = f.run();
    assert.ifError(result.error);
    assert.equal(result.status, 0, describeSpawn(result));
    assert.doesNotMatch(result.stdout + result.stderr, /Report-number reservation/, 'the held posting reached the allocator');
    assert.equal(existsSync(f.marker), false, 'a worker was launched for a blacklisted posting');
    const row = stateRow(f.state(), 1);
    assert.ok(row, `no state row:\n${f.state()}`);
    assert.equal(row[2], 'needs_confirmation');
    assert.match(row[7], /^blacklist "Fabrikam"/);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('a list that cannot be resolved leaves the offer pending instead of falling back', () => {
  // The legacy filename is a guess, and a guess here means a company on the
  // candidate's own list is evaluated without a word (#8638 review). The offer
  // stays pending, exactly as a blacklist check that cannot run does.
  const f = runnerFixture({ blacklist: TABLE, notes: 'Fabrikam - Staff Engineer', brokenResolver: true });
  try {
    const result = f.run();
    assert.ifError(result.error);
    // The runner already treats a gate that cannot run as a fatal worker
    // failure, the same way it does a blacklist check that throws; what matters
    // here is that the offer is still pending and nothing guessed a filename.
    assert.equal(result.status, 1, describeSpawn(result));
    const output = result.stdout + result.stderr;
    assert.match(output, /Could not resolve the do-not-apply list for offer id=1/, describeSpawn(result));
    assert.doesNotMatch(output, /Report-number reservation/, 'the offer reached the allocator without the gate running');
    assert.equal(existsSync(f.marker), false, 'a worker was launched without the gate running');
    assert.doesNotMatch(f.state(), /needs_confirmation/, 'the runner fell back to the legacy filename and held on it');
    assert.equal(stateRow(f.state(), 1), undefined, 'the offer was recorded as handled');
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

// `[[ -f ]]` is false for both, so the runner took them for "no list".
for (const [what, make] of [
  ['a link to a file that is gone', (f, path) => symlinkSync(join(f.root, 'gone'), path, 'junction')],
  ['a folder', (f, path) => mkdirSync(path)],
]) {
  test(`a list that is ${what} leaves the offer pending instead of running without the gate`, () => {
    const f = runnerFixture({ blacklist: null, notes: 'Fabrikam - Staff Engineer' });
    try {
      mkdirSync(join(f.root, 'data'));
      make(f, join(f.root, 'data', 'blacklist.md'));
      const result = f.run();
      assert.ifError(result.error);
      assert.equal(result.status, 1, describeSpawn(result));
      const output = result.stdout + result.stderr;
      assert.match(output, /your do-not-apply list .*blacklist\.md cannot be read/, describeSpawn(result));
      assert.match(output, /Blacklist check failed for offer id=1/);
      assert.doesNotMatch(output, /Report-number reservation/, 'the offer reached the allocator without the gate running');
      assert.equal(existsSync(f.marker), false, 'a worker was launched without the gate running');
      assert.equal(stateRow(f.state(), 1), undefined, 'the offer was recorded as handled');
    } finally { rmSync(f.root, { recursive: true, force: true }); }
  });
}

test('the shell environment wins over DATA_ROOT/.env, the way dotenv leaves it', () => {
  const f = runnerFixture({ blacklist: null, notes: 'Fabrikam - Staff Engineer' });
  try {
    const quiet = listFile(f, 'empty.md', '| Company | Since | Scope | Reason |\n|---|---|---|---|\n');
    const held = listFile(f, 'do-not-apply.md', HOLD_LIST);
    writeFileSync(join(f.root, '.env'), `CAREER_OPS_BLOCKLIST=${quiet}\n`);
    const result = f.run({ CAREER_OPS_BLOCKLIST: held });
    assert.ifError(result.error);
    assert.equal(result.status, 0, describeSpawn(result));
    const row = stateRow(f.state(), 1);
    assert.ok(row, `no state row:\n${f.state()}`);
    assert.equal(row[2], 'needs_confirmation', 'the shell override was ignored in favour of .env');
    assert.match(row[7], /^blacklist "Fabrikam"/);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

for (const [name, opts] of [
  ['no data/blacklist.md means no gate', { blacklist: null, notes: 'Fabrikam - Staff Engineer' }],
  ['a domain rule never matches a lookalike host', { blacklist: '| Company | Since | Scope | Reason |\n|---|---|---|---|\n| calhost | 2026 | domain | x |\n' }],
  ['a company rule needs the same normalized company', { blacklist: TABLE.replace(/^\| localhost .*\n/m, ''), notes: 'Fabrikam Labs - Staff Engineer' }],
]) {
  test(`${name}: the runner goes on to reserve a report number`, () => {
    const f = runnerFixture(opts);
    try {
      const result = f.run();
      assert.ifError(result.error);
      assert.match(result.stdout + result.stderr, /Report-number reservation failed/, describeSpawn(result));
      assert.doesNotMatch(f.state(), /needs_confirmation/);
    } finally { rmSync(f.root, { recursive: true, force: true }); }
  });
}

test('a hold moves aside what an earlier failed attempt left, so the merge cannot pick it up', () => {
  const f = runnerFixture({ blacklist: TABLE });
  try {
    writeFileSync(join(f.batch, 'batch-state.tsv'),
      'id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\tscore\terror\tretries\n'
      + '1\thttp://localhost/jobs/1\tfailed\tstart\tend\t042\t-\tworker crashed\t1\n');
    mkdirSync(join(f.root, 'reports'));
    writeFileSync(join(f.root, 'reports', '042-fabrikam-2026-01-31.md'), '# Fictional report\n');
    mkdirSync(join(f.batch, 'tracker-additions'), { recursive: true });
    writeFileSync(join(f.batch, 'tracker-additions', '1.tsv'), 'fictional row\n');
    const result = f.run();
    assert.equal(result.status, 0, describeSpawn(result));
    assert.equal(stateRow(f.state(), 1)[2], 'needs_confirmation');
    assert.deepEqual(f.artifacts(), []);
    assert.deepEqual(readdirSync(join(f.batch, 'logs', 'quarantine')).sort(),
      ['1-blacklist-hold-042-fabrikam-2026-01-31.md', '1-blacklist-hold-1.tsv']);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('the hold line stays on one batch-state.tsv cell', () => {
  const f = runnerFixture({ blacklist: '| Company | Since | Scope | Reason |\n|---|---|---|---|\n| Fabrikam | 2026 | company | one\ttwo |\n', notes: 'Fabrikam' });
  try {
    f.run();
    const row = stateRow(f.state(), 1);
    assert.equal(row.length, 9, f.state());
    assert.equal(row[7], 'blacklist "Fabrikam" (since 2026): one two - rerun in a session with "evaluate anyway" to evaluate');
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('the worker prompts check the JD company before the agency gate and hand back reason "blacklist"', () => {
  for (const path of ['batch/batch-prompt.md', 'batch/batch-prompt-match.md']) {
    const prompt = read(path);
    const gate = prompt.indexOf('### Step 1.4 — Blacklist gate (#1742)');
    assert.ok(gate > prompt.indexOf('### Step 1 — Load the JD'), `${path}: Step 1.4 follows Step 1`);
    assert.ok(gate < prompt.indexOf('### Step 1.5 — Agency confirmation gate'), `${path}: Step 1.4 precedes Step 1.5`);
    const step = prompt.slice(gate, prompt.indexOf('### Step 1.5'));
    assert.match(step, /"reason": "blacklist"/, path);
    assert.match(step, /evaluate anyway/, path);
  }
});

// The runner's real result-handling code, as in batch-dealbreaker-skip.test.mjs.
test('a worker blacklist hand-back is recorded as a hold with its own question', () => {
  const runner = read('batch/batch-runner.sh');
  const start = runner.indexOf('    local worker_result_json\n');
  const end = runner.indexOf('\n  elif [[ "$terminal_failure_recorded"', start);
  assert.ok(start >= 0 && end > start, 'runner result-handling boundaries');
  const fn = (name) => runner.match(new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}`, 'm'))[0];
  const work = mkdtempSync(join(tmpdir(), 'batch-blacklist-result-'));
  try {
    const url = 'https://jobs.example.test/1';
    const question = 'Fabrikam is on your blacklist (since 2026-01-15): Rescinded an offer. Evaluate it anyway?';
    mkdirSync(join(work, 'reports'));
    writeFileSync(join(work, 'worker.log'), '```json\n' + JSON.stringify({
      status: 'needs_confirmation', reason: 'blacklist', id: '1', url, company: 'Fabrikam', question,
      report_num: '042', score: null, pdf: null, report: null, error: null,
    }) + '\n```\n');
    writeFileSync(join(work, 'result.sh'), `set -euo pipefail
cd "$(dirname "$0")"
REPORTS_DIR="$PWD/reports"
TRACKER_DIR="$PWD/tracker-additions"
LOGS_DIR="$PWD/logs"
DISCARD_LOG="$LOGS_DIR/discard.log"
mkdir -p "$TRACKER_DIR" "$LOGS_DIR"
log_file="$PWD/worker.log"
MAX_RETRIES=2
MIN_SCORE=0
RECOVERY_DIR="$PWD/recovery"
update_state() { printf '%s\\n' "$@" > state; }
append_recovery_record() { return 1; }
sleep() { :; }
${fn('update_state_retrying')}
${fn('has_report_file')}
${fn('log_discard')}
release_report_num() { printf '%s' "$1" > released; }
is_decimal_number() { [[ "$1" =~ ^[0-9]+([.][0-9]+)?$ ]]; }
handle_result() {
  local id=1 url=${url} started_at=start completed_at=end report_num=042 retries=0
${runner.slice(start, end)}
}
handle_result
`);
    const res = spawnSync(getBash(), [join(work, 'result.sh')], { encoding: 'utf8', timeout: 30000 });
    assert.equal(res.status, 0, describeSpawn(res));
    const fields = readFileSync(join(work, 'state'), 'utf8').trimEnd().split('\n');
    assert.equal(fields[2], 'needs_confirmation');
    assert.equal(fields[7], question);
    assert.equal(readFileSync(join(work, 'released'), 'utf8'), '042', 'the unused report number is released');
    assert.deepEqual(readdirSync(join(work, 'tracker-additions')), []);
    assert.deepEqual(readdirSync(join(work, 'reports')), []);
  } finally { rmSync(work, { recursive: true, force: true }); }
});
