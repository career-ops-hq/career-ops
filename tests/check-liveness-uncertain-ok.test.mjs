import { pass, fail, NODE, ROOT } from './helpers.mjs';
import { spawnSync } from 'child_process';
import { join } from 'path';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'fs';
import { tmpdir } from 'os';
import { livenessExitCode } from '../check-liveness.mjs';

// No browser: every URL that needs one is reported uncertain, with no network.
const SIMULATE_PLAYWRIGHT_NOT_INSTALLED = 'data:text/javascript,' + encodeURIComponent(`
import { register } from 'node:module';
register('data:text/javascript,' + encodeURIComponent(\`
export async function resolve(specifier, context, next) {
  if (specifier === 'playwright') {
    const err = new Error("Cannot find package 'playwright'");
    err.code = 'ERR_MODULE_NOT_FOUND';
    throw err;
  }
  return next(specifier, context);
}\`));
`);

const run = (args) => spawnSync(NODE, ['--import', SIMULATE_PLAYWRIGHT_NOT_INSTALLED, join(ROOT, 'check-liveness.mjs'), ...args], {
  encoding: 'utf-8',
  timeout: 30000,
});

console.log('\ncheck-liveness — --uncertain-ok exit code');

const cases = [
  [{ expired: 0, uncertain: 2 }, {}, 1, 'uncertain postings exit 1 without the flag'],
  [{ expired: 0, uncertain: 2 }, { uncertainOk: true }, 0, 'uncertain-only postings exit 0 with the flag'],
  [{ expired: 1, uncertain: 0 }, { uncertainOk: true }, 1, 'an expired posting exits 1 with the flag'],
  [{ expired: 1, uncertain: 3 }, { uncertainOk: true }, 1, 'expired plus uncertain exits 1 with the flag'],
  [{ expired: 1, uncertain: 0 }, {}, 1, 'an expired posting exits 1 without the flag'],
  [{ expired: 3, uncertain: 0 }, { uncertainOk: true, expiredOk: true }, 0, 'expired postings exit 0 with --expired-ok'],
  [{ expired: 3, uncertain: 2 }, { expiredOk: true }, 1, 'uncertain postings still exit 1 with only --expired-ok'],
  [{ expired: 0, uncertain: 0 }, {}, 0, 'all active exits 0'],
];
for (const [counts, opts, want, label] of cases) {
  const got = livenessExitCode(counts, opts);
  if (got === want) pass(label);
  else fail(`${label}: got ${got}`);
}

const url = 'https://careers.example.com/closed/job-1';
const strict = run(['--no-record', url]);
if (strict.status === 1 && /uncertain/.test(strict.stdout || '')) pass('CLI: an uncertain-only run exits 1 without --uncertain-ok');
else fail(`CLI without --uncertain-ok exited ${strict.status}: ${JSON.stringify(`${strict.stdout}${strict.stderr}`.slice(0, 300))}`);

// A private host is reported uncertain before any request or browser launch.
const unreadable = 'http://127.0.0.1/closed/job-1';
const lenient = run(['--no-record', '--uncertain-ok', unreadable]);
if (lenient.status === 0 && /1 uncertain/.test(lenient.stdout || '')) pass('CLI: an uncertain-only run exits 0 with --uncertain-ok');
else fail(`CLI with --uncertain-ok exited ${lenient.status}: ${JSON.stringify(`${lenient.stdout}${lenient.stderr}`.slice(0, 300))}`);

// No browser at all is a broken install, not an unreadable posting.
const noBrowser = run(['--no-record', '--uncertain-ok', url]);
if (noBrowser.status === 1 && /browser unavailable/.test(noBrowser.stdout || '')) pass('CLI: a browser that will not launch exits 1 even with --uncertain-ok');
else fail(`CLI with no browser exited ${noBrowser.status}: ${JSON.stringify(`${noBrowser.stdout}${noBrowser.stderr}`.slice(0, 300))}`);

