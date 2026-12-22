/**
 * apply-cv-resolver.test.mjs — regression tests for resolveTailoredCv()
 * (web/src/lib/apply/cv.ts), the resolver behind the apply flow's tailored-CV
 * upload.
 *
 * Before PR #2156's CodeRabbit fixups, this resolver had a loose "first
 * token" fallback that let a multi-word company match a cv-*.pdf that was
 * never tailored for it, and it hand-rolled its own copy of the matching
 * regex that could drift from the twin resolver in
 * web/src/app/api/cv-pdf/route.ts. Both now import the SAME contract from
 * web/src/lib/apply/cv-match.mjs — see that file's header comment.
 *
 * Lives under web/tests/ so the web CI collects it and the core runner never
 * has to know it exists — no test-all.mjs hook, no update-system.mjs
 * registration, and no core-only-install skip guard, because web/ is always
 * present when this suite runs.
 *
 * resolveTailoredCv() is TypeScript that reaches web/src/lib/career-ops via
 * the `@/` path alias (Next's tsconfig paths). Node 22 type-strips .ts on
 * import, but it does NOT understand that alias — `npm test` here is plain
 * `node --test`, with no webpack/SWC in the loop. The tiny inline loader
 * below teaches node:module's resolution hook to resolve `@/*` to web/src/*
 * (with extension probing) for the lifetime of this process. Test-only, no
 * build step, no effect on the real Next build.
 *
 * Run (from web/, as `npm test` does):  node --test tests/lib/apply-cv-resolver.test.mjs
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, utimesSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { register } from 'node:module';

const WEB_SRC = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'src');
const ALIAS_EXTS = ['.ts', '.tsx', '.mjs', '.js', '.mts'];
const loaderSrc = [
  "import { existsSync } from 'node:fs';",
  "import path from 'node:path';",
  "import { pathToFileURL } from 'node:url';",
  `const WEB_SRC = ${JSON.stringify(WEB_SRC)};`,
  `const EXTS = ${JSON.stringify(ALIAS_EXTS)};`,
  'function resolveWithExt(base) {',
  '  for (const ext of EXTS) { if (existsSync(base + ext)) return base + ext; }',
  '  if (existsSync(base)) return base;',
  '  return null;',
  '}',
  'export async function resolve(specifier, context, nextResolve) {',
  "  if (specifier.startsWith('@/')) {",
  '    const rel = specifier.slice(2);',
  '    const base = path.join(WEB_SRC, rel);',
  '    const resolved = resolveWithExt(base);',
  '    if (resolved) return { url: pathToFileURL(resolved).href, shortCircuit: true };',
  '  }',
  '  return nextResolve(specifier, context);',
  '}',
].join('\n');
register('data:text/javascript,' + encodeURIComponent(loaderSrc), pathToFileURL(WEB_SRC + '/'));

const { resolveTailoredCv } = await import('../../src/lib/apply/cv.ts');
const { locateTailoredPdf } = await import('../../src/lib/cv-pdf-file.ts');
const { sortNewestFirst } = await import('../../src/lib/apply/cv-match.mjs');
const { TAILORED_CV_MISSING } = await import('../../src/lib/tailored-cv-ready.mjs');
const { findReportFile } = await import('../../src/lib/career-ops.ts');
const { resolvePdfPaths } = await import('../../src/lib/pdf-paths.mjs');

// Provision a throwaway career-ops root with an output/ dir, redirected via
// the same CAREER_OPS_ROOT override career-ops.ts's careerOpsRoot() reads
// (see web/src/lib/career-ops.ts) — no monkeypatching fs needed.
async function withFixture(files, fn) {
  const root = mkdtempSync(join(tmpdir(), 'cv-resolver-'));
  const outputDir = join(root, 'output');
  mkdirSync(outputDir, { recursive: true });
  for (const [name, mtimeOffsetMs] of files) {
    const p = join(outputDir, name);
    writeFileSync(p, 'stub-pdf-bytes');
    if (mtimeOffsetMs !== undefined) {
      const t = new Date(Date.now() + mtimeOffsetMs);
      utimesSync(p, t, t);
    }
  }
  const prev = process.env.CAREER_OPS_ROOT;
  const prevCode = process.env.CAREER_OPS_CODE_ROOT;
  process.env.CAREER_OPS_ROOT = root;
  // The stub tracker-utils.mjs below stands in for the code checkout, where
  // pdf-index.ts loads it from; the temp dir is both roots here.
  process.env.CAREER_OPS_CODE_ROOT = root;
  try {
    return await fn(outputDir);
  } finally {
    if (prev === undefined) delete process.env.CAREER_OPS_ROOT;
    else process.env.CAREER_OPS_ROOT = prev;
    if (prevCode === undefined) delete process.env.CAREER_OPS_CODE_ROOT;
    else process.env.CAREER_OPS_CODE_ROOT = prevCode;
    rmSync(root, { recursive: true, force: true });
  }
}

test('resolveTailoredCv: a multi-word company does NOT match a file whose first token happens to be a DIFFERENT, unrelated company (no loose first-token fallback)', async () => {
  await withFixture([['cv-jane-doe-meta-recruiter-2026-01-01.pdf']], async () => {
    // "Meta Platforms" -> slug "meta-platforms". The fixture file was
    // tailored for a company slugged plainly "meta" — a real "first
    // token" fallback would wrongly attach it to a "Meta Platforms"
    // application.
    const result = await resolveTailoredCv('Meta Platforms');
    assert.equal(result, null);
  });
});

test('generated CV uses the linked report identity when its application number differs', async () => {
  await withFixture([], async (outputDir) => {
    const root = dirname(outputDir);
    mkdirSync(join(root, 'data'));
    mkdirSync(join(root, 'reports'));
    writeFileSync(join(root, 'reports', '018-acme-2026-07-01.md'), '# Acme engineer\n');
    writeFileSync(join(root, 'reports', '019-acme-2026-07-01.md'), '# Acme manager\n');
    writeFileSync(join(root, 'data', 'applications.md'), [
      '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
      '|---|---|---|---|---|---|---|---|---|',
      '| 309 | 2026-07-01 | Acme | Engineer | 4.5/5 | Evaluated | | [018](../reports/018-acme-2026-07-01.md) | |',
      '| 310 | 2026-07-01 | Acme | Manager | 4.5/5 | Evaluated | | [019](../reports/019-acme-2026-07-01.md) | |',
    ].join('\n'));

    const first = resolvePdfPaths('309', '2026-07-26', root, findReportFile);
    const padded = resolvePdfPaths('0309', '2026-07-26', root, findReportFile);
    const second = resolvePdfPaths('310', '2026-07-26', root, findReportFile);
    assert.equal(first.ok, true);
    assert.equal(second.ok, true);
    assert.equal(first.paths.reportNum, '018');
    assert.equal(second.paths.reportNum, '019');
    assert.deepEqual(first, padded);
    assert.notEqual(first.paths.finalPdf, second.paths.finalPdf);

    writeFileSync(first.paths.finalPdf, 'stub-pdf-bytes');
    assert.equal(await resolveTailoredCv('Acme'), first.paths.finalPdf);

    // Supply only this fixture's path endpoints. Web CI installs web dependencies
    // alone; importing the full core here would require its separate packages.
    // The application, report and manifest lookups still use the real web code.
    writeFileSync(join(root, 'tracker-utils.mjs'), [
      `export const resolveTrackerPath = () => ${JSON.stringify(join(root, 'data', 'applications.md'))};`,
      `export const resolvePdfIndexPath = () => ${JSON.stringify(join(root, 'data', 'pdf-index.tsv'))};`,
    ].join('\n'));
    writeFileSync(second.paths.finalPdf, 'second-role-pdf-bytes');
    writeFileSync(join(root, 'data', 'pdf-index.tsv'), [
      '# report\tpdf\thtml\tformat\tdate',
      `018\toutput/${basename(first.paths.finalPdf)}\t\tletter\t2026-07-26`,
      `019\toutput/${basename(second.paths.finalPdf)}\t\tletter\t2026-07-26`,
    ].join('\n'));
    assert.equal(await resolveTailoredCv(undefined, '309'), first.paths.finalPdf);
    assert.equal(await resolveTailoredCv(undefined, '310'), second.paths.finalPdf);
    assert.equal(await resolveTailoredCv(undefined, '0309'), first.paths.finalPdf);

    writeFileSync(join(root, 'data', 'applications.md'), [
      '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
      '|---|---|---|---|---|---|---|---|---|',
      '| 309 | 2026-07-01 | Acme | Engineer | 4.5/5 | Evaluated | | [report](../reports/018-acme-2026-07-01.md) | |',
      '| 310 | 2026-07-01 | Acme | Manager | 4.5/5 | Evaluated | | [report](../reports/019-acme-2026-07-01.md) | |',
    ].join('\n'));
    assert.equal(await resolveTailoredCv(undefined, '309'), first.paths.finalPdf);
    assert.equal(await resolveTailoredCv(undefined, '310'), second.paths.finalPdf);
  });
});

test('resolveTailoredCv: "Meta" does not resolve a file for "Metabase" (token-boundary match)', async () => {
  await withFixture([['cv-jane-doe-metabase-engineer-2026-01-01.pdf']], async () => {
    const result = await resolveTailoredCv('Meta');
    assert.equal(result, null);
  });
});

test('resolveTailoredCv: a real cv-<slug>-*.pdf matches its company', async () => {
  await withFixture([['cv-jane-doe-acme-engineer-2026-01-01.pdf']], async (outputDir) => {
    const result = await resolveTailoredCv('Acme');
    assert.equal(result, join(outputDir, 'cv-jane-doe-acme-engineer-2026-01-01.pdf'));
  });
});

test('locateTailoredPdf: company fallback serves the styled PDF when a newer ATS sibling exists', async () => {
  await withFixture(
    [
      ['cv-jane-doe-acme-engineer-2026-01-01.pdf', 0],
      ['cv-jane-doe-acme-engineer-ats-2026-01-01.pdf', 10000],
    ],
    async (outputDir) => {
      const result = await locateTailoredPdf({ n: '', company: 'Acme', application: '', kind: 'cv' });
      assert.equal('file' in result ? result.file : '', join(outputDir, 'cv-jane-doe-acme-engineer-2026-01-01.pdf'));
    },
  );
});

test('resolveTailoredCv: Apply uploads the styled PDF when an ATS sibling exists, even if that sibling is newer', async () => {
  await withFixture(
    [
      ['cv-jane-doe-acme-engineer-2026-01-01.pdf', 0],
      ['cv-jane-doe-acme-engineer-ats-2026-01-01.pdf', 10000],
    ],
    async (outputDir) => {
      const result = await resolveTailoredCv('Acme');
      assert.equal(result, join(outputDir, 'cv-jane-doe-acme-engineer-2026-01-01.pdf'));
    },
  );
});

test('resolveTailoredCv: a styled PDF whose company slug ends in ats still resolves', async () => {
  await withFixture([['cv-jane-doe-ats-2026-01-01.pdf']], async (outputDir) => {
    const result = await resolveTailoredCv('Ats');
    assert.equal(result, join(outputDir, 'cv-jane-doe-ats-2026-01-01.pdf'));
  });
});

test('resolveTailoredCv: a lone .ats.pdf is not uploaded as the styled CV', async () => {
  await withFixture([['cv-jane-doe-acme-engineer-2026-01-01.ats.pdf']], async () => {
    assert.equal(await resolveTailoredCv('Acme'), null);
  });
});

test('resolveTailoredCv: Apply uploads the styled PDF when a newer .ats.pdf exists', async () => {
  await withFixture(
    [
      ['cv-jane-doe-acme-engineer-2026-01-01.pdf', 0],
      ['cv-jane-doe-acme-engineer-2026-01-01.ats.pdf', 10000],
    ],
    async (outputDir) => {
      const result = await resolveTailoredCv('Acme');
      assert.equal(result, join(outputDir, 'cv-jane-doe-acme-engineer-2026-01-01.pdf'));
    },
  );
});

test('resolveTailoredCv: a company whose slug ends in ats still resolves when the other company is present', async () => {
  await withFixture(
    [
      ['cv-jane-8-acme-2026-07-26.pdf', 0],
      ['cv-jane-8-acme-ats-2026-07-26.pdf', 10000],
    ],
    async (outputDir) => {
      assert.equal(await resolveTailoredCv('Acme'), join(outputDir, 'cv-jane-8-acme-2026-07-26.pdf'));
      assert.equal(await resolveTailoredCv('Acme ATS'), join(outputDir, 'cv-jane-8-acme-ats-2026-07-26.pdf'));
    },
  );
});

test('locateTailoredPdf: a lone .ats.pdf is not served as the styled CV', async () => {
  await withFixture([['cv-jane-doe-acme-engineer-2026-01-01.ats.pdf']], async () => {
    const result = await locateTailoredPdf({ n: '', company: 'Acme', application: '', kind: 'cv' });
    assert.equal('status' in result ? result.status : 0, 404);
  });
});

test('resolveTailoredCv: an application number uploads the indexed PDF when an ATS sibling exists', async () => {
  await withFixture([], async (outputDir) => {
    const root = dirname(outputDir);
    mkdirSync(join(root, 'data'));
    mkdirSync(join(root, 'reports'));
    writeFileSync(join(root, 'reports', '018-acme-2026-07-01.md'), '# Acme engineer\n');
    writeFileSync(join(root, 'data', 'applications.md'), [
      '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
      '|---|---|---|---|---|---|---|---|---|',
      '| 309 | 2026-07-01 | Acme | Engineer | 4.5/5 | Evaluated | | [018](../reports/018-acme-2026-07-01.md) | |',
    ].join('\n'));
    writeFileSync(join(root, 'tracker-utils.mjs'), [
      `export const resolveTrackerPath = () => ${JSON.stringify(join(root, 'data', 'applications.md'))};`,
      `export const resolvePdfIndexPath = () => ${JSON.stringify(join(root, 'data', 'pdf-index.tsv'))};`,
    ].join('\n'));

    const styled = 'cv-jane-doe-018-acme-2026-07-26.pdf';
    const ats = 'cv-jane-doe-018-acme-ats-2026-07-26.pdf';
    writeFileSync(join(outputDir, styled), 'styled');
    writeFileSync(join(outputDir, ats), 'ats');
    writeFileSync(join(root, 'data', 'pdf-index.tsv'), [
      '# report\tpdf\thtml\tformat\tdate',
      `018\toutput/${styled}\t\tletter\t2026-07-26`,
    ].join('\n'));

    assert.equal(await resolveTailoredCv(undefined, '309'), join(outputDir, styled));
  });
});

test('resolveTailoredCv: newest match wins when multiple CVs exist for the same company', async () => {
  await withFixture(
    [
      ['cv-jane-doe-acme-engineer-2026-01-01.pdf', -60000],
      ['cv-jane-doe-acme-engineer-2026-02-01.pdf', 0],
    ],
    async (outputDir) => {
      const result = await resolveTailoredCv('Acme');
      assert.equal(result, join(outputDir, 'cv-jane-doe-acme-engineer-2026-02-01.pdf'));
    }
  );
});

test('resolveTailoredCv: a cover-*.pdf is never returned, even if newer than the CV', async () => {
  await withFixture(
    [
      ['cv-jane-doe-acme-engineer-2026-01-01.pdf', -60000],
      ['cover-jane-doe-acme-2026-03-01.pdf', 0],
    ],
    async (outputDir) => {
      const result = await resolveTailoredCv('Acme');
      assert.equal(result, join(outputDir, 'cv-jane-doe-acme-engineer-2026-01-01.pdf'));
    }
  );
});

test('resolveTailoredCv: an over-budget .overflow.pdf draft is never returned, even though it is newer than the CV', async () => {
  // generate-pdf.mjs keeps a render that ran over its page budget as a sibling
  // {name}.overflow.pdf (then .overflow-2.pdf, ...) and writes it AFTER the
  // deliverable, so newest-first alone would hand the apply flow the version
  // the budget rejected.
  await withFixture(
    [
      ['cv-jane-doe-acme-engineer-2026-01-01.pdf', -60000],
      ['cv-jane-doe-acme-engineer-2026-01-01.overflow.pdf', 0],
      ['cv-jane-doe-acme-engineer-2026-01-01.overflow-2.pdf', 0],
    ],
    async (outputDir) => {
      const result = await resolveTailoredCv('Acme');
      assert.equal(result, join(outputDir, 'cv-jane-doe-acme-engineer-2026-01-01.pdf'));
    }
  );
});

test('resolveTailoredCv: a company with only an over-budget draft has no tailored CV', async () => {
  await withFixture(
    [
      ['cv-jane-doe-acme-engineer-2026-01-01.overflow.pdf', 0],
    ],
    async () => {
      assert.equal(await resolveTailoredCv('Acme'), null);
    }
  );
});

test('sortNewestFirst: drops a file that vanishes between readdir and stat instead of throwing (TOCTOU)', async () => {
  await withFixture([['exists.pdf', 0]], (outputDir) => {
    const result = sortNewestFirst(outputDir, ['exists.pdf', 'vanished-before-stat.pdf']);
    assert.deepEqual(result, [basename(join(outputDir, 'exists.pdf'))]);
  });
});

test('sortNewestFirst: drops a directory entry instead of returning it (readdirSync can list a dir named cv-*.pdf; a caller\'s later readFileSync on that path would 500)', async () => {
  await withFixture([['exists.pdf', 0]], (outputDir) => {
    mkdirSync(join(outputDir, 'cv-not-a-file.pdf'));
    const result = sortNewestFirst(outputDir, ['exists.pdf', 'cv-not-a-file.pdf']);
    assert.deepEqual(result, [basename(join(outputDir, 'exists.pdf'))]);
  });
});

test('locateTailoredPdf: company fallback skips a numbered CV made for another report', async () => {
  await withFixture(
    [['080-acme-cv-jane-doe-2026-01-02.pdf', 0]],
    async (outputDir) => {
      const other = await locateTailoredPdf({ n: '81', company: 'Acme', application: '', kind: 'cv' });
      assert.ok(!('file' in other), 'report 81 must not be served report 80\'s CV');
      const own = await locateTailoredPdf({ n: '80', company: 'Acme', application: '', kind: 'cv' });
      assert.equal('file' in own ? own.file : '', join(outputDir, '080-acme-cv-jane-doe-2026-01-02.pdf'));
    },
  );
});

test('resolveTailoredCv: a pre-fold legacy slug does not claim another company\'s standard CV (Café vs CAF)', async () => {
  // CAF's file is the newest, so a legacy-slug fallback that ignored the other
  // companies would hand Café the CV tailored for CAF.
  await withFixture([
    ['031-caf-cv-dana-quinn-2026-11-09.pdf', 0],
    ['032-cafe-cv-dana-quinn-2026-11-09.pdf', -60_000],
  ], async (outputDir) => {
    const root = dirname(outputDir);
    mkdirSync(join(root, 'data'), { recursive: true });
    writeFileSync(join(root, 'data', 'applications.md'), [
      '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
      '|---|---|---|---|---|---|---|---|---|',
      '| 31 | 2026-11-09 | CAF | Analyst | 4.0/5 | Evaluated | | | |',
      '| 32 | 2026-11-09 | Café | Analyst | 4.0/5 | Evaluated | | | |',
    ].join('\n'));

    assert.equal(await resolveTailoredCv('Café'), join(outputDir, '032-cafe-cv-dana-quinn-2026-11-09.pdf'));
    assert.equal(await resolveTailoredCv('CAF'), join(outputDir, '031-caf-cv-dana-quinn-2026-11-09.pdf'));
  });
});

test('resolveTailoredCv: the folded slug wins across all candidate files, and the old slug still resolves alone', async () => {
  await withFixture([
    // The pre-fold file is the newer of the two: a per-file preference would
    // pick it and serve the older spelling of the same company's CV.
    ['007-rsted-cv-dana-quinn-2026-12-01.pdf', 0],
    ['008-orsted-cv-dana-quinn-2026-12-02.pdf', -3_600_000],
  ], async (outputDir) => {
    assert.equal(await resolveTailoredCv('Ørsted'), join(outputDir, '008-orsted-cv-dana-quinn-2026-12-02.pdf'));
  });
  // With only the pre-fold file on disk it is still found: that is the fallback
  // the review asked for.
  await withFixture([['007-rsted-cv-dana-quinn-2026-12-01.pdf', 0]], async (outputDir) => {
    assert.equal(await resolveTailoredCv('Ørsted'), join(outputDir, '007-rsted-cv-dana-quinn-2026-12-01.pdf'));
  });
});

test('resolveTailoredCv: a legacy slug only claims a report this company actually has (Zoë vs Zo)', async () => {
  // "zo" is both Zoë's pre-fold slug and Zo's own name, and Zo is not in the
  // tracker here. The report number in the filename is the tie-break: report 24
  // is not Zoë's, so 024-zo-cv-... is not served for Zoë.
  await withFixture([
    ['024-zo-cv-jane-smith-2026-11-07.pdf', 0],
    ['025-zo-cv-jane-smith-2026-11-08.pdf', -60_000],
  ], async (outputDir) => {
    const root = dirname(outputDir);
    mkdirSync(join(root, 'data'), { recursive: true });
    mkdirSync(join(root, 'reports'), { recursive: true });
    writeFileSync(join(root, 'reports', '025-zo-2026-11-08.md'), '# Zoë analyst\n');
    writeFileSync(join(root, 'data', 'applications.md'), [
      '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
      '|---|---|---|---|---|---|---|---|---|',
      '| 41 | 2026-11-08 | Zoë | Analyst | 4.0/5 | Evaluated | | [025](../reports/025-zo-2026-11-08.md) | |',
    ].join('\n'));

    assert.equal(await resolveTailoredCv('Zoë'), join(outputDir, '025-zo-cv-jane-smith-2026-11-08.pdf'));
  });
});

test('resolveTailoredCv: the folded preference runs after the styled-file filter, not before it', async () => {
  // The only folded-named CV is the ATS copy, which styledCvNames hides. Preferring
  // the folded slug first would keep just that file, drop it, and resolve nothing
  // while the usable legacy-named styled CV sits right there.
  await withFixture([
    ['cv-orsted-jane-doe.ats.pdf', 0],
    ['cv-rsted-jane-doe.pdf', -60_000],
  ], async (outputDir) => {
    assert.equal(await resolveTailoredCv('Ørsted'), join(outputDir, 'cv-rsted-jane-doe.pdf'));
  });
});

test('locateTailoredPdf: another report\'s folded file does not hide this report\'s legacy file', async () => {
  await withFixture([
    ['007-rsted-cv-jane-doe-2026-12-01.pdf', -60_000],
    ['008-orsted-cv-jane-doe-2026-12-02.pdf', 0],
  ], async (outputDir) => {
    // Report 7 has no indexed CV. The folded file belongs to report 8, so it is
    // filtered out; preferring it first would 404 while report 7's CV is on disk.
    const result = await locateTailoredPdf({ n: '7', company: 'Ørsted', application: '', kind: 'cv' });
    assert.deepEqual(result, { file: join(outputDir, '007-rsted-cv-jane-doe-2026-12-01.pdf') });
  });
});

test('resolveTailoredCv keeps case-distinct filenames until the newest-first pick', async (t) => {
  // Same date, same name but for case: only the filenames' case tells them
  // apart, so a lowercase-keyed map would silently drop one of the two.
  await withFixture([
    ['CV-acme-corp-cv-jane-doe-2026-12-02.pdf', 0],
    ['cv-acme-corp-cv-jane-doe-2026-12-02.pdf', -60_000],
  ], async (outputDir) => {
    const both = readdirSync(outputDir).filter((f) => /^cv-acme-corp-cv-jane-doe-2026-12-02\.pdf$/i.test(f));
    if (both.length < 2) {
      t.skip('this filesystem cannot hold two names differing only by case');
      return;
    }
    assert.equal(await resolveTailoredCv('Acme Corp'), join(outputDir, 'CV-acme-corp-cv-jane-doe-2026-12-02.pdf'));
  });
});

test('locateTailoredPdf: the styled-file filter runs before the folded preference', async () => {
  await withFixture([
    ['cv-orsted-jane-doe.ats.pdf', 0],
    ['cv-rsted-jane-doe.pdf', -60_000],
  ], async (outputDir) => {
    // The folded name is only the ATS copy, which styledCvNames hides. The route
    // must serve the usable legacy-named styled CV rather than 404.
    const result = await locateTailoredPdf({ n: '', company: 'Ørsted', application: '', kind: 'cv' });
    assert.deepEqual(result, { file: join(outputDir, 'cv-rsted-jane-doe.pdf') });
  });
});

test('resolveTailoredCv: a directory named like the folded slug does not hide the legacy file', async () => {
  await withFixture([['cv-caf-jane.pdf', -60_000]], async (outputDir) => {
    mkdirSync(join(outputDir, 'cv-cafe-jane.pdf'));
    // A directory is not a CV. Dropping it before the folded preference keeps
    // the real legacy-named file reachable.
    assert.equal(await resolveTailoredCv('Café'), join(outputDir, 'cv-caf-jane.pdf'));
  });
});

test('an unreadable tracker does not turn a CV that is on disk into a missing one', async () => {
  await withFixture([['cv-acme.pdf', 0]], async (outputDir) => {
    const root = dirname(outputDir);
    // data/applications.md as a DIRECTORY: readApplications throws EISDIR. The
    // company-only lookup served this PDF before the reservation rule existed,
    // and it still must: a broken tracker is not a missing CV.
    mkdirSync(join(root, 'data', 'applications.md'), { recursive: true });
    assert.equal(await resolveTailoredCv('Acme'), join(outputDir, 'cv-acme.pdf'));
    const located = await locateTailoredPdf({ n: '', company: 'Acme', application: '', kind: 'cv' });
    assert.deepEqual(located, { file: join(outputDir, 'cv-acme.pdf') });
  });
});

test('an unreadable tracker keeps another company\'s key reserved instead of dropping the check', async () => {
  // data/applications.md as a DIRECTORY: the company list cannot be read, so the
  // reservation rule cannot run. A standard name under an ambiguous legacy slug
  // is then refused rather than risk serving CAF's CV for Café. The standard
  // file is the ONLY candidate here, so this assertion fails if the reservation
  // is skipped (with a non-standard folded name in the fixture it would pass on
  // that name instead, whatever the rule did).
  await withFixture([['031-caf-cv-jane-doe-2026-11-09.pdf', 0]], async (outputDir) => {
    const root = dirname(outputDir);
    mkdirSync(join(root, 'data', 'applications.md'), { recursive: true });
    assert.equal(await resolveTailoredCv('Café'), null);
    assert.deepEqual(await locateTailoredPdf({ n: '', company: 'Café', application: '', kind: 'cv' }), {
      status: 404,
      message: TAILORED_CV_MISSING,
    });

    // A non-standard name, whose layout predates the standard one, still
    // resolves: the reservation only governs the standard layout.
    writeFileSync(join(outputDir, 'cv-cafe-jane-doe.pdf'), 'stub-pdf-bytes');
    assert.equal(await resolveTailoredCv('Café'), join(outputDir, 'cv-cafe-jane-doe.pdf'));
  });
});
