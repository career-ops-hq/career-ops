/**
 * sensitive-questions.mjs - the questions this system never answers for the user.
 *
 * Legal, visa, work-authorization, salary and demographic questions are the
 * candidate's own to answer. That has always been the rule, and until now it
 * rested entirely on the planner honouring one bullet in its prompt and setting
 * needs_confirmation on those fields. That is the planner agreeing to refuse.
 *
 * A planner that returns needs_confirmation:false instead - a refusal arriving
 * as a fluent, confident, entirely invented sentence about the candidate's
 * immigration status or pay - had its value used: typed into a real employer's
 * form, or written into a report and re-read before the next application. A
 * prompt instruction is not an enforcement point.
 *
 * So the rule is a predicate, tested, applied at every point where a generated
 * answer could reach a field. It is the same defense-in-depth the apply flow
 * already applied to legal consent checkboxes, generalized from one bespoke
 * regex at one call site to one policy every caller shares. Callers must not
 * re-implement it; a second copy is a second thing to forget.
 *
 * The list leans deliberately wide. A false positive costs the candidate one
 * answer they were going to write themselves anyway. A false negative is an
 * invented answer about their immigration status sent to an employer, and it
 * looks exactly like a real one until after it has been sent.
 *
 * Plain .mjs and no imports, same reason as extract-json-object.mjs: `web/`'s
 * test runner is `node --test tests/**\/*.test.mjs`, so a .ts file or one
 * reaching through the `@/` alias cannot be tested at all.
 */

/**
 * @typedef {"visa" | "work-authorization" | "salary" | "demographic" | "legal" | "consent"} SensitiveCategory
 */

/**
 * Category patterns, in the order they are tried.
 *
 * No `g` flag on any of them, deliberately: a `g` regex carries `lastIndex`
 * between `.test()` calls, so a shared module-level pattern would start matching
 * every other question. That failure is silent and intermittent, which is the
 * worst possible shape for a guard whose whole job is to never miss one.
 *
 * @type {Array<{category: SensitiveCategory, pattern: RegExp}>}
 */
