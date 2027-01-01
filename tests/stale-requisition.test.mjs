import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ROOT, getBash, rmSync } from './helpers.mjs';
import { describeSpawn, exitedNonZero } from './helpers/describe-spawn.mjs';
import { postingDate, postingAgeDays } from '../posting-age.mjs';

// A requisition posted years ago is a dead posting that an aggregator or an ATS
// kept online, and its page still reads as active. The batch runner skips it
// whatever the page says, and a report never tells the reader to confirm that a
// posting is open.

const SRC = readFileSync(join(ROOT, 'batch/batch-runner.sh'), 'utf8').replace(/\r\n/g, '\n');

test('postingDate reads the labelled posting date in each common form', () => {
  assert.equal(postingDate('Job ID 12882\nPosted: 2020-05-28\nChicago'), '2020-05-28');
  assert.equal(postingDate('{"@type":"JobPosting","datePosted":"2020-05-28T10:00:00Z"}'), '2020-05-28');
  assert.equal(postingDate('Date posted: May 28, 2020'), '2020-05-28');
  assert.equal(postingDate('Posted on 5/28/2020 by recruiting'), '2020-05-28');
  assert.equal(postingDate('Posted 28 May 2020'), '2020-05-28');
});

test('postingDate takes the newest labelled date, so older prose never ages a current posting', () => {
  assert.equal(postingDate('Exam results posted 2020-01-02.\nDate posted: December 1, 2026'), '2026-12-01');
  assert.equal(postingDate('Posted: 2020-01-02\nPosted: 2026-12-01'), '2026-12-01');
});

test('postingDate ignores dates that are not the posting date', () => {
  assert.equal(postingDate('Application deadline: 2020-05-28'), null);
  assert.equal(postingDate('Founded in 1998. Copyright 2020.'), null);
  assert.equal(postingDate('Posted: soon'), null);
  assert.equal(postingDate('Posted: 2020-02-31'), null);
  assert.equal(postingDate(''), null);
});

test('postingAgeDays counts whole days to the given today', () => {
  assert.equal(postingAgeDays('Posted: 2026-12-01', '2026-12-15'), 14);
  assert.equal(postingAgeDays('no date here', '2026-12-15'), null);
  assert.equal(postingAgeDays('Posted: 2027-01-01', '2026-12-15'), 0);
});

function runnerFunction(name) {
  const m = SRC.match(new RegExp(`^${name}\\(\\) \\{\\n[\\s\\S]*?\\n\\}\\n`, 'm'));
  assert.ok(m, `${name} is missing from batch-runner.sh`);
  return m[0];
}

function inTempDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'stale-req-'));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function runStale({ jd, days = 180, today = '2026-12-15' }) {
  return inTempDir((dir) => {
    const jdFile = join(dir, 'jd.txt');
    writeFileSync(jdFile, jd);
    const script = [
      runnerFunction('stale_requisition_reason'),
      'stale_requisition_reason "https://example.com/job/1" "$1"',
      'echo "|rc=$?"',
    ].join('\n');
    const env = { ...process.env, PROJECT_DIR: ROOT, STALE_REQ_DAYS: String(days), CAREER_OPS_TODAY: String(today) };
    return spawnSync(getBash(), ['-c', script, 'bash', jdFile], { encoding: 'utf8', env }).stdout.trimEnd();
  });
}

test('an old requisition is skipped as stale', () => {
  const out = runStale({ jd: 'Posted: 2020-05-28\nResearch Technician' });
  assert.match(out, /^stale requisition \(posted 2020-05-28, \d+ days old\)\|rc=3$/);
});

test('an old requisition is skipped even when its page still reads as active', () => {
  const out = runStale({ jd: 'Posted: 2020-05-28\nStatus: active, Apply for this job online' });
  assert.match(out, /^stale requisition \(posted 2020-05-28, \d+ days old\)\|rc=3$/);
});

