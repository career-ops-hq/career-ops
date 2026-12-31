import { spawnSync } from 'child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'fs';
import { isAbsolute, join, relative } from 'path';
import { tmpdir } from 'os';
import { fileURLToPath, pathToFileURL } from 'url';
import { pass, fail, linkRepoPackage, ownRootEnv, ROOT, NODE, SANDBOX_DATA_ROOT } from './helpers.mjs';
import { withPdfWorkspace } from './helpers/pdf-instance.mjs';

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
const sandbox = realpathSync(mkdtempSync(join(outputRoot, 'page-budget-test-')));
const externalOutput = realpathSync(mkdtempSync(join(outputRoot, 'page-budget-external-')));
const externalInputRoot = mkdtempSync(join(tmpdir(), 'career-ops-pdf-external-input-'));
const script = join(sandbox, 'generate-pdf.mjs');
const input = join(sandbox, 'two-pages.html');
const defaultOverflowInput = join(sandbox, 'three-pages.html');
const manifest = join(sandbox, 'data', 'pdf-index.tsv');
mkdirSync(join(sandbox, 'data'), { recursive: true });
writeFileSync(manifest, '', 'utf-8');
const playwrightStub = join(sandbox, 'node_modules', 'playwright');

copyFileSync(join(ROOT, 'generate-pdf.mjs'), script);
// generate-pdf.mjs imports its local sibling ./theme-style.mjs (dynamic PDF
// theming, #1837); copy it into the sandbox too or the isolated script fails
// to load with ERR_MODULE_NOT_FOUND before it can parse any --max-pages arg.
copyFileSync(join(ROOT, 'theme-style.mjs'), join(sandbox, 'theme-style.mjs'));
// Same reason for ./cv-experience-order.mjs (reverse-chronological guard): it is a
// local sibling import of generate-pdf.mjs, so the sandbox needs its own copy.
copyFileSync(join(ROOT, 'cv-experience-order.mjs'), join(sandbox, 'cv-experience-order.mjs'));
// generate-pdf resolves output and manifest paths from the tracker-owned
// workspace. Copy the shared resolver and its local parser dependency so this
// remains a genuinely isolated CLI test.
copyFileSync(join(ROOT, 'tracker-utils.mjs'), join(sandbox, 'tracker-utils.mjs'));
copyFileSync(join(ROOT, 'tracker-parse.mjs'), join(sandbox, 'tracker-parse.mjs'));
copyFileSync(join(ROOT, 'tracker-aliases.json'), join(sandbox, 'tracker-aliases.json'));
copyFileSync(join(ROOT, 'pipeline-lock.mjs'), join(sandbox, 'pipeline-lock.mjs'));
// ...and it strips the optional sections that rendered as a bare header via
// ./cv-sections-core.mjs (#3986), another local sibling this sandbox needs.
copyFileSync(join(ROOT, 'cv-sections-core.mjs'), join(sandbox, 'cv-sections-core.mjs'));
// ...and generate-pdf resolves user-layer paths via path-resolver.mjs
// (CAREER_OPS_ROOT), so the fixture carries that too.
copyFileSync(join(ROOT, 'path-resolver.mjs'), join(sandbox, 'path-resolver.mjs'));
// generate-pdf.mjs's main-guard lives in lib/is-main-module.mjs (#3170). Without
// it the copy dies with ERR_MODULE_NOT_FOUND before parsing an argument.
// lib/page-format.mjs owns the paper size the @page rule is built from, and
// generate-pdf.mjs imports it at module scope — same ERR_MODULE_NOT_FOUND
// without it.
mkdirSync(join(sandbox, 'lib'), { recursive: true });
copyFileSync(join(ROOT, 'lib', 'is-main-module.mjs'), join(sandbox, 'lib', 'is-main-module.mjs'));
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
mkdirSync(playwrightStub, { recursive: true });
writeFileSync(join(playwrightStub, 'package.json'), JSON.stringify({
  name: 'playwright',
  type: 'module',
  exports: './index.js',
}), 'utf-8');
writeFileSync(join(playwrightStub, 'index.js'), `
import { readFile, writeFile } from 'fs/promises';

const twoPagePdf = Buffer.from(\`%PDF-1.7
1 0 obj
<< /Type /Catalog /Pages 2 0 R >>
endobj
2 0 obj
<< /Type /Pages /Count 2 /Kids [3 0 R 4 0 R] >>
endobj
3 0 obj
<< /Type /Page /Parent 2 0 R /Contents 5 0 R >>
endobj
4 0 obj
<< /Type /Page /Parent 2 0 R >>
endobj
5 0 obj
<< /Length 11 >>
stream
/Type /Page
endstream
endobj
%%EOF\`, 'latin1');

const threePagePdf = Buffer.from(\`%PDF-1.7
1 0 obj
<< /Type /Catalog /Pages 2 0 R >>
endobj
2 0 obj
<< /Type /Pages /Count 3 /Kids [3 0 R 4 0 R 5 0 R] >>
endobj
3 0 obj
<< /Type /Page /Parent 2 0 R >>
endobj
4 0 obj
<< /Type /Page /Parent 2 0 R >>
endobj
5 0 obj
<< /Type /Page /Parent 2 0 R >>
endobj
%%EOF\`, 'latin1');

export const chromium = {
  async launch() {
    let renderedPdf = twoPagePdf;
    return {
      async newPage() {
        return {
          async goto(url) {
            const html = await readFile(new URL(url), 'utf-8');
            // Keep the document that actually reached the renderer, after every
            // transform generate-pdf.mjs applies to it. Written to the sandbox
            // (the spawned script's cwd) so a case can assert on it.
            await writeFile('.rendered.html', html, 'utf-8');
            renderedPdf = html.includes('THREE_PAGE_FIXTURE') ? threePagePdf : twoPagePdf;
          },
          async evaluate() {},
          async pdf() { return renderedPdf; },
        };
      },
      async close() {},
    };
  },
};
`, 'utf-8');
writeFileSync(input, `<!doctype html>
<html>
  <body>
    <main style="break-after: page">First page</main>
    <main>Second page</main>
  </body>
</html>
`, 'utf-8');
writeFileSync(defaultOverflowInput, `<!doctype html>
<html>
  <body>
    <main>First page</main>
    <main>Second page</main>
    <main>Third page — THREE_PAGE_FIXTURE</main>
  </body>
</html>
`, 'utf-8');
const externalInput = join(externalInputRoot, 'external-source.html');
copyFileSync(input, externalInput);

