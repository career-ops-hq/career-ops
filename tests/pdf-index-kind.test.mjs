// tests/pdf-index-kind.test.mjs — a report's CV and its cover letter are two
// artifacts, and generating one must never delete the other (#3887).
//
// data/pdf-index.tsv held one row per report number, and both documents are
// rendered through renderHtmlToPdf() and indexed under the same --report. The
// second render therefore evicted the first, so the apply flow uploaded a cover
// letter to an employer as the tailored CV. The manifest could not say what a
// row was, so the eviction had nothing but the report number to key on. The
// kind column is that key; these cases pin both halves of it.
import { existsSync, mkdtempSync, readFileSync, realpathSync, statSync, utimesSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { pass, fail, warn, ROOT, rmSync } from './helpers.mjs';
import {
  applyManifestRow,
  resolveArtifactKind,
  renderHtmlToPdf,
  ARTIFACT_KINDS,
} from '../generate-pdf.mjs';
import { parsePdfIndex } from '../find.mjs';

console.log('\nPDF manifest keys on report number and artifact kind (#3887)');

const HEADER = '# report\tpdf\thtml\tformat\tdate\tkind — written by generate-pdf.mjs, do not edit';
const cvRow = '7\toutput/cv-acme-2026-09-05.pdf\t\tletter\t2026-09-05\tcv';
const coverRow = '7\toutput/cover-acme-2026-09-05.pdf\t\tletter\t2026-09-05\tcover';

const row = (over = {}) => ({
  reportNum: '7', pdf: 'output/x.pdf', html: '', format: 'letter', date: '2026-09-06', ...over,
});
const paths = (lines) => lines.map((l) => l.split('\t')[1]);
const kinds = (lines) => lines.map((l) => l.split('\t')[5]);

// The bug, in both orders. Neither order was safe before: cover-after-CV served
// the cover as the CV, CV-after-cover left the cover unresolvable.
{
  const out = applyManifestRow([HEADER, cvRow], row({ pdf: 'output/cover-acme-2026-09-05.pdf', kind: 'cover' }));
  const p = paths(out);
  p.includes('output/cv-acme-2026-09-05.pdf') && p.includes('output/cover-acme-2026-09-05.pdf') && p.length === 2
    ? pass('a cover letter for report 7 leaves report 7 CV row in place')
    : fail(`a cover evicted the CV row: ${JSON.stringify(p)}`);
}
{
  const out = applyManifestRow([HEADER, coverRow], row({ pdf: 'output/cv-acme-2026-09-05.pdf', kind: 'cv' }));
  const p = paths(out);
  p.includes('output/cv-acme-2026-09-05.pdf') && p.includes('output/cover-acme-2026-09-05.pdf') && p.length === 2
    ? pass('a CV for report 7 leaves report 7 cover-letter row in place')
    : fail(`a CV evicted the cover row: ${JSON.stringify(p)}`);
}

// Superseding still works, which is the behaviour the eviction existed for.
{
  const out = applyManifestRow([HEADER, cvRow, coverRow], row({ pdf: 'output/cv-acme-2026-09-06.pdf', kind: 'cv' }));
  const p = paths(out);
  p.length === 2 && p.includes('output/cover-acme-2026-09-05.pdf') && p.includes('output/cv-acme-2026-09-06.pdf')
    ? pass('a regenerated CV supersedes only the CV row')
    : fail(`regenerated CV did not supersede cleanly: ${JSON.stringify(p)}`);
}
{
  const out = applyManifestRow([HEADER, cvRow, coverRow], row({ pdf: 'output/cover-acme-2026-09-06.pdf', kind: 'cover' }));
  const p = paths(out);
  p.length === 2 && p.includes('output/cv-acme-2026-09-05.pdf') && p.includes('output/cover-acme-2026-09-06.pdf')
    ? pass('a regenerated cover letter supersedes only the cover row')
    : fail(`regenerated cover did not supersede cleanly: ${JSON.stringify(p)}`);
}

// A manifest written by an older version has five columns and no kind. It keeps
// today's meaning for CV lookups, so existing manifests are not invalidated.
{
  const legacy = '7\toutput/cv-old-2026-09-01.pdf\t\tletter\t2026-09-01';
  const out = applyManifestRow([HEADER, legacy], row({ pdf: 'output/cv-new-2026-09-06.pdf', kind: 'cv' }));
  paths(out).length === 1 && paths(out)[0] === 'output/cv-new-2026-09-06.pdf'
    ? pass('an incoming CV claims a legacy kind-less row rather than duplicating it')
    : fail(`legacy row was not claimed by the CV: ${JSON.stringify(paths(out))}`);
}
{
  const legacy = '7\toutput/cv-old-2026-09-01.pdf\t\tletter\t2026-09-01';
  const out = applyManifestRow([HEADER, legacy], row({ pdf: 'output/cover-acme-2026-09-06.pdf', kind: 'cover' }));
  paths(out).length === 2 && paths(out).includes('output/cv-old-2026-09-01.pdf')
    ? pass('an incoming cover letter leaves a legacy kind-less row alone')
    : fail(`cover guessed at an unmarked row: ${JSON.stringify(paths(out))}`);
}

// "007" and "7" are the same report: zero-padded report-link form vs unpadded
// tracker-# form. The kind key must not reintroduce a padding split.
{
  const padded = '007\toutput/cv-acme-2026-09-05.pdf\t\tletter\t2026-09-05\tcv';
  const out = applyManifestRow([HEADER, padded], row({ pdf: 'output/cv-acme-2026-09-06.pdf', kind: 'cv' }));
  paths(out).length === 1
    ? pass('a padded report number still supersedes its unpadded twin within a kind')
    : fail(`padding split the key: ${JSON.stringify(paths(out))}`);
}

// One row per PDF path, whatever kind claims it.
{
  const out = applyManifestRow([HEADER, cvRow], row({ pdf: 'output/cv-acme-2026-09-05.pdf', kind: 'cv' }));
  paths(out).length === 1
    ? pass('re-rendering the same PDF path does not duplicate its row')
    : fail(`duplicate path rows: ${JSON.stringify(paths(out))}`);
}

// The column is appended last so the five existing columns keep their index:
// find.mjs, outcome.mjs and the web reader all parse this file positionally.
{
  const out = applyManifestRow([HEADER], row({ pdf: 'output/cover-acme-2026-09-06.pdf', kind: 'cover' }));
  const f = out[0].split('\t');
  f.length === 6 && f[0] === '7' && f[1] === 'output/cover-acme-2026-09-06.pdf' && f[3] === 'letter' && f[5] === 'cover'
    ? pass('kind is the sixth column, leaving the first five in place')
    : fail(`column layout changed: ${JSON.stringify(f)}`);
}
{
  const out = applyManifestRow([HEADER], row({ pdf: 'output/whatever.pdf' }));
  kinds(out)[0] === 'cv'
    ? pass('a row written with no kind is recorded as a CV, not left blank')
    : fail(`undeclared kind was written as ${JSON.stringify(kinds(out)[0])}`);
}

// Renders of one document can finish in another order than they started. The
// later start keeps the report's row, whichever finishes last.
{
  const now = Date.now();
  const other = 'output/cv-acme-2026-09-05.pdf';
  const mine = 'output/cv-acme-2026-09-06.pdf';
  const cases = [
    ['a render that started later keeps the row', cvRow + '\t' + (now - 1000), now - 5000, [other]],
    ['a render that started later takes the row', cvRow + '\t' + (now - 5000), now - 1000, [mine]],
    ['a row with no start time is superseded', cvRow, now - 1000, [mine]],
    ['a start time in the future does not hold the row', cvRow + '\t' + (now + 3_600_000), now - 1000, [mine]],
    ['a later cover letter does not hold the CV row', coverRow + '\t' + (now - 1000), now - 5000, ['output/cover-acme-2026-09-05.pdf', mine]],
    ['a newer source keeps the row when its render started first', cvRow + '\t' + (now - 5000) + '\t' + (now - 1000), now - 1000, [other], now - 5000],
    ['an older source does not keep the row', cvRow + '\t' + (now - 1000) + '\t' + (now - 5000), now - 5000, [mine], now - 1000],
  ];
  for (const [label, existing, startedAt, expected, sourceMtime] of cases) {
    const p = paths(applyManifestRow([HEADER, existing], row({ pdf: mine, kind: 'cv', startedAt, sourceMtime })));
    JSON.stringify(p) === JSON.stringify(expected) ? pass(label) : fail(`${label}: ${JSON.stringify(p)}`);
  }

  // Producer-to-consumer: keepTailoredHtml must preserve the original input's
  // mtime so a Studio save of older CV A cannot beat newer CV B in either
  // completion order, while a current-CV save (equal source mtime, later start)
  // still replaces its own row.
  // web/ is not shipped to core-only installs (#3269), so load it dynamically
  // behind an existence check on web/src (same pattern as profile-keywords-parity).
  const WEB_PDF_RENDER = join(ROOT, 'web', 'src', 'lib', 'pdf-render.mjs');
  if (!existsSync(join(ROOT, 'web', 'src'))) {
    warn('web/ not present in this checkout — skipping keepTailoredHtml mtime check');
  } else if (!existsSync(WEB_PDF_RENDER)) {
    fail('web/ exists but web/src/lib/pdf-render.mjs is missing — keepTailoredHtml mtime check cannot run (moved?)');
  } else {
    const { keepTailoredHtml } = await import(pathToFileURL(WEB_PDF_RENDER).href);
    const dir = mkdtempSync(join(tmpdir(), 'keep-html-order-'));
    try {
      const htmlA = join(dir, 'scratch-a.html');
      const publishedA = join(dir, 'cv-a.pdf');
      const htmlB = join(dir, 'cv-b.html');
      const mtimeA = new Date(now - 20_000);
      const mtimeB = new Date(now - 10_000);
      writeFileSync(htmlA, '<html>A</html>');
      utimesSync(htmlA, mtimeA, mtimeA);
      writeFileSync(htmlB, '<html>B</html>');
      utimesSync(htmlB, mtimeB, mtimeB);
      const warnings = [];
      keepTailoredHtml({ html: htmlA, finalPdf: publishedA }, warnings);
      const keptMtimeA = statSync(join(dir, 'cv-a.html')).mtimeMs;
      const inputMtimeB = statSync(htmlB).mtimeMs;
      const pdfAEdited = 'output/cv-a-edited.pdf';
      const pdfB = 'output/cv-b.pdf';

      // Order 1: newer CV B finishes first, then Studio save of older CV A finishes.
      const afterB = applyManifestRow([HEADER], row({ pdf: pdfB, kind: 'cv', startedAt: now - 5_000, sourceMtime: inputMtimeB }));
      const order1 = paths(applyManifestRow(afterB, row({ pdf: pdfAEdited, kind: 'cv', startedAt: now - 1_000, sourceMtime: keptMtimeA })));
      JSON.stringify(order1) === JSON.stringify([pdfB])
        ? pass('keepTailoredHtml preserves mtime so older save loses when newer B finishes first')
        : fail(`older save beat newer B (B first): ${JSON.stringify(order1)}`);

      // Order 2: Studio save of older CV A finishes first, then newer CV B finishes.
      const afterA = applyManifestRow([HEADER], row({ pdf: pdfAEdited, kind: 'cv', startedAt: now - 1_000, sourceMtime: keptMtimeA }));
      const order2 = paths(applyManifestRow(afterA, row({ pdf: pdfB, kind: 'cv', startedAt: now - 5_000, sourceMtime: inputMtimeB })));
      JSON.stringify(order2) === JSON.stringify([pdfB])
        ? pass('keepTailoredHtml preserves mtime so newer B wins when older save finishes first')
        : fail(`older save beat newer B (A first): ${JSON.stringify(order2)}`);

      // Current-CV save: equal source mtime, later start replaces its own row.
      const afterOrigA = applyManifestRow([HEADER], row({ pdf: 'output/cv-a.pdf', kind: 'cv', startedAt: now - 5_000, sourceMtime: mtimeA.getTime() }));
      const currentSave = paths(applyManifestRow(afterOrigA, row({ pdf: pdfAEdited, kind: 'cv', startedAt: now - 1_000, sourceMtime: keptMtimeA })));
      JSON.stringify(currentSave) === JSON.stringify([pdfAEdited])
        ? pass('keepTailoredHtml preserves mtime so a current-CV save replaces its row')
        : fail(`current-CV save did not replace its row: ${JSON.stringify(currentSave)}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}

// resolveArtifactKind: a caller that forgets to declare a cover is the normal
// case, so the default is derived from the name rather than assumed to be cv.
const kindCases = [
  ['cover', 'output/cv-acme.pdf', 'cover', 'declared', 'an explicit kind overrides the filename'],
  [undefined, 'output/cover-acme-2026-09-05.pdf', 'cover', 'name', 'a cover- prefix reads as a cover letter'],
  [undefined, 'output/acme-vp-marketing-cover.pdf', 'cover', 'name', 'a -cover suffix reads as a cover letter'],
  [undefined, 'output/cv-acme-2026-09-05.pdf', 'cv', 'name', 'a cv- prefix reads as a CV'],
  [undefined, 'output/cv-covered-bridge-group.pdf', 'cv', 'name', 'a cv- prefix wins over a company named "Covered..."'],
  [undefined, 'output/discover-weekly-brief.pdf', 'cv', 'default', 'an unanchored "cover" inside a name is not a cover letter'],
  [undefined, 'output/031-acme-cover-dana-quinn-2026-11-09.pdf', 'cover', 'name', 'a standard cover name reads as a cover letter (#6667)'],
  [undefined, 'output/031-acme-cv-dana-quinn-2026-11-09.pdf', 'cv', 'name', 'a standard cv name reads as a CV (#6667)'],
  [undefined, 'output/031-acme-cover-dana-quinn-2026-11-09.overflow.pdf', 'cover', 'name', 'an overflow draft keeps the standard kind'],
  [undefined, 'output/031-acme-cover-cv-dana-quinn-2026-11-09.pdf', 'cv', 'default', 'adjacent kind tokens are ambiguous, not read as one (#6667)'],
  [undefined, 'output/031-cover-genius-cover-dana-quinn-2026-11-09.pdf', 'cover', 'name', 'a company that starts with a kind word has one kind (#6667)'],
  [undefined, 'output/031-acme-cover-jane-cover-2026-11-09.pdf', 'cover', 'name', 'a candidate that ends with a kind word has one kind (#6667)'],
  [undefined, 'output/acme.pdf', 'cv', 'default', 'a name that signals nothing falls back to CV'],
];
for (const [explicit, path, wantKind, wantSource, label] of kindCases) {
  const got = resolveArtifactKind(explicit, path);
  got.kind === wantKind && got.source === wantSource
    ? pass(`resolveArtifactKind: ${label}`)
    : fail(`resolveArtifactKind(${JSON.stringify(explicit)}, ${JSON.stringify(path)}) = ${JSON.stringify(got)}, wanted ${wantKind}/${wantSource}`);
}
{
  const got = resolveArtifactKind('resume', 'output/cv-acme.pdf');
  got.kind === null
    ? pass('resolveArtifactKind returns null for an unrecognized declared kind so the caller can reject it')
    : fail(`unrecognized kind silently resolved to ${JSON.stringify(got)}`);
}
{
  ARTIFACT_KINDS.includes('cv') && ARTIFACT_KINDS.includes('cover') && ARTIFACT_KINDS.length === 2
    ? pass('ARTIFACT_KINDS names exactly the kinds the manifest keys on')
    : fail(`ARTIFACT_KINDS = ${JSON.stringify(ARTIFACT_KINDS)}`);
}

// ...and the render path has to act on that null. The --kind flag and the batch
// manifest both validate before rendering, which leaves the exported
// renderHtmlToPdf() as the one way an unrecognized kind reaches the manifest: it
// resolved to null, applyManifestRow() read null as 'cv', and the render
// silently evicted the report's real CV row. Rejecting it here also keeps the
// PDF from being written at all, so a mislabelled artifact never reaches apply.
{
  const sandbox = realpathSync(mkdtempSync(join(tmpdir(), 'career-ops-kind-guard-')));
  const manifestPath = join(sandbox, 'pdf-index.tsv');
  const before = `${HEADER}\n${cvRow}\n`;
  writeFileSync(manifestPath, before, 'utf-8');

  const previousIndex = process.env.CAREER_OPS_PDF_INDEX;
  process.env.CAREER_OPS_PDF_INDEX = manifestPath;

  let rendered = false;
  const launchBrowser = async () => {
    return {
      async newPage() {
        rendered = true;
        return {
          async goto() {},
          async evaluate() {},
          async pdf() {
            return Buffer.from(
              '%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n'
              + '2 0 obj\n<< /Type /Pages /Count 1 >>\nendobj\n%%EOF',
            );
          },
        };
      },
      async close() {},
    };
  };

  const outputPath = join(sandbox, 'resume-acme.pdf');
  let thrown = null;
  try {
    await renderHtmlToPdf('<!doctype html><html><body>x</body></html>', outputPath, {
      reportNum: '7',
      kind: 'resume',
      workspaceRoot: sandbox,
      styleTokens: {},
      launchBrowser,
    });
  } catch (err) {
    thrown = err;
  } finally {
    if (previousIndex === undefined) delete process.env.CAREER_OPS_PDF_INDEX;
    else process.env.CAREER_OPS_PDF_INDEX = previousIndex;
  }

  const after = readFileSync(manifestPath, 'utf-8');
  thrown && /resume/.test(thrown.message) && /cv/.test(thrown.message) && /cover/.test(thrown.message)
    ? pass('renderHtmlToPdf rejects an unrecognized kind instead of filing it as a CV')
    : fail(`unrecognized kind was not rejected: ${thrown ? thrown.message : 'no error thrown'}`);
  !rendered && !existsSync(outputPath)
    ? pass('an unrecognized kind is rejected before the PDF is rendered')
    : fail('an unrecognized kind rendered a PDF before it was rejected');
  after === before
    ? pass("a rejected kind leaves the report's existing CV manifest row untouched")
    : fail(`a rejected kind rewrote the manifest: ${JSON.stringify(after)}`);

  rmSync(sandbox, { recursive: true, force: true });
}


// The READER half of the same contract. Everything above pins what the manifest
// writer records; this pins what the map built from it hands back.
//
// parsePdfIndex returns one path per report, assigned inside the loop, so it is
// last-row-wins. Once a report legitimately carries two rows, a cover letter
// generated after its CV takes the slot. The map is not local to one caller:
// find.mjs prints it as the row's PDF, merge-tracker.mjs sets the tracker's PDF
// flag from it, and outcome.mjs archives from it — so the cover-letter-as-CV
// upload this file exists to prevent comes back through the reader.
{
  const kindIndex = parsePdfIndex(
    `${HEADER}\n`
    + '030\toutput/cv-acme.pdf\toutput/cv-acme.html\tats\t2026-06-01\tcv\n'
    + '030\toutput/cover-acme.pdf\toutput/cover-acme.html\tats\t2026-06-02\tcover\n'
    + '031\toutput/cover-globex.pdf\toutput/cover-globex.html\tats\t2026-06-03\tcover\n'
    + '032\toutput/cv-initech.pdf\toutput/cv-initech.html\tats\t2026-06-04\n',
  );

  kindIndex.get('30') === 'output/cv-acme.pdf'
    ? pass('parsePdfIndex keeps the CV row when a cover row for the same report is written later')
    : fail(`parsePdfIndex gave ${kindIndex.get('30')} for a report whose cover was written after its CV`);

  !kindIndex.has('31')
    ? pass('parsePdfIndex omits a report that has only a cover letter and no CV')
    : fail(`parsePdfIndex surfaced a cover-only report as a CV: ${kindIndex.get('31')}`);

  // Control: without it, both cases above also pass on a parser that drops every
  // row, and a legacy manifest written before the kind column would go dark.
  kindIndex.get('32') === 'output/cv-initech.pdf'
    ? pass('parsePdfIndex treats a legacy row with no kind column as a CV (control)')
    : fail(`parsePdfIndex dropped a legacy kind-less pdf-index row: ${kindIndex.get('32')}`);
}

// The inline standard-name reader in resolveArtifactKind must agree with the
// shared builder for every name it can produce (#6667).
{
  const { buildOutputName } = await import('../lib/output-names.mjs');
  const bad = [];
  let built = 0;
  for (const kind of ['cv', 'cover']) {
    for (const company of ['acme', 'northwind-labs', 'the-cvx-centre', 'cover-genius', 'cv-tools']) {
      for (const candidate of ['dana-quinn', 'robin-jones', 'jane-cover']) {
        for (const variant of [undefined, 'ats']) {
          // A valid builder input must build: a throw is a failure, not a skip.
          const name = buildOutputName({ report: 31, company, kind, candidate, date: '2026-11-09', variant, ext: 'pdf' });
          built += 1;
          const got = resolveArtifactKind(undefined, `output/${name}`).kind;
          if (got !== kind) bad.push(`${name} -> ${got}`);
        }
      }
    }
  }
  bad.length === 0 && built === 60
    ? pass('resolveArtifactKind agrees with buildOutputName for standard names')
    : fail(`resolveArtifactKind disagrees with buildOutputName: ${bad.join('; ')}`);
}