test('stale_requisition_reason never asks the liveness check', () => {
  assert.doesNotMatch(runnerFunction('stale_requisition_reason'), /liveness/);
});

test('a recent posting is not skipped', () => {
  assert.equal(runStale({ jd: 'Posted: 2026-12-01' }), '|rc=0');
});

test('a posting with no date is never called stale', () => {
  assert.equal(runStale({ jd: 'Research Technician, no dates' }), '|rc=0');
});

test('STALE_REQ_DAYS=0 turns the stale check off', () => {
  assert.equal(runStale({ jd: 'Posted: 2020-05-28', days: 0 }), '|rc=0');
});

test('the age threshold is inclusive', () => {
  assert.match(runStale({ jd: 'Posted: 2026-06-18', today: '2026-12-15', days: 180 }), /rc=3$/);
  assert.match(runStale({ jd: 'Posted: 2026-06-19', today: '2026-12-15', days: 180 }), /rc=0$/);
});

test('--stale-days is parsed, defaults to 180, and is in --help', () => {
  assert.match(SRC, /^STALE_REQ_DAYS=180\b/m);
  assert.match(SRC, /--stale-days\)/);
  assert.match(SRC.split('USAGE\n}')[0], /--stale-days N/);
  const r = spawnSync(getBash(), [join(ROOT, 'batch/batch-runner.sh'), '--stale-days', 'abc'], { encoding: 'utf8' });
  assert.match(r.stdout, /--stale-days must be a non-negative integer/);
  assert.ok(exitedNonZero(r), describeSpawn(r, '--stale-days abc must fail'));
});

test('process_offer skips a stale requisition before the prompt is built and releases its report number', () => {
  const guardAt = SRC.indexOf('Posting guard: $jd_guard_verdict');
  const gateAt = SRC.indexOf('stale_requisition_reason "$url" "$jd_file"');
  const promptAt = SRC.indexOf('Build the prompt with placeholders replaced');
  assert.ok(guardAt > 0 && guardAt < gateAt && gateAt < promptAt, 'stale gate sits between the posting guard and the prompt');
  const block = SRC.slice(gateAt, promptAt);
  assert.match(block, /update_state_retrying "\$id" "\$url" "skipped"[^\n]*"\$stale_out"/);
  assert.match(block, /log_discard "\$id" "\$url" "\$stale_out"/);
  assert.match(block, /release_report_num "\$report_num"/);
  assert.match(block, /return 0/);
});

test('the runner no longer passes a Posting liveness line to the worker', () => {
  assert.doesNotMatch(SRC, /Posting liveness:/);
  assert.doesNotMatch(SRC, /liveness_verified/);
});

function runVerdict(mode, extraEnv = {}) {
  return inTempDir((dir) => {
    const stub = join(dir, 'check-liveness.mjs');
    writeFileSync(stub, [
      "const m = process.env.STUB_MODE;",
      "if (m === 'expired') { console.log('❌ expired    (api) u'); console.log('           ATS reports the posting closed'); console.log('\\nResults: 0 active  1 expired  0 uncertain  (1 via API, no browser)'); process.exitCode = 1; }",
      "else if (m === 'uncertain') { console.log('⚠️ uncertain     u'); console.log('           blocked host'); process.exitCode = 1; }",
      "else if (m === 'active') { console.log('✅ active     (api) u'); }",
      "else if (m === 'crash') { console.error('Fatal: boom'); process.exitCode = 2; }",
      '',
    ].join('\n'));
    const vfile = join(dir, 'verdict');
    const script = [runnerFunction('liveness_record_verdict'), runnerFunction('liveness_gate_check'), 'liveness_gate_check "https://example.com/job/1" >/dev/null; true'].join('\n');
    const env = { ...process.env, PROJECT_DIR: ROOT, LIVENESS_CHECK_SCRIPT: extraEnv.script ?? stub, LIVENESS_VERDICT_FILE: vfile, STUB_MODE: mode };
    spawnSync(getBash(), ['-c', script], { encoding: 'utf8', env });
    try { return readFileSync(vfile, 'utf8'); } catch { return null; }
  });
}

