// tests/posting-guard-i18n-coverage.test.mjs — every localized evaluation mode
// must carry the posting-guard integrity line (or document why it does not).
//
// The English `modes/oferta.md` and `modes/auto-pipeline.md` invoke
// `posting-guard.mjs`; only the Turkish mirror (`tr/is-ilani.md`) repeats it.
// Other locales' evaluation modes rely on prose alone. This test pins the
// current gap as an explicit list and asserts the missing modes match it
// exactly, in both directions: a new gap fails here, and so does a locale
// that gains the guard and is still listed. `at`, `sg` and `ua` have no
// mapped evaluation file (their `offer.md`/`oferta.md` is a regional
// `modes_dir` overlay, not a full localized evaluation mode), so they are
// pinned as unmapped rather than silently skipped.
//
// Run:  node --test tests/posting-guard-i18n-coverage.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

const MODES_DIR = 'modes';

// Evaluation-mode filenames per locale (the file that runs A–H evaluation).
const EVAL_MODE_FILES = {
  ar: 'fursah.md',
  da: 'oferta.md',
  de: 'angebot.md',
  es: 'oferta.md',
  fr: 'offre.md',
  hi: 'naukri.md',
  id: 'lowongan.md',
  in: 'offer.md',
  it: 'annuncio.md',
  ja: 'kyujin.md',
  ko: 'gonggo.md',
  nb: 'stilling.md',
  nl: 'vacature.md',
  pl: 'oferta.md',
  pt: 'oferta.md',
  ru: 'oferta.md',
  tr: 'is-ilani.md',
  vi: 'tuyen-dung.md',
  'zh-TW': 'oferta.md',
  zh: 'oferta.md',
};

const rootModes = ['oferta.md', 'auto-pipeline.md'];

// The known gap, pinned exactly. Update this list in the same change that
// adds `posting-guard.mjs` to a locale, or maps a new locale folder above.
const KNOWN_GAPS = [
  'ar/fursah.md',
  'at: no evaluation-mode file mapped',
  'da/oferta.md',
  'de/angebot.md',
  'es/oferta.md',
  'fr/offre.md',
  'hi/naukri.md',
  'id/lowongan.md',
  'in/offer.md',
  'it/annuncio.md',
  'ja/kyujin.md',
  'ko/gonggo.md',
  'nb/stilling.md',
  'nl/vacature.md',
  'pl/oferta.md',
  'pt/oferta.md',
  'ru/oferta.md',
  'sg: no evaluation-mode file mapped',
  'ua: no evaluation-mode file mapped',
  'vi/tuyen-dung.md',
  'zh/oferta.md',
  'zh-TW/oferta.md',
];

test('English evaluation modes reference posting-guard.mjs', () => {
  for (const file of rootModes) {
    const src = readFileSync(join(MODES_DIR, file), 'utf8');
    assert.ok(src.includes('posting-guard.mjs'), `${file} must reference posting-guard.mjs`);
  }
});

test('localized posting-guard coverage gap matches the pinned known-gaps list', () => {
  const locales = readdirSync(MODES_DIR)
    .filter((d) => d.match(/^[a-z]{2}(-[A-Z]{2})?$/)) // two-letter locale folders
    .sort();

  const missing = [];
  for (const locale of locales) {
    const file = EVAL_MODE_FILES[locale];
    if (!file) {
      missing.push(`${locale}: no evaluation-mode file mapped`);
      continue;
    }
    const path = join(MODES_DIR, locale, file);
    if (!readFileSync(path, 'utf8').includes('posting-guard.mjs')) {
      missing.push(`${locale}/${file}`);
    }
  }

  // Exact-match assertion, both directions: a new gap (a locale that loses
  // the guard, or a new unmapped locale folder) fails, and a locale that
  // gains the guard while still listed here fails too, so the list cannot go
  // stale in either direction. Each entry is one mode file to edit, mirroring
  // modes/oferta.md.
  assert.deepEqual(
    missing,
    KNOWN_GAPS,
    'posting-guard coverage gap changed: a locale gained or lost the guard, ' +
      'or a new locale folder appeared. Update KNOWN_GAPS in this test in the ' +
      'same change (add "run posting-guard.mjs before Block A" to the mode).',
  );
});
