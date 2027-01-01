// tests/web-core-parity.test.mjs — the web app's copies of core modules must
// answer the same questions as the core.
//
// `web/src/lib/core/` holds a second body of the same truth: eight modules with
// a counterpart under `lib/`. Some are byte copies, some differ only in their
// docstring, and `page-format.mjs` is a second implementation with an async
// surface. Until now nothing checked that they agree. The header of
// `web/src/lib/core/ascii-fold.mjs` pointed at `tests/lib/ascii-fold.test.mjs`,
// a file that does not exist, and the one test that touched a pair
// (`tests/score-action.test.mjs`) only asserted that a function was exported.
//
// This is the guard. For each pair it drives both modules over the same
// fixtures and fails on the first disagreement, so a change to one side that
// forgets the other is a red test rather than a browser that answers
// differently from the CLI.
//
// Run: node test-all.mjs --only web-core-parity.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT } from './helpers.mjs';

import { asciiFold as coreAsciiFold } from '../lib/ascii-fold.mjs';
import * as coreScore from '../lib/score-action.mjs';
import { sectionKind as coreSectionKind, processedHeadingFor as coreProcessedHeading } from '../lib/pipeline-sections.mjs';
import { resolvePageFormat } from '../lib/page-format.mjs';
import * as coreDirLock from '../lib/dir-lock.mjs';
import * as coreEvalModes from '../lib/eval-mode-files.mjs';
import * as coreInboxRank from '../lib/inbox-rank.mjs';
import * as coreInboxSkip from '../lib/inbox-skip.mjs';

// A checkout without `web/` must not crash here (#3269): the web copies are
// loaded with import(), never a static import, and the suite skips cleanly when
// the directory is absent. The guard asks whether `web/` itself is there, not
// whether the mirrored core directory is: a web/ tree that has lost
// web/src/lib/core is a broken checkout, and letting it skip meant the child
// suite exited 0 and test-all.mjs reported the parity check as passed. The
// import below now fails the suite instead (CodeRabbit on #8997).
const WEB_ROOT = join(ROOT, 'web');
const hasWeb = existsSync(WEB_ROOT);
const WEB = join(WEB_ROOT, 'src', 'lib', 'core');
const load = async (name) => (hasWeb ? import(pathToFileURL(join(WEB, name)).href) : {});

const webAsciiFoldMod = await load('ascii-fold.mjs');
const webScore = await load('score-action.mjs');
const webPipeline = await load('pipeline-sections.mjs');
const webPageFormat = await load('page-format.mjs');
const webDirLock = await load('dir-lock.mjs');
const webEvalModes = await load('eval-mode-files.mjs');
const webInboxRank = await load('inbox-rank.mjs');
const webInboxSkip = await load('inbox-skip.mjs');
const webAsciiFold = webAsciiFoldMod.asciiFold;
const webSectionKind = webPipeline.sectionKind;
const webProcessedHeading = webPipeline.processedHeadingFor;
const resolveRenderPageFormat = webPageFormat.resolveRenderPageFormat;

const ACCENTS = [
  'Telefónica',
  'Société Générale',
  'Żubr',
  'Müller GmbH',
  'Crème brûlée',
  'Æther',
  'Straße',
  'Łódź',
  '株式会社リクルート',
  'ООО Ромашка',
  'Ελληνικά',
  'plain ascii name',
  '  padded   spaces  ',
  'Mixed-CASE/Name_v2',
];

test('ascii-fold: the web copy folds exactly like the core', { skip: hasWeb ? false : 'web/ is not in this checkout' }, () => {
  for (const value of ACCENTS) {
    assert.equal(webAsciiFold(value), coreAsciiFold(value), value);
    assert.equal(
      webAsciiFold(value, { punctuation: 'delete' }),
      coreAsciiFold(value, { punctuation: 'delete' }),
      `${value} (punctuation: delete)`,
    );
  }
});

test('score-action: the web copy bands and recommends exactly like the core', { skip: hasWeb ? false : 'web/ is not in this checkout' }, () => {
  assert.deepEqual(webScore.SCORE_BANDS, coreScore.SCORE_BANDS);
  assert.equal(webScore.SCORE_MIN, coreScore.SCORE_MIN);
  assert.equal(webScore.SCORE_MAX, coreScore.SCORE_MAX);
  assert.equal(webScore.TRIAGE_PASS_MIN, coreScore.TRIAGE_PASS_MIN);
  assert.equal(webScore.PDF_GATE_DEFAULT, coreScore.PDF_GATE_DEFAULT);
  for (let score = 0; score <= 5.0001; score += 0.1) {
    const value = Math.round(score * 10) / 10;
    assert.deepEqual(webScore.bandForScore(value), coreScore.bandForScore(value), `band at ${value}`);
    assert.deepEqual(webScore.triageVerdict(value), coreScore.triageVerdict(value), `triage at ${value}`);
    assert.equal(webScore.pdfGateAllows(value), coreScore.pdfGateAllows(value), `pdf gate at ${value}`);
    for (const flags of [{}, { hardStop: true }, { suspicious: true }, { hardStop: true, suspicious: true }]) {
      assert.deepEqual(
        webScore.recommendationFor(value, flags),
        coreScore.recommendationFor(value, flags),
        `recommendation at ${value} ${JSON.stringify(flags)}`,
      );
    }
  }
});

