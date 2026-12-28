/**
 * generate-pdf batch mode (#2384).
 *
 * Verifies the --batch path renders N documents through ONE shared Chromium,
 * that one failing document does not poison the rest (maintainer condition 2),
 * that the shared browser is launched exactly once and closed at the batch
 * boundary (condition 1), and that a single-CV render stays byte-identical to
 * the same document rendered inside a batch (condition 3, normalized for the
 * non-deterministic /CreationDate /ModDate /ID fields Chromium always embeds).
 *
 * The stubbed Chromium counts launches and throws inside page.pdf() for any
 * document whose HTML carries the BATCH_FAIL marker, so "middle entry throws"
 * is a real render failure, not a prep/validation error.
 */
import { spawnSync } from 'child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { pass, fail, linkRepoPackage, ownRootEnv, ROOT, NODE, SANDBOX_DATA_ROOT } from './helpers.mjs';

// Under the suite's own data root, not the checkout's output/: that directory
// is the developer's, and an interrupted run left this fixture in it (#5113).
const outputRoot = join(SANDBOX_DATA_ROOT, 'output');
mkdirSync(outputRoot, { recursive: true });
// realpathSync, not the raw mkdtemp path: Node resolves both `import.meta.url`
// and a module's node_modules walk from a file's REALPATH, while
// `process.argv[1]` keeps whatever spelling the caller used. On a checkout with
// a symlinked output/ the two disagree, so generate-pdf.mjs's `isMain` guard is
// false and the spawned script exits 0 having done nothing at all -- assertions
// then fail against empty output rather than against behaviour (#3165).
const sandbox = realpathSync(mkdtempSync(join(outputRoot, 'batch-test-')));
const script = join(sandbox, 'generate-pdf.mjs');
const launchesFile = join(sandbox, '.launches');
const pageClosesFile = join(sandbox, '.pagecloses');
const contextClosesFile = join(sandbox, '.contextcloses');
mkdirSync(join(sandbox, 'data'), { recursive: true });
writeFileSync(join(sandbox, 'data', 'pdf-index.tsv'), '', 'utf-8');

copyFileSync(join(ROOT, 'generate-pdf.mjs'), script);
copyFileSync(join(ROOT, 'theme-style.mjs'), join(sandbox, 'theme-style.mjs'));
copyFileSync(join(ROOT, 'cv-experience-order.mjs'), join(sandbox, 'cv-experience-order.mjs'));
copyFileSync(join(ROOT, 'tracker-utils.mjs'), join(sandbox, 'tracker-utils.mjs'));
copyFileSync(join(ROOT, 'tracker-parse.mjs'), join(sandbox, 'tracker-parse.mjs'));
copyFileSync(join(ROOT, 'tracker-aliases.json'), join(sandbox, 'tracker-aliases.json'));
copyFileSync(join(ROOT, 'pipeline-lock.mjs'), join(sandbox, 'pipeline-lock.mjs'));
// ...and it strips the optional sections that rendered as a bare header via
// ./cv-sections-core.mjs (#3986), another local sibling this sandbox needs.
copyFileSync(join(ROOT, 'cv-sections-core.mjs'), join(sandbox, 'cv-sections-core.mjs'));
// generate-pdf.mjs resolves user-layer paths via path-resolver.mjs
// (CAREER_OPS_ROOT), so the fixture carries that too.
copyFileSync(join(ROOT, 'path-resolver.mjs'), join(sandbox, 'path-resolver.mjs'));
// generate-pdf.mjs's main-guard lives in lib/is-main-module.mjs (#3170). Without
// it the copy dies with ERR_MODULE_NOT_FOUND before parsing an argument.
mkdirSync(join(sandbox, 'lib'), { recursive: true });
copyFileSync(join(ROOT, 'lib', 'is-main-module.mjs'), join(sandbox, 'lib', 'is-main-module.mjs'));
// lib/page-format.mjs owns the paper size generate-pdf.mjs imports at module
// scope, so the copy needs it for the same reason.
copyFileSync(join(ROOT, 'lib', 'page-format.mjs'), join(sandbox, 'lib', 'page-format.mjs'));
// lib/cv-section-aliases.mjs holds the section-title table generate-pdf.mjs imports.
copyFileSync(join(ROOT, 'lib', 'cv-section-aliases.mjs'), join(sandbox, 'lib', 'cv-section-aliases.mjs'));
// lib/cv-markdown.mjs reads cv.md's Pandoc headings for the section checks.
copyFileSync(join(ROOT, 'lib', 'cv-markdown.mjs'), join(sandbox, 'lib', 'cv-markdown.mjs'));
copyFileSync(join(ROOT, 'lib', 'browser-launch.mjs'), join(sandbox, 'lib', 'browser-launch.mjs'));
copyFileSync(join(ROOT, 'lib', 'pdf-verify.mjs'), join(sandbox, 'lib', 'pdf-verify.mjs'));
// pipeline-lock.mjs runs the shared lock protocol from lib/dir-lock.mjs (#5358).
copyFileSync(join(ROOT, 'lib', 'dir-lock.mjs'), join(sandbox, 'lib', 'dir-lock.mjs'));
// tracker-utils.mjs imports its rename retry from lib/rename-retry.mjs.
copyFileSync(join(ROOT, 'lib', 'rename-retry.mjs'), join(sandbox, 'lib', 'rename-retry.mjs'));
// ...and resolves the lock path through lib/lock-path.mjs, which it imports
// itself, so the sandbox needs that module for the same reason.
copyFileSync(join(ROOT, 'lib', 'lock-path.mjs'), join(sandbox, 'lib', 'lock-path.mjs'));
copyFileSync(join(ROOT, 'lib', 'yaml-document.mjs'), join(sandbox, 'lib', 'yaml-document.mjs'));
// generate-pdf.mjs dates its PDF index row with lib/local-today.mjs.
copyFileSync(join(ROOT, 'lib', 'local-today.mjs'), join(sandbox, 'lib', 'local-today.mjs'));
// generate-pdf.mjs shares its shipped-font pattern with lib/template-manifest.mjs.
copyFileSync(join(ROOT, 'lib', 'template-manifest.mjs'), join(sandbox, 'lib', 'template-manifest.mjs'));

