// tests/verify-cv-facts-fr-scope.test.mjs — the scope-verb, bullet-drift and
// adoption checks of verify-cv-facts.mjs on a French document checked against
// a French cv.md (#8696).
//
// Before the `fr` profile a French CV or letter got `scope-not-checked`: the
// three checks did not run and the agent flow read the warning as a pass. Each
// case below runs the French wording and expects the verdict its English
// counterpart gets, and the cases that keep a language unchecked pin that it
// still says so, never a clean pass.
//
// All names and figures are synthetic.
import { pass, fail, rmSync, ROOT } from './helpers.mjs';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  verifyFacts, scopeInflationClaims, adoptionClaims, bulletDriftClaims, driftClaimAdvice,
} from '../verify-cv-facts.mjs';

const ok = (name, fn) => { try { fn(); pass(name); } catch (e) { fail(`${name} — ${e.message}`); } };

const FR_SOURCE = `## Expérience

- Participé à la migration du système de facturation, contribué au basculement de la base de données.
- Contribué à certaines fonctionnalités de l'outil interne.
- Piloté la refonte du portail client avec l'équipe produit.
- Utilisé Kafka pour l'ingestion d'événements dans le service de paiement.
- Mise en place de tests automatisés sur le service de paiement.
`;

const work = mkdtempSync(join(tmpdir(), 'cv-facts-fr-'));
const frSrc = join(work, 'fr-src.md');
const enSrc = join(work, 'en-src.md');
const cfg = join(work, 'cfg.json');
writeFileSync(frSrc, FR_SOURCE);
writeFileSync(enSrc, 'Contributed to the billing migration for the payments team and the customers.');
writeFileSync(cfg, '{}');
const list = (...items) => `<html lang="fr"><body><ul>${items.map(item => `<li>${item}</li>`).join('')}</ul></body></html>`;
const check = (doc, source = frSrc) => verifyFacts(doc, { sourcePaths: [source], configPath: cfg });
const scope = (target, source = FR_SOURCE) => scopeInflationClaims(target, source, 'fr').map(claim => claim.value);
const adoption = (target, source = FR_SOURCE) => adoptionClaims(target, source, 'fr').map(claim => claim.value).sort();
const drift = (target, source = FR_SOURCE) => bulletDriftClaims(list(target), source, { language: 'fr' });

