// tests/split-root.test.mjs — entry points that read both layers, run with the
// data root outside the checkout (#5115).
//
// CAREER_OPS_ROOT / CAREER_OPS_DATA_DIR / a .career-ops-data marker move the
// user layer out of the checkout. An entry point then has two roots to keep
// apart: system-layer files (modes/_shared.md, modes/oferta.md, the .mjs
// scripts) ship with the code, user-layer files (cv.md, config/profile.yml,
// modes/_profile.md, reports/, batch/tracker-additions/) follow the data root.
// Two entry points got that wrong, in opposite directions:
//
//   openrouter-runner.mjs   read the system modes from the DATA root, found
//                           none, and evaluated on a prompt with no shared
//                           rules and no evaluation mode.
//   batch/batch-runner.sh   built every path from the CHECKOUT, so workers were
//                           scored against the checkout's template profile and
//                           their reports and tracker lines were looked for in
//                           directories reserve-report-num.mjs and
//                           merge-tracker.mjs never read.
//
// Every data root here holds user-layer files ONLY. The existing
// openrouter-runner data-root test planted modes/apply.md inside its data root,
// which is the one thing a real data root never has and exactly what hid the
// first bug.
//
// Both entry points are driven through their real CLI, with the network and the
// worker replaced: a preloaded fetch stub stands in for OpenRouter, a `claude`
// stub on PATH stands in for the batch worker.
//
// The rest of the file covers the other call sites the 2026-10-11 audit found
// looking up a system file under the data root (findings F45, F62, F63), one
// case per site, each named for it:
//
//   web/src/...             the web loaders and routes that read a script, a
//                           mode or templates/states.yml. Each runs in a child
//                           (tests/helpers/split-root-web-probe.mjs) with cwd
//                           <checkout>/web, as `next start` runs.
//   ollama-eval.mjs,        reserved report numbers against the checkout's
//   openai-eval.mjs         tracker and batch state, not the data root's.
//
// Every site passed when these cases were added. A site that is found broken
// gets its case marked `{ todo: '<site>' }` until its fix lands, so CI stays
// green and the case flips to a normal one with the fix.
//
// Run:  node --test tests/split-root.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { getBash, rmSync, ROOT, toBashPath } from './helpers.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const TRACKER_HEADER = [
  '# Applications Tracker',
  '',
  '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
  '|---|------|---------|------|-------|--------|-----|--------|-------|',
];

/**
 * A data root with user-layer files only: reports 001-003, a tracker whose
 * highest row is 3, and a profile/_profile/_custom/cv each carrying a marker no
 * shipped file contains.
 */
function makeDataRoot(base, name = 'data-root') {
  const dir = join(base, name);
  for (const sub of ['reports', 'data', 'config', 'modes']) mkdirSync(join(dir, sub), { recursive: true });
  for (const n of ['001', '002', '003']) {
    writeFileSync(join(dir, 'reports', `${n}-acme-2026-01-01.md`), `# Evaluation ${n}\n\n**Score:** 4.5/5\n`);
  }
  writeFileSync(join(dir, 'data', 'applications.md'), [
    ...TRACKER_HEADER,
    '| 3 | 2026-01-01 | Acme | Eng | 4.5/5 | Applied | ✅ | [3](../reports/003-acme-2026-01-01.md) | — |',
    '',
  ].join('\n'));
  writeFileSync(join(dir, 'config', 'profile.yml'), 'candidate:\n  full_name: Data Root Candidate\nspend_tier: economy\n');
  writeFileSync(join(dir, 'modes', '_profile.md'), '# DATA-ROOT-PROFILE-MARKER\n');
  writeFileSync(join(dir, 'modes', '_custom.md'), '# DATA-ROOT-CUSTOM-MARKER\n');
  writeFileSync(join(dir, 'cv.md'), '# DATA-ROOT-CV-MARKER\n');
  return dir;
}

// Every override that outranks the resolved root is blanked, so a developer's
// own exports cannot point these runs at their real data (#3988).
function splitEnv(extra = {}) {
  return {
    ...process.env,
    CAREER_OPS_ROOT: '',
    CAREER_OPS_DATA_DIR: '',
    CAREER_OPS_TRACKER: '',
    CAREER_OPS_REPORTS_DIR: '',
    CAREER_OPS_ADDITIONS: '',
    CAREER_OPS_BATCH_STATE: '',
    CAREER_OPS_PROFILE: '',
    ...extra,
  };
}

// ── openrouter-runner.mjs ───────────────────────────────────────────────────