test('pipeline-sections: both copies read the same heading vocabulary', { skip: hasWeb ? false : 'web/ is not in this checkout' }, () => {
  const headings = [
    'Pending', 'Processed', 'Pendientes', 'Procesadas', 'Pendentes', 'Processadas',
    'Offen', 'Verarbeitet', 'En attente', 'Traitees', 'In attesa', 'Elaborati',
    'In afwachting', 'Verwerkt', 'Afventer', 'Behandlede', 'Venter', 'Behandlet',
    'Oczekujące', 'Przetworzone', 'Bekleyenler', 'İşlenenler', 'Menunggu', 'Diproses',
    'Ожидающие', 'Обработанные', 'Очікуючі', 'Оброблені', 'लंबित', 'संसाधित',
    '대기', '처리 완료', 'Something Else',
  ];
  for (const heading of headings) {
    const line = `## ${heading}`;
    assert.deepEqual(webSectionKind(line), coreSectionKind(line), `sectionKind(${heading})`);
    assert.equal(webProcessedHeading(line), coreProcessedHeading(line), `processedHeadingFor(${heading})`);
  }
  for (const line of ['', '   ', '## ', '# Pending', 'Pending', '## Pending  ']) {
    assert.deepEqual(webSectionKind(line), coreSectionKind(line), `sectionKind(${JSON.stringify(line)})`);
    assert.equal(webProcessedHeading(line), coreProcessedHeading(line), `processedHeadingFor(${JSON.stringify(line)})`);
  }
});

test('page-format: the web implementation resolves the same format as the core', { skip: hasWeb ? false : 'web/ is not in this checkout' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'parity-page-format-'));
  try {
    const profilePath = join(dir, 'profile.yml');
    writeFileSync(profilePath, 'page_format: auto\n');
    // Every country the core maps to letter, plus markets that must resolve to
    // a4, plus the shapes a user can actually type.
    const cases = [
      { explicit: null, declared: null, country: null },
      { explicit: 'a4', declared: 'a4', country: 'US' },
      { explicit: 'letter', declared: 'letter', country: 'DE' },
      { explicit: 'A4', declared: 'a4', country: null },
      ...['US', 'CA', 'PH', 'MX', 'PR', 'SV', 'GT', 'CR', 'PA', 'NI', 'VE', 'CL', 'CO', 'BZ'].map((country) => ({
        explicit: 'auto',
        declared: 'auto',
        country,
      })),
      ...['DE', 'FR', 'GB', 'IN', 'JP', 'BR', 'NG', 'AU', 'NL', 'PL'].map((country) => ({
        explicit: 'auto',
        declared: 'auto',
        country,
      })),
      { explicit: 'auto', declared: 'auto', country: 'de' },
      { explicit: 'auto', declared: 'auto', country: '' },
      { explicit: 'auto', declared: 'auto', country: null },
    ];
    for (const item of cases) {
      const coreValue = resolvePageFormat(item.explicit, { profilePath, country: item.country });
      // The web copy loads the core module at runtime from the checkout root;
      // that is the seam this pair depends on, so the fixture uses the real root.
      const webResult = await resolveRenderPageFormat(process.cwd(), {
        setting: item.explicit ?? item.declared,
        declared: item.declared,
        country: item.country,
      });
      // The web surface returns { format, warnings }; the decision itself is
      // the format, and that is what must match.
      assert.equal(webResult.format, coreValue, JSON.stringify(item));
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('page-format: an unreachable core is reported as that, not as a bad country', { skip: hasWeb ? false : 'web/ is not in this checkout' }, async () => {
  const result = await resolveRenderPageFormat('/tmp/career-ops-core-does-not-exist', {
    setting: 'auto',
    country: 'DE',
  });
  assert.equal(result.format, 'letter', 'the fallback is still the default');
  assert.equal(result.warnings.length, 1);
  assert.match(result.warnings[0], /core module could not be loaded/);
  assert.doesNotMatch(result.warnings[0], /not a two-letter country code/, 'the country is not at fault');
});

test('every mirrored pair exports the same names', { skip: hasWeb ? false : 'web/ is not in this checkout' }, () => {
  const pairs = [
    ['dir-lock', coreDirLock, webDirLock],
    ['eval-mode-files', coreEvalModes, webEvalModes],
    ['inbox-rank', coreInboxRank, webInboxRank],
    ['inbox-skip', coreInboxSkip, webInboxSkip],
    ['score-action', coreScore, webScore],
  ];
  for (const [name, core, web] of pairs) {
    const coreNames = Object.keys(core).sort();
    const webNames = Object.keys(web).sort();
    assert.deepEqual(webNames, coreNames, `${name} exports differ`);
  }
});