export const SENSITIVE_PATTERNS = [
  {
    // Immigration status. "sponsor" carries the near-universal phrasing "will you
    // now or in the future require sponsorship for employment".
    category: "visa",
    pattern:
      /\b(visas?|visum|visado|parrainage de visa|sponsorship|sponsor|immigration|work permits?|h-?1-?b|tn visa|green card|citizenship|citizen of|nationality|residency status|permanent resident|aufenthaltstitel|niederlassungserlaubnis|titre de s[eé]jour|permis de travail|verblijfsvergunning|permesso di soggiorno|visto de trabalho|zezwolenie na pobyt|uppeh[aå]llstillst[aå]nd|arbeitsvisum|visum)(?![\p{L}\p{N}])/iu,
  },
  {
    // Right to work. Written as prefixes rather than whole words because the
    // forms spell it a dozen ways ("authorised", "authorization", "authorized").
    category: "work-authorization",
    pattern:
      /(\bwork authoris|\bwork authoriz|\bemployment authoris|\bemployment authoriz|\bauthoris(?:ed|ation) to work|\bauthoriz(?:ed|ation) to work|\blegally (?:able|entitled|authoris|authoriz)|\bright to work\b|\beligib(?:le|ility) to work|\barbeitserlaubnis|\barbeitsberechtigung|\bberechtigt\b[^?.\n]{0,40}?\bzu\s+arbeiten|\bzur\s+arbeit\s+berechtigt|\bautoris[eé]e?\s+(?:à|a)\s+travailler|\bautorisation de travail|\bdroit de travailler|\bwerkvergunning|\brecht om te werken|\b(?:het\s+recht|gemachtigd|gerechtigd)\b[^?.\n]{0,50}?\bte\s+werken|\bautorizad[oa]\s+(?:para|a)\s+trabajar|\bautorizaci[oó]n (?:para trabajar|de trabajo)|\bautorizzat[oa]\s+a\s+lavorare|\bautorizzazione al lavoro|\bpermesso di lavoro|\bautorizad[oa]\s+(?:para|a)\s+trabalhar|\bautoriza[cç][aã]o (?:de trabalho|para trabalhar)|\bpozwolenie na prac[eę]|\bzezwolenie na prac[eę]|\bprawo do pracy|\barbetstillst[aå]nd|\br[aä]tt att arbeta|\bpermiso de trabajo)/i,
  },
  {
    // Pay. "compensation" is included knowing it also catches a question about
    // designing someone else's comp plan; that answer is one the candidate can
    // write, and the alternative is an invented salary expectation.
    //
    // Every compound takes an optional plural: "expectation" ends in a word
    // character, so the trailing \b makes the singular alone miss "pay
    // expectations" - the phrasing real forms actually use - while "salary
    // expectations" only ever matched by accident of the bare `salary`.
    category: "salary",
    pattern:
      /\b(?:(salary|salaries|compensation|remuneration|current pay|expected pay|desired pay|salary expectations?|pay expectations?|pay range|expected rate|desired rate|rate expectations?|hourly rate|day rate|equity expectations?|bonus expectations?)\b|(gehaltsvorstellung(?:en)?|gehaltswunsch|gehaltserwartung(?:en)?|gehalt|geh[aä]lter|verg[uü]tung|pr[eé]tentions? salariales?|salaire(?:s)?|r[eé]mun[eé]ration|salarisverwachting(?:en)?|salariswens(?:en)?|salaris|beloning|expectativas? salarial(?:es)?|pretensi[oó]n(?:es)? salarial(?:es)?|salario esperado|salarios?|remuneraci[oó]n|retribuzione attesa|aspettative salariali|retribuzione|stipendio|pretens(?:[aã]o|[oõ]es) salaria(?:l|is)|sal[aá]rio desejado|sal[aá]rios?|oczekiwania (?:finansowe|p[lł]acowe)|wynagrodzeni(?:e|a)|l[oö]nef[oö]rv[aä]nt(?:an|ning(?:ar)?)|l[oö]neanspr[aå]k(?:en)?|l[oö]n)(?![\p{L}\p{N}]))/iu,
  },
  {
    // Protected characteristics, plus the self-identification blocks that carry
    // them. Accommodation and medical questions sit here for the same reason.
    category: "demographic",
    pattern:
      /\b(?:(gender|sex|race|racial|ethnicity|ethnic|disabilit(?:y|ies)|veterans?|sexual orientation|pronouns|marital status|religion|religious|date of birth|birth ?date|your age|age range|age group|how old are you|eeoc?|equal (?:employment )?opportunity|protected (?:veteran|class)|self-?identif|reasonable accommodation|medical condition|pregnan)|(nationalit[aä]t|nationalitet|staatsangeh[oö]rigkeit|geschlecht|geburtsdatum|familienstand|nationalit[eé]|situation de famille|date de naissance|nationaliteit|geslacht|geboortedatum|burgerlijke staat|nacionalidad|g[eé]nero|fecha de nacimiento|estado civil|cittadinanza|nazionalit[aà]|identit[aà]\s+di\s+genere|genere(?!\s+(?:di|del|dello|della|dei|degli|delle)\b(?!\s+(?:appartenenza|identit[aà]|riferimento)))|data di nascita|nacionalidade|g[eê]nero|data de nascimento|obywatelstwo|narodowo[sś][cć]|p[lł]e[cć]|data urodzenia|medborgarskap|kön|f[oö]delsedatum)(?![\p{L}\p{N}]))/iu,
  },
  {
    // Background and legal history.
    category: "legal",
    pattern:
      /\b(criminal|convicted|convictions?|felony|felonies|misdemeanou?rs?|background check|drug (?:test|screen)|security clearance|clearance level|non-?compete|non-?disclosure|nda|terminated for cause|arrested|lawsuits?|litigation)\b/i,
  },
  {
    // Consent and agreement. An affirmative acceptance is the human's to give,
    // never the system's. This category is what the apply flow's original
    // consent-checkbox regex covered, and it must stay a superset of it: a
    // checkbox labelled only "Terms *" was caught by that regex's bare `terms`.
    //
    // The lookbehind is what makes keeping that word affordable. This predicate
    // now runs on free-text questions too, and "In terms of impact, what are you
    // proudest of?" is an ordinary question that must stay draftable. Excluding
    // the one idiom keeps the label coverage without eating the question.
    category: "consent",
    pattern:
      /\b(i (?:have )?read|i agree|i consent|i accept|consent to|privacy (?:notice|policy|statement)|(?<!\bin )terms\b|gdpr|data protection)\b/i,
  },
];

/**
 * Words on a checkbox that make ticking it a consent or an agreement. Every place
 * that handles checkboxes uses this one rule; extract.ts hands it to the page as text.
 *
 * It is the consent category without the "in terms of" exception, which is there for
 * free-text questions: on a checkbox the bare word always holds the box back.
 */
export const CONSENT_LABEL =
  /\b(i (?:have )?read|i agree|i consent|i accept|consent to|privacy (?:notice|policy|statement)|terms|gdpr|data protection)\b/i;

/**
 * Whether ticking a checkbox with this label is the human's to do.
 *
 * @param {string} text The label as the employer wrote it.
 * @returns {boolean}
 */
export function isConsentLabel(text) {
  return CONSENT_LABEL.test(String(text ?? ""));
}

/**
 * Which sensitive category a question or field label falls into, if any.
 *
 * @param {string} text The question or label as the employer wrote it.
 * @returns {SensitiveCategory | null} The category, or null when nothing matches.
 */
export function sensitiveCategory(text) {
  // Normalize to NFC first: an accented label typed with a combining character
  // ("Lo\u0308n") is the same visible word as "Lön", and the patterns carry the
  // precomposed forms only.
  const s = String(text ?? "").normalize("NFC");
  if (!s.trim()) return null;
  for (const { category, pattern } of SENSITIVE_PATTERNS) {
    if (pattern.test(s)) return category;
  }
  return null;
}

/**
 * Whether this question or field must never be auto-answered.
 *
 * @param {string} text The question or label as the employer wrote it.
 * @returns {boolean}
 */
export function isSensitiveQuestion(text) {
  return sensitiveCategory(text) !== null;
}
