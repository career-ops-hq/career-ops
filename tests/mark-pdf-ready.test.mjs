// tests/mark-pdf-ready.test.mjs — regression coverage for mark-pdf-ready.mjs (#2172).
//
// mark-pdf-ready.mjs is the canonical write path for the tracker's PDF column
// (❌→✅), used by the web dashboard's "pdf" mode after the backend confirms a
// successful render. Same sandboxing pattern as tests/set-status.test.mjs /
// tracker-columns.test.mjs: a throwaway tracker via the CAREER_OPS_TRACKER /
// CAREER_OPS_TRACKER_LOCK env overrides tracker-utils.mjs already respects.
//
// Auto-discovered by test-all.mjs (tests/**/*.test.mjs, #1440) — imported
// in-process alongside every other discovered suite, so this file must NEVER
// exit the process itself; only pass()/fail() from ./helpers.mjs.
import { pass, fail, NODE, ROOT, directoryDenyBinds } from './helpers.mjs';
import { join } from 'path';
import { execFileSync } from 'child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, chmodSync } from 'fs';
import { tmpdir } from 'os';
import { parseTrackerRow, resolveColumns } from '../tracker-parse.mjs';

console.log('\nmark-pdf-ready.mjs — PDF column write path');

// Create a sandbox dir holding a tracker file, isolated from the real one.
function makeSandbox(trackerContent) {
  const dir = mkdtempSync(join(tmpdir(), 'co-markpdf-'));
  const tracker = join(dir, 'applications.md');
  writeFileSync(tracker, trackerContent);
  // Must live under tmpdir and use the career-ops lock-name prefix (see
  // trackerLockDirFor) or it's ignored — still safe, just a shared-lock risk.
  const lock = join(dir, 'career-ops-merge-tracker-test.lock');
  return { dir, tracker, lock };
}

function readTracker(sandbox) {
  return readFileSync(sandbox.tracker, 'utf-8');
}

// Run mark-pdf-ready.mjs against a sandboxed tracker. Returns { code, stdout, stderr }.
function runMarkPdfReady(args, sandbox, extraEnv = {}) {
  const env = {
    ...process.env,
    CAREER_OPS_TRACKER: sandbox.tracker,
    CAREER_OPS_TRACKER_LOCK: sandbox.lock,
    ...extraEnv,
  };
  try {
    const stdout = execFileSync(NODE, [join(ROOT, 'mark-pdf-ready.mjs'), ...args], {
      cwd: ROOT, env, encoding: 'utf-8', timeout: 30000, stdio: ['pipe', 'pipe', 'pipe'],
    });
    return { code: 0, stdout, stderr: '' };
  } catch (e) {
    return { code: e.status ?? 1, stdout: e.stdout || '', stderr: e.stderr || '' };
  }
}

const TRACKER_9 = `# Applications Tracker

| # | Date | Company | Role | Score | Status | PDF | Report | Notes |
|---|------|---------|------|-------|--------|-----|--------|-------|
| 1 | 2026-06-01 | Acme | Backend Engineer | 4.2/5 | Evaluated | ❌ | [1](../reports/001-acme-2026-06-01.md) | strong infra fit |
| 2 | 2026-06-02 | Globex | Platform Engineer | 4.0/5 | Evaluated | ✅ | [2](../reports/002-globex-2026-06-02.md) | — |
`;

const TRACKER_10_VIA = `# Applications Tracker

| # | Date | Company | Via | Role | Score | Status | PDF | Report | Notes |
|---|------|---------|-----|------|-------|--------|-----|--------|-------|
| 3 | 2026-06-03 | Initech | — | AI Engineer | 4.5/5 | Evaluated | ❌ | [3](../reports/003-initech-2026-06-03.md) | — |
`;

const TRACKER_DUP_REPORT = `# Applications Tracker

| # | Date | Company | Role | Score | Status | PDF | Report | Notes |
|---|------|---------|------|-------|--------|-----|--------|-------|
| 8 | 2026-06-08 | University of Alberta | Curriculum Coordinator | 3.8/5 | Evaluated | ❌ | [9](../reports/009-university-of-alberta-2026-06-08.md) | dup report link |
| 9 | 2026-06-09 | Esri Canada | Talent Development | 4.1/5 | Evaluated | ❌ | [9](../reports/009-esri-canada-2026-06-09.md) | dup report link |
`;

