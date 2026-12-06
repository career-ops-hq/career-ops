// tests/batch-split-root-data-dir.test.mjs — on a split-root install
// (CAREER_OPS_DATA_DIR / CAREER_OPS_ROOT / .career-ops-data), batch runtime
// files (batch-input.tsv, batch-state.tsv, logs/, tmp/, lock files, resolved
// prompts) stay under <data root>/batch/ while prompts and scripts stay in the
// code checkout (#8358). Single-root installs keep the original checkout layout.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync,
  readdirSync, readFileSync, realpathSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, relative, resolve } from 'node:path';
import { getBash, linkNodeModules, ROOT, toBashPath } from './helpers.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const RUNNER_SRC = readFileSync(join(ROOT, 'batch', 'batch-runner.sh'), 'utf8').replace(/\r\n/g, '\n');
const MODES = ['CAREER_OPS_DATA_DIR', 'CAREER_OPS_ROOT', 'marker'];
const CLEARED_ENV = [
  'CAREER_OPS_ROOT', 'CAREER_OPS_DATA_DIR', 'CAREER_OPS_TRACKER', 'CAREER_OPS_PROFILE',
  'CAREER_OPS_BATCH_STATE', 'CAREER_OPS_ADDITIONS', 'CAREER_OPS_REPORTS_DIR',
  'CAREER_OPS_FOLLOWUPS', 'CAREER_OPS_PDF_INDEX', 'CAREER_OPS_TRACKER_LOCK',
];

const STATE_HEADER = 'id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\tscore\terror\tretries\n';
const CAN_CHMOD = process.platform !== 'win32' && (typeof process.getuid !== 'function' || process.getuid() !== 0);

function write(file, content) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

function cleanEnv(extra = {}) {
  const env = { ...process.env };
  for (const key of CLEARED_ENV) delete env[key];
  return { ...env, ...extra };
}

function copyImportClosure(entry, targetRoot) {
  const seen = new Set();
  const stack = [resolve(ROOT, entry)];
  const IMPORT_RE = /(?:import|export)\s[^'"]*?from\s*['"](\.[^'"]+)['"]|import\(\s*['"](\.[^'"]+)['"]\s*\)|^import\s*['"](\.[^'"]+)['"]/gm;
  while (stack.length) {
    const file = stack.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    for (const m of readFileSync(file, 'utf8').matchAll(IMPORT_RE)) {
      const target = resolve(dirname(file), m[1] || m[2] || m[3]);
      if (existsSync(target)) stack.push(target);
    }
  }
  for (const file of seen) {
    const dest = join(targetRoot, relative(ROOT, file));
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(file, dest);
  }
}

const WORKER_STUB = [
  '#!/usr/bin/env bash',
  'set -euo pipefail',
  'promptfile=""',
  'prev=""',
  'for arg in "$@"; do',
  '  if [[ "$prev" == "--append-system-prompt-file" ]]; then promptfile="$arg"; fi',
  '  prev="$arg"',
  'done',
  'msg="${@: -1}"',
  'num="$(printf "%s" "$msg" | sed -n "s/.*Report number: \\([0-9]*\\).*/\\1/p")"',
  'date="$(printf "%s" "$msg" | sed -n "s/.*Date: \\([0-9-]*\\).*/\\1/p")"',
  'id="$(printf "%s" "$msg" | sed -n "s/.*Batch ID: \\([0-9]*\\).*/\\1/p")"',
  'printf "%s" "${CAREER_OPS_BATCH_STATE-unset}" > "$CAPTURE_DIR/batch-state-env.txt"',
  'printf "%s" "$promptfile" > "$CAPTURE_DIR/prompt-path.txt"',
  'cp "$promptfile" "$CAPTURE_DIR/prompt.md"',
  'root="${WORKER_DATA_ROOT}"',
  'mkdir -p "$root/reports" "$root/batch/tracker-additions"',
  'printf "# Acme\\n\\n**Score:** 4.5/5\\n" > "$root/reports/${num}-acme-${date}.md"',
  'printf "num\\tdate\\tcompany\\trole\\tstatus\\tscore\\tpdf\\treport\\tnotes\\turl\\n%s\\t%s\\tAcme\\tEngineer\\tEvaluated\\t4.5/5\\t❌\\t[%s](reports/%s-acme-%s.md)\\tfixture\\thttps://example.com/job-%s\\n" "$num" "$date" "$num" "$num" "$date" "$id" > "$root/batch/tracker-additions/${id}.tsv"',
  'printf \'{"status":"completed","report_num":"%s","score":4.5,"pdf":null}\\n\' "$num"',
  '',
].join('\n');

