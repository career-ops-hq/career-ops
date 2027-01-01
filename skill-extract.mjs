#!/usr/bin/env node
/**
 * skill-extract.mjs — the shared skill vocabulary + canonical extractor (#1896)
 *
 * Single source of truth for how career-ops recognizes and canonicalizes hard
 * skills. Lifted verbatim from upskill.mjs (the most-tested copy) so upskill,
 * jd-skill-gap, and analyze-patterns can converge on ONE vocabulary + canonical
 * form instead of three drifting ones — the drift class that shipped #1851
 * (CV "k8s" not suppressing JD "Kubernetes" is the same failure in jd-skill-gap).
 *
 * PR 1 of #1896 is a pure relocation: behavior is byte-identical to upskill's
 * former inline copy. `GO_SKILL_PATTERN` stays internal to extractSkills, and
 * canonicalize() passes unknown tokens through unchanged (no umbrella aliases —
 * "cloud" must never count as knowing AWS/GCP/Azure). Later PRs route
 * jd-skill-gap and analyze-patterns through this module.
 *
 * Pure + dependency-free, so it's unit-testable without a tracker or network.
 */

// Skill tokenizer. Superset of the tech regex in analyze-patterns.mjs
// (deliberately duplicated — see #1520 discussion: extracting a shared module
// from a tested core script is a follow-up once both call sites are stable).
export const SKILL_TOKENS = [
  // Languages
  'JavaScript', 'TypeScript', 'Python3', 'Python', 'Ruby', 'Java', 'Golang', 'PHP',
  'Kotlin', 'Elixir', 'C\\+\\+', 'C#', 'C Sharp', '\\.NET', 'dotnet', 'SQL',
  // Rust, Swift and Scala are ordinary words too ("rust" calm, "a swift
  // response", "breed scala"); they live in AMBIGUOUS_SKILL_PATTERN below and
  // need the capital letter, like Go and Excel.
  // Frontend / frameworks
  // A bare "Vue" is also the French noun ("une vue d'ensemble", "vue sur la mer",
  // "point de vue"), so it does not match before d/de/des/du/sur or after a
  // French determiner, adjective or preposition (de/du/une/la/bonne/par, ...);
  // a version digit after it ("expérience de Vue 3") is the framework again.
  // "en Vue" ("applications en Vue") is a technical mention - the noun use
  // "en vue" continues with de/du and the lookahead already rejects those.
  // "en" is a noun context too
  // ("une vue en plongée") but also a real technical mention ("applications
  // Vue en production"), so "Vue en" is rejected only when what follows is not
  // a deployment word (production, développement, dev, équipe, test).
  // "Next JS", "Node JS", "React JS", "Vue JS" and a bare "Vue" are how many
  // postings write these frameworks. Unlisted, the space splits the name in
  // jd-skill-gap ("Next", "JS"), and a CV that writes "Next.js" then misses it.
  'React Native', 'ReactJS', 'React JS', 'React\\.js', 'Angular', 'Vue\\.?js', 'Vue JS', '(?:Vue(?=\\s+\\d)|(?<!\\b(?:de|du|des|une|un|la|le|les|cette|ce|cet|mon|ma|ton|ta|son|sa|par|bon|bonne|beau|bel|belle|nouveau|nouvel|nouvelle|meilleur|meilleure|autre|tout|toute|m\\u00eame|meme|seul|seule|petit|petite|grand|grande|premier|premi\\u00e8re|premiere)\\s+)Vue(?!\\s+(?:d|de|des|du|sur)(?!\\w)|\\s+d[\'\u2019])(?!\\s+en(?!\\w)(?!\\s*(?:production|d\\u00e9veloppement|developpement|dev|\\u00e9quipe|equipe|test)(?!\\w))))', 'Svelte', 'Next\\.?js', 'Next JS',
  'Django', 'Flask', 'FastAPI', 'Laravel', 'Symfony',
  // Rails, Spring and React are also common words ("payment rails", "spring
  // into action", "react to incidents"); see AMBIGUOUS_SKILL_PATTERN below.
  'Node\\.?js', 'NodeJS', 'Node JS', 'ASP\\.NET',
  // Data stores
  'MongoDB', 'Mongo', 'MySQL', 'PostgreSQL', 'Postgres', 'Redis', 'Elasticsearch',
  'Snowflake', 'BigQuery', 'Databricks', 'DynamoDB', 'Cassandra',
  // APIs / messaging
  'GraphQL', 'gRPC', 'Kafka', 'RabbitMQ',
  // Cloud / infra
  'AWS', 'Amazon Web Services', 'GCP', 'Google Cloud Platform', 'Google Cloud', 'Azure', 'Docker', 'Kubernetes', 'k8s', 'Terraform',
  'Ansible', 'Helm', 'Jenkins', 'GitHub Actions', 'GitLab CI', 'Git', 'CI/CD', 'CICD',
  'Prometheus', 'Grafana', 'Datadog', 'Supabase', 'Inngest', 'Linux',
  // Data / ML / AI
  'PyTorch', 'TensorFlow', 'scikit-learn', 'Scikit Learn', 'Pandas', 'NumPy', 'PySpark',
  // Spark is the everyday verb and noun too ("spark your career"); see
  // AMBIGUOUS_SKILL_PATTERN below.
  'Airflow', 'dbt', 'MLOps', 'MLflow', 'LangChain', 'LlamaIndex',
  'Hugging Face', 'RAG', 'LLMs?', 'Prompt Engineering',
  'Machine Learning', 'Computer Vision', 'NLP',
  // How an LLM application invokes tools (#5292). LLM-engineering postings name
  // it as a requirement in its own right, and in jd-skill-gap an unlisted phrase
  // is split into two meaningless gaps ("Tool", "Calling"). The two names stay
  // separate skills: no alias between them.
  'Function Calling', 'Tool Calling',
  // Other spellings of the AI/ML tokens above (2026-10-04), each aliased to its
  // display name in CANONICAL. jd-skill-gap and upskill compare a CV with a JD
  // only through that name, so a spelling missing here turns a skill the CV
  // lists into a reported gap: the shipped example CV
  // examples/dual-track-engineer-instructor/cv.md writes "HuggingFace
  // Transformers" under Skills, and jd-skill-gap listed Hugging Face as a gap.
  // The spelled-out NLP and LLM forms are the pairs keyword-match.mjs's
  // SYNONYMS already treats as one skill.
  //
  // Left out on purpose: the verb forms ('fine-tune', 'fine-tuned'). Both are
  // ordinary prose in GTM and ops writing ("fine-tune campaign spend"), so a
  // match says nothing about models: in a posting it mints the phantom gap the
  // 'CSM' note below describes, and in a CV it reads as knowing Fine-tuning, the
  // silent "no gap found" the Demandbase note calls worse than a visible gap.
  // The noun is just as common in that prose, but it is also the skill's name,
  // so it is matched outside this list, and only where it names the skill: see
  // FINE_TUNING_PATTERN.
  'HuggingFace', 'Hugging-Face', 'ML Ops', 'ML-Ops', 'sklearn',
  'Retrieval-Augmented Generation', 'Retrieval Augmented Generation',
  'Large Language Models?', 'Natural Language Processing',
  // Analytics / enterprise
  'Tableau', 'Power BI', 'PowerBI', 'Looker', 'Salesforce', 'SAP', 'Oracle',
  // Work tracking and design (added 2026-12-03, with 'Git', 'Linux',
  // 'Machine Learning' and 'Oracle' above and EXCEL_SKILL_PATTERN below).
  // jd-skill-gap drops a requirement's capitalized first word unless this list
  // knows it (#5280, #8218), so "Jira experience preferred" gave no skill at
  // all, and "Machine Learning" came out as two gaps, as "Prompt Engineering"
  // did before #5292. 'Oracle' is also an employer's name, like 'Salesforce'
  // and 'Snowflake'.
  'Jira', 'Figma',
  // Testing / QA (added 2026-09-20). The vocabulary had NO testing term at all,
  // so a testing-framework gap could never surface however often JDs demanded
  // one — 16 reports name TDD, 13 JUnit, 10 Jest. Same structural blindness the
  // certification block below was added to fix, one category over.
  'JUnit', 'TestNG', 'NUnit', 'xUnit', 'MSTest', 'Cucumber', 'Mockito',
  'Jest', 'pytest', 'Selenium', 'Playwright', 'Cypress', 'Karate', 'Postman',
  'TDD', 'BDD',
  // Observability (added 2026-09-20). Prometheus/Grafana/Datadog were already
  // above under Cloud/infra; the log-and-trace half of the stack was not, so a
  // posting asking for "Grafana, ELK, Splunk" scored as a partial hit. 'ELK' is
  // case-insensitive like its neighbours: the animal and the Illinois town both
  // exist, but extraction runs over gap descriptions only, never the whole
  // report, so a location line can't reach it.
  'OpenTelemetry', 'OTel', 'ELK', 'Splunk', 'CloudWatch',
  // ── Certifications, frameworks and methodologies (added 2026-08-07) ──────
  // Every token above this line is an engineering tool. That made `upskill`
  // structurally blind to the gap class that actually screens out delivery and
  // program-management candidates: credentials. Measured on a 138-report corpus,
  // PMP appeared in 41 reports and ITIL in 26, while the top-ranked gap the tool
  // could see scored 1.9 off a SINGLE report. The vocabulary, not the scoring,
  // was the constraint.
  //
  // Longest-first within each family so alternation prefers the specific form
  // ('Lean Six Sigma' before 'Six Sigma'), matching the existing
  // 'React Native'-before-'React' convention above.
  // Both spellings of every fused credential. A certification the user HOLDS
  // and writes the ordinary way must not come back as a gap: the tool then
  // tells them to go and earn something already on their CV, which is worse
  // than the silence this vocabulary was added to fix, because it is
  // confidently wrong. 'Certified Scrum Master' with the space is how most
  // people write it; 'PMI ACP', 'PRINCE 2', 'Six-Sigma' are the same story with
  // a hyphen or space moved. Each spaced form canonicalizes to the SAME display
  // string as its fused sibling (see CANONICAL), so recognition and the
  // known-skills set agree however the CV happens to spell it.
  'PMI-ACP', 'PMI ACP', 'PgMP', 'CAPM', 'PMBOK', 'PMP',
  'PRINCE2', 'PRINCE 2',
  'Certified Scrum Product Owner', 'Certified ScrumMaster', 'Certified Scrum Master', 'CSPO',
  'ITIL', 'COBIT', 'TOGAF',
  'Lean Six Sigma', 'Lean Six-Sigma', 'Six Sigma', 'Six-Sigma',
  'CISSP', 'CISM', 'CIPP',
  // DELIBERATELY OMITTED — 'CSM', and kept out on purpose after review (#2603).
  // It is a legitimate abbreviation for Certified ScrumMaster, but in job-ad
  // prose it far more often expands to Customer Success Manager, and the
  // collision lands hardest on exactly the people this vocabulary was added for:
  // program, product and delivery managers, whose postings are the ones that say
  // "part Customer Success Manager (CSM)". The fixture in
  // tests/skill-extract.test.mjs pins that sentence.
  //
  // The trade is asymmetric and runs the other way from the spellings above. A
  // missing alias costs a real credential ONCE, in a note the user can see and
  // correct. Admitting 'CSM' would mint a phantom certification gap out of every
  // customer-success posting the scanner touches, and "go get certified" for a
  // credential the role never asked for is advice with no fix attached.
  //
  // Both unambiguous spellings — 'Certified ScrumMaster' and 'Certified Scrum
  // Master' — are listed above and carry no such collision, so the credential is
  // still recognized whenever it is written out. CAPM and CIPP stay in for the
  // same reason: neither has an everyday expansion competing for the acronym.
  //
  // 'SAFe' is NOT here either — it is handled case-sensitively below, for the
  // same reason 'Go' is: 'safe' is an everyday English word.

  // ── Marketing / GTM / revenue operations (added 2026-08-30) ──────────────
  // The certification block above records that the vocabulary, not the scoring,
  // was the constraint for delivery and program managers. The same hole ran one
  // discipline further over: every token above this line is an engineering tool
  // or a delivery credential, so a marketing-operations candidate was
  // structurally invisible to the gap map.
  //
  // Measured on a real marketing-operations corpus: "ABM" was logged as an
  // explicit soft_gap in several linked reports — twice flagged in the report
  // text itself as a recurring gap — and never once reached the output. The
  // map's top-ranked entry was instead an observability vendor's name, matched
  // out of the provenance asides inside those very ABM sentences (a report
  // logging a recurring gap tends to cite the sibling companies where it was
  // logged before). The same blindness ran on the known-skills side: a
  // marketing cv.md yielded a known-skills set of FIVE, so almost nothing could
  // be excluded as already-held.
  //
  // Longest-first within each family, matching the 'React Native'-before-'React'
  // and 'Lean Six Sigma'-before-'Six Sigma' convention above.
  'Account-Based Marketing', 'Account Based Marketing', 'ABM',
  'Demand-Side Platform', 'Demand Side Platform', 'DSPs', 'DSP',
  // Only the MEDIA senses of "programmatic" — see the omission note below.
  'Programmatic Advertising', 'Programmatic Display', 'Programmatic Media',
  'Programmatic Buying',
  'Media Agency Management', 'Media Agencies', 'Media Agency',
  'Demand Generation', 'Demand Gen',
  'Marketing Automation', 'Marketing Operations',
  'Revenue Operations', 'RevOps',
  'Lifecycle Marketing', 'Growth Marketing', 'Product Marketing',
  'Partner Marketing', 'Performance Marketing', 'Field Marketing',
  'Content Marketing', 'Email Marketing',
  'Paid Media', 'Paid Social', 'Paid Search',
  'Conversion Rate Optimization',
  'Marketing Mix Modeling', 'Media Mix Modeling', 'Incrementality',
  'Lead Scoring', 'Marketing Attribution',
  // 'SEMrush' precedes 'SEM' by convention; the (?!\w) boundary already stops
  // 'SEM' from firing inside it, and the ordering keeps that independent of the
  // boundary rule.
  'SEMrush', 'SEO', 'SEM', 'PPC',
  // Platforms a marketing CV actually lists. These earn their place mostly on
  // the KNOWN side of the comparison: without them the known-skills set built
  // from a marketing cv.md cannot suppress anything the candidate already has.
  'HubSpot', 'Marketo', 'Pardot', 'Braze', 'Klaviyo', 'OneSignal', 'Intercom',
  'Ahrefs', 'Demandbase', '6sense', 'Google Tag Manager', 'Google Analytics',
  'Google Ads', 'GA4', 'Amplitude', 'Mixpanel', 'n8n', 'Zapier',
  //
  // DELIBERATELY OMITTED from this block, on the same asymmetry the 'CSM' note
  // above sets out — a missing token costs a real skill once, visibly, while a
  // colliding one mints a phantom gap out of ordinary prose on every posting:
  //
  //   'CRO'          — Conversion Rate Optimization in marketing copy, Chief
  //                    Revenue Officer in the org chart, and GTM postings are
  //                    full of the second ("reports to the CRO"). The spelled-out
  //                    'Conversion Rate Optimization' is listed instead.
  //   'GEO'          — Generative Engine Optimization in AI-search work, and
  //                    "geography" everywhere else, including the location prose
  //                    in most postings ("the EMEA geo").
  //   'Programmatic' — bare, it is an everyday engineering adjective
  //                    ("programmatic access to the API"). Only the media senses
  //                    are listed above; each canonicalizes to 'Programmatic',
  //                    so the display name survives without the collision.
  //   'Segment'      — the CDP, but "segment" is an everyday noun in exactly the
  //                    prose this block was added to read.
  //   'Iterable'     — the ESP, but this module is shared with jd-skill-gap,
  //                    which runs over full engineering JDs where "iterable" is
  //                    a language term.
  //   'MOps'/'MMM'   — abbreviations whose expansions are already listed and
  //                    whose bare forms read as noise ("mops", "mmm").
];