// ── 0. An indented example above the tracker is not a row of the tracker ──
{
  // The example carries the same columns and links report #1, so an unbounded
  // scan counts two rows for one report and the command refuses as ambiguous
  // (or marks the example). Bounded to the tracker's table, one row matches
  // (coderabbit on #10426).
  const tracker = `# Applications Tracker

    | # | Date | Company | Role | Score | Status | PDF | Report | Notes |
    |---|------|---------|------|-------|--------|-----|--------|-------|
    | 7 | 2026-05-01 | Example Co | Sample Role | 3.0/5 | Evaluated | ❌ | [1](../reports/001-acme-2026-06-01.md) | example |

| # | Date | Company | Role | Score | Status | PDF | Report | Notes |
|---|------|---------|------|-------|--------|-----|--------|-------|
| 1 | 2026-06-01 | Acme | Backend Engineer | 4.2/5 | Evaluated | ❌ | [1](../reports/001-acme-2026-06-01.md) | strong infra fit |
`;
  const sb = makeSandbox(tracker);
  try {
    const r = runMarkPdfReady(['1'], sb);
    const content = readTracker(sb);
    const exampleUntouched = /\| 7 \| 2026-05-01 \| Example Co \| Sample Role \| 3.0\/5 \| Evaluated \| ❌ \|/.test(content);
    const trackerRowFlagged = /\| 1 \| 2026-06-01 \| Acme \| Backend Engineer \| 4.2\/5 \| Evaluated \| ✅ \|/.test(content);
    if (r.code === 0 && exampleUntouched && trackerRowFlagged) {
      pass('an indented example linking the same report is not a row of the tracker');
    } else {
      fail(`example row: code=${r.code} exampleUntouched=${exampleUntouched} trackerRowFlagged=${trackerRowFlagged}\n${r.stdout}${r.stderr}`);
    }
  } finally {
    rmSync(sb.dir, { recursive: true, force: true });
  }
}

// ── 1. Happy path: flips ❌→✅ for the row linking the given report# ──
{
  // Given a 9-column tracker with report #1 (Acme) marked ❌
  const sb = makeSandbox(TRACKER_9);
  try {
    // When mark-pdf-ready is run for report #1
    const r = runMarkPdfReady(['1'], sb);
    const content = readTracker(sb);

    // Then it exits 0 and Acme's PDF cell flips to ✅, other rows untouched
    if (r.code === 0 && /\| 1 \| 2026-06-01 \| Acme \| Backend Engineer \| 4.2\/5 \| Evaluated \| ✅ \|/.test(content)) {
      pass('happy path: PDF cell flipped ❌→✅ for the matching report');
    } else {
      fail(`happy path: code=${r.code}; row not updated correctly\n${r.stdout}${r.stderr}`);
    }
    if (content.includes('| 2 | 2026-06-02 | Globex | Platform Engineer | 4.0/5 | Evaluated | ✅ |')) {
      pass('happy path: other rows untouched');
    } else {
      fail('happy path: other rows were modified');
    }
  } finally {
    rmSync(sb.dir, { recursive: true, force: true });
  }
}

// ── 2. Idempotent re-run: row already ✅ ──
{
  // Given a tracker where report #2 (Globex) is already ✅
  const sb = makeSandbox(TRACKER_9);
  try {
    const before = readTracker(sb);

    // When mark-pdf-ready is run again for report #2
    const r = runMarkPdfReady(['2', '--json'], sb);
    let parsed = null;
    try { parsed = JSON.parse(r.stdout); } catch { /* asserted below */ }

    // Then it exits 0, reports changed:false, and writes nothing
    if (r.code === 0 && parsed?.changed === false && readTracker(sb) === before) {
      pass('idempotent re-run: already-✅ row is a no-op success');
    } else {
      fail(`idempotent re-run: code=${r.code} json=${JSON.stringify(parsed)}\n${r.stdout}${r.stderr}`);
    }
  } finally {
    rmSync(sb.dir, { recursive: true, force: true });
  }
}