test('the liveness gate records the verdict it measured for the worker', () => {
  assert.equal(runVerdict('active'), 'live');
  assert.equal(runVerdict('expired'), 'closed (ATS reports the posting closed)');
  assert.equal(runVerdict('uncertain'), 'could not check (blocked host)');
  assert.equal(runVerdict('crash'), 'could not check (the check did not finish)');
  assert.equal(runVerdict('active', { script: '/no/such/check-liveness.mjs' }), 'could not check (check-liveness.mjs is missing)');
});

test('the worker job message carries the measured liveness check', () => {
  assert.match(SRC, /prompt="\$prompt Posting liveness check: \$liveness_line"/);
  assert.match(SRC, /not run \(--liveness-gate is off\)/);
});

function promptLivenessLine(gate, verdict) {
  return inTempDir((dir) => {
    const vfile = join(dir, 'job.liveness');
    if (verdict !== null) writeFileSync(vfile, verdict);
    const script = [runnerFunction('liveness_prompt_line'), 'liveness_prompt_line "$1" "$2"'].join('\n');
    const r = spawnSync(getBash(), ['-c', script, 'x', gate, gate === 'true' ? vfile : ''], { encoding: 'utf8' });
    return r.stdout;
  });
}

test('an enabled gate whose verdict is missing or empty says the verdict is unavailable, not that the gate is off', () => {
  assert.equal(promptLivenessLine('true', null), 'could not check (verdict unavailable)');
  assert.equal(promptLivenessLine('true', ''), 'could not check (verdict unavailable)');
  assert.equal(promptLivenessLine('true', 'live'), 'live');
  assert.equal(promptLivenessLine('false', null), 'not run (--liveness-gate is off)');
});

test('an enabled gate whose verdict file cannot be read says the verdict is unavailable and does not end the run', () => {
  inTempDir((dir) => {
    const unreadable = join(dir, 'job.liveness');
    mkdirSync(unreadable);
    const script = ['set -euo pipefail', runnerFunction('liveness_prompt_line'), 'line=$(liveness_prompt_line "$1" "$2")', 'printf %s "$line"'].join('\n');
    const r = spawnSync(getBash(), ['-c', script, 'x', 'true', unreadable], { encoding: 'utf8' });
    assert.equal(r.status, 0, describeSpawn(r, 'an unreadable verdict must not end the run'));
    assert.equal(r.stdout, 'could not check (verdict unavailable)');
  });
});

test('the worker prompt states the measured liveness and has no unverified (batch mode) wording', () => {
  const full = readFileSync(join(ROOT, 'batch/batch-prompt.md'), 'utf8');
  assert.doesNotMatch(full, /unverified \(batch mode\)/);
  assert.match(full, /Posting liveness check:/);
  assert.match(full, /`live`, `closed \(reason\)`, `could not check \(reason\)`/);
});

test('the worker prompts never ask the reader to confirm a posting is open', () => {
  for (const file of ['batch/batch-prompt.md', 'batch/batch-prompt-match.md']) {
    const text = readFileSync(join(ROOT, file), 'utf8');
    assert.match(text, /never ask or tell the (reader|user) to confirm/i, `${file} carries the no-confirm rule`);
    assert.doesNotMatch(text, /Posting liveness:/, `${file} has no liveness line to copy`);
  }
  const full = readFileSync(join(ROOT, 'batch/batch-prompt.md'), 'utf8');
  assert.doesNotMatch(full, /Mark those signals as `unverified \(batch mode\)`/);
});