// 'SAFe' cannot join the case-insensitive list — "a safe environment", "safe to
// assume", "safety" would all register a certification. Same failure mode as
// 'Go', and the same fix: a separate CASE-SENSITIVE pass matching only the exact
// standalone token 'SAFe'. The trailing (?!\w) keeps "SAFety" from matching
// while still allowing "SAFe 6", "SAFe," and "(SAFe)".
const SAFE_CERT_PATTERN = /(?<!\w)SAFe(?!\w)/;

// \b fails at symbol edges (\bC\+\+\b needs a word char AFTER the +, \b\.NET
// needs one BEFORE the dot), so C++/C#/.NET would never match standalone.
// (?<!\w)/(?!\w) are equivalent to \b for word-char edges and correct for
// symbol edges.
// A posting writes a spaced token with a doubled space or a tab as readily as
// with one space ("Next  JS"), so the gap between a token's words matches a run
// of horizontal whitespace. Not \s: a Skills section that ends with "Product"
// and one that starts with "Marketing" are two lines, not that skill. The token
// list stays the only table of spellings, and canonicalize collapses the run so
// the match still resolves to the display form (#8922).
const spaced = (token) => token.replace(/ /g, '[ \\t]+');

export const SKILL_PATTERN = new RegExp(
  '(?<!\\w)(?:' + SKILL_TOKENS.map(spaced).join('|') + ')(?!\\w)',
  'gi'
);

