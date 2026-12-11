// tests/classify-tier-abbreviations.test.mjs — titles whose level marker is an
// abbreviation or a non-English word, which every matcher in classify-tier.mjs
// read as `mid` (#8817).
//
// `mid` is not a neutral answer here: scan.mjs drops a posting whose tier is in
// `skip_tiers` without a log line, so a junior candidate skipping `mid` lost
// every "Jr. Developer" posting, and a candidate skipping `entry` kept them.
// The same holds for the accented Portuguese rungs, which a US-centric title
// list never spells.
import { pass, fail, ROOT } from './helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nclassify-tier.mjs — abbreviated and non-English level markers');

try {
  const { classifyTier } = await import(pathToFileURL(join(ROOT, 'classify-tier.mjs')).href);

  const check = (title, expected) => {
    const got = classifyTier(title);
    if (got === expected) pass(`"${title}" → ${expected}`);
    else fail(`"${title}" → ${got}, expected ${expected}`);
  };

  // ── "Jr." / "Jr": the US abbreviation for junior ──────────────────────────
  check('Jr. Developer', 'entry');
  check('Jr Developer', 'entry');
  check('Jr. Data Analyst', 'entry');

  // ── "SVP": the abbreviation \bvp\b cannot see behind a word character ────
  check('SVP', 'senior');
  check('SVP of Engineering', 'senior');
  check('Vice-President, Product', 'senior');
  check('Vice President of Engineering', 'senior');

  // ── Accented Portuguese rungs ────────────────────────────────────────────
  check('Desenvolvedor Sênior', 'senior');
  check('Desenvolvedor Júnior', 'entry');
  check('Desenvolvedor Pleno', 'mid');
  // The `senior living` guard still holds for the accented spelling.
  check('Marketing Intern - Sênior Living Community', 'intern');

  // ── Campus-hire titles ───────────────────────────────────────────────────
  check('New Grad SWE', 'entry');
  check('New Graduate Software Engineer', 'entry');

  // ── German student job ───────────────────────────────────────────────────
  check('Werkstudent Softwareentwicklung', 'intern');
  check('Werkstudentin Data Science', 'intern');

  // ── The programme exception still holds for the abbreviation ─────────────
  check('Jr. Program Director', 'senior');
  check('Junior Program Director', 'senior');

  // ── Unchanged: plain titles and the existing markers ─────────────────────
  check('Software Engineer', 'mid');
  check('Junior Software Engineer', 'entry');
  check('Senior Software Engineer', 'senior');
  check('VP of Engineering', 'senior');
  check('Graduate Engineer', 'mid');
  check('Graduate Engineer Program', 'intern');
} catch (err) {
  fail(`classify-tier abbreviation suite threw: ${err && err.stack ? err.stack : err}`);
}