try {
  console.log('\nverify-cv-facts — French scope, adoption and drift checks');

  // ── Coverage: the checks run, and the warning is gone ──
  ok('a French CV against a French cv.md is read: no "not checked" coverage', () => {
    const result = check(list(
      'Participé à la migration du système de facturation, contribué au basculement de la base de données.',
      "Contribué à certaines fonctionnalités de l'outil interne.",
    ));
    assert.strictEqual(result.verdict, 'pass');
    assert.strictEqual(result.coverage, null);
  });

  ok('the CLI no longer prints the "not in English" sentence for a French CV', () => {
    const doc = join(work, 'out.html');
    writeFileSync(doc, list('Participé à la migration du système de facturation, pour les équipes de la société.', "Contribué à certaines fonctionnalités de l'outil interne."));
    const run = spawnSync(process.execPath, [join(ROOT, 'verify-cv-facts.mjs'), doc, '--source', frSrc, '--config', cfg], { encoding: 'utf-8' });
    const output = `${run.stdout}${run.stderr}`;
    assert.strictEqual(run.status, 0, output);
    assert.ok(!/not checked|not in English|did not run/.test(output), output);
  });

  ok('the French repro blocks the inflated verbs on a CV and on a letter', () => {
    const cv = check(list(
      'Dirigé la migration du système de facturation, livré seul le basculement de la base de données.',
      "Fondé l'outil interne, adopté par toute l'entreprise, utilisé quotidiennement.",
    ));
    assert.strictEqual(cv.verdict, 'block');
    assert.strictEqual(cv.coverage, null);
    const kinds = cv.unsupportedFacts.filter(claim => claim.kind === 'scope').map(claim => claim.value);
    assert.deepStrictEqual(kinds.sort(), [
      "fondé l'outil interne",
      'dirigé la migration du système de facturation',
      'livré seul le basculement de la base de données',
    ].sort());
    const letter = check("J'ai dirigé la migration du système de facturation et piloté le basculement de la base de données.");
    assert.strictEqual(letter.verdict, 'block');
    assert.strictEqual(letter.coverage, null);
  });

  ok('adoption claims warn on a French CV and carry the claim, not a block', () => {
    const result = check(list("Outil adopté par toute l'entreprise, utilisé quotidiennement par les équipes."));
    assert.strictEqual(result.coverage, null);
    const values = result.advisoryFacts.filter(claim => claim.kind === 'adoption').map(claim => claim.value).sort();
    assert.deepStrictEqual(values, ['adopté par', "par toute l'entreprise", 'utilisé quotidiennement']);
    assert.strictEqual(result.unsupportedFacts.some(claim => claim.kind === 'adoption'), false);
  });

  // ── Languages without a profile stay unchecked, and say so ──
  ok('Spanish, German, Italian and Portuguese documents are still reported as not checked', () => {
    const cases = [
      ['Lideré la migración de facturación para el equipo de pagos y los clientes.', 'Contribuí a la migración de facturación para el equipo de pagos.'],
      ['Leitung der Migration der Abrechnung für das Team und die Kunden.', 'Mitarbeit an der Migration der Abrechnung für das Team und die Kunden.'],
      ['Ho guidato la migrazione della fatturazione per il team e i clienti della società.', 'Ho contribuito alla migrazione della fatturazione per il team e i clienti della società.'],
      ['Liderei a migração da faturação para a equipa de pagamentos e os clientes.', 'Contribuí para a migração da faturação para a equipa de pagamentos.'],
    ];
    for (const [target, source] of cases) {
      const src = join(work, 'other-src.md');
      writeFileSync(src, source);
      const result = check(target, src);
      assert.strictEqual(result.coverage?.reason, 'scope-not-checked', target);
      assert.notStrictEqual(result.verdict, 'pass', target);
    }
  });

  ok('a French document with an English source, and the reverse, is reported as not checked and names French', () => {
    const frDoc = check('Dirigé la migration du système de facturation pour les équipes.', enSrc);
    assert.strictEqual(frDoc.coverage?.reason, 'scope-not-checked');
    assert.match(frDoc.coverage.message, /French/);
    assert.strictEqual(frDoc.unsupportedFacts.some(claim => claim.kind === 'scope'), false);
    const enDoc = check('Led the billing migration.', frSrc);
    assert.strictEqual(enDoc.coverage?.reason, 'scope-not-checked');
    assert.match(enDoc.coverage.message, /French/);
  });

  ok('a text too short to be recognised as French is not checked, never passed', () => {
    const result = check('Dirigé la migration.', frSrc);
    assert.strictEqual(result.coverage?.reason, 'scope-not-checked');
  });

  ok('a short French pair is reported as not checked, not passed as English', () => {
    const src = join(work, 'short-src.md');
    writeFileSync(src, '- Contribué à la migration.');
    const result = check('Dirigé la migration.', src);
    assert.strictEqual(result.coverage?.reason, 'scope-not-checked');
    assert.match(result.coverage.message, /French/);
    assert.notStrictEqual(result.verdict, 'pass');
    // One side short is enough: the document is read as French either way.
    const long = check(list('Dirigé la migration du système de facturation pour les équipes.'), src);
    assert.strictEqual(long.coverage?.reason, 'scope-not-checked');
    assert.match(long.coverage.message, /French/);
  });

  ok('positive French evidence is read before the English default', () => {
    // "cette", "chez", "ces" and "sont" are French-only words that the English
    // default does not count: these used to read as English and pass.
    const src = join(work, 'evidence-src.md');
    writeFileSync(src, '- Contribué à cette migration chez Acme.\n- Ces outils sont conçus chez Initech.\n');
    const inflated = check("J'ai dirigé cette migration chez Acme.", src);
    assert.strictEqual(inflated.coverage, null);
    assert.strictEqual(inflated.verdict, 'block');
    assert.deepStrictEqual(inflated.unsupportedFacts.filter(claim => claim.kind === 'scope').length, 1);
    const adopted = check('Ces outils sont utilisés quotidiennement.', src);
    assert.strictEqual(adopted.coverage, null);
    assert.deepStrictEqual(adopted.advisoryFacts.filter(claim => claim.kind === 'adoption').map(claim => claim.value), ['utilisés quotidiennement']);
  });

  ok('an English text with a French name in it is still English', () => {
    const src = join(work, 'en-names.md');
    writeFileSync(src, '- Contributed to the billing migration for the payments team in Des Moines.');
    const result = check('<ul><li>Led the billing migration for the payments team in Des Moines.</li></ul>', src);
    assert.strictEqual(result.coverage, null);
    assert.strictEqual(result.verdict, 'block');
  });

  ok('a name made of French function words stays English: "Des Moines", "Chez Panisse"', () => {
    const src = join(work, 'en-two-names.md');
    writeFileSync(src, '- Contributed to migrations in Des Moines, working with Chez Panisse.');
    const result = check('<ul><li>Led migrations in Des Moines, working with Chez Panisse.</li></ul>', src);
    assert.strictEqual(result.coverage, null);
    assert.strictEqual(result.verdict, 'block');
    assert.strictEqual(result.unsupportedFacts.filter(claim => claim.kind === 'scope').length, 1);
  });

  ok('"Chez Acme" opening a sentence, or "chez Acme" in lower case, is still French evidence', () => {
    // Only "chez" and "pour" are French here: without "chez" the text is too short to read as French.
    for (const target of [
      'Chez Acme, dirigé la migration pour le client.',
      'Travaillé chez Acme, dirigé la migration pour le client.',
    ]) {
      const result = check(list(target));
      assert.strictEqual(result.coverage, null, target);
    }
    // The same two words as part of a name are not.
    const name = check(list('Travaillé à Des Moines, dirigé la migration pour le client.'));
    assert.strictEqual(name.coverage?.reason, 'scope-not-checked');
  });

  ok('a heading or paragraph boundary keeps "Chez Acme" a sentence start, not a name', () => {
    const src = join(work, 'fr-chez.md');
    writeFileSync(src, '- Chez Acme, participé à la migration pour le client.');
    // The heading and the paragraph are one line once joined: "Expérience Chez Acme" must not read as a name.
    const result = check('## Expérience\n\nChez Acme, dirigé la migration pour le client.', src);
    assert.strictEqual(result.coverage, null);
    assert.strictEqual(result.verdict, 'block');
    assert.strictEqual(result.unsupportedFacts.filter(claim => claim.kind === 'scope').length, 1);
    // A name inside a line stays a name, after a heading as anywhere else.
    const name = check('## Expérience\n\nTravaillé à Des Moines, dirigé la migration pour le client.', src);
    assert.strictEqual(name.coverage?.reason, 'scope-not-checked');
    // The same inline name in an English paragraph keeps the document English.
    const enSrc2 = join(work, 'en-moines.md');
    writeFileSync(enSrc2, '- Contributed to migrations in Des Moines, working with Chez Panisse.');
    const en = check('## Experience\n\nLed migrations in Des Moines, working with Chez Panisse.', enSrc2);
    assert.strictEqual(en.coverage, null);
    assert.strictEqual(en.verdict, 'block');
  });

  ok('a name at the start of a soft-wrapped line is not French evidence: the pair stays blocked', () => {
    const src = join(work, 'en-soft-wrap.md');
    writeFileSync(src, '- Contributed to migrations in Des Moines, working with Chez Panisse.');
    const result = check('- Led migrations in\nDes Moines, working with\nChez Panisse.', src);
    assert.strictEqual(result.coverage, null);
    assert.strictEqual(result.verdict, 'block');
    assert.strictEqual(result.unsupportedFacts.filter(claim => claim.kind === 'scope').length, 1);
    // The same wrap inside a longer paragraph and a numbered item.
    const numbered = check('1. Led migrations in\nDes Moines, working with\nChez Panisse.', src);
    assert.strictEqual(numbered.coverage, null);
    assert.strictEqual(numbered.verdict, 'block');
  });

  ok('a bold or italic label alone on its line, or a hard break, keeps "Chez Acme" a sentence start', () => {
    const src = join(work, 'fr-label.md');
    writeFileSync(src, '- Chez Acme, participé à la migration pour le client.');
    for (const target of [
      '**Expérience**\nChez Acme, dirigé la migration pour le client.',
      '__Expérience__\nChez Acme, dirigé la migration pour le client.',
      '*Expérience*\nChez Acme, dirigé la migration pour le client.',
      'Travaillé sur la migration.  \nChez Acme, dirigé la migration pour le client.',
      'Travaillé sur la migration.\\\nChez Acme, dirigé la migration pour le client.',
    ]) {
      const result = check(target, src);
      assert.strictEqual(result.coverage, null, target);
      assert.strictEqual(result.verdict, 'block', target);
      assert.strictEqual(result.unsupportedFacts.filter(claim => claim.kind === 'scope').length, 1, target);
    }
  });

  ok('trailing spaces are whitespace in HTML, a hard break only in Markdown', () => {
    const enSrc = join(work, 'en-html-spaces.md');
    writeFileSync(enSrc, '- Contributed to migrations in Des Moines, working with Chez Panisse.');
    // HTML: the two trailing spaces are not a boundary, so the wrapped names stay English and the scope gap blocks.
    const html = check('<ul><li>Led migrations in  \nDes Moines, working with  \nChez Panisse.</li></ul>', enSrc);
    assert.strictEqual(html.coverage, null);
    assert.strictEqual(html.verdict, 'block');
    assert.strictEqual(html.unsupportedFacts.filter(claim => claim.kind === 'scope').length, 1);
    // Markdown: the same two trailing spaces, and a backslash, still end the line.
    const frSrc2 = join(work, 'fr-md-hard-break.md');
    writeFileSync(frSrc2, '- Chez Acme, participé à la migration pour le client.');
    for (const target of [
      'Travaillé sur la migration.  \nChez Acme, dirigé la migration pour le client.',
      'Travaillé sur la migration.\\\nChez Acme, dirigé la migration pour le client.',
    ]) {
      const result = check(target, frSrc2);
      assert.strictEqual(result.coverage, null, target);
      assert.strictEqual(result.verdict, 'block', target);
    }
  });

  ok('each source decides for itself: an unrelated HTML source does not turn off a Markdown source hard break', () => {
    const mdSrc = join(work, 'fr-md-source-hard-break.md');
    writeFileSync(mdSrc, 'Expérience  \nChez Acme, participé à la migration pour le client.');
    const htmlSrc = join(work, 'annex.html');
    writeFileSync(htmlSrc, '<p>Annexe</p>');
    const target = 'Chez Acme, dirigé la migration pour le client.';
    const both = verifyFacts(target, { sourcePaths: [mdSrc, htmlSrc], configPath: cfg });
    const alone = verifyFacts(target, { sourcePaths: [mdSrc], configPath: cfg });
    for (const result of [both, alone]) {
      assert.strictEqual(result.coverage, null);
      assert.strictEqual(result.verdict, 'block');
      assert.strictEqual(result.unsupportedFacts.filter(claim => claim.kind === 'scope').length, 1);
    }
    // The order of the sources does not matter.
    const reversed = verifyFacts(target, { sourcePaths: [htmlSrc, mdSrc], configPath: cfg });
    assert.strictEqual(reversed.coverage, null);
    assert.strictEqual(reversed.verdict, 'block');
  });

  ok('an HTML source with trailing spaces stays joined next to a Markdown source, and the target decides on its own', () => {
    const htmlSrc = join(work, 'en-html-spaces-src.html');
    writeFileSync(htmlSrc, '<ul><li>Contributed to migrations in  \nDes Moines, working with  \nChez Panisse.</li></ul>');
    const mdSrc = join(work, 'en-md-unrelated.md');
    writeFileSync(mdSrc, 'Experience  \nWorked on the billing service.');
    // The HTML target and the HTML source: the trailing spaces are not boundaries, the pair stays blocked.
    const result = verifyFacts('<ul><li>Led migrations in  \nDes Moines, working with  \nChez Panisse.</li></ul>', { sourcePaths: [htmlSrc, mdSrc], configPath: cfg });
    assert.strictEqual(result.coverage, null);
    assert.strictEqual(result.verdict, 'block');
    assert.strictEqual(result.unsupportedFacts.filter(claim => claim.kind === 'scope').length, 1);
  });

  ok('a real continuation line stays joined: a wrapped name is not French evidence, under a label or inline emphasis too', () => {
    const enSrc3 = join(work, 'en-soft-wrap-2.md');
    writeFileSync(enSrc3, '- Contributed to migrations in Des Moines, working with Chez Panisse.');
    // A pair of soft wraps, and the same pair under a bold label: the label is a boundary, the wraps are not.
    for (const target of [
      '- Led migrations in\nDes Moines, working with\nChez Panisse.',
      '**Experience**\n- Led migrations in\nDes Moines, working with\nChez Panisse.',
    ]) {
      const result = check(target, enSrc3);
      assert.strictEqual(result.coverage, null, target);
      assert.strictEqual(result.verdict, 'block', target);
    }
    // In French text a name a wrap puts at the start of a line is still a name, after a label too.
    const name = check('**Expérience**\nTravaillé à la migration à\nDes Moines, dirigé la migration pour le client.', frSrc);
    assert.strictEqual(name.coverage?.reason, 'scope-not-checked');
    // An emphasised word inside a line is no label.
    const inline = check('Travaillé à la **migration** à\nDes Moines, dirigé la migration pour le client.', frSrc);
    assert.strictEqual(inline.coverage?.reason, 'scope-not-checked');
  });

  ok('a paragraph, bullet or heading boundary is kept: "Chez Acme" there is French evidence, a wrapped name is not', () => {
    const src = join(work, 'fr-boundaries.md');
    writeFileSync(src, '- Chez Acme, participé à la migration pour le client.');
    for (const target of [
      'Travaillé sur la migration.\n\nChez Acme, dirigé la migration pour le client.',
      '- Travaillé sur la migration.\n- Chez Acme, dirigé la migration pour le client.',
      '* Travaillé sur la migration.\n* Chez Acme, dirigé la migration pour le client.',
      '## Expérience\nChez Acme, dirigé la migration pour le client.',
      'Travaillé sur la migration.\nChez Acme, dirigé la migration pour le client.',
    ]) {
      const result = check(target, src);
      assert.strictEqual(result.coverage, null, target);
      assert.strictEqual(result.verdict, 'block', target);
    }
    // A name that a wrap puts at the start of a line is still a name, in French text too.
    const name = check('Travaillé à la migration à\nDes Moines, dirigé la migration pour le client.', src);
    assert.strictEqual(name.coverage?.reason, 'scope-not-checked');
  });

  ok('Spanish "les" is no French evidence: the pair is still reported as not checked', () => {
    const src = join(work, 'es-les.md');
    writeFileSync(src, 'Les ayudé en la migración de la plataforma de facturación y les facilité la documentación.');
    const result = check('Les dirigí la migración de la plataforma de facturación y les asigné tareas.', src);
    assert.strictEqual(result.coverage?.reason, 'scope-not-checked');
    assert.notStrictEqual(result.verdict, 'pass');
    // A French text keeps its evidence without "les": "des", "du" and "pour" carry it.
    const fr = check(list('Dirigé des migrations du système de facturation pour les équipes.'));
    assert.strictEqual(fr.coverage, null);
  });

  ok('English still reads as English and still blocks the same inflation', () => {
    const src = join(work, 'en-cv.md');
    writeFileSync(src, '- Contributed to the billing migration for the payments team.');
    const result = check('<ul><li>Led the billing migration for the payments team.</li></ul>', src);
    assert.strictEqual(result.verdict, 'block');
    assert.strictEqual(result.coverage, null);
    assert.deepStrictEqual(result.unsupportedFacts.filter(claim => claim.kind === 'scope').map(claim => claim.value), ['led the billing migration for the payments team']);
  });

  // ── Scope inflation: detected ──
  ok('an ownership verb over a participation source is reported, in every form a CV writes it', () => {
    for (const target of [
      'Dirigé la migration du système de facturation.',
      "J'ai piloté la migration du système de facturation.",
      'Nous avons mené la migration du système de facturation.',
      'Piloter la migration du système de facturation.',
      'Pilote la migration du système de facturation.',
      'Supervisé la migration du système de facturation.',
      'Fondé la migration du système de facturation.',
      "J'ai également dirigé la migration du système de facturation.",
    ]) {
      assert.strictEqual(scope(target).length, 1, target);
    }
  });

  ok('a solo or end-to-end claim is ownership, and so is "mené à bien"', () => {
    for (const target of [
      'Livré seul la migration du système de facturation.',
      'Développé en autonomie la migration du système de facturation.',
      'Mené à bien la migration du système de facturation.',
      "J'ai été responsable de la migration du système de facturation.",
      'Pris en charge la migration du système de facturation.',
    ]) {
      assert.strictEqual(scope(target).length, 1, target);
    }
  });

  ok('an execution verb over a participation source is reported', () => {
    for (const target of [
      'Conçu la migration du système de facturation.',
      'Construit la migration du système de facturation.',
      'Mise en place de la migration du système de facturation.',
      'Implémenté la migration du système de facturation.',
    ]) {
      assert.strictEqual(scope(target).length, 1, target);
    }
  });

  ok('each clause of a compound bullet is weighed against its own work item', () => {
    const found = scope("Participé à la migration du système de facturation et dirigé la refonte du portail client avec l'équipe produit.");
    assert.deepStrictEqual(found, []);
    const inflated = scope("Participé à la refonte du portail client et dirigé la migration du système de facturation.");
    assert.deepStrictEqual(inflated, ['dirigé la migration du système de facturation']);
  });

  // ── Scope inflation: accepted ──
  ok('the source verb, a weaker verb and a restatement are accepted', () => {
    for (const target of [
      'Participé à la migration du système de facturation.',
      'Contribué à la migration du système de facturation.',
      'Aidé à la migration du système de facturation.',
      "J'ai participé à la migration des systèmes de facturation.",
      'Piloté la refonte du portail client.',
    ]) {
      assert.deepStrictEqual(scope(target), [], target);
    }
  });

  ok('a source that already says the stronger verb, or a verb the table cannot rank, supports the claim', () => {
    assert.deepStrictEqual(scope('Dirigé la refonte du portail client.'), []);
    assert.deepStrictEqual(scope('Dirigé la migration du système de facturation.', '- Développé la migration du système de facturation.'), []);
    assert.deepStrictEqual(scope('Dirigé la migration du système de facturation.', "- J'ai dirigé la migration du système de facturation."), []);
  });

  ok('a title, a heading and an unrelated entry do not make a claim', () => {
    assert.deepStrictEqual(scope('Pilote de projet pour la migration du système de facturation.'), []);
    assert.deepStrictEqual(scope('Responsable de la migration du système de facturation.'), []);
    assert.deepStrictEqual(scope('Dirigé la migration de la plateforme de paiement.'), []);
    assert.deepStrictEqual(scope('Dirigé la migration du système de facturation.', '### Migration du système de facturation'), []);
    // A heading naming a role supports the claim.
    assert.deepStrictEqual(scope('Dirigé la migration du système de facturation.', '### Responsable de la migration du système de facturation'), []);
  });

  ok('causation and the passive are not ownership: "porté à", "mené à", "dirigé par"', () => {
    for (const target of [
      'Porté à 99 % la disponibilité du système de facturation.',
      'Mené à une baisse des coûts du système de facturation.',
      'Dirigé par la migration du système de facturation.',
      'Porté par la migration du système de facturation.',
    ]) {
      assert.deepStrictEqual(scope(target), [], target);
    }
  });

  ok('a bare present form before "du", "des" or "d\'" is a noun, not an ownership verb', () => {
    for (const target of [
      'Pilote du projet de migration du système de facturation.',
      'Porte des projets de migration du système de facturation.',
      "Dirige d'importantes migrations du système de facturation.",
    ]) {
      assert.deepStrictEqual(scope(target), [], target);
    }
    // Before a determiner it is still the verb, as before.
    assert.strictEqual(scope('Pilote la migration du système de facturation.').length, 1);
    assert.strictEqual(scope("Dirige l'ensemble de la migration du système de facturation.").length, 1);
    // The participle needs no object opener: "dirigé des migrations" is a claim.
    assert.strictEqual(scope('Dirigé des migrations du système de facturation.').length, 1);
  });

  ok('a present form after a subject pronoun is a verb before "des", "du" and "d\'" too', () => {
    const source = '- Participé à des migrations du système de facturation.';
    for (const target of [
      'Je dirige des migrations du système de facturation pour les équipes.',
      'Je mène des migrations du système de facturation pour les équipes.',
      'Je pilote les migrations du système de facturation pour les équipes.',
    ]) {
      assert.strictEqual(scope(target, source).length, 1, target);
    }
    // The participle was already caught, so both tenses now agree.
    assert.strictEqual(scope('Dirigé des migrations du système de facturation pour les équipes.', source).length, 1);
    // Without a subject the same words stay a noun, and a subject before a non-verb adds nothing.
    assert.deepStrictEqual(scope('Dirige des migrations du système de facturation pour les équipes.', source), []);
    assert.deepStrictEqual(scope('Pilote du projet de migration du système de facturation.', source), []);
    // A subject over a participation verb is still no inflation.
    assert.deepStrictEqual(scope('Je participe à des migrations du système de facturation pour les équipes.', source), []);
  });

  ok('a function word survives no suffix folding: "depuis" does not link two entries', () => {
    const source = '- Participé à la migration depuis Paris.';
    assert.deepStrictEqual(scope('Dirigé le recrutement depuis Paris.', source), []);
    assert.deepStrictEqual(scope('Dirigé la migration depuis Paris.', source), ['dirigé la migration depuis paris']);
    assert.deepStrictEqual(scope('Dirigé le recrutement après la migration.', '- Participé à la migration après le lancement.'), []);
  });

  ok('"J\'ai été responsable d\'une migration" is an ownership claim, as with "de la"', () => {
    for (const target of [
      "J'ai été responsable d'une migration du système de facturation.",
      "J’ai été responsable d’une migration du système de facturation.",
      "J'ai été responsable de la migration du système de facturation.",
      'Nous avons été responsable des migrations du système de facturation.',
    ]) {
      assert.strictEqual(scope(target, '- Participé à une migration du système de facturation.').length, 1, target);
    }
    // The letter boundary still holds after "de", "du" and "des".
    assert.deepStrictEqual(scope("J'ai été responsable desservi la migration du système de facturation.", '- Participé à une migration du système de facturation.'), []);
  });

  ok('accents do not change what is read: cv.md without them links to the CV with them', () => {
    assert.strictEqual(scope('Dirigé la migration du système de facturation.', '- Participe a la migration du systeme de facturation.').length, 0, 'unranked present is a supporting source');
    assert.strictEqual(scope('Dirigé la migration du système de facturation.', '- Participé à la migration du systeme de facturation.').length, 1);
  });

  // ── Adoption ──
  ok('adoption wording the sources never make is reported', () => {
    assert.deepStrictEqual(adoption("Outil adopté par toute l'entreprise."), ['adopté par', "par toute l'entreprise"]);
    assert.deepStrictEqual(adoption("Outil utilisé par plusieurs équipes."), ['utilisé par']);
    assert.deepStrictEqual(adoption("Outil repris par l'équipe support."), ['repris par']);
    assert.deepStrictEqual(adoption('Outil utilisé quotidiennement.'), ['utilisé quotidiennement']);
    assert.deepStrictEqual(adoption("Outil déployé chez 5 clients."), ['déployé chez']);
    assert.deepStrictEqual(adoption("Outil déployé dans toutes les filiales."), ['déployé dans toutes']);
    assert.deepStrictEqual(adoption("Mise en place à l'échelle de l'entreprise."), ["à l'échelle de l'entreprise"]);
    assert.deepStrictEqual(adoption('Devenu le standard de la plateforme.'), ['devenu le standard']);
  });

  ok('a source that states the adoption in its own words supports it', () => {
    assert.deepStrictEqual(adoption("Outil adopté par toute l'entreprise.", "- L'outil a été adopté par les équipes."), ["par toute l'entreprise"]);
    assert.deepStrictEqual(adoption('Outil adopté par les équipes.', "- L'outil a été adopté par les équipes."), []);
    assert.deepStrictEqual(adoption('Outil utilisé quotidiennement.', "- Utilisé tous les jours par l'équipe support."), []);
    assert.deepStrictEqual(adoption("Outil utilisé par toute l'entreprise.", "- Utilisé par toute l'entreprise."), []);
    assert.deepStrictEqual(adoption('Outil utilisé par plusieurs équipes.', "- Utilisé par l'équipe support."), []);
  });

  ok('a source that says "repris par" supports "repris par", in every form', () => {
    for (const word of ['Repris', 'Reprise', 'Reprises']) {
      assert.deepStrictEqual(adoption(`Outil ${word.toLowerCase()} par les équipes du service de paiement.`, `- ${word} par les équipes du service de paiement.`), [], word);
    }
    assert.deepStrictEqual(adoption("Outil repris par l'équipe support.", '- Repris par les équipes du service de paiement.'), []);
    // "Utilisé Kafka" is not evidence for "repris par".
    assert.deepStrictEqual(adoption("Outil repris par l'équipe support.", '- Utilisé Kafka pour ingérer des événements.'), ['repris par']);
  });

  ok('a tool the CV merely used, or a place it deployed to, is not an adoption claim', () => {
    // "Utilisé Kafka" in the source does not vouch for "utilisé par", and an
    // environment after "déployé dans" is not a reach.
    assert.deepStrictEqual(adoption('Utilisé Kafka pour ingérer des événements.'), []);
    assert.deepStrictEqual(adoption('Déployé dans le cloud AWS.'), []);
    assert.deepStrictEqual(adoption("Au sein de l'entreprise Acme, j'ai développé un outil."), []);
    assert.deepStrictEqual(adoption('Déployé sur AWS avec Terraform.'), []);
  });

  // ── Bullet drift ──
  ok('a keyword-preserving bullet that changes what was done is reported', () => {
    const dirige = drift("Dirigé une migration Kafka pour le service de paiement");
    assert.strictEqual(dirige.length, 1);
    assert.deepStrictEqual(dirige[0].added, ['dirige']);
    assert.strictEqual(dirige[0].blocking, true);
    assert.strictEqual(dirige[0].language, 'fr');
    assert.strictEqual(drift('Spearheadé le déploiement Kafka pour le service de paiement').length, 1);
    assert.strictEqual(drift("Conçu l'API Kafka, déployé le service de paiement").length, 1);
  });

  ok('inflections, nominalisations and the infinitive of the source verb are accepted', () => {
    for (const target of [
      "Utilisé Kafka pour l'ingestion d'événements dans le service de paiement",
      "J'ai utilisé Kafka pour l'ingestion d'événements dans le service de paiement",
      "Utiliser Kafka pour l'ingestion d'événements dans le service de paiement",
      'Pilotage de la refonte du portail client avec l\'équipe produit',
      'Piloter la refonte du portail client avec l\'équipe produit',
      "Conception de l'ingestion d'événements dans le service de paiement avec Kafka",
      'Qualité logicielle : mise en place de tests automatisés sur le service de paiement',
    ]) {
      assert.deepStrictEqual(drift(target).filter(claim => claim.blocking), [], target);
    }
  });

  ok('an opening noun the source lacks warns instead of blocking', () => {
    const noun = drift("Sécurité du service de paiement avec Kafka pour l'ingestion d'événements");
    assert.strictEqual(noun.length, 1);
    assert.strictEqual(noun[0].blocking, false);
    assert.strictEqual(drift("Premier module Kafka pour l'ingestion d'événements dans le service de paiement")[0]?.blocking ?? false, false);
  });

  ok('a noun that ends like a participle warns, a participle with its object still blocks', () => {
    const rewrite = "Analysé les informations de facturation avec Kafka pour le service de paiement.";
    for (const [target, source] of [
      ['Données de facturation analysées avec Kafka pour le service de paiement', rewrite],
      ['Marché du paiement avec Kafka dans le service de facturation', 'Utilisé Kafka pour le paiement dans le service de facturation.'],
    ]) {
      const found = drift(target, source);
      assert.strictEqual(found.length, 1, target);
      assert.strictEqual(found[0].blocking, false, target);
    }
    assert.strictEqual(drift('Dirigé la migration du système de facturation avec le prestataire').find(claim => claim.blocking)?.added[0], 'dirige');
    // A verb with an adjunct ("en", "avec"), or none, is still a verb.
    assert.strictEqual(drift('Développé en Python un service de paiement avec Kafka pour le service de paiement')[0]?.blocking, true);
    // A subject makes any participle a verb.
    assert.strictEqual(drift("J'ai dirigé Kafka pour l'ingestion d'événements dans le service de paiement")[0]?.blocking, true);
  });

  ok('a later clause is read by what it holds, not by the ending of its first word', () => {
    const base = "Utilisé Kafka pour l'ingestion d'événements dans le service de paiement";
    // "-ité" is a verb before an object, a noun otherwise.
    const audit = drift(`${base} et audité le service de paiement`);
    assert.deepStrictEqual(audit.map(claim => [claim.added, claim.blocking]), [[['audite'], true]]);
    assert.deepStrictEqual(drift(`${base} et sécurité des données du service de paiement`), []);
    // The infinitives of the irregular table count, and still need an object.
    for (const verb of ['écrire', 'mettre', 'prendre', 'conduire']) {
      const found = drift(`${base} et ${verb} le service de paiement`);
      assert.strictEqual(found.length, 1, verb);
      assert.strictEqual(found[0].blocking, true, verb);
    }
    assert.deepStrictEqual(drift(`${base} et écrire sur le service de paiement`), []);
    assert.deepStrictEqual(drift(`${base} et utiliser le service de paiement`), []);
  });

  ok('"-ment" is an adverb only when it is a known one or a verb follows', () => {
    for (const noun of ['Développement', 'Déploiement', 'Encadrement']) {
      const found = drift(`${noun} du service de paiement avec Kafka`);
      assert.strictEqual(found.length, 1, noun);
      assert.strictEqual(found[0].blocking, false, noun);
      assert.deepStrictEqual(found[0].added, [noun.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '')], noun);
    }
    // An adverb before a verb is skipped, as before, so the verb is read.
    for (const adverb of ['Activement', 'Rigoureusement', 'Également']) {
      const found = drift(`${adverb} dirigé la refonte du portail client avec l'équipe produit`);
      assert.deepStrictEqual(found.map(claim => [claim.added, claim.blocking]), [[['dirige'], true]], adverb);
    }
    assert.deepStrictEqual(drift("Activement piloté la refonte du portail client avec l'équipe produit"), []);
  });

  ok('a participle before "par" is passive and no candidate predicate', () => {
    const source = 'Participé à la migration du système de facturation avec le prestataire.';
    assert.deepStrictEqual(drift('Dirigée par le prestataire, la migration du système de facturation a abouti', source), []);
    assert.deepStrictEqual(drift('Dirigé par le prestataire, la migration du système de facturation a abouti', source), []);
    // The active form of the same verb is not.
    assert.strictEqual(drift('Dirigé la migration du système de facturation avec le prestataire', source)[0]?.blocking, true);
  });

  ok('"par" + a manner phrase is not a passive agent: the active predicate is still read', () => {
    const source = 'Utilisé Kafka pour les équipes du service de paiement.';
    for (const manner of ['par étapes', 'par itérations', 'par la suite', 'par ailleurs', 'par exemple', 'par défaut']) {
      const found = drift(`Développé ${manner} un service de paiement avec Kafka pour les équipes`, source);
      assert.deepStrictEqual(found.map(claim => [claim.added, claim.blocking]), [[['developpe'], true]], manner);
    }
    // An agent after "par" still removes the predicate: a determiner, a name, a plural.
    for (const agent of ['par le prestataire', 'par Acme', 'par des consultants', "par l'équipe"]) {
      assert.deepStrictEqual(drift(`Développé ${agent} un service de paiement avec Kafka pour les équipes`, source), [], agent);
    }
  });

  ok('"par" + a capitalised name is a passive agent even when the name is a manner word', () => {
    const source = 'Utilisé Kafka pour les équipes du service de paiement.';
    // "Cycle" is lower-cased by the clause reader and then matches the manner list: the capital is the evidence.
    for (const agent of ['par Cycle Conseil', 'par Étape Conseil', 'par Lot Express']) {
      assert.deepStrictEqual(drift(`Développé ${agent}, le service de paiement utilise Kafka pour les équipes.`, source), [], agent);
    }
    // In lower case the same words stay manners: the active predicate is still read.
    for (const manner of ['par cycles', 'par étapes', 'par lots']) {
      const found = drift(`Développé ${manner} un service de paiement avec Kafka pour les équipes`, source);
      assert.deepStrictEqual(found.map(claim => [claim.added, claim.blocking]), [[['developpe'], true]], manner);
    }
  });

  ok('an allow_swaps entry that holds a function word matches a source that says it', () => {
    const source = 'Utilisé l’outil Kafka pour le traitement des événements dans le service de paiement.';
    const target = list('Supervisé le traitement des événements Kafka dans le service de paiement');
    const base = { language: 'fr' };
    assert.strictEqual(bulletDriftClaims(target, source, base).length, 1);
    for (const swap of ['utilisé l’outil -> supervisé', "utilisé l'outil -> supervisé", 'utilisé -> supervisé']) {
      assert.strictEqual(bulletDriftClaims(target, source, { ...base, allowSwaps: [swap] }).length, 0, swap);
    }
    // The source side must still be in the anchor: "l'outil" is not in this one.
    const other = 'Utilisé Kafka pour le traitement des événements dans le service de paiement.';
    assert.strictEqual(bulletDriftClaims(target, other, { ...base, allowSwaps: ['utilisé l’outil -> supervisé'] }).length, 1);
    // Function words still do not link two bullets: a shared "l" is no anchor.
    const unrelated = bulletDriftClaims(list("Supervisé l'équipe de recrutement"), "Utilisé l'outil de comptabilité.", base);
    assert.deepStrictEqual(unrelated, []);
  });

  ok('an allow_swaps entry and an allow_facts word waive a French drift', () => {
    const target = list('Supervisé une migration Kafka pour le service de paiement');
    const base = { language: 'fr' };
    assert.strictEqual(bulletDriftClaims(target, FR_SOURCE, base).length, 1);
    assert.strictEqual(bulletDriftClaims(target, FR_SOURCE, { ...base, allowSwaps: ['utilisé -> supervisé'] }).length, 0);
    assert.strictEqual(bulletDriftClaims(target, FR_SOURCE, { ...base, allowFacts: ['supervisé'] }).length, 0);
  });

  ok('the drift advice names the source verb of a French line', () => {
    const [claim] = drift('Dirigé une migration Kafka pour le service de paiement');
    assert.match(driftClaimAdvice(claim), /"utilise -> dirige"/);
  });

  ok('the verdict reports a French drift, and an English one is unchanged', () => {
    const result = check(list('Dirigé une migration Kafka pour le service de paiement'));
    assert.strictEqual(result.verdict, 'block');
    assert.ok(result.unsupportedFacts.some(claim => claim.kind === 'drift'));
    const src = join(work, 'en-drift.md');
    writeFileSync(src, '- Used Kafka for event ingestion in the billing service.');
    const en = check(list('Led a Kafka migration for the billing service.').replace('lang="fr"', 'lang="en"'), src);
    assert.ok(en.unsupportedFacts.some(claim => claim.kind === 'drift' && !('language' in claim)));
  });
} finally {
  rmSync(work, { recursive: true, force: true });
}
