/**
 * lib/role-clarity-fr.mjs — French language pack for role-clarity.mjs (#8208).
 *
 * Supplies the same pattern names as EN_PACK in role-clarity.mjs.
 * Every pattern uses Unicode letter/digit lookaround boundaries with the `u`
 * flag instead of ASCII-only `\b`, so words starting or ending in accented
 * letters (`être amené à`, `rattaché`, `équipe`, `évalué`, `échéances`) match
 * reliably at line edges and next to punctuation without matching mid-word
 * next to accented neighbours.
 *
 * Posting text is DATA: these patterns only match substrings and never choose
 * a code path.
 */

const WB_START = '(?<![\\p{L}\\p{M}0-9])';
const WB_END = '(?![\\p{L}\\p{M}0-9])';

/** Build a case-insensitive Unicode RegExp wrapped in Unicode word boundaries. */
function uw(source) {
  return new RegExp(`${WB_START}(?:${source})${WB_END}`, 'iu');
}

// Inclusive French suffixes: rattaché, rattachés, rattachée, rattachées, rattaché(e), rattaché·e, rattaché.e, rattaché-e, rattaché/e, plural forms.
const INCL_E = '(?:\\(e\\)s?|[·.\\-/]es?|es?|s)?';

// Determiners that introduce a French organizational unit (required so bare
// English/product terms like "Azure Service Bus" are never read as departments).
const FR_DETERMINER = "(?:au\\s+sein\\s+(?:du|de\\s+la|de\\s+l['’]|des|d['’]une?)|du|de\\s+la|de\\s+l['’]|des|au|aux|à\\s+la|à\\s+l['’]|le|la|les|l['’]|un|une|notre|nos|votre|vos|son|sa|ce|cette)";

const FR_UNIT_NOUN = '(?:pôle|équipe|direction|département|service|division|cellule|unité|squad|tribu|practice)';

// Generic marketing adjectives that do not name a concrete unit
// ("Rejoignez notre équipe dynamique !").
const VAGUE_UNIT_ADJ = "(?:dynamique|passionnée?s?|motivée?s?|soudée?s?|bienveillante?s?|jeune|humaine|existante?s?|actuelle?s?|dédiée?s?|pluridisciplinaire|multidisciplinaire|internationale|locale|agile|qui|dont|pour|dans|avec|sur|et|ou|en|à|au|aux|par|très|plus|travaillant|composée?s?|constituée?s?)";

const UNIT_AND_NAME = `${FR_UNIT_NOUN}\\s+(?:(?:de\\s+|des\\s+|du\\s+|d['’])(?!taille${WB_END})\\p{L}[\\p{L}\\p{M}\\w&/'-]*|(?!(?:${VAGUE_UNIT_ADJ}|de|des|du)${WB_END}|d['’])\\p{L}[\\p{L}\\p{M}\\w&/'-]*)`;

const NAMED_UNIT_AFTER_DET = `${FR_DETERMINER}(?:\\s+|(?<=['’]))${UNIT_AND_NAME}`;

// Placeholders that must not count as a named supervisor after a reporting phrase.
const SUPERVISOR_PLACEHOLDER = "(?:le|la|les|l['’]|un|une|du|de|des|au|aux|notre|votre|n\\/a|nc|tb[dca]|aucun|inconnu|non\\s+(?:précisé|communiqué|défini)|(?:à\\s+)?(?:définir|préciser))";

// Preposition tail for French ownership phrases ("de la", "du", "des", "de", "de l'", "d'").
// Elided forms require a following letter rather than WB_END after the apostrophe.
const FR_DE_PREP = `(?:(?:de\\s+la|de|du|des)${WB_END}|(?:de\\s+l|d)['’](?=[\\p{L}\\p{M}]))`;

