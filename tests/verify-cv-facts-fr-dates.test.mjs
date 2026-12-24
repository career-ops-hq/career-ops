// tests/verify-cv-facts-fr-dates.test.mjs — a French job period is read by its
// value, the way the English and Chinese spellings already were (#8696).
//
// Before this, "mars 2021 - aujourd'hui" reached the date reader as French
// words, so a French CV with a correct period landed in the "could not be
// compared" gap: a warning on a document nothing was wrong with.
//
// All names and figures are synthetic.
import { pass, fail, rmSync } from './helpers.mjs';
import assert from 'node:assert';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { verifyFacts } from '../verify-cv-facts.mjs';

const ok = (name, fn) => { try { fn(); pass(name); } catch (e) { fail(`${name} — ${e.message}`); } };

const SOURCE = `# Camille Durand

## Expérience

### Exemple Tech
**Ingénieur backend**
mars 2021 - aujourd'hui

- Participé à la migration du système de facturation, contribué au basculement de la base de données.
- Contribué à certaines fonctionnalités de l'outil interne.
- 5 ans d'expérience backend, encadré une équipe de 12 ingénieurs.
`;

const cv = (period) => `<html lang="fr"><body><div class="job"><span class="job-company">Exemple Tech</span><span class="job-role">Ingénieur backend</span><span class="job-period">${period}</span><ul><li>Participé à la migration du système de facturation, contribué au basculement de la base de données.</li><li>Contribué à certaines fonctionnalités de l'outil interne.</li><li>5 ans d'expérience backend, encadré une équipe de 12 ingénieurs.</li></ul></div></body></html>`;

const work = mkdtempSync(join(tmpdir(), 'cv-facts-fr-dates-'));
const src = join(work, 'fr-src.md');
const cfg = join(work, 'cfg.json');
writeFileSync(src, SOURCE);
writeFileSync(cfg, '{}');
const check = (period) => verifyFacts(cv(period), { sourcePaths: [src], configPath: cfg });
const facts = result => result.unsupportedFacts.map(({ kind, value }) => `${kind}: ${value}`);

try {
  console.log('\nverify-cv-facts — French date spellings compare by value');

  ok('a French month and an open end read as the source period', () => {
    for (const period of [
      "mars 2021 - aujourd'hui",
      'mars 2021 - présent',
      'mars 2021 – Présent',
      'Mars 2021 - Aujourd’hui',
      'mars 2021 - en cours',
      "2021 - aujourd'hui",
    ]) {
      const result = check(period);
      assert.deepStrictEqual(facts(result), [], period);
      assert.strictEqual(result.coverage, null, period);
    }
  });

  ok('a different month, a different year, or an end the source lacks is a finding', () => {
    for (const period of ['avril 2021 - aujourd\'hui', 'mars 2019 - aujourd\'hui', 'mars 2021 - juin 2023']) {
      assert.deepStrictEqual(facts(check(period)), [`employment-dates: exemple tech: ${period.toLowerCase()}`], period);
    }
  });

  ok('an English period still compares as it did', () => {
    const html = cv('Mar 2021 - Present').replace('lang="fr"', 'lang="en"');
    const result = verifyFacts(html, { sourcePaths: [src], configPath: cfg });
    assert.deepStrictEqual(facts(result), []);
  });
} finally {
  rmSync(work, { recursive: true, force: true });
}