// "Go" is an everyday English word, so it can't join the case-insensitive
// token list ("go the extra mile" would register a skill). Match it in a
// separate CASE-SENSITIVE pass: only the exact standalone token "Go" counts
// as the language; prose "go"/"GO" never do. "Golang" still resolves to "Go"
// via the main pattern + CANONICAL. A trailing hyphen also disqualifies:
// capitalized business phrases like "Go-to-market" and "Go-live" are not the
// language (punctuation like "Go," "Go/Rust" "(Go)" still counts).
const GO_SKILL_PATTERN = /(?<!\w)Go(?![\w-])/;

// Where grammar capitalizes the first word, so a capital letter there says
// nothing about meaning: the start of a line, after a sentence end, and after
// a list marker. A plain line start counts because a line break in posting
// text mostly starts a new block. In the sample of 1,479 English job postings
// used below, 40 of 40 lines drawn at random from those that follow a line
// with no closing punctuation began a heading or a list line, 6 of them with
// a verb ("Possess exceptional communication"). Two places only look like a
// start. A line right after one that ends in "or" or "and" goes on with that
// sentence ("Python or\nGo to build services"), unless it opens with a list
// marker: 7 of the 9 such lines in the sample start a new item. The period
// that closes "e.g." or "i.e.", in any letter case, ends no sentence ("e.g. Go
// to build services"); after another abbreviation, such as "U.S.", it can.
// GO_VERB_OPENER and EXCEL_VERB_OPENER both begin with it.
// A blank line is no start of its own: the next line with text has one. Trying
// each blank line read the rest of the run every time, so 40,000 of them in a
// row took about 9 seconds.
const SENTENCE_START = String.raw`(?:^(?![^\S\r\n\u2028\u2029]*[\r\n\u2028\u2029])(?<!\b(?:or|and)[ \t]*\r?\n?)|^(?=[ \t]*[-*+•·])|(?<![Ee]\.[Gg]|[Ii]\.[Ee])[.!?])\s*(?:[-*+•·]\s*)?`;

// At the start of a sentence or a list item, grammar capitalizes the verb too.
// There "Go" followed by a word the verb takes reads as the verb: "Go above
// and beyond", "Go beyond the brief", "Go the extra mile", "Go to market",
// "Go live with the new system", and "Go To Market Lead" in title case.
// extractSkills() removes those openers before GO_SKILL_PATTERN runs, like
// EXCEL_VERB_OPENER below. Any other next word ("Go or Rust", "Go, Python",
// "Go is a plus"), or a place inside a sentence ("Python or Go to build
// services"), still counts. A list item such as "- Go to build our CLIs" is
// lost with them, the cheaper mistake by the reasoning at EXCEL_SKILL_PATTERN.
// In a sample of 1,479 English job postings, the two capitalized mentions
// that open a sentence or a list item are both the verb ("Go above and
// beyond" and "Go to" a website); the other 13 name the language after other
// words.
const GO_VERB_OPENER = new RegExp(String.raw`${SENTENCE_START}Go\s+(?:[Aa]bove|[Bb]eyond|[Tt]he|[Tt]o|[Ll]ive)\b`, 'gm');

