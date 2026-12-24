// tests/reply-matcher-unicode-form.test.mjs — checkCompanyMatch finds a company
// whatever Unicode normalization form the email and the tracker use (#9994).
//
// An accented letter can be stored precomposed (NFC, `é` as one code point) or
// decomposed (NFD, `e` + U+0301). They render the same but compare unequal, and
// text from some macOS apps and mail clients arrives in NFD while the tracker
// usually holds NFC. A reply naming the company must match its row either way.

import { checkCompanyMatch } from '../reply-matcher.mjs';
import { pass, fail } from './helpers.mjs';

console.log('\nreply-matcher — company match ignores the Unicode normalization form');

const CASES = [
  ['Société Générale', 'Thanks for applying to Société Générale'],
  ['Nestlé', 'Your application at Nestlé has been received.'],
  ['Zürich Versicherung', 'Vielen Dank für Ihre Bewerbung bei Zürich Versicherung.'],
];

for (const [company, email] of CASES) {
  for (const [textForm, companyForm] of [['NFD', 'NFC'], ['NFC', 'NFD'], ['NFD', 'NFD'], ['NFC', 'NFC']]) {
    const label = `${company}: ${textForm} email, ${companyForm} tracker`;
    if (checkCompanyMatch(email.normalize(textForm), company.normalize(companyForm))) {
      pass(label);
    } else {
      fail(`${label} — the mention was not matched`);
    }
  }
}

// Normalizing must not turn a substring into a match: the word boundary
// still applies after both sides share a form.
if (!checkCompanyMatch('Thanks for applying to Nestléa'.normalize('NFD'), 'Nestlé'.normalize('NFC'))) {
  pass('NFD email still respects the word boundary');
} else {
  fail('NFD email matched "Nestlé" inside "Nestléa"');
}
