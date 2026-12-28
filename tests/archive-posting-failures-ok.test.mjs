import { pass, fail, ROOT, rmSync } from './helpers.mjs';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as archive from '../archive-posting.mjs';

const { archiveExitCode, isStorageError } = archive;

console.log('\narchive-posting — --failures-ok exit code');

const cases = [
  [2, {}, 1, 'failed postings exit 1 without the flag'],
  [2, { failuresOk: true }, 0, 'failed postings exit 0 with the flag'],
  [0, {}, 0, 'no failures exit 0'],
  [0, { failuresOk: true }, 0, 'no failures exit 0 with the flag'],
  [2, { failuresOk: true, storageFailed: 1 }, 1, 'a storage failure exits 1 with the flag'],
];
for (const [failed, opts, want, label] of cases) {
  const got = archiveExitCode(failed, opts);
  if (got === want) pass(label);
  else fail(`${label}: got ${got}`);
}

// jds/ that cannot be created is a fault of this install, not of the posting.
const dir = mkdtempSync(join(tmpdir(), 'archive-storage-'));
writeFileSync(join(dir, 'jds'), '');
let thrown;
try { mkdirSync(join(dir, 'jds'), { recursive: true }); } catch (err) { thrown = err; }
rmSync(dir, { recursive: true, force: true });
if (isStorageError(thrown)) pass('a failed jds/ write is a storage error');
else fail(`not a storage error: ${thrown?.code}`);
if (!isStorageError(new Error('refusing to archive: HTTP 404'))) pass('a refused posting is not a storage error');
else fail('a refused posting counted as a storage error');

// A symlink loop at jds/ and a locked file are faults of this install too.
for (const code of ['ELOOP', 'EBUSY']) {
  if (isStorageError(Object.assign(new Error(code), { code }))) pass(`${code} is a storage error`);
  else fail(`${code} not counted as a storage error`);
}

// A dead browser is a crash of the step, not a posting that cannot be archived.
const gone = () => Promise.reject(new Error('Target page, context or browser has been closed'));
const targets = [{ url: 'https://jobs.example.test/acme/1' }, { url: 'https://jobs.example.test/acme/2' }];
const tally = async connected => archive.archiveTargets({ isConnected: () => connected }, targets, gone);
const alive = await tally(true).catch(() => null);
if (alive?.failed === 2) pass('a closed posting is counted and the next one still runs');
else fail(`live browser: ${JSON.stringify(alive)}`);
const lost = await tally(false).then(() => false, () => true);
if (lost && archive.archiveTargets) pass('a disconnected browser is fatal');
else fail('a disconnected browser was counted as a failed posting');

// A full disk or an unwritable jds/ is a fault in the step, not a posting that
// cannot be archived, so the flag must not report it as success.
const root = mkdtempSync(join(tmpdir(), 'career-ops-archive-storage-'));
try {
  const pdfFixture = fileURLToPath(new URL('./fixtures/saved-posting.pdf', import.meta.url));
  writeFileSync(join(root, 'chromium.mjs'), `import { readFileSync } from 'node:fs';
export const chromium = { async launch() { return { isConnected() { return true; }, async close() {}, async newContext() {
  let url;
  return { async route() {}, async close() {}, async newPage() {
    return { async goto(value) { if (value.endsWith('/gone')) throw new Error('posting gone'); url = value; return { status: () => 200 }; }, url() { return url; },
      async waitForTimeout() {}, async title() { return 'Platform Engineer | Example'; }, async $eval() { return 'Platform Engineer'; },
      async evaluate() { return 'Platform Engineer at Example. Build reliable services, support production operations, and improve platform observability. Work with engineering teams on software delivery and incident response.'; },
      async emulateMedia() {}, async pdf() { return readFileSync(${JSON.stringify(pdfFixture)}); } };
  } };
} }; } };
`);
  const hook = join(root, 'stub-browser.mjs');
  writeFileSync(hook, `import { registerHooks } from 'node:module';
registerHooks({ resolve(specifier, context, next) {
  return specifier.endsWith('hardened-chromium.mjs')
    ? { url: ${JSON.stringify(pathToFileURL(join(root, 'chromium.mjs')).href)}, shortCircuit: true }
    : next(specifier, context);
} });
`);
  const run = (url) => spawnSync(process.execPath, ['--import', pathToFileURL(hook).href, join(ROOT, 'archive-posting.mjs'), url, '--failures-ok'],
    { encoding: 'utf8', timeout: 60000, env: { ...process.env, CAREER_OPS_ROOT: root } });
  const expect = (res, status, label) => {
    if (res.status === status) pass(label);
    else fail(`${label}: exited ${res.status}: ${(res.stdout + res.stderr).slice(-600)}`);
  };
  expect(run('https://boards.greenhouse.io/fictional/jobs/gone'), 0, 'a posting that cannot be loaded exits 0 with the flag');
  writeFileSync(join(root, 'jds'), 'not a folder');
  expect(run('https://boards.greenhouse.io/fictional/jobs/101'), 1, 'a capture that cannot be stored exits 1 with the flag');
} finally {
  rmSync(root, { recursive: true, force: true });
}