// ── 3. Not-found report number ──
{
  // Given a tracker with no row linking report #999
  const sb = makeSandbox(TRACKER_9);
  try {
    const before = readTracker(sb);

    // When mark-pdf-ready is run for report #999
    const r = runMarkPdfReady(['999', '--json'], sb);
    let parsed = null;
    try { parsed = JSON.parse(r.stdout); } catch { /* asserted below */ }

    // Then it fails closed with exit 2 and writes nothing
    if (r.code === 2 && parsed?.code === 'not-found' && readTracker(sb) === before) {
      pass('not-found: unknown report number fails closed without writing');
    } else {
      fail(`not-found: code=${r.code} json=${JSON.stringify(parsed)}\n${r.stdout}${r.stderr}`);
    }
  } finally {
    rmSync(sb.dir, { recursive: true, force: true });
  }
}

// ── 4. Ambiguous: two rows link the same report number ──
{
  // Given two tracker rows that both link report #9 (a tracker data bug)
  const sb = makeSandbox(TRACKER_DUP_REPORT);
  try {
    const before = readTracker(sb);

    // When mark-pdf-ready is run for report #9
    const r = runMarkPdfReady(['9', '--json'], sb);
    let parsed = null;
    try { parsed = JSON.parse(r.stdout); } catch { /* asserted below */ }

    // Then it refuses to guess: exit 3, both candidates listed, nothing written
    if (r.code === 3 && parsed?.code === 'ambiguous' && parsed.candidates?.length === 2 && readTracker(sb) === before) {
      pass('ambiguous: duplicate report link fails closed with both candidates');
    } else {
      fail(`ambiguous: code=${r.code} json=${JSON.stringify(parsed)}\n${r.stdout}${r.stderr}`);
    }
  } finally {
    rmSync(sb.dir, { recursive: true, force: true });
  }
}

// ── 5. --dry-run writes nothing ──
{
  // Given a 9-column tracker with report #1 (Acme) marked ❌
  const sb = makeSandbox(TRACKER_9);
  try {
    const before = readTracker(sb);

    // When mark-pdf-ready is run with --dry-run for report #1
    const r = runMarkPdfReady(['1', '--dry-run', '--json'], sb);
    let parsed = null;
    try { parsed = JSON.parse(r.stdout); } catch { /* asserted below */ }

    // Then it exits 0, reports dryRun:true, changed:true (it WOULD flip ❌→✅), and the file is untouched
    if (r.code === 0 && parsed?.dryRun === true && parsed?.changed === true && readTracker(sb) === before) {
      pass('--dry-run: resolves and reports without writing');
    } else {
      fail(`--dry-run: code=${r.code} json=${JSON.stringify(parsed)}\n${r.stdout}${r.stderr}`);
    }
  } finally {
    rmSync(sb.dir, { recursive: true, force: true });
  }
}

// ── 5b. --dry-run on an already-✅ row reports changed:false ──
{
  // Given a 9-column tracker where report #2 (Globex) is already ✅
  const sb = makeSandbox(TRACKER_9);
  try {
    const before = readTracker(sb);

    // When mark-pdf-ready is run with --dry-run for report #2
    const r = runMarkPdfReady(['2', '--dry-run', '--json'], sb);
    let parsed = null;
    try { parsed = JSON.parse(r.stdout); } catch { /* asserted below */ }

    // Then it exits 0, reports dryRun:true, changed:false (nothing to do), and the file is untouched
    if (r.code === 0 && parsed?.dryRun === true && parsed?.changed === false && readTracker(sb) === before) {
      pass('--dry-run on already-✅ row: reports changed:false');
    } else {
      fail(`--dry-run already-✅: code=${r.code} json=${JSON.stringify(parsed)}\n${r.stdout}${r.stderr}`);
    }
  } finally {
    rmSync(sb.dir, { recursive: true, force: true });
  }
}

// ── 6. --json output shape on success ──
{
  // Given a 9-column tracker with report #1 (Acme) marked ❌
  const sb = makeSandbox(TRACKER_9);
  try {
    // When mark-pdf-ready is run with --json for report #1
    const r = runMarkPdfReady(['1', '--json'], sb);
    let parsed = null;
    try { parsed = JSON.parse(r.stdout); } catch { /* asserted below */ }

    // Then the JSON carries the row identity and the report number resolved
    if (r.code === 0 && parsed?.changed === true && parsed?.num === 1
        && parsed?.company === 'Acme' && parsed?.reportNum === 1 && typeof parsed?.tracker === 'string') {
      pass('--json: success payload carries changed/num/company/reportNum/tracker');
    } else {
      fail(`--json shape: code=${r.code} json=${JSON.stringify(parsed)}\n${r.stdout}${r.stderr}`);
    }
  } finally {
    rmSync(sb.dir, { recursive: true, force: true });
  }
}

