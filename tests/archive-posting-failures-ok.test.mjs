import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ROOT, pass, fail, rmSync } from './helpers.mjs';
import { archiveExitCode } from '../archive-posting.mjs';

console.log('\narchive-posting — --failures-ok exit code');

const cases = [
  [2, {}, 1, 'failed postings exit 1 without the flag'],
  [2, { failuresOk: true }, 0, 'failed postings exit 0 with the flag'],
  [0, {}, 0, 'no failures exit 0'],
  [0, { failuresOk: true }, 0, 'no failures exit 0 with the flag'],
];
for (const [failed, opts, want, label] of cases) {
  const got = archiveExitCode(failed, opts);
  if (got === want) pass(label);
  else fail(`${label}: got ${got}`);
}

// A full disk or an unwritable jds/ is a fault in the step, not a posting that
// cannot be archived, so the flag must not report it as success.
const root = mkdtempSync(join(tmpdir(), 'career-ops-archive-storage-'));
try {
  const pdfFixture = fileURLToPath(new URL('./fixtures/saved-posting.pdf', import.meta.url));
  writeFileSync(join(root, 'chromium.mjs'), `import { readFileSync } from 'node:fs';
export const chromium = { async launch() { return { async close() {}, async newContext() {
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
