// modes/sv review guards: no company name pasted into shell source, and the
// holiday-pay row covers every case where semesterersättning is paid.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pass, fail, ROOT } from './helpers.mjs';

function check(label, run) {
  try { run(); pass(label); } catch (error) { fail(`${label}: ${error.message}`); }
}
const read = (f) => readFileSync(join(ROOT, 'modes', 'sv', f), 'utf8');

check('annons.md passes the company name as its own argument, never inside quoted shell text', () => {
  const line = read('annons.md').split('\n').find((l) => l.includes('company-history.mjs'));
  assert.ok(line, 'company-history line missing');
  assert.doesNotMatch(line, /--company\s+["'`]/);
  assert.match(line, /eget, enskilt argument/);
  assert.match(line, /aldrig in det i en längre shell-sträng/);
});

check('the semesterersättning row names termination, changed terms and the three-month case', () => {
  const row = read('_shared.md').split('\n').find((l) => l.startsWith('| **Semesterlön och semesterersättning**'));
  assert.ok(row, 'row missing');
  assert.match(row, /upphör/);
  assert.match(row, /28 §/);
  assert.match(row, /avses pågå i högst tre månader och inte varar längre/);
  assert.match(row, /avtalat att semesterledighet inte ska läggas ut/);
  assert.match(row, /längre anställning som tar slut i förtid omfattas inte av 5 §/);
  assert.match(row, /5 §/);
  assert.doesNotMatch(row, /gäller bara vid anställningens slut/);
  // The evaluation column must name the 28 § changed-terms case too.
  assert.match(row, /ändras så att semestern läggs ut under intjänandeåret \(28 §\)/);
  assert.doesNotMatch(row, /Den ersätter inte semesterlön under en löpande/);
});

check('_shared.md sends personalization to _profile.md, not to this system file', () => {
  const text = read('_shared.md');
  assert.doesNotMatch(text, /ANPASSA DEN HÄR FILEN/);
  assert.doesNotMatch(text, /konfigurera det här\./);
  assert.match(text, /konfigurera det i `config\/profile\.yml` under `narrative\.dashboard`/);
  assert.doesNotMatch(text, /konfigurera det i `\{DATA_ROOT\}\/modes\/_profile\.md`/);
  assert.match(text, /kolla `config\/profile\.yml` -> `narrative\.dashboard`/);
});

check('README source table carries the same 5 § qualification and keeps 28 § apart', () => {
  const rows = read('README.md').split('\n').filter((l) => l.startsWith('| Semesterersättning'));
  const five = rows.find((l) => l.includes('5 § semesterlagen'));
  assert.ok(five, '5 § row missing');
  assert.match(five, /avses pågå i högst tre månader och inte varar längre/);
  assert.match(five, /avtalat att semesterledighet inte ska läggas ut/);
  assert.match(five, /tar slut i förtid omfattas inte/);
  assert.match(five, /P5 \|$/);
  const changed = rows.find((l) => l.includes('28 § semesterlagen'));
  assert.ok(changed && !changed.includes('5 §'), '28 § row missing or mixed with 5 §');
  assert.match(changed, /ändras så att semesterledighet med semesterlön ska förläggas redan under intjänandeåret/);
  assert.match(changed, /som om anställningen hade upphört/);
});

check('Swedish pipeline step 1 carries the pending-search fallback past the first 20 entries', () => {
  const line = read('pipeline.md').split('\n').find((l) => l.startsWith('1. **Läs** inkorgen'));
  assert.ok(line, 'step 1 missing');
  assert.match(line, /sök igen efter varje omgång/);
  assert.match(line, /needs_confirmation/);
  assert.match(line, /utan `-m 20`/);
  assert.match(line, /post 21/);
});

check('Swedish pipeline step 1 resolves the inbox on every run and searches the resolved path', () => {
  const line = read('pipeline.md').split('\n').find((l) => l.startsWith('1. **Läs** inkorgen'));
  assert.ok(line, 'step 1 missing');
  assert.match(line, /vid varje körning, före första sökningen/);
  assert.match(line, /\.env/);
  assert.match(line, /alltid byts mot `"\{INBOX\}"`/);
  assert.match(line, /på varje körning och inte bara för en spårfil/);
  assert.doesNotMatch(line, /när inkorgen är en spårfil/);
});

check('the setup header and the portfolio lookup name the same location for the dashboard', () => {
  const text = read('_shared.md');
  const setup = text.split('\n').find((l) => l.includes('4. Lägga personliga val'));
  assert.ok(setup, 'setup item 4 missing');
  assert.doesNotMatch(setup, /portfölj/);
  assert.match(text, /Live-demo eller dashboard för portföljen anges i `config\/profile\.yml` under `narrative\.dashboard`/);
  assert.equal((text.match(/_profile\.md[^\n]*narrative\.dashboard|narrative\.dashboard[^\n]*_profile\.md/g) || []).length, 0);
});
