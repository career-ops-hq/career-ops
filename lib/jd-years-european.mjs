// @ts-check
/**
 * lib/jd-years-european.mjs — years of experience stated in French, German or
 * Spanish, for jd-years.mjs.
 *
 * jd-years.mjs owns the rule: a wrong drop costs the user a job they never see,
 * a wrong keep costs a glance. So a figure is read only when it is tied to the
 * word for experience, in its own clause, and the sentence is not the company
 * talking about itself. Anything else is left unread.
 */

/** @typedef {import('../jd-years.mjs').YearsMention} YearsMention */

const NUMBER_WORDS = /** @type {Record<string, number>} */ ({
  un: 1, une: 1, deux: 2, trois: 3, quatre: 4, cinq: 5, six: 6, sept: 7, huit: 8, neuf: 9, dix: 10, onze: 11, douze: 12, treize: 13, quatorze: 14, quinze: 15, seize: 16, vingt: 20,
  'dix-sept': 17, 'dix-huit': 18, 'dix-neuf': 19,
  ein: 1, eine: 1, einem: 1, zwei: 2, drei: 3, vier: 4, fünf: 5, sechs: 6, sieben: 7, acht: 8, neun: 9, zehn: 10, elf: 11, zwölf: 12, dreizehn: 13, vierzehn: 14, fünfzehn: 15,
  sechzehn: 16, siebzehn: 17, achtzehn: 18, neunzehn: 19, zwanzig: 20,
  dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10, once: 11, doce: 12, trece: 13, catorce: 14, quince: 15,
  dieciséis: 16, diecisiete: 17, dieciocho: 18, diecinueve: 19, veinte: 20,
});
const NUMBER = `(?:\\d{1,2}(?:[.,]\\d)?|${Object.keys(NUMBER_WORDS).sort((a, b) => b.length - a.length).join('|')})`;
// "Vingt-cinq ans", "vingt et un ans" and "treinta y cinco años" are not five years,
// "soixante-seize ans" is not sixteen and "quatre-vingt ans" is not twenty.
const TENS_BEFORE = '(?<!(?:dix|vingt|trente|quarante|cinquante|soixante|cent)(?:-|\\s)(?:et(?:-|\\s))?)(?<!quatre(?:-|\\s)(?=vingt))(?!quatre(?:-|\\s)vingt)(?<!ciento\\s)(?!vingt(?:-|\\s)(?:et|un|deux|trois|quatre|cinq|six|sept|huit|neuf)(?!\\p{L}))(?<!(?:veinte|treinta|cuarenta|cincuenta|sesenta|setenta|ochenta|noventa)\\s{1,3}y\\s{1,3})';
const UNIT = '(?:ans|an|années|année|jahren|jahre|jahr|años|año)';
// "+2 años" is a floor; the 5 of "Bac +5" is a degree level.
// "3 à 5 ans", "2 ans à 5 ans", "entre 3 et 5 ans", "3 bis 5 Jahre", "de 3 a 5 años", "dreijährige".
const MENTION = new RegExp(
  `(?<![\\p{L}\\d.,])(?<!\\p{L}\\s?\\+\\s?)${TENS_BEFORE}(?:(entre|zwischen)\\s+)?(${NUMBER})\\s*\\+?\\s*`
  + `(?:(?:${UNIT}\\s*)?(à|a|bis|ou|oder|o|et|und|y|[-–—])\\s*(${NUMBER})\\s*\\+?\\s*)?`
  + `(?:${UNIT}|-?jährige[nrsm]?)(?!\\p{L})`,
  'giu',
);
const EXPERIENCE = '(?:exp[ée]riences?|\\p{L}*erfahrung(?:en)?|berufspraxis|experiencia)';
// The figure counts experience named after it ("5 ans minimum d'expérience",
// "3 Jahre einschlägige Berufserfahrung") or before it ("Expérience de 3 ans").
const EXPERIENCE_AFTER = new RegExp(`^\\s*(?:\\+\\s*)?(?:(?!(?:et|und|y|avec|mit|con)\\s)[\\p{L}-]+\\s+){0,3}?(?:d['e]\\s*)?${EXPERIENCE}(?!\\p{L})`, 'iu');
const EXPERIENCE_BEFORE = new RegExp(`(?<!\\p{L})${EXPERIENCE}(?!\\p{L})[^,;()]{0,45}$`, 'iu');