// ── 7. 10-column layout with a Via column ──
{
  // Given a 10-column tracker (Via column inserted) with report #3 marked ❌
  const sb = makeSandbox(TRACKER_10_VIA);
  try {
    // When mark-pdf-ready is run for report #3
    const r = runMarkPdfReady(['3'], sb);
    const content = readTracker(sb);

    // Then the PDF cell flips ✅ and the Via cell round-trips untouched
    if (r.code === 0 && /\| 3 \| 2026-06-03 \| Initech \| — \| AI Engineer \| 4.5\/5 \| Evaluated \| ✅ \|/.test(content)) {
      pass('10-col layout: PDF cell flipped ✅, Via column preserved');
    } else {
      fail(`10-col layout: code=${r.code}; row not updated correctly\n${r.stdout}${r.stderr}`);
    }
  } finally {
    rmSync(sb.dir, { recursive: true, force: true });
  }
}

// ── 8. Human-readable (non --json) stdout text ──
{
  // Given a 9-column tracker: report #1 (Acme, ❌) and report #2 (Globex, already ✅)
  const sb = makeSandbox(TRACKER_9);
  try {
    // When mark-pdf-ready is run for report #1 (will flip) and report #2 (already ready)
    const marked = runMarkPdfReady(['1'], sb);
    const already = runMarkPdfReady(['2'], sb);

    // Then the printed verb matches what actually happened
    if (marked.code === 0 && /marked PDF ready/.test(marked.stdout)) {
      pass('human-readable: flipped row prints "marked PDF ready"');
    } else {
      fail(`human-readable marked: code=${marked.code} stdout=${marked.stdout}${marked.stderr}`);
    }
    if (already.code === 0 && /already PDF ready/.test(already.stdout)) {
      pass('human-readable: already-✅ row prints "already PDF ready"');
    } else {
      fail(`human-readable already: code=${already.code} stdout=${already.stdout}${already.stderr}`);
    }
  } finally {
    rmSync(sb.dir, { recursive: true, force: true });
  }
}

// ── 9. Usage error: no args ──
{
  // Given no tracker state matters — this fails during arg parsing
  const sb = makeSandbox(TRACKER_9);
  try {
    // When mark-pdf-ready is run with no arguments
    const r = runMarkPdfReady([], sb);

    // Then it exits 1 with usage text
    if (r.code === 1 && /Usage/i.test(r.stderr + r.stdout)) {
      pass('usage: no args exits 1 with usage text');
    } else {
      fail(`usage: code=${r.code}\n${r.stdout}${r.stderr}`);
    }
  } finally {
    rmSync(sb.dir, { recursive: true, force: true });
  }
}