// theme-style.mjs and tracker-utils.mjs both `import * as yaml from 'js-yaml'`,
// which resolves by walking up into the repo's node_modules -- from the
// sandbox's REALPATH, so a checkout with a symlinked output/ never reaches it
// and every spawned generate-pdf dies before parsing argv (#3165). Link the
// package in beside the playwright stub so the sandbox stands on its own.
linkRepoPackage(sandbox, 'js-yaml');

const playwrightStub = join(sandbox, 'node_modules', 'playwright');
mkdirSync(playwrightStub, { recursive: true });
writeFileSync(join(playwrightStub, 'package.json'), JSON.stringify({
  name: 'playwright',
  type: 'module',
  exports: './index.js',
}), 'utf-8');
writeFileSync(join(playwrightStub, 'index.js'), `
import { readFile, appendFile } from 'fs/promises';

// A valid two-page PDF whose body embeds the rendered HTML, so per-document
// output reflects per-document input instead of being a constant blob. Chromium
// really does vary the PDF bytes by page content; a constant stub would let a
// single-vs-batch comparison pass even if the two paths rendered different HTML.
function twoPagePdf(markerText) {
  const marker = Buffer.from(markerText, 'utf-8').toString('base64');
  return Buffer.from(\`%PDF-1.7
1 0 obj
<< /Type /Catalog /Pages 2 0 R >>
endobj
2 0 obj
<< /Type /Pages /Count 2 /Kids [3 0 R 4 0 R] >>
endobj
3 0 obj
<< /Type /Page /Parent 2 0 R /Marker (\${marker}) >>
endobj
4 0 obj
<< /Type /Page /Parent 2 0 R >>
endobj
%%EOF\`, 'latin1');
}

function makePage() {
  let failing = false;
  let renderedHtml = '';
  return {
    async goto(url) {
      const html = await readFile(new URL(url), 'utf-8');
      renderedHtml = html;
      failing = html.includes('BATCH_FAIL');
    },
    async evaluate() {},
    async pdf() {
      if (failing) throw new Error('stub render failure');
      // Reflect the captured HTML in the returned bytes so different documents
      // produce different PDFs (and identical HTML stays byte-identical).
      return twoPagePdf(renderedHtml);
    },
    // Record every page close so the test can assert renderInPage tears down
    // exactly one page per document (no leak into the shared browser).
    async close() { await appendFile('.pagecloses', 'P'); },
  };
}

export const chromium = {
  async launch() {
    // Simulate an unrecoverable shared-browser launch failure on demand so the
    // batch path's launch-failure handling (complete failed manifest + exit 1)
    // can be exercised without a constant blob masking it.
    if (process.env.BATCH_LAUNCH_FAIL) throw new Error('stub launch failure');
    // One byte per launch: the test asserts a batch of N launches Chromium once.
    await appendFile('.launches', 'L');
    return {
      // renderInPage prefers newContext({javaScriptEnabled:false}); support it so
      // the test exercises the real context path, with newPage() as the fallback.
      async newContext() {
        return {
          async newPage() { return makePage(); },
          // Record every context close so the test can assert renderInPage tears
          // down exactly one JS-disabled context per document.
          async close() { await appendFile('.contextcloses', 'C'); },
        };
      },
      async newPage() { return makePage(); },
      async close() {},
    };
  },
};
`, 'utf-8');

function htmlDoc(body) {
  return `<!doctype html>\n<html>\n  <body>\n    <main>${body}</main>\n  </body>\n</html>\n`;
}

writeFileSync(join(sandbox, 'a.html'), htmlDoc('Alpha CV'), 'utf-8');
writeFileSync(join(sandbox, 'b.html'), htmlDoc('Bravo CV BATCH_FAIL'), 'utf-8');
writeFileSync(join(sandbox, 'c.html'), htmlDoc('Charlie CV'), 'utf-8');
writeFileSync(join(sandbox, 'single.html'), htmlDoc('Solo CV'), 'utf-8');

function run(args, { env, cwd } = {}) {
  const result = spawnSync(NODE, [script, ...args], {
    cwd: cwd || sandbox,
    encoding: 'utf-8',
    timeout: 30_000,
    env: ownRootEnv(env),
  });
  return { ...result, output: `${result.stdout || ''}${result.stderr || ''}` };
}

function stablePdf(path) {
  return readFileSync(path).toString('latin1')
    .replace(/\/(?:CreationDate|ModDate)\s*\([^)]*\)/g, '/Date()')
    .replace(/\/ID\s*\[\s*<[^>]+>\s*<[^>]+>\s*\]/g, '/ID[]');
}