// "5 ans d'expérience et 2 ans d'études": the second figure counts studies.
const STUDIES_AFTER = /^\s*(?:d['’]\s*|de\s+)?(?:études|formation|studium|ausbildung|estudios|formación)(?!\p{L})/iu;

const CANDIDATE = /(?<!\p{L})(?:kandidat\p{L}*|vous|votre|vos|tu|candidate?s?|profil|minimum|au moins|exigée?s?|requise?s?|recherch\p{L}*|sie|ihre?|du|deine?|bewerber\p{L}*|mindestens|erforderlich|vorausgesetzt|suchen|usted|tienes|candidat[oa]s?|mínim[oa]|al menos|requer\p{L}*|requisitos?|imprescindible|buscamos)(?!\p{L})/iu;
const COMPANY = /(?<!\p{L})(?:nous|notre|nos|forte? de|wir|unser\p{L}*|somos|nuestr[oa]s?|contamos)(?!\p{L})/iu;
// "Avec 15 ans d'expérience, Acme ...", "Acme possède 12 ans d'expérience".
const FRONTED = /^\s*(?:avec|grâce à|mit|dank|con|gracias a)(?!\p{L})[^,]*,|^\s*mit(?!\p{L})[^,]*\s(?:ist|sind|bietet|zählt)(?!\p{L})/iu;
const OWNER_HAS = /(?<!\p{L})(?:a|ont|compte|possède|cumule|affiche|hat|haben|verfügt über|blickt auf|tiene|cuenta con|acumula|lleva)\s+(?:(?:plus de|environ|près de|über|mehr als|rund|más de|unos)\s+)?$/iu;
const OTHER_PEOPLE = /(?<!\p{L})(?:équipe|experts?|ingénieurs|collègues|collaborateurs|team|experten|kollegen|equipo|expertos|compañeros)(?!\p{L})[^,;]{0,30}$/iu;

const CEILING_BEFORE = /(?<!\p{L})(?:jusqu['e]\s*à|moins de|maximum|max\.?|au plus|bis(?: zu)?|höchstens|maximal|weniger als|unter|hasta|menos de|máximo(?: de)?)\s*$/iu;
const CEILING_AFTER = /^\s*(?:maximum|max(?!\p{L})|au plus|maximal|höchstens|máximo|como máximo|ou moins|oder weniger|o menos)/iu;
// "5 ans d'expérience maximum", "5 Jahre Berufserfahrung maximal".
const CEILING_AFTER_EXPERIENCE = new RegExp(`^[^,;]{0,40}?${EXPERIENCE}\\s+(?:\\p{L}+\\s+)?(?:maximum|max|au plus|maximal|höchstens|(?:como )?máximo|ou moins|oder weniger|o menos)(?!\\p{L})`, 'iu');
const WINDOW_BEFORE = /(?<!\p{L})(?:depuis|il y a|dans les|(?:au cours|lors) des|durant les|pendant les|d'ici|seit(?: über| mehr als)?|vor|letzten|nächsten|in den|während der|hace|desde hace|últimos|próximos|(?:en|durante) los)\s*(?:plus de\s+|más de\s+)?$/iu;
// "6 mois à 1 an": the lower bound is in months, so the year is not the floor.
const MONTHS_BEFORE = /(?:mois|monaten?|meses)\s*(?:à|a|bis|ou|oder|o|[-–—])\s*$/iu;
// The figure counts a contract, a course or an age, not experience.
const TERM_BEFORE = /(?<!\p{L})(?:cdd|contrat|formation|alternance|garantie|mission|âgée?|vertrag|befristet|ausbildung|studium|laufzeit|contrato|formación|duración|garantía)(?!\p{L})[^,;]{0,25}$/iu;

// "... sind nicht erforderlich", "... ne sont pas exigés", "... no son necesarios".
const NOT_REQUIRED = String.raw`(?:nicht\s+(?:\p{L}+\s+)?(?:erforderlich|notwendig|nötig|vorausgesetzt|gefordert|benötigt|zwingend|voraussetzung)|n(?:e\s+|['’])\p{L}+\s+pas\s+(?:\p{L}+\s+)?(?:exigée?s?|requise?s?|nécessaires?|obligatoires?|indispensables?)|non\s+(?:exigée?s?|requise?s?|nécessaires?|obligatoires?|indispensables?)|no\s+(?:(?:es|son|se)\s+)?(?:requier\p{L}*|requerid[oa]s?|necesari[oa]s?|imprescindibles?|obligatori[oa]s?|exig\p{L}*))(?!\p{L})`;
const NEGATED = new RegExp(String.raw`(?<!\p{L})${NOT_REQUIRED}`, 'iu');
// "5 Jahre Berufserfahrung, aber nicht zwingend erforderlich": the next clause.
const NEGATED_NEXT = new RegExp(String.raw`^[,;(]?\s*(?:(?:mais|aber|jedoch|pero)\s+)?${NOT_REQUIRED}`, 'iu');

// "Du brauchst keine 8 Jahre", "vous n'avez pas besoin de 8 ans", "no necesitas 8 años":
// the waiver stands right before the figure.
const WAIVED_BEFORE = /(?<!\p{L})(?:keine?[nrs]?|(?:pas|nul|aucun) besoin (?:de |d['’])(?:avoir |justifier (?:de |d['’]))?|no (?:se )?(?:necesita\p{L}*|precisa\p{L}*|hacen? falta)(?: tener| contar con)?)\s*(?:(?:au moins|mindestens|al menos)\s+)?$/iu;

// Whose years they are, also in a sentence that addresses the candidate: "Vous
// rejoignez une équipe d'experts avec 10 ans d'expérience", "une entreprise qui a
// 15 ans d'expérience", "nous avons 10 ans d'expérience". A word that seeks or
// names the candidate in between hands the figure back to them ("notre équipe
// recherche un comptable avec 5 ans d'expérience").
const OWNER_NOUN = String.raw`(?:équipe|experts?|ingénieurs|collègues|collaborateurs|entreprise|société|groupe|cabinet|agence|team|experten|kollegen|unternehmen|firma|equipo|expertos|compañeros|empresa|compañía|grupo)`;
const NOT_THE_OWNER = String.raw`(?:recherch|cherch|recrut|such|busca|vous|tu|candidat|profil|sie|du|bewerber|usted|comme|als|como|en tant)`;
// "Nous recherchons des ingénieurs avec 5 ans d'expérience": the people being hired.
// Another owner behind them takes the figure back: "... pour notre équipe, forte de 15 ans".
const HIRED_PEOPLE = new RegExp(String.raw`(?<!\p{L})(?:recherch\p{L}*|cherch\p{L}*|recrut\p{L}*|embauch\p{L}*|suchen|buscamos)\s+(?:(?:aussi|également|actuellement|des|deux|trois|plusieurs|de|nouveaux|jeunes|auch|zwei|drei|también|dos|\d{1,2})\s+){0,4}(?:experts?|ingénieurs|collègues|collaborateurs|experten|kollegen|expertos|compañeros)(?!\p{L})(?:(?!(?<!\p{L})(?:${OWNER_NOUN}|pour|chez|für|bei|para)(?!\p{L}))[^;]){0,60}$`, 'iu');
const OWNED = new RegExp(
  String.raw`(?<!\p{L})(?:${OWNER_NOUN}(?:\s+(?!${NOT_THE_OWNER})[\p{L}'’-]+){0,3}?\s+(?:avec|ayant|a|ont|possédant|cumulant|mit|hat|haben|con|tiene|tienen)|nous avons|wir haben|wir verfügen über|tenemos|contamos con)`
  + String.raw`\s+(?:(?:plus de|environ|près de|über|mehr als|rund|más de|unos)\s+)?$`, 'iu');
// "Vous rejoignez Acme qui possède 12 ans d'expérience", "Acme possède ...": a company
// by its name. "Un Développeur qui possède 5 ans" is the candidate, so the name has to
// follow a word that joins it or open the sentence.
const COMPANY_NAME = String.raw`\p{Lu}[\p{L}\p{N}&.'’-]*(?:\s+\p{Lu}[\p{L}\p{N}&.'’-]*){0,3}`;
const HAS = String.raw`(?:a|possède|cumule|affiche|compte|hat|besitzt|tiene|posee|acumula|lleva|cuenta con)\s+(?:(?:plus de|environ|près de|über|mehr als|rund|más de|unos)\s+)?`;
// "Der Bewerber hat 5 Jahre", "Du besitzt 5 Jahre": the candidate opens the sentence too.
const CANDIDATE_SUBJECT = String.raw`(?:(?:Der|Die|Das|Ein|Eine|Le|La|Un|Une|El|Unser|Unsere|Notre|Nuestr[oa])\s+)?(?:(?:Candidat|Kandidat|Profil|Perfil|Bewerber|Person)\p{Ll}*|Usted|Vous|Tu|Il|Elle|On|Er|Sie|Du|Ihr)\s`;
const OWNED_BY_NAME = new RegExp(
  String.raw`(?<!\p{L})(?:rejoi\p{Ll}+|intégr\p{Ll}+|[Cc]hez|[Bb]ei|[Úú]nete a|[Ee]n)\s+${COMPANY_NAME},?\s+(?:qui|que)\s+${HAS}$`
  + String.raw`|^\s*(?!${CANDIDATE_SUBJECT})${COMPANY_NAME}\s+${HAS}$`, 'u');
// "Bei Acme, das 12 Jahre Erfahrung hat": German puts the verb last.
const OWNED_BY_GERMAN_NAME = new RegExp(String.raw`(?<!\p{L})[Bb]ei\s+${COMPANY_NAME},\s+(?:das|die|der)\s+(?:(?:über|mehr als|rund)\s+)?$`, 'u');
// "Avec 15 ans d'expérience, nous vous accompagnons", "..., Acme vous accompagne".
const FRONTED_BY_COMPANY = /^\s*(?:avec|grâce à|mit|dank|con|gracias a)(?!\p{L})[^,]*(?:,\s*(?:nous|notre|nos|wir|unser\p{L}*|somos|nuestr[oa]s?|ofrecemos)|\s(?:sind|bieten|begleiten|unterstützen)\s+wir)(?!\p{L})/iu;
const FRONTED_BY_NAME = /^\s*(?:[Aa]vec|[Gg]râce à|[Cc]on|[Gg]racias a)(?!\p{L})[^,]*,\s*\p{Lu}[\p{L}&-]+\s+(?:vous|t['’]|te|le)(?!\p{Lu})/u;

// "Fort de ses 15 ans d'expérience, notre cabinet recherche ...", "Acme, forte de 15 ans
// d'expérience, recherche ...", "Notre client, qui a 15 ans d'expérience, ...": the
// employer's years, though it says it is hiring. "Fort de 5 ans d'expérience, vous ..."
// and "un comptable, fort de 5 ans" are the candidate's, so what stands around the
// figure has to name the employer.
const STRONG_WITH = String.raw`(?:[Ff]ort|[Rr]iche)e?s?\s+(?:de\s+|d['’]\s*)(?:(?:ses|nos|leurs|plus de|près de|une expérience de)\s+|plus d['’]\s*|une solide expérience de\s+){0,2}$`;
const OPENS_STRONG_WITH = new RegExp(String.raw`^\s*${STRONG_WITH}`, 'u');
const EMPLOYER_FOLLOWS = new RegExp(String.raw`^[^,;]{0,40},\s*(?:nous|notre|nos|(?:le |la |l['’])?${OWNER_NOUN})(?!\p{L})`, 'iu');
// "Ingénieur, fort de 5 ans d'expérience": a job title, not a company.
const JOB_TITLE = String.raw`(?:Ingénieur|Développeu[rs]|Comptable|Technicien|Consultant|Commercial|Chef|Responsable|Manager|Directeur|Directrice|Architecte|Analyste|Assistant|Chargé|Gestionnaire|Infirmi|Juriste|Designer|Vendeu[rs]|Conducteur|Acheteu[rs]|Administrateur|Auditeur|Contrôleu[rs]|Formateur|Professionnel|Expert)\p{Ll}{0,3}(?!\p{L})`;
const NAMED_STRONG_WITH = new RegExp(String.raw`(?:^\s*(?!${CANDIDATE_SUBJECT}|${JOB_TITLE})|(?<!\p{L})(?:rejoi\p{Ll}+|intégr\p{Ll}+|[Cc]hez)\s+)${COMPANY_NAME},\s+${STRONG_WITH}`, 'u');
const ADDRESSES_CANDIDATE = /^[^,;]{0,40},\s*(?:(?:vous|tu)\s+(?:\p{L}+(?:ez|es|as)|êtes)|(?:votre|vos)\s+(?:rôle|missions?|postes?|profil|quotidien|objectifs?|responsabilités))(?!\p{L})/iu;
const OWNER_STRONG_WITH = new RegExp(String.raw`(?<!\p{L})${OWNER_NOUN}(?:\s+(?!${NOT_THE_OWNER}|une?\s)[\p{L}'’-]+){0,3}?,?\s+${STRONG_WITH}`, 'iu');
const CLIENT_HAS = new RegExp(String.raw`(?<!\p{L})(?:notre|nos|nuestr[oa]s?)\s+(?:client\p{L}{0,3}|${OWNER_NOUN})(?:\s+(?!${NOT_THE_OWNER}|une?\s)[\p{L}'’-]+){0,2}?,?\s+(?:(?:qui|que)\s+)?${HAS}$`, 'iu');
/**
 * @param {string} before the sentence up to the figure
 * @param {string} after the sentence behind it
 */
const isEmployersHistory = (before, after) => CLIENT_HAS.test(before) || (OWNER_STRONG_WITH.test(before) && !HIRED_PEOPLE.test(before))
  || (OPENS_STRONG_WITH.test(before) && EMPLOYER_FOLLOWS.test(after))
  || (NAMED_STRONG_WITH.test(before) && !ADDRESSES_CANDIDATE.test(after));

const PREFERRED = /(?<!\p{L})(?:idéalement|de préférence|souhait\p{L}*|appréci\p{L}*|(?:un|serait un) (?:plus|atout|avantage)|idealerweise|im idealfall|wünschenswert|von vorteil|vorzugsweise|bevorzugt|gerne?|ein plus|deseable|valorable|valorar\p{L}*|preferible(?:mente)?|idealmente|un plus)(?!\p{L})/iu;
// "..., ce serait un plus": a clause that only grades the one before it.
const PREFERRED_NEXT = /^[,;]?\s*(?:(?:ce|cela|das|dies|wäre|serait|est|ist|sería|es)\s+)*(?:un (?:plus|atout)|souhait\p{L}*|appréci\p{L}*|von vorteil|wünschenswert|ein plus|deseable|valorable)(?!\p{L})/iu;
const REQUIRED = /(?<!\p{L})(?:minimum|au moins|exigée?s?|requise?s?|impérati\p{L}*|indispensables?|mindestens|erforderlich|vorausgesetzt|zwingend|al menos|mínim[oa]|imprescindible|requerid[oa]s?|vous (?:avez|justifiez|possédez|disposez)|sie (?:haben|verfügen|bringen)|du (?:hast|bringst|verfügst)|tienes)(?!\p{L})/iu;

// The prefix is bounded, so one endless word stays linear.
const DEGREE = '(?:diplôm\\p{L}*|bac|bachelor|licence|master|\\p{L}{0,20}(?:studium|abschluss)|\\p{L}*ausbildung|título|titulación|grado|licenciatura)';
const DEGREE_OR_BEFORE = new RegExp(`(?<!\\p{L})${DEGREE}(?!\\p{L})[^.;]{0,40}(?<!\\p{L})(?:ou|oder|o)\\s+(?:[\\p{L}']+\\s+){0,3}$`, 'iu');
// "Débutants non acceptés". "Débutants non-francophones acceptés" still welcomes them.
const BEGINNERS_REFUSED = "\\s+(?:(?:ne\\s+)?(?:sont|seront)\\s+)?(?:(?:non|pas)[\\s-]+(?:accept|admis|retenu|autoris|souhait|éligib)\\p{L}*|exclu\\p{L}*)(?!\\p{L})";
// Another way to meet the bar: an equivalent, or beginners accepted.
const ALTERNATIVE = new RegExp(`(?<!\\p{L})(?:ou|oder|o)\\s+[^.;]{0,40}(?:équivalente?s?|gleichwertig\\p{L}*|vergleichbar\\p{L}*|equivalentes?|${DEGREE})(?!\\p{L})|(?<!\\p{L})(?:ou|oder|o)\\s+(?:(?:à défaut|ersatzweise|en su defecto),\\s+)?[^.;,]{0,40}(?<!(?<!\\p{L})(?:de|d['’]|en|la)\\s?)(?:formations?|études|formación|estudios)(?!\\p{L})|(?<!(?:former|encadrer|accompagner)\\s(?:des|les|de)\\s)débutant(?!\\p{L}{0,3}(?:${BEGINNERS_REFUSED}|,?\\s+s['’]abstenir))|(?<!(?<!\\p{L})keine?n?\\s(?:\\p{L}{1,20}-?\\s){0,2}\\p{L}{0,12})einsteiger|recién titulad|(?<!(?<!\\p{L})(?:no se (?:aceptan|admiten)|sin|abstenerse)\\s)principiante(?!s? (?:no|abstenerse)(?!\\p{L}))`
  // "... anstelle eines Abschlusses", "... à défaut de diplôme".
  + `|(?<!\\p{L})(?:anstelle|anstatt|statt|à défaut|au lieu|en lugar|en vez)\\s+(?:[\\p{L}'’]+\\s+){0,2}?(?:d['’])?${DEGREE}`, 'iu');
// "5 ans d'expérience requis mais diplôme non exigé": the degree is what is waived.
const DEGREE_CLAUSE = new RegExp(`\\s(mais|et|aber|und|pero|y)\\s+(?:[\\p{L}'’]+\\s+){0,2}?${DEGREE}(?!\\p{L}).*$`, 'iu');
// "5 Jahre Berufserfahrung und ein Abschluss sind nicht erforderlich" waives both, as
// "... et diplôme non exigés" does. "... et diplômes non exigés" waives the degrees.
const WAIVES_BOTH = /(?<!\p{L})(?:(?:sont|sind|werden|son)|(?<!s\s)non\s+(?!requis)\p{L}+s)(?!\p{L})/iu;
const REQUIRED_AT_END = /(?<!\p{L})(?:requis|exigée?s?|obligatoires?|indispensables?|erforderlich|vorausgesetzt|requerid[oa]s?|imprescindibles?)\s*$/iu;
/** @param {string} clause */
const withoutWaivedDegree = (clause) => {
  const waived = DEGREE_CLAUSE.exec(clause);
  if (!waived) return clause;
  const before = clause.slice(0, waived.index);
  // "... requis et diplômes ne sont pas exigés": the bar has its own predicate.
  if (REQUIRED_AT_END.test(before)) return before;
  const joined = /^(?:et|und|y)$/i.test(waived[1]);
  return joined && (!REQUIRED.test(before) || WAIVES_BOTH.test(waived[0])) ? clause : before;
};
// An alternative that opens its own line: "Ou diplôme équivalent".
const OPENS_ALTERNATIVE = /^[\s\p{Pd}•*]*(?:ou|oder|o)\s/iu;
// Beginners welcomed in a sentence of their own: "Débutants acceptés." ALTERNATIVE
// still has the say on a refusal. "Se aceptan principiantes en inglés" is about English,
// and "Wünschenswert: Berufseinsteiger sind willkommen" opens with a heading.
const OTHER_WORDS = String.raw`(?:\s+(?!(?:non|pas|nicht|no|ou|et|en)(?!\p{L}))[\p{L}-]+){0,3}?`;
const WELCOMES_BEGINNERS = new RegExp(
  String.raw`^[\s\p{Pd}•*]*(?:[\p{L}'’]+-?\s+){0,3}?(?:débutante?s?${OTHER_WORDS}\s+(?:accept|admis|bienvenu)\p{L}*`
  + String.raw`|\p{L}{0,12}einsteiger(?:innen)?${OTHER_WORDS}\s+willkommen`
  + String.raw`|se (?:aceptan|admiten) principiantes|principiantes${OTHER_WORDS}\s+bienvenid[oa]s)\s*[.!]?\s*$`, 'iu');
const SUB_BEFORE = /(?<!\p{L})(?:dont|davon|de l[oa]s cuales)\s+(?:(?:au moins|mindestens|al menos)\s+)?$/iu;
const SKILL_AFTER = new RegExp(`^[^,;]{0,40}?${EXPERIENCE}\\s+(?:\\p{L}+\\s+)?(?:avec|mit|con)(?!\\p{L})(?!\\s+(?:\\p{L}+\\s+){0,2}?(?:(?!master)${DEGREE}|\\p{L}*abschluss)(?!\\p{L})|\\s+(?:(?:une?|una|einem)\\s+)?master(?!\\s+data(?!\\p{L}))(?!\\p{L}))`, 'iu');

// No "qualifications": English spells it the same and reads "Additional Qualifications" as unclear.
const PREFERRED_HEADING = /(?<!\p{L})(?:atouts?|souhait\p{L}*|appréci\p{L}*|(?:un|les) plus|wünschenswert|von vorteil|idealerweise|deseables?|valorable|valorar\p{L}*)(?!\p{L})/iu;
// "Profil de l'entreprise" is about the employer.
const REQUIRED_HEADING = /(?<!\p{L})(?:(?:profil|perfil)(?![^:]{0,20}(?:entreprise|société|groupe|cabinet|unternehmen|firma|empresa|compañía))|compétences|prérequis|pré-requis|exigences|anforderungen|anforderungsprofil|qualifikation(?:en)?|voraussetzungen|requisitos)(?!\p{L})/iu;

// How far from a figure its clause is read. A real clause is shorter; the bound
// keeps a hostile text linear.
const CONTEXT = 200;
// The bare words, with no open-ended prefix, so one endless word stays linear.
const NAMES_EXPERIENCE = /exp[ée]rience|erfahrung|berufspraxis|experiencia/iu;

/** @param {string} raw */
const toNumber = (raw) => NUMBER_WORDS[raw.toLowerCase()] ?? Number(raw.replace(',', '.'));

/** @param {string} text */
export const statesEuropeanYears = (text) => text.search(MENTION) !== -1;

/**
 * Whether a line only offers another way to meet the bar stated just before it, or
 * welcomes beginners.
 * @param {string} line
 */
export const opensEuropeanAlternative = (line) => (OPENS_ALTERNATIVE.test(line) || WELCOMES_BEGINNERS.test(line)) && ALTERNATIVE.test(line);

/**
 * Required or preferred for a heading the English reading does not know.
 * @param {string} heading
 * @returns {'required'|'preferred'|null}
 */
export function europeanHeadingKind(heading) {
  if (PREFERRED_HEADING.test(heading)) return 'preferred';
  return REQUIRED_HEADING.test(heading) ? 'required' : null;
}

/**
 * The clause around a span. A decimal comma is inside its figure, not a boundary.
 * @param {string} sentence
 * @param {number} at
 * @param {number} end
 */
function clauseAround(sentence, at, end) {
  const from = Math.max(0, at - CONTEXT);
  const before = sentence.slice(from, at);
  const opens = Math.max(...[...before.matchAll(/[;()]|,(?!\d)/g)].map((m) => m.index), -1);
  const after = sentence.slice(end, end + CONTEXT);
  const closes = after.search(/[;()]|,(?!\d)/);
  return { start: from + opens + 1, close: end + (closes === -1 ? after.length : closes) };
}

/**
 * Experience mentions written in French, German or Spanish, in one sentence.
 * @param {string} sentence
 * @param {'required'|'preferred'|'unclear'} sectionKind
 * @returns {Array<YearsMention & {at: number, end: number}>}
 */
export function europeanMentionsIn(sentence, sectionKind) {
  if (!NAMES_EXPERIENCE.test(sentence)) return [];
  const candidate = CANDIDATE.test(sentence);
  const alternative = ALTERNATIVE.test(sentence);
  if (!candidate && (COMPANY.test(sentence) || FRONTED.test(sentence))) return [];
  if (FRONTED_BY_COMPANY.test(sentence) || FRONTED_BY_NAME.test(sentence)) return [];
  /** @type {Array<YearsMention & {at: number, end: number}>} */
  const found = [];
  for (const m of sentence.matchAll(MENTION)) {
    const [whole, between, low, joiner, high] = m;
    // "et", "und" and "y" join a range only after "entre" or "zwischen".
    if (high && /^(?:et|und|y)$/i.test(joiner) && !between) continue;
    const at = m.index;
    const end = at + whole.length;
    const { start, close } = clauseAround(sentence, at, end);
    const lead = sentence.slice(start, at);
    const trail = sentence.slice(end, close);
    // "Experiencia previa (al menos 2 años)": the bracket qualifies the words before it.
    const named = sentence[start - 1] === '(' ? sentence.slice(Math.max(0, start - 1 - CONTEXT), start - 1) : lead;
    if (!EXPERIENCE_AFTER.test(trail) && !EXPERIENCE_BEFORE.test(named)) continue;
    if (CEILING_BEFORE.test(lead) || CEILING_AFTER.test(trail) || CEILING_AFTER_EXPERIENCE.test(trail) || WINDOW_BEFORE.test(lead) || MONTHS_BEFORE.test(lead) || STUDIES_AFTER.test(trail) || TERM_BEFORE.test(lead) || WAIVED_BEFORE.test(lead)) continue;
    if (!candidate && (OWNER_HAS.test(lead) || OTHER_PEOPLE.test(lead))) continue;
    const upToFigure = sentence.slice(Math.max(0, at - CONTEXT), at);
    if ((OWNED.test(lead) && !HIRED_PEOPLE.test(lead)) || OWNED_BY_NAME.test(upToFigure) || OWNED_BY_GERMAN_NAME.test(upToFigure)) continue;
    if (isEmployersHistory(upToFigure, sentence.slice(end, end + CONTEXT))) continue;
    const floor = toNumber(low);
    const ceiling = high ? toNumber(high) : null;
    if (floor > 20) continue; // company history, not a hiring bar

    const clause = sentence.slice(start, close);
    if (NEGATED.test(withoutWaivedDegree(clause)) || NEGATED_NEXT.test(sentence.slice(close, close + CONTEXT))) continue;
    /** @type {YearsMention['kind']} */
    let kind = sectionKind;
    if (PREFERRED.test(clause) || PREFERRED_NEXT.test(sentence.slice(close, close + CONTEXT))) kind = 'preferred';
    else if (kind === 'unclear' && REQUIRED.test(clause)) kind = 'required';

    /** @type {YearsMention['scope']} */
    let scope = 'overall';
    const overallBefore = found[0]?.scope === 'overall';
    // A bar stated in an earlier clause says nothing about this degree.
    if (DEGREE_OR_BEFORE.test(lead) && !found.some((mention) => mention.end > start)) scope = 'degree-substitute';
    else if (SUB_BEFORE.test(lead) && overallBefore) scope = 'sub';
    else if (SKILL_AFTER.test(trail)) scope = 'skill';

    found.push({
      floor,
      ceiling: ceiling !== null && ceiling > floor ? ceiling : null,
      kind,
      scope,
      degreeAlt: false,
      ...(alternative ? { alternative: true } : {}),
      quote: sentence.length > 220 ? `${sentence.slice(0, 217)}...` : sentence,
      at,
      end,
    });
  }
  return found;
}