// A new install has a pipeline before it has a tracker.
const root = mkdtempSync(join(tmpdir(), 'career-liveness-no-tracker-'));
try {
  mkdirSync(join(root, 'data'));
  writeFileSync(join(root, 'data', 'pipeline.md'), `## Pending\n\n- [ ] ${unreadable} | Acme Example | Data Engineer\n`);
  const env = { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_PIPELINE: join(root, 'data', 'pipeline.md') };
  delete env.CAREER_OPS_DATA_DIR;
  delete env.CAREER_OPS_TRACKER;
  const sweep = (args, preload = []) => spawnSync(NODE, ['--import', SIMULATE_PLAYWRIGHT_NOT_INSTALLED, ...preload, join(ROOT, 'check-liveness.mjs'), '--no-record', '--uncertain-ok', ...args], { encoding: 'utf-8', timeout: 30000, env });
  const both = sweep(['--tracker', '--pipeline', '--discard-expired', '--apply']);
  if (both.status === 0 && /1 uncertain/.test(both.stdout || '')) pass('CLI: a missing tracker does not stop the pipeline sweep');
  else fail(`CLI --tracker --pipeline with no tracker exited ${both.status}: ${JSON.stringify(`${both.stdout}${both.stderr}`.slice(0, 300))}`);
  const trackerOnly = sweep(['--tracker']);
  if (trackerOnly.status === 1 && /No tracker at/.test(trackerOnly.stderr || '')) pass('CLI: a tracker-only sweep with no tracker still exits 1');
  else fail(`CLI --tracker with no tracker exited ${trackerOnly.status}`);
  // A path below a regular file is a broken setting, not a tracker that is not there yet.
  env.CAREER_OPS_TRACKER = join(root, 'data', 'pipeline.md', 'applications.md');
  const broken = sweep(['--tracker', '--pipeline']);
  if (broken.status === 1 && /ENOTDIR|ENOENT/.test(broken.stderr || '')) pass('CLI: an unreadable tracker path still fails the sweep');
  else fail(`CLI with a tracker path under a file exited ${broken.status}: ${JSON.stringify(`${broken.stdout}${broken.stderr}`.slice(0, 300))}`);

  // The default tracker path under a regular `data` file cannot be read; that is not "no tracker yet".
  const flat = join(root, 'flat');
  mkdirSync(flat);
  writeFileSync(join(flat, 'data'), '');
  delete env.CAREER_OPS_TRACKER;
  env.CAREER_OPS_ROOT = flat;
  const blocked = sweep(['--tracker', '--pipeline']);
  if (blocked.status === 1 && /ENOTDIR|ENOENT/.test(blocked.stderr || '')) pass('CLI: an unreadable default tracker path fails the sweep');
  else fail(`CLI with data as a file exited ${blocked.status}: ${JSON.stringify(`${blocked.stdout}${blocked.stderr}`.slice(0, 300))}`);

  env.CAREER_OPS_ROOT = root;
  // Windows says ENOENT, not ENOTDIR, for a path below a regular file.
  const enoentLikeWindows = 'data:text/javascript,' + encodeURIComponent(`
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
for (const name of ['statSync', 'lstatSync']) {
  const real = fs[name];
  fs[name] = (...args) => {
    try { return real(...args); } catch (error) {
      if (error.code === 'ENOTDIR') error.code = 'ENOENT';
      throw error;
    }
  };
}
syncBuiltinESMExports();
`);
  env.CAREER_OPS_TRACKER = join(root, 'data', 'pipeline.md', 'applications.md');
  const windows = sweep(['--tracker', '--pipeline'], ['--import', enoentLikeWindows]);
  if (windows.status === 1) pass('CLI: a tracker path under a file fails when the platform reports ENOENT');
  else fail(`CLI with a Windows-style ENOENT exited ${windows.status}: ${JSON.stringify(`${windows.stdout}${windows.stderr}`.slice(0, 300))}`);

  const link = join(root, 'data', 'applications-link.md');
  let linked = true;
  try {
    symlinkSync(join(root, 'data', 'gone.md'), link);
  } catch (error) {
    if (error.code !== 'EPERM') throw error;
    linked = false; // Windows without the symlink privilege
  }
  if (linked) {
    env.CAREER_OPS_TRACKER = link;
    const dangling = sweep(['--tracker', '--pipeline']);
    if (dangling.status === 1 && /ENOENT/.test(dangling.stderr || '')) pass('CLI: a dangling tracker symlink fails the sweep');
    else fail(`CLI with a dangling tracker symlink exited ${dangling.status}: ${JSON.stringify(`${dangling.stdout}${dangling.stderr}`.slice(0, 300))}`);

    // A folder that is a dangling link hides the file the same way.
    const linkedDir = join(root, 'linked-data');
    symlinkSync(join(root, 'gone-dir'), linkedDir);
    env.CAREER_OPS_TRACKER = join(linkedDir, 'applications.md');
    const below = sweep(['--tracker', '--pipeline']);
    if (below.status === 1 && /ENOENT/.test(below.stderr || '')) pass('CLI: a tracker below a dangling folder symlink fails the sweep');
    else fail(`CLI with a tracker below a dangling folder symlink exited ${below.status}: ${JSON.stringify(`${below.stdout}${below.stderr}`.slice(0, 300))}`);

    delete env.CAREER_OPS_TRACKER;
    writeFileSync(join(root, 'data', 'applications.md'), '# Applications\n');
    env.CAREER_OPS_PIPELINE = join(linkedDir, 'pipeline.md');
    const lost = sweep(['--tracker', '--pipeline']);
    if (lost.status === 1 && /No pipeline at/.test(lost.stderr || '')) pass('CLI: a pipeline below a dangling folder symlink fails the sweep');
    else fail(`CLI with a pipeline below a dangling folder symlink exited ${lost.status}: ${JSON.stringify(`${lost.stdout}${lost.stderr}`.slice(0, 300))}`);
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
