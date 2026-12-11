// tests/verify-cv-facts-french.test.mjs — verify-cv-facts.mjs on a French CV
// checked against a French cv.md (#8696).
//
// Three checks used to be skipped on a French document: the scope-verb check
// ("Participé à" rewritten as "Dirigé"), the adoption check ("adopté par toute
// l'entreprise" with nothing in cv.md behind it) and the bullet-drift check.
// scopeLanguage() returned null for French, so verifyFacts reported a coverage
// warning instead of reading the document, and the agent flow treats a warning
// as passing. Each case below runs the French CV and, where it has one, the
// English CV that says the same thing.
//
// All names and figures are synthetic.
import { pass, fail, rmSync } from './helpers.mjs';
import assert from 'node:assert';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { verifyFacts } from '../verify-cv-facts.mjs';

const ok = (name, fn) => { try { fn(); pass(name); } catch (e) { fail(`${name} — ${e.message}`); } };

const FR_SOURCE = `# Camille Durand

## Expérience

### Exemple Tech
**Ingénieur backend**
mars 2021 - aujourd'hui

- Participé à la migration du système de facturation, contribué au basculement de la base de données.
- Contribué à certaines fonctionnalités de l'outil interne.
- 5 ans d'expérience backend, encadré une équipe de 12 ingénieurs.
`;

const EN_SOURCE = `# Camille Durand

## Experience

### Example Tech
**Backend Engineer**
Mar 2021 - Present

- Contributed to the billing system migration, contributed to the database cutover.
- Contributed to some features of the internal tool.
- 5 years of backend experience, led a team of 12 engineers.
`;

const FR_BULLETS = [
  'Participé à la migration du système de facturation, contribué au basculement de la base de données.',
  "Contribué à certaines fonctionnalités de l'outil interne.",
  "5 ans d'expérience backend, encadré une équipe de 12 ingénieurs.",
];
const EN_BULLETS = [
  'Contributed to the billing system migration, contributed to the database cutover.',
  'Contributed to some features of the internal tool.',
  '5 years of backend experience, led a team of 12 engineers.',
];

const cv = (period, bullets, { lang = 'fr', company = 'Exemple Tech', role = 'Ingénieur backend' } = {}) => `<html lang="${lang}"><body><div class="job"><span class="job-company">${company}</span><span class="job-role">${role}</span><span class="job-period">${period}</span><ul>${bullets.map(b => `<li>${b}</li>`).join('')}</ul></div></body></html>`;

const frCv = ({ period = 'mars 2021 - aujourd\'hui', bullets = FR_BULLETS } = {}) => cv(period, bullets);
const enCv = ({ period = 'Mar 2021 - Present', bullets = EN_BULLETS } = {}) => cv(period, bullets, { lang: 'en', company: 'Example Tech', role: 'Backend Engineer' });

const work = mkdtempSync(join(tmpdir(), 'cv-facts-fr-'));
const frSrc = join(work, 'fr-src.md');
const enSrc = join(work, 'en-src.md');
const cfg = join(work, 'cfg.json');
writeFileSync(frSrc, FR_SOURCE);
writeFileSync(enSrc, EN_SOURCE);
writeFileSync(cfg, '{}');
const check = (html, source = frSrc) => verifyFacts(html, { sourcePaths: [source], configPath: cfg });
const facts = result => result.unsupportedFacts.map(({ kind, value }) => `${kind}: ${value}`);
const advisories = result => (result.advisoryFacts ?? []).map(({ kind, value }) => `${kind}: ${value}`);
const sourceWith = (name, text) => {
  const path = join(work, name);
  writeFileSync(path, text);
  return path;
};