// 'Excel' is an everyday verb too ("excel in a fast-paced environment"), so it
// gets the same treatment: a CASE-SENSITIVE pass of its own, and no 'excel' key
// in CANONICAL (the 'safe' note there says why). As with 'Go', a CV has to write
// it "Excel" for it to count. In a sample of 1,479 English job postings, a
// case-insensitive token would have added Excel to 11 postings that never name
// the spreadsheet, 10 of them through the verb, and this pass misses 12 that
// write it only in lowercase ("good in excel"). A missed mention costs the
// skill once; a matched verb reports a requirement the posting never made.
//
// 'Agile' is left out on the same measurement, because case separates its
// senses poorly. Of the 83 postings in the sample that mention the method, 23
// write it only in lowercase ("an agile team"), which a case-sensitive pass
// would miss, and a token would add it to 25 postings that use the word only
// as an adjective or for flexible working ("agile and adaptable", "agile
// working").
const EXCEL_SKILL_PATTERN = /(?<!\w)Excel(?!\w)/;

// At the start of a sentence or list item, "Excel at" and "Excel in" can
// open a verb phrase. A standalone level can name the spreadsheet, and
// "of proficiency" can continue on the next line. A subject or qualifier
// must name a spreadsheet feature, even if its text wraps within the item.
const EXCEL_VERB_OPENER = new RegExp(String.raw`${SENTENCE_START}Excel\s+(at|in)\b`, 'gm');
const EXCEL_PROFICIENCY_LEVEL = /^[ \t]+(?:an?[ \t]+)?(?:basic|intermediate|advanced|expert)[ \t]+level\b[ \t]*/;
const EXCEL_LEVEL_OF_PHRASE = /^(?:(?:\r\n|[\r\n\u2028\u2029])[ \t]*)?of\b([ \t]+proficiency\b)?/i;
const EXCEL_PROFICIENCY_SUBJECT = /^(?:(?:\r\n|[\r\n\u2028\u2029])[ \t]*)?(?:in|at|with)\b/i;
const EXCEL_LEVEL_QUALIFIER = /^[,;:(][ \t]*(?:(?:\r\n|[\r\n\u2028\u2029])[ \t]*)?(?:especially|particularly)[ \t]+(?:in|at|with)\b/i;
const EXCEL_QUALIFIER_END = /[,;.!?)]|(?:\r\n|\r(?!\n)|[\n\u2028\u2029])[ \t]*(?=[\r\n\u2028\u2029•·]|(?:[-*+]|\d+[.)]|#{1,6})[ \t])/;
const EXCEL_FEATURE = /\b(?:pivot\s*tables?|spreadsheets?|workbooks?|formulas?|macros?|VBA|[HVX]LOOKUP|Power\s+Query)\b/i;

// The periods in "e.g." and "i.e." do not end the qualifier.
const LATIN_ABBREVIATION = /\b(?:e\.g|i\.e)\./gi;

function hasExcelFeature(clause) {
  const end = clause.replace(LATIN_ABBREVIATION, abbr => abbr.replace(/\./g, ' ')).search(EXCEL_QUALIFIER_END);
  return EXCEL_FEATURE.test(end === -1 ? clause : clause.slice(0, end));
}

function isExcelProficiency(afterAt) {
  const level = EXCEL_PROFICIENCY_LEVEL.exec(afterAt);
  if (!level) return false;

  let continuation = afterAt.slice(level[0].length);
  const ofPhrase = EXCEL_LEVEL_OF_PHRASE.exec(continuation);
  if (ofPhrase) {
    if (!ofPhrase[1]) return false;
    continuation = continuation.slice(ofPhrase[0].length).replace(/^[ \t]+/, '');
    const subject = EXCEL_PROFICIENCY_SUBJECT.exec(continuation);
    if (subject) return hasExcelFeature(continuation.slice(subject[0].length));
  }
  if (!/^(?:$|[\r\n\u2028\u2029.,;:()])/.test(continuation)) return false;

  const qualifier = EXCEL_LEVEL_QUALIFIER.exec(continuation);
  return !qualifier || hasExcelFeature(continuation.slice(qualifier[0].length));
}

// Rails, Swift, Rust, Scala, Spark, Spring and React are ordinary words as
// often as they are skill names ("payment rails", "a swift response", "in alle
// rust", "een breed scala", "spark your career", "spring into action", "react
// to incidents"), so they cannot join the case-insensitive token list: a
// posting that never asks for one of them still got the skill. Like 'Go' and
// 'Excel' above they are matched in a CASE-SENSITIVE pass instead, and the
// canonicalize() map still resolves the lowercase spelling of a listed skill
// (a CV Skills list that writes "react") to its display name.
const AMBIGUOUS_SKILL_PATTERN = /(?<!\w)(?:Rails|Swift|Rust|Scala|Spark|Spring|React)(?!\w)/g;
const AMBIGUOUS_SKILL_NAMES = new Set(['rails', 'swift', 'rust', 'scala', 'spark', 'spring', 'react']);

// Clear pairs where a posting writes the skill in lowercase, and only that
// skill fits ("ruby on rails", "apache spark", "swift language", "spring
// boot"). These count in any case, the way the token list would have. Word
// boundaries keep them from firing inside another word ("Trust language",
// "offspring framework"). A posting wraps at the column edge, so the words
// of a pair also match across a single line break between them; a blank
// line still separates two blocks and is not a match.
const PHRASE_GAP = String.raw`(?:[ \t]+|[ \t]*(?:\r\n|[\r\n\u2028\u2029])[ \t]*)`;
const AMBIGUOUS_SKILL_PHRASES = [
  [new RegExp(String.raw`(?<!\w)ruby${PHRASE_GAP}on${PHRASE_GAP}rails(?!\w)`, 'gi'), 'Rails'],
  [new RegExp(String.raw`(?<!\w)apache${PHRASE_GAP}spark(?!\w)`, 'gi'), 'Spark'],
  [new RegExp(String.raw`(?<!\w)spring${PHRASE_GAP}boot(?!\w)`, 'gi'), 'Spring'],
  [new RegExp(String.raw`(?<!\w)spring${PHRASE_GAP}framework(?!\w)`, 'gi'), 'Spring'],
  [new RegExp(String.raw`(?<!\w)swift${PHRASE_GAP}language(?!\w)`, 'gi'), 'Swift'],
  [new RegExp(String.raw`(?<!\w)rust${PHRASE_GAP}language(?!\w)`, 'gi'), 'Rust'],
  [new RegExp(String.raw`(?<!\w)scala${PHRASE_GAP}language(?!\w)`, 'gi'), 'Scala'],
];

// Where grammar capitalizes the first word of a sentence or list item, the
// capital says nothing about meaning ("Swift and friendly communication",
// "Spark your career", "React to incidents quickly"), the same problem
// GO_VERB_OPENER and EXCEL_VERB_OPENER handle. There the word counts as the
// skill only when what follows names the technology: a list separator or the
// end ("Swift, Rust", "React."), a capitalized continuation ("Spring Boot",
// "React Native", "Rust language"), "is"/"are" ("Swift is a plus"), "and"/
// "or" before another skill ("Swift and Python"), or a technical qualifier.
const AMBIGUOUS_SKILL_OPENER = new RegExp(
  String.raw`${SENTENCE_START}(Rails|Swift|Rust|Scala|Spark|Spring|React)(?!\w)`, 'gm'
);

// A hard-wrapped line after a comma or clear continuation word continues the
// same sentence ("We build services in\nRust daily"), so its capital does not
// make an ambiguous name a sentence opener. Bullets and blank lines still do.
const WRAPPED_CONTINUATION_END = /(?:[,;]|\b(?:a|about|across|after|among|an|as|at|before|between|build|builds|by|develop|develops|for|from|in|including|into|know|knows|learn|learns|like|need|needs|of|on|onto|our|over|per|prefer|prefers|require|requires|the|their|these|this|those|through|to|under|understand|understands|upon|use|uses|using|via|with|within|without|write|writes|your))$/i;

// A requirement heading ("What we are looking for", "Looking for",
// "The skills we are looking for") ends a block rather than wrapping into the
// next line, even though it ends in "for"/"on"/"with". Ordinary sentences
// ending in "responsible for" or "looking for" still continue onto the next
// line and are left to the prose filter.
// Headings ending in "need"/"require" match only their tight heading shape
// ("Skills you need", "Requirements and skills we need", "Experience we
// require"); an ordinary sentence such as "Experience building our platform
// taught us that we need" still wraps onto the next line.
const REQUIREMENT_HEADING = /^(?:what|who|whom|which)\b[^.!?,;]*$|^(?:looking|searching|seeking|hiring)\s+(?:for|after)$|^(?:the\s+)?(?:(?:skills?|requirements?|qualifications?)(?:[ \t]+(?:and|&|\+)[ \t]+(?:skills?|requirements?|qualifications?))*?|experience)(?:[ \t]+(?:that[ \t]+)?(?:you|we))?[ \t]+(?:need|needs|require|requires)[ \t]*:?$|^(?:the\s+)?(?:skills?|requirements?|qualifications?|experience|role|position|candidate|profile)\b[^.!?,;]*\b(?:looking|searching|seeking|hiring)\s+(?:for|after)$/i;
const AMBIGUOUS_SKILL_QUALIFIER = /^(?:is|are|for|language|programming|developer|developers|engineer|engineers|development|application|applications|app|apps|experience|expertise|knowledge|framework|frameworks|skills?|runtime|toolchain|compiler|library|libraries|code|coding|ui|boot|native|js|api|apis|services?|web|backend|frontend|full-stack|stack|version|versions|ecosystem|engine|hooks?|components?|states?|props|contexts?|jobs?|clusters?|streams?|dataframes?|pipelines?|modules?|plugins?|extensions?|packages?|tools?|queries|query|templates?|functions?|classes?|scripts?|projects?|deployments?|containers?|endpoints?|models?|agents?|workflows?|integrations?|implementations?|configurations?|config|setups?|patterns?|concepts?|fundamentals?|basics?|internals?|sdks?|cli|tests?|testing|dashboards?|interfaces?|systems?|platforms?|architectures?|solutions?|ios|macos|watchos|tvos|swiftui|uikit|proficienc(?:y|ies)|backgrounds?|mastery|tuning|(?:server|client)[ -]side(?:[ \t]+rendering)?|dependency(?:[ \t]+injection)?)\b/i;

// A list or annotation delimiter after optional spaces still introduces the
// skill's context ("- React (required)", "- React – 3+ years"); a spaced dash
// before a year is a date ("- Spring - 2026"), not an annotation.
const AMBIGUOUS_SKILL_LIST_SEPARATOR = /^[ \t]*(?:[(\[&+\/|]|[-–—](?![ \t]*(?:19|20)\d{2}(?!\d)))/;

// A prepositional phrase after the name still names the technology when the
// context is technical ("- React in production", "- Rust at scale", "- React
// in the browser"); ordinary prose ("- React in a friendly team") does not.
const AMBIGUOUS_IN_AT_TECH = /^(?:production(?:[ -]grade)?|scale|enterprise|the[ \t]+(?:browser|server|backend|frontend|cloud|web))\b/i;

// "In real time" is also the ordinary adverbial of the verb "react" ("React
// in real time to customer feedback"), so for React it names the skill only
// when the entry stops there ("- React in real time"); a clause that goes on
// in words ("to ...", "with ...", "as ...") is the verb. A blank line ends
// the entry, so the lookahead only crosses horizontal whitespace: a separate
// paragraph ("- React in real time\n\nTypeScript") still counts. The other
// ambiguous names take "real-time" as a technical continuation ("- Rust in
// real-time embedded systems", "- Spark in real-time data pipelines").
const AMBIGUOUS_IN_REAL_TIME = /^real[ -]time\b/iu;
const AMBIGUOUS_IN_REAL_TIME_ENTRY = /^real[ -]time\b(?![ \t]*[\p{L}\p{N}])/iu;

// A function word from French, Spanish or Portuguese after the name means the
// line is a non-English requirement ("React de préférence"), not English prose.
const ROMANCE_FUNCTION_WORD = /^(?:de|du|des|la|le|les|un|une|et|ou|en|au|aux|avec|pour|sur|dans|par|sans|à|del|el|los|las|y|o|con|para|por|sobre|sin|do|da|dos|das|em|com|sem)$/i;

// Requirement and optionality wording in the same languages (React souhaité,
// React requis, React deseable, React obrigatório) marks a skill bullet, not
// English prose.
const ROMANCE_REQUIREMENT_WORD = /^(?:souhait[ée]e?|requis[e]?|exig[ée]e?|obligatoire|appr[ée]ci[ée]e?|deseable|requerid[oa]|obrigat[óo]ri[oa]|desej[áa]vel)$/i;

function isKnownSkillWord(token) {
  const clean = token.replace(/^[(\["']+/, '').replace(/[),;:.!?"']+$/, '');
  if (!clean) return false;
  if (AMBIGUOUS_SKILL_NAMES.has(clean.toLowerCase())) return true;
  SKILL_PATTERN.lastIndex = 0;
  const matched = SKILL_PATTERN.exec(clean);
  SKILL_PATTERN.lastIndex = 0;
  return Boolean(matched && matched.index === 0 && matched[0].length === clean.length);
}

// Optional or required wording right after a skill name on the same line
// ('Rust preferred', 'Rust required', 'Rust a must', 'Rust would be nice to
// have'). It has to run to the end of the line or clause, the way
// requirementLineClass() in jd-skill-gap.mjs reads that wording, so ordinary
// prose that merely opens with one of these words ('Spring would bring hiring
// back') is still read as prose.
const AMBIGUOUS_SKILL_REQUIREMENT_TAIL = String.raw`(?:[ \t]*[.!]?)?[ \t]*(?=$|[\r\n\u2028\u2029.,;)])`;
const AMBIGUOUS_SKILL_REQUIREMENT_WORD = String.raw`(?:a[ \t]+)?(?:plus|preferred|required|mandatory|essential|nice[- ]to[- ]have|desirable|optional|bonus|must[- ]have)`;
const AMBIGUOUS_SKILL_OPTIONALITY = new RegExp(
  String.raw`^[ \t]+(?:${AMBIGUOUS_SKILL_REQUIREMENT_WORD}`
  + String.raw`|a[ \t]+must(?:[- ]have)?`
  + String.raw`|would[ \t]+be[ \t]+(?:${AMBIGUOUS_SKILL_REQUIREMENT_WORD}|(?:a[ \t]+)?must(?:[- ]have)?|great[ \t]+(?:plus|asset|addition|fit)|an?[ \t]+(?:asset|addition|fit))`
  + String.raw`)${AMBIGUOUS_SKILL_REQUIREMENT_TAIL}`,
  'i'
);

function isProseAmbiguousOpener(text, wordEnd, skillName) {
  const after = text.slice(wordEnd);
  if (!after || /^[^\w\s]/.test(after) || AMBIGUOUS_SKILL_LIST_SEPARATOR.test(after)) return false;
  // Optionality wording after the name is the line's requirement wording, not prose.
  if (AMBIGUOUS_SKILL_OPTIONALITY.test(after)) return false;
  const first = /^[ \t]+(\S+)/.exec(after);
  if (!first) return false; // end of line: a list entry
  const next = first[1];
  if (/^[A-Z]/.test(next)) return false; // Spring Boot, Rust language, Swift 5?
  if (/^[0-9]/.test(next)) {
    // A version number names the technology ("React 18", "Swift 5", "Rust
    // 1.80"); a four-digit year is a date ("Spring 2026").
    return /^(?:19|20)\d{2}(?!\d)/.test(next);
  }
  const word = next.toLowerCase().replace(/[^\p{L}\p{N}-]+$/u, '');
  if (/^(?:is|are)$/.test(word)) return false;
  if (ROMANCE_FUNCTION_WORD.test(word) || ROMANCE_REQUIREMENT_WORD.test(word)) return false;
  if (/^(?:and|or)$/.test(word)) {
    const rest = after.slice(first[0].length);
    const second = /^[ \t]+(\S+)/.exec(rest);
    return Boolean(second) && !/^[A-Z0-9]/.test(second[1]) && !/^[^\w\s]/.test(second[1])
      && !isKnownSkillWord(second[1]);
  }
  if (word === 'in' || word === 'at') {
    const rest = after.slice(first[0].length).trimStart();
    if (isKnownSkillWord(first[1]) || AMBIGUOUS_IN_AT_TECH.test(rest)) return false;
    if (AMBIGUOUS_IN_REAL_TIME.test(rest)) {
      return skillName === 'React' && !AMBIGUOUS_IN_REAL_TIME_ENTRY.test(rest);
    }
    return true;
  }
  if (word === 'with') {
    const rest = after.slice(first[0].length);
    const context = /^[ \t]+(\S+)/.exec(rest);
    if (!context) return true;
    if (/^[A-Z]/.test(context[1]) || isKnownSkillWord(context[1])) return false;
    return !AMBIGUOUS_SKILL_QUALIFIER.test(rest.trimStart());
  }
  return !AMBIGUOUS_SKILL_QUALIFIER.test(word);
}

// A lowercase everyday-word skill name still names the skill when it stands as
// a list entry of its own ("react, rust", "- rust", "Skills: react"). Ordinary
// prose ("payment rails", "react to incidents") has no such entry.
function listEntryAmbiguousSkills(text) {
  const found = [];
  const addEntry = (part) => {
    const entry = part.trim()
      .replace(/^[-*+•·]\s*/, '')
      .replace(/^[*_]+|[*_]+$/g, '')
      .trim()
      .replace(/[.,;:)]+$/, '')
      .toLowerCase();
    if (AMBIGUOUS_SKILL_NAMES.has(entry)) found.push(canonicalize(entry));
  };
  for (const line of text.split(/\r\n|[\r\n\u2028\u2029]/)) {
    const chunks = [line];
    for (const m of line.matchAll(/\(([^()]*)\)/g)) chunks.push(m[1]);
    for (const chunk of chunks) {
      for (const part of chunk.split(/[,;|:]+/)) {
        const slashParts = part.split('/');
        if (slashParts.length > 1 && slashParts.every(p => /^\s*(?:[-*+•·]\s*)?\S+\s*$/.test(p))) {
          slashParts.forEach(addEntry);
        } else {
          addEntry(part);
        }
      }
    }
  }
  return found;
}

function isWrappedSkillContinuation(text, skillStart) {
  let i = skillStart - 1;
  while (i >= 0 && (text[i] === ' ' || text[i] === '\t')) i--;
  if (i < 0) return false;
  const ch = text.charCodeAt(i);
  if (ch === 10) i -= i > 0 && text.charCodeAt(i - 1) === 13 ? 2 : 1;
  else if (ch === 13 || ch === 0x2028 || ch === 0x2029) i--;
  else return false; // not at a physical line start, or a bullet precedes the name
  if (i < 0) return false;
  const previousEnd = text.charCodeAt(i);
  if (previousEnd === 10 || previousEnd === 13 || previousEnd === 0x2028 || previousEnd === 0x2029) return false; // blank line
  let start = i;
  while (start > 0) {
    const c = text.charCodeAt(start - 1);
    if (c === 10 || c === 13 || c === 0x2028 || c === 0x2029) break;
    start--;
  }
  const previousLine = text.slice(start, i + 1).trim();
  return Boolean(previousLine) && !REQUIREMENT_HEADING.test(previousLine) && WRAPPED_CONTINUATION_END.test(previousLine);
}

// The skill names from AMBIGUOUS_SKILL_PATTERN found in `text`, with the
// sentence-opening prose uses left out.
function ambiguousSkillsIn(text) {
  const prose = new Set();
  for (const m of text.matchAll(AMBIGUOUS_SKILL_OPENER)) {
    const wordEnd = m.index + m[0].length;
    const skillStart = wordEnd - m[1].length;
    if (isWrappedSkillContinuation(text, skillStart)) continue;
    if (isProseAmbiguousOpener(text, wordEnd, m[1])) prose.add(skillStart);
  }
  const found = [];
  for (const m of text.matchAll(AMBIGUOUS_SKILL_PATTERN)) {
    if (prose.has(m.index)) continue;
    // React Native is its own skill token; it must not also count as React.
    if (m[0] === 'React' && /^[ \t]+Native\b/i.test(text.slice(m.index + m[0].length))) continue;
    found.push(m[0]);
  }
  return found;
}

// 'Fine-tuning' is not in the list either, and case can't separate it from
// prose the way it does for 'Go': "fine-tuning LLMs" is the skill, while
// "Fine-tuning the funnel" and "fine-tuning Postgres queries" are everyday
// work. Matched anywhere, a backend CV that tuned its queries holds the skill
// an ML posting asks for, and upskill files that gap as known. So a mention
// counts only where it names the skill: as an entry of its own in a list or
// table row ("PyTorch, Fine-tuning, RAG", "- Fine-tuning (LoRA)", or the bare
// name jd-skill-gap passes in to ask whether a skill is known), or in model
// context, meaning the word "model" right beside it ("model fine-tuning",
// "fine-tuning models") or a model skill on the same line (MODEL_SKILLS).
const FINE_TUNING_PATTERN = /(?<!\w)fine[- ]?tuning(?!\w)/i;

// Right beside it only: "fine-tuning dbt models" and "fine-tuning attribution
// models" are analytics work.
const MODEL_FINE_TUNING =
  /(?<!\w)models?\s+fine[- ]?tuning(?!\w)|(?<!\w)fine[- ]?tuning\s+(?:of\s+)?models?(?!\w)/i;

// What separates the entries of a skills list, a table row or a parenthetical.
// Captured, so split() keeps each separator after its piece: a colon only
// closes a label, and the piece in front of one is not an entry ("AI/ML:
// PyTorch, Fine-tuning" lists it; "Fine-tuning: dbt models to cut warehouse
// spend" is a label over prose).
const LIST_ENTRY_SEPARATOR = /([,;:|/()[\]"•·])/;

// An entry that is the skill and nothing else, give or take a bullet marker,
// emphasis and a closing period.
const FINE_TUNING_ENTRY = /^(?:[-*+]\s+)?[*_]*fine[- ]?tuning[*_.]*$/i;

// The skills that put a fine-tuning mention on their line in model territory.
// The block's data tools (Pandas, NumPy, Spark, Airflow, dbt) are left out:
// "fine-tuning Spark jobs" is performance work.
const MODEL_SKILLS = new Set([
  'PyTorch', 'TensorFlow', 'scikit-learn', 'MLOps', 'MLflow', 'LangChain',
  'LlamaIndex', 'Hugging Face', 'RAG', 'LLMs', 'Prompt Engineering',
  'Computer Vision', 'NLP',
]);

// lowercase → canonical display casing, derived from SKILL_TOKENS by stripping
// regex syntax ('Vue\\.?js' → 'Vue.js'). Keeps case-insensitive matches like
// "graphql" resolving to the same key ("GraphQL") as the CV-known-skills set.
export const DISPLAY = Object.fromEntries(
  SKILL_TOKENS.map(t => {
    const display = t.replace(/\\/g, '').replace(/\?/g, '');
    return [display.toLowerCase(), display];
  })
);

// Exact-alias canonicalization ONLY (lowercased match → display name).
// Deliberately no umbrella aliases: "cloud" must never count as knowing
// AWS/GCP/Azure — a generous map silently suppresses real gaps, and the
// "cv skill never appears as gap" acceptance test rewards exactly that
// failure mode. Every entry here maps spellings of the SAME skill.
export const CANONICAL = {
  'k8s': 'Kubernetes',
  'golang': 'Go',
  'postgres': 'PostgreSQL',
  'nodejs': 'Node.js', 'node.js': 'Node.js', 'nodejs.': 'Node.js',
  'vuejs': 'Vue.js', 'vue.js': 'Vue.js',
  'nextjs': 'Next.js', 'next.js': 'Next.js',
  'llm': 'LLMs', 'llms': 'LLMs',
  'finetuning': 'Fine-tuning', 'fine-tuning': 'Fine-tuning',
  'fine tuning': 'Fine-tuning',
  'power bi': 'Power BI', 'powerbi': 'Power BI',
  'github actions': 'GitHub Actions',
  'gitlab ci': 'GitLab CI',
  'ci/cd': 'CI/CD', 'cicd': 'CI/CD', 'ci cd': 'CI/CD',
  'hugging face': 'Hugging Face',
  'react native': 'React Native',
  'prompt engineering': 'Prompt Engineering',
  'computer vision': 'Computer Vision',
  'scikit-learn': 'scikit-learn', 'scikit learn': 'scikit-learn',
  'c++': 'C++', 'c#': 'C#', '.net': '.NET',
  // Other spellings of the same skill, each landing on the display name its
  // sibling token already resolves to (so a CV that writes "ReactJS" meets a JD
  // that asks for "React", and "Amazon Web Services" meets "AWS"). Spelled-out
  // names only: "cloud" and "js" alone stay out, per the no-umbrella rule above.
  'reactjs': 'React', 'react.js': 'React',
  'mongo': 'MongoDB',
  'amazon web services': 'AWS',
  'google cloud platform': 'GCP', 'google cloud': 'GCP',
  'c sharp': 'C#', 'dotnet': '.NET',
  'python3': 'Python',
  'nlp': 'NLP', 'rag': 'RAG', 'sql': 'SQL', 'aws': 'AWS', 'gcp': 'GCP',
  'grpc': 'gRPC', 'dbt': 'dbt', 'mlops': 'MLOps', 'mlflow': 'MLflow',
  'otel': 'OpenTelemetry',
  // AI / ML (2026-10-04): the other spellings listed after the Data / ML / AI
  // tokens. Each lands on the display name its sibling token already resolves
  // to, so the known-skills set and the gap list meet however the CV spells it.
  'huggingface': 'Hugging Face', 'hugging-face': 'Hugging Face',
  'ml ops': 'MLOps', 'ml-ops': 'MLOps',
  'react js': 'React', 'vue': 'Vue.js', 'vue js': 'Vue.js',
  'next js': 'Next.js', 'node js': 'Node.js',
  'sklearn': 'scikit-learn',
  // PySpark is Spark's Python API, not a separate engine: a CV that lists it
  // knows Spark, so without this alias upskill reported Spark as a gap for it.
  'pyspark': 'Spark',
  // Everyday-word skill names removed from SKILL_TOKENS: the extractor needs
  // the capital letter (AMBIGUOUS_SKILL_PATTERN), but canonicalize() still
  // resolves the lowercase spelling of a skill a CV or JD explicitly lists.
  'rails': 'Rails', 'swift': 'Swift', 'rust': 'Rust', 'scala': 'Scala',
  'spark': 'Spark', 'spring': 'Spring', 'react': 'React',
  'large language model': 'LLMs', 'large language models': 'LLMs',
  'retrieval-augmented generation': 'RAG', 'retrieval augmented generation': 'RAG',
  'natural language processing': 'NLP',
  // Certifications / methodologies (2026-08-07). Uppercase display forms, since
  // DISPLAY lowercases its keys and these are acronyms rather than title-case
  // words — without these, "pmp" in a JD would canonicalize to "Pmp" and miss
  // the known-skills set, the exact drift class this module exists to prevent.
  'pmp': 'PMP', 'pmi-acp': 'PMI-ACP', 'pgmp': 'PgMP', 'capm': 'CAPM',
  'pmbok': 'PMBOK', 'prince2': 'PRINCE2', 'cspo': 'CSPO',
  'certified scrummaster': 'Certified ScrumMaster',
  'itil': 'ITIL', 'cobit': 'COBIT', 'togaf': 'TOGAF',
  'lean six sigma': 'Lean Six Sigma', 'six sigma': 'Six Sigma',
  'cissp': 'CISSP', 'cism': 'CISM', 'cipp': 'CIPP',
  // Alternate spellings of the SAME credential, each mapping to the display
  // form its fused sibling already uses. This is the half that makes the token
  // additions count: without it 'Certified Scrum Master' extracts as its own
  // string, never matches the known-skills set built from a CV that wrote it
  // 'Certified ScrumMaster', and the credential is reported as a gap the user
  // already holds. Aliasing to one display string is what collapses them.
  'certified scrum master': 'Certified ScrumMaster',
  'certified scrum product owner': 'CSPO',
  'pmi acp': 'PMI-ACP',
  'prince 2': 'PRINCE2',
  'lean six-sigma': 'Lean Six Sigma',
  'six-sigma': 'Six Sigma',
  // Marketing / GTM (2026-08-30). Only ALTERNATE spellings need an entry —
  // DISPLAY already resolves a token to its own casing ('abm' -> 'ABM'), so a
  // single-spelling token like 'HubSpot' needs nothing here. What must be
  // aliased is every way the same skill gets written, because the known-skills
  // set is built from the CV's spelling and the gap map from the report's, and
  // the two only cancel if both collapse to one display form.
  'account-based marketing': 'ABM', 'account based marketing': 'ABM',
  'demand-side platform': 'DSP', 'demand side platform': 'DSP', 'dsps': 'DSP',
  // Every media sense of "programmatic" lands on one display name, so the gap
  // map does not split one competency across four rows.
  'programmatic advertising': 'Programmatic',
  'programmatic display': 'Programmatic',
  'programmatic media': 'Programmatic',
  'programmatic buying': 'Programmatic',
  // "Lead relationships with media agencies" and "media agency management" are
  // the same competency in gap prose; splitting them would halve the count of a
  // gap that is already only named a handful of times.
  'media agency management': 'Media Agency Management',
  'media agencies': 'Media Agency Management',
  'media agency': 'Media Agency Management',
  'demand gen': 'Demand Generation',
  'revenue operations': 'RevOps',
  'marketing mix modeling': 'Media Mix Modeling',
  //
  // NOT aliased, deliberately, and the most consequential line in this block:
  // 'demandbase' does NOT map to 'ABM'. Demandbase is an ABM PLATFORM, and
  // holding a seat in it is not owning an ABM program — the corpus this block
  // was built from makes that distinction explicitly, in report after report,
  // because it is the difference between a defensible CV claim and an
  // indefensible one.
  // Aliasing the tool to the discipline would put ABM into the known-skills set
  // of anyone whose CV lists the tool, suppressing the exact gap this
  // vocabulary exists to surface — and it would read as "no gap found", which
  // is strictly worse than the silence being fixed. Same rule as the
  // no-umbrella-aliases policy above: "cloud" must never count as knowing AWS.
  //
  // NOTE: no 'safe' entry here, deliberately. canonicalize() lowercases its
  // input before reading this map, so a 'safe' key would make
  // canonicalize('safe') return 'SAFe' — re-opening through the exported
  // canonicalize() the exact everyday-word hole that keeping SAFe out of
  // SKILL_TOKENS closes for extractSkills(). Without the key, both cases land
  // on the unknown-token pass-through and are returned unchanged: 'SAFe' stays
  // 'SAFe', 'safe' stays 'safe'. The certification is recognized only by
  // SAFE_CERT_PATTERN, which is case-sensitive by design.
};

/**
 * Canonical form of a single raw token. 'k8s'→'Kubernetes', 'graphql'→'GraphQL';
 * an unknown token is returned UNCHANGED (no umbrella aliasing).
 * @param {string} token
 * @returns {string}
 */
export function canonicalize(token) {
  // A spelling variant can reach here with doubled whitespace ("Next  JS"), and
  // every alias key above is single-spaced, so collapse the runs first (#8922).
  const key = token.toLowerCase().replace(/\s+/g, ' ');
  // Alias map first (k8s → Kubernetes), then display casing from the token
  // list (graphql → GraphQL, pytorch → PyTorch) — never title-case, which
  // manufactures keys like "Graphql" that miss the known-skills set.
  return CANONICAL[key] || DISPLAY[key] || token;
}

/**
 * Whether `line` lists fine-tuning as an entry of its own (see
 * LIST_ENTRY_SEPARATOR for why a piece closed by a colon is skipped).
 * @param {string} line
 * @returns {boolean}
 */
function listsFineTuning(line) {
  const parts = line.split(LIST_ENTRY_SEPARATOR);
  for (let i = 0; i < parts.length; i += 2) {
    if (parts[i + 1] !== ':' && FINE_TUNING_ENTRY.test(parts[i].trim())) return true;
  }
  return false;
}

/**
 * Whether any line of `text` mentions fine-tuning as the ML skill: as a list
 * entry of its own, or in model context (see FINE_TUNING_PATTERN).
 * @param {string} text
 * @returns {boolean}
 */
function mentionsFineTuning(text) {
  for (const line of text.split('\n')) {
    if (!FINE_TUNING_PATTERN.test(line)) continue;
    if (MODEL_FINE_TUNING.test(line)) return true;
    if (listsFineTuning(line)) return true;
    for (const m of line.matchAll(SKILL_PATTERN)) {
      if (MODEL_SKILLS.has(canonicalize(m[0]))) return true;
    }
  }
  return false;
}

/**
 * Extract the set of canonical skill names present in a free-text blob.
 * @param {string} text
 * @returns {Set<string>}
 */
export function extractSkills(text) {
  if (!text) return new Set();
  const found = new Set();
  for (const m of text.matchAll(SKILL_PATTERN)) {
    found.add(canonicalize(m[0]));
  }
  for (const s of ambiguousSkillsIn(text)) found.add(s);
  for (const s of listEntryAmbiguousSkills(text)) found.add(s);
  for (const [pattern, skill] of AMBIGUOUS_SKILL_PHRASES) {
    if (pattern.test(text)) found.add(skill);
    pattern.lastIndex = 0;
  }
  if (GO_SKILL_PATTERN.test(text.replace(GO_VERB_OPENER, ' '))) found.add('Go');
  if (SAFE_CERT_PATTERN.test(text)) found.add('SAFe');
  const withoutExcelVerbs = text.replace(EXCEL_VERB_OPENER, (match, preposition, offset) =>
    preposition === 'at' && isExcelProficiency(text.slice(offset + match.length)) ? match : ' ');
  if (EXCEL_SKILL_PATTERN.test(withoutExcelVerbs)) found.add('Excel');
  if (mentionsFineTuning(text)) found.add('Fine-tuning');
  return found;
}
