// User Layer paths in batch-tailor.mjs, cv-templates.mjs and openrouter-runner.mjs
// must follow the data root (getCareerOpsRoot(): CAREER_OPS_ROOT /
// CAREER_OPS_DATA_DIR > .career-ops-data marker > repo root), while System
// Layer paths (batch prompts/scripts, templates/) stay on the code checkout.
// Batch runtime state (batch/batch-state.tsv) prefers the data root and falls
// back to the code checkout for older installs.
//
// Each script used to resolve reports/, config/profile.yml or
// data/model-blacklist.json off its own __dirname, so with an external data
// root it silently read the code checkout instead: batch-tailor handed the
// worker no report, cv-templates ignored the user's chosen template, and
// openrouter-runner could not find a report it had just written.
//
// Every case runs the real CLI as a child process from a disposable code root
// holding only the script's import closure, so reading the wrong root cannot be
// masked by the repository's own user-layer files. Each code root also carries a
// decoy user-layer file that a __dirname-relative lookup would pick up instead.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmdirSync, rmSync,
  symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
// The node_modules that actually serves the repo's packages. A worktree has
// none of its own and resolves from an ancestor checkout, so it is located by
// resolution rather than assumed to be ROOT/node_modules.
const NODE_MODULES = (() => {
  const pkg = createRequire(join(ROOT, 'package.json')).resolve('js-yaml/package.json');
  return pkg.slice(0, pkg.lastIndexOf(`${sep}node_modules${sep}`) + `${sep}node_modules`.length);
})();
const MODES = ['CAREER_OPS_ROOT', 'CAREER_OPS_DATA_DIR', 'marker'];
// Anything that could point a child at the developer's real files, or change
// the code path under test, is cleared before the per-case env is applied.
const CLEARED_ENV = [
  'CAREER_OPS_ROOT', 'CAREER_OPS_DATA_DIR', 'CAREER_OPS_TRACKER', 'CAREER_OPS_PROFILE',
  'CAREER_OPS_BATCH_STATE', 'CAREER_OPS_MODEL', 'OPENROUTER_API_KEY',
  // merge-tracker.mjs moves the TSVs it merges out of the additions directory,
  // and reserve-report-num.mjs writes a sentinel into the reports directory.
  'CAREER_OPS_ADDITIONS', 'CAREER_OPS_REPORTS_DIR', 'CAREER_OPS_FOLLOWUPS',
  'CAREER_OPS_PDF_INDEX', 'CAREER_OPS_TRACKER_LOCK',
];

/** Relative-import closure of `entry` (static and literal dynamic imports). */
function importClosure(entry) {
  const seen = new Set();
  const stack = [resolve(ROOT, entry)];
  const IMPORT_RE = /(?:import|export)\s[^'"]*?from\s*['"](\.[^'"]+)['"]|import\(\s*['"](\.[^'"]+)['"]\s*\)|^import\s*['"](\.[^'"]+)['"]/gm;
  while (stack.length) {
    const file = stack.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    for (const m of readFileSync(file, 'utf-8').matchAll(IMPORT_RE)) {
      const target = resolve(dirname(file), m[1] || m[2] || m[3]);
      if (existsSync(target)) stack.push(target);
    }
  }
  return [...seen].map((f) => relative(ROOT, f).split(sep).join('/'));
}

/**
 * Build {code, data} roots under one temp dir. The code root gets `entry`'s
 * import closure (plus a node_modules junction when the closure needs npm
 * packages); the data root starts empty.
 */
