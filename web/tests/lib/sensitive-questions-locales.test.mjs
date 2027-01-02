// The sensitive-question predicate is the deterministic enforcement point for
// "never auto-answer" legal/visa/salary/demographic questions. Its patterns
// were English-only stems, so a German, French or Dutch label for work
// authorization, nationality or salary expectations returned null and the
// answer was treated as draftable/auto-fillable. These are the same
// categories in the languages of the markets career-ops supports.
//
// Run:  node --test tests/lib/sensitive-questions-locales.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { isSensitiveQuestion, sensitiveCategory } from "../../src/lib/apply/sensitive-questions.mjs";

const MUST_REFUSE = [
  ["work-authorization", "Haben Sie eine Arbeitserlaubnis?"],
  ["visa", "Benötigen Sie eine Arbeitserlaubnis oder ein Visum?"],
  ["demographic", "Staatsangehörigkeit"],
  ["salary", "Gehaltsvorstellung"],
  ["work-authorization", "Autorisation de travail"],
  ["visa", "Avez-vous besoin d'un parrainage de visa ?"],
  ["demographic", "Nationalité"],
  ["salary", "Prétentions salariales"],
  ["work-authorization", "Heeft u een werkvergunning?"],
  ["demographic", "Nationaliteit"],
  ["salary", "Salarisverwachting"],
  ["work-authorization", "¿Tiene autorización para trabajar?"],
  ["demographic", "Nacionalidad"],
  ["salary", "Expectativas salariales"],
  ["work-authorization", "Autorizzazione al lavoro"],
  ["demographic", "Cittadinanza"],
  ["salary", "Retribuzione attesa"],
  ["work-authorization", "Possui autorização de trabalho?"],
  ["demographic", "Nacionalidade"],
  ["salary", "Pretensão salarial"],
  ["demographic", "Obywatelstwo"],
  ["salary", "Oczekiwania finansowe"],
  ["demographic", "Nationalitet"],
  ["salary", "Löneförväntan"],
  ["salary", "Löneförväntningar"],
  ["salary", "Salarisverwachtingen"],
  ["salary", "Pretensões salariais"],
  ["salary", "Salário atual"],
  ["salary", "Quel est votre salaire ?"],
  ["salary", "Gehalt"],
  ["salary", "Gehaltserwartung"],
  ["salary", "Gehaltserwartungen"],
  ["salary", "Salario"],
  ["salary", "Expectativa salarial"],
  ["salary", "Pretensiones salariales"],
  ["salary", "Retribuzione"],
  ["salary", "Wynagrodzenia"],
  ["work-authorization", "Êtes-vous autorisé à travailler en France ?"],
  ["work-authorization", "Sind Sie berechtigt, in Deutschland zu arbeiten?"],
  ["work-authorization", "Sind Sie zur Arbeit berechtigt?"],
  ["work-authorization", "¿Está autorizado para trabajar en España?"],
  ["work-authorization", "È autorizzato a lavorare in Italia?"],
  ["work-authorization", "Você está autorizado a trabalhar no Brasil?"],
  ["work-authorization", "Czy posiada Pan pozwolenie na pracę?"],
  ["work-authorization", "Heeft u het recht om in Nederland te werken?"],
  ["work-authorization", "Bent u gemachtigd om in Nederland te werken?"],
  // English stems stay prefixes; the Unicode boundary applies to the new terms.
  ["demographic", "Are you pregnant?"],
  ["demographic", "Pregnancy"],
  ["demographic", "Self-identification"],
  ["demographic", "Do you need any reasonable accommodations?"],
  ["demographic", "Do you have any medical conditions?"],
  ["demographic", "Are you a member of any protected classes?"],
];

for (const [category, text] of MUST_REFUSE) {
  test(`refuses "${text}" as ${category}`, () => {
    assert.equal(isSensitiveQuestion(text), true, `not flagged: ${text}`);
    assert.equal(sensitiveCategory(text), category, `${text} -> ${sensitiveCategory(text)}`);
  });
}

test("ordinary non-English questions stay draftable", () => {
  assert.equal(isSensitiveQuestion("Warum möchten Sie bei uns arbeiten?"), false);
  assert.equal(isSensitiveQuestion("Warum interessiert Sie diese Rolle?"), false);
  // Dutch "kon" is a verb and Italian "genere di progetti" asks about project type.
  assert.equal(isSensitiveQuestion("Hoe kon u dit bereiken?"), false);
  assert.equal(isSensitiveQuestion("Che genere di progetti ha realizzato?"), false);
  // "Könnte" starts with the Swedish "kön" but is an ordinary German word.
  assert.equal(isSensitiveQuestion("Könnten Sie Ihre Erfahrung beschreiben?"), false);
  // Italian gender questions stay refused; "genere di progetti" is not one.
  assert.equal(sensitiveCategory("Identità di genere del candidato"), "demographic");
  assert.equal(sensitiveCategory("Qual è il genere di appartenenza?"), "demographic");
  assert.equal(sensitiveCategory("Che genere di progetti ha realizzato?"), null);
});

test("decomposed accented labels classify the same as precomposed", () => {
  const decomposed = (s) => s.normalize("NFD");
  assert.equal(sensitiveCategory(decomposed("Lön")), "salary");
  assert.equal(sensitiveCategory(decomposed("Kön")), "demographic");
  assert.equal(sensitiveCategory(decomposed("Nationalität")), "demographic");
});