test('--stale-days refuses a value that overflows Bash arithmetic', () => {
  const r = spawnSync(getBash(), [join(ROOT, 'batch/batch-runner.sh'), '--stale-days', '18446744073709551617'], { encoding: 'utf8' });
  assert.match(r.stdout, /--stale-days must be at most 9223372036854775807/);
  assert.ok(exitedNonZero(r), describeSpawn(r, 'an overflowing --stale-days must fail'));
});

test('posting-age.mjs reads --today=YYYY-MM-DD the same as --today YYYY-MM-DD', () => {
  const dir = mkdtempSync(join(tmpdir(), 'posting-age-eq-'));
  try {
    const jd = join(dir, 'jd.txt');
    writeFileSync(jd, 'Posted: 2026-12-01\nRole');
    const a = spawnSync('node', [join(ROOT, 'posting-age.mjs'), jd, '--today', '2026-12-15'], { encoding: 'utf8' });
    const b = spawnSync('node', [join(ROOT, 'posting-age.mjs'), jd, '--today=2026-12-15'], { encoding: 'utf8' });
    assert.equal(a.stdout.trim(), '14\t2026-12-01');
    assert.equal(b.stdout.trim(), a.stdout.trim());
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('posting-age.mjs resolves a relative JD path under the data root', () => {
  const root = mkdtempSync(join(tmpdir(), 'posting-age-root-'));
  const cwd = mkdtempSync(join(tmpdir(), 'posting-age-cwd-'));
  try {
    mkdirSync(join(root, 'jds'));
    writeFileSync(join(root, 'jds', 'x.md'), 'Posted: 2026-12-01\nRole');
    const r = spawnSync('node', [join(ROOT, 'posting-age.mjs'), 'jds/x.md', '--today', '2026-12-15'], { encoding: 'utf8', cwd, env: { ...process.env, CAREER_OPS_ROOT: root } });
    assert.equal(r.stdout.trim(), '14\t2026-12-01');
  } finally { rmSync(root, { recursive: true, force: true }); rmSync(cwd, { recursive: true, force: true }); }
});

test('the stale skip moves the failed attempt aside before it writes its skipped row', () => {
  const gateAt = SRC.indexOf('stale_requisition_reason "$url" "$jd_file"');
  const block = SRC.slice(gateAt, SRC.indexOf('Build the prompt with placeholders replaced'));
  const q = block.indexOf('quarantine_attempt_artifacts stale-requisition');
  const row = block.indexOf('update_state_retrying "$id" "$url" "skipped"');
  assert.ok(q >= 0 && q < row, 'quarantine runs before the skipped row');
});

test('a stale JD is decided before the liveness check runs', () => {
  const early = SRC.indexOf('early_stale_check "$url" "$jd_file"');
  const live = SRC.indexOf('liveness_gate_check "$url"');
  assert.ok(early > 0 && live > 0 && early < live, 'the stale decision sits ahead of liveness_gate_check');
});

test('early_stale_check reads a guarded copy and leaves the JD file alone', () => {
  inTempDir((dir) => {
    const jdFile = join(dir, 'jd.txt');
    writeFileSync(jdFile, 'Posted: 2020-05-28\nResearch Technician\n');
    const script = [
      runnerFunction('guard_jd_file'),
      runnerFunction('stale_requisition_reason'),
      runnerFunction('early_stale_check'),
      'out=$(early_stale_check "https://example.com/job/1" "$1"); rc=$?',
      'echo "$out|rc=$rc"',
    ].join('\n');
    const env = { ...process.env, PROJECT_DIR: ROOT, STALE_REQ_DAYS: '180', CAREER_OPS_TODAY: '2026-12-15' };
    const out = spawnSync(getBash(), ['-c', script, 'bash', jdFile], { encoding: 'utf8', env }).stdout.trimEnd();
    assert.match(out, /^stale requisition \(posted 2020-05-28, \d+ days old\)\|rc=3$/);
    assert.equal(readFileSync(jdFile, 'utf8'), 'Posted: 2020-05-28\nResearch Technician\n');
  });
});

test('early_stale_check decides on the guarded copy, not the raw file', () => {
  inTempDir((dir) => {
    const jdFile = join(dir, 'jd.txt');
    const stub = join(dir, 'guard-stub.mjs');
    const raw = 'Posted: 2020-05-28\nResearch Technician\n';
    writeFileSync(jdFile, raw);
    writeFileSync(stub, [
      "import { readFileSync, writeFileSync } from 'node:fs';",
      "const a = process.argv;",
      "const text = readFileSync(a[a.indexOf('--in') + 1], 'utf8').replace('2020-05-28', '2026-12-10');",
      "writeFileSync(a[a.indexOf('--out') + 1], text);",
      "console.log('**Integrity:** clean');",
    ].join('\n'));
    const script = [
      runnerFunction('guard_jd_file'),
      runnerFunction('stale_requisition_reason'),
      runnerFunction('early_stale_check'),
      'out=$(early_stale_check "https://example.com/job/1" "$1"); rc=$?',
      'echo "$out|rc=$rc"',
    ].join('\n');
    const env = { ...process.env, PROJECT_DIR: ROOT, POSTING_GUARD_SCRIPT: stub, STALE_REQ_DAYS: '180', CAREER_OPS_TODAY: '2026-12-15' };
    const out = spawnSync(getBash(), ['-c', script, 'bash', jdFile], { encoding: 'utf8', env }).stdout.trimEnd();
    assert.equal(out, '|rc=0');
    assert.equal(readFileSync(jdFile, 'utf8'), raw);
  });
});

test('early_stale_check refuses to clean the working directory when mktemp fails', () => {
  inTempDir((dir) => {
    const jdFile = join(dir, 'jd.txt');
    const cwd = join(dir, 'cwd');
    mkdirSync(cwd);
    writeFileSync(jdFile, 'Posted: 2020-05-28\nResearch Technician\n');
    writeFileSync(join(cwd, '.verdict'), 'keep');
    writeFileSync(join(cwd, '.clean'), 'keep');
    const script = [
      runnerFunction('guard_jd_file'),
      runnerFunction('stale_requisition_reason'),
      runnerFunction('early_stale_check'),
      'early_stale_check "https://example.com/job/1" "$1" || true',
    ].join('\n');
    const env = { ...process.env, PROJECT_DIR: ROOT, TMPDIR: join(dir, 'missing'), STALE_REQ_DAYS: '180', CAREER_OPS_TODAY: '2026-12-15' };
    spawnSync(getBash(), ['-c', script, 'bash', jdFile], { encoding: 'utf8', env, cwd });
    assert.equal(readFileSync(join(cwd, '.verdict'), 'utf8'), 'keep');
    assert.equal(readFileSync(join(cwd, '.clean'), 'utf8'), 'keep');
  });
});

test('the full worker prompt says an old posting can still reach the worker', () => {
  const text = readFileSync(join(ROOT, 'batch/batch-prompt.md'), 'utf8');
  assert.doesNotMatch(text, /never reaches you/);
  assert.match(text, /can still reach you/);
});

test('the docs say the stale check reads only the JD text the runner holds before launch', () => {
  const readme = readFileSync(join(ROOT, 'batch/README.md'), 'utf8');
  const row = readme.split('\n').find((l) => l.startsWith('| `--stale-days N`'));
  assert.match(row, /before a worker starts/);
  assert.match(row, /not checked/);
  assert.match(SRC.split('USAGE\n}')[0], /JD text the runner has before a worker starts/);
});

test('text recovered by the ATS API is checked for staleness before the liveness check', () => {
  const api = SRC.indexOf('cat "$jd_api_tmp" > "$jd_file"');
  const early = SRC.indexOf('early_stale_check "$url" "$jd_file"');
  const live = SRC.indexOf('liveness_gate_check "$url"');
  assert.ok(api > 0 && api < early && early < live, 'API fallback, then stale decision, then liveness');
});

test('a posting date in hidden HTML does not make a posting stale', () => {
  const line = SRC.match(/^ *node "\$\{POSTING_GUARD_SCRIPT[^\n]*--html --in "\$jd_raw_file" --out "\$\{jd_file\}\.seen"[^\n]*$/m)?.[0];
  assert.ok(line, 'the prefetch keeps a visible-text copy while the markup is still there');
  const run = (html) => inTempDir((dir) => {
    const jdFile = join(dir, 'jd.txt');
    const raw = join(dir, 'jd.txt.raw');
    writeFileSync(raw, html);
    // What the tag strip leaves behind: the hidden text reads as visible.
    writeFileSync(jdFile, html.replace(/<[^>]+>/g, ' '));
    const script = [
      'jd_file="$1"; jd_raw_file="$2"',
      line,
      runnerFunction('guard_jd_file'),
      runnerFunction('stale_requisition_reason'),
      runnerFunction('early_stale_check'),
      'early_stale_check u "$jd_file" >/dev/null; early=$?',
      'stale_requisition_reason u "$jd_file" >/dev/null; late=$?',
      'echo "$early $late"',
    ].join('\n');
    const env = { ...process.env, PROJECT_DIR: ROOT, STALE_REQ_DAYS: '180', CAREER_OPS_TODAY: '2026-12-15' };
    return spawnSync(getBash(), ['-c', script, 'bash', jdFile, raw], { encoding: 'utf8', env }).stdout.trim();
  });
  assert.equal(run('<main><div hidden>Posted: 2020-05-28</div><p>Research Technician</p></main>'), '0 0');
  assert.equal(run('<main><div>Posted: 2020-05-28</div><p>Research Technician</p></main>'), '3 3');
});

test('a location-only rescue keeps the visible-text copy, a replaced JD drops it', () => {
  const block = SRC.match(/^( *)if \[\[ -f "\$BATCH_DIR\/jd-rescue\.mjs"[^\n]*\n[\s\S]*?\n\1fi$/m)?.[0];
  assert.ok(block, 'the rescue step');
  const seenAfter = (method) => inTempDir((dir) => {
    const jdFile = join(dir, 'jd.txt');
    for (const f of [jdFile, `${jdFile}.raw`, `${jdFile}.seen`, join(dir, 'jd-rescue.mjs')]) writeFileSync(f, 'x');
    const script = [
      `node() { printf '120\\t${method}\\n'; }`,
      'jd_file="$1"; jd_raw_file="$1.raw"; url=u; jd_prefetch_words=90; prefetch_min_words=80',
      block,
      '[[ -f "$jd_file.seen" ]] && echo kept || echo dropped',
    ].join('\n');
    const env = { ...process.env, BATCH_DIR: dir };
    const r = spawnSync(getBash(), ['-c', script, 'bash', jdFile], { encoding: 'utf8', env });
    return r.stdout.trim().split('\n').pop();
  });
  assert.equal(seenAfter('location'), 'kept');
  assert.equal(seenAfter('json-ld'), 'dropped');
});

test('the liveness verdict file is removed on every path that ends the offer', () => {
  // Thin skip, guard failure and the later stale skip all drop the JD file, and
  // the verdict beside it has to go with it. So does the normal path, once the
  // prompt holds the verdict.
  for (const marker of ['echo "    🚫 $jd_thin_note', 'echo "    🚫 posting-guard.mjs could not run', 'echo "    ⏭️  $stale_out']) {
    const end = SRC.indexOf(marker);
    assert.ok(end > 0, `missing ${marker}`);
    assert.match(SRC.slice(SRC.lastIndexOf('release_report_num "$report_num"', end), end), /rm -f [^\n]*"\$\{jd_file\}\.liveness"/);
  }
  const built = SRC.indexOf('prompt="$prompt Posting liveness check: $liveness_line"');
  const next = SRC.slice(built, SRC.indexOf('local log_file=', built));
  assert.match(next, /rm -f "\$\{jd_file\}\.liveness"/);
});

test('a stale skip that was recorded nowhere keeps its report number reserved', () => {
  // The offer's processing row still names the number, and a resume moves that
  // number's unlinked files aside, so it must not be handed out again.
  const blocks = SRC.match(/^( *)if \(\( (?:early_stale_rc|stale_rc) == 3 \)\); then\n[\s\S]*?\n\1fi$/gm) ?? [];
  assert.equal(blocks.length, 2, 'the two stale skips');
  const released = (block, stateRc) => inTempDir((dir) => {
    const script = [
      'quarantine_attempt_artifacts() { :; }; log_discard() { :; }',
      `update_state_retrying() { return ${stateRc}; }`,
      'release_report_num() { echo "released $1"; }',
      'report_num=007; early_stale_rc=3; stale_rc=3; id=1; url=u; jd_file="$1"',
      `skip() {\n${block}\n}`,
      'skip',
    ].join('\n');
    return spawnSync(getBash(), ['-c', script, 'bash', join(dir, 'jd.txt')], { encoding: 'utf8' }).stdout.includes('released 007');
  });
  for (const block of blocks) {
    assert.equal(released(block, 2), false, 'nothing recorded the skip');
    assert.equal(released(block, 0), true, 'the state row was written');
    assert.equal(released(block, 1), true, 'a recovery record was written');
  }
});

test('a stale skip that was recorded nowhere is not logged as a discard', () => {
  // The offer runs again as pending, so it is not a discard yet.
  const blocks = SRC.match(/^( *)if \(\( (?:early_stale_rc|stale_rc) == 3 \)\); then\n[\s\S]*?\n\1fi$/gm) ?? [];
  assert.equal(blocks.length, 2, 'the two stale skips');
  const logged = (block, stateRc) => inTempDir((dir) => {
    const script = [
      'quarantine_attempt_artifacts() { :; }; release_report_num() { :; }',
      `update_state_retrying() { return ${stateRc}; }`,
      'log_discard() { echo "discarded $1"; }',
      'report_num=007; early_stale_rc=3; stale_rc=3; id=1; url=u; jd_file="$1"',
      `skip() {\n${block}\n}`,
      'skip',
    ].join('\n');
    return spawnSync(getBash(), ['-c', script, 'bash', join(dir, 'jd.txt')], { encoding: 'utf8' }).stdout.includes('discarded 1');
  });
  for (const block of blocks) {
    // The form the full suite's log_discard check looks for.
    assert.match(block, /"skipped".*\n(?:.*\n){0,2} *log_discard /);
    assert.equal(logged(block, 2), false, 'nothing recorded the skip');
    assert.equal(logged(block, 0), true, 'the state row was written');
    assert.equal(logged(block, 1), true, 'a recovery record was written');
  }
});

test('the pinned day stays its own argument when IFS holds no space', () => {
  // bash 3.2 (macOS) applies the tab IFS of the `read` to the process substitution too.
  inTempDir((dir) => {
    const jdFile = join(dir, 'jd.txt');
    writeFileSync(jdFile, 'Posted: 2020-05-28\nResearch Technician');
    const script = [runnerFunction('stale_requisition_reason'), "IFS=$'\\t'", 'stale_requisition_reason "u" "$1"', 'echo "|rc=$?"'].join('\n');
    const env = { ...process.env, PROJECT_DIR: ROOT, STALE_REQ_DAYS: '180', CAREER_OPS_TODAY: '2026-12-15' };
    const out = spawnSync(getBash(), ['-c', script, 'bash', jdFile], { encoding: 'utf8', env }).stdout.trimEnd();
    assert.match(out, /^stale requisition \(posted 2020-05-28, \d+ days old\)\|rc=3$/);
  });
});