// ── 10. Missing tracker file -> exit 2 ──
{
  // Given CAREER_OPS_TRACKER points at a path with no tracker
  const dir = mkdtempSync(join(tmpdir(), 'co-markpdf-missing-'));
  const sandbox = { tracker: join(dir, 'does-not-exist.md'), lock: join(dir, 'career-ops-merge-tracker-test.lock') };
  try {
    // When mark-pdf-ready is run for any report number
    const r = runMarkPdfReady(['1', '--json'], sandbox);
    let parsed = null;
    try { parsed = JSON.parse(r.stdout); } catch { /* asserted below */ }

    // Then it fails closed with exit 2 (row-not-found family, not a usage error)
    if (r.code === 2 && parsed?.code === 'no-tracker') {
      pass('missing tracker: exit 2 with no-tracker code');
    } else {
      fail(`missing tracker: code=${r.code} json=${JSON.stringify(parsed)}\n${r.stdout}${r.stderr}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── 11. Tracker with no PDF column -> exit 1 ──
{
  // Given a header that resolveColumns recognizes as an alias-based header
  // (num/company/role/score/status all present, so it does NOT fall back to
  // LEGACY_COLMAP — which does have a pdf column) but genuinely omits PDF
  const NO_PDF_COLUMN = `# Applications Tracker

| # | Date | Company | Role | Score | Status | Report | Notes |
|---|------|---------|------|-------|--------|--------|-------|
| 1 | 2026-06-01 | Acme | Backend Engineer | 4.2/5 | Evaluated | [1](../reports/001-acme-2026-06-01.md) | — |
`;
  const sb = makeSandbox(NO_PDF_COLUMN);
  try {
    // When mark-pdf-ready is run for any report number
    const r = runMarkPdfReady(['1', '--json'], sb);
    let parsed = null;
    try { parsed = JSON.parse(r.stdout); } catch { /* asserted below */ }

    // Then it exits 1 with the no-pdf-column code, not a crash
    if (r.code === 1 && parsed?.code === 'no-pdf-column') {
      pass('no-pdf-column: exit 1 when the tracker has no PDF column');
    } else {
      fail(`no-pdf-column: code=${r.code} json=${JSON.stringify(parsed)}\n${r.stdout}${r.stderr}`);
    }
  } finally {
    rmSync(sb.dir, { recursive: true, force: true });
  }
}

// ── 12. Lock timeout: structured exit 4, no write ──
{
  // Given a lock already held by a live process (our own PID can never be recovered)
  const sb = makeSandbox(TRACKER_9);
  const before = readTracker(sb);
  mkdirSync(sb.lock, { recursive: true });
  writeFileSync(join(sb.lock, 'owner.json'), JSON.stringify({ pid: process.pid, token: 'test', tracker: sb.tracker }));
  try {
    // When mark-pdf-ready is run against that locked tracker with a short timeout
    const r = runMarkPdfReady(['1', '--json'], sb, { CAREER_OPS_TRACKER_LOCK_TIMEOUT_MS: '300' });
    let parsed = null;
    try { parsed = JSON.parse(r.stdout); } catch { /* asserted below */ }

    // Then it times out with exit 4 and writes nothing
    if (r.code === 4 && parsed?.code === 'lock-timeout' && readTracker(sb) === before) {
      pass('lock-timeout: exit 4 with structured JSON error, tracker untouched');
    } else {
      fail(`lock-timeout: code=${r.code} (want 4)\n${r.stdout}${r.stderr}`);
    }
  } finally {
    rmSync(sb.dir, { recursive: true, force: true });
  }
}

// ── 13. Non-timeout lock failure -> exit 1, not lock-timeout ──
{
  // Given a lock path whose parent is a regular file (mkdir fails with
  // ENOTDIR — a config error, not a busy lock)
  const dir = mkdtempSync(join(tmpdir(), 'co-markpdf-lockerr-'));
  const tracker = join(dir, 'applications.md');
  writeFileSync(tracker, TRACKER_9);
  const blocker = join(dir, 'career-ops-merge-tracker-blocker');
  writeFileSync(blocker, 'not a directory');
  const badLock = join(blocker, 'career-ops-merge-tracker-bad.lock');
  try {
    // When mark-pdf-ready is run against that unusable lock path
    const r = runMarkPdfReady(['1', '--json'], { tracker, lock: badLock });
    let parsed = null;
    try { parsed = JSON.parse(r.stdout); } catch { /* asserted below */ }

    // Then it fails as a config error (exit 1), keeping exit 4 reserved for retryable timeouts
    if (r.code === 1 && parsed?.code === 'lock-error') {
      pass('lock-error: filesystem lock failure exits 1, not lock-timeout');
    } else {
      fail(`lock-error: code=${r.code} (want 1) json=${parsed?.code}\n${r.stdout}${r.stderr}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── 14. Write failure surfaces as a structured error, not a stack ──
{
  if (process.platform !== 'win32' && process.getuid?.() === 0) {
    pass('write-failure: skipped (running as root — directory permissions are not enforced)');
  } else if (process.platform === 'win32' && !directoryDenyBinds()) {
    // Same escape hatch as root above. This suite mirrors set-status-tests.mjs's
    // write-failure test, and mirrored its Windows blind spot with it (#3423).
    pass('write-failure: skipped (an icacls write-deny does not bind this token - elevated shell)');
  } else {
    // Given the tracker's directory is readable but not writable
    const dir = mkdtempSync(join(tmpdir(), 'co-markpdf-wf-'));
    const roDir = join(dir, 'ro');
    mkdirSync(roDir);
    const tracker = join(roDir, 'applications.md');
    writeFileSync(tracker, TRACKER_9);
    const lock = join(dir, 'career-ops-merge-tracker-wf.lock');
    // On Windows, directory read-only bits don't block file creation — deny
    // write-data/append-data for Everyone (*S-1-1-0) via icacls instead
    // (mirrors tests/set-status.test.mjs's write-failure test).
    const denyWrite = () => process.platform === 'win32'
      ? execFileSync('icacls', [roDir, '/deny', '*S-1-1-0:(WD,AD)'])
      : chmodSync(roDir, 0o555);
    const restore = () => process.platform === 'win32'
      ? execFileSync('icacls', [roDir, '/remove:d', '*S-1-1-0'])
      : chmodSync(roDir, 0o755);
    denyWrite();
    try {
      // When mark-pdf-ready tries to flip report #1's PDF cell
      const r = runMarkPdfReady(['1', '--json'], { tracker, lock });
      let parsed = null;
      try { parsed = JSON.parse(r.stdout); } catch { /* asserted below */ }

      // Then the atomic write's failure surfaces as a structured error, not a raw stack trace
      if (r.code === 1 && parsed?.code === 'write-failure') {
        pass('write-failure: structured JSON error instead of a raw stack');
      } else {
        fail(`write-failure: code=${r.code} json=${parsed?.code}\n${r.stdout}${r.stderr}`);
      }
    } finally {
      restore();
      rmSync(dir, { recursive: true, force: true });
    }
  }
}

// ── 15. Usage error honors --json ──
{
  // Given no tracker state matters — this fails during arg parsing.
  // console.log ends stdout with a newline, so the JSON document is the last non-empty line.
  function lastJson(stdout) {
    return JSON.parse(stdout.trimEnd().split('\n').pop());
  }

  const sb = makeSandbox(TRACKER_9);
  try {
    // When mark-pdf-ready is run with --json and no positional arguments
    const noArgs = runMarkPdfReady(['--json'], sb);
    const noArgsMsg = 'Expected 1 argument: <report#>';
    let noArgsParsed = null;
    try { noArgsParsed = lastJson(noArgs.stdout); } catch { /* asserted below */ }

    // Then it exits 1, that last line is the usage payload, and the human line is on stderr
    if (
      noArgs.code === 1
      && JSON.stringify(noArgsParsed) === JSON.stringify({ error: noArgsMsg, code: 'usage' })
      && noArgs.stderr.includes(`❌ ${noArgsMsg}`)
    ) {
      pass('json usage: no args exits 1 with structured payload and ❌ on stderr');
    } else {
      fail(`json usage no-args: code=${noArgs.code} json=${JSON.stringify(noArgsParsed)}\nstdout=${noArgs.stdout}\nstderr=${noArgs.stderr}`);
    }

    // When an unknown flag is seen before --json is parsed (failUsage fires mid-argv)
    const unknown = runMarkPdfReady(['--not-a-flag', '--json'], sb);
    const unknownMsg = 'Unknown flag: --not-a-flag';
    let unknownParsed = null;
    try { unknownParsed = lastJson(unknown.stdout); } catch { /* asserted below */ }

    if (
      unknown.code === 1
      && JSON.stringify(unknownParsed) === JSON.stringify({ error: unknownMsg, code: 'usage' })
      && unknown.stderr.includes(`❌ ${unknownMsg}`)
    ) {
      pass('json usage: unknown flag exits 1 with structured payload and ❌ on stderr');
    } else {
      fail(`json usage unknown-flag: code=${unknown.code} json=${JSON.stringify(unknownParsed)}\nstdout=${unknown.stdout}\nstderr=${unknown.stderr}`);
    }
  } finally {
    rmSync(sb.dir, { recursive: true, force: true });
  }
}

// A row whose cells are tab-separated is a live application: set-status.mjs,
// followup-cadence.mjs, close-stale.mjs, reserve-report-num.mjs and the dashboard
// all read one. This reader split on '|' alone, the row came out short of the
// header width and was skipped, so a rendered PDF was reported as
// "No tracker row links report #N" and its flag stayed ❌.
{
  const TAB_TRACKER = [
    '# Applications Tracker',
    '',
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
    '|---|------|---------|------|-------|--------|-----|--------|-------|',
    '| 1 | 2026-12-01 | Acme | Engineer | 4.0/5 | Evaluated | ❌ | [1](reports/1-acme.md) | |',
    '| 2\t2026-12-02\tBeta Corp\tSenior Engineer\t4.2/5\tEvaluated\t❌\t[2](reports/2-beta.md)\t |',
    '',
  ].join('\n');
  const sb = makeSandbox(TAB_TRACKER);
  try {
    const res = runMarkPdfReady(['2', '--json'], sb);
    const row = readTracker(sb).split('\n').find(l => /Beta Corp/.test(l)) || '';
    // Read the row back the way the shared reader does: the cells are the tabs.
    const cells = row.replace(/^\s*\|/, '').replace(/\|\s*$/, '').split('\t').map(s => s.trim());
    if (res.code === 0 && cells.length === 9 && cells[6] === '✅'
      && cells[7] === '[2](reports/2-beta.md)' && cells[8] === '') {
      pass('a tab-separated row is found by its report number and keeps its own layout');
    } else {
      fail(`tab-separated row not marked: code=${res.code} stdout=${res.stdout.trim()} stderr=${res.stderr.trim()}\nrow=${JSON.stringify(row)}\ncells=${JSON.stringify(cells)}`);
    }
  } finally {
    rmSync(sb.dir, { recursive: true, force: true });
  }
}

// The two shapes the reader accepts but a naive rebuild breaks: a tab row with
// no closing pipe (its empty last cell is data, and adding a pipe shifts what
// trackerRowSeparator sees once the row holds one of its own) and a row whose
// Notes cell holds a pipe typed into it (the reader folds it, so the writer must
// index the folded cells or the flag lands on the note's tail).
{
  const UNCLOSED = [
    '# Applications Tracker',
    '',
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
    '|---|------|---------|------|-------|--------|-----|--------|-------|',
    '| 1 | 2026-12-01 | Acme | Engineer | 4.0/5 | Evaluated | ❌ | [1](reports/1-acme.md) | |',
    '| 2\t2026-12-02\tBeta Corp\tSenior Engineer\t4.2/5\tEvaluated\t❌\t[2](reports/2-beta.md)\t',
    '| 3\t2026-12-03\tGamma\tAnalyst\t4.1/5\tEvaluated\t❌\t[3](reports/3-gamma.md)\tasked about C|C++',
    '',
  ].join('\n');
  const sb = makeSandbox(UNCLOSED);
  try {
    const first = runMarkPdfReady(['2', '--json'], sb);
    const second = runMarkPdfReady(['3', '--json'], sb);
    const after = readTracker(sb);
    const lines = after.split('\n');
    const beta = lines.find(l => /Beta Corp/.test(l)) || '';
    const gamma = lines.find(l => /\bGamma\b/.test(l)) || '';
    const reparsed = parseTrackerRow(gamma, resolveColumns(lines), { allowTabs: true, allowIndentation: true });
    const betaCells = beta.replace(/^\s*\|/, '').split('\t').map(s => s.trim());
    if (first.code === 0 && second.code === 0
      && !beta.trimEnd().endsWith('|') && betaCells[6] === '✅' && betaCells[8] === ''
      && !gamma.trimEnd().endsWith('|') && reparsed && reparsed.num === 3
      && reparsed.pdf === '✅' && reparsed.report === '[3](reports/3-gamma.md)'
      && reparsed.notes.replace(/ \| /g, '|') === 'asked about C|C++') {
      pass('a tab row without a closing pipe stays readable, empty last cell and a pipe in Notes included');
    } else {
      fail(`unclosed tab row broken: first=${first.code} second=${second.code}\nbeta=${JSON.stringify(beta)}\ngamma=${JSON.stringify(gamma)}\nreparsed=${JSON.stringify(reparsed && { num: reparsed.num, pdf: reparsed.pdf, report: reparsed.report, notes: reparsed.notes })}`);
    }
  } finally {
    rmSync(sb.dir, { recursive: true, force: true });
  }
}

// A layout that puts Notes left of PDF: the reader folds a pipe in Notes back
// into that cell, so a writer using raw split indices sets the note's tail.
{
  const NOTES_BEFORE_PDF = [
    '# Applications Tracker',
    '',
    '| # | Date | Company | Role | Score | Status | Notes | PDF | Report |',
    '|---|------|---------|------|-------|--------|-------|-----|--------|',
    '| 4 | 2026-12-04 | Delta | Designer | 4.3/5 | Evaluated | asked about C|C++ | ❌ | [4](reports/4-delta.md) |',
    '',
  ].join('\n');
  const sb = makeSandbox(NOTES_BEFORE_PDF);
  try {
    const res = runMarkPdfReady(['4', '--json'], sb);
    const lines = readTracker(sb).split('\n');
    const row = parseTrackerRow(lines.find(l => /Delta/.test(l)) || '', resolveColumns(lines));
    // The reader folds a pipe in Notes to ' | ' on both sides, so the note reads
    // back with the spaces the fold puts there; the point is that it stays in
    // Notes and the flag lands on PDF.
    if (res.code === 0 && row && row.pdf === '✅' && row.notes.replace(/ \| /g, '|') === 'asked about C|C++' && row.report === '[4](reports/4-delta.md)') {
      pass('a pipe in Notes does not move the PDF column on a layout that puts Notes first');
    } else {
      fail(`notes-first layout mis-set: code=${res.code} row=${JSON.stringify(row && { pdf: row.pdf, notes: row.notes, report: row.report })}\nline=${JSON.stringify(lines.find(l => /Delta/.test(l)))}`);
    }
  } finally {
    rmSync(sb.dir, { recursive: true, force: true });
  }
}

// The row is the user's, so the rewrite keeps it byte for byte apart from the
// one cell: an indented row stays indented, and the padding inside every cell
// stays where it was (the table's alignment lives in those spaces).
{
  const PADDED = [
    '# Applications Tracker',
    '',
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
    '|---|------|---------|------|-------|--------|-----|--------|-------|',
    '| 1 | 2026-12-01 | Acme | Engineer | 4.0/5 | Evaluated | ❌ | [1](reports/1-acme.md) | ok |',
    '  | 2\t2026-12-02\t  Beta Corp  \tAnalyst\t4.1/5\tEvaluated\t❌\t[2](reports/2-beta.md)\tsecond |',
    '',
  ].join('\n');
  const sb = makeSandbox(PADDED);
  try {
    const res = runMarkPdfReady(['2', '--json'], sb);
    const lines = readTracker(sb).split('\n');
    const row = lines.find(l => /Beta Corp/.test(l)) || '';
    const expected = '  | 2\t2026-12-02\t  Beta Corp  \tAnalyst\t4.1/5\tEvaluated\t✅\t[2](reports/2-beta.md)\tsecond |';
    if (res.code === 0 && row === expected) {
      pass('an indented tab row keeps its indentation and every cell\'s padding');
    } else {
      fail(`indentation or padding moved: code=${res.code}\nexpected=${JSON.stringify(expected)}\nactual  =${JSON.stringify(row)}`);
    }
  } finally {
    rmSync(sb.dir, { recursive: true, force: true });
  }
}

// ── N. An indented example above the tracker does not supply the columns ──
{
  // The example's PDF label sits at the position where the tracker keeps its
  // Notes, so a reader that takes the first header it finds writes the tick
  // into the note and the note is lost (maintainer review on #10426).
  const TRACKER_WITH_EXAMPLE = `# Applications Tracker

   | # | Date | Company | Role | Score | Status | Notes | Report | PDF |
   |---|---|---|---|---|---|---|---|---|
   | 1 | 2026-05-01 | Sample Co | Demo Role | 3/5 | Example | a note | — | n/a |

| # | Date | Company | Role | Score | Status | PDF | Report | Notes |
|---|------|---------|------|-------|--------|-----|--------|-------|
| 1 | 2026-06-01 | Acme | Backend Engineer | 4.2/5 | Evaluated | ❌ | [1](../reports/001-acme-2026-06-01.md) | strong infra fit |
`;
  const sb = makeSandbox(TRACKER_WITH_EXAMPLE);
  try {
    const r = runMarkPdfReady(['1'], sb);
    const content = readTracker(sb);
    if (r.code === 0 && /\| 1 \| 2026-06-01 \| Acme \| Backend Engineer \| 4\.2\/5 \| Evaluated \| ✅ \|/.test(content)) {
      pass('indented example above the tracker: the tracker\'s own PDF cell is the one marked');
    } else {
      fail(`indented example above the tracker: code=${r.code}; the PDF cell was not marked\n${content}${r.stdout}${r.stderr}`);
    }
    if (content.includes('| strong infra fit |')) {
      pass('indented example above the tracker: the note survives');
    } else {
      fail(`indented example above the tracker: the note was overwritten\n${content}`);
    }
    if (content.includes('| 1 | 2026-05-01 | Sample Co | Demo Role | 3/5 | Example | a note | — | n/a |')) {
      pass('indented example above the tracker: the example is untouched');
    } else {
      fail(`indented example above the tracker: the example row was modified\n${content}`);
    }
  } finally {
    rmSync(sb.dir, { recursive: true, force: true });
  }
}