function makeRunnerCheckout(t, { readonly = false } = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'batch-split-root-')));
  const code = join(base, 'checkout');
  const binDir = join(base, 'bin');
  const captureDir = join(base, 'captures');
  for (const d of [join(code, 'batch'), binDir, captureDir]) mkdirSync(d, { recursive: true });

  write(join(code, 'batch', 'batch-runner.sh'), RUNNER_SRC);
  chmodSync(join(code, 'batch', 'batch-runner.sh'), 0o755);
  write(join(code, 'batch', 'batch-prompt.md'), '# Checkout full prompt\nURL: {{URL}}\n');
  write(join(code, 'batch', 'batch-prompt-match.md'), '# Checkout match prompt\nURL: {{URL}}\n');
  copyFileSync(join(ROOT, 'path-resolver.mjs'), join(code, 'path-resolver.mjs'));
  copyFileSync(join(ROOT, 'profile-language.mjs'), join(code, 'profile-language.mjs'));
  write(join(code, 'reserve-report-num.mjs'), "if (!process.argv.includes('--release')) console.log('001');\n");
  for (const stub of ['merge-tracker.mjs', 'reconcile-pipeline.mjs', 'verify-pipeline.mjs']) {
    write(join(code, stub), '// stub\n');
  }
  write(join(binDir, 'claude'), WORKER_STUB);
  write(join(binDir, 'curl'), '#!/usr/bin/env bash\nexit 1\n');
  chmodSync(join(binDir, 'claude'), 0o755);
  chmodSync(join(binDir, 'curl'), 0o755);

  const lockReadonly = () => {
    if (!CAN_CHMOD) return;
    chmodSync(join(code, 'batch'), 0o555);
    chmodSync(code, 0o555);
  };
  const unlock = () => {
    if (!CAN_CHMOD) return;
    try { chmodSync(code, 0o755); } catch { /* ignore */ }
    try { chmodSync(join(code, 'batch'), 0o755); } catch { /* ignore */ }
  };

  t.after(() => {
    unlock();
    rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  if (readonly) lockReadonly();
  return { base, code, binDir, captureDir, lockReadonly, unlock };
}

function runRunner(f, dataRoot, extraEnv = {}, extraArgs = []) {
  return spawnSync(
    getBash(),
    [toBashPath(join(f.code, 'batch', 'batch-runner.sh')), '--parallel', '1', '--max-retries', '0', '--rate-limit-sleep', '0', ...extraArgs],
    {
      cwd: f.base,
      encoding: 'utf8',
      timeout: 60_000,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: cleanEnv({
        PATH: `${f.binDir}${delimiter}${process.env.PATH}`,
        CAPTURE_DIR: f.captureDir,
        WORKER_DATA_ROOT: dataRoot,
        ...extraEnv,
      }),
    },
  );
}

// ── batch-runner.sh ──────────────────────────────────────────────────────────

for (const mode of MODES) {
  test(`batch-runner.sh keeps all runtime files under <data root>/batch/ on a read-only checkout (${mode})`, (t) => {
    const f = makeRunnerCheckout(t);
    const data = join(f.base, 'user-data');
    write(join(data, 'batch', 'batch-input.tsv'), 'id\turl\tsource\tnotes\n1\thttps://example.com/job-1\tpipeline\t-\n');

    const extraEnv = {};
    if (mode === 'marker') write(join(f.code, '.career-ops-data'), data);
    else extraEnv[mode] = data;

    const beforeCheckoutBatch = readdirSync(join(f.code, 'batch')).sort();
    // Freeze the checkout read-only before launching the runner so any stray
    // write (state, logs, locks, tmp, resolved prompt) fails immediately.
    f.lockReadonly();

    const r = runRunner(f, data, extraEnv);
    assert.equal(r.status, 0, describeSpawn(r, 'runner failed on read-only split-root checkout:\n'));

    assert.deepEqual(readdirSync(join(f.code, 'batch')).sort(), beforeCheckoutBatch,
      'batch-runner.sh wrote runtime files into the code checkout');
    assert.ok(existsSync(join(data, 'batch', 'batch-state.tsv')), 'batch-state.tsv missing from data root');
    assert.ok(existsSync(join(data, 'batch', 'logs', '001-1.log')), 'worker log missing from data root');
    const stateLines = readFileSync(join(data, 'batch', 'batch-state.tsv'), 'utf8').trim().split('\n');
    assert.equal(stateLines[1]?.split('\t')[2], 'completed', `unexpected state row:\n${stateLines.join('\n')}`);

    const exportedState = readFileSync(join(f.captureDir, 'batch-state-env.txt'), 'utf8');
    const norm = (p) => p.replace(/\\/g, '/');
    assert.equal(norm(exportedState), norm(join(data, 'batch', 'batch-state.tsv')),
      'CAREER_OPS_BATCH_STATE did not point at the data root');
    const promptPath = readFileSync(join(f.captureDir, 'prompt-path.txt'), 'utf8');
    assert.ok(norm(promptPath).startsWith(norm(join(data, 'batch'))),
      `resolved prompt was not written under data root: ${promptPath}`);
    assert.match(readFileSync(join(f.captureDir, 'prompt.md'), 'utf8'), /# Checkout full prompt/);
  });
}

test('batch-runner.sh --mode match still reads batch-prompt-match.md from the checkout on split-root', (t) => {
  const f = makeRunnerCheckout(t);
  const data = join(f.base, 'user-data');
  write(join(data, 'batch', 'batch-input.tsv'), 'id\turl\tsource\tnotes\n1\thttps://example.com/job-1\tpipeline\t-\n');
  f.lockReadonly();

  const r = runRunner(f, data, { CAREER_OPS_DATA_DIR: data }, ['--mode', 'match']);
  assert.equal(r.status, 0, describeSpawn(r, 'match mode failed on read-only split-root checkout:\n'));
  assert.match(readFileSync(join(f.captureDir, 'prompt.md'), 'utf8'), /# Checkout match prompt/);
  assert.ok(existsSync(join(data, 'batch', 'batch-state.tsv')));
});

test('two data roots sharing one read-only checkout keep independent queues, state and logs', (t) => {
  const f = makeRunnerCheckout(t, { readonly: true });
  const userA = join(f.base, 'user-a');
  const userB = join(f.base, 'user-b');
  write(join(userA, 'batch', 'batch-input.tsv'), 'id\turl\tsource\tnotes\n1\thttps://example.com/job-a\tpipeline\t-\n');
  write(join(userB, 'batch', 'batch-input.tsv'), 'id\turl\tsource\tnotes\n1\thttps://example.com/job-b\tpipeline\t-\n');

  const rA = runRunner(f, userA, { CAREER_OPS_DATA_DIR: userA });
  assert.equal(rA.status, 0, describeSpawn(rA, 'user A run failed:\n'));
  const rB = runRunner(f, userB, { CAREER_OPS_DATA_DIR: userB });
  assert.equal(rB.status, 0, describeSpawn(rB, 'user B run failed:\n'));

  assert.match(readFileSync(join(userA, 'batch', 'batch-state.tsv'), 'utf8'), /job-a/);
  assert.doesNotMatch(readFileSync(join(userA, 'batch', 'batch-state.tsv'), 'utf8'), /job-b/);
  assert.match(readFileSync(join(userB, 'batch', 'batch-state.tsv'), 'utf8'), /job-b/);
  assert.doesNotMatch(readFileSync(join(userB, 'batch', 'batch-state.tsv'), 'utf8'), /job-a/);
  assert.ok(!existsSync(join(f.code, 'batch', 'batch-state.tsv')));
});

test('batch-runner.sh single-root mode keeps runtime files in the checkout unchanged', (t) => {
  const f = makeRunnerCheckout(t);
  write(join(f.code, 'batch', 'batch-input.tsv'), 'id\turl\tsource\tnotes\n1\thttps://example.com/job-1\tpipeline\t-\n');

  const r = runRunner(f, f.code, {});
  assert.equal(r.status, 0, describeSpawn(r, 'single-root runner failed:\n'));
  assert.ok(existsSync(join(f.code, 'batch', 'batch-state.tsv')));
  assert.ok(existsSync(join(f.code, 'batch', 'logs', '001-1.log')));
});

// ── sync-batch-input.mjs ─────────────────────────────────────────────────────

function makeScriptFixture(t, scriptName, { assets = [], nodeModules = false } = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), `split-${scriptName.replace(/\W+/g, '-')}-`)));
  const code = join(base, 'checkout');
  const data = join(base, 'data-root');
  mkdirSync(join(code, 'batch'), { recursive: true });
  mkdirSync(data, { recursive: true });
  copyImportClosure(scriptName, code);
  for (const asset of assets) {
    const dest = join(code, asset);
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(join(ROOT, asset), dest);
  }
  if (nodeModules) {
    const skipReason = linkNodeModules(code, ROOT);
    if (skipReason) {
      rmSync(base, { recursive: true, force: true });
      t.skip(skipReason);
      return null;
    }
  }
  const unlock = () => {
    if (!CAN_CHMOD) return;
    try { chmodSync(code, 0o755); } catch { /* ignore */ }
    try { chmodSync(join(code, 'batch'), 0o755); } catch { /* ignore */ }
  };
  t.after(() => {
    unlock();
    rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  return { base, code, data, unlock };
}

test('sync-batch-input.mjs writes batch-input.tsv under data root on a read-only checkout and prefers data-root state', (t) => {
  const f = makeScriptFixture(t, 'sync-batch-input.mjs', { assets: ['tracker-aliases.json'], nodeModules: true });
  if (!f) return;
  write(join(f.data, 'data', 'pipeline.md'), [
    '## Pending',
    '- [ ] https://example.com/already-in-data-state | Acme | Engineer',
    '- [ ] https://example.com/only-in-checkout-state | Beta | Engineer',
    '- [ ] https://example.com/brand-new | Gamma | Engineer',
  ].join('\n') + '\n');
  write(join(f.data, 'batch', 'batch-state.tsv'),
    STATE_HEADER + '10\thttps://example.com/already-in-data-state\tcompleted\t-\t-\t010\t4.0\t-\t0\n');
  write(join(f.code, 'batch', 'batch-state.tsv'),
    STATE_HEADER + '20\thttps://example.com/only-in-checkout-state\tcompleted\t-\t-\t020\t4.0\t-\t0\n');

  if (CAN_CHMOD) {
    chmodSync(join(f.code, 'batch'), 0o555);
    chmodSync(f.code, 0o555);
  }

  const r = spawnSync(process.execPath, [join(f.code, 'sync-batch-input.mjs')], {
    cwd: f.base,
    encoding: 'utf8',
    timeout: 30_000,
    env: cleanEnv({ CAREER_OPS_DATA_DIR: f.data }),
  });
  assert.equal(r.status, 0, describeSpawn(r, 'sync-batch-input failed on read-only checkout:\n'));
  assert.ok(!existsSync(join(f.code, 'batch', 'batch-input.tsv')), 'wrote batch-input.tsv into checkout');
  const content = readFileSync(join(f.data, 'batch', 'batch-input.tsv'), 'utf8');
  assert.doesNotMatch(content, /already-in-data-state/, 'did not dedupe against data-root state');
  assert.match(content, /only-in-checkout-state/, 'data-root state should take precedence over checkout state');
  assert.match(content, /brand-new/);
  assert.match(content, /^11\t/m, 'next ID should follow data-root state max ID (10 -> 11)');
});

test('sync-batch-input.mjs falls back to checkout batch-state.tsv when data root has none', (t) => {
  const f = makeScriptFixture(t, 'sync-batch-input.mjs', { assets: ['tracker-aliases.json'], nodeModules: true });
  if (!f) return;
  write(join(f.data, 'data', 'pipeline.md'), [
    '## Pending',
    '- [ ] https://example.com/in-checkout-state | Beta | Engineer',
    '- [ ] https://example.com/new-job | Gamma | Engineer',
  ].join('\n') + '\n');
  write(join(f.code, 'batch', 'batch-state.tsv'),
    STATE_HEADER + '7\thttps://example.com/in-checkout-state\tcompleted\t-\t-\t007\t4.0\t-\t0\n');

  const r = spawnSync(process.execPath, [join(f.code, 'sync-batch-input.mjs')], {
    cwd: f.base,
    encoding: 'utf8',
    timeout: 30_000,
    env: cleanEnv({ CAREER_OPS_DATA_DIR: f.data }),
  });
  assert.equal(r.status, 0, describeSpawn(r));
  assert.ok(!existsSync(join(f.code, 'batch', 'batch-input.tsv')));
  const content = readFileSync(join(f.data, 'batch', 'batch-input.tsv'), 'utf8');
  assert.doesNotMatch(content, /in-checkout-state/, 'failed to dedupe against checkout fallback state');
  assert.match(content, /^8\thttps:\/\/example\.com\/new-job\t/m);
});

// ── reconcile-pipeline.mjs ───────────────────────────────────────────────────

test('reconcile-pipeline.mjs prefers data-root batch-state.tsv over checkout copy and handles missing data-root batch/', (t) => {
  const f = makeScriptFixture(t, 'reconcile-pipeline.mjs', { assets: ['tracker-aliases.json'], nodeModules: true });
  if (!f) return;
  const pipeline = join(f.data, 'data', 'pipeline.md');
  write(pipeline, '# Pipeline\n\n## Pending\n- [ ] https://example.com/from-data | Acme | Eng\n- [ ] https://example.com/from-checkout | Beta | Eng\n\n## Processed\n');

  // 1. Fresh split-root with no batch-state.tsv anywhere and no <data>/batch/ dir: exits 0 cleanly.
  const emptyRun = spawnSync(process.execPath, [join(f.code, 'reconcile-pipeline.mjs')], {
    cwd: f.base, encoding: 'utf8', timeout: 30_000, env: cleanEnv({ CAREER_OPS_DATA_DIR: f.data }),
  });
  assert.equal(emptyRun.status, 0, describeSpawn(emptyRun));
  assert.match(emptyRun.stdout, /No batch-state\.tsv found/);

  // 2. Both checkout and data root have batch-state.tsv: data root wins.
  write(join(f.code, 'batch', 'batch-state.tsv'),
    STATE_HEADER + '1\thttps://example.com/from-checkout\tcompleted\t-\t-\t001\t4.0\t-\t0\n');
  write(join(f.data, 'batch', 'batch-state.tsv'),
    STATE_HEADER + '1\thttps://example.com/from-data\tcompleted\t-\t-\t002\t4.5\t-\t0\n');
  write(join(f.data, 'reports', '002-acme.md'), '**Score:** 4.5/5\n**PDF:** not generated\n');

  const r = spawnSync(process.execPath, [join(f.code, 'reconcile-pipeline.mjs')], {
    cwd: f.base, encoding: 'utf8', timeout: 30_000, env: cleanEnv({ CAREER_OPS_DATA_DIR: f.data }),
  });
  assert.equal(r.status, 0, describeSpawn(r));
  const updated = readFileSync(pipeline, 'utf8');
  assert.match(updated, /^- \[x\] \[2\]\(\.\.\/reports\/002-acme\.md\) \| https:\/\/example\.com\/from-data/m);
  assert.match(updated, /^- \[ \] https:\/\/example\.com\/from-checkout/m);
});

// ── batch-tailor.mjs ─────────────────────────────────────────────────────────

test('batch-runner.sh preserves legacy checkout queue, state, and pending recovery records on first split-root run', (t) => {
  const f = makeRunnerCheckout(t);
  const data = join(f.base, 'user-data');
  // Seed legacy runtime files in the checkout (as a pre-split-root install would have).
  write(join(f.code, 'batch', 'batch-input.tsv'), [
    'id\turl\tsource\tnotes',
    '1\thttps://example.com/legacy-done\tpipeline\t-',
    '2\thttps://example.com/legacy-recovered\tpipeline\t-',
    '3\thttps://example.com/legacy-queued\tpipeline\t-',
  ].join('\n') + '\n');
  write(join(f.code, 'batch', 'batch-state.tsv'),
    STATE_HEADER + '1\thttps://example.com/legacy-done\tcompleted\t-\t-\t001\t4.2\t-\t0\n');
  const legacyRecDir = join(f.code, 'batch', 'batch-state-recovery.d');
  write(join(legacyRecDir, 'rec-legacy01'),
    '2\thttps://example.com/legacy-recovered\tcompleted\t-\t-\t002\t4.4\t-\t0\n');

  const beforeCheckoutBatch = readdirSync(join(f.code, 'batch')).sort();
  const beforeRecFiles = readdirSync(legacyRecDir).sort();
  if (CAN_CHMOD) {
    chmodSync(join(legacyRecDir, 'rec-legacy01'), 0o444);
    chmodSync(legacyRecDir, 0o555);
    chmodSync(join(f.code, 'batch', 'batch-input.tsv'), 0o444);
    chmodSync(join(f.code, 'batch', 'batch-state.tsv'), 0o444);
  }
  f.lockReadonly();

  try {
    const r1 = runRunner(f, data, { CAREER_OPS_DATA_DIR: data });
    assert.equal(r1.status, 0, describeSpawn(r1, 'first split-root migration run failed:\n'));

    // Checkout must remain completely untouched.
    assert.deepEqual(readdirSync(join(f.code, 'batch')).sort(), beforeCheckoutBatch);
    assert.deepEqual(readdirSync(legacyRecDir).sort(), beforeRecFiles);

    // Data-root state must preserve legacy completed row, merged legacy recovery
    // row, and the newly processed row 3.
    const state1 = readFileSync(join(data, 'batch', 'batch-state.tsv'), 'utf8');
    assert.match(state1, /^1\thttps:\/\/example\.com\/legacy-done\tcompleted\t/m);
    assert.match(state1, /^2\thttps:\/\/example\.com\/legacy-recovered\tcompleted\t/m);
    assert.match(state1, /^3\thttps:\/\/example\.com\/legacy-queued\tcompleted\t/m);
    assert.ok(!existsSync(join(data, 'batch', 'logs', '001-1.log')), 'legacy completed offer 1 must not be re-evaluated');
    assert.ok(!existsSync(join(data, 'batch', 'logs', '001-2.log')), 'legacy recovered offer 2 must not be re-evaluated');

    // Second run must not re-apply the legacy recovery record or re-run anything.
    const r2 = runRunner(f, data, { CAREER_OPS_DATA_DIR: data });
    assert.equal(r2.status, 0, describeSpawn(r2, 'second split-root run failed:\n'));
    assert.doesNotMatch(r2.stdout, /Reconciling .* recovery record/);
    assert.match(r2.stdout, /No offers to process/);
  } finally {
    f.unlock();
    if (CAN_CHMOD) {
      try { chmodSync(legacyRecDir, 0o755); } catch { /* ignore */ }
      try { chmodSync(join(legacyRecDir, 'rec-legacy01'), 0o644); } catch { /* ignore */ }
      try { chmodSync(join(f.code, 'batch', 'batch-input.tsv'), 0o644); } catch { /* ignore */ }
      try { chmodSync(join(f.code, 'batch', 'batch-state.tsv'), 0o644); } catch { /* ignore */ }
    }
  }
});

test('sync-batch-input.mjs preserves legacy checkout batch-input.tsv when data root has none', (t) => {
  const f = makeScriptFixture(t, 'sync-batch-input.mjs', { assets: ['tracker-aliases.json'], nodeModules: true });
  if (!f) return;
  write(join(f.code, 'batch', 'batch-input.tsv'),
    '# batch-input.tsv\n1\thttps://example.com/legacy-queued\tpipeline\tLegacy\n');
  write(join(f.data, 'data', 'pipeline.md'), [
    '## Pending',
    '- [ ] https://example.com/legacy-queued | Acme | Engineer',
    '- [ ] https://example.com/new-job | Gamma | Engineer',
  ].join('\n') + '\n');

  if (CAN_CHMOD) {
    chmodSync(join(f.code, 'batch', 'batch-input.tsv'), 0o444);
    chmodSync(join(f.code, 'batch'), 0o555);
    chmodSync(f.code, 0o555);
  }

  try {
    const r = spawnSync(process.execPath, [join(f.code, 'sync-batch-input.mjs')], {
      cwd: f.base,
      encoding: 'utf8',
      timeout: 30_000,
      env: cleanEnv({ CAREER_OPS_DATA_DIR: f.data }),
    });
    assert.equal(r.status, 0, describeSpawn(r));
    const content = readFileSync(join(f.data, 'batch', 'batch-input.tsv'), 'utf8');
    assert.match(content, /^1\thttps:\/\/example\.com\/legacy-queued\t/m, 'legacy queued row must be preserved');
    assert.match(content, /^2\thttps:\/\/example\.com\/new-job\t/m, 'new row must continue IDs after legacy input');
    assert.equal((content.match(/legacy-queued/g) || []).length, 1, 'legacy queued row must not be duplicated');
  } finally {
    f.unlock();
    if (CAN_CHMOD) {
      try { chmodSync(join(f.code, 'batch', 'batch-input.tsv'), 0o644); } catch { /* ignore */ }
    }
  }
});

test('batch-tailor.mjs names the data-root batch-state.tsv when neither root has one', (t) => {
  const f = makeScriptFixture(t, 'batch-tailor.mjs');
  if (!f) return;
  const r = spawnSync(process.execPath, [join(f.code, 'batch-tailor.mjs')], {
    cwd: f.base, encoding: 'utf8', timeout: 30_000, env: cleanEnv({ CAREER_OPS_DATA_DIR: f.data }),
  });
  assert.equal(r.status, 1, describeSpawn(r));
  assert.ok(r.stderr.includes(join(f.data, 'batch', 'batch-state.tsv')),
    `expected missing-file error to name the data-root path:\n${r.stderr}`);
});
