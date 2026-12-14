/**
 * tests/detect-reposts-title-symbols.test.mjs
 *
 * titleIdentityKey dropped every non-alphanumeric character, so "C++ Developer",
 * "C# Developer" and "C Developer" were one title and two openings for
 * different languages were reported as a repost.
 */
import { detectReposts, titleIdentityKey } from '../detect-reposts.mjs';
import { pass, fail } from './helpers.mjs';

console.log('\ndetect-reposts.mjs — language names in titles');

const ok = (label, cond) => (cond ? pass(label) : fail(label));
const row = (url, dateStr, title) =>
  ({ url, date: new Date(`${dateStr}T00:00:00Z`), dateStr, title, company: 'Acme', status: 'added' });

const keys = ['C++ Developer', 'C# Developer', 'C Developer', 'F# Developer'].map(titleIdentityKey);
ok('C++, C#, C and F# titles have distinct keys', new Set(keys).size === 4);
ok('spacing and case do not change the key', titleIdentityKey('c++  developer') === titleIdentityKey('C++ Developer'));
ok('word order still does not matter', titleIdentityKey('Developer C#') === titleIdentityKey('C# Developer'));
const underscored = ['Senior_C++_Developer', 'Senior_C#_Developer', 'Senior_C_Developer'].map(titleIdentityKey);
ok('titles joined by underscores keep C++, C# and C distinct', new Set(underscored).size === 3);
ok('plain titles are unchanged', titleIdentityKey('Senior Engineer') === 'engineer senior');
ok('an attached suffix does not split the key', titleIdentityKey('C++Developer') === titleIdentityKey('C++ Developer'));
ok('the same boundary holds for C#', titleIdentityKey('C#Developer') === titleIdentityKey('C# Developer'));
ok('NFC and NFD forms of the same title share a key', titleIdentityKey('Caf\u00e9C++ Developer') === titleIdentityKey('Cafe\u0301C++ Developer'));
ok('unspaced script text does not merge C++ and C', titleIdentityKey('\u30b7\u30cb\u30a2C++ Developer') !== titleIdentityKey('\u30b7\u30cb\u30a2C Developer'));
ok('spacing around the token does not change the key', titleIdentityKey('\u30b7\u30cb\u30a2C++ Developer') === titleIdentityKey('\u30b7\u30cb\u30a2 C++ Developer'));
ok('the same holds for C#', titleIdentityKey('\u30b7\u30cb\u30a2C# Developer') === titleIdentityKey('\u30b7\u30cb\u30a2 C# Developer'));
ok('a camel-case prefix does not merge C++ and C', titleIdentityKey('SeniorC++ Developer') !== titleIdentityKey('SeniorC Developer'));
ok('a camel-case prefix keys like the spaced form', titleIdentityKey('SeniorC++ Developer') === titleIdentityKey('Senior C++ Developer'));
ok('a number marker after a non-language word is not a language symbol', titleIdentityKey('SOC#2 Auditor') === titleIdentityKey('SOC 2 Auditor'));
ok('C# followed by a digit keeps its folded form', titleIdentityKey('C#9 Developer') === titleIdentityKey('C#9  Developer'));
ok('a version digit keeps C# a language symbol', titleIdentityKey('C#7 Developer') !== titleIdentityKey('C 7 Developer'));
ok('a spaced digit after # is a number marker', titleIdentityKey('SOC# 2 Auditor') === titleIdentityKey('SOC 2 Auditor'));
ok('a spaced digit keeps a word-start C# a language symbol', titleIdentityKey('C# 7 Developer') !== titleIdentityKey('C 7 Developer'));
ok('a camel-case prefix keeps C# a language symbol', titleIdentityKey('SeniorC#7 Developer') !== titleIdentityKey('SeniorC 7 Developer'));
ok('an acronym prefix keeps the number marker reading', titleIdentityKey('SOC#7 Auditor') === titleIdentityKey('SOC 7 Auditor'));
ok('number markers fold case-insensitively', titleIdentityKey('SOC#7 Auditor') === titleIdentityKey('soc#7 auditor'));
ok('SOC#2 folds case-insensitively too', titleIdentityKey('SOC#2 Auditor') === titleIdentityKey('soc#2 auditor'));
ok('C#7 and C# 7 stay equal and distinct from C 7', titleIdentityKey('C#7 Developer') === titleIdentityKey('C# 7 Developer') && titleIdentityKey('C#7 Developer') !== titleIdentityKey('C 7 Developer'));

const clusters = detectReposts([
  row('https://acme.com/jobs/1', '2026-01-01', 'C++ Developer'),
  row('https://acme.com/jobs/2', '2026-02-01', 'C# Developer'),
]);
ok('different languages are not a repost', clusters.length === 0);
const same = detectReposts([
  row('https://acme.com/jobs/1', '2026-01-01', 'C++ Developer'),
  row('https://acme.com/jobs/2', '2026-02-01', 'C++ Developer'),
]);
ok('same language still clusters', same.length === 1);