try {
  console.log('\nverify-cv-facts — a French CV is read, not reported as unchecked');

  ok('the unchanged CV passes in both languages, with nothing left unchecked', () => {
    const fr = check(frCv());
    assert.strictEqual(fr.verdict, 'pass', JSON.stringify(facts(fr)));
    assert.strictEqual(fr.coverage, null, 'a French CV must no longer print "not checked"');
    const en = check(enCv(), enSrc);
    assert.strictEqual(en.verdict, 'pass');
    assert.strictEqual(en.coverage, null);
  });

  ok('a participation rewritten as ownership blocks', () => {
    const bullets = [
      'Dirigé la migration du système de facturation, livré seul le basculement de la base de données.',
      "Fondé l'outil interne.",
      FR_BULLETS[2],
    ];
    const fr = check(frCv({ bullets }));
    assert.strictEqual(fr.verdict, 'block');
    assert.deepStrictEqual(facts(fr), [
      'scope: dirigé la migration du système de facturation',
      'scope: livré seul le basculement de la base de données',
      "scope: fondé l'outil interne",
    ]);
  });

  ok('a same-tier verb is not a scope finding', () => {
    // Participation -> participation, execution -> execution: a rewording the
    // source allows, so the scope check stays quiet. The drift check may still
    // hint at the new verb, and a hint never blocks.
    const sameTier = check(frCv({ bullets: [
      'Contribué à la migration du système de facturation, contribué au basculement de la base de données.',
      FR_BULLETS[1],
      FR_BULLETS[2],
    ] }));
    assert.deepStrictEqual(facts(sameTier), []);
    assert.strictEqual(sameTier.verdict, 'pass');
    const execution = check(frCv({ bullets: [
      'Développé la migration du système de facturation, contribué au basculement de la base de données.',
      FR_BULLETS[1],
      FR_BULLETS[2],
    ] }), sourceWith('fr-exec.md', FR_SOURCE.replace('Participé à la migration', 'Développé la migration')));
    assert.deepStrictEqual(facts(execution), [], 'tier 2 against tier 2 is not inflation');
  });

  ok('a reworded object keeps the verdict', () => {
    for (const bullet of [
      "Participé à la migration du système de facturation avec l'équipe finance, contribué au basculement de la base de données.",
      'Participé à la migration du système de facturation, puis contribué au basculement de la base de données.',
    ]) {
      assert.deepStrictEqual(facts(check(frCv({ bullets: [bullet, FR_BULLETS[1], FR_BULLETS[2]] }))), [], bullet);
    }
  });

  ok('an unsourced adoption claim warns', () => {
    const result = check(frCv({ bullets: [FR_BULLETS[0], FR_BULLETS[1], FR_BULLETS[2]] }));
    assert.deepStrictEqual(advisories(result), []);
    // The source says the tool was founded, so the ownership verb is not the
    // finding here: the adoption claim is.
    const claimed = check(frCv({ bullets: [
      FR_BULLETS[0],
      "Fondé l'outil interne, adopté par toute l'entreprise.",
      FR_BULLETS[2],
    ] }), sourceWith('fr-founded.md', FR_SOURCE.replace(
      "Contribué à certaines fonctionnalités de l'outil interne.",
      "Fondé l'outil interne.",
    )));
    assert.ok(advisories(claimed).includes('adoption: adopté par'), JSON.stringify(advisories(claimed)));
    assert.ok(advisories(claimed).includes("adoption: toute l'entreprise"));
    assert.strictEqual(claimed.verdict, 'warn', 'an adoption claim warns; it does not block');
  });

  ok('an adoption claim the source supports is silent', () => {
    const src = sourceWith('fr-adopt.md', FR_SOURCE.replace(
      "Contribué à certaines fonctionnalités de l'outil interne.",
      "Fondé l'outil interne, adopté par toute l'entreprise, utilisé quotidiennement.",
    ));
    const result = check(frCv({ bullets: [
      FR_BULLETS[0],
      "Fondé l'outil interne, adopté par toute l'entreprise.",
      FR_BULLETS[2],
    ] }), src);
    assert.deepStrictEqual(advisories(result), []);
    assert.strictEqual(result.verdict, 'pass', JSON.stringify(facts(result)));
  });

  ok('a changed verb outside the scope table is a hint, never a block', () => {
    const result = check(frCv({ bullets: [
      'Négocié la migration du système de facturation.',
      FR_BULLETS[1],
      FR_BULLETS[2],
    ] }));
    assert.deepStrictEqual(facts(result), []);
    assert.ok(advisories(result).some(entry => entry.startsWith('drift: négocié')), JSON.stringify(advisories(result)));
    assert.strictEqual(result.verdict, 'warn');
  });

  ok('a French CV written without accents is still read', () => {
    const bullets = [
      'Dirige la migration du systeme de facturation et du basculement de la base de donnees.',
      "Contribue a certaines fonctionnalites de l'outil interne.",
      "5 ans d'experience backend, encadre une equipe de 12 ingenieurs.",
    ];
    const result = check(frCv({ bullets }));
    assert.strictEqual(result.verdict, 'block');
    assert.ok(facts(result).some(claim => claim.startsWith('scope: dirige la migration')), JSON.stringify(facts(result)));
  });

  ok('French counts are checked like English ones', () => {
    const result = check(frCv({ bullets: [
      FR_BULLETS[0],
      FR_BULLETS[1],
      "8 ans d'expérience backend, encadré une équipe de 30 ingénieurs.",
    ] }));
    assert.strictEqual(result.verdict, 'block');
    assert.deepStrictEqual([...result.invented].sort(), ['30 engineers', '8 years']);
  });

  ok('French date spellings compare by value', () => {
    for (const period of [
      "mars 2021 - aujourd'hui",
      'mars 2021 - présent',
      'mars 2021 – Présent',
      'Mars 2021 - Aujourd’hui',
      'mars 2021 - en cours',
      '2021 - aujourd\'hui',
    ]) {
      const result = check(frCv({ period }));
      assert.deepStrictEqual(facts(result), [], period);
      assert.strictEqual(result.coverage, null, period);
    }
    // A different month, a different year, or an end date the source lacks.
    for (const period of ['avril 2021 - aujourd\'hui', 'mars 2019 - aujourd\'hui', 'mars 2021 - juin 2023']) {
      assert.deepStrictEqual(facts(check(frCv({ period }))), [`employment-dates: exemple tech: ${period.toLowerCase()}`], period);
    }
  });

  console.log('\nverify-cv-facts — the parts of a French bullet the check has to get past');

  const para = (sentence) => `<html lang="fr"><body><p>${sentence}</p></body></html>`;
  const srcOf = (name, text) => sourceWith(name, `# Camille Durand\n\n## Expérience\n\n### Exemple Tech\n**Ingénieur backend**\nmars 2021 - aujourd'hui\n\n- ${text}\n`);

  ok('a subject and its auxiliary are read past', () => {
    // "J'ai dirigé" used to be read as the word "J", so the paragraph passed.
    const result = verifyFacts(
      para("J’ai dirigé la migration du système de facturation pour cette équipe."),
      { sourcePaths: [srcOf('fr-jai.md', 'Participé à la migration du système de facturation pour cette équipe.')], configPath: cfg },
    );
    assert.strictEqual(result.verdict, 'block');
    assert.ok(facts(result).some(claim => claim.startsWith('scope:') && claim.includes('dirigé')), JSON.stringify(facts(result)));
  });

  ok('a source that opens with "J’ai participé" does not vouch for ownership', () => {
    const result = check(frCv({ bullets: [
      'Dirigé la migration du système de facturation pour cette équipe.',
      FR_BULLETS[1],
      FR_BULLETS[2],
    ] }), srcOf('fr-jai-src.md', "J'ai participé à la migration du système de facturation pour cette équipe."));
    assert.strictEqual(result.verdict, 'block');
    assert.ok(facts(result).some(claim => claim.startsWith('scope: dirigé')), JSON.stringify(facts(result)));
  });

  ok('a coordinator before an accented verb still splits the clause', () => {
    // The boundary after "dirigé" is a Unicode letter test: "\b" is ASCII and
    // does not fire there, which left the source as one participation clause and
    // blocked a truthful bullet.
    const result = check(frCv({ bullets: [
      'Dirigé la refonte des paiements pour cette équipe.',
      FR_BULLETS[1],
      FR_BULLETS[2],
    ] }), sourceWith('fr-et.md', FR_SOURCE.replace(FR_BULLETS[0], 'Participé à la migration du système de facturation et dirigé la refonte des paiements pour cette équipe.')));
    assert.deepStrictEqual(facts(result), []);
    assert.strictEqual(result.verdict, 'pass', JSON.stringify(advisories(result)));
  });

  ok('a coordinator before an unaccented present-tense verb still splits the clause', () => {
    // Folding a participle lands on the present tense, so "dirige" is the same
    // verb as "dirigé". Without the folded spellings in the split, the source
    // stayed one participation clause and blocked a truthful bullet.
    const result = check(frCv({ bullets: [
      'Dirigé la refonte des paiements pour cette équipe.',
      FR_BULLETS[1],
      FR_BULLETS[2],
    ] }), sourceWith('fr-et-present.md', FR_SOURCE.replace(FR_BULLETS[0], 'Participe a la migration du systeme de facturation et dirige la refonte des paiements pour cette equipe.')));
    assert.deepStrictEqual(facts(result), []);
    assert.strictEqual(result.verdict, 'pass', JSON.stringify(advisories(result)));
  });

  ok('a clause that opens with a bare subject pronoun is read by its verb', () => {
    // "Je participe" used to open with the word "je", which read as no verb at
    // all and gave the clause an Infinity tier: it then vouched for any
    // ownership claim built on the same object.
    const blocked = check(frCv({ bullets: [
      'Dirigé la migration du système de facturation pour cette équipe.',
      FR_BULLETS[1],
      FR_BULLETS[2],
    ] }), srcOf('fr-je-participe.md', 'Je participe à la migration du système de facturation pour cette équipe.'));
    assert.ok(facts(blocked).some(claim => claim.startsWith('scope:') && claim.includes('dirigé')), JSON.stringify(facts(blocked)));

    // Same verb, same tier: the source makes the claim the bullet makes.
    const allowed = check(frCv({ bullets: [
      'Dirigé la migration du système de facturation pour cette équipe.',
      FR_BULLETS[1],
      FR_BULLETS[2],
    ] }), srcOf('fr-je-dirige.md', 'Je dirige la migration du système de facturation pour cette équipe.'));
    assert.deepStrictEqual(facts(allowed).filter(claim => claim.startsWith('scope:')), []);
  });

  ok('a reach phrase that opens on an accented word is still checked', () => {
    // \b is ASCII and does not fire before "à", so this phrasing escaped the
    // adoption check entirely, with nothing in the source behind it.
    const result = check(frCv({ bullets: [
      FR_BULLETS[0],
      "Fondé un outil interne à l'échelle de l'entreprise.",
      FR_BULLETS[2],
    ] }), srcOf('fr-reach-accent.md', 'Fondé un outil interne pour cette entreprise.'));
    assert.ok(advisories(result).some(entry => entry.startsWith('adoption:') && entry.includes('échelle')), JSON.stringify(advisories(result)));
  });

  ok('a document that mixes French and English is reported unchecked, not read as French', () => {
    // The French function words outnumber the English ones, so this used to
    // read as French: the English clause was never read and the report said the
    // checks ran.
    const result = check(frCv({ bullets: [
      'Dirige les équipes et des projets avec la direction.',
      'I led the team.',
      FR_BULLETS[1],
    ] }));
    assert.ok(result.coverage, 'a mixed document must not read as checked and clean');
    assert.strictEqual(result.coverage.reason, 'scope-not-checked');
    assert.match(result.coverage.message, /mixes more than one language/);
  });

  ok('one foreign bullet among four does not turn a French CV into a mixed one', () => {
    // The minority side has to be a material share: calling this document mixed
    // would trade a real French check for a warning.
    const result = check(frCv({ bullets: [...FR_BULLETS, 'Led the migration of the billing system.'] }));
    assert.strictEqual(result.coverage, null);
  });

  ok('an English job title in a short French CV does not make the document mixed', () => {
    // The role line and the bullet were the only statements that voted, so
    // "Head of Engineering" was half the evidence: the document read as mixed
    // and the scope, drift and adoption checks silently did not run (#8926
    // review). A title is metadata the template prints, not a sentence.
    const bullets = ['Dirigé la migration du système de facturation pour cette équipe.'];
    const french = check(cv('mars 2021 - aujourd\'hui', bullets));
    const titled = check(cv('mars 2021 - aujourd\'hui', bullets, { role: 'Head of Engineering' }));
    assert.strictEqual(french.coverage, null);
    assert.strictEqual(titled.coverage, null, 'an English title must not stop the French checks');
    assert.deepStrictEqual(
      advisories(titled).filter(entry => !entry.startsWith('title:')),
      advisories(french),
      'the English role changes nothing the checks read',
    );
  });

  ok('an English sentence whose capitalised words are not a title still votes', () => {
    // "with" sits between two capitalised words, the shape the title guard
    // looks for, but "Built with React." is a sentence: the guard dropped its
    // vote, so the document read as pure French and the checks ran on half of
    // it (#8926 review).
    const result = check(cv('mars 2021 - aujourd\'hui', [
      'Participé à la migration du système de facturation pour cette équipe.',
      'Built with React.',
    ]));
    assert.ok(result.coverage, 'a mixed document must not read as checked and clean');
    assert.strictEqual(result.coverage.reason, 'scope-not-checked');
    assert.match(result.coverage.message, /mixes more than one language/);
  });

  ok('a title that is not an engineering one is still metadata', () => {
    const bullets = ['Participé à la migration du système de facturation pour cette équipe.'];
    const titled = check(cv('mars 2021 - aujourd\'hui', bullets, { role: 'VP of Sales' }));
    assert.strictEqual(titled.coverage, null, 'a title is metadata, not a sentence');
  });

  ok('company-wide reach needs reach evidence, not a mention of the company', () => {
    const result = check(frCv({ bullets: [
      FR_BULLETS[0],
      "Fondé un outil interne pour toute l'entreprise.",
      FR_BULLETS[2],
    ] }), srcOf('fr-reach.md', 'Fondé un outil interne pour cette entreprise.'));
    assert.ok(advisories(result).includes("adoption: toute l'entreprise"), JSON.stringify(advisories(result)));
  });

  ok('object tokens compare with their accents folded', () => {
    const result = check(frCv({ bullets: [
      'Dirige le systeme pour cette equipe.',
      FR_BULLETS[1],
      FR_BULLETS[2],
    ] }), srcOf('fr-tokens.md', 'Participé au système pour cette équipe.'));
    assert.strictEqual(result.verdict, 'block');
    assert.ok(facts(result).some(claim => claim.startsWith('scope: dirige le systeme')), JSON.stringify(facts(result)));
  });

  ok('an ownership verb the issue names is read', () => {
    const result = check(frCv({ bullets: [
      'Mené la refonte des paiements.',
      FR_BULLETS[1],
      FR_BULLETS[2],
    ] }), srcOf('fr-mene.md', 'Participé à la refonte des paiements.'));
    assert.ok(facts(result).some(claim => claim.startsWith('scope: mené')), JSON.stringify(facts(result)));
  });

  ok('supervision is an ownership claim', () => {
    const result = check(frCv({ bullets: [
      'Supervisé la refonte des paiements.',
      FR_BULLETS[1],
      FR_BULLETS[2],
    ] }), srcOf('fr-supervise.md', 'Participé à la refonte des paiements.'));
    assert.ok(facts(result).some(claim => claim.startsWith('scope: supervisé')), JSON.stringify(facts(result)));
  });

  ok('aidé à and soutenu are participation, not ownership', () => {
    const src = srcOf('fr-aide.md', 'Aidé à la migration du système de facturation.');
    // A participation source does not vouch for an ownership verb.
    const blocked = check(frCv({ bullets: [
      'Dirigé la migration du système de facturation.',
      FR_BULLETS[1],
      FR_BULLETS[2],
    ] }), src);
    assert.ok(facts(blocked).some(claim => claim.startsWith('scope:') && claim.includes('dirigé')), JSON.stringify(facts(blocked)));
    // Participation rewritten as participation is not a scope finding.
    const participation = check(frCv({ bullets: [
      'Soutenu la migration du système de facturation.',
      FR_BULLETS[1],
      FR_BULLETS[2],
    ] }), src);
    assert.deepStrictEqual(facts(participation).filter(claim => claim.startsWith('scope:')), []);
  });

  ok('a declared French swap clears the drift hint', () => {
    const html = frCv({ bullets: [
      'Négocié la migration du système de facturation.',
      FR_BULLETS[1],
      FR_BULLETS[2],
    ] });
    const hinted = check(html);
    assert.ok(advisories(hinted).some(entry => entry.startsWith('drift: négocié')), JSON.stringify(advisories(hinted)));
    const allow = join(work, 'allow-swap.json');
    writeFileSync(allow, JSON.stringify({ allow_swaps: ['participé -> négocié'] }));
    const cleared = verifyFacts(html, { sourcePaths: [frSrc], configPath: allow });
    assert.deepStrictEqual(advisories(cleared), []);
    assert.strictEqual(cleared.verdict, 'pass');
  });

  console.log('\nverify-cv-facts — French is detected, the other market languages are not');

  const otherLanguage = (name, text) => {
    const src = sourceWith(`${name}.md`, `# Camille\n\n- ${text}\n`);
    return check(`<html lang="${name}"><body><ul><li>${text}</li></ul></body></html>`, src);
  };

  ok('Spanish, Portuguese, Italian and German keep the coverage warning', () => {
    for (const [name, text] of [
      ['es', 'Participé en la migración del sistema de facturación.'],
      ['pt', 'Participei da migração do sistema de faturamento.'],
      ['it', 'Ho partecipato alla migrazione del sistema di fatturazione.'],
      ['de', 'An der Migration des Abrechnungssystems beteiligt.'],
    ]) {
      const result = otherLanguage(name, text);
      assert.strictEqual(result.coverage?.reason, 'scope-not-checked', `${name}: ${JSON.stringify(result.coverage)}`);
      assert.match(result.coverage.message, /do not read/);
    }
  });

  ok('a French document with English sources names both languages', () => {
    const result = check(frCv(), enSrc);
    assert.strictEqual(result.coverage?.reason, 'scope-not-checked');
    assert.match(result.coverage.message, /The document is in French and its sources are in English/);
  });

  ok('the coverage sentence lists French among the languages the checks read', () => {
    const result = otherLanguage('es', 'Participé en la migración del sistema de facturación.');
    assert.match(result.coverage.message, /cover only English, French and Simplified Chinese/);
  });
} finally {
  rmSync(work, { recursive: true, force: true });
}