const VALID_EVALUATION = `
**URL:** https://example.com/job/123
**Score:** 4.2/5
**Decision:** Apply
**Legitimacy:** High Confidence

---

## Machine Summary
\`\`\`yaml
company: "Acme"
role: "Senior Backend Engineer"
score: 4.2
final_decision: "Apply"
\`\`\`

## A) Role Summary
Backend platform role focusing on distributed systems in Go and Node.js.
- Domain: Platform / Cloud
- Seniority: Senior
- Remote: Full

## B) Match with CV
| Requirement | Importance | Match | JD signal | Evidence / gap |
|---|---|---|---|---|
| Node.js | critical (stated) | ✅ Strong | "Expert Node.js" | cv.md: 5 years experience |

## C) Level and Strategy
Targeted at senior level with solid engineering ownership.

## D) Comp and Demand
Salary benchmark 120-140k EUR in line with market expectation.

## E) Customization Plan
Emphasize backend scale, microservices, and high-throughput queue architectures.

## F) Interview Plan
Prepare STAR stories for distributed systems troubleshooting and latency reduction.

## G) Posting Legitimacy
Verified direct company board with transparent company information. High Confidence.
`;

// Preloaded with --import. Records the request the runner would have sent to
// OpenRouter and answers it; any other request fails, so the test cannot reach
// the network.
const FETCH_STUB = `
import { writeFileSync } from 'node:fs';
const EVAL_REPLY = ${JSON.stringify(VALID_EVALUATION)};
globalThis.fetch = async (url, init = {}) => {
  if (!String(url).endsWith('/chat/completions')) throw new Error('split-root fixture: unexpected fetch ' + url);
  writeFileSync(process.env.SPLIT_ROOT_CAPTURE, String(init.body));
  const body = { choices: [{ message: { content: EVAL_REPLY } }], usage: {} };
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
};
`;

/** Run the real runner CLI under a data root and return the system prompt it sent. */
function sentSystemPrompt(base, dataRoot, args) {
  const stub = join(base, 'fetch-stub.mjs');
  writeFileSync(stub, FETCH_STUB);
  const capture = join(base, `request-${args[0]}.json`);
  const cwd = join(base, 'decoy-cwd');
  mkdirSync(cwd, { recursive: true });
  const r = spawnSync(process.execPath, ['--import', pathToFileURL(stub).href, join(ROOT, 'openrouter-runner.mjs'), ...args], {
    cwd, encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe'],
    // A pinned model skips the free-model listing, the runner's other request.
    // The batch state is the fixture's: the allocator reads the checkout's by
    // default, and a failed row there would move the report number.
    env: splitEnv({
      CAREER_OPS_ROOT: dataRoot,
      CAREER_OPS_BATCH_STATE: join(dataRoot, 'batch', 'batch-state.tsv'),
      OPENROUTER_API_KEY: 'split-root-fixture-key',
      CAREER_OPS_MODEL: 'fixture/model',
      SPLIT_ROOT_CAPTURE: capture,
    }),
  });
  assert.equal(r.error, undefined, `spawn failed: ${r.error?.message}`);
  assert.equal(r.status, 0, describeSpawn(r, `openrouter-runner ${args[0]} exited ${r.status}`));
  assert.ok(existsSync(capture), `openrouter-runner ${args[0]} sent no model request:\n${r.stdout}\n${r.stderr}`);
  const request = JSON.parse(readFileSync(capture, 'utf8'));
  return request.messages[0].content[0].text;
}

const systemMode = (name) => readFileSync(join(ROOT, 'modes', name), 'utf8');
// The runner drops the tool sections from the mode text it sends (#5809), so
// compare against the checkout's file as the runner sends it.
const { stripToolInstructions } = await import(pathToFileURL(join(ROOT, 'openrouter-runner.mjs')).href);
const sentMode = (name) => stripToolInstructions(systemMode(name));

