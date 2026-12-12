// tests/skill-extract-joined-names.test.mjs — postings write joined product
// names with a space or a hyphen, and the tokenizer only knew the dotted and
// solid spellings, so a CV listing Next.js or MLOps could not cover a JD asking
// for "Next JS" or "ML Ops" (#8817).
//
// The gap runs both ways: jd-skill-gap reads its own known-skills set through
// this same extractor, so a CV that writes "Node JS" never matched either.
import { pass, fail, ROOT } from './helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nskill-extract.mjs — spaced and hyphenated spellings of joined names');

try {
  const { extractSkills, canonicalize, DISPLAY } = await import(pathToFileURL(join(ROOT, 'skill-extract.mjs')).href);

  const has = (text, expected) => {
    const got = extractSkills(text);
    if (got.has(expected)) pass(`"${text}" → ${expected}`);
    else fail(`"${text}" → ${[...got].join(',') || '(none)'}, expected ${expected}`);
  };

  // ── The spaced form of a joined JS name ──────────────────────────────────
  has('Next JS', 'Next.js');
  has('Node JS', 'Node.js');
  has('Vue JS', 'Vue.js');
  has('React JS', 'React');
  has('Next  JS', 'Next.js');
  has('3 years of Next JS and Node JS experience', 'Next.js');
  has('3 years of Next JS and Node JS experience', 'Node.js');

  // ── ML Ops, with a space or a hyphen ─────────────────────────────────────
  has('ML Ops', 'MLOps');
  has('ML-Ops', 'MLOps');
  has('ran an ML Ops platform', 'MLOps');

  // ── Hugging Face, hyphenated ─────────────────────────────────────────────
  has('Hugging-Face', 'Hugging Face');
  has('Hugging-Face Transformers', 'Hugging Face');

  // ── ASP.NET is its own skill, not a spelling of .NET ─────────────────────
  has('ASP.NET', 'ASP.NET');
  has('ASP.NET Core', 'ASP.NET');
  if (!extractSkills('ASP.NET Core').has('.NET')) pass('ASP.NET does not also register as .NET');
  else fail('ASP.NET still folds into .NET');

  // ── Unchanged spellings keep resolving the same way ──────────────────────
  has('Next.js', 'Next.js');
  has('NodeJS', 'Node.js');
  has('MLOps', 'MLOps');
  has('Hugging Face', 'Hugging Face');
  has('Requires C++ and C# on .NET, plus SQL.', '.NET');

  // ── DISPLAY keeps only canonical spellings: no key derived from an alias ──
  // '+' is a real key ('c++' survives the backslash strip); brackets and
  // quantifiers are not (#8922).
  const bogus = Object.keys(DISPLAY).filter((k) => /[\[\]\\*?]/.test(k));
  if (bogus.length === 0) pass('DISPLAY has no key built from regex syntax');
  else fail(`DISPLAY keys with regex syntax: ${bogus.join(',')}`);

  if (canonicalize('Next JS') === 'Next.js' && canonicalize('ML-Ops') === 'MLOps') pass('canonicalize resolves the alias spellings');
  else fail(`canonicalize("Next JS")=${canonicalize('Next JS')}, canonicalize("ML-Ops")=${canonicalize('ML-Ops')}`);

  // ── Power BI is also written PowerBI, in both directions ─────────────────
  // CodeRabbit on #8993: the token list knew only the spaced spelling, so a CV
  // that writes "PowerBI" could not cover a posting that asks for "Power BI".
  has('PowerBI', 'Power BI');
  has('PowerBI dashboards in production', 'Power BI');
  has('Power BI', 'Power BI');
  if (canonicalize('PowerBI') === 'Power BI' && canonicalize('powerbi') === 'Power BI') pass('canonicalize folds PowerBI into Power BI');
  else fail(`canonicalize("PowerBI")=${canonicalize('PowerBI')}, canonicalize("powerbi")=${canonicalize('powerbi')}`);
  if (!extractSkills('PowerBI').has('Power BI ') && extractSkills('Power BI').size === 1) pass('PowerBI and Power BI register one skill');
  else fail(`PowerBI → ${[...extractSkills('PowerBI')].join(',')}; Power BI → ${[...extractSkills('Power BI')].join(',')}`);
} catch (err) {
  fail(`skill-extract joined-name suite threw: ${err && err.stack ? err.stack : err}`);
}
