import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { getBash, rmSync, installHeadlessLaunch } from './helpers.mjs';

const source = readFileSync(new URL('../batch/batch-runner.sh', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const functions = source.slice(source.indexOf('is_rate_limit_log() {'), source.indexOf('reserve_report_num_unlocked() {'));
const validation = source.slice(source.indexOf('if ! [[ "$RATE_LIMIT_SLEEP"'), source.indexOf('if ! is_decimal_number "$MIN_SCORE"'));
const loop = source.slice(source.indexOf('  local exit_code=0\n  local terminal_failure_recorded'), source.indexOf('  # Cleanup resolved prompt'));
assert.match(functions, /rate_limit_delay\(\)/);
assert.match(loop, /retry_delay=\$\(rate_limit_delay/);

// Execute the actual shell helper/retry loop, with only external workers,
// sleeping and state I/O stubbed. No real provider calls or wall-clock waits.
function fixture(run) {
  const dir = mkdtempSync(join(tmpdir(), 'batch-backoff-'));
  try {
    const invoke = (script, env = {}) => {
      writeFileSync(join(dir, 'run.sh'), `set -euo pipefail\n${script}\n`);
      return execFileSync(getBash(), ['run.sh'], {
        cwd: dir, env: { ...process.env, ...env }, encoding: 'utf8', timeout: 30000,
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim();
    };
    run({ dir, invoke });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('adaptive delays grow, saturate, honor small caps and remain within jitter bounds', () => fixture(({ invoke }) => {
  const output = invoke(`${functions}
    : > worker.log
    for RATE_LIMIT_SLEEP in 1 8 30 31 300 2147483647; do
      for retry in 0 1 2 3 4 1000000; do
        for sample in 1 2 3 4 5; do
          # Called in place, not captured: a $(...) per sample is a process per
          # sample, and 180 of those alone outlasted this fixture's timeout on a
          # Windows machine where a process start costs tens of milliseconds.
          printf '%s %s ' "$RATE_LIMIT_SLEEP" "$retry"
          rate_limit_delay worker.log "$retry"
        done
      done
    done`);
  for (const line of output.split('\n')) {
    const [cap, retry, delay] = line.split(' ').map(Number);
    const nominal = Math.min(cap, Math.min(30, cap) * 2 ** retry);
    assert.ok(delay >= nominal && delay <= Math.min(cap, Math.floor(nominal * 1.2)), line);
  }
}));

test('Retry-After accepts only complete integer headers and never evaluates log text', () => fixture(({ dir, invoke }) => {
  for (const [log, low, high] of [
    ['Retry-After: 1', 30, 36],
    ['Retry-After: 0', 30, 36],
    [' \trEtRy-AfTeR: 00080\r\n', 80, 96],
    ['Retry-After: 80\nRetry-After: 40', 80, 96],
    ['Retry-After: 300', 300, 300],
    ['Retry-After: 301', 'pause', 'pause'],
    [`Retry-After: ${'9'.repeat(400)}`, 'pause', 'pause'],
    ['Retry-After: 301\nRetry-After: 1', 'pause', 'pause'],
    ...['-1', '+2', '1.5', '1e2', 'Wed, 21 Oct 2015 07:28:00 GMT', '8 seconds',
      '$(touch injected)', '`touch injected`', 'x[$(touch injected)]', '80; touch injected', ''].map(value => [`Retry-After: ${value}`, 120, 144]),
    ['text Retry-After: 80', 120, 144],
    ['{"Retry-After":80}', 120, 144],
    ['', 120, 144],
  ]) {
    writeFileSync(join(dir, 'worker.log'), log);
    const result = invoke(`${functions}\nRATE_LIMIT_SLEEP=300\nrate_limit_delay worker.log 2`);
    if (low === 'pause') assert.equal(result, 'pause', log);
    else assert.ok(Number(result) >= low && Number(result) <= high, `${log}: ${result}`);
    assert.equal(existsSync(join(dir, 'injected')), false);
  }
}));

test('ceiling validation normalizes decimal zeros and rejects unsafe or overflowing values', () => fixture(({ invoke }) => {
  for (const [value, expected] of [['000', '0'], ['008', '8'], ['0300', '300'], ['2147483647', '2147483647']]) {
    assert.equal(invoke(`${validation}\nprintf '%s' "$RATE_LIMIT_SLEEP"`, { RATE_LIMIT_SLEEP: value }), expected);
  }
  for (const value of ['2147483648', '999999999999999999999999', '-1', '1.5', '1+2', '$(touch injected)']) {
    assert.throws(() => invoke(validation, { RATE_LIMIT_SLEEP: value }), /Command failed/);
  }
}));

function runLoop({ invoke, dir }, {
  cap = 300,
  retries = 0,
  max = 2,
  log = '429',
  successAfter = 99,
  cli = 'claude',
  secondLog = log,
  // An omitted path would search /001-*.md, and an inherited REPORTS_DIR
  // would quarantine the developer's files. Every run stays in the fixture.
  reports = join(dir, 'reports'),
  tracker = join(dir, 'tracker'),
  logs = join(dir, 'logs'),
} = {}) {
  writeFileSync(join(dir, 'first.log'), log);
  writeFileSync(join(dir, 'second.log'), secondLog);
  mkdirSync(reports, { recursive: true });
  mkdirSync(tracker, { recursive: true });
  mkdirSync(logs, { recursive: true });
  const quarantineAt = source.indexOf('quarantine_attempt_artifacts() {');
  const quarantine = source.slice(quarantineAt, source.indexOf('\n# Retry wrapper', quarantineAt));
  return invoke(`${functions}
    ${quarantine}
    RATE_LIMIT_SLEEP=${cap}
    MAX_RETRIES=${max}
    CLI=${cli}
    PAUSE_FILE=pause.tsv
    THROTTLE_FILE=throttle.marker
    BATCH_PAUSED=false
    REPORTS_DIR='${reports}'
    TRACKER_DIR='${tracker}'
    LOGS_DIR='${logs}'
    calls=0
    claude() {
      calls=$((calls + 1))
      if (( calls > ${successAfter} )); then return 0; fi
      if (( calls == 1 )); then cat first.log; else cat second.log; fi
      return 1
    }
    qwen() { claude; }
    grok() { claude; }
    run_worker() { "$@"; }
    sleep() { printf 'SLEEP:%s\n' "$1"; }
    update_state_retrying() { printf 'STATE:%s:%s:%s\n' "$3" "$8" "$9"; }
    worker() {
      local retries=${retries} id=1 url=https://example.com started_at=start report_num=001 log_file=worker.log
      # The runner gets this argv from lib/headless-launch.mjs; here the
      # command is the shell function standing in for the CLI.
      local -a worker_argv=("$CLI")
      ${loop}
      printf 'END:%s:%s:%s:%s\n' "$calls" "$retries" "$terminal_failure_recorded" "$exit_code"
    }
    worker`);
}

test('retry loop records actual waits, enforces retry budget, and ignores stale headers', () => fixture(ctx => {
  const out = runLoop(ctx, { log: '429\nRetry-After: 80', secondLog: '429' });
  const sleeps = [...out.matchAll(/SLEEP:(\d+)/g)].map(m => Number(m[1]));
  assert.equal(sleeps.length, 2);
  assert.ok(sleeps[0] >= 80 && sleeps[0] <= 96);
  assert.ok(sleeps[1] >= 60 && sleeps[1] <= 72);
  sleeps.forEach((delay, i) => assert.ok(out.includes(`STATE:rate_limited:rate-limit; retrying after ${delay}s:${i + 1}`)));
  assert.match(out, /END:3:2:false:1/);
  assert.match(runLoop(ctx, { retries: 1, successAfter: 1 }), /END:2:2:false:0/);
  const exhausted = runLoop(ctx, { max: 0 });
  assert.doesNotMatch(exhausted, /SLEEP:/);
  assert.match(exhausted, /END:1:0:false:1/);
}));

// A session pause stops the whole batch and keeps the retry count. If a
// failure that only mentions a limit counted, every --resume-paused would
// pause on it again. Only Claude Code's own limits count.
test('only a Claude Code session or usage limit counts as a session limit', () => fixture(({ dir, invoke }) => {
  const cases = [
    ['Claude AI usage limit reached|1767225600', true],
    ['5-hour limit reached ∙ resets 3pm', true],
    ["You've hit your session limit · resets 12:30pm (Asia/Taipei)", true],
    ["You've hit your usage limit", true],
    // Current Claude Code starts the line with "You've hit your" or "You've
    // reached your" and the limit's name, which changes with plan and model.
    ["You've hit your weekly limit · resets Dec 29, 9am (America/New_York)", true],
    ["You've hit your Sonnet limit · resets Dec 29, 9am (America/New_York) · progress saved", true],
    ["You've reached your Fable limit. Switch to another model", true],
    ["You've hit your org's monthly spend limit · ask your admin to raise it", true],
    ["You've hit your channel's monthly spend limit.", true],
    ["You've hit your team's shared budget. /model to switch models.", true],
    ["You're out of usage credits. Switch to another model", true],
    ["You're out of extra usage", true],
    ['Your org is out of usage', true],
    ['Fable 5 requires usage credits.', true],
    ['Opus 5.5 requires usage credits.', true],
    ['Opus 5. Fast mode requires usage credits.', false],
    ['Fable limit reached · continuing on Opus uses usage credits, and the prompt to confirm went unanswered', true],
    ['You’ve hit your limit · resets Dec 29, 9am (Europe/Berlin) · progress saved', true],
    ['Error: tool crashed\r\nYou\'ve hit your Opus limit · resets Dec 29, 9am (Asia/Tokyo)\r\n', true],
    ["The posting says: when you've hit your credit limit, call support.", false],
    ['Context limit reached · /compact or /clear to continue', false],
    ['API Error: 429 {"type":"error","error":{"type":"billing_error","message":"spend limit reached (daily; resets 2026-08-08 00:00 UTC)"}}', true],
    ["Error: the role owns disputes when a customer's credit limit reached zero", false],
    ['Error: context limit reached', false],
    ['Error: rate limit reached for the posting page, retrying with the API', false],
  ];
  cases.forEach(([log], i) => writeFileSync(join(dir, `case-${i}.log`), log));
  const output = invoke(`${functions}
    for (( i = 0; i < ${cases.length}; i++ )); do
      if is_session_limit_log "case-$i.log"; then echo yes; else echo no; fi
    done`);
  assert.deepEqual(
    output.split('\n').map((verdict, i) => [cases[i][0], verdict === 'yes']),
    cases,
  );
}));

test('a failed worker whose log only mentions a limit does not pause the batch', () => fixture(ctx => {
  for (const log of ['Error: context limit reached', 'The posting says: before the credit limit reached notice.\nError: tool crashed']) {
    const out = runLoop(ctx, { log });
    assert.doesNotMatch(out, /paused_rate_limit|SLEEP:/, log);
    assert.match(out, /END:1:0:false:1/, log);
  }
}));

test('zero, over-cap and session pauses preserve retries and use the existing pause marker', () => fixture(ctx => {
  for (const options of [{ cap: 0 }, { log: '429\nRetry-After: 301' }, { log: 'session limit' }, { log: "You've hit your weekly limit · resets Dec 29, 9am (America/New_York)" }]) {
    const out = runLoop(ctx, { ...options, retries: 1 });
    assert.doesNotMatch(out, /SLEEP:/);
    assert.match(out, /STATE:paused_rate_limit:.*:1/);
    assert.match(out, /END:1:1:true:1/);
    assert.match(readFileSync(join(ctx.dir, 'pause.tsv'), 'utf8'), /^1\t001\t/);
  }
}));

test('successful, non-rate-limit and non-Claude workers do not back off', () => fixture(ctx => {
  for (const options of [{ successAfter: 0 }, { log: 'unrelated failure' }, { cli: 'qwen' }]) {
    const out = runLoop(ctx, options);
    assert.doesNotMatch(out, /SLEEP:|STATE:/);
    assert.match(out, /END:1:0:false:/);
  }
}));

test('a grok 429 pauses and retries the same way claude does', () => fixture(ctx => {
  const paused = runLoop(ctx, { cli: 'grok', cap: 0, log: '429 rate limit exceeded' });
  assert.doesNotMatch(paused, /SLEEP:/);
  assert.match(paused, /STATE:paused_rate_limit/);
  assert.match(paused, /END:1:0:true:1/);
  assert.match(readFileSync(join(ctx.dir, 'pause.tsv'), 'utf8'), /^1\t001\t/);

  const retried = runLoop(ctx, { cli: 'grok', log: '429 rate limit exceeded' });
  const sleeps = [...retried.matchAll(/SLEEP:(\d+)/g)].map(match => Number(match[1]));
  assert.equal(sleeps.length, 2);
  assert.match(retried, /STATE:rate_limited:rate-limit; retrying after/);
  assert.match(retried, /END:3:2:false:1/);
}));

test('full runner resumes persisted retries and schedules paused rows only with --resume-paused', () => fixture(({ dir, invoke }) => {
  mkdirSync(join(dir, 'batch'));
  writeFileSync(join(dir, 'batch/batch-runner.sh'), source);
  installHeadlessLaunch(dir);
  writeFileSync(join(dir, 'batch/batch-prompt.md'), 'Fixture prompt');
  writeFileSync(join(dir, 'batch/batch-input.tsv'), 'id\turl\tsource\tnotes\n1\thttps://example.com/job\ttest\tfixture\n');
  // Isolate report allocation and post-run integrations; use the real runner's
  // argument parsing, scheduling, state reads/writes, process_offer and backoff.
  writeFileSync(join(dir, 'reserve-report-num.mjs'), 'if (!process.argv.includes("--release")) console.log("001");\n');
  for (const script of ['merge-tracker', 'reconcile-pipeline', 'verify-pipeline']) {
    writeFileSync(join(dir, `${script}.mjs`), '// No external integrations in this fixture.\n');
  }
  const stateFile = join(dir, 'batch/batch-state.tsv');
  for (const [status, resume, scheduled] of [
    ['rate_limited', false, true],
    ['paused_rate_limit', false, false],
    ['paused_rate_limit', true, true],
  ]) {
    const state = 'id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\tscore\terror\tretries\n'
      + `1\thttps://example.com/job\t${status}\tstart\tend\t001\t-\t429\t1\n`;
    writeFileSync(stateFile, state);
    const output = invoke(`
      : > calls.log
      claude() { echo called >> calls.log; echo '429 Too Many Requests'; return 1; }
      curl() { return 1; }
      sleep() {
        printf 'SLEEP:%s\n' "$1"
        cp batch/batch-state.tsv sleeping-state.tsv
      }
      source batch/batch-runner.sh --model fixture ${resume ? '--resume-paused' : ''}`);
    const calls = readFileSync(join(dir, 'calls.log'), 'utf8').trim();
    if (!scheduled) {
      assert.equal(calls, '');
      assert.doesNotMatch(output, /SLEEP:/);
      assert.equal(readFileSync(stateFile, 'utf8'), state);
      continue;
    }
    assert.equal(calls.split('\n').length, 2, status);
    const delays = [...output.matchAll(/SLEEP:(\d+)/g)].map(m => Number(m[1]));
    assert.equal(delays.length, 1, output);
    assert.ok(delays[0] >= 60 && delays[0] <= 72, output);
    const sleeping = readFileSync(join(dir, 'sleeping-state.tsv'), 'utf8').trim().split('\n')[1].split('\t');
    assert.equal(sleeping[2], 'rate_limited');
    assert.equal(sleeping[7], `rate-limit; retrying after ${delays[0]}s`);
    assert.equal(sleeping[8], '2');
    const final = readFileSync(stateFile, 'utf8').trim().split('\n')[1].split('\t');
    assert.equal(final[2], 'failed');
    assert.equal(final[8], '2');
  }
}));

// An outage, an expired login or a broken install fails every offer in the
// worker CLI, and each failure spends one of that offer's retries. After
// WORKER_FAILURE_STREAK in a row the run stops starting offers and leaves the
// rest pending.
test('three offers in a row failing in the worker CLI stop the run; the rest stay pending', () => fixture(({ dir, invoke }) => {
  mkdirSync(join(dir, 'batch'));
  writeFileSync(join(dir, 'batch/batch-runner.sh'), source);
  installHeadlessLaunch(dir);
  writeFileSync(join(dir, 'batch/batch-prompt.md'), 'Fixture prompt');
  writeFileSync(join(dir, 'reserve-report-num.mjs'), [
    'import { readFileSync, writeFileSync } from "node:fs";',
    'if (!process.argv.includes("--release")) {',
    '  let n = 0; try { n = Number(readFileSync("report-counter", "utf8")); } catch {}',
    '  writeFileSync("report-counter", String(n + 1));',
    '  console.log(String(n + 1).padStart(3, "0"));',
    '}',
  ].join('\n'));
  for (const script of ['merge-tracker', 'reconcile-pipeline', 'verify-pipeline']) {
    writeFileSync(join(dir, `${script}.mjs`), '// No external integrations in this fixture.\n');
  }
  // The merge says what it found, so a test can tell what was moved before it.
  writeFileSync(join(dir, 'merge-tracker.mjs'), [
    'import { existsSync, readdirSync } from "node:fs";',
    'const additions = "batch/tracker-additions";',
    'console.log(`merge sees: ${existsSync(additions) ? readdirSync(additions).join(" ") : ""}`);',
  ].join('\n'));
  const stateFile = join(dir, 'batch/batch-state.tsv');
  const run = ({ offers, ids = Array.from({ length: offers }, (_, i) => i + 1), acts, args = '', setup = '', state = [] }) => {
    writeFileSync(join(dir, 'batch/batch-input.tsv'), 'id\turl\tsource\tnotes\n'
      + ids.map(id => `${id}\thttps://example.com/job/${id}\ttest\tfixture\n`).join(''));
    rmSync(stateFile, { force: true });
    if (state.length) writeFileSync(stateFile, ['id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\tscore\terror\tretries', ...state, ''].join('\n'));
    rmSync(join(dir, 'report-counter'), { force: true });
    writeFileSync(join(dir, 'acts'), acts.join('\n') + '\n');
    const output = invoke(`
      : > calls.log
      claude() {
        local n act
        n=$(( $(wc -l < calls.log) + 1 ))
        echo called >> calls.log
        act=$(sed -n "\${n}p" acts)
        # A parallel run starts its workers in no fixed order, so this one goes by offer.
        [[ -z "\${DECLINED:-}" || "$*" != *"Batch ID: $DECLINED"* ]] || act=\${DECLINED_ACT:-decline}
        case "$act" in
          decline) printf '%s\\n' '\`\`\`json' '{"status":"failed","error":"could not read the posting"}' '\`\`\`'; return 0 ;;
          pause)
            for _ in {1..600}; do [[ ! -f all-started ]] || break; command sleep 0.05; done
            echo "You've hit your session limit"; return 1 ;;
          row) echo row > batch/tracker-additions/1.tsv; echo 'Login expired'; return 1 ;;
          finish)
            echo report > "reports/$(printf '%03d' "$(cat report-counter)")-role.md"
            echo finished > batch/tracker-additions/1.tsv
            printf '%s\\n' '\`\`\`json' '{"status":"completed","score":4.2,"error":null}' '\`\`\`'; return 0 ;;
          *) echo 'Login expired · Run /login to sign in again, or re-authenticate your Anthropic profile'; return 1 ;;
        esac
      }
      curl() { return 1; }
      # sleep is stubbed, so the worker-timeout watchdog would count its
      # seconds in no time; --worker-timeout 0 turns it off.
      sleep() { :; }
      ${setup}
      source batch/batch-runner.sh --model fixture --worker-timeout 0 ${args}`);
    const calls = readFileSync(join(dir, 'calls.log'), 'utf8').trim().split('\n').filter(Boolean).length;
    const rows = readFileSync(stateFile, 'utf8').trim().split('\n').slice(1).map(l => l.split('\t'));
    return { output, calls, rows };
  };

  const outage = run({ offers: 5, acts: Array(5).fill('outage'), args: '--parallel 1' });
  assert.equal(outage.calls, 3, outage.output);
  assert.match(outage.output, /=== Stopped: the claude CLI failed on 3 offers in a row \(last #3,/);
  assert.doesNotMatch(outage.output, /order is approximate/, 'one worker at a time has a known order');
  assert.match(outage.output, /Batch Summary[\s\S]*=== Stopped: the claude CLI failed/, 'the stop is repeated after the summary');
  assert.deepEqual(outage.rows.map(r => [r[0], r[2], r[8]]), [['1', 'failed', '1'], ['2', 'failed', '1'], ['3', 'failed', '1']],
    'offers 4 and 5 were never started');

  // A declined offer is not a worker CLI failure: it ends the run of failures.
  const mixed = run({ offers: 4, acts: ['outage', 'outage', 'decline', 'outage'], args: '--parallel 1' });
  assert.equal(mixed.calls, 4, mixed.output);
  assert.doesNotMatch(mixed.output, /=== Stopped:/);

  // In parallel, the workers already running when the third failure comes in
  // still finish: at most WORKER_FAILURE_STREAK + parallel - 1 offers start.
  const parallel = run({ offers: 6, acts: Array(6).fill('outage'), args: '--parallel 2' });
  assert.match(parallel.output, /=== Stopped: the claude CLI failed on 3 offers in a row .* this order is approximate\./, parallel.output);
  assert.ok(parallel.calls >= 3 && parallel.calls <= 4, `${parallel.calls} workers started`);
  assert.ok(parallel.rows.length <= 4, 'the run stopped starting offers');

  // A worker hands a CLI failure to the scheduler as its exit status, which is
  // not a fatal one: two failures collected after the last launch still merge.
  const drained = run({ offers: 2, acts: ['outage', 'outage'], args: '--parallel 3' });
  assert.equal(drained.calls, 2, drained.output);
  assert.match(drained.output, /=== Merging tracker additions ===[\s\S]*Batch Summary/);
  assert.doesNotMatch(drained.output, /=== Stopped:/);

  // One pass can collect an offer that did not fail along with three failures.
  // It counts first wherever it was launched, so it neither hides the third
  // failure nor changes the count the notice repeats after the summary.
  // kill -0 reports every worker as running until all four have started, then
  // waits for them to finish, so one pass collects them all.
  // An offer that paused in that pass is left out of a plain rerun, so the
  // notice names --resume-paused as well. The pausing worker waits for the
  // pass to start: an earlier pass would see its pause and stop for that.
  for (const [declined, last, act] of [[2, 4, 'decline'], [4, 3, 'decline'], [4, 3, 'pause']]) {
    const samePass = run({ offers: 5, acts: Array(5).fill('outage'), args: '--parallel 4', setup: `
      DECLINED=${declined}
      DECLINED_ACT=${act}
      FOUR_FINISHED=
      rm -f all-started
      kill() {
        local p
        if [[ -z "$FOUR_FINISHED" && "$1" == -0 && " \${pids[*]-} " == *" $2 "* ]]; then
          [[ \${#pids[@]} == 4 && "$2" == "\${pids[0]}" ]] || return 0
          : > all-started
          for p in "\${pids[@]}"; do while builtin kill -0 "$p" 2>/dev/null; do command sleep 0.05; done; done
          FOUR_FINISHED=1
        fi
        builtin kill "$@"
      }` });
    assert.equal(samePass.calls, 4, samePass.output);
    assert.deepEqual(samePass.output.match(/failed on \d+ offers in a row \(last #\d+/g),
      Array(2).fill(`failed on 3 offers in a row (last #${last}`), samePass.output);
    const paused = act === 'pause';
    assert.equal(samePass.rows.find(r => r[0] === String(declined))[2], paused ? 'paused_rate_limit' : 'failed', samePass.output);
    assert.equal(samePass.output.match(/=== Stopped:.*\n=== .*--resume-paused/g)?.length ?? 0, paused ? 2 : 0, samePass.output);
  }

  // The merge takes every waiting row, and only starting an offer again moves
  // aside what its last attempt left. So a run that stops before an offer that
  // was cut off, or that failed with a row waiting, merges nothing and leaves
  // every file where it is. Offer 6 finished: its row waits as well.
  const additions = join(dir, 'batch/tracker-additions');
  const quarantine = join(dir, 'batch/logs/quarantine');
  const report = join(dir, 'reports/905-role.md');
  mkdirSync(join(dir, 'reports'), { recursive: true });
  const finished = '6\thttps://example.com/job/6\tcompleted\t-\t-\t906\t4.2\t-\t0';
  const skipped = '8\thttps://example.com/job/8\tskipped\t-\t-\t908\t-\tdealbreaker: "rule"\t0';
  const earlier = (status, files) => {
    for (const d of [additions, quarantine]) rmSync(d, { recursive: true, force: true });
    mkdirSync(additions, { recursive: true });
    for (const f of ['6.tsv', ...files]) writeFileSync(join(additions, f), 'row\n');
    writeFileSync(report, 'report\n');
    return [`5\thttps://example.com/job/5\t${status}\t-\t-\t905\t-\t-\t1`, finished, skipped];
  };
  for (const [status, files, parallel] of [
    ['processing', ['5.tsv'], 1],
    // No row yet, but its worker may have outlived the earlier run.
    ['processing', [], 2],
    ['rate_limited', [], 1],
    ['failed', ['5.tsv'], 1],
    ['failed', ['905-role.tsv'], 1],
  ]) {
    const label = `${status} with ${files.join() || 'no row'} at --parallel ${parallel}`;
    const held = run({ ids: parallel > 1 ? [1, 2, 3, 4, 5, 6] : [1, 2, 3, 5, 6], acts: Array(4).fill('outage'), args: `--parallel ${parallel}`, state: earlier(status, files) });
    assert.doesNotMatch(held.output, /merge sees/, `${label}\n${held.output}`);
    assert.equal(held.output.match(/=== Results not merged yet: .* offer #5 was cut off or failed.* with --max-retries 2 or higher and without --limit, .*--retry-failed or --resume-paused, .* keep .*batch-state\.tsv /g)?.length, 2, `${label}\n${held.output}`);
    assert.deepEqual(readdirSync(additions).sort(), [...files, '6.tsv'].sort(), label);
    assert.ok(existsSync(report) && !existsSync(quarantine), `${label}: nothing is moved`);
    assert.equal(held.rows.find(r => r[0] === '5')[2], status, label);
    assert.match(held.output, /^Dealbreaker skips: 1 \(SKIP rows not merged yet;/m, label);

    // The next run gets to offer 5, sets its leftovers aside and merges.
    if (!files.includes('5.tsv')) continue;
    const next = run({ ids: [5, 6], acts: ['decline'], args: '--parallel 1', state: held.rows.map(r => r.join('\t')) });
    assert.match(next.output, /^merge sees: 6\.tsv$/m, `${label}\n${next.output}`);
    assert.doesNotMatch(next.output, /not merged yet/, label);
  }

  // Only --resume-paused gets to a paused offer.
  const paused = run({ ids: [1, 2, 3, 5], acts: Array(3).fill('outage'), args: '--parallel 1 --resume-paused',
    state: [1, 2, 3].map(id => `${id}\thttps://example.com/job/${id}\tpaused_rate_limit\t-\t-\t-\t-\t-\t0`).concat(earlier('paused_rate_limit', ['5.tsv'])) });
  assert.match(paused.output, /offer #5 was cut off or failed.* with --resume-paused and without --limit, --company or --start-from, /, paused.output);

  // A failed offer with no row waiting has nothing the merge could take.
  const rowless = run({ ids: [1, 2, 3, 5, 6], acts: Array(3).fill('outage'), args: '--parallel 1', state: earlier('failed', []) });
  assert.match(rowless.output, /=== Stopped:[\s\S]*^merge sees: 6\.tsv$/m, rowless.output);
  assert.doesNotMatch(rowless.output, /Results not merged yet/);

  // The input lists offer 1 twice. The run finishes the first copy and stops
  // before the second, so the result waiting to merge is this run's own.
  rmSync(additions, { recursive: true, force: true });
  const twice = run({ ids: [1, 2, 3, 4, 1], acts: ['finish', 'outage', 'outage', 'outage', 'outage'], args: '--parallel 1' });
  assert.match(twice.output, /=== Stopped:/, twice.output);
  assert.equal(twice.rows.find(r => r[0] === '1')[2], 'completed', twice.output);
  assert.match(twice.output, /^merge sees: 1\.tsv$/m, twice.output);

  // Here its first copy writes a row, fails and uses up its retries. The limit in
  // the notice gets the next run to it; the same limit would skip it and merge the row.
  rmSync(additions, { recursive: true, force: true });
  mkdirSync(additions, { recursive: true });
  const spent = run({ ids: [1, 2, 3, 1], acts: ['row', 'outage', 'outage'], args: '--parallel 1 --max-retries 1' });
  assert.doesNotMatch(spent.output, /merge sees/, spent.output);
  const limits = [...spent.output.matchAll(/offer #1 was cut off or failed.* with --max-retries (\d+) or higher /g)].map(m => m[1]);
  assert.deepEqual(limits, ['2', '2'], spent.output);
  const reached = run({ ids: [1, 2, 3, 1], acts: Array(4).fill('decline'), args: `--parallel 1 --max-retries ${limits[0]}`, state: spent.rows.map(r => r.join('\t')) });
  assert.match(reached.output, /^merge sees: *$/m, reached.output);
  assert.deepEqual(readdirSync(additions), [], reached.output);

  // The limit covers every offer the run did not start, not only the named one.
  const both = run({ ids: [1, 2, 3, 5, 1], acts: Array(3).fill('outage'), args: '--parallel 1 --max-retries 1', state: earlier('processing', ['5.tsv']) });
  assert.match(both.output, /offer #5 was cut off or failed.* instead of the same command, .* with --max-retries 2 or higher /, both.output);
}));

test('a pause moves the attempt aside before the batch can merge it', () => fixture(ctx => {
  const seed = (label) => {
    const reports = join(ctx.dir, `${label}-reports`);
    const tracker = join(ctx.dir, `${label}-tracker`);
    const logs = join(ctx.dir, `${label}-logs`);
    mkdirSync(reports);
    mkdirSync(tracker);
    mkdirSync(logs);
    writeFileSync(join(reports, '001-role.md'), 'report\n');
    writeFileSync(join(reports, '001-RESERVED.md'), 'reserved\n');
    writeFileSync(join(tracker, '1.tsv'), 'row\n');
    writeFileSync(join(tracker, '002-other.tsv'), 'other\n');
    return { reports, tracker, logs };
  };
  for (const [label, options, reason] of [
    ['session', { log: 'session limit' }, 'session-pause'],
    ['zero', { cap: 0, log: '429 rate limit exceeded' }, 'rate-pause'],
    ['over', { log: '429\nRetry-After: 301' }, 'rate-pause'],
  ]) {
    const dirs = seed(label);
    const out = runLoop(ctx, { cli: 'grok', ...options, ...dirs });
    assert.match(out, /STATE:paused_rate_limit/);
    assert.equal(existsSync(join(dirs.reports, '001-role.md')), false, label);
    assert.equal(readFileSync(join(dirs.reports, '001-RESERVED.md'), 'utf8'), 'reserved\n');
    assert.equal(existsSync(join(dirs.tracker, '1.tsv')), false, label);
    assert.equal(readFileSync(join(dirs.tracker, '002-other.tsv'), 'utf8'), 'other\n');
    assert.equal(readFileSync(join(dirs.logs, 'quarantine', `1-${reason}-001-role.md`), 'utf8'), 'report\n');
    assert.equal(readFileSync(join(dirs.logs, 'quarantine', `1-${reason}-1.tsv`), 'utf8'), 'row\n');
  }
}));

test('the rate-limit retry quarantines before it sleeps', () => {
  const rate = loop.slice(loop.indexOf('if is_rate_limit_log'));
  const retry = rate.slice(rate.indexOf('retries=$((retries + 1))'));
  const beforeSleep = retry.slice(0, retry.indexOf('sleep "$retry_delay"'));
  assert.match(beforeSleep, /quarantine_attempt_artifacts rate-retry/);
  assert.match(loop, /quarantine_attempt_artifacts match-retry/);
});

test('a rate-limit retry moves the failed report aside and leaves the reservation', () => fixture(({ dir, invoke }) => {
  const fnStart = source.indexOf('quarantine_attempt_artifacts() {');
  const fnEnd = source.indexOf('\n# Retry wrapper', fnStart);
  const fn = source.slice(fnStart, fnEnd);
  mkdirSync(join(dir, 'reports'));
  mkdirSync(join(dir, 'tracker'));
  mkdirSync(join(dir, 'logs'));
  writeFileSync(join(dir, 'reports', '001-role.md'), 'report\n');
  writeFileSync(join(dir, 'reports', '001-RESERVED.md'), 'reserved\n');
  writeFileSync(join(dir, 'tracker', '7.tsv'), 'row\n');
  writeFileSync(join(dir, 'tracker', '001-acme.tsv'), 'match\n');
  writeFileSync(join(dir, 'tracker', '002-other.tsv'), 'other\n');
  invoke(`${fn}
REPORTS_DIR='${dir}/reports'
TRACKER_DIR='${dir}/tracker'
LOGS_DIR='${dir}/logs'
report_num=001
id=7
quarantine_attempt_artifacts rate-retry`);
  assert.equal(existsSync(join(dir, 'reports', '001-role.md')), false);
  assert.equal(readFileSync(join(dir, 'reports', '001-RESERVED.md'), 'utf8'), 'reserved\n');
  assert.equal(existsSync(join(dir, 'tracker', '7.tsv')), false);
  assert.equal(existsSync(join(dir, 'tracker', '001-acme.tsv')), false);
  assert.equal(readFileSync(join(dir, 'tracker', '002-other.tsv'), 'utf8'), 'other\n');
  assert.equal(readFileSync(join(dir, 'logs', 'quarantine', '7-rate-retry-001-role.md'), 'utf8'), 'report\n');
  assert.equal(readFileSync(join(dir, 'logs', 'quarantine', '7-rate-retry-7.tsv'), 'utf8'), 'row\n');
  assert.equal(readFileSync(join(dir, 'logs', 'quarantine', '7-rate-retry-001-acme.tsv'), 'utf8'), 'match\n');
}));

// A 429 inside a longer number or an id (a request number, a request id, a
// posting id) is not a rate limit. Counted as one, the offer slept and
// retried instead of failing, and at --rate-limit-sleep 0 it paused the batch.
test('a 429 inside a longer number or id is not a rate limit', () => fixture(({ dir, invoke }) => {
  const cases = [
    ['429', true],
    ['API Error: Request rejected (429) · this may be a temporary capacity issue.', true],
    ['Error: 429 status code (no body)', true],
    ['HTTP/2 429\nRetry-After: 30', true],
    ['status=429, retrying', true],
    ['HTTP_429', true],
    ['Error: tool crashed on request #14291', false],
    ['Error: posting 4290 could not be read', false],
    ['Error: expected salary 1429000 did not parse', false],
    ['Error: request failed, "request_id":"req_011CV8a429bQ"', false],
    ['Error: posting 3f2a429c-1d0e could not be read', false],
  ];
  cases.forEach(([log], i) => writeFileSync(join(dir, `case-${i}.log`), log));
  const output = invoke(`${functions}
    for (( i = 0; i < ${cases.length}; i++ )); do
      if is_rate_limit_log "case-$i.log"; then echo yes; else echo no; fi
    done`);
  assert.deepEqual(
    output.split('\n').map((verdict, i) => [cases[i][0], verdict === 'yes']),
    cases,
  );
}));

test('a failed worker whose log only contains 429 inside a longer number neither retries nor pauses', () => fixture(ctx => {
  for (const cap of [300, 0]) {
    const out = runLoop(ctx, { cap, log: 'Error: tool crashed on request #14291' });
    assert.doesNotMatch(out, /rate_limited|paused_rate_limit|SLEEP:/, `cap ${cap}`);
    assert.match(out, /END:1:0:false:1/, `cap ${cap}`);
  }
}));

test('Claude Code overload lines count as a rate limit', () => fixture(({ dir, invoke }) => {
  const cases = [
    ['API Error: Repeated 529 Overloaded errors. The API is at capacity \u2014 this is usually temporary. Try again in a moment. If it persists, check https://status.claude.com.', true],
    ['Opus is experiencing high load. Switch to Sonnet.', true],
    ['Fable is experiencing high load. Switch to Sonnet.\r', true],
    ['Opus is experiencing high load, please use /model to switch to Sonnet', true],
    ['Fable is experiencing high load, please use /model to switch to Sonnet', true],
    ['API Error: 529 Overloaded. This is a server-side issue, usually temporary \u2014 try again in a moment.', true],
    ['API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}', true],
    ['API Error: 529 status code (no body). This is a server-side issue, usually temporary \u2014 try again in a moment.', true],
    ['API Error: 529 upstream at capacity. This is a server-side issue, usually temporary \u2014 try again in a moment.', true],
    ['API Error: Overloaded', true],
    ['API Error: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}', true],
    ['The support team is experiencing high load during launches.', false],
    ['Kubernetes is experiencing high load at peak hours.', false],
    ['The posting says Opus is experiencing high load. Switch to Sonnet.', false],
    ['The posting quotes "API Error: 529 Overloaded" from an outage.', false],
    ['Error: request #1529 overloaded the parser', false],
    ['The role: "map overloaded_error to retries, handle HTTP 529 Overloaded responses"', false],
    ['API Error: 5290 Overloaded', false],
    ['API Error: 500 Internal server error. This is a server-side issue, usually temporary \u2014 try again in a moment.', false],
  ];
  cases.forEach(([log], i) => writeFileSync(join(dir, `case-${i}.log`), log));
  const output = invoke(`${functions}
    for (( i = 0; i < ${cases.length}; i++ )); do
      if is_rate_limit_log "case-$i.log"; then echo yes; else echo no; fi
    done`);
  assert.deepEqual(
    output.split('\n').map((verdict, i) => [cases[i][0], verdict === 'yes']),
    cases,
  );
}));

test('a worker that stops on overload waits and retries, or pauses at --rate-limit-sleep 0', () => fixture(ctx => {
  for (const log of [
    'API Error: Repeated 529 Overloaded errors. The API is at capacity \u2014 this is usually temporary. Try again in a moment.',
    'Opus is experiencing high load. Switch to Sonnet.',
  ]) {
    rmSync(join(ctx.dir, 'throttle.marker'), { force: true });
    const retried = runLoop(ctx, { log });
    assert.ok(existsSync(join(ctx.dir, 'throttle.marker')), `a parallel run drops to one worker: ${log}`);
    assert.match(retried, /Rate limited \(attempt 1\/2\)/, log);
    assert.match(retried, /SLEEP:\d+/, log);
    assert.match(retried, /END:3:2:false:1/, log);
    const paused = runLoop(ctx, { cap: 0, log });
    assert.doesNotMatch(paused, /SLEEP:/, log);
    assert.match(paused, /Rate limited and --rate-limit-sleep is 0/, log);
    assert.match(paused, /END:1:0:true:1/, log);
  }
}));