try {
  // --- Test 1: middle entry throws; 1 + 3 still land, browser reused once ---
  const manifest = join(sandbox, 'batch.json');
  writeFileSync(manifest, JSON.stringify([
    { input: 'a.html', output: 'out/a.pdf' },
    { input: 'b.html', output: 'out/b.pdf' },
    { input: 'c.html', output: 'out/c.pdf' },
  ]), 'utf-8');

  const batch = run([`--batch=${manifest}`]);
  const aPdf = join(sandbox, 'out', 'a.pdf');
  const bPdf = join(sandbox, 'out', 'b.pdf');
  const cPdf = join(sandbox, 'out', 'c.pdf');
  const resultsPath = `${manifest}.results.json`;
  const launches = existsSync(launchesFile) ? readFileSync(launchesFile, 'utf-8').length : 0;
  // Per-document cleanup: renderInPage opens one JS-disabled context + one page
  // per entry and closes both in a finally, even for the entry that throws in
  // pdf(). A 3-entry batch must therefore close exactly 3 pages and 3 contexts.
  const pageCloses = existsSync(pageClosesFile) ? readFileSync(pageClosesFile, 'utf-8').length : 0;
  const contextCloses = existsSync(contextClosesFile) ? readFileSync(contextClosesFile, 'utf-8').length : 0;
  let results = null;
  try { results = JSON.parse(readFileSync(resultsPath, 'utf-8')); } catch { /* asserted below */ }

  if (
    batch.status === 1 &&
    existsSync(aPdf) && !existsSync(bPdf) && existsSync(cPdf) &&
    launches === 1 &&
    pageCloses === 3 && contextCloses === 3 &&
    Array.isArray(results) && results.length === 3 &&
    results[0].ok === true && results[1].ok === false && results[2].ok === true &&
    batch.output.includes('2 ok, 1 failed')
  ) {
    pass('generate-pdf --batch renders survivors, isolates the failure, reuses one Chromium, closes every page + context');
  } else {
    fail(`generate-pdf --batch regressed: status=${batch.status} launches=${launches} pageCloses=${pageCloses} contextCloses=${contextCloses} results=${JSON.stringify(results)}\n${batch.output.trim()}`);
  }

  // --- Test 2: single-CV render is byte-identical to the batch render ---
  const singlePdf = join(sandbox, 'out', 'single-direct.pdf');
  const single = run(['single.html', 'out/single-direct.pdf']);

  const singleManifest = join(sandbox, 'single-batch.json');
  writeFileSync(singleManifest, JSON.stringify([
    { input: 'single.html', output: 'out/single-batch.pdf' },
  ]), 'utf-8');
  const singleBatch = run([`--batch=${singleManifest}`]);
  const singleBatchPdf = join(sandbox, 'out', 'single-batch.pdf');

  if (
    single.status === 0 && singleBatch.status === 0 &&
    existsSync(singlePdf) && existsSync(singleBatchPdf) &&
    stablePdf(singlePdf) === stablePdf(singleBatchPdf)
  ) {
    pass('single-CV render stays byte-identical (normalized) to the same document in a batch');
  } else {
    fail(`single vs batch render diverged: single=${single.status} batch=${singleBatch.status}\n${single.output.trim()}\n${singleBatch.output.trim()}`);
  }

  // A terminal's working directory must not select the candidate's theme.
  // Capture the HTML passed to Chromium via the stub PDF's Marker field.
  const workspaceConfig = join(sandbox, 'config');
  const otherCwd = join(sandbox, 'other-cwd');
  mkdirSync(workspaceConfig, { recursive: true });
  mkdirSync(join(otherCwd, 'config'), { recursive: true });
  writeFileSync(join(workspaceConfig, 'profile.yml'), 'style:\n  accent_color: "#123456"\n  font_family: "Georgia, serif"\n  font_size: "12pt"\n  margin: "0.4in"\n');
  writeFileSync(join(otherCwd, 'config', 'profile.yml'), 'style:\n  accent_color: "#abcdef"\n  font_family: "Arial, sans-serif"\n  margin: "1in"\n');
  const themedManifest = join(sandbox, 'themed-batch.json');
  writeFileSync(themedManifest, JSON.stringify([
    { input: 'single.html', output: 'out/themed-batch.pdf' },
    { input: 'single.html', output: 'out/themed-batch-second.pdf' },
  ]));
  const themedEnv = { CAREER_OPS_TRACKER: join(sandbox, 'data', 'applications.md') };
  writeFileSync(themedEnv.CAREER_OPS_TRACKER, '# Applications Tracker\n');
  const themedSingle = run([join(sandbox, 'single.html'), join(sandbox, 'out', 'themed-single.pdf')], { cwd: otherCwd, env: themedEnv });
  const themedBatch = run([`--batch=${themedManifest}`], { cwd: otherCwd, env: themedEnv });
  const renderedHtml = (name) => {
    const marker = readFileSync(join(sandbox, 'out', name), 'latin1').match(/\/Marker \(([^)]+)\)/)?.[1];
    return Buffer.from(marker || '', 'base64').toString('utf-8');
  };
  const expectedTheme = (html) => html.includes('--accent-color: #123456;')
    && html.includes('--font-family: Georgia, serif;')
    && html.includes('--font-size: 12pt;')
    && html.includes('--page-margin: 0.4in;')
    && !html.includes('#abcdef');
  if (themedSingle.status === 0 && themedBatch.status === 0
      && expectedTheme(renderedHtml('themed-single.pdf'))
      && renderedHtml('themed-single.pdf') === renderedHtml('themed-batch.pdf')
      && renderedHtml('themed-batch.pdf') === renderedHtml('themed-batch-second.pdf')) {
    pass('single and batch renders use the workspace theme from a different working directory');
  } else {
    fail(`workspace theme differs between single and batch: single=${themedSingle.status} batch=${themedBatch.status}\n${themedSingle.output}\n${themedBatch.output}`);
  }

  // Imported callers, including cover-letter generation, share the fallback.
  // An explicit token map still wins, and {} deliberately disables the theme.
  const directRunner = join(sandbox, 'render-themed.mjs');
  writeFileSync(directRunner, `
import { renderHtmlToPdf } from './generate-pdf.mjs';
const [outputPath, root, tokens] = process.argv.slice(2);
await renderHtmlToPdf(${JSON.stringify(htmlDoc('Solo CV'))}, outputPath, {
  workspaceRoot: root,
  ...(tokens === undefined ? {} : { styleTokens: JSON.parse(tokens) }),
});
`);
  for (const [label, tokens, accepts] of [
    ['default', undefined, expectedTheme],
    ['explicit', { '--accent-color': '#654321' }, (html) => html.includes('--accent-color: #654321;') && !html.includes('#123456')],
    ['disabled', {}, (html) => !html.includes('career-ops-dynamic-theme')],
  ]) {
    const outputName = `themed-direct-${label}.pdf`;
    const result = spawnSync(NODE, [directRunner, join(sandbox, 'out', outputName), sandbox,
      ...(tokens === undefined ? [] : [JSON.stringify(tokens)])], {
      cwd: otherCwd, encoding: 'utf-8', timeout: 30_000,
      env: ownRootEnv(themedEnv),
    });
    if (result.status === 0 && accepts(renderedHtml(outputName))) {
      pass(`imported PDF rendering honors ${label} theme selection from a different working directory`);
    } else {
      fail(`imported ${label} theme failed: status=${result.status}\n${result.stdout}\n${result.stderr}`);
    }
  }
  rmSync(workspaceConfig, { recursive: true, force: true });

  // --- Test 3: an all-success batch exits 0 ---
  const okManifest = join(sandbox, 'ok-batch.json');
  writeFileSync(okManifest, JSON.stringify([
    { input: 'a.html', output: 'out/ok-a.pdf' },
    { input: 'c.html', output: 'out/ok-c.pdf' },
  ]), 'utf-8');
  const okBatch = run([`--batch=${okManifest}`]);
  if (
    okBatch.status === 0 &&
    existsSync(join(sandbox, 'out', 'ok-a.pdf')) &&
    existsSync(join(sandbox, 'out', 'ok-c.pdf')) &&
    okBatch.output.includes('2 ok, 0 failed')
  ) {
    pass('generate-pdf --batch exits 0 when every document renders');
  } else {
    fail(`all-success batch did not exit clean: status=${okBatch.status}\n${okBatch.output.trim()}`);
  }

  // --- Test 3b (#6325): cv.max_pages / cv.strict_pages reach batch CV entries,
  // the path batch workers use, and leave a cover letter on the default budget.
  // The stub renders every document at 2 pages.
  const budgetProfile = join(sandbox, 'budget-profile.yml');
  writeFileSync(budgetProfile, 'name: Test Candidate\ncv:\n  max_pages: 1\n  strict_pages: true\n', 'utf-8');
  const budgetManifest = join(sandbox, 'budget-batch.json');
  writeFileSync(budgetManifest, JSON.stringify([
    { input: 'a.html', output: 'out/budget-cv.pdf', kind: 'cv' },
    { input: 'c.html', output: 'out/budget-cover.pdf', kind: 'cover' },
  ]), 'utf-8');
  const budgetBatch = run([`--batch=${budgetManifest}`], { env: { CAREER_OPS_PROFILE: budgetProfile } });
  let budgetResults = null;
  try { budgetResults = JSON.parse(readFileSync(`${budgetManifest}.results.json`, 'utf-8')); } catch { /* asserted below */ }
  if (
    budgetBatch.status === 1 &&
    Array.isArray(budgetResults) && budgetResults.length === 2 &&
    budgetResults[0].ok === false && /allowed maximum is 1 page/.test(budgetResults[0].error || '') &&
    budgetResults[1].ok === true &&
    budgetBatch.output.includes('1 ok, 1 failed')
  ) {
    pass('a batch CV entry takes the profile page budget and a cover letter keeps the default');
  } else {
    fail(`profile page budget did not reach the batch path as expected: status=${budgetBatch.status}\n${budgetBatch.output.trim()}`);
  }

  // --- Test 3b' (#6377): a warn-only overflow in a batch is still ok, but the
  // entry's PDF is the sibling draft and nothing lands at its output path.
  const warnProfile = join(sandbox, 'warn-profile.yml');
  writeFileSync(warnProfile, 'name: Test Candidate\ncv:\n  max_pages: 1\n', 'utf-8');
  const warnManifest = join(sandbox, 'warn-batch.json');
  writeFileSync(warnManifest, JSON.stringify([
    { input: 'a.html', output: 'out/warn-cv.pdf', kind: 'cv' },
  ]), 'utf-8');
  const warnBatch = run([`--batch=${warnManifest}`], { env: { CAREER_OPS_PROFILE: warnProfile } });
  let warnResults = null;
  try { warnResults = JSON.parse(readFileSync(`${warnManifest}.results.json`, 'utf-8')); } catch { /* asserted below */ }
  const warnDraft = join(sandbox, 'out', 'warn-cv.overflow.pdf');
  if (
    warnBatch.status === 0 &&
    Array.isArray(warnResults) && warnResults.length === 1 &&
    warnResults[0].ok === true &&
    warnResults[0].draftPath === warnDraft &&
    !existsSync(join(sandbox, 'out', 'warn-cv.pdf')) &&
    existsSync(warnDraft) &&
    warnBatch.output.includes('1 ok, 0 failed')
  ) {
    pass('a batch CV entry over a warn-only budget is ok with its PDF at the draft, never at the output path');
  } else {
    fail(`a warn-only batch overflow did not stay off the output path: status=${warnBatch.status}\n${JSON.stringify(warnResults)}\n${warnBatch.output.trim()}`);
  }

  // --- Test 3c (#6325): an unusable profile budget fails only the CV entries;
  // the cover letter in the same batch, which never reads cv.*, still renders.
  const badBudgetProfile = join(sandbox, 'bad-budget-profile.yml');
  writeFileSync(badBudgetProfile, 'name: Test Candidate\ncv:\n  max_pages: none\n', 'utf-8');
  const badBudgetManifest = join(sandbox, 'bad-budget-batch.json');
  writeFileSync(badBudgetManifest, JSON.stringify([
    { input: 'a.html', output: 'out/bad-budget-cv.pdf', kind: 'cv' },
    { input: 'c.html', output: 'out/bad-budget-cover.pdf', kind: 'cover' },
  ]), 'utf-8');
  const badBudgetBatch = run([`--batch=${badBudgetManifest}`], { env: { CAREER_OPS_PROFILE: badBudgetProfile } });
  let badBudgetResults = null;
  try { badBudgetResults = JSON.parse(readFileSync(`${badBudgetManifest}.results.json`, 'utf-8')); } catch { /* asserted below */ }
  if (
    badBudgetBatch.status === 1 &&
    Array.isArray(badBudgetResults) && badBudgetResults.length === 2 &&
    badBudgetResults[0].ok === false && /Invalid page budget in config\/profile\.yml: cv\.max_pages "none"/.test(badBudgetResults[0].error || '') &&
    !existsSync(join(sandbox, 'out', 'bad-budget-cv.pdf')) &&
    badBudgetResults[1].ok === true
  ) {
    pass('an unusable profile page budget fails the batch CV entry and leaves the cover letter');
  } else {
    fail(`an invalid profile page budget was not scoped to batch CV entries: status=${badBudgetBatch.status}\n${badBudgetBatch.output.trim()}`);
  }

  // --- Test 4: a shared-browser launch failure yields a complete failed
  // manifest and exit 1, never an uncaught throw that skips the manifest ---
  const failManifest = join(sandbox, 'launchfail.json');
  writeFileSync(failManifest, JSON.stringify([
    { input: 'a.html', output: 'out/lf-a.pdf' },
    { input: 'c.html', output: 'out/lf-c.pdf' },
  ]), 'utf-8');
  const launchFail = run([`--batch=${failManifest}`], { env: { BATCH_LAUNCH_FAIL: '1' } });
  let lfResults = null;
  try { lfResults = JSON.parse(readFileSync(`${failManifest}.results.json`, 'utf-8')); } catch { /* asserted below */ }
  if (
    launchFail.status === 1 &&
    Array.isArray(lfResults) && lfResults.length === 2 &&
    lfResults.every((r) => r && r.ok === false && /launch failed/i.test(r.error || '')) &&
    !existsSync(join(sandbox, 'out', 'lf-a.pdf')) &&
    !existsSync(join(sandbox, 'out', 'lf-c.pdf')) &&
    launchFail.output.includes('0 ok, 2 failed')
  ) {
    pass('generate-pdf --batch records every entry failed on browser launch failure (exit 1)');
  } else {
    fail(`launch-failure batch mishandled: status=${launchFail.status} results=${JSON.stringify(lfResults)}\n${launchFail.output.trim()}`);
  }

  // --- Test 5: input/output paths escaping the project are rejected per-entry,
  // while a valid sibling entry still renders ---
  const escapeManifest = join(sandbox, 'escape.json');
  writeFileSync(escapeManifest, JSON.stringify([
    { input: 'a.html', output: 'out/esc-ok.pdf' },
    { input: '../a.html', output: 'out/esc-badin.pdf' },
    { input: 'a.html', output: '../esc-badout.pdf' },
  ]), 'utf-8');
  const escape = run([`--batch=${escapeManifest}`]);
  let escResults = null;
  try { escResults = JSON.parse(readFileSync(`${escapeManifest}.results.json`, 'utf-8')); } catch { /* asserted below */ }
  if (
    escape.status === 1 &&
    Array.isArray(escResults) && escResults.length === 3 &&
    escResults[0].ok === true &&
    escResults[1].ok === false && /input escapes/i.test(escResults[1].error || '') &&
    escResults[2].ok === false && /output escapes/i.test(escResults[2].error || '') &&
    existsSync(join(sandbox, 'out', 'esc-ok.pdf'))
  ) {
    pass('generate-pdf --batch rejects input/output paths that escape the tracker workspace');
  } else {
    fail(`containment guard regressed: status=${escape.status} results=${JSON.stringify(escResults)}\n${escape.output.trim()}`);
  }

  // --- Test 6: manifest-supplied paths resolve relative to the manifest's own
  // directory, not process.cwd() ---
  const subDir = join(sandbox, 'sub');
  mkdirSync(subDir, { recursive: true });
  const relManifest = join(subDir, 'rel.json');
  writeFileSync(relManifest, JSON.stringify([
    { input: '../a.html', output: '../out/rel.pdf' },
  ]), 'utf-8');
  // cwd (sandbox) differs from the manifest dir (sandbox/sub): if paths resolved
  // against cwd, ../a.html would escape and fail; resolved against the manifest
  // dir it lands on sandbox/a.html and renders cleanly.
  const relRun = run([`--batch=${relManifest}`]);
  if (
    relRun.status === 0 &&
    existsSync(join(sandbox, 'out', 'rel.pdf')) &&
    relRun.output.includes('1 ok, 0 failed')
  ) {
    pass('generate-pdf --batch resolves manifest paths relative to the manifest directory');
  } else {
    fail(`manifest-relative path resolution regressed: status=${relRun.status}\n${relRun.output.trim()}`);
  }

  // --- Test 7: a --batch manifest that lives OUTSIDE the workspace is rejected
  // before any filesystem access — the manifest is never read (error is the
  // containment error, not a parse/read error) and no .results.json is written
  // next to it (the write is gated too) ---
  const externalDir = mkdtempSync(join(tmpdir(), 'batch-ext-'));
  try {
    const externalManifest = join(externalDir, 'external.json');
    // Valid JSON pointing at a valid entry: if containment did NOT gate first,
    // the code would read this and proceed, producing a results file. It must not.
    writeFileSync(externalManifest, JSON.stringify([
      { input: 'a.html', output: 'out/ext.pdf' },
    ]), 'utf-8');
    const ext = run([`--batch=${externalManifest}`]);
    const extResults = `${externalManifest}.results.json`;
    if (
      ext.status === 1 &&
      /batch manifest escapes the tracker workspace/i.test(ext.output) &&
      !existsSync(extResults)
    ) {
      pass('generate-pdf --batch rejects an external manifest path before any filesystem access');
    } else {
      fail(`external manifest containment regressed: status=${ext.status} resultsExist=${existsSync(`${externalManifest}.results.json`)}\n${ext.output.trim()}`);
    }
  } finally {
    rmSync(externalDir, { recursive: true, force: true });
  }

  // --- Test 8: every entry renders, but writing the .results.json manifest
  // fails — the batch must still exit 1, never mask a manifest write failure
  // behind a clean exit. A directory pre-created at the results path forces
  // writeFileSync to throw (EISDIR/EPERM) while the workspace guard passes. ---
  const wfManifest = join(sandbox, 'writefail.json');
  writeFileSync(wfManifest, JSON.stringify([
    { input: 'a.html', output: 'out/wf-a.pdf' },
    { input: 'c.html', output: 'out/wf-c.pdf' },
  ]), 'utf-8');
  // Occupy the results path with a directory so the file write cannot succeed.
  mkdirSync(`${wfManifest}.results.json`, { recursive: true });
  const writeFail = run([`--batch=${wfManifest}`]);
  if (
    writeFail.status === 1 &&
    writeFail.output.includes('2 ok, 0 failed') &&
    /Could not write batch results manifest/i.test(writeFail.output) &&
    existsSync(join(sandbox, 'out', 'wf-a.pdf')) &&
    existsSync(join(sandbox, 'out', 'wf-c.pdf'))
  ) {
    pass('generate-pdf --batch exits 1 when the results manifest write fails despite all renders succeeding');
  } else {
    fail(`results-write failure did not fail the batch: status=${writeFail.status}\n${writeFail.output.trim()}`);
  }

  // --- Test 9: the experience-order guard holds in batch mode too. A CV with
  // an older role above a newer one fails its own entry while the rest still
  // render; --allow-nonchronological downgrades that to a warning. ---
  writeFileSync(join(sandbox, 'unordered.html'), htmlDoc(
    '<span class="job-period">2015 – 2018</span><span class="job-period">2019 – 2022</span>',
  ), 'utf-8');
  const orderManifest = join(sandbox, 'order.json');
  writeFileSync(orderManifest, JSON.stringify([
    { input: 'a.html', output: 'out/order-a.pdf' },
    { input: 'unordered.html', output: 'out/order-unordered.pdf' },
  ]), 'utf-8');
  const unorderedPdf = join(sandbox, 'out', 'order-unordered.pdf');
  const strictOrder = run([`--batch=${orderManifest}`]);
  const strictLeftNoPdf = !existsSync(unorderedPdf);
  if (
    strictOrder.status === 1 &&
    strictLeftNoPdf &&
    existsSync(join(sandbox, 'out', 'order-a.pdf')) &&
    /not in reverse-chronological order/.test(strictOrder.output) &&
    strictOrder.output.includes('1 ok, 1 failed')
  ) {
    pass('generate-pdf --batch fails an entry whose work experience is out of order and renders the rest');
  } else {
    fail(`batch skipped the experience-order guard: status=${strictOrder.status} pdfWritten=${!strictLeftNoPdf}\n${strictOrder.output.trim()}`);
  }
  const allowedOrder = run([`--batch=${orderManifest}`, '--allow-nonchronological']);
  if (
    allowedOrder.status === 0 &&
    existsSync(unorderedPdf) &&
    allowedOrder.output.includes('--allow-nonchronological set')
  ) {
    pass('generate-pdf --batch --allow-nonchronological renders the out-of-order CV with a warning');
  } else {
    fail(`--allow-nonchronological did not reach the batch path: status=${allowedOrder.status}\n${allowedOrder.output.trim()}`);
  }

  // --- Test 10: locked sections are enforced in batch mode too. A CV modifying
  // a locked section fails its own entry while valid entries still render. ---
  mkdirSync(join(sandbox, 'config'), { recursive: true });
  writeFileSync(join(sandbox, 'config', 'profile.yml'), 'cv:\n  locked_sections:\n    - Education\n', 'utf-8');
  writeFileSync(join(sandbox, 'cv.md'), '# Education\n* Bachelor of Science\n\n# Work Experience\n* Software Engineer\n', 'utf-8');
  writeFileSync(join(sandbox, 'locked-valid.html'), htmlDoc(
    '<h2 class="section-title">Education</h2><p>Bachelor of Science</p><h2 class="section-title">Work Experience</h2><p>Software Engineer</p>',
  ), 'utf-8');
  writeFileSync(join(sandbox, 'locked-modified.html'), htmlDoc(
    '<h2 class="section-title">Education</h2><p>B.S. altered</p><h2 class="section-title">Work Experience</h2><p>Software Engineer</p>',
  ), 'utf-8');
  const lockedBatchManifest = join(sandbox, 'locked-batch.json');
  writeFileSync(lockedBatchManifest, JSON.stringify([
    { input: 'locked-valid.html', output: 'out/locked-valid.pdf' },
    { input: 'locked-modified.html', output: 'out/locked-modified.pdf' },
  ]), 'utf-8');
  const lockedBatchRes = run([`--batch=${lockedBatchManifest}`, '--skip-fact-check']);
  const modifiedLeftNoPdf = !existsSync(join(sandbox, 'out', 'locked-modified.pdf'));
  if (
    lockedBatchRes.status === 1 &&
    modifiedLeftNoPdf &&
    existsSync(join(sandbox, 'out', 'locked-valid.pdf')) &&
    /Locked section 'education' was modified during tailoring/.test(lockedBatchRes.output) &&
    lockedBatchRes.output.includes('1 ok, 1 failed')
  ) {
    pass('generate-pdf --batch fails an entry whose locked section was modified and renders the rest');
  } else {
    fail(`batch skipped the locked-sections guard: status=${lockedBatchRes.status} pdfWritten=${!modifiedLeftNoPdf}\n${lockedBatchRes.output.trim()}`);
  }
  rmSync(join(sandbox, 'config', 'profile.yml'), { force: true });
  rmSync(join(sandbox, 'cv.md'), { force: true });

  // ── A global flag the batch path drops must be refused, not ignored ────────
  //
  // --report already works this way, with the reason written at its check: one
  // global value cannot label N distinct documents. --kind is the same shape and
  // was not covered. runBatchFromManifest is called without it, so
  // `--batch=... --kind=cover` renders the whole batch under filename inference
  // and any entry whose name does not look cover-ish is filed as a CV. That row
  // then supersedes the report's real CV slot in pdf-index.tsv, which is the
  // silent substitution --kind exists to prevent.
  const flagManifest = join(sandbox, 'flag-batch.json');
  writeFileSync(flagManifest, JSON.stringify([
    { input: 'a.html', output: 'out/flag-a.pdf' },
  ]), 'utf-8');

  const kindInBatch = run([`--batch=${flagManifest}`, '--kind=cover']);
  if (kindInBatch.status === 1 && /--kind is not valid with --batch/i.test(kindInBatch.output)) {
    pass('generate-pdf rejects a global --kind in batch mode instead of silently dropping it');
  } else {
    fail(`--kind survived batch mode: status=${kindInBatch.status}\n${kindInBatch.output.trim()}`);
  }

  // The convention this mirrors, pinned here because nothing else asserted it.
  const reportInBatch = run([`--batch=${flagManifest}`, '--report=7']);
  if (reportInBatch.status === 1 && /--report is not valid with --batch/i.test(reportInBatch.output)) {
    pass('generate-pdf rejects a global --report in batch mode');
  } else {
    fail(`--report survived batch mode: status=${reportInBatch.status}\n${reportInBatch.output.trim()}`);
  }

  // An explicitly EMPTY --kind is still a supplied flag. `kindFlag` holds '',
  // which is falsy, so a guard written as `if (kindFlag)` waves it through and
  // the batch runs on filename inference anyway — the exact outcome the
  // rejection above exists to stop, reached by a different spelling. Supplied
  // and value are separate questions.
  const emptyKindBatch = run([`--batch=${flagManifest}`, '--kind=']);
  if (emptyKindBatch.status === 1) {
    pass('generate-pdf rejects an explicitly empty --kind in batch mode');
  } else {
    fail(`--kind= survived batch mode: status=${emptyKindBatch.status}\n${emptyKindBatch.output.trim()}`);
  }

  // Same hole on the single-render path. The flag was typed, so falling back to
  // filename inference silently ignores what the caller asked for.
  const emptyKindSingle = run(['a.html', 'out/empty-kind.pdf', '--kind=']);
  if (emptyKindSingle.status === 1 && /Invalid --kind/i.test(emptyKindSingle.output)) {
    pass('generate-pdf rejects an explicitly empty --kind on a single render');
  } else {
    fail(`--kind= survived a single render: status=${emptyKindSingle.status}\n${emptyKindSingle.output.trim()}`);
  }

  // A BARE `--kind`, with no `=`, matches none of the parser's prefix branches and
  // falls through to the positional arms. Both are already filled here, so it is
  // dropped on the floor: the caller asked for a kind, the render infers one from
  // the filename, and that row replaces the report's CV slot. An absent flag and a
  // flag missing its operand are different things.
  const bareKind = run(['a.html', 'out/bare-kind.pdf', '--report=7', '--kind']);
  if (bareKind.status === 1 && /--kind/i.test(bareKind.output)) {
    pass('generate-pdf rejects a bare --kind with no value');
  } else {
    fail(`bare --kind was swallowed: status=${bareKind.status}\n${bareKind.output.trim()}`);
  }

  // The same empty-versus-absent hole on the per-entry path. `"kind": ""` is a
  // supplied key, but the validation reads the VALUE, so it skips and inference
  // takes over. Fixing the global flag without this one fixes an instance rather
  // than the class.
  const emptyEntryManifest = join(sandbox, 'empty-entry-kind.json');
  writeFileSync(emptyEntryManifest, JSON.stringify([
    { input: 'a.html', output: 'out/empty-entry.pdf', kind: '' },
  ]), 'utf-8');
  const emptyEntry = run([`--batch=${emptyEntryManifest}`]);
  if (emptyEntry.status === 1 && /kind/i.test(emptyEntry.output)) {
    pass('generate-pdf rejects a manifest entry whose kind is explicitly empty');
  } else {
    fail(`empty entry kind was accepted: status=${emptyEntry.status}\n${emptyEntry.output.trim()}`);
  }

  // Control: an entry that OMITS kind entirely must still render by inference,
  // so the two rejections above cannot be passing by refusing every manifest.
  const omittedEntryManifest = join(sandbox, 'omitted-entry-kind.json');
  writeFileSync(omittedEntryManifest, JSON.stringify([
    { input: 'a.html', output: 'out/omitted-entry.pdf' },
  ]), 'utf-8');
  const omittedEntry = run([`--batch=${omittedEntryManifest}`]);
  if (omittedEntry.status === 0) {
    pass('control: an entry that omits kind still renders by inference');
  } else {
    fail(`control failed: omitting kind broke the batch: status=${omittedEntry.status}\n${omittedEntry.output.trim()}`);
  }

  // The two siblings the same sweep found. reportNum keys the manifest row, so an
  // empty one is the same silent-inference hazard as kind, and a bare --report is
  // swallowed exactly as a bare --kind was.
  const emptyReportManifest = join(sandbox, 'empty-entry-report.json');
  writeFileSync(emptyReportManifest, JSON.stringify([
    { input: 'a.html', output: 'out/empty-report.pdf', reportNum: '' },
  ]), 'utf-8');
  const emptyReport = run([`--batch=${emptyReportManifest}`]);
  if (emptyReport.status === 1 && /reportNum/i.test(emptyReport.output)) {
    pass('generate-pdf rejects a manifest entry whose reportNum is explicitly empty');
  } else {
    fail(`empty entry reportNum was accepted: status=${emptyReport.status}\n${emptyReport.output.trim()}`);
  }

  const bareReport = run(['a.html', 'out/bare-report.pdf', '--report']);
  if (bareReport.status === 1 && /--report/i.test(bareReport.output)) {
    pass('generate-pdf rejects a bare --report with no value');
  } else {
    fail(`bare --report was swallowed: status=${bareReport.status}\n${bareReport.output.trim()}`);
  }

  // Control: an entry omitting reportNum still renders, so neither rejection is
  // passing by refusing everything.
  const omittedReportManifest = join(sandbox, 'omitted-entry-report.json');
  writeFileSync(omittedReportManifest, JSON.stringify([
    { input: 'a.html', output: 'out/omitted-report.pdf' },
  ]), 'utf-8');
  if (run([`--batch=${omittedReportManifest}`]).status === 0) {
    pass('control: an entry that omits reportNum still renders');
  } else {
    fail('control failed: omitting reportNum broke the batch');
  }

  // Order matters, and the bare branch only set a SUPPLIED marker. A valued flag
  // followed by a bare one left the earlier operand in place, so validation read
  // '7' or 'cover' and waved the missing operand through. The last occurrence of a
  // flag is the caller's final intent, and that occurrence has no value.
  for (const [label, args, want] of [
    ['--report=7 --report', ['a.html', 'out/ord-a.pdf', '--report=7', '--report'], /Invalid --report/i],
    ['--kind=cover --kind', ['a.html', 'out/ord-b.pdf', '--kind=cover', '--kind'], /Invalid --kind/i],
  ]) {
    const r = run(args);
    if (r.status === 1 && want.test(r.output)) {
      pass(`generate-pdf rejects a bare flag that follows a valued one (${label})`);
    } else {
      fail(`${label} kept the earlier value: status=${r.status}\n${r.output.trim()}`);
    }
  }

  // The other order is NOT an error: the last occurrence carries a value, so that
  // value is the intent. Without this, "reject any bare occurrence" would look
  // identical to "clear on bare", and only one of them is right.
  //
  // The run has to SUCCEED, not merely avoid the validation message: a render
  // that died for any other reason also has no "Invalid --report" in its
  // output, so an absence check alone passes on a build that renders nothing.
  for (const [label, args] of [
    ['--report --report=7', ['a.html', 'out/ord-c.pdf', '--report', '--report=7']],
    ['--kind --kind=cover', ['a.html', 'out/ord-d.pdf', '--kind', '--kind=cover']],
  ]) {
    const r = run(args);
    if (r.status === 0 && !/Invalid --(report|kind)/i.test(r.output)) {
      pass(`control: a valued flag after a bare one is accepted (${label})`);
    } else {
      fail(`${label} was wrongly rejected: status=${r.status}\n${r.output.trim()}`);
    }
  }

  // A batch with neither global flag still runs, so the guards above reject the
  // flag rather than the batch. Without this, both checks would pass on a build
  // that refused every batch outright.
  const cleanBatch = run([`--batch=${flagManifest}`]);
  if (cleanBatch.status === 0) {
    pass('control: the same batch without a global flag still renders');
  } else {
    fail(`control failed: a flagless batch did not run, so the rejections above prove nothing: status=${cleanBatch.status}\n${cleanBatch.output.trim()}`);
  }
} finally {
  rmSync(sandbox, { recursive: true, force: true });
}
