// tests/cover-letter-default-name.test.mjs — the cover letter's legacy default
// file name ({company}-{role}-cover.pdf, no --report) folds its company the way
// the standard name does (#9546).
//
// Slugging with .replace(/[^a-z0-9]+/g, '-') cut accented letters out instead
// of folding them ("Ørsted" -> "-rsted") and left edge dashes. Two companies
// with no Latin letters both gave "--{role}-cover.pdf", so the second letter
// was written over the first.
import { defaultCoverName } from '../generate-cover-letter.mjs';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { pass, fail, warn, results, ROOT } from './helpers.mjs';

console.log('\nCover letter default file name folds company and role (#9546)');

const name = (company, role_title = 'Senior Data Engineer') =>
  defaultCoverName({ candidate: { name: 'Jane Doe' }, letter: { company, role_title } }, undefined);

function checkEqual(label, actual, expected) {
  if (actual === expected) pass(label);
  else fail(`${label} — expected ${expected}, got ${actual}`);
}

// The issue's table.
checkEqual('Ørsted folds to orsted', name('Ørsted'), 'orsted-senior-data-engineer-cover.pdf');
checkEqual('Telefónica folds to telefonica', name('Telefónica'), 'telefonica-senior-data-engineer-cover.pdf');
checkEqual('Société Générale folds to societe-generale', name('Société Générale'), 'societe-generale-senior-data-engineer-cover.pdf');
checkEqual('Acme, Inc. drops the punctuation', name('Acme, Inc.'), 'acme-inc-senior-data-engineer-cover.pdf');

// A CJK name folds to nothing: the company segment falls back, so the name is
// no longer `--{role}-cover.pdf`. Two CJK-only names still share the fallback
// segment (the issue's suggested `company` fallback) — distinctness is a
// separate naming question, left out of this fix.
{
  const nihon = name('日本電気');
  checkEqual('CJK company falls back to company', nihon, 'company-senior-data-engineer-cover.pdf');
  if (nihon.startsWith('-') || nihon.includes('--')) fail(`CJK name has an edge dash: ${nihon}`);
  else pass('CJK default file name has no edge dash');
}

// An empty or missing role falls back too, and a plain ASCII name is unchanged.
checkEqual('missing role falls back to role', name('Acme', ''), 'acme-role-cover.pdf');
checkEqual('plain ASCII name is unchanged', name('Acme', 'Data Engineer'), 'acme-data-engineer-cover.pdf');

// A role over 30 characters is cut there, without a trailing dash, and carries
// a hash of all of it. Without the hash, two titles that start alike shared one
// path, and the second letter was written over the first.
checkEqual('role of exactly 30 characters is unchanged', name('Acme', 'Senior Director of Engineering'), 'acme-senior-director-of-engineering-cover.pdf');
{
  const cut = name('Acme', 'Senior Data Engineer, Cloud Platform Team');
  if (/^acme-senior-data-engineer-cloud-pla-[0-9a-f]{8}-cover\.pdf$/.test(cut)) pass('long role is cut at 30 characters and carries a hash');
  else fail(`long role is cut at 30 characters and carries a hash — got ${cut}`);
  checkEqual('the same title gives the same name', name('Acme', 'Senior Data Engineer, Cloud Platform Team'), cut);
  const dash = name('Acme', 'Senior Manager of Engineering Operations');
  if (/^acme-senior-manager-of-engineering-[0-9a-f]{8}-cover\.pdf$/.test(dash)) pass('a cut that lands on a dash leaves no double dash');
  else fail(`a cut that lands on a dash leaves no double dash — got ${dash}`);
}
for (const [first, second] of [
  ['Senior Customer Success Manager, Enterprise', 'Senior Customer Success Manager, Midmarket'],
  // The first title is all of what the second is cut to.
  ['Senior Director of Engineering', 'Senior Director of Engineering, Platform'],
]) {
  const names = [name('Acme', first), name('Acme', second)];
  if (names[0] !== names[1]) pass(`"${first}" and "${second}" get their own names`);
  else fail(`"${first}" and "${second}" share ${names[0]}`);
}

// The web app looks a letter without a report up by its role slug, whole or cut
// at 30 characters (web/src/lib/apply/cover.ts). An install without web/ skips
// this part; a module missing under a present web/ still fails the import.
if (!existsSync(join(ROOT, 'web', 'src'))) {
  warn('web/ not present in this checkout — skipping the web lookup checks');
} else {
  const web = (...parts) => import(pathToFileURL(join(ROOT, 'web', 'src', 'lib', ...parts)).href);
  const { hasToken, matchesTailoredCover } = await web('apply', 'cv-match.mjs');
  const { companySlug } = await web('company-slug.mjs');
  const finds = (file, title) => {
    const { slug } = companySlug(title);
    return matchesTailoredCover(file, 'acme') && [slug, slug.slice(0, 30)].some((s) => hasToken(file, s));
  };
  const long = 'Senior Product and Customer Marketing Manager';
  if (finds(name('Acme', long), long)) pass('web lookup finds a long role');
  else fail(`web lookup misses ${name('Acme', long)}`);
  if (!finds(name('Acme', long), 'Marketing Manager')) pass('web lookup does not take it for a role named in its cut-off part');
  else fail(`web lookup takes ${name('Acme', long)} for "Marketing Manager"`);
}

// A missing company falls back to company, as before.
checkEqual('missing company falls back to company', name(undefined), 'company-senior-data-engineer-cover.pdf');

checkEqual('non-string fields fall back', name({ toString: null }, 123), 'company-role-cover.pdf');
if (results().failed) process.exitCode = 1;
