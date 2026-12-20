// tests/cover-letter-default-name.test.mjs — the cover letter's legacy default
// file name ({company}-{role}-cover.pdf, no --report) folds its company the way
// the standard name does (#9546).
//
// Slugging with .replace(/[^a-z0-9]+/g, '-') cut accented letters out instead
// of folding them ("Ørsted" -> "-rsted") and left edge dashes. Two companies
// with no Latin letters both gave "--{role}-cover.pdf", so the second letter
// was written over the first.
import { defaultCoverName } from '../generate-cover-letter.mjs';
import { pass, fail, results } from './helpers.mjs';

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

// The 30-character cap on the role still holds, without a trailing dash.
{
  const got = name('Acme', 'Senior Data Engineer, Cloud Platform Team');
  const role = got.replace(/^acme-/, '').replace(/-cover\.pdf$/, '');
  if (role.length <= 30) pass('role segment is capped at 30 characters');
  else fail(`role segment is ${role.length} characters: ${role}`);
  if (role.endsWith('-')) fail(`role segment ends in a dash: ${role}`);
  else pass('role segment does not end in a dash');
}

// A missing company falls back to company, as before.
checkEqual('missing company falls back to company', name(undefined), 'company-senior-data-engineer-cover.pdf');

checkEqual('non-string fields fall back', name({ toString: null }, 123), 'company-role-cover.pdf');
if (results().failed) process.exitCode = 1;