function runPdf(args, env = {}) {
  const result = spawnSync(NODE, [script, ...args], {
    cwd: sandbox,
    env: ownRootEnv(env),
    encoding: 'utf-8',
    timeout: 30_000,
  });
  return {
    ...result,
    output: `${result.stdout || ''}${result.stderr || ''}`,
  };
}

// The sandbox's own copy, as the command runs below use, loaded for the sandbox
// so its PDF index rows stay there.
const { pageBudgetFor, renderHtmlToPdf } = await withPdfWorkspace(sandbox, (pdf) => pdf, script);
const { readCvPageBudget } = await import(pathToFileURL(join(sandbox, 'theme-style.mjs')).href);

// Render two pages straight through renderHtmlToPdf(), keeping what it prints.
// The PDF carries the HTML the browser was given.
async function renderTwoPages(outputPath, opts) {
  const lines = [];
  const { log, warn } = console;
  console.log = console.warn = (...args) => lines.push(args.join(' '));
  let html = '';
  let result = null;
  let error = null;
  try {
    result = await renderHtmlToPdf(readFileSync(input, 'utf-8'), outputPath, {
      workspaceRoot: sandbox,
      inputPath: input,
      ...opts,
      launchBrowser: async () => ({
        async newPage() {
          return {
            async goto(url) { html = readFileSync(new URL(url), 'utf-8'); },
            async evaluate() {},
            async pdf() {
              return Buffer.from('%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Count 2 >>\nendobj\n'
                + `% ${Buffer.from(html).toString('base64')}\n%%EOF`);
            },
          };
        },
        async close() {},
      }),
    });
  } catch (err) {
    error = err;
  } finally {
    console.log = log;
    console.warn = warn;
  }
  return { result, error, output: lines.join('\n') };
}

function countPages(path) {
  const pdf = readFileSync(path).toString('latin1');
  const declaredCounts = [...pdf.matchAll(/\/Type\s*\/Pages\b[\s\S]{0,512}?\/Count\s+(\d+)/g)]
    .map((match) => Number(match[1]));
  return declaredCounts.length > 0 ? Math.max(...declaredCounts) : 0;
}

function stablePdf(path) {
  return readFileSync(path).toString('latin1')
    .replace(/\/(?:CreationDate|ModDate)\s*\([^)]*\)/g, '/Date()')
    .replace(/\/ID\s*\[\s*<[^>]+>\s*<[^>]+>\s*\]/g, '/ID[]');
}

function manifestHasPdf(path) {
  const expected = relative(sandbox, path).replaceAll('\\', '/');
  return readFileSync(manifest, 'utf-8')
    .split('\n')
    .some((line) => line.split('\t')[1] === expected);
}

