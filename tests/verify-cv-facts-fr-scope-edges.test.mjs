// #8696 follow-up: three French scope and drift edges a reviewer raised on the
// French date PR, each written from the phrasing in that review.
//
// A coordinator that only adds another object does not start a new clause, so
// a participation verb keeps the object it governs; "par" is a whole word in
// the adoption patterns; and a "-é" label is a noun when a complement follows
// it ("Marché du paiement mobile").
//
// All names and figures are synthetic.
import { pass, fail } from './helpers.mjs';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { verifyFacts } from '../verify-cv-facts.mjs';

console.log('\nFrench scope and drift edges (#8696)');

const work = mkdtempSync(join(tmpdir(), 'cv-facts-fr-scope-'));
const cfg = join(work, 'cfg.json');
writeFileSync(cfg, '{}');

const check = (name, ok, detail) => (ok ? pass(name) : fail(`${name}: ${JSON.stringify(detail)}`));

const run = (name, sourceBullet, renderedBullet) => {
  const src = join(work, `${name}.md`);
  writeFileSync(src, `# Camille Durand\n\n## Expérience\n\n### Exemple Tech\n**Ingénieur backend**\nmars 2021 - aujourd'hui\n\n- ${sourceBullet}\n`);
  const html = `<html lang="fr"><body><div class="job"><span class="job-company">Exemple Tech</span><span class="job-role">Ingénieur backend</span><span class="job-period">mars 2021 - aujourd'hui</span><ul><li>${renderedBullet}</li></ul></div></body></html>`;
  return verifyFacts(html, { sourcePaths: [src], configPath: cfg });
};

try {
  const coordinated = run(
    'coordinated-object',
    'Aidé à la migration et au déploiement du système pour cette équipe.',
    'Dirigé le déploiement du système pour cette équipe.',
  );
  check(
    'a coordinated object keeps its participation verb, so the ownership claim is blocked',
    coordinated.unsupportedFacts.some(fact => fact.kind === 'scope'),
    coordinated.unsupportedFacts,
  );

  const par = run(
    'par-word',
    "L'outil interne sert à cette équipe pour le suivi.",
    "L'outil interne est utilisé parfois pour cette équipe.",
  );
  check(
    '"utilisé parfois" is not read as "utilisé par", so no adoption warning',
    ![...par.unsupportedFacts, ...par.advisoryFacts].some(fact => fact.kind === 'adoption'),
    [...par.unsupportedFacts, ...par.advisoryFacts],
  );

  const multiword = run(
    'multiword-predicate',
    'Aidé à la migration du système et mis en place le service de facturation pour cette équipe.',
    'Mis en place le service de facturation pour cette équipe.',
  );
  check(
    'a supported multiword predicate ("mis en place") starts its own clause, so the target is not blocked',
    !multiword.unsupportedFacts.some(fact => fact.kind === 'scope'),
    multiword.unsupportedFacts,
  );

  const participle = run(
    'irregular-participle',
    'Participé à la migration du système pour cette équipe.',
    'Participé à la migration du système et écrit le service de facturation pour cette équipe.',
  );
  check(
    'a coordinated irregular participle ("écrit") starts its own clause, so the unsupported action is reported',
    participle.unsupportedFacts.some(fact => fact.kind === 'drift' && fact.added.includes('ecrit')),
    participle.unsupportedFacts,
  );

  const curly = run(
    'curly-apostrophe',
    'Aidé à la migration du système et j’ai dirigé la refonte des paiements pour cette équipe.',
    'Dirigé la refonte des paiements pour cette équipe.',
  );
  check(
    'a first-person clause after a coordinator reads the same with a typographic apostrophe',
    !curly.unsupportedFacts.some(fact => fact.kind === 'scope'),
    curly.unsupportedFacts,
  );

  const label = run(
    'noun-label',
    'Analysé le paiement mobile pour cette équipe.',
    'Marché du paiement mobile : Analysé le paiement mobile pour cette équipe.',
  );
  check(
    'a noun label ("Marché du paiement mobile") is not read as a verb, so no blocking drift',
    !label.unsupportedFacts.some(fact => fact.kind === 'drift'),
    label.unsupportedFacts,
  );
  const partitive = run(
    'partitive-label',
    'Analysé les données du service pour cette équipe.',
    'Développé des outils : Analysé les données du service pour cette équipe.',
  );
  check(
    'an action label before a partitive ("Développé des outils") keeps its finding',
    [...partitive.unsupportedFacts, ...partitive.advisoryFacts].some(fact => fact.kind === 'drift' && fact.added.includes('developpe')),
    [...partitive.unsupportedFacts, ...partitive.advisoryFacts],
  );
} finally {
  rmSync(work, { recursive: true, force: true });
}