test('openrouter-runner evaluate: system modes come from the checkout, user files from the data root', () => {
  const base = mkdtempSync(join(tmpdir(), 'split-root-or-eval-'));
  try {
    const dataRoot = makeDataRoot(base);
    for (const mode of ['_shared.md', 'oferta.md', 'auto-pipeline.md', 'apply.md']) {
      assert.ok(!existsSync(join(dataRoot, 'modes', mode)), `fixture error: the data root must not hold modes/${mode}`);
    }

    const prompt = sentSystemPrompt(base, dataRoot, ['evaluate', 'Acme Corp is hiring a Senior Platform Engineer in Berlin.']);

    assert.ok(prompt.includes(sentMode('_shared.md')), 'the system prompt is missing the checkout\'s modes/_shared.md');
    assert.ok(prompt.includes(sentMode('oferta.md')), 'the system prompt is missing the checkout\'s modes/oferta.md');
    assert.ok(prompt.includes('DATA-ROOT-PROFILE-MARKER'), 'the system prompt is missing the data root\'s modes/_profile.md');
    assert.ok(prompt.includes('DATA-ROOT-CV-MARKER'), 'the system prompt is missing the data root\'s cv.md');
    assert.ok(prompt.includes('Data Root Candidate'), 'the system prompt is missing the data root\'s config/profile.yml');

    // The report still follows the data root, numbered after the reports there.
    const written = readdirSync(join(dataRoot, 'reports')).filter((f) => f.startsWith('004-'));
    assert.equal(written.length, 1, `expected report 004 in the data root, found: ${readdirSync(join(dataRoot, 'reports')).join(', ')}`);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('openrouter-runner apply: modes/apply.md comes from the checkout', () => {
  const base = mkdtempSync(join(tmpdir(), 'split-root-or-apply-'));
  try {
    const dataRoot = makeDataRoot(base);
    const prompt = sentSystemPrompt(base, dataRoot, ['apply', '1']);

    assert.ok(prompt.includes(sentMode('_shared.md')), 'the system prompt is missing the checkout\'s modes/_shared.md');
    assert.ok(prompt.includes(sentMode('apply.md')), 'the system prompt is missing the checkout\'s modes/apply.md');
    assert.ok(prompt.includes('DATA-ROOT-PROFILE-MARKER'), 'the system prompt is missing the data root\'s modes/_profile.md');
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

// ── batch/batch-runner.sh ───────────────────────────────────────────────────

const RUNNER_SRC = readFileSync(join(ROOT, 'batch', 'batch-runner.sh'), 'utf8').replace(/\r\n/g, '\n');

// Runs a real root-level script from this checkout, so the fixture exercises the
// allocator and the merge the runner is supposed to agree with.
const realScriptShim = (name) => [
  "import { spawnSync } from 'node:child_process';",
  `const r = spawnSync(process.execPath, [${JSON.stringify(join(ROOT, name))}, ...process.argv.slice(2)], { stdio: 'inherit' });`,
  'process.exitCode = r.status ?? 1;',
  '',
].join('\n');

// The worker. Like a real one it resolves the prompt's repo-relative paths
// against its working directory unless the system prompt names a data root.
const WORKER_STUB = [
  '#!/usr/bin/env bash',
  'promptfile=""; model=""; prev=""; last=""',
  'for arg in "$@"; do',
  '  [[ "$prev" == "--append-system-prompt-file" ]] && promptfile="$arg"',
  '  [[ "$prev" == "--model" ]] && model="$arg"',
  '  prev="$arg"; last="$arg"',
  'done',
  'cp "$promptfile" "$CAPTURE_DIR/system-prompt.md"',
  'printf \'%s\' "$model" > "$CAPTURE_DIR/model.txt"',
  'field() { printf \'%s\' "$last" | sed -n "s/.*$1: \\([^ ]*\\).*/\\1/p"; }',
  'num="$(field "Report number")"; id="$(field "Batch ID")"; date="$(field "Date")"',
  'root="$(sed -n \'s/^Data root: //p\' "$promptfile" | head -n 1)"',
  '[[ -n "$root" ]] || root="$PWD"',
  '[[ "${WORKER_WRITES:-yes}" == "yes" ]] || exit 1',
  'mkdir -p "$root/reports" "$root/batch/tracker-additions"',
  'printf \'# Evaluation: Acme\\n\\n**Score:** 4.5/5\\n**URL:** https://example.com/one\\n**Legitimacy:** High\\n\\n## Job Description (archived verbatim)\\n\\nFixture JD.\\n\' > "$root/reports/$num-acme-$date.md"',
  'printf \'num\\tdate\\tcompany\\trole\\tstatus\\tscore\\tpdf\\treport\\tnotes\\turl\\n%s\\t%s\\tAcme\\tPlatform Engineer\\tEvaluated\\t4.5/5\\t❌\\t[%s](reports/%s-acme-%s.md)\\tfixture\\thttps://example.com/one\\n\' "$num" "$date" "$num" "$num" "$date" > "$root/batch/tracker-additions/$id.tsv"',
  'printf \'```json\\n{"status":"completed","id":"%s","report_num":"%s","score":4.5}\\n```\\n\' "$id" "$num"',
  '',
].join('\n');

/**
 * A scratch checkout: the real runner and path resolver, the real allocator
 * and merge behind shims, and decoy user files that must never be read. The
 * decoys make a wrong root visible instead of merely absent.
 */
function makeCheckout(base, { realTools }) {
  const dir = join(base, 'checkout');
  const binDir = join(base, 'bin');
  const captureDir = join(base, 'captures');
  for (const d of [join(dir, 'batch'), join(dir, 'config'), join(dir, 'modes'), binDir, captureDir]) mkdirSync(d, { recursive: true });

  writeFileSync(join(dir, 'batch', 'batch-runner.sh'), RUNNER_SRC);
  chmodSync(join(dir, 'batch', 'batch-runner.sh'), 0o755);
  writeFileSync(join(dir, 'batch', 'batch-prompt.md'), 'Fixture worker prompt.\n\nReport: reports/{{REPORT_NUM}}-{company-slug}-{{DATE}}.md\nTracker: batch/tracker-additions/{{ID}}.tsv\n');
  writeFileSync(join(dir, 'batch', 'batch-input.tsv'), 'id\turl\tsource\tnotes\n1\thttps://example.com/one\tfixture\t-\n');
  copyFileSync(join(ROOT, 'path-resolver.mjs'), join(dir, 'path-resolver.mjs'));

  if (realTools) {
    for (const name of ['reserve-report-num.mjs', 'merge-tracker.mjs']) writeFileSync(join(dir, name), realScriptShim(name));
  } else {
    writeFileSync(join(dir, 'reserve-report-num.mjs'), "if (!process.argv.includes('--release')) console.log('001');\n");
    writeFileSync(join(dir, 'merge-tracker.mjs'), '// No merge in this fixture.\n');
  }
  for (const name of ['reconcile-pipeline.mjs', 'verify-pipeline.mjs']) writeFileSync(join(dir, name), '// Not under test here.\n');

  writeFileSync(join(dir, 'config', 'profile.yml'), 'candidate:\n  full_name: Checkout Decoy\nspend_tier: premium\n');
  writeFileSync(join(dir, 'modes', '_profile.md'), '# CHECKOUT-DECOY-PROFILE\n');
  writeFileSync(join(dir, 'modes', '_custom.md'), '# CHECKOUT-DECOY-CUSTOM\n');

  writeFileSync(join(binDir, 'claude'), WORKER_STUB);
  // No network: the JD prefetch falls through to the worker's own fetch.
  writeFileSync(join(binDir, 'curl'), '#!/usr/bin/env bash\nexit 1\n');
  chmodSync(join(binDir, 'claude'), 0o755);
  chmodSync(join(binDir, 'curl'), 0o755);
  return { dir, binDir, captureDir };
}

function runBatch(checkout, env) {
  return spawnSync(getBash(), [toBashPath(join(checkout.dir, 'batch', 'batch-runner.sh')), '--parallel', '1', '--max-retries', '0', '--rate-limit-sleep', '0'], {
    cwd: checkout.dir, encoding: 'utf8', timeout: 120_000, stdio: ['ignore', 'pipe', 'pipe'],
    env: splitEnv({
      PATH: `${checkout.binDir}${delimiter}${process.env.PATH}`,
      CAPTURE_DIR: checkout.captureDir,
      ...env,
    }),
  });
}

const listDir = (dir) => (existsSync(dir) ? readdirSync(dir) : []);

function assertDataRootPersonalization(prompt) {
  for (const marker of ['DATA-ROOT-PROFILE-MARKER', 'Data Root Candidate', 'DATA-ROOT-CUSTOM-MARKER']) {
    assert.ok(prompt.includes(marker), `the worker prompt is missing the data root's personalization (${marker})`);
  }
  for (const decoy of ['CHECKOUT-DECOY-PROFILE', 'Checkout Decoy', 'CHECKOUT-DECOY-CUSTOM']) {
    assert.ok(!prompt.includes(decoy), `the worker prompt carries the checkout's personalization (${decoy})`);
  }
}

test('batch-runner: personalization, spend_tier, reports and tracker additions follow the data root', () => {
  const base = mkdtempSync(join(tmpdir(), 'split-root-batch-'));
  try {
    const dataRoot = makeDataRoot(base);
    const checkout = makeCheckout(base, { realTools: true });

    const r = runBatch(checkout, { CAREER_OPS_ROOT: dataRoot });
    const output = `${r.stdout}\n${r.stderr}`;
    assert.equal(r.error, undefined, `spawn failed: ${r.error?.message}`);
    assert.equal(r.status, 0, describeSpawn(r, `batch-runner exited ${r.status}:\n${output}`));

    // 1. The worker was briefed with the data root's personalization.
    const promptPath = join(checkout.captureDir, 'system-prompt.md');
    assert.ok(existsSync(promptPath), `the worker was never launched:\n${output}`);
    assertDataRootPersonalization(readFileSync(promptPath, 'utf8'));

    // 2. spend_tier is the data root's (economy), not the checkout's (premium)
    //    or the default (standard). The expected model is read from the
    //    runner's own tier table, so a model bump does not touch this test.
    const economyModel = RUNNER_SRC.match(/^\s*economy\) echo "([^"]+)"/m)?.[1];
    assert.ok(economyModel, 'could not read the economy model out of spend_tier_to_model()');
    assert.equal(readFileSync(join(checkout.captureDir, 'model.txt'), 'utf8'), economyModel,
      'the worker model was not resolved from the data root\'s spend_tier');

    // 3. The runner looked for the report where the allocator numbered it.
    //    Reports 001-003 and tracker row 3 exist only in the data root, so the
    //    real allocator hands out 004; "completed" means the runner then found
    //    a report 004 in its own reports directory.
    const state = readFileSync(join(checkout.dir, 'batch', 'batch-state.tsv'), 'utf8').trim().split('\n');
    const row = state[1]?.split('\t') ?? [];
    assert.deepEqual([row[2], row[5], row[6]], ['completed', '004', '4.5'],
      `expected offer 1 completed as report 004 with score 4.5, got: ${JSON.stringify(row)}\n${output}`);
    assert.equal(listDir(join(dataRoot, 'reports')).filter((f) => f.startsWith('004-acme-')).length, 1,
      'report 004 is not in the data root');
    assert.deepEqual(listDir(join(checkout.dir, 'reports')), [], 'a report was written into the checkout');
    assert.deepEqual(listDir(join(dataRoot, 'reports')).filter((f) => f.includes('RESERVED')), [],
      'the report-number reservation was not released');

    // 4. The tracker line was read from the directory merge-tracker.mjs merges,
    //    by the real merge, into the data root's tracker.
    assert.deepEqual(listDir(join(checkout.dir, 'batch', 'tracker-additions')), [],
      'a tracker addition was left in the checkout, where merge-tracker.mjs never looks');
    const tracker = readFileSync(join(dataRoot, 'data', 'applications.md'), 'utf8');
    const merged = tracker.split('\n').find((line) => /^\|\s*4\s*\|/.test(line)) ?? '';
    assert.ok(/Acme/.test(merged) && /4\.5\/5/.test(merged),
      `the batch result never reached the data root's tracker:\n${tracker}\n${output}`);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('batch-runner: a .career-ops-data marker with a relative path is honored like the env override', () => {
  const base = mkdtempSync(join(tmpdir(), 'split-root-batch-marker-'));
  try {
    makeDataRoot(base, 'marked-root');
    const checkout = makeCheckout(base, { realTools: false });
    // Relative to the checkout, the way path-resolver.mjs resolves it.
    writeFileSync(join(checkout.dir, '.career-ops-data'), '../marked-root\n');

    const r = runBatch(checkout, { WORKER_WRITES: 'no' });
    const promptPath = join(checkout.captureDir, 'system-prompt.md');
    assert.ok(existsSync(promptPath), `the worker was never launched:\n${r.stdout}\n${r.stderr}`);
    assertDataRootPersonalization(readFileSync(promptPath, 'utf8'));
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('batch-runner: with no data root configured, nothing about the checkout layout changes', () => {
  const base = mkdtempSync(join(tmpdir(), 'split-root-batch-default-'));
  try {
    const checkout = makeCheckout(base, { realTools: false });

    const r = runBatch(checkout, {});
    const output = `${r.stdout}\n${r.stderr}`;
    assert.equal(r.status, 0, describeSpawn(r, `batch-runner exited ${r.status}:\n${output}`));

    const prompt = readFileSync(join(checkout.captureDir, 'system-prompt.md'), 'utf8');
    assert.ok(prompt.includes('CHECKOUT-DECOY-PROFILE'), 'the default layout no longer injects the checkout\'s modes/_profile.md');
    assert.ok(!/^Data root:/m.test(prompt), 'the default layout prompt gained a data-root section');

    assert.equal(listDir(join(checkout.dir, 'reports')).filter((f) => f.startsWith('001-acme-')).length, 1,
      `the default layout no longer writes reports into the checkout:\n${output}`);
    const row = readFileSync(join(checkout.dir, 'batch', 'batch-state.tsv'), 'utf8').trim().split('\n')[1]?.split('\t') ?? [];
    assert.equal(row[2], 'completed', `expected offer 1 completed, got: ${JSON.stringify(row)}\n${output}`);
    assert.deepEqual(listDir(join(checkout.dir, 'batch', 'tracker-additions')), ['1.tsv']);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

// ── web/src: loaders and routes that read system files (F45, F62) ───────────

const WEB_PROBE = join(ROOT, 'tests', 'helpers', 'split-root-web-probe.mjs');
const DECOY_MODE = 'DATA-ROOT-DECOY-MODE: a data root never holds system modes\n';

/**
 * makeDataRoot() plus what the web sites read: a market modes_dir and a user CV
 * template in the profile, the template itself, a pipeline row to skip, and
 * decoy system modes. A loader that reads the data root's modes/ picks up the
 * decoy marker instead of finding nothing.
 */
function makeWebDataRoot(base) {
  const dir = makeDataRoot(base);
  writeFileSync(join(dir, 'config', 'profile.yml'), [
    'candidate:',
    '  full_name: Data Root Candidate',
    'language:',
    '  modes_dir: modes/de',
    'cv:',
    '  template: split-root',
    '',
  ].join('\n'));
  mkdirSync(join(dir, 'data', 'templates'), { recursive: true });
  copyFileSync(join(ROOT, 'templates', 'cv-template.html'), join(dir, 'data', 'templates', 'cv-template.split-root.html'));
  writeFileSync(join(dir, 'data', 'pipeline.md'), '# Pipeline\n\n## Pending\n\n- [ ] https://example.com/split-root/skip | Acme | Eng\n');
  for (const mode of ['discover.md', 'cv-ingest.md']) writeFileSync(join(dir, 'modes', mode), DECOY_MODE);
  return dir;
}

/** Run one probe case under a data root and return what it reported. */
function webProbe(name, dataRoot, base, extraEnv = {}) {
  const out = join(base, `probe-${name}.json`);
  const r = spawnSync(process.execPath, ['--no-warnings', '--experimental-strip-types', WEB_PROBE, name], {
    cwd: join(ROOT, 'web'), encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe'],
    env: splitEnv({
      CAREER_OPS_ROOT: dataRoot,
      // Unset, so each module finds the checkout as `next start` does: the
      // parent of its cwd.
      CAREER_OPS_CODE_ROOT: '',
      CAREER_OPS_PDF_INDEX: '',
      CAREER_OPS_PORTALS: '',
      CAREER_OPS_FOLLOWUPS_LOCK: '',
      SPLIT_ROOT_OUT: out,
      SPLIT_ROOT_SPAWN_CAPTURE: join(base, `spawn-${name}.txt`),
      ...extraEnv,
    }),
  });
  assert.equal(r.error, undefined, `spawn failed: ${r.error?.message}`);
  assert.equal(r.status, 0, describeSpawn(r, `web probe ${name} exited ${r.status}`));
  return JSON.parse(readFileSync(out, 'utf8'));
}

/** Run a web case in its own scratch base and data root. */
function withWebDataRoot(fn) {
  const base = mkdtempSync(join(tmpdir(), 'split-root-web-'));
  try {
    return fn(makeWebDataRoot(base), base);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

// A route that passed every check reached the CLI stub, which throws.
const STUB_REACHED = JSON.stringify({ error: 'split-root fixture: no AI process may start' });

test('web lib/core/followups-lock.ts: holds the core follow-ups lock (followup-seed.mjs)', () => {
  withWebDataRoot((dataRoot, base) => {
    const lockDir = join(realpathSync(tmpdir()), `career-ops-followups-split-root-${process.pid}`);
    const result = webProbe('followups-lock', dataRoot, base, { CAREER_OPS_FOLLOWUPS_LOCK: lockDir });
    assert.equal(result.heldDuringWrite, true,
      'the write ran without the core follow-ups lock: followup-seed.mjs was looked for under the data root');
    assert.equal(existsSync(lockDir), false, 'the follow-ups lock was not released');
  });
});

test('web lib/core/pipeline.ts: adds offers through scan.mjs and lib/local-today.mjs', () => {
  withWebDataRoot((dataRoot, base) => {
    const result = webProbe('pipeline', dataRoot, base);
    assert.deepEqual(result, { added: 1 });
    assert.match(readFileSync(join(dataRoot, 'data', 'pipeline.md'), 'utf8'), /example\.com\/split-root\/pipeline/,
      'the offer did not reach the data root\'s pipeline.md');
    assert.match(readFileSync(join(dataRoot, 'data', 'scan-history.tsv'), 'utf8'), /example\.com\/split-root\/pipeline/,
      'the offer did not reach the data root\'s scan-history.tsv');
  });
});

test('web app/api/run/route.ts evaluate: finds the modes_dir evaluation mode in the checkout', () => {
  withWebDataRoot((dataRoot, base) => {
    const result = webProbe('run-evaluate', dataRoot, base);
    assert.equal(result.body, STUB_REACHED, `the run stopped before the CLI (HTTP ${result.status})`);
    assert.match(result.spawned, /modes[\\/]de[\\/][^"\s]+\.md/,
      'the prompt does not name the modes/de evaluation mode: language.modes_dir was checked against the data root');
  });
});

test('web app/api/run/route.ts pdf: finds generate-pdf.mjs in the checkout', () => {
  withWebDataRoot((dataRoot, base) => {
    const result = webProbe('run-pdf', dataRoot, base);
    assert.equal(result.body, STUB_REACHED,
      `the pdf run stopped before the CLI (HTTP ${result.status}): generate-pdf.mjs was looked for under the data root`);
  });
});

// run/route.ts hands resolveCvTemplate() the same `codeRoot` it checks
// generate-pdf.mjs against, which the case above covers. The template is used
// only after the worker answers, so this case calls the resolver directly.
test('web lib/core/cv-template.mjs (run/route.ts pdf): resolves the user template through the checkout\'s cv-templates.mjs', () => {
  withWebDataRoot((dataRoot, base) => {
    const result = webProbe('cv-template', dataRoot, base);
    assert.equal(result.template, 'data/templates/cv-template.split-root.html',
      'the user\'s cv.template was replaced by the base template: cv-templates.mjs was looked for under the data root');
  });
});

test('web app/api/inbox/skip/route.ts: finds pipeline-lock.mjs in the checkout', () => {
  withWebDataRoot((dataRoot, base) => {
    const result = webProbe('inbox-skip', dataRoot, base);
    assert.equal(result.status, 200, `inbox skip answered HTTP ${result.status}: ${result.body}`);
    assert.match(readFileSync(join(dataRoot, 'data', 'pipeline.md'), 'utf8'), /^- \[x\] https:\/\/example\.com\/split-root\/skip /m,
      'the data root\'s pipeline row was not checked off');
  });
});

test('web lib/core/pdf-index.ts: loads tracker-utils.mjs from the checkout', () => {
  withWebDataRoot((dataRoot, base) => {
    const result = webProbe('pdf-index', dataRoot, base);
    assert.equal(result.indexPath, join(realpathSync(dataRoot), 'data', 'pdf-index.tsv'),
      'no PDF index path: tracker-utils.mjs was looked for under the data root');
  });
});

test('web lib/core/text-key.ts: loads normalizeTextKey from the checkout\'s tracker-parse.mjs', () => {
  withWebDataRoot((dataRoot, base) => {
    const result = webProbe('text-key', dataRoot, base);
    assert.equal(result.isCore, true, 'the web fell back to its local key: tracker-parse.mjs was looked for under the data root');
  });
});

test('web lib/core/states.ts: reads templates/states.yml from the checkout', async () => {
  const { load } = await import('js-yaml');
  const shipped = load(readFileSync(join(ROOT, 'templates', 'states.yml'), 'utf8')).states;
  withWebDataRoot((dataRoot, base) => {
    const { states } = webProbe('states', dataRoot, base);
    assert.deepEqual(states.map((s) => [s.label, s.aliases]), shipped.map((s) => [s.label, s.aliases ?? []]),
      'the states are not the checkout\'s states.yml: the web fell back to its built-in list without aliases');
  });
});

test('web app/api/explore/ai/route.ts: reads modes/discover.md from the checkout', () => {
  withWebDataRoot((dataRoot, base) => {
    const result = webProbe('explore-ai', dataRoot, base);
    assert.equal(result.body, STUB_REACHED, `AI search stopped before the CLI (HTTP ${result.status})`);
    assert.ok(result.spawned.includes(readFileSync(join(ROOT, 'modes', 'discover.md'), 'utf8')),
      'the prompt is missing the checkout\'s modes/discover.md');
    assert.ok(!result.spawned.includes(DECOY_MODE), 'the prompt carries the data root\'s decoy modes/discover.md');
  });
});

test('web app/api/cv/ingest/route.ts: never reads modes/cv-ingest.md from the data root', () => {
  withWebDataRoot((dataRoot, base) => {
    const result = webProbe('cv-ingest', dataRoot, base);
    assert.equal(result.body, STUB_REACHED, `CV ingest stopped before the CLI (HTTP ${result.status})`);
    assert.ok(!result.spawned.includes(DECOY_MODE), 'the prompt carries the data root\'s decoy modes/cv-ingest.md');
    // The checkout ships no modes/cv-ingest.md yet, so the route uses its inline
    // prompt. Once one ships, the prompt must carry it.
    const shipped = join(ROOT, 'modes', 'cv-ingest.md');
    if (existsSync(shipped)) {
      assert.ok(result.spawned.includes(readFileSync(shipped, 'utf8')), 'the prompt is missing the checkout\'s modes/cv-ingest.md');
    }
  });
});

// ── ollama-eval.mjs, openai-eval.mjs: report-number reservation (F63) ───────

/**
 * Run a local-model evaluator against a data root, with its HTTP API stubbed,
 * and return the new report files in the data root. The data root's batch state
 * marks report 004 failed; only an allocator that reads the data root's batch
 * state skips it.
 */
function runLocalEvaluator(script, answerBody, extraArgs) {
  const base = mkdtempSync(join(tmpdir(), `split-root-${script.replace('.mjs', '')}-`));
  try {
    const dataRoot = makeDataRoot(base);
    mkdirSync(join(dataRoot, 'batch'), { recursive: true });
    writeFileSync(join(dataRoot, 'batch', 'batch-state.tsv'),
      'id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\tscore\terror\tretries\n'
      + '9\thttps://example.com/failed\tfailed\t-\t-\t004\t-\tfixture\t0\n');
    const stub = join(base, 'fetch-stub.mjs');
    writeFileSync(stub, `const EVAL_REPLY = ${JSON.stringify(VALID_EVALUATION)};
globalThis.fetch = async (input) => {
  const path = new URL(String(input)).pathname;
  ${answerBody}
  throw new Error('split-root fixture: unexpected fetch ' + input);
};
`);
    const cwd = join(base, 'decoy-cwd');
    mkdirSync(cwd, { recursive: true });
    const env = Object.fromEntries(Object.entries(splitEnv({ CAREER_OPS_ROOT: dataRoot, DOTENV_CONFIG_QUIET: 'true' }))
      .filter(([key]) => !/^(OLLAMA_|OPENAI_|NODE_OPTIONS$|HTTPS?_PROXY$|ALL_PROXY$)/i.test(key)));
    const r = spawnSync(process.execPath, ['--import', pathToFileURL(stub).href, join(ROOT, script),
      ...extraArgs, 'Acme Corp is hiring a Senior Platform Engineer in Berlin.'], {
      cwd, encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe'], env,
    });
    assert.equal(r.error, undefined, `spawn failed: ${r.error?.message}`);
    assert.equal(r.status, 0, describeSpawn(r, `${script} exited ${r.status}`));
    return readdirSync(join(dataRoot, 'reports')).filter((f) => !/^00[1-3]-/.test(f));
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

function assertReservedFromDataRoot(script, reports) {
  assert.deepEqual(reports.map((f) => f.slice(0, 4)), ['005-'],
    `${script} wrote ${JSON.stringify(reports)}: expected one report numbered 005, after the data root's failed 004`);
}

test('ollama-eval.mjs: reserves the report number against the data root', () => {
  const answer = `if (path === '/api/tags') return new Response('{"models":[{"name":"split-root"}]}', { status: 200 });
  if (path === '/api/chat') {
    const body = JSON.stringify({ message: { content: EVAL_REPLY }, done: false }) + '\\n'
      + JSON.stringify({ message: { content: '' }, done: true }) + '\\n';
    return new Response(body, { status: 200, headers: { 'content-type': 'application/x-ndjson' } });
  }`;
  assertReservedFromDataRoot('ollama-eval.mjs',
    runLocalEvaluator('ollama-eval.mjs', answer, ['--url', 'http://127.0.0.1:11434', '--model', 'split-root']));
});

test('openai-eval.mjs: reserves the report number against the data root', () => {
  const answer = `if (path === '/v1/chat/completions') {
    const event = (obj) => 'data: ' + JSON.stringify(obj) + '\\n\\n';
    const body = event({ choices: [{ delta: { content: EVAL_REPLY }, finish_reason: null }] })
      + event({ choices: [{ delta: {}, finish_reason: 'stop' }] }) + 'data: [DONE]\\n\\n';
    return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }`;
  assertReservedFromDataRoot('openai-eval.mjs',
    runLocalEvaluator('openai-eval.mjs', answer, ['--url', 'http://127.0.0.1:1234/v1', '--model', 'split-root']));
});