try {
  for (const invalid of ['nope', '-1', '0', '1.5']) {
    const invalidOutput = join(sandbox, `invalid-${invalid.replace(/\W/g, '-')}.pdf`);
    const result = runPdf(['missing.html', invalidOutput, `--max-pages=${invalid}`]);
    if (
      result.status !== 0 &&
      result.output.includes(`Invalid --max-pages "${invalid}"`) &&
      !result.output.includes('ENOENT') &&
      !existsSync(invalidOutput)
    ) {
      pass(`generate-pdf rejects --max-pages=${invalid} before rendering`);
    } else {
      fail(`generate-pdf did not reject --max-pages=${invalid} before rendering: ${result.output.trim()}`);
    }
  }

  const withinBudgetPdf = join(sandbox, 'within-budget.pdf');
  // The common installation layout has the tracker workspace at the same
  // directory as the installed script. Keep that path explicitly covered so
  // workspace scoping remains a no-op for the default case.
  const defaultTracker = join(sandbox, 'applications.md');
  writeFileSync(defaultTracker, '# Applications\n', 'utf-8');
  const withinBudget = runPdf([input, withinBudgetPdf, '--max-pages=2'], {
    CAREER_OPS_TRACKER: defaultTracker,
  });
  if (
    withinBudget.status === 0 &&
    existsSync(withinBudgetPdf) &&
    countPages(withinBudgetPdf) === 2 &&
    manifestHasPdf(withinBudgetPdf)
  ) {
    pass('generate-pdf keeps default output working when tracker workspace equals install directory');
  } else {
    fail(`generate-pdf rejected a PDF inside its page budget: ${withinBudget.output.trim()}`);
  }

  const exactPdf = join(sandbox, 'exact-budget.pdf');
  const roomyPdf = join(sandbox, 'roomy-budget.pdf');
  const exact = await renderTwoPages(exactPdf, { maxPages: 2 });
  const roomy = await renderTwoPages(roomyPdf, { maxPages: 3 });
  if (!exact.error && !roomy.error && stablePdf(roomyPdf) === stablePdf(exactPdf)) {
    pass('changing an accepted page budget does not change deterministic PDF rendering');
  } else {
    fail(`an accepted page budget changed the rendered PDF instead of acting only as a post-render decision: ${exact.error ?? roomy.error ?? ''}`);
  }

  // #6377: a warn-only overflow still exits 0, but the output path only ever
  // holds a PDF inside the budget. The render goes to a sibling draft, is not
  // logged as generated and is not indexed, so the dashboard never opens it.
  const defaultOverflowPdf = join(sandbox, 'default-overflow.pdf');
  const defaultOverflowDraft = join(sandbox, 'default-overflow.overflow.pdf');
  const manifestBeforeDefaultOverflow = readFileSync(manifest, 'utf-8');
  const defaultOverflow = runPdf([defaultOverflowInput, defaultOverflowPdf]);
  if (
    defaultOverflow.status === 0 &&
    !existsSync(defaultOverflowPdf) &&
    existsSync(defaultOverflowDraft) &&
    countPages(defaultOverflowDraft) === 3 &&
    defaultOverflow.output.includes('📐 Page budget: 2 (warning only)') &&
    defaultOverflow.output.includes('⚠️') &&
    defaultOverflow.output.includes('CV is 3 pages') &&
    defaultOverflow.output.includes('allowed maximum is 2 pages') &&
    defaultOverflow.output.includes('--strict-pages') &&
    defaultOverflow.output.includes(`⚠️  Overflow draft: ${defaultOverflowDraft} (nothing was written to the output path)`) &&
    !defaultOverflow.output.includes('✅ PDF generated') &&
    !defaultOverflow.output.includes('Manifest:') &&
    !manifestHasPdf(defaultOverflowPdf) &&
    !manifestHasPdf(defaultOverflowDraft) &&
    readFileSync(manifest, 'utf-8') === manifestBeforeDefaultOverflow
  ) {
    pass('generate-pdf warns on a default overflow, keeps it as a draft and never writes or indexes the output path');
  } else {
    fail(`generate-pdf default page budget regressed: ${defaultOverflow.output.trim()}`);
  }

  // The same over an existing PDF: a warn-only re-render that runs over keeps
  // the previous good PDF byte for byte, and says so.
  const keptWarnPdf = join(sandbox, 'kept-previous-warn.pdf');
  const keptWarnDraft = join(sandbox, 'kept-previous-warn.overflow.pdf');
  writeFileSync(keptWarnPdf, 'PREVIOUS GOOD PDF', 'latin1');
  const keptWarnRun = await renderTwoPages(keptWarnPdf, { maxPages: 1 });
  if (
    keptWarnRun.result?.draftPath === keptWarnDraft &&
    readFileSync(keptWarnPdf, 'latin1') === 'PREVIOUS GOOD PDF' &&
    existsSync(keptWarnDraft) &&
    countPages(keptWarnDraft) === 2 &&
    keptWarnRun.output.includes(`⚠️  Overflow draft: ${keptWarnDraft} (the existing PDF at the output path was left unchanged)`) &&
    !keptWarnRun.output.includes('✅ PDF generated') &&
    !keptWarnRun.output.includes('Manifest:')
  ) {
    pass('a warn-only overflow leaves the existing PDF at the output path unchanged');
  } else {
    fail(`a warn-only overflow replaced the existing PDF or lost its draft: ${keptWarnRun.error ?? keptWarnRun.output}`);
  }

  const strictOverflowPdf = join(sandbox, 'strict-overflow.pdf');
  const strictOverflowDraft = join(sandbox, 'strict-overflow.overflow.pdf');
  const manifestBeforeStrictOverflow = readFileSync(manifest, 'utf-8');
  const strictOverflow = runPdf([input, strictOverflowPdf, '--max-pages=1', '--strict-pages']);
  if (
    strictOverflow.status !== 0 &&
    // #6325: the rejected render is kept as a sibling draft, never at the
    // output path, so a previous good PDF there would survive.
    !existsSync(strictOverflowPdf) &&
    existsSync(strictOverflowDraft) &&
    countPages(strictOverflowDraft) === 2 &&
    strictOverflow.output.includes(`Rejected draft: ${strictOverflowDraft} (nothing was written to the output path)`) &&
    strictOverflow.output.includes('📐 Page budget: 1 (strict)') &&
    strictOverflow.output.includes('CV is 2 pages') &&
    strictOverflow.output.includes('allowed maximum is 1 page') &&
    strictOverflow.output.includes('Trim') &&
    strictOverflow.output.includes('--strict-pages') &&
    !strictOverflow.output.includes('✅ PDF generated') &&
    !strictOverflow.output.includes('Manifest:') &&
    readFileSync(manifest, 'utf-8') === manifestBeforeStrictOverflow
  ) {
    pass('generate-pdf rejects overflow only with --strict-pages');
  } else {
    fail(`generate-pdf strict page budget regressed: ${strictOverflow.output.trim()}`);
  }

  // A strict overflow re-rendering over an existing PDF keeps that PDF byte for
  // byte. CV Studio restores only its HTML on a failed render, so a replaced
  // PDF would leave the two describing different revisions.
  const keptPdf = join(sandbox, 'kept-previous.pdf');
  const keptDraft = join(sandbox, 'kept-previous.overflow.pdf');
  writeFileSync(keptPdf, 'PREVIOUS GOOD PDF', 'latin1');
  const keptRun = await renderTwoPages(keptPdf, { maxPages: 1, strictPages: true });
  if (
    readFileSync(keptPdf, 'latin1') === 'PREVIOUS GOOD PDF' &&
    existsSync(keptDraft) &&
    countPages(keptDraft) === 2 &&
    keptRun.error?.message.includes(`Rejected draft: ${keptDraft} (the existing PDF was left unchanged)`)
  ) {
    pass('a strict overflow leaves the existing PDF at the output path unchanged');
  } else {
    fail(`a strict overflow replaced the existing PDF or lost its draft: ${keptRun.error ?? keptRun.output}`);
  }

  // The draft never replaces a file already at its name: a PDF legitimately
  // called {name}.overflow.pdf survives, and the draft takes the next free name.
  const takenPdf = join(sandbox, 'taken.pdf');
  const takenDraftName = join(sandbox, 'taken.overflow.pdf');
  const takenNextDraft = join(sandbox, 'taken.overflow-2.pdf');
  writeFileSync(takenDraftName, 'ANOTHER GOOD PDF', 'latin1');
  const takenRun = await renderTwoPages(takenPdf, { maxPages: 1, strictPages: true });
  if (
    readFileSync(takenDraftName, 'latin1') === 'ANOTHER GOOD PDF' &&
    existsSync(takenNextDraft) &&
    countPages(takenNextDraft) === 2 &&
    takenRun.error?.message.includes(`Rejected draft: ${takenNextDraft}`)
  ) {
    pass('a strict-overflow draft takes the next free name instead of replacing an existing file');
  } else {
    fail(`a strict-overflow draft replaced a file at its name: ${takenRun.error ?? takenRun.output}`);
  }

  const bareFlagPdf = join(sandbox, 'bare-max-pages.pdf');
  const bareFlag = runPdf([input, bareFlagPdf, '--max-pages'],
    { CAREER_OPS_PROFILE: join(sandbox, 'no-such-profile.yml') });
  if (
    bareFlag.status !== 0 &&
    bareFlag.output.includes('Invalid --max-pages ""') &&
    !existsSync(bareFlagPdf)
  ) {
    pass('a bare --max-pages with no value is rejected, not replaced by a profile budget');
  } else {
    fail(`a bare --max-pages was not rejected: ${bareFlag.output.trim()}`);
  }

  // #6325: with no flag, cv.max_pages / cv.strict_pages in config/profile.yml set
  // the budget, so a one-page preference holds on every render path. Each case
  // writes its own profile and points CAREER_OPS_PROFILE at it.
  const profileDir = join(sandbox, 'profiles');
  mkdirSync(profileDir, { recursive: true });
  const withProfile = (name, cvBlock) => {
    const path = join(profileDir, `${name}.yml`);
    writeFileSync(path, `name: Test Candidate\ncv:\n${cvBlock}`, 'utf-8');
    return { CAREER_OPS_PROFILE: path };
  };

  const profileStrictPdf = join(sandbox, 'profile-strict.pdf');
  const manifestBeforeProfileStrict = readFileSync(manifest, 'utf-8');
  const profileStrict = runPdf([input, profileStrictPdf],
    withProfile('strict-one-page', '  max_pages: 1\n  strict_pages: true\n'));
  if (
    profileStrict.status !== 0 &&
    profileStrict.output.includes('📐 Page budget: 1 (strict) — cv.max_pages and cv.strict_pages from config/profile.yml') &&
    profileStrict.output.includes('CV is 2 pages') &&
    !profileStrict.output.includes('✅ PDF generated') &&
    readFileSync(manifest, 'utf-8') === manifestBeforeProfileStrict
  ) {
    pass('generate-pdf takes a strict one-page budget from config/profile.yml when no flag is passed');
  } else {
    fail(`generate-pdf ignored cv.max_pages / cv.strict_pages in the profile: ${profileStrict.output.trim()}`);
  }

  // The rest of the precedence, straight from the rule both render paths use.
  const NO_FLAGS = { maxPages: 2, maxPagesSupplied: false, strictPages: false };
  const strictOnePage = '  max_pages: 1\n  strict_pages: true\n';
  for (const [name, cvBlock, kind, flags, expected] of [
    ['a profile max_pages without strict_pages only warns (quoted "1" accepted)', '  max_pages: "1"\n', 'cv', NO_FLAGS,
      { maxPages: 1, strictPages: false, fromProfile: ['cv.max_pages'] }],
    ['a --max-pages flag outranks cv.max_pages for that render', strictOnePage, 'cv', { ...NO_FLAGS, maxPagesSupplied: true },
      { maxPages: 2, strictPages: true, fromProfile: ['cv.strict_pages'] }],
    ['cv.max_pages / cv.strict_pages leave a cover letter on the default budget', strictOnePage, 'cover', NO_FLAGS,
      { maxPages: 2, strictPages: false, fromProfile: [] }],
  ]) {
    const profile = readCvPageBudget(withProfile('rule', cvBlock).CAREER_OPS_PROFILE);
    const budget = pageBudgetFor(kind, flags, profile);
    if (JSON.stringify(budget) === JSON.stringify(expected)) pass(name);
    else fail(`${name}: ${JSON.stringify(budget)}`);
  }

  // A typo in a stated budget must not quietly print a 2-page CV: the CV render
  // stops before rendering and names every unusable key.
  const invalidProfileEnv = withProfile('invalid', '  max_pages: 0\n  strict_pages: "yes"\n');
  const invalidProfilePdf = join(sandbox, 'invalid-profile.pdf');
  const invalidProfile = runPdf([input, invalidProfilePdf], invalidProfileEnv);
  if (
    invalidProfile.status !== 0 &&
    invalidProfile.output.includes('Invalid page budget in config/profile.yml: cv.max_pages "0" is not a positive integer; cv.strict_pages "yes" is not true or false.') &&
    !invalidProfile.output.includes('📐 Page budget') &&
    !existsSync(invalidProfilePdf)
  ) {
    pass('an unusable cv.max_pages / cv.strict_pages stops a CV render before rendering');
  } else {
    fail(`an invalid profile page budget did not stop the CV render: ${invalidProfile.output.trim()}`);
  }

  // A flag that covers both keys never reads them, so the render proceeds.
  const coveredPdf = join(sandbox, 'invalid-profile-covered.pdf');
  const covered = runPdf([input, coveredPdf, '--max-pages=2', '--strict-pages'], invalidProfileEnv);
  if (covered.status === 0 && covered.output.includes('📐 Page budget: 2 (strict)\n') && manifestHasPdf(coveredPdf)) {
    pass('flags that cover an unusable profile budget let the CV render');
  } else {
    fail(`flags covering an invalid profile budget did not let the render through: ${covered.output.trim()}`);
  }

  const invalidCoverPdf = join(sandbox, 'invalid-profile-cover.pdf');
  const invalidCover = runPdf([input, invalidCoverPdf, '--kind=cover'], invalidProfileEnv);
  if (invalidCover.status === 0 && existsSync(invalidCoverPdf)) {
    pass('an unusable CV page budget does not stop a cover letter');
  } else {
    fail(`an invalid CV page budget stopped a cover letter: ${invalidCover.output.trim()}`);
  }

  // A redirected tracker defines a separate workspace. The renderer must allow
  // output there and honor an explicit manifest path instead of writing beside
  // the installed script.
  const redirectedRoot = join(sandbox, 'redirected-workspace');
  const redirectedInput = join(redirectedRoot, 'source.html');
  const redirectedPdf = join(redirectedRoot, 'output', 'redirected.pdf');
  const redirectedTracker = join(redirectedRoot, 'applications.md');
  const redirectedManifest = join(sandbox, 'custom-manifests', 'pdf-index.tsv');
  mkdirSync(join(redirectedRoot, 'output'), { recursive: true });
  writeFileSync(redirectedInput, readFileSync(input, 'utf8'), 'utf8');
  writeFileSync(redirectedTracker, '# Applications\n', 'utf8');

  const redirected = runPdf([redirectedInput, redirectedPdf, '--report=42'], {
    CAREER_OPS_TRACKER: redirectedTracker,
    CAREER_OPS_PDF_INDEX: redirectedManifest,
  });
  const redirectedManifestText = existsSync(redirectedManifest)
    ? readFileSync(redirectedManifest, 'utf8')
    : '';
  if (
    redirected.status === 0 &&
    existsSync(redirectedPdf) &&
    redirectedManifestText.split('\n').some((line) => {
      const fields = line.split('\t');
      return fields[0] === '42' && fields[1] === 'output/redirected.pdf' && fields[2] === 'source.html';
    })
  ) {
    pass('generate-pdf follows the tracker workspace and explicit manifest override');
  } else {
    fail(`generate-pdf ignored redirected workspace paths: ${redirected.output.trim()}`);
  }

  const linkedOutput = join(sandbox, 'linked-output');
  const escapedPdf = join(externalOutput, 'escaped.pdf');
  symlinkSync(externalOutput, linkedOutput, process.platform === 'win32' ? 'junction' : 'dir');
  const symlinkEscape = runPdf([input, join(linkedOutput, 'escaped.pdf')]);
  if (
    symlinkEscape.status !== 0 &&
    symlinkEscape.output.includes('Refusing to write the PDF outside the tracker workspace') &&
    !existsSync(escapedPdf)
  ) {
    pass('generate-pdf rejects output directories symlinked outside the tracker workspace');
  } else {
    fail(`generate-pdf followed an output symlink outside its workspace: ${symlinkEscape.output.trim()}`);
  }
  // An external input path must not move the renderer's temporary HTML out of
  // the tracker workspace via the CLI's baseDir derivation.
  const externalInputPdf = join(sandbox, 'external-input.pdf');
  const externalInputRun = runPdf([externalInput, externalInputPdf]);
  const externalTempFiles = readdirSync(externalInputRoot)
    .filter((name) => name.startsWith('.career-ops-render-'));
  if (
    externalInputRun.status !== 0 &&
    externalInputRun.output.includes('Refusing to write the PDF outside the tracker workspace') &&
    !existsSync(externalInputPdf) &&
    externalTempFiles.length === 0
  ) {
    pass('generate-pdf rejects external input paths before creating temporary files');
  } else {
    fail(`generate-pdf mishandled an external input path: ${externalInputRun.output.trim()}`);
  }

  // Observe the temporary path before renderer cleanup. The CLI rejects an
  // external input path, so call the renderer directly to cover its public
  // baseDir option as well.
  const directPdf = join(sandbox, 'direct-external-base-dir.pdf');
  let observedTempPath = '';
  const directResult = await renderHtmlToPdf('<!doctype html><html><body>direct</body></html>', directPdf, {
    baseDir: externalInputRoot,
    workspaceRoot: sandbox,
    inputPath: input,
    launchBrowser: async () => ({
      async newPage() {
        return {
          async goto(url) { observedTempPath = fileURLToPath(url); },
          async evaluate() {},
          async pdf() {
            return Buffer.from('%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Count 1 >>\nendobj\n%%EOF');
          },
        };
      },
      async close() {},
    }),
  });
  const tempRelativeToWorkspace = relative(sandbox, observedTempPath);
  const tempRelativeToExternal = relative(externalInputRoot, observedTempPath);
  const tempInsideWorkspace = tempRelativeToWorkspace !== ''
    && !tempRelativeToWorkspace.startsWith('..')
    && !isAbsolute(tempRelativeToWorkspace);
  const tempInsideExternal = tempRelativeToExternal === ''
    || (!tempRelativeToExternal.startsWith('..') && !isAbsolute(tempRelativeToExternal));
  if (
    directResult?.outputPath === directPdf &&
    tempInsideWorkspace &&
    !tempInsideExternal
  ) {
    pass('renderHtmlToPdf keeps an external baseDir temporary file inside the workspace');
  } else {
    fail(`renderHtmlToPdf placed its temporary file outside the workspace: ${observedTempPath}`);
  }

  // A direct caller has no CLI or profile check in front of it. An unusable
  // budget is rejected before the page renders, so a strict render carrying one
  // neither replaces the PDF at the output path nor leaves a draft beside it.
  const guardedPdf = join(sandbox, 'direct-invalid-budget.pdf');
  writeFileSync(guardedPdf, 'PREVIOUS GOOD PDF', 'latin1');
  const onePagePdf = Buffer.from('%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Count 1 >>\nendobj\n%%EOF');
  for (const maxPages of [Number.NaN, 0, '1']) {
    let rendered = false;
    let rejection = null;
    try {
      await renderHtmlToPdf('<!doctype html><html><body>direct</body></html>', guardedPdf, {
        workspaceRoot: sandbox,
        maxPages,
        strictPages: true,
        launchBrowser: async () => ({
          async newPage() {
            rendered = true;
            return { async goto() {}, async evaluate() {}, async pdf() { return onePagePdf; } };
          },
          async close() {},
        }),
      });
    } catch (err) {
      rejection = err;
    }
    const drafts = readdirSync(sandbox).filter((name) => name.startsWith('direct-invalid-budget.overflow'));
    if (
      rejection?.message === `Invalid page budget "${maxPages}". Use a positive integer.` &&
      !rendered &&
      readFileSync(guardedPdf, 'latin1') === 'PREVIOUS GOOD PDF' &&
      drafts.length === 0
    ) {
      pass(`renderHtmlToPdf rejects maxPages ${JSON.stringify(String(maxPages))} before rendering, leaving the existing PDF in place`);
    } else {
      fail(`renderHtmlToPdf let maxPages ${JSON.stringify(String(maxPages))} reach the output path: ${rejection?.message ?? 'no error'}; rendered=${rendered}; drafts=${drafts.join(', ')}`);
    }
  }

  // The shared painter receives its options as JSON, which turns NaN into null,
  // so the painter's own check would see no budget and paint with the default.
  // renderHtmlToPdf() must reject the value before sending the request.
  mkdirSync(join(sandbox, 'lib'), { recursive: true });
  copyFileSync(join(ROOT, 'lib', 'pdf-server.mjs'), join(sandbox, 'lib', 'pdf-server.mjs'));
  const { startPdfServer } = await import(pathToFileURL(join(sandbox, 'lib', 'pdf-server.mjs')).href);
  const socketDir = mkdtempSync(join(tmpdir(), 'co-pb-'));
  const socketPath = process.platform === 'win32'
    ? `\\\\.\\pipe\\career-ops-page-budget-${process.pid}`
    : join(socketDir, 'pdf.sock');
  let painted = false;
  const server = await startPdfServer({
    socketPath,
    launchBrowser: async () => ({ async close() {} }),
    render: async (_browser, _html, outputPath) => {
      painted = true;
      writeFileSync(outputPath, 'PAINTED BY THE SHARED BROWSER', 'latin1');
      return { outputPath, pageCount: 1, size: 29 };
    },
  });
  const savedShared = process.env.CAREER_OPS_PDF_SHARED;
  const savedSocket = process.env.CAREER_OPS_PDF_SOCKET;
  const sharedPdf = join(sandbox, 'shared-invalid-budget.pdf');
  writeFileSync(sharedPdf, 'PREVIOUS GOOD PDF', 'latin1');
  let sharedRejection = null;
  try {
    process.env.CAREER_OPS_PDF_SHARED = '1';
    process.env.CAREER_OPS_PDF_SOCKET = socketPath;
    await renderHtmlToPdf('<!doctype html><html><body>shared</body></html>', sharedPdf, {
      workspaceRoot: sandbox,
      maxPages: Number.NaN,
      strictPages: true,
    });
  } catch (err) {
    sharedRejection = err;
  } finally {
    if (savedShared === undefined) delete process.env.CAREER_OPS_PDF_SHARED;
    else process.env.CAREER_OPS_PDF_SHARED = savedShared;
    if (savedSocket === undefined) delete process.env.CAREER_OPS_PDF_SOCKET;
    else process.env.CAREER_OPS_PDF_SOCKET = savedSocket;
    await server.close();
    rmSync(socketDir, { recursive: true, force: true });
  }
  if (
    sharedRejection?.message === 'Invalid page budget "NaN". Use a positive integer.' &&
    !painted &&
    readFileSync(sharedPdf, 'latin1') === 'PREVIOUS GOOD PDF'
  ) {
    pass('renderHtmlToPdf rejects maxPages NaN before asking the shared painter, leaving the existing PDF in place');
  } else {
    fail(`renderHtmlToPdf sent maxPages NaN to the shared painter: ${sharedRejection?.message ?? 'no error'}; painted=${painted}`);
  }

  // #6377: the painter's own console output goes nowhere, so a warn-only
  // overflow it kept as a draft must come back through the socket as
  // draftPath, and the client must repeat the warning and the draft line
  // instead of logging a PDF generated at the output path.
  const draftSocketDir = mkdtempSync(join(tmpdir(), 'co-pb-draft-'));
  const draftSocketPath = process.platform === 'win32'
    ? `\\\\.\\pipe\\career-ops-page-budget-draft-${process.pid}`
    : join(draftSocketDir, 'pdf.sock');
  const sharedDraftPdf = join(sandbox, 'shared-overflow.pdf');
  const sharedDraft = join(sandbox, 'shared-overflow.overflow.pdf');
  const draftServer = await startPdfServer({
    socketPath: draftSocketPath,
    launchBrowser: async () => ({ async close() {} }),
    render: async (_browser, _html, outputPath) => {
      const draftPath = outputPath.replace(/\.pdf$/, '.overflow.pdf');
      writeFileSync(draftPath, 'OVERFLOW DRAFT', 'latin1');
      return { outputPath, draftPath, pageCount: 2, size: 14 };
    },
  });
  const clientLines = [];
  const savedLog = console.log;
  const savedWarn = console.warn;
  let sharedDraftResult = null;
  let sharedDraftError = null;
  try {
    process.env.CAREER_OPS_PDF_SHARED = '1';
    process.env.CAREER_OPS_PDF_SOCKET = draftSocketPath;
    console.log = (...args) => clientLines.push(args.join(' '));
    console.warn = (...args) => clientLines.push(args.join(' '));
    sharedDraftResult = await renderHtmlToPdf('<!doctype html><html><body>shared</body></html>', sharedDraftPdf, {
      workspaceRoot: sandbox,
      maxPages: 1,
    });
  } catch (err) {
    sharedDraftError = err;
  } finally {
    console.log = savedLog;
    console.warn = savedWarn;
    if (savedShared === undefined) delete process.env.CAREER_OPS_PDF_SHARED;
    else process.env.CAREER_OPS_PDF_SHARED = savedShared;
    if (savedSocket === undefined) delete process.env.CAREER_OPS_PDF_SOCKET;
    else process.env.CAREER_OPS_PDF_SOCKET = savedSocket;
    await draftServer.close();
    rmSync(draftSocketDir, { recursive: true, force: true });
  }
  const clientOutput = clientLines.join('\n');
  if (
    !sharedDraftError &&
    sharedDraftResult?.draftPath === sharedDraft &&
    sharedDraftResult?.pageCount === 2 &&
    !existsSync(sharedDraftPdf) &&
    clientOutput.includes('CV is 2 pages') &&
    clientOutput.includes(`⚠️  Overflow draft: ${sharedDraft}`) &&
    !clientOutput.includes('✅ PDF generated')
  ) {
    pass('a warn-only overflow kept as a draft by the shared painter comes back as draftPath and is not logged as generated');
  } else {
    fail(`the shared painter's overflow draft was lost on the way back: ${sharedDraftError?.message ?? JSON.stringify(sharedDraftResult)}\n${clientOutput}`);
  }
  // --- Optional sections that arrived as a bare header (#3986) -------------
  // The builders strip these from the payload before filling a template, but
  // neither builder runs on the web pdf path: the agent emits finished HTML,
  // which reaches this script with the empty wrappers intact. Assert on the
  // document the renderer actually received, so removing the call in
  // generate-pdf.mjs fails here and not only in the unit suite for the module.
  const bareHeaderInput = join(sandbox, 'bare-header-sections.html');
  writeFileSync(bareHeaderInput, `<!doctype html>
<html>
  <body>
    <!-- WORK EXPERIENCE -->
    <div class="section">
      <div class="section-title">Work Experience</div>
      <div class="job">Staff Engineer, Acme</div>
    </div>

    <!-- PROJECTS -->
    <div class="section">
      <div class="section-title">Projects</div>
    </div>

    <!-- EDUCATION -->
    <div class="section">
      <div class="section-title">Education</div>
      <div class="edu">BSc, 2015</div>
    </div>

    <!-- END -->
  </body>
</html>
`, 'utf-8');
  const bareHeaderPdf = join(sandbox, 'bare-header-sections.pdf');
  const bareHeaderRun = runPdf([bareHeaderInput, bareHeaderPdf]);
  const renderedHtml = existsSync(join(sandbox, '.rendered.html'))
    ? readFileSync(join(sandbox, '.rendered.html'), 'utf-8')
    : '';
  if (
    bareHeaderRun.status === 0 &&
    renderedHtml !== '' &&
    !renderedHtml.includes('<!-- PROJECTS -->') &&
    renderedHtml.includes('<!-- WORK EXPERIENCE -->') &&
    renderedHtml.includes('Staff Engineer, Acme') &&
    renderedHtml.includes('<!-- EDUCATION -->') &&
    renderedHtml.includes('BSc, 2015')
  ) {
    pass('generate-pdf drops a section that arrived as a bare header and keeps the populated ones');
  } else {
    fail(`generate-pdf did not strip the empty Projects section from the rendered document: ${bareHeaderRun.output.trim()}`);
  }
} finally {
  rmSync(sandbox, { recursive: true, force: true });
  rmSync(externalOutput, { recursive: true, force: true });
  rmSync(externalInputRoot, { recursive: true, force: true });
}