function fixture(t, entry, { nodeModules = false, assets = [] } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'career-ops-ul-root-')));
  const code = join(dir, 'code');
  const data = join(dir, 'data-root');
  mkdirSync(code);
  mkdirSync(data);
  for (const file of [...importClosure(entry), ...assets]) {
    mkdirSync(dirname(join(code, file)), { recursive: true });
    copyFileSync(join(ROOT, file), join(code, file));
  }
  const link = join(code, 'node_modules');
  if (nodeModules) symlinkSync(NODE_MODULES, link, 'junction');
  t.after(() => {
    // Drop the junction first so cleanup can never reach into the real node_modules.
    if (nodeModules) {
      try { unlinkSync(link); } catch { try { rmdirSync(link); } catch { /* already gone */ } }
    }
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  return { dir, code, data };
}

function write(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

/** Child env selecting the data root via `mode`; the marker lives in the code root. */
function envFor(mode, { code, data }, extra = {}) {
  const env = { ...process.env };
  for (const key of CLEARED_ENV) delete env[key];
  if (mode === 'marker') writeFileSync(join(code, '.career-ops-data'), data);
  else env[mode] = data;
  return { ...env, ...extra };
}

function run(f, script, args, env, input) {
  const result = spawnSync(process.execPath, [join(f.code, script), ...args], {
    cwd: f.dir, // neither root, so a cwd-relative path cannot pass by accident
    env,
    input,
    encoding: 'utf-8',
    timeout: 60_000,
  });
  assert.equal(result.error, undefined, `${script} failed to spawn: ${result.error?.message}`);
  assert.equal(result.signal, null, `${script} was killed by ${result.signal}`);
  return { ...result, output: `${result.stdout ?? ''}${result.stderr ?? ''}` };
}

// ── batch-tailor.mjs ─────────────────────────────────────────────────────────

for (const mode of MODES) {
  test(`batch-tailor.mjs prefers data-root batch-state.tsv and reads reports/ from the data root (${mode})`, (t) => {
    const f = fixture(t, 'batch-tailor.mjs');
    write(join(f.data, 'batch', 'batch-state.tsv'),
      'id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\tscore\terror\tretries\n'
      + '1\thttps://example.com/job\tcompleted\t-\t-\t007\t4.5\t-\t0\n');
    // Decoy checkout state file: must not shadow the data-root state file.
    write(join(f.code, 'batch', 'batch-state.tsv'),
      'id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\tscore\terror\tretries\n'
      + '1\thttps://example.com/decoy\tcompleted\t-\t-\t008\t4.9\t-\t0\n');
    const report = join(f.data, 'reports', '007-fabrikam-2026-01-01.md');
    write(report, '# Fabrikam\n');
    write(join(f.code, 'reports', '007-decoy-2026-01-01.md'), '# decoy\n');

    const env = envFor(mode, f);
    for (const key of Object.keys(env)) if (key.toUpperCase() === 'PATH') delete env[key];
    env.PATH = join(f.dir, 'empty-bin');

    const result = run(f, 'batch-tailor.mjs', ['--min-score', '4.0'], env);
    assert.equal(result.status, 1, describeSpawn(result));
    assert.ok(result.output.includes(`Report: ${report}`),
      `expected the data-root report to be handed to the worker:\n${result.output}`);
    assert.doesNotMatch(result.output, /decoy/, `batch-tailor read checkout state or reports/:\n${result.output}`);
  });

  test(`batch-tailor.mjs falls back to checkout batch-state.tsv and reads reports/ from the data root (${mode})`, (t) => {
    const f = fixture(t, 'batch-tailor.mjs');
    // Legacy split-root install: batch-state.tsv still lives in the checkout.
    write(join(f.code, 'batch', 'batch-state.tsv'),
      'id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\tscore\terror\tretries\n'
      + '1\thttps://example.com/job\tcompleted\t-\t-\t007\t4.5\t-\t0\n');
    const report = join(f.data, 'reports', '007-fabrikam-2026-01-01.md');
    write(report, '# Fabrikam\n');
    write(join(f.code, 'reports', '007-decoy-2026-01-01.md'), '# decoy\n');

    // An empty PATH keeps the worker spawn from reaching a real `claude`: it
    // fails with ENOENT, so the batch returns failure after logging it. Windows keys the
    // variable as `Path`, so every casing is replaced.
    const env = envFor(mode, f);
    for (const key of Object.keys(env)) if (key.toUpperCase() === 'PATH') delete env[key];
    env.PATH = join(f.dir, 'empty-bin');

    const result = run(f, 'batch-tailor.mjs', ['--min-score', '4.0'], env);
    assert.equal(result.status, 1, describeSpawn(result));
    assert.ok(result.output.includes(`Report: ${report}`),
      `expected the data-root report to be handed to the worker:\n${result.output}`);
    assert.doesNotMatch(result.output, /decoy/, `batch-tailor read reports/ from the code root:\n${result.output}`);
  });
}

// ── cv-templates.mjs ─────────────────────────────────────────────────────────

const CV_TEMPLATE = '<h1>{{NAME}}</h1>{{EXPERIENCE}}{{EDUCATION}}\n';

function cvTemplatesFixture(t) {
  const f = fixture(t, 'cv-templates.mjs', { nodeModules: true });
  // templates/ is System Layer and must still come from the code root.
  for (const name of ['cv-template.html', 'cv-template.fancy.html', 'cv-template.plain.html', 'cv-template.bold.html']) {
    write(join(f.code, 'templates', name), CV_TEMPLATE);
  }
  write(join(f.code, 'config', 'profile.yml'), 'cv:\n  template: plain\n'); // decoy
  write(join(f.data, 'config', 'profile.yml'), 'cv:\n  template: fancy\n');
  return f;
}

for (const mode of MODES) {
  test(`cv-templates.mjs reads config/profile.yml from the data root (${mode})`, (t) => {
    const f = cvTemplatesFixture(t);
    const result = run(f, 'cv-templates.mjs', ['resolve', 'cv'], envFor(mode, f));
    assert.equal(result.status, 0, describeSpawn(result));
    assert.equal(result.stdout.trim(), join(f.code, 'templates', 'cv-template.fancy.html'),
      'expected the data-root profile default, resolved against the code-root templates/');
  });
}

test('cv-templates.mjs: CAREER_OPS_PROFILE still overrides the data-root profile', (t) => {
  const f = cvTemplatesFixture(t);
  const override = join(f.dir, 'override-profile.yml');
  write(override, 'cv:\n  template: bold\n');
  const result = run(f, 'cv-templates.mjs', ['resolve', 'cv'],
    envFor('CAREER_OPS_ROOT', f, { CAREER_OPS_PROFILE: override }));
  assert.equal(result.status, 0, describeSpawn(result));
  assert.equal(result.stdout.trim(), join(f.code, 'templates', 'cv-template.bold.html'));
});

// ── openrouter-runner.mjs ────────────────────────────────────────────────────

for (const mode of MODES) {
  test(`openrouter-runner.mjs reads reports/ and the model blacklist from the data root (${mode})`, (t) => {
    // tracker-parse.mjs reads its alias table at import time; the runner reads
    // the English mode canon from the code root before any command.
    const f = fixture(t, 'openrouter-runner.mjs', {
      nodeModules: true, assets: ['tracker-aliases.json', 'modes/_shared.md', 'modes/oferta.md'],
    });
    write(join(f.data, 'data', 'model-blacklist.json'), JSON.stringify(['a/one:free', 'b/two:free']));
    write(join(f.code, 'data', 'model-blacklist.json'),
      JSON.stringify(['d/1:free', 'd/2:free', 'd/3:free', 'd/4:free', 'd/5:free'])); // decoy
    // Scored below the 4.0 gate, so `apply` stops at the confirmation prompt
    // (answered "no") before any network call. A pinned model skips the
    // free-model fetch that would otherwise run first.
    write(join(f.data, 'reports', '009-fabrikam-2026-01-01.md'), '# Fabrikam\n\n**Score:** 2.0/5\n');

    const result = run(f, 'openrouter-runner.mjs', ['apply', '9'],
      envFor(mode, f, { CAREER_OPS_MODEL: 'test/pinned:free' }), 'no\n');
    assert.equal(result.status, 0, describeSpawn(result));
    assert.doesNotMatch(result.output, /Report not found/, `apply looked for reports/ off the code root:\n${result.output}`);
    assert.match(result.output, /scored 2\.0\/5/, result.output);
    assert.match(result.output, /Aborted\./, result.output);
    assert.match(result.output, /Loaded 2 pre-blacklisted model\(s\)/,
      `model-blacklist.json was not read from the data root:\n${result.output}`);
  });
}

// cmdEvaluate reserves its report number only AFTER a live OpenRouter call (the
// API URL is hardcoded), so the child-process cases above cannot reach the
// reserve/release call sites offline. Pin their arguments at the source level
// instead: the allocator's own tests call it directly and would stay green if
// either call site drifted back to the code root.
test('openrouter-runner.mjs reserves and releases report numbers under DATA_ROOT', () => {
  const src = readFileSync(join(ROOT, 'openrouter-runner.mjs'), 'utf-8');
  const reserve = src.match(/reserveReportNumbers\(\s*1\s*,\s*\{([^}]*)\}/);
  assert.ok(reserve, 'reserveReportNumbers(1, { ... }) call not found');
  assert.match(reserve[1], /rootDir:\s*DATA_ROOT\b/, `reserve rootDir is not DATA_ROOT: ${reserve[1]}`);
  assert.match(reserve[1], /reportsDir:\s*path\.join\(\s*DATA_ROOT\s*,\s*'reports'\s*\)/,
    `reserve reportsDir is not under DATA_ROOT: ${reserve[1]}`);
  const release = src.match(/releaseReportNumbers\([^,]+,\s*\{([^}]*)\}/);
  assert.ok(release, 'releaseReportNumbers(..., { ... }) call not found');
  assert.match(release[1], /reportsDir:\s*path\.join\(\s*DATA_ROOT\s*,\s*'reports'\s*\)/,
    `release reportsDir is not under DATA_ROOT: ${release[1]}`);
  assert.doesNotMatch(src, /path\.join\(\s*__dirname\s*,\s*'(?:reports|data)'/,
    'openrouter-runner.mjs still joins a user-layer directory onto __dirname');
});

// ── merge-tracker.mjs / reserve-report-num.mjs ───────────────────────────────
//
// batch/batch-runner.sh keeps batch-state.tsv beside itself, in the code root,
// and exports its path to the workers it starts. Both scripts skip a report
// number it recorded as failed, but run by hand they looked for the file under
// the data root, where the runner never writes it: a merge after the batch
// added the row the runner had refused, and a reservation handed the number out
// again.

const BATCH_STATE_HEADER = 'id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\tscore\terror\tretries\n';
const failedRow = (num) => `1\thttps://example.com/job\tfailed\t-\t-\t${num}\t-\tworker exited 1\t1\n`;
const completedRow = (num) => `2\thttps://example.com/other\tcompleted\t-\t-\t${num}\t4.1\t-\t0\n`;

function mergeFixture(t, stateRoot) {
  const f = fixture(t, 'merge-tracker.mjs', { nodeModules: true, assets: ['templates/states.yml', 'tracker-aliases.json'] });
  write(join(f[stateRoot], 'batch', 'batch-state.tsv'), BATCH_STATE_HEADER + failedRow('005'));
  write(join(f.data, 'data', 'applications.md'), '# Applications Tracker\n\n'
    + '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n'
    + '|---|------|---------|------|-------|--------|-----|--------|-------|\n');
  write(join(f.data, 'reports', '005-acme-2026-11-02.md'), '# Acme\n');
  write(join(f.data, 'batch', 'tracker-additions', '005-acme.tsv'),
    'num\tdate\tcompany\trole\tstatus\tscore\tpdf\treport\tnotes\n'
    + '5\t2026-11-02\tAcme\tData Engineer\tEvaluated\t4.6/5\t❌\t[005](reports/005-acme-2026-11-02.md)\tfrom a failed worker\n');
  return f;
}

function assertRefused(f, result) {
  assert.match(result.output, /Skipping 005-acme\.tsv: report #5 is marked "failed"/, describeSpawn(result));
  assert.doesNotMatch(readFileSync(join(f.data, 'data', 'applications.md'), 'utf-8'), /Acme/,
    'the batch runner refused this row, so a merge run by hand must not add it');
}

for (const mode of MODES) {
  test(`merge-tracker.mjs reads batch-state.tsv from the code root (${mode})`, (t) => {
    const f = mergeFixture(t, 'code');
    assertRefused(f, run(f, 'merge-tracker.mjs', [], envFor(mode, f)));
  });
}

test('merge-tracker.mjs reads the data root batch-state.tsv when the code root has none', (t) => {
  const f = mergeFixture(t, 'data');
  assertRefused(f, run(f, 'merge-tracker.mjs', [], envFor('CAREER_OPS_ROOT', f)));
});

for (const mode of MODES) {
  test(`reserve-report-num.mjs reads batch-state.tsv from the code root (${mode})`, (t) => {
    const f = fixture(t, 'reserve-report-num.mjs', { nodeModules: true, assets: ['tracker-aliases.json'] });
    write(join(f.code, 'batch', 'batch-state.tsv'), BATCH_STATE_HEADER + failedRow('001'));
    const result = run(f, 'reserve-report-num.mjs', [], envFor(mode, f));
    assert.equal(result.status, 0, describeSpawn(result));
    assert.equal(result.stdout.trim(), '002', `001 is recorded as failed and must not be handed out:\n${result.output}`);
  });
}

// A data root can keep a batch-state.tsv of its own. The runner never copies
// its rows into the code root's file, so once the code root had one, the
// numbers the data root's file recorded as failed were no longer read.

test('merge-tracker.mjs still refuses a number the data root batch-state.tsv recorded as failed', (t) => {
  const f = mergeFixture(t, 'data');
  write(join(f.code, 'batch', 'batch-state.tsv'), BATCH_STATE_HEADER + completedRow('003'));
  assertRefused(f, run(f, 'merge-tracker.mjs', [], envFor('CAREER_OPS_ROOT', f)));
});

test('reserve-report-num.mjs skips a number the data root batch-state.tsv recorded as failed', (t) => {
  const f = fixture(t, 'reserve-report-num.mjs', { nodeModules: true, assets: ['tracker-aliases.json'] });
  write(join(f.data, 'batch', 'batch-state.tsv'), BATCH_STATE_HEADER + failedRow('001'));
  write(join(f.code, 'batch', 'batch-state.tsv'), BATCH_STATE_HEADER + completedRow('-'));
  const result = run(f, 'reserve-report-num.mjs', [], envFor('CAREER_OPS_ROOT', f));
  assert.equal(result.status, 0, describeSpawn(result));
  assert.equal(result.stdout.trim(), '002', `001 is recorded as failed in the data root and must not be handed out:\n${result.output}`);
});