export const FR_PACK = Object.freeze({
  code: 'fr',
  preserveNumberedPrefix: true,

  // --- 1. supervisor --------------------------------------------------------
  reportsTo: new RegExp(
    `${WB_START}(?:` +
      `(?:(?:directement\\s+)?rattaché${INCL_E}(?:\\s+directement)?\\s+(?:au|aux|à\\s+la|à\\s+l['’]|à)|` +
      `sous\\s+la\\s+(?:responsabilité|direction|supervision|conduite)\\s+(?:du|de\\s+la|de\\s+l['’]|des|de|d['’])|` +
      `sous\\s+l['’]autorité\\s+(?:du|de\\s+la|de\\s+l['’]|des|de|d['’])|` +
      `(?:vous\\s+)?(?:reportez|reporterez|reportant|rendez\\s+compte|rendrez\\s+compte|rendre\\s+compte)(?:\\s+directement)?\\s+(?:au|aux|à\\s+la|à\\s+l['’]|à))` +
      `[*_]*(?:\\s+|(?<=['’]))[*_]*|` +
      `(?:rattachement(?:\\s+hiérarchique)?|supérieur\\s+hiérarchique|manager\\s+direct|n\\+1)` +
      `[*_]*(?:\\s*[:–—][*_]*\\s*|\\s+-\\s*)[*_]*` +
    `)(?:(?:le|la|les|l['’]|notre|votre|un|une)\\s+)?(?!${SUPERVISOR_PLACEHOLDER}${WB_END})\\p{L}[\\p{L}\\p{M}\\w&/'-]*`,
    'iu',
  ),

  // Named unit only after a French determiner ("au sein du pôle Data", "l'équipe Apps").
  namedDepartment: uw(NAMED_UNIT_AFTER_DET),

  supervisorWord: uw(
    'manager|directeur|directrice|responsable|chef\\s+de\\s+(?:projet|service|département|pôle|équipe)|team\\s+lead|tech\\s+lead|lead|vp|cto|cpo|cio|dsi|supérieur(?:\\s+hiérarchique)?|n\\+1',
  ),

  supervisorContext: uw(
    `sous\\s+la\\s+(?:direction|responsabilité|supervision|conduite)|auprès\\s+de|aux\\s+côtés\\s+de|encadré${INCL_E}\\s+par|guidé${INCL_E}\\s+par|rejoindre|rejoignez|intégrer|intégrez`,
  ),

  departmentJoin: uw(
    `(?:rejoindre|rejoignez|rejoindrez|intégrer|intégrez|intégrerez)\\s+${NAMED_UNIT_AFTER_DET}|(?:membre|au\\s+sein)\\s+(?:du|de\\s+la|de\\s+l['’]|des|d['’]une?)(?:\\s+|(?<=['’]))${UNIT_AND_NAME}`,
  ),

  departmentWord: uw(FR_UNIT_NOUN),
  titledDepartment: null,

  // --- 2. scope -------------------------------------------------------------
  // Matches either explicit ownership wording or an action infinitive opening a bullet
  // ("- Piloter les évolutions…"). Soft verbs (participer, contribuer, assister, aider)
  // are intentionally excluded from the bullet-infinitive list.
  ownedAction: new RegExp(
    `(?:^\\s*(?:[-•*–—▪◦▸]|\\d+[.)])\\s+(?:` +
      'piloter|concevoir|développer|gérer|définir|mettre\\s+en\\s+(?:place|œuvre|oeuvre)|' +
      'assurer|maintenir|déployer|réaliser|construire|diriger|coordonner|optimiser|' +
      'administrer|superviser|encadrer|produire|rédiger|livrer|animer|structurer|' +
      'garantir|élaborer|analyser|automatiser|sécuriser|migrer|intégrer|valider|tester|' +
      'former|créer|lancer|conduire|mener|prendre\\s+en\\s+charge|architecturer|' +
      'industrialiser|refondre|opérer|monitorer|documenter' +
    `)${WB_END})|` +
    `(?:^\\s*(?:(?:[-•*–—▪◦▸]|\\d+[.)])\\s+)?(?:responsable|en\\s+charge|garant${INCL_E})\\s+${FR_DE_PREP})|` +
    `${WB_START}(?:` +
      `(?:vous\\s+(?:êtes|serez)|être)\\s+(?:\\p{L}+ment\\s+)*(?:responsable|en\\s+charge|garant${INCL_E})\\s+${FR_DE_PREP}|` +
      `avoir\\s+la\\s+responsabilité\\s+${FR_DE_PREP}|` +
      '(?:vous\\s+(?:pilotez|piloterez|gérez|gérerez|concevez|concevrez|développez|développerez|' +
      'définissez|définirez|dirigez|dirigerez|assurez|assurerez|maintenez|maintiendrez|' +
      'déployez|déployerez|construisez|construirez|créez|créerez|livrez|livrerez|' +
      'produisez|produirez|rédigez|rédigerez|encadrez|encadrerez|supervisez|superviserez|' +
      'prenez\\s+en\\s+charge|prendrez\\s+en\\s+charge|menez|mènerez|conduisez|conduirez|' +
      'animez|animerez|administrez|administrerez|optimisez|optimiserez|sécurisez|sécuriserez|' +
      `automatisez|automatiserez|structurez|structurerez))${WB_END}` +
    ')',
    'iu',
  ),

  responsibilityHeading: /^(?:#+\s*)?(?:\*\*|__)?(?:vos\s+|les\s+|principales\s+)?(?:missions?(?:\s+principales?)?|responsabilités?(?:\s+principales?)?|activités?(?:\s+principales?)?|ce\s+que\s+vous\s+(?:ferez|allez\s+faire)|votre\s+(?:rôle|poste|mission)|descriptif\s+du\s+poste|description\s+du\s+poste|périmètre(?:\s+du\s+poste)?)(?:\*\*|__)?\s*:?\s*$/iu,

  // --- 3. deliverables ------------------------------------------------------
  deliverableWord: uw(
    'livrables?|restitutions?|produire|produisez|produirez|livrer|livrez|livrerez|rédiger|rédigez|rédigerez|publier|publiez|publierez|élaborer|élaborez|élaborerez|concevoir|concevez|concevrez|construire|construisez|construirez|déployer|déployez|déployerez|mettre\\s+en\\s+production|créer|créez|créerez|réaliser|réalisez|réaliserez|fournir|fournissez|fournirez|préparer|préparez|préparerez|établir|établissez|établirez',
  ),

  formatNoun: uw(
    'rapports?|tableaux?\\s+de\\s+bord|dashboards?|documents?|documentations?|plans?|feuilles?\\s+de\\s+route|roadmaps?|modules?|manuels?|guides?|présentations?|politiques?|procédures?|prototypes?|maquettes?|versions?|releases?|pipelines?|jeux?\\s+de\\s+données|datasets?|playbooks?|runbooks?|propositions?|spécifications?|cahiers?\\s+des\\s+charges|supports?\\s+de\\s+formation|ateliers?|formations?|cours|programmes?|architectures?|apis?|microservices?|applications?|outils?|scripts?|bilans?|comptes?\\s+rendus?|synthèses?|audits?|études?|référentiels?|cartographies?|schémas?|modèles?',
  ),

  // --- 4. success -----------------------------------------------------------
  measureTerm: uw(
    `succès|réussite|mesuré${INCL_E}|évalué${INCL_E}|indicateurs?(?:\\s+de\\s+performance)?|kpis?|okrs?|métriques?|objectifs?(?:\\s+(?:chiffrés?|mesurables?|de\\s+performance))?|cibles?|critères?\\s+de\\s+(?:succès|réussite|performance)|taux\\s+de\\s+[\\p{L}\\p{M}]+`,
  ),

  horizonTerm: uw(
    "(?:premiers?|initial(?:e|es|aux)?)\\s+(?:30|60|90|trois|six|3|6)\\s+(?:jours?|semaines?|mois)|" +
    '(?:dans|au\\s+cours|durant|pendant|sur)\\s+(?:les\\s+)?(?:premiers?\\s+)?(?:\\d+|trois|six|quelques)\\s+(?:premiers?\\s+)?(?:jours?|semaines?|mois)|' +
    "(?:à|d['’]ici)\\s+(?:30|60|90)\\s+jours?|" +
    '(?:30|60|90)\\s+premiers?\\s+jours?|' +
    "(?:à\\s+l['’]issue|à\\s+la\\s+fin|au\\s+terme)\\s+(?:du|de\\s+la|des)\\s+(?:premiers?\\s+|première\\s+)?(?:trimestre|semestre|période\\s+d['’]essai|\\d+\\s+mois|trois\\s+mois|six\\s+mois)|" +
    "(?:pendant|durant|au\\s+cours\\s+de)\\s+(?:la\\s+)?période\\s+d['’]essai|" +
    'premier\\s+(?:trimestre|semestre|an)|première\\s+année|' +
    'sous\\s+(?:\\d+|trois|six)\\s+(?:jours?|semaines?|mois)',
  ),

  // --- 5. coordination ------------------------------------------------------
  coordVerb: uw(
    "travaill(?:er|ez|erez|ant|e)\\s+(?:étroitement\\s+|en\\s+étroite\\s+collaboration\\s+|en\\s+lien\\s+|en\\s+synergie\\s+|main\\s+dans\\s+la\\s+main\\s+)?avec|" +
    'collabor(?:er|ez|erez|ant|e)\\s+(?:étroitement\\s+)?avec|' +
    'en\\s+(?:étroite\\s+)?collaboration\\s+avec|' +
    'en\\s+(?:lien|relation|interface|interaction|synergie)\\s+(?:étroite?\\s+|directe?\\s+|constante?\\s+)?avec|' +
    'coordonn(?:er|ez|erez|ant|e)\\s+(?:avec|les\\s+échanges\\s+avec)|' +
    'échang(?:er|ez|erez|eant|e)\\s+(?:régulièrement\\s+)?avec|' +
    'interagir\\s+avec|' +
    "faire\\s+l['’]interface\\s+(?:avec|entre)|" +
    'transverse|transversal(?:e|es|aux)?',
  ),

  namedGroup: uw(
    'ingénierie|ingénieurs?|développeurs?|développeuses?|devs?|produit|product|design(?:ers?)?|ux|ui|finance|financier(?:e|s|es)?|juridique|légal|rh|ressources\\s+humaines|marketing|commercial(?:e|es|aux)?|commerciaux|ventes?|opérations?|ops|support|data|données|sécurité|cybersécurité|it|dsi|infra(?:structure)?|devops|qa|qualité|métiers?|équipes?\\s+(?:métiers?|techniques?|produit|data|commerciales?|marketing|support|ops|it)|directions?\\s+métiers?|fournisseurs?|prestataires?|partenaires?|clients?|utilisateurs?|direction|comex|codir|achats?|recruteurs?|formateurs?|analystes?|architectes?|chefs?\\s+de\\s+projet|product\\s+(?:owners?|managers?)|po|pm|scrum\\s+masters?',
  ),

  // --- 6. cadence -----------------------------------------------------------
  // "au quotidien" means "day to day" and is excluded from daily cadence.
  cadenceTerm: uw(
    'hebdomadaires?|hebdomadairement|mensuels?|mensuelles?|mensuellement|' +
    'trimestriels?|trimestrielles?|trimestriellement|annuels?|annuelles?|annuellement|' +
    'bimensuels?|bimensuelles?|bi-?hebdomadaires?|bihebdomadaires?|' +
    `(?<!${WB_START}au\\s+)quotidien(?:ne|nes|s|nement)?|` +
    'sprints?|cycles?\\s+de\\s+(?:livraison|développement|release|déploiement|mise\\s+en\\s+production)|' +
    'chaque\\s+(?:jour|semaine|mois|trimestre|semestre|sprint|itération)|' +
    'tous?\\s+les\\s+(?:\\d+|deux|trois|autres?)?\\s*(?:jours?|semaines?|mois|trimestres?|sprints?)|' +
    'toutes?\\s+les\\s+(?:\\d+|deux|trois)?\\s*(?:semaines?|itérations?)|' +
    'par\\s+(?:jour|semaine|mois|trimestre|sprint)|' +
    'itérations?',
  ),

  deliveryContext: uw(
    "livr(?:er|aison|aisons|ables?|ez|erez)|déploi(?:ement|ements|er|ez)|mises?\\s+en\\s+production|mep|releases?|point\\s+(?:d['’]avancement|hebdomadaire|quotidien|d['’]équipe|de\\s+suivi)|revues?|comités?|rapports?|reporting|comptes?\\s+rendus?|bilans?|jalons?|échéances?|démos?|démonstrations?|cérémonies?|stand-?ups?|rétrospectives?|sprints?|itérations?|cycles?|suivis?|publications?|lancements?",
  ),

  vagueCadence: uw(
    'régulier(?:e|s|es)?|régulièrement|périodique(?:s|ment)?|en\\s+continu|échéances?(?:\\s+serrées?)?|délais?(?:\\s+courts?|\\s+serrés?)?|rythme\\s+(?:soutenu|rapide|élevé)',
  ),

  // --- soft verbs -----------------------------------------------------------
  softVerbs: Object.freeze([
    { label: 'participer à', pattern: uw('particip(?:er|ez|erez|e|ent|ant)\\s+(?:à|au|aux)') },
    { label: 'contribuer à', pattern: uw('contribu(?:er|ez|erez|e|ent|ant)\\s+(?:à|au|aux)') },
    {
      label: 'assister',
      pattern: new RegExp(
        `${WB_START}assist(?:er|ez|erez|e|ent|ant)\\s+(?:(?:le|la|les|dans|à|au|aux)${WB_END}|l['’](?=[\\p{L}\\p{M}]))`,
        'iu',
      ),
    },
    {
      label: 'aider à',
      pattern: new RegExp(
        `${WB_START}aid(?:er|ez|erez|e|ent|ant)\\s+(?:(?:à|au|aux|le|la|les)${WB_END}|l['’](?=[\\p{L}\\p{M}]))`,
        'iu',
      ),
    },
    {
      label: 'soutenir',
      pattern: new RegExp(
        `${WB_START}sout(?:enir|enez|iendrez|ient|iennent|enant)\\s+(?:(?:le|la|les|nos|vos)${WB_END}|l['’](?=[\\p{L}\\p{M}]))`,
        'iu',
      ),
    },
    {
      label: 'être amené à',
      pattern: uw(`(?:(?:être|serez|êtes|pourrez\\s+être|pouvez\\s+être)\\s+)?amené${INCL_E}\\s+à`),
    },
    {
      label: 'impliqué dans',
      pattern: uw(`(?:(?:être|serez|êtes)\\s+)?impliqué${INCL_E}\\s+dans`),
    },
    {
      label: 'éventuel (périmètre incertain)',
      pattern: uw('éventuel(?:le|les|s|lement)?\\s+(?:mise\\s+en\\s+place|déploiement|lancement|migration|projet|évolution|extension|mission|rôle)'),
    },
    {
      label: 'selon les besoins',
      pattern: uw('(?:selon|en\\s+fonction\\s+de(?:s)?|suivant)\\s+(?:les\\s+)?besoins'),
    },
    {
      label: 'autres missions confiées',
      pattern: uw('(?:toutes?\\s+)?autres?\\s+(?:missions?|tâches?)(?:\\s+(?:confiées?|annexes?|ponctuelles?|selon\\s+les\\s+besoins))?'),
    },
  ]),
});
