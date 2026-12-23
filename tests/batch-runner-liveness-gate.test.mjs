// tests/batch-runner-liveness-gate.test.mjs — pins `--liveness-gate` in
// batch/batch-runner.sh: the runner asks check-liveness.mjs about each posting
// before spending a worker, skips a posting it reports expired, lists it in the
// run summary, and lets the worker run whenever the check cannot decide.
//
// The gate function is extracted from the script and run against a stub
// check-liveness.mjs, so no browser, network or model is involved.
import { pass, fail, rmSync, getBash } from './helpers.mjs';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = readFileSync(join(ROOT, 'batch/batch-runner.sh'), 'utf-8').replace(/\r\n/g, '\n');

console.log('\nbatch-runner.sh — --liveness-gate');

const gateFn = SRC.match(/^liveness_gate_check\(\) \{\n[\s\S]*?\n\}\n/m)?.[0] ?? null;
if (gateFn) pass('batch-runner.sh has the liveness_gate_check function');
else fail('liveness_gate_check is missing from batch-runner.sh');

// ── contract ───────────────────────────────────────────────────────────────
if (/^LIVENESS_GATE=false\b/m.test(SRC)) pass('the gate is off by default');
else fail('LIVENESS_GATE must default to false');
if (/--liveness-gate\) LIVENESS_GATE=true; shift ;;/.test(SRC)) pass('--liveness-gate switches it on');
else fail('--liveness-gate is not parsed');
if (/--liveness-gate /.test(SRC.split("USAGE\n}")[0])) pass('--liveness-gate is in --help');
else fail('--liveness-gate is missing from --help');
if (gateFn && /check-liveness\.mjs/.test(gateFn) && /--no-record/.test(gateFn)) {
  pass('the gate calls check-liveness.mjs with --no-record (no second checker, no scan-history writes)');
} else {
  fail('the gate must call check-liveness.mjs --no-record');
}

const gateAt = SRC.indexOf('liveness_gate_check "$url"');
const apiAt = SRC.indexOf('cat "$jd_api_tmp" > "$jd_file"');
const thinAt = SRC.indexOf('local jd_thin_skip=0');
const promptAt = SRC.indexOf('Build the prompt with placeholders replaced');
if (apiAt > 0 && apiAt < gateAt && gateAt < thinAt && thinAt < promptAt) {
  pass('the gate runs after the ATS API fallback and before any prompt or worker');
} else {
  fail('the gate must run after the ATS API fallback and before the thin-JD handling and the prompt');
}
if (/jd_closed_note="posting closed \(liveness\): /.test(SRC)) {
  pass('a dead posting reuses the closed-posting skip path (terminal skipped, no worker)');
} else {
  fail('a dead posting must set jd_closed_note');
}

// ── summary lists dead postings ────────────────────────────────────────────
if (/Dead postings \(liveness gate\)/.test(SRC) && /dead_lines\+=/.test(SRC)) {
  pass('print_summary lists the dead postings');
} else {
  fail('print_summary must list the dead postings');
}

// ── functional ─────────────────────────────────────────────────────────────
const bash = getBash();
if (!bash || !gateFn) {
  if (gateFn) pass('functional checks skipped: no bash available on this platform');
} else {
  const work = mkdtempSync(join(tmpdir(), 'co-liveness-gate-'));
  try {
    const stub = join(work, 'stub-check-liveness.mjs');
    writeFileSync(stub, [
      "import { appendFileSync } from 'node:fs';",
      "appendFileSync(process.env.STUB_TRACE, JSON.stringify(process.argv.slice(2)) + '\\n');",
      "const m = process.env.STUB_MODE;",
      "if (m === 'expired') { console.log('Checking 1 URL(s)...\\n'); console.log('❌ expired    (api) https://example.com/job/1'); console.log('           ATS reports the posting closed'); console.log('\\nResults: 0 active  1 expired  0 uncertain  (1 via API, no browser)'); process.exitCode = 1; }",
      // Verdict printed, then cleanup failed before the summary: not a finished check.
      "else if (m === 'expired-unfinished') { console.log('❌ expired    (api) https://example.com/job/1'); console.log('           ATS reports the posting closed'); console.error('Fatal: close failed'); process.exitCode = 1; }",
      "else if (m === 'uncertain') { console.log('⚠️ uncertain     https://example.com/job/1'); console.log('           blocked host'); process.exitCode = 1; }",
      "else if (m === 'active') { console.log('✅ active     (api) https://example.com/job/1'); }",
      "else if (m === 'crash') { console.error('Fatal: boom'); process.exitCode = 2; }",
      '',
    ].join('\n'));
    const trace = join(work, 'trace.log');
    const runGate = (mode, script = stub) => {
      const r = spawnSync(bash, ['-c', `PROJECT_DIR="$1"; ${gateFn}\nliveness_gate_check "$2"`, 'gate', work, 'https://example.com/job/1'], {
        encoding: 'utf-8',
        env: { ...process.env, LIVENESS_CHECK_SCRIPT: script, STUB_MODE: mode, STUB_TRACE: trace },
      });
      return { rc: r.status, out: r.stdout };
    };

    const dead = runGate('expired');
    if (dead.rc === 3 && dead.out === 'ATS reports the posting closed') pass('an expired verdict returns 3 with the reason');
    else fail(`expired verdict: rc=${dead.rc} out=${JSON.stringify(dead.out)}`);

    for (const mode of ['active', 'uncertain', 'crash', 'expired-unfinished', 'none']) {
      const r = runGate(mode);
      if (r.rc === 0 && r.out === '') pass(`${mode}: the worker still runs (rc 0, nothing printed)`);
      else fail(`${mode}: rc=${r.rc} out=${JSON.stringify(r.out)}`);
    }

    const missing = runGate('expired', join(work, 'no-such-script.mjs'));
    if (missing.rc === 0) pass('a missing check-liveness.mjs lets the worker run');
    else fail(`missing script: rc=${missing.rc}`);

    const calls = readFileSync(trace, 'utf-8').trim().split('\n').map((l) => JSON.parse(l));
    if (calls.every((a) => a.includes('--no-record') && a.includes('--no-fallback') && a.at(-1) === 'https://example.com/job/1')) {
      pass('check-liveness.mjs runs with --no-record --no-fallback and the posting URL as its operand');
    } else {
      fail(`unexpected argv: ${JSON.stringify(calls[0])}`);
    }

    // The real script's per-URL line is what the gate reads: pin its shape.
    const live = readFileSync(join(ROOT, 'check-liveness.mjs'), 'utf-8');
    if (/\{ active: '✅', expired: '❌', uncertain: '⚠️' \}\[result\]/.test(live) && /\$\{icon\} \$\{result\.padEnd\(10\)\}/.test(live)) {
      pass('check-liveness.mjs still prints "❌ expired" followed by an indented reason line');
    } else {
      fail('check-liveness.mjs output shape changed: update liveness_gate_check');
    }
    if (/console\.log\(`\\nResults: /.test(live)) pass('check-liveness.mjs still ends a finished run with a "Results:" line');
    else fail('check-liveness.mjs no longer prints "Results:": update liveness_gate_check');
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
