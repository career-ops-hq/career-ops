#!/usr/bin/env node

/**
 * Verify generated candidate-facing documents against the user's source facts.
 *
 * The CLI remains useful for CVs, while the exported verifyFacts function is
 * shared by PDF generators so every generated document gets the same gate.
 *
 * Usage:
 *   node verify-cv-facts.mjs <generated-cv.html|md|tex>
 *   node verify-cv-facts.mjs <generated-cv> --source cv.md --source article-digest.md
 *   node verify-cv-facts.mjs --self-test
 */

import { createRequire } from 'node:module';
import { createHash } from 'crypto';
import { existsSync, mkdtempSync, readFileSync, rmdirSync } from 'fs';
import { tmpdir } from 'os';
import { isAbsolute, join, basename } from 'path';
import { fileURLToPath } from 'url';
import { isMainModule } from './lib/is-main-module.mjs';
import { getCareerOpsRoot } from './path-resolver.mjs';
import { findExperienceSections, headingText, headingTextWithoutLinks, boldLineText, toPlainText, normalizePandocLine, isExperienceHeading } from './lib/cv-markdown.mjs';
import { aliasSectionKey } from './lib/cv-section-aliases.mjs';
import { metricNounIndex, isUnspacedScript, CJK_COUNTER_EXCLUSIONS } from './cv-lexicons.mjs';

// Two roots, because this gate compares user-layer files against a user-layer
// config and previously resolved neither from the user's data root.
//
// cv.md and article-digest.md are the Source-of-Truth Boundary's primary files.
// As bare relative strings they resolved against process.cwd(), so from any
// directory that is not the data root the gate read NO sources — and a fact
// check with no sources does not fail open quietly, it fails LOUD and WRONG:
// every quantified claim in the generated CV is reported as "absent from
// sources", including claims copied verbatim out of the user's own cv.md.
//
// config/cv-facts.json is user-layer too (it holds the user's forbidden and
// advisory phrases). Resolved from the CODE root it was simply absent for any
// configured data root, and the gate said so and carried on:
//
//     ⚠️  fact-gate config not found: <CHECKOUT>/config/cv-facts.json
//         — forbidden/advisory phrase checks did not run.
//
// So one invocation both invented failures and silently skipped half its
// checks. --source and --config still override; only the defaults move.
const DATA_ROOT = getCareerOpsRoot();
const DEFAULT_SOURCES = [join(DATA_ROOT, 'cv.md'), join(DATA_ROOT, 'article-digest.md')];
const DEFAULT_CONFIG = join(DATA_ROOT, 'config', 'cv-facts.json');
const TOOL_PROSE_WORDS = new Set([
  'a', 'an', 'and', 'at', 'built', 'by', 'containerized', 'deployment',
  'deployments', 'delivery', 'diagnosing', 'efficiency', 'feedback', 'for', 'from', 'improve',
  'improving', 'in', 'of', 'on', 'on-time', 'operations', 'production', 'project',
  'recurring', 'resolving', 'submission', 'team', 'the', 'to', 'using', 'with',
]);
// Words that are prose only when they are the whole fragment, in any case.
// "not just using AI, building for it" leaves "building" alone after the
// split, and it starts the next clause (#4394). It cannot join
// TOOL_PROSE_WORDS, which drops an unshaped fragment when any of its words is
// listed: "using SQL, building Looker models" would then lose Looker
// unchecked. isLikelyTool checks this set before the shape and source checks,
// because a capital letter does not make the bare word a name.
// The pronoun "I" is capitalised, so it is tool-shaped; in "using Java so I
// could ship weekly" it is the one name-shaped word after Java.
const PROSE_FRAGMENTS = new Set(['building', 'i']);
// A leading determiner marks ordinary reference, not a product list: "using
// that campaign", "using our playbook". The class is closed, so unlike
// TOOL_PROSE_WORDS it cannot turn into a list that grows by one word per bug
// report (#4004).
const DETERMINER_LEAD_RE = /^(?:the|that|this|these|those|our|your|their|its|his|her|my)(?:\s+|$)/i;
// "a" or "an" before a word opens a noun phrase, and it is a name only inside
// the phrase: "a Kubernetes cluster" claims Kubernetes, not the cluster. Unlike
// the determiners above it does not mark the clause as prose, because "using
// React and an ASP.NET backend" is a list whose second item opens with one.
const ARTICLE_LEAD_RE = /^an?\s+/i;
// The ending a name takes from the phrase around it, not from itself: a
// possessive ("Elasticsearch's index") and a lowercase hyphenated suffix
// ("Kubernetes-based"). A version or a capital after the hyphen ("GPT-4",
// "T-Mobile") is part of the name. A single letter before the suffix
// ("C-suite", "E-commerce", "X-ray") is the start of an ordinary word, so the
// word is not a name at all.
const POSSESSIVE_SUFFIX_RE = /['\u2019]s$/i;
const LOWERCASE_SEGMENT_RE = /^\p{Ll}+$/u;
const DECLARED_TOOL_TRIGGER_RE = /^(?:technologies?|tech stack)\s*:/i;
// What separates the names in a tool list. Beside the comma (Arabic and
// ideographic ones too) and the three connector words: a double quote, a
// backtick, a pipe, a bullet, a dash or an arrow, none of which occurs inside
// a name, so two names joined by a dash with no spaces are still two names.
// Any other symbol separates names only when it stands alone between spaces
// ("Java & Kubernetes"), because "AT&T", "C++" and "CI/CD" carry one inside.
// A connector joined by a hyphen is part of a word ("in-house", "built-in"),
// not a separator.
const TOOL_LIST_SEPARATOR_RE = /[,\u060c\u3001]|(?<!-)\b(?:and|with|in)\b(?!-)|["\u201c\u201d\u201e\u201a\u00ab\u00bb\u2039\u203a\u0060|\u2022\u00b7\u2013\u2014\u2190\u2192]|(?<=^|\s)[^\p{L}\p{N}\s]+(?=\s|$)/iu;
// Where a list item ends without the list ending: a bracket, or a colon, "!"
// or "?" before a space. An ideographic full stop and an Arabic semicolon take
// no space after them; they end the sentence the way "!" and "?" do.
// `toolFragments` reads the piece beside one differently from an ordinary item.
const TOOL_SENTENCE_END_RE = /[!?\u3002\u061b]/;
const TOOL_BOUNDARY_RE = /([([{)\]}]|[:!?](?=\s|$)|[\u3002\u061b])/;
// The articles and prepositions in TOOL_PROSE_WORDS that can sit inside a
// list item. They join names as readily as they join prose ("Kubernetes on
// AWS"), so on their own they do not make an item prose; see
// `toolNameBeforeConnector`. "and", "with" and "in" are left out because the
// list is split on them. "for" is left out because a capture ends at a "for"
// after a space, and an item that still starts with one ("Kafka,for
// analytics") is prose. A closed class, like the determiners above.
const TOOL_PROSE_CONNECTORS = new Set(['a', 'an', 'at', 'by', 'from', 'of', 'on', 'the', 'to']);
// "Worked with" takes a team or a person as often as a tool ("worked with
// Finance on pricing"), so `toolNameBeforeConnector` is not applied to a list
// it opens. Tested against the start of the match, which is the trigger.
const WORKED_WITH_RE = /^worked with\b/i;
// "using" opening a later list item: "using React, using Kubernetes". The
// other prose triggers end in "with", which the list is split on, so they
// never open an item.
const INNER_TOOL_TRIGGER_RE = /^\s*using\s+/i;
// A name with a dot inside it: "Node.js", "ASP.NET", ".NET". Every part between
// dots has two or more characters, so an abbreviation ("U.S.", "e.g.") is not
// one. `isDottedName` also wants a letter in the first and the last part, so a
// version ("22.04", "v18.17") or a figure with a unit ("12.5M", "99.9ms") is
// not one either.
const DOTTED_NAME_RE = /^(?:\.[\p{L}\p{N}]{2,}|[\p{L}\p{N}][\p{L}\p{N}+#-]+(?:\.[\p{L}\p{N}][\p{L}\p{N}+#-]+)+)$/u;
const LETTER_RE = /\p{L}/u;
const TOOL_PHRASE_PATTERN = /^(?=.{1,80}$)[\p{L}\p{N}.][\p{L}\p{N}+#./-]*(?:\s+[\p{L}\p{N}.][\p{L}\p{N}+#./-]*){0,2}$/u;
const DELEGATED_PARTY_RE = /\b(?:vendors?|agenc(?:y|ies)|contractors?|consultanc(?:y|ies)|consultants?|external teams?|outsourc(?:ed|ing)|implementation partners?)\b/i;
const DELEGATION_RE = /\b(?:commissioned|coordinated|directed|engaged|hired|managed|oversaw|partnered with|supervised)\b/i;
const EXECUTION_VERBS = 'authored|built|coded|developed|engineered|fine[- ]tuned|implemented|programmed|wrote';
// "Co-authored" is joint work, a different claim from "authored". Read the
// prefix as part of the verb; any other prefix ("re-implemented") keeps it.
const EXECUTION_CLAIM_VERB = String.raw`(?:co-)?(?:${EXECUTION_VERBS})`;
const DIRECT_AUTHORSHIP_SIGNAL_RE = new RegExp(String.raw`\b(?:${EXECUTION_VERBS})\b`, 'i');
// Allow department and descriptive modifiers before "team". Exclude clause
// and phrase connectors so "the engineer on our team" stays an individual subject.
const TEAM_MODIFIER = String.raw`(?!(?:a|an|the|my|our|his|her|their|and|but|or|while|who|which|that|of|on|in|at|from|for|with|alongside|to|by)\s)[a-z][a-z0-9]*(?:-[a-z0-9]+)*\s+`;
const TEAM_SUBJECT = String.raw`(?:(?:(?:a|my|our|the)\s+)?teammates?|(?:the|our|my)\s+(?:${TEAM_MODIFIER}){0,3}team)`;
const TEAM_RELATIVE = String.raw`(?:\s*,\s*|\s+)(?:who|which|that)\s+`;
const TEAM_ADVERBS = String.raw`(?:(?:also|already|then|even|[a-z]{2,24}ly)\s+){0,2}`;
const TEAM_PREDICATE = String.raw`(?:${TEAM_ADVERBS}(?:has|have|had)\s+)?${TEAM_ADVERBS}(?:${EXECUTION_VERBS})\b`;
// A tool may have its own author: "built X using Y, which I implemented".
// Separate that predicate before removing tool phrases from the work item.
const TOOL_LINK = String.raw`(?:using|via|without|(?<!\b(?:together|along)\s)with)`;
const TOOL_BOUNDARY = new RegExp(String.raw`\b${TOOL_LINK}\s+`, 'i');
// Keep contracted subjects intact in both the clause split and the author check.
const PERFECT_SUFFIX = String.raw`(?:['’](?:ve|d))?`;
const RELATIVE_AUTHOR = String.raw`(?:which|that)\s+(I|we)${PERFECT_SUFFIX}\s+(?:${TEAM_ADVERBS}(?:have|had)\s+)?${TEAM_ADVERBS}`;
// "I'd implemented" states a fact. "I'd have implemented" does not.
const CONDITIONAL_WORK_RE = new RegExp(String.raw`\b(I|we)(?:['’]d|\s+would)\s+${TEAM_ADVERBS}have\s+${TEAM_ADVERBS}$`, 'i');
const PREDICATE_BOUNDARY = new RegExp(
  String.raw`((?:\s*[,;]\s*(?:(?:and|but|or)\s+)?|\s+(?:and|but|or)\s+)${TEAM_ADVERBS}(?=${EXECUTION_CLAIM_VERB}\b)`
  + String.raw`|\s+${TOOL_LINK}\s+(?=[^,;:]+?,?\s+(?:which|that)\s+(?:I|we)\b))`, 'i',
);
const TEAM_SUBJECT_RE = new RegExp(
  String.raw`^${TEAM_SUBJECT}(?:${TEAM_RELATIVE}|\s+)${TEAM_PREDICATE}`, 'i',
);
const THIRD_PARTY_EXECUTION_RE = new RegExp(
  String.raw`${DELEGATED_PARTY_RE.source}[^.;!?]{0,120}\b(?:which|who|that)\b[^.;!?]{0,120}${DIRECT_AUTHORSHIP_SIGNAL_RE.source}`, 'i',
);
// The object is optional so "the layer, which I built." still yields a claim:
// RELATIVE_OBJECT_RE supplies its object from before the verb.
const DIRECT_AUTHORSHIP_CLAIM_RE = new RegExp(
  String.raw`(?<![\p{L}\p{N}_])(?<!\bco-)(${EXECUTION_CLAIM_VERB})\b(?:\s+(?:the\s+|an?\s+|my\s+|our\s+)?((?:[^.;!?]|\.(?=\d)){1,160}))?`, 'giu',
);
// "X, which I built" names its object before the verb. The capture is X, back
// to the previous clause boundary.
const RELATIVE_OBJECT_RE = new RegExp(String.raw`(?:^|[,;:])\s*([^,;:]+?)\s*,?\s+${RELATIVE_AUTHOR}$`, 'diu');
const ATTRIBUTION_STOP_WORDS = new Set([
  'a', 'an', 'and', 'as', 'at', 'authored', 'build', 'built', 'by', 'coded',
  'commissioned', 'coordinated', 'created', 'developed', 'directed', 'engineered',
  'engaged', 'for', 'from', 'hired', 'implemented', 'in', 'managed', 'my', 'of',
  'on', 'our', 'oversaw', 'partnered', 'programmed', 'supervised', 'the', 'through',
  'to', 'vendor', 'vendors', 'with', 'wrote',
]);
const METRIC_NOUNS = [
  'users', 'customers', 'clients', 'employees', 'engineers', 'teams', 'companies',
  'partners', 'organizations', 'organisations', 'brands', 'countries',
  'hours', 'days', 'weeks', 'months', 'years', 'minutes', 'seconds',
  'requests', 'tokens', 'documents', 'workflows', 'pipelines', 'agents',
  'interviews', 'applications', 'offers', 'reports', 'cvs', 'resumes',
  'enrollments', 'enrolments', 'completions', 'courses', 'certifications',
  'certificates', 'sessions', 'responses', 'surveys', 'cohorts',
  'commits', 'contributions', 'repositories', 'repos', 'modules', 'tools',
  'servers', 'nodes', 'guides', 'articles', 'datasets', 'examples', 'deployments',
  'services', 'downloads', 'stars', 'lines', 'projects', 'integrations', 'tests',
  // Headcount outside software. The list above counts users, engineers and
  // repos, so a CV in operations, facilities, healthcare, education or the
  // trades produced NO claim for the one number those CVs actually inflate:
  // how many people were managed. "Managed 45 staff" against a source saying
  // 20 passed the gate silently, which is the exact fabrication class this
  // script exists to catch.
  'staff', 'personnel', 'people', 'technicians', 'operators', 'contractors',
  'consultants',
  'vendors', 'scientists', 'researchers', 'volunteers', 'students', 'patients',
  'crew',
  // People a candidate mentored or hired: "Mentored 12 interns" against a
  // source saying 3 passed, because none of these nouns was listed (#5348).
  'interns', 'mentees', 'apprentices', 'hires',
  // Same headcount claim, but counted by the direct reports' own job title
  // rather than a generic noun ("a team of 6 Commercial Project Managers"
  // vs. "a team of 6 employees") — a phrasing at least as common on a
  // management CV as the generic nouns above, and silently unmatched
  // without these (#cv-drift-check).
  'managers', 'directors', 'leads', 'specialists', 'analysts', 'coordinators',
  'supervisors', 'administrators', 'consultants', 'developers', 'designers',
  'architects', 'associates', 'representatives',
  // Physical assets and scale, for the same reason.
  'facilities', 'sites', 'buildings', 'rooms', 'labs', 'laboratories', 'plants',
  'machines', 'devices', 'instruments', 'vehicles', 'units', 'locations',
  'acres', 'hectares', 'shifts', 'rounds', 'inspections', 'audits', 'incidents',
  'alarms', 'tickets',
  // Education and training, for the same reason as the headcount block above.
  // 'students' and 'staff' were already here, but the nouns an education or
  // L&D CV actually inflates were not: how many people were put through a
  // program and how many sites it covered. "Trained 900+ candidates across 60
  // schools" against a source saying 250 and 20 passed the gate in silence.
  'candidates', 'trainees', 'learners', 'participants', 'attendees',
  'graduates', 'alumni', 'teachers', 'instructors', 'educators', 'faculty',
  'schools', 'districts', 'campuses', 'classrooms', 'programs', 'programmes',
  'workshops', 'assessments', 'exams',
  // Sales and account management. "Grew pipeline from 40 to 400 deals"
  // produced no claim, so a tenfold inflation of the one figure a sales CV
  // leads with passed the gate (#9137).
  'deals', 'accounts', 'contracts', 'opportunities', 'subscribers',
  // Singular English forms, plus one plural that had no entry (#5406 review).
  // A count of one is not a plural: a German "1 Standort" read as "1 locations"
  // while an English source saying "1 location" produced no claim at all, so a
  // truthful translation was reported as invented. The lazy match still binds
  // the NEAREST noun, so "10 years as engineer" stays "10 years" and never
  // becomes ten engineers. The four singulars are guarded below when they act
  // as modifiers ("30 candidate interviews" counts interviews), while a direct
  // "1 Standort" still binds. "offices" is here for "3 Büros" against "3
  // offices": both fold to facilities. Each singular folds to its plural
  // canonical in NOUN_SYNONYMS below.
  'consultant', 'candidate', 'engineer', 'location', 'offices',
  // German (language.output: de / modes/de). Without these a German CV or cover
  // letter produced no count claim at all and only got the coverage warning,
  // so "45 Mitarbeiter" against a source saying 20 passed unchecked. Inflected
  // forms are listed explicitly (no stemming) and folded to the English
  // canonical noun in NOUN_SYNONYMS, so a German document checks against an
  // English or German source alike. German TIME nouns (Tage, Jahre, ...) are
  // deliberately left out: sources state durations as table cells ("Day
  // Streak | 316") far more often than as "316 Tage", so adding them would fail
  // truthful documents without catching the inflation class this gate targets.
  'mitarbeiter', 'mitarbeitende', 'mitarbeitenden', 'kunden', 'projekte',
  'projekten', 'standorte', 'standorten', 'zertifikate', 'zertifikaten',
  'blogbeiträge', 'blogbeiträgen', 'beiträge', 'beiträgen', 'posts',
  'werkzeuge', 'werkzeugen',
  'mitarbeitern', 'mitarbeiterinnen', 'teammitglieder', 'teammitgliedern',
  'nutzer', 'nutzern', 'entwickler', 'entwicklern', 'entwicklerinnen',
  'ingenieure', 'ingenieuren', 'ingenieurinnen',
  // Remaining German count nouns (#5125). Each form is listed explicitly and
  // folded to the English canonical noun in NOUN_SYNONYMS, the same rule the
  // block above follows. "Berater" was the gap review called out: a German CV
  // wrote "45 Berater" beside "10 Schulen" and only the schools count was read.
  // "Benutzer" is the other common spelling of "Nutzer"; both fold to users.
  'berater', 'beratern', 'beraterinnen',
  'bewerber', 'bewerbern', 'bewerbungen', 'kandidaten',
  'studenten', 'schüler', 'schülern', 'azubis', 'schulen',
  'standort', 'niederlassungen',
  'benutzer', 'benutzern', 'leute', 'leuten', 'personen',
  'ingenieur', 'büros', 'bürogebäude',
  // French (language.output: fr / modes/fr), on the same terms as German above:
  // plural forms listed explicitly and folded to the English canonical noun in
  // NOUN_SYNONYMS, so "Encadré 45 collaborateurs" checks against a cv.md that
  // says "45 employees". Nouns French spells like English (clients, sites,
  // services, audits, ...) were already read. Time nouns (ans, années, mois)
  // stay out for the reason the German block gives.
  'collaborateurs', 'collaboratrices', 'salariés', 'salariées', 'employés',
  'employées',
  'personnes', 'utilisateurs', 'utilisatrices', 'ingénieurs', 'ingénieures',
  'développeurs', 'développeuses', 'techniciens', 'techniciennes',
  'opérateurs', 'opératrices', 'équipes', 'stagiaires', 'apprentis',
  'alternants', 'étudiants', 'étudiantes', 'apprenants', 'formateurs',
  'enseignants', 'chercheurs', 'bénévoles', 'entreprises', 'sociétés',
  'partenaires', 'fournisseurs', 'prestataires', 'sous-traitants', 'pays',
  'projets', 'chantiers', 'usines', 'bâtiments', 'agences', 'magasins',
  'outils', 'serveurs', 'rapports', 'déploiements', 'formations',
  'clientes', 'recrutements', 'interventions',
  // Remaining French count nouns (#5125). "candidates" already reads because
  // French spells it like English; "membres" stays out deliberately, since
  // "membres du jury" or "membres actifs" is not a headcount.
  'candidats', 'écoles', 'bureaux',
];
// How many words may sit between a number and the noun it counts. The same
// regex parses the generated CV and the sources, so the window is symmetric by
// construction — but a window still decides WHETHER a claim exists, and the CV
// and its source rarely word a fact identically. At {0,2}, "~5 live Cloud Run
// deployments" (three modifiers) yielded no claim while the paraphrase
// "~5 Cloud Run deployments" (two) did, which broke the gate in both
// directions (#2279):
//
//   - a truthful CV failed, because the claim existed on the CV side only;
//   - a CHANGED number passed, because a 3-modifier phrasing on the CV side
//     produced no claim to compare — and catching invented numbers is the
//     entire point of this script.
//
// Four covers the phrasings seen in real CVs ("live Cloud Run deployments",
// "active monthly paying customers"). Widening cannot hide an invented number:
// it only ever extracts MORE claims, on both sides. A number is a hard barrier
// for the chain — modifiers are letters only — so a wider window still
// cannot jump across an intervening figure to bind an unrelated noun.
const MODIFIER_WINDOW = 4;
// The number capture takes a magnitude as part of the number, in both the
// adjacent-suffix spelling (50k, 1.5M) and the spelled-out one (50 thousand, 1.5
// million), mirroring what the currency pattern below already does.
//
// Without the suffix branch the modifier window re-consumed that letter as a
// generic word, so "50k users" normalized to the claim "50 users" and matched a CV
// that said 50 — letting a 1000x inflation through the gate while a smaller "900
// users" was correctly caught.
//
// The spelled branch closes the same hole one magnitude further out. Left to the
// modifier window, "50 million" normalized to "50", so a source saying "Served 50
// users" was accepted as evidence for "Served 50 million users" — the 10^6 version
// of the same miss. SPELLED_MAGNITUDES folds each word onto the suffix it
// abbreviates, so both spellings of one quantity produce one claim and a document
// cannot pass by writing the magnitude out in words (#4872).
//
// Both branches require the magnitude to END the token, so "50kg users" (k not at
// a boundary) and "50 millionaire users" ("millionaire" is not the magnitude word)
// keep their previous normalization and still read as "50".
// Spelled-out magnitudes, folded onto the suffix each one abbreviates so that a
// quantity compares equal however it is written. The words mirror the existing
// `[kKmMbB]` suffix set exactly: a word with no suffix counterpart would be a
// magnitude the claim key has nothing to normalize it against.
const SPELLED_MAGNITUDES = new Map([
  ['thousand', 'k'],
  ['million', 'm'],
  ['billion', 'b'],
  // Indian magnitudes, kept as their own suffixes rather than converted: "5
  // crore" and "50 million" are the same amount, but folding one onto the
  // other would make the key depend on arithmetic the rest of this file never
  // does. Two spellings of one figure in two systems still compare unequal,
  // which blocks rather than passes.
  ['lakh', 'l'],
  ['lakhs', 'l'],
  ['crore', 'cr'],
  ['crores', 'cr'],
]);
const SPELLED_MAGNITUDE_ALT = [...SPELLED_MAGNITUDES.keys()].join('|');

// These four singulars were added for counts of one, but they also appear as
// attributive modifiers: "30 candidate interviews" counts the interviews, not
// thirty candidates. Let a singular bind only when no other listed count noun
// follows it as the head of the same noun phrase. Direct counts before a
// preposition, conjunction, relative pronoun, or common CV verb still bind:
// "1 engineer to support teams" stays one engineer, not one team. A second
// number is a hard barrier for the window, so "1 Standort mit 1 Ingenieur"
// still reads as two counts. Every other noun keeps the lazy nearest-noun rule.
const ATTRIBUTIVE_SINGULAR_NOUNS = new Set(['consultant', 'candidate', 'engineer', 'location']);
const BASE_COUNT_NOUNS = METRIC_NOUNS.filter((noun) => !ATTRIBUTIVE_SINGULAR_NOUNS.has(noun));
const ATTRIBUTIVE_BREAK_WORDS = [
  // Prepositions, conjunctions, and relative pronouns.
  'to', 'for', 'with', 'at', 'in', 'on', 'by', 'from', 'of', 'as', 'into',
  'onto', 'over', 'under', 'across', 'within', 'without', 'about', 'after',
  'before', 'during', 'per', 'via', 'through', 'between', 'among', 'against',
  'around', 'behind', 'beyond', 'despite', 'except', 'inside', 'outside',
  'toward', 'towards', 'upon', 'versus', 'than', 'near', 'and', 'or', 'but',
  'nor', 'so', 'yet', 'while', 'when', 'where', 'which', 'who', 'whom',
  'whose', 'that', 'if', 'because', 'since', 'although', 'though', 'whether',
  // Common CV verbs. A singular count followed by one of these is the head of
  // the phrase, not a modifier before the later noun.
  'lead', 'leads', 'leading', 'led', 'manage', 'manages', 'managed', 'managing',
  'support', 'supports', 'supported', 'supporting', 'build', 'builds', 'built',
  'building', 'run', 'runs', 'ran', 'running', 'own', 'owns', 'owned', 'owning',
  'drive', 'drives', 'drove', 'driven', 'driving', 'deliver', 'delivers',
  'delivered', 'delivering', 'develop', 'develops', 'developed', 'developing',
  'design', 'designs', 'designed', 'designing', 'create', 'creates', 'created',
  'creating', 'improve', 'improves', 'improved', 'improving', 'reduce',
  'reduces', 'reduced', 'reducing', 'increase', 'increases', 'increased',
  'increasing', 'grow', 'grows', 'grew', 'grown', 'growing', 'mentor',
  'mentors', 'mentored', 'mentoring', 'train', 'trains', 'trained', 'training',
  'coach', 'coaches', 'coached', 'coaching', 'partner', 'partners', 'partnered',
  'partnering', 'collaborate', 'collaborates', 'collaborated', 'collaborating',
  'serve', 'serves', 'served', 'serving', 'hire', 'hired', 'hiring', 'work',
  'works', 'worked', 'working', 'contribute', 'contributes', 'contributed',
  'contributing', 'base', 'based', 'basing', 'embed', 'embeds', 'embedded',
  'embedding', 'join', 'joins', 'joined', 'joining', 'use', 'uses', 'used',
  'using', 'have', 'has', 'had', 'having', 'make', 'makes', 'made', 'making',
  'help', 'helps', 'helped', 'helping', 'enable', 'enables', 'enabled',
  'enabling', 'allow', 'allows', 'allowed', 'allowing', 'require', 'requires',
  'required', 'requiring', 'keep', 'keeps', 'kept', 'keeping',
];
const ATTRIBUTIVE_BREAK_ALT = ATTRIBUTIVE_BREAK_WORDS.join('|');
const ATTRIBUTIVE_MODIFIER = String.raw`(?!\b(?:${ATTRIBUTIVE_BREAK_ALT})\b)\p{L}[\p{L}\p{M}-]*`;
const COUNT_NOUN_ALT = [
  ...[...ATTRIBUTIVE_SINGULAR_NOUNS].map((noun) =>
    String.raw`${noun}(?!\s+(?:${ATTRIBUTIVE_MODIFIER}\s+){0,${MODIFIER_WINDOW - 1}}(?:${METRIC_NOUNS.join('|')})(?![\p{L}\p{N}]))`
  ),
  ...BASE_COUNT_NOUNS,
].join('|');

// A year is not a count. "Led the 2024 migration" is the shape of one and none
// of its meaning, and every CV has several. Declared here rather than beside
// the coverage diagnostic because the CLAIM extractor needs it too: in ja/zh/ko
// a date IS "number + duration noun" ("2024年" = the year 2024), so without
// this guard every CJK date would extract as a fabricated "2024 years" claim.
const YEAR = String.raw`(?:19|20)\d{2}`;
const YEAR_LIKE = new RegExp(`^${YEAR}$`);

// Non-English surface forms, keyed to the canonical English noun they count.
// See cv-lexicons.mjs for why the table is organised by concept rather than by
// language: the CV and cv.md need not be in the same language, so "15 Jahren"
// and "15 years" have to normalize to the same claim.
const FOREIGN_NOUNS = metricNounIndex();
const FOREIGN_FORMS = [...FOREIGN_NOUNS.keys()];
const UNSPACED_NOUNS = FOREIGN_FORMS.filter(isUnspacedScript);
const escapeAlt = (list) => list.map(form => form.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
const escapeUnspaced = (list) => list.map((form) => {
  const escaped = form.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const excl = CJK_COUNTER_EXCLUSIONS[form];
  return excl ? `${escaped}(?![${excl}])` : escaped;
});
const ENGLISH_AND_SINGULARS = new Set(METRIC_NOUNS);
for (const noun of METRIC_NOUNS) {
  if (noun.endsWith('ies')) ENGLISH_AND_SINGULARS.add(`${noun.slice(0, -3)}y`);
  else if (noun.endsWith('s')) ENGLISH_AND_SINGULARS.add(noun.slice(0, -1));
}
const SPACED_NOUN_ALT = [
  COUNT_NOUN_ALT,
  ...escapeAlt(FOREIGN_FORMS.filter(form => !isUnspacedScript(form) && !ENGLISH_AND_SINGULARS.has(form))),
].join('|');
const MODIFIER_TOKEN = String.raw`[\p{L}][\p{L}\p{M}'’-]*\s+`;
const CJK_CLASSIFIER = String.raw`\s*[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}]{0,2}\s*`;
// A comma may sit between a count and its noun ("45, mostly senior engineers"),
// but not after a year ("In 2026, workflows moved"). A full stop never may.
const COUNT_NUMBER = String.raw`(?!${YEAR},(?!\d))\d(?:[\d,.]*\d)?,?`;
const COUNT_CLAIM_RE = new RegExp(
  // LAZY (`{0,N}?`), so the number binds to the NEAREST noun in the window
  // rather than the farthest. Greedy, the quantifier consumed as many filler
  // words as the window allowed before looking for a noun, and only backtracked
  // if that failed — so whenever two METRIC_NOUNS sat within the window it
  // reported the wrong one (#3414):
  //
  //   "15+ years scaling teams and platforms"        -> 15 platforms, not 15 years
  //   "20+ years leading engineering organizations"  -> 20 organizations, not 20 years
  //
  // The same sentence's plainer paraphrase ("15+ years of experience") produced
  // "15 years", so a truthful line copied verbatim out of cv.md could be flagged
  // as invented: the CV and the source stated the same fact and the extractor
  // read two different claims out of them.
  //
  // Lazy cannot LOSE a claim. Both directions match exactly when some noun sits
  // inside the window; only WHICH one is bound differs, and the nearest is the
  // one a human reads. #2279's wide-window cases are unaffected — "~5 live
  // Cloud Run deployments" still yields "5 deployments", because there is only
  // one noun to bind to.
  //
  String.raw`(?<![A-Za-z]-)(?<![\p{L}\p{N}])(?!1C\b)(${COUNT_NUMBER}(?:[kKmMbB]\b|\s+(?:${SPELLED_MAGNITUDE_ALT})\b)?)\s*\+?\s*` +
  String.raw`(?:${MODIFIER_TOKEN}){0,${MODIFIER_WINDOW}}?(?:[\p{L}\p{N}]+-)*(${SPACED_NOUN_ALT})(?![\p{L}\p{N}])` +
  String.raw`|(?<!\p{N})(${COUNT_NUMBER})${CJK_CLASSIFIER}(${escapeUnspaced(UNSPACED_NOUNS).join('|')})`,
  'giu'
);
const NOUN_SYNONYMS = new Map([
  ['repos', 'repositories'],
  ['enrolments', 'enrollments'],
  ['organisations', 'organizations'],
  ['cvs', 'resumes'],
  ['certificates', 'certifications'],
  ['articles', 'guides'],
  // A CV and its source rarely word a headcount identically; "20 personnel"
  // restating a source's "20 staff" is a paraphrase, not a fabrication.
  ['personnel', 'staff'],
  ['labs', 'laboratories'],
  // Singular English forms fold to the plural canonical the German and French
  // blocks already use, so "1 Standort" and "1 location" compare equal (a count
  // of one is not a plural), and "3 Büros" matches "3 offices" (#5406 review).
  ['consultant', 'consultants'],
  ['candidate', 'candidates'],
  ['engineer', 'engineers'],
  ['location', 'locations'],
  ['offices', 'facilities'],
  // Every Romance language counts customers with one word (clientes, clients,
  // clienti), so the lexicon has a single canonical for them. Unifying the two
  // English spellings here rather than picking a winner keeps that mapping from
  // silently changing what an English-only CV means: "50 clients" and "50
  // customers" are the same paraphrase relationship as personnel/staff above,
  // and the NUMBER still has to match either way.
  ['clients', 'customers'],
  ['developers', 'engineers'],
]);
// One claim, however it is spelled (#5348). Each pattern below is a spelling of
// a percentage, an amount of money or a multiplier, and canonicalMetric() folds
// every match onto one key: `45 percent` / `45 per cent` / `45%` -> `45%`,
// `USD 3M` / `3 million dollars` / `$3M` -> `$3m`, `10-fold` / `10x` -> `10x`.
// With only the symbol spellings recognized, the same inflated figure blocked
// as `45%` and passed as `45 percent`, so whether the gate caught a number
// depended on wording an LLM rewriter picks freely.
//
// Currency codes are matched case-sensitively: lowercase "eur" or "gbp" in prose
// is not a currency. A bare "pound(s)" is left out because it is also a weight.
//
// "mln" and "Mio." are how Polish, Czech and German write a million in front of
// a currency ("7,4 mln zł", "2 Mio. CHF"). They have a map of their own because
// the count extractor reads SPELLED_MAGNITUDES too.
const LOCAL_MAGNITUDES = new Map([['mln', 'm'], ['mio', 'm']]);
// "Mio." is written with a full stop and "mln" is not, so "mln." before a capital
// ends a sentence: "Raised 2 mln. CHF reserves".
const LOCAL_MAGNITUDE_ALT = String.raw`(?:(?:[Mm]ln|MLN)(?!\p{L})(?:\.(?!\s+\p{Lu}))?|(?:[Mm]io|MIO)(?!\p{L})\.?)`;
const MAGNITUDE_ALT = String.raw`(?:\s?(?:thousand|million|billion|lakhs?|crores?)\b|\s?${LOCAL_MAGNITUDE_ALT}|\s?(?:[kKmMbBL]|Cr)(?![\p{L}]))`;
// After a symbol, a spaced letter is a magnitude only when it stands alone or
// starts a magnitude word: the "b" of "$40 bonus" was read as billion ("$40b").
// The words are listed because dropping the suffix of "$40 bn", "$3 Millions" or
// "€40 mila" would let a bare $40, $3 or €40 in the sources back it. Only the
// first letter is taken, so each keeps the key it always had, a thousand or a
// milliard included. A letter that touches the number ("$40bn") is always read.
const anyCase = (words) => words.replace(/\p{L}/gu, (c) => `[${c}${c.toUpperCase()}]`);
const MAGNITUDE_WORD_ALT = anyCase('bn|bln|bil?|bio|bin|bb|mn|mln|mlrd|mm|mia|mill?|mi|mld|mrd|mdd|mdp|md|mkr|mila|mille|millier|millare?|mile|migliaia|crore|cr');
const MAGNITUDE_STEM_ALT = anyCase('(?:m|b)ill?(?:ia|iá|io|ió|ij|on|ón|j|h|y)');
// ISO codes read the way USD, EUR and GBP always were. "CHF 3M" and "INR 5
// crore" produced no claim, so a salary or budget in any other currency was
// never checked (#9137). USD, EUR, GBP and INR fold onto their
// symbol; the rest key on the lowercase code.
const CURRENCY_CODES = ['USD', 'EUR', 'GBP', 'CHF', 'INR', 'CAD', 'AUD', 'NZD', 'SGD', 'HKD', 'JPY', 'CNY', 'SEK', 'NOK', 'DKK', 'PLN', 'BRL', 'MXN', 'ZAR', 'AED'];
const CURRENCY_CODE_ALT = CURRENCY_CODES.join('|');
// A size written onto the currency: "$40 kilodollars", "$40 kUSD", "€40 MEUR".
const PREFIXED_CURRENCY_ALT = anyCase(`(?:kilo|mega|k|mm?|mn|bn?)(?:dollar|euro|pound|buck|${CURRENCY_CODE_ALT.toLowerCase()})`);
const SYMBOL_MAGNITUDE_ALT = String.raw`(?:${MAGNITUDE_ALT}|(?:[kKmMbB]|Cr)|\s(?=(?:${MAGNITUDE_WORD_ALT}|${PREFIXED_CURRENCY_ALT})[sS]?(?!\p{L})|${MAGNITUDE_STEM_ALT})(?:[kKmMbB]|Cr))`;
// Local units, folded onto their code. CZK is read with them, so that it follows
// the same rule as "Kč". Bare "kr" is left out on purpose: it is SEK, NOK, DKK
// and ISK alike.
const LOCAL_CURRENCY_ALT = '[Zz][Łł]|[Kk][Čč]|CZK';
// A unit between two figures belongs to one of them. It closes the first, as
// Polish and Czech write it ("30 zł 5000 times"), unless that figure numbers a
// phase or is a year ("Phase 2 zł 900 000", "In 2023 Kč 900 000"): read as
// PLN 2, the phase number in a source would back an invented amount. "od" and
// "from" are not listed for years, because "od 2000 zł" is a price. A second
// figure with a currency or a subunit of its own does not need the unit
// ("step 2 zł 40 gr"), and a unit that touches the first one closes it. A first
// figure that already has a currency leaves the unit to the second ("EUR 500
// CZK 12 500").
const PHASE_ALT = anyCase('phase|stage|step|part|round|tier|level|milestone|quarter|project|etap|etapa|etapie|etapě|faza|fazie|fáze|fázi|krok|część|část|projekt');
const YEAR_ALT = anyCase('in|since|during|until|year|w|v|ve|během|rok|roku|roce');
// Month names in the languages these units are written in, with the cases and the
// abbreviations a date uses ("December 2023", "w grudniu 2023", "Dez. 2023").
const MONTH_ALT = anyCase([
  'january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec',
  'styczeń|stycznia|styczniu|luty|lutego|lutym|marzec|marca|marcu|kwiecień|kwietnia|kwietniu|maj|maja|maju|czerwiec|czerwca|czerwcu',
  'lipiec|lipca|lipcu|sierpień|sierpnia|sierpniu|wrzesień|września|wrześniu|październik|października|październiku|listopad|listopada|listopadzie|grudzień|grudnia|grudniu',
  'leden|ledna|lednu|únor|února|únoru|březen|března|březnu|duben|dubna|dubnu|květen|května|květnu|červen|června|červnu|červenec|července|červenci',
  'srpen|srpna|srpnu|září|říjen|října|říjnu|listopadu|prosinec|prosince|prosinci',
  'januar|jänner|februar|feber|märz|mrz|mai|juni|juli|oktober|dezember|okt|dez',
  'sty|lut|kwi|cze|lip|sierp|wrz|paź|lis|gru',
].join('|'));
const NUMBERED = String.raw`(?<=(?<!\p{L}|\b${anyCase('per')}\s)(?:(?:${PHASE_ALT})\s?[\d.]{0,5}|(?:${YEAR_ALT}|[QqHh][1-4]|(?:${MONTH_ALT})\.?)\s(?=(?:19|20)\d{2}[\s-])))[\d.]{1,6}`;
const SUBUNIT_ALT = anyCase('gr|grosz|grosze|groszy|hal|haléř|haléře|haléřů');
// A code, symbol or unit with a figure after it belongs to that figure ("Phase 2
// zł 12 Kč 700"). A currency word or a subunit never stands in front of one.
const OWN_UNIT = String.raw`\s?-?\s?(?:(?:[$€£₹¥]|(?:${CURRENCY_CODE_ALT}|${LOCAL_CURRENCY_ALT})(?!\p{L}))(?![^\S\n]?\d)|(?:${anyCase('dollars?|euros?')}|${SUBUNIT_ALT})(?!\p{L}))`;
// What the patterns below allow between a figure and the unit that closes it,
// except nothing at all: "500 zł", "500 - zł".
const UNIT_GAP = String.raw`(?:\s?-\s?|\s)`;
// A currency between two figures closes the first one when its row starts with a
// figure ("500 EUR 900 Kč 40 zł"), and owns the second when the row starts with a
// currency ("zł 12 mln EUR 3 mln CHF 5"). A phase number or a year does not start
// a row ("In 2023 EUR 500 zł 900"), and a full stop or a comma ends one ("We hired
// 12. EUR 500 zł 900"). Nor does a figure inside a label ("Q3 EUR 500 Kč 900").
const LEADING_UNIT = String.raw`(?:\b(?:${CURRENCY_CODE_ALT})|(?<![\p{L}\p{N}])(?:${LOCAL_CURRENCY_ALT})|[$€£₹¥])`;
const NOT_AN_AMOUNT = String.raw`${NUMBERED}${UNIT_GAP}${LEADING_UNIT}[^\S\n]?\d(?![\d,.]*${MAGNITUDE_ALT}?${OWN_UNIT})`;
// The row is followed back 40 amounts: more than a CV lists, and a limit that keeps
// the time linear in the length of the text.
const ROW_FIGURE = String.raw`\d(?:[\d,.]*\d)?${MAGNITUDE_ALT}?`;
const CLOSES = String.raw`(?<=(?<![\p{L}\d,.#/]|\p{L}-|${LEADING_UNIT}\s?)(?!${NOT_AN_AMOUNT})${ROW_FIGURE}(?:${UNIT_GAP}?${LEADING_UNIT}\s?${ROW_FIGURE}){0,40}${UNIT_GAP}?)`;
const PRICED = String.raw`(?<=(?!${CLOSES})${LEADING_UNIT}\s?[\d,.]{0,15})\d[\d,.]*`;
// A code or symbol that closes an earlier figure does not own the next one, when
// that one has a unit of its own: "500 EUR 900 Kč" is not EUR 900, and "12 PLN 700
// mln CHF" is not PLN 700m. Rows of codes and symbols without "mln" or "Mio" are
// not guarded.
const TRAILING_ROW = String.raw`(?!${CLOSES}(?:US\$|[$€£₹¥]|${CURRENCY_CODE_ALT})\s?\d[\d,.]*(?:\s?${LOCAL_MAGNITUDE_ALT}${UNIT_GAP}?(?:[$€£₹¥]|(?:${CURRENCY_CODE_ALT}|${anyCase('dollars?|euros?')})(?!\p{L}))|(?<![.,](?=\s))${MAGNITUDE_ALT}?${UNIT_GAP}?(?:${LOCAL_CURRENCY_ALT})(?!\p{L})))`;
// A figure with a currency in front is not read again with the next word, and a
// unit does not reach back over the end of a sentence ("in 2023. Kč reserves").
// "500,- Kč" is an amount.
const LOCAL_AMOUNT_RE = new RegExp(
  String.raw`\b(?!${PRICED}${MAGNITUDE_ALT}?${UNIT_GAP}(?:${LOCAL_CURRENCY_ALT})(?!\p{L}))(?!${NOT_AN_AMOUNT})\d[\d,.]*(?<![.,](?=\s))${MAGNITUDE_ALT}?\s?-?\s?(?:${LOCAL_CURRENCY_ALT})(?!\p{L})` +
  String.raw`|(?<![\p{L}\p{N}])(?:${LOCAL_CURRENCY_ALT})\s?\d[\d,.]*${MAGNITUDE_ALT}?`, 'gu');
// The units above that are read only inside one paragraph or bullet (simpleMatches):
// anywhere in a match, and right after a figure.
const LOCAL_UNIT_RE = new RegExp(String.raw`(?<!\p{L})(?:${LOCAL_MAGNITUDE_ALT}|(?:${LOCAL_CURRENCY_ALT})(?!\p{L}))`, 'u');
const LOCAL_UNIT_LEAD_RE = new RegExp(String.raw`^(?:\s?${LOCAL_MAGNITUDE_ALT}|${MAGNITUDE_ALT}?\s?-?\s?(?:${LOCAL_CURRENCY_ALT})(?!\p{L}))`, 'u');
// Units a performance or infrastructure claim is stated in: latency, storage
// and throughput. "p99 latency 80 ms" and "a 2 PB lake" produced no claim.
// Case-sensitive, so "MS" (a degree) and "tb" are not read; a magnitude before
// the throughput units ("10k QPS") is part of the number.
const UNIT_ALT = String.raw`ms|µs|μs|ns|[KMGTPE]B|[KMGT]iB|[kMGT]bps|QPS|qps|RPS|rps|TPS|tps|req/s`;
const PERCENT_CLAIM_PATTERNS = [
  /\b\d+(?:[.,]\d+)?[^\S\n]?(?:%|(?:percent|per\s?cent|pct)\b)/gi,
  /(?<![\p{L}\p{N}])%\d+(?:[.,]\d+)?(?![\p{L}\p{N}])/gu,
];

// A grade point average: "GPA 3.9", "GPA: 3.9/4.0", "3.9 GPA". No pattern read
// one, so a CV that said 4.0 passed against a source that says 3.9. A figure in
// front of the word needs its decimals, because "Top 10 GPA" is a rank, and so
// does one with only a line break in between ("GPA\n3 projects"). The scale is
// not compared: a CV may state one that the source leaves out.
const GPA_WORD = String.raw`(?:C?GPA|grade[^\S\n]point[^\S\n]average)`;
const GPA_KIND = String.raw`(?:(?:cumulative|overall|major|weighted|unweighted|undergraduate|graduate)[^\S\n]+)?`;
const GPA_CLAIM_PATTERNS = [
  new RegExp(String.raw`(?<![\p{L}\p{N}])${GPA_WORD}(?:[^\S\n]*\([^()\n]{1,30}\))?(?:[^\S\n]*(?:[|–—-][^\S\n]*|(?:[:=]|(?:of|is|was)(?=\s))[^\S\n]*\n?[^\S\n]*)?\d{1,2}(?:[.,]\d{1,3})?|[^\S\n]*\n[^\S\n]*\d{1,2}[.,]\d{1,3})(?![.,]?\p{N}|\p{L}|%)`, 'giu'),
  new RegExp(String.raw`(?<![\p{L}\p{N}.,/])\d{1,2}[.,]\d{1,3}(?:[^\S\n]?/[^\S\n]?\d{1,3}(?:[.,]\d{1,2})?)?[^\S\n]+${GPA_KIND}${GPA_WORD}(?![\p{L}\p{N}])`, 'giu'),
];
// The same score without the word: "BSc Computer Science, 3.9/4.0". Skills and
// versions are written that way too ("Python 4.5/5", ".NET 3.5/4.0"), so the
// entry has to name a degree, a school or a GPA. "MS" and "BA" only in
// capitals, and not the Microsoft in "MS Excel".
const GPA_SCORE_RE = /(?<![\p{L}\p{N}.,/])(\d{1,2}(?:[.,]\d{1,3})?)[^\S\n]?\/[^\S\n]?(4(?:[.,]\d{1,2})?|5(?:[.,]0{1,2})?|10(?:[.,]0{1,2})?)(?![\p{N}/]|[.,]\p{N})/gu;
const EDUCATION_RES = [
  new RegExp(String.raw`(?<![\p{L}\p{N}])(?:${GPA_WORD}|[BM]\.?[^\S\n]?(?:Sc|Tech|Eng)|Ph\.?[^\S\n]?D|bachelor|master(?:['’]?s|[^\S\n]of)|degree|diploma|universi[td]\p{L}*|college|institute|school|academy)(?![\p{L}\p{N}])`, 'iu'),
  /(?<![\p{L}\p{N}])[BM]\.?[AS](?![\p{L}\p{N}]|[^\S\n]+(?:Access|Azure|Excel|Office|Outlook|Power(?:Point|[^\S\n]+BI)|SQL|Teams|Visual[^\S\n]+(?:Basic|Studio)|Windows|Word)(?!\p{L}))/u,
];
// Where an entry ends: a line break, or the sentence break stripMarkup() leaves
// between two HTML blocks. The dot in "B.Sc." or "Univ." ends nothing.
const ENTRY_END_RE = /\n|\\\\|(?<!\b(?:Sc|Tech|Eng|Ph|Hons|Univ|Inst|[A-Z]))\.\s|$/gu;
const gpaKey = (figure) => `gpa ${Number(figure.replace(',', '.'))}`;

const AMOUNT_PATTERNS = [
  new RegExp(String.raw`(?<![\w$€£₹¥])${TRAILING_ROW}[$€£₹¥]\s?\d[\d,.]*${SYMBOL_MAGNITUDE_ALT}?`, 'gu'),
  new RegExp(String.raw`\b${TRAILING_ROW}(?:${CURRENCY_CODE_ALT}|US\$)\s?\d[\d,.]*${MAGNITUDE_ALT}?`, 'gu'),
  new RegExp(String.raw`\b(?!${PRICED}\s?${LOCAL_MAGNITUDE_ALT}${UNIT_GAP}?(?:${CURRENCY_CODE_ALT}|[Dd]ollars?|[Ee]uros?)\b)\d[\d,.]*${MAGNITUDE_ALT}?\s?-?\s?(?:(?:${CURRENCY_CODE_ALT})\b|(?:[Dd]ollars?|[Ee]uros?)\b)`, 'gu'),
  LOCAL_AMOUNT_RE,
];
const SIMPLE_CLAIM_PATTERNS = [
  ...PERCENT_CLAIM_PATTERNS,
  ...GPA_CLAIM_PATTERNS,
  ...AMOUNT_PATTERNS,
  new RegExp(String.raw`(?<![\p{L}\p{N}.,])\d[\d,.]*(?:\s?[kKmMbB])?\s?(?:${UNIT_ALT})(?![\p{L}\p{N}])`, 'gu'),
  // "3×" is the same multiplier as "3x". The sign is not a word character,
  // so the x branch's \b cannot end it; a letter after it, or a number after
  // it on the same line ("1920×1080", "1920 × 1080"), makes it a dimension,
  // not a multiplier. A grouped figure ("3,000x") is read whole, or the claim
  // starts after the comma.
  /(?:(?<![\p{L}\p{N}_,.])\d{1,3}(?:,\d{3})+|\b\d+)(?:\.\d+)?\s?(?:x\b|×(?!\p{L})(?![^\S\r\n]*\p{N}))/giu,
  /\b\d+(?:\.\d+)?\s?-?\s?fold\b/gi,
];

const CURRENCY_SYMBOLS = new Map([
  ...CURRENCY_CODES.map((code) => [code.toLowerCase(), code.toLowerCase()]),
  ['$', '$'], ['us$', '$'], ['usd', '$'], ['dollar', '$'], ['dollars', '$'],
  ['€', '€'], ['eur', '€'], ['euro', '€'], ['euros', '€'],
  ['£', '£'], ['gbp', '£'],
  ['₹', '₹'], ['inr', '₹'],
  ['¥', '¥'],
  ['zł', 'pln'], ['kč', 'czk'], ['czk', 'czk'],
]);
const CURRENCY_KEY_ALT = escapeAlt([...CURRENCY_SYMBOLS.keys()].sort((a, b) => b.length - a.length)).join('|');

// A comma before the last one or two digits is a decimal point, and the dots
// before it group thousands: "7,4" -> "7.4", "1.234,56" -> "1234.56". A comma
// before three digits is left to normalizeClaim, and a number that fits neither
// shape ("1,2,3") is left as written, so it never equals a well-formed one.
const DECIMAL_COMMA_RE = /(?<![\d.,])(\d{1,3}(?:\.\d{3})+|\d+),(\d{1,2})(?!\d|[.,]\d)/g;
const pointDecimalComma = (raw) => raw.replace(DECIMAL_COMMA_RE, (_, whole, decimals) => `${whole.replace(/\./g, '')}.${decimals}`);

/**
 * Fold one SIMPLE_CLAIM_PATTERNS match onto the key its other spellings share.
 *
 * Anything this does not recognize falls back to normalizeClaim, so an entry
 * in allow_metrics written in an unusual spelling still compares the way it
 * always did.
 *
 * @param {string} raw - the matched text
 * @returns {string}
 */
function canonicalMetric(raw) {
  const percent = /^(?:%(\d+(?:[.,]\d+)?)|(\d+(?:[.,]\d+)?)\s*(?:%|percent|per\s?cent|pct))$/i.exec(raw.trim());
  if (percent) return (percent[1] ?? percent[2]).replace(',', '.') + '%';
  // The figure leads or closes the match; one in between is a note, "(4.0 scale)".
  if (new RegExp(GPA_WORD, 'i').test(raw)) return gpaKey(/^\d{1,2}[.,]\d{1,3}|\d{1,2}(?:[.,]\d{1,3})?$/.exec(raw)[0]);
  const claim = normalizeClaim(pointDecimalComma(raw));
  const multiplier = /^(\d+(?:\.\d+)?) ?(?:x|×|-? ?fold)$/.exec(claim);
  if (multiplier) return `${multiplier[1]}x`;
  const unit = new RegExp(String.raw`^(\d[\d.]*)(?: ?([kmb]))? ?(${UNIT_ALT.toLowerCase()})$`).exec(claim);
  if (unit) return `${unit[1]}${unit[2] ?? ''} ${unit[3].replace('μ', 'µ')}`;
  const amount = String.raw`(\d[\d.]*)(?: ?(thousand|million|billion|lakhs?|crores?|mln|mio|cr|[kmbl])\.?)?`;
  const lead = new RegExp(String.raw`^(${CURRENCY_KEY_ALT}) ?${amount}$`).exec(claim);
  const trail = lead ? null : new RegExp(String.raw`^${amount} ?-? ?(${CURRENCY_KEY_ALT})$`).exec(claim);
  if (!lead && !trail) return claim;
  const [symbol, number, magnitude] = lead ? [lead[1], lead[2], lead[3]] : [trail[3], trail[1], trail[2]];
  const suffix = magnitude ? (SPELLED_MAGNITUDES.get(magnitude) ?? LOCAL_MAGNITUDES.get(magnitude) ?? magnitude) : '';
  // A sentence can end on the figure: "INR 1,25,000." is still 125000. After a
  // trailing unit or a magnitude, a dot there means two sentences were joined.
  const digits = lead && !suffix ? number.replace(/\.+$/, '') : number;
  return `${CURRENCY_SYMBOLS.get(symbol)}${digits}${suffix}`;
}

// Spelled-out numbers, rewritten as digits before the claim patterns run, so
// "Led forty engineers" and "Led 40 engineers" make the same claim (#5348).
// Before, only the digit form was read, and a rewriter that spelled the
// number out got an inflated headcount past the gate.
//
// "one" on its own is left alone: "one of the engineers" is not a count of
// one engineer, and every count noun here is plural anyway. It is read only as
// the start of "one hundred". The `-fold` multiplier is read for four and up,
// because "a twofold approach" and "a threefold mission" are prose far more
// often than they are metrics.
const NUMBER_WORD_VALUES = new Map([
  ['one', 1], ['two', 2], ['three', 3], ['four', 4], ['five', 5], ['six', 6], ['seven', 7], ['eight', 8], ['nine', 9],
  ['ten', 10], ['eleven', 11], ['twelve', 12], ['thirteen', 13], ['fourteen', 14], ['fifteen', 15],
  ['sixteen', 16], ['seventeen', 17], ['eighteen', 18], ['nineteen', 19],
  ['twenty', 20], ['thirty', 30], ['forty', 40], ['fifty', 50], ['sixty', 60], ['seventy', 70],
  ['eighty', 80], ['ninety', 90],
]);
const UNIT_WORDS = 'one|two|three|four|five|six|seven|eight|nine';
const TENS_WORDS = 'twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety';
const TEEN_WORDS = 'ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen';
// Marks a blank line, or the line break before a new bullet, in the text the amount
// patterns read. stripMarkup turns any such character in a document into a space.
const BLOCK_BREAK = '\u2029';
// White space inside one paragraph or bullet: "twenty", a blank line and "five" is not 25.
const NUMBER_WORD_SPACE = String.raw`[^\S${BLOCK_BREAK}]`;
const SPELLED_NUMBER_RE = new RegExp(
  String.raw`\b(?:(?<tens>${TENS_WORDS})(?:(?:-|${NUMBER_WORD_SPACE})(?<tensUnit>${UNIT_WORDS}))?|(?<teen>${TEEN_WORDS})|(?<unit>two|three|four|five|six|seven|eight|nine)|(?<one>one)(?=${NUMBER_WORD_SPACE}+hundred\b))(?<hundred>${NUMBER_WORD_SPACE}+hundred)?\b`,
  'gi',
);
const SPELLED_FOLD_RE = /\b(four|five|six|seven|eight|nine|ten|twenty|fifty|hundred|thousand)-?fold\b/gi;

/** Rewrite spelled-out English numbers as digits, for metric extraction only. */
function spellNumbers(text) {
  return text
    .replace(SPELLED_FOLD_RE, (_, word) => {
      const lower = word.toLowerCase();
      const value = lower === 'hundred' ? 100 : lower === 'thousand' ? 1000 : NUMBER_WORD_VALUES.get(lower);
      return `${value}-fold`;
    })
    .replace(SPELLED_NUMBER_RE, (...args) => {
      const groups = args.at(-1);
      const word = (name) => NUMBER_WORD_VALUES.get(groups[name]?.toLowerCase()) ?? 0;
      const value = word('tens') + word('tensUnit') + word('teen') + word('unit') + word('one');
      return String(groups.hundred ? value * 100 : value);
    });
}

/** Read a UTF-8 file when it exists, otherwise return an empty string. */
function readIfExists(path) {
  return existsSync(path) ? readFileSync(path, 'utf-8') : '';
}

// Unicode decimal-digit blocks, by the code point of their zero. Every claim
// pattern in this file is written with ASCII `\d`, so a CV that spells its
// numbers in any other script produced ZERO claims and the gate reported a
// pass without having checked anything — in ar, hi, ja, zh and zh-TW, all of
// which ship mode sets. NFKC alone is not enough: it folds full-width digits
// (ja/zh) but leaves Arabic-Indic, Persian and Devanagari untouched.
const DIGIT_ZEROS = [
  0x0660, // Arabic-Indic (ar)
  0x06f0, // Extended Arabic-Indic (fa, ur)
  0x0966, // Devanagari (hi)
  0x09e6, // Bengali
  0x0a66, // Gurmukhi
  0x0ae6, // Gujarati
  0x0b66, // Oriya
  0x0be6, // Tamil
  0x0c66, // Telugu
  0x0ce6, // Kannada
  0x0d66, // Malayalam
  0x0e50, // Thai
  0x0ed0, // Lao
  0x0f20, // Tibetan
  0x1040, // Myanmar
  0x17e0, // Khmer
  0x1810, // Mongolian
];

/**
 * Rewrite every Unicode decimal digit as its ASCII counterpart, plus the
 * separators and percent signs that travel with them, so the claim patterns
 * see the same numbers whatever script wrote them.
 *
 * Applied to the generated document AND to the sources, so it can only ever
 * make MORE claims visible on both sides — it cannot hide one.
 *
 * @param {string} text
 * @returns {string}
 */
export function foldDigits(text) {
  // NFKC first: it maps full-width digits and ％ to ASCII outright.
  let out = text.normalize('NFKC');
  out = out.replace(/\p{Nd}/gu, (char) => {
    const cp = char.codePointAt(0) ?? 0;
    if (cp >= 0x30 && cp <= 0x39) return char;
    for (const zero of DIGIT_ZEROS) {
      const value = cp - zero;
      if (value >= 0 && value <= 9) return String(value);
    }
    return char; // a decimal digit from a block we don't list: left as-is
  });
  // Arabic separators and percent sign, which NFKC does not fold either.
  out = out
    .replace(/\u066a/g, '%')   // ٪ Arabic percent sign
    .replace(/\u066b/g, '.')   // ٫ Arabic decimal separator
    .replace(/\u066c/g, ',');  // ٬ Arabic thousands separator
  // A SPACE-grouped thousand ("16 181", common in fr/ru/sv and as NNBSP in
  // typeset text) has to be joined here, before extraction: the claim pattern
  // reads a number as `\d[\d,.]*`, so it would stop at the space and extract
  // "181 users" — a claim the sources never contain, failing a truthful CV.
  // The `(?<!\d)\d{1,3}` guard keeps it to real grouping: in "in 2026 100
  // users" the left part is four digits, so nothing is joined.
  return out.replace(/(?<!\d)(\d{1,3})[\s\u00a0\u202f](?=\d{3}(?!\d))/g, '$1');
}

const HTML_ENTITY_RE = /&(?:#(\d{1,7})|#x([\da-f]{1,6})|([a-z]{2,31}));/gi;
const HTML_NAMED_ENTITIES = new Map([
  ['amp', '&'], ['lt', '<'], ['gt', '>'], ['quot', '"'], ['apos', "'"],
  // Like their numeric entities and literal characters, these must reach
  // foldDigits before tag stripping can create spaces between separate cells.
  ['nbsp', '\u00a0'], ['thinsp', '\u2009'],
  ['lsquo', '\u2018'], ['rsquo', '\u2019'], ['sbquo', '\u201a'], ['ldquo', '\u201c'],
  ['rdquo', '\u201d'], ['bdquo', '\u201e'], ['laquo', '\u00ab'], ['raquo', '\u00bb'],
  ['ndash', '\u2013'], ['mdash', '\u2014'], ['hellip', '\u2026'], ['bull', '\u2022'],
  ['middot', '\u00b7'], ['reg', '\u00ae'], ['trade', '\u2122'], ['copy', '\u00a9'],
  ['shy', '\u00ad'], ['zwnj', '\u200c'], ['zwj', '\u200d'], ['zerowidthspace', '\u200b'],
]);
// Decoded only after tags are stripped, so escaped markup stays text and an
// escaped "&" cannot join what follows it into another entity.
const MARKUP_ENTITY_CHARACTERS = new Set(['&', '<', '>', ' ']);

/**
 * The character an HTML entity encodes. A control character renders as white
 * space at most, so it decodes to a space. An unknown entity, and one outside
 * the pass asked for (`markup` decodes only `MARKUP_ENTITY_CHARACTERS`, the
 * other pass everything else), is returned unchanged.
 */
function decodeHtmlEntity(entity, decimal, hex, name, markup) {
  const codePoint = decimal ? Number(decimal) : hex ? Number.parseInt(hex, 16) : null;
  const char = codePoint === null
    ? HTML_NAMED_ENTITIES.get(name.toLowerCase())
    : codePoint < 0x20 ? ' ' : (codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : undefined);
  if (char === undefined || MARKUP_ENTITY_CHARACTERS.has(char) !== markup) return entity;
  return char;
}

// Only the body of a LaTeX document is CV content. The preamble is package
// names, lengths and macro definitions, and read as text it made claims of its
// own: `\pdfgentounicode=1` above a `%%%%` banner was the metric "1%", and
// the `0em` lengths outvoted a short CV's English in the language check
// ("em" is Portuguese). Comments go too, since a comment runs from an
// unescaped `%` to the end of the line. Only a LaTeX document is treated this
// way: everywhere else `%` is a percent sign. The comment pattern reads the
// text as TeX tokens, a backslash and the character after it first, so `\%`
// stays a percent sign while the `%` in `\\%` (a line break, then a comment)
// still starts a comment.
const LATEX_DOCUMENT_RE = /\\documentclass\b|\\begin\{document\}/;
const LATEX_COMMENT_RE = /\\[\s\S]|%.*/g;
const LATEX_BODY_RE = /\\begin\{document\}([\s\S]*?)(?:\\end\{document\}|$)/;

/** The body of a LaTeX document without its comments; any other text unchanged. */
export function latexBody(text) {
  const raw = String(text);
  if (!LATEX_DOCUMENT_RE.test(raw)) return raw;
  const uncommented = raw.replace(LATEX_COMMENT_RE, (token) => (token[0] === '%' ? '' : token));
  return LATEX_BODY_RE.exec(uncommented)?.[1] ?? uncommented;
}

/** Remove HTML, basic LaTeX commands, and excess whitespace from document text. */
export function stripMarkup(text, { keepLineBreaks = false, keepBlankLines = false, markBlankLines = false } = {}) {
  text = latexBody(text);
  // An entity is the character it encodes, and a default-ignorable character
  // (zero-width space, joiner, soft hyphen, directional mark, variation
  // selector) renders as nothing. Both are resolved before anything else reads
  // the text, digit grouping included, so every claim pattern sees what the
  // reader sees. Left in, either one split a word: "Kuber&shy;netes", or the
  // same word with a zero-width space inside, was never compared with the
  // sources, and an entity's ";" ended a tool list.
  const visible = String(text)
    .replace(HTML_ENTITY_RE, (entity, decimal, hex, name) => decodeHtmlEntity(entity, decimal, hex, name, false))
    .replace(/\p{Default_Ignorable_Code_Point}/gu, '')
    // A trademark sign is not part of the name it marks. Left in, it joined
    // the name inside a clause, and normalization turns "\u2122" into "TM".
    .replace(/[\u00ae\u2120\u2122]/g, '');
  return foldDigits(visible)
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\b[^>]*>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style\b[^>]*>/gi, ' ')
    // Only strip things that actually look like tags: `<name …>` or `</name>`.
    // A bare `<` is ordinary prose in these sources (`p<0.001`, `ρ < 0.3`, `<30 min`),
    // and `[^>]` matches newlines — so the old `/<[^>]+>/g` let one stray `<` swallow
    // everything up to the next `>`, deleting real evidence from the allow-list and
    // failing truthful CVs (article-digest.md lost 1,327 chars, incl. two metrics).
    // A BLOCK boundary becomes a sentence break, not a space. Collapsing
    // `</li><li>` to ' ' glues two bullets into one line, and the employer /
    // title captures chain consecutive Capitalised words — so a truthful
    // "…as a Principal Engineer" followed by a bullet starting "Built…" was
    // read as the title "Principal Engineer Built", which no source contains.
    // The markdown sources never had the problem (their newlines break the
    // chain), so the two sides now normalise the same way.
    .replace(/<\/?(?:li|p|div|tr|h[1-6]|section|article|ul|ol|table|br)\b[^>\n]*>/gi, '. ')
    .replace(/<\/?[a-zA-Z][^>\n]*>/g, ' ')
    // A comment can split a literal command. Check for an option after
    // decoding letters and brackets, so even &#91; is recognized. Keep its
    // backslash encoded through TeX stripping to preserve the option text.
    // Other commands still separate their name from a number (e.g. \foo77%).
    .replace(/&bsol;(?![a-zA-Z]+\*?\[)/g, '\\')
    .replace(/\\[a-zA-Z]+\*?(?:\[[^\]]*\])?(?:\{([^}]*)\})?/g, ' $1 ')
    .replace(/&bsol;/g, '\\')
    // An escaped special character is the character. LaTeX writes a percent
    // sign as `\%` (and markdown allows the same escape), and the backslash
    // broke the digit-percent adjacency the claim pattern needs, so every
    // percentage in a .tex CV was invisible to the gate (#5348). `\&`, `\#`
    // and `\_` matter to names: "R\&D", "C\#".
    .replace(/\\([%$&#_])/g, '$1')
    // Markdown emphasis (`**bold**`, `__bold__`, `*italic*`) — the house style
    // used to bold nearly every metric in cv.md/article-digest.md. A closing
    // marker sitting directly against the number severed the number-noun
    // adjacency the claim patterns require, so a bolded metric quoted verbatim
    // from the source was reported as "invented" (#4085). Requires
    // non-whitespace touching each marker (the standard markdown emphasis
    // rule), so a lone unpaired asterisk — a footnote marker like "40%*", or
    // two of them on one line — is left alone rather than paired into a false
    // span. Single underscores are load-bearing in these sources (snake_case,
    // env_keys.json, file paths), so only a DOUBLED underscore is stripped.
    // Must run AFTER the LaTeX pass above: a LaTeX star-variant command
    // (`\section*{...}`) leaves a single bare `*` behind if consumed first,
    // and that stray star can pair with an unrelated later `*...*` span and
    // mangle both. Bold before italic, so the italic pass never splits a
    // `**...**` run in two. Bold may span a wrapped line (`keepLineBreaks`);
    // italic is deliberately kept single-line, to stay conservative about the
    // more collision-prone single-asterisk form.
    //
    // Deliberately NOT letter/digit-boundary-guarded (e.g. `(?<![\p{L}\p{N}_])`)
    // even though that would preserve literal patterns like `2*3*4` or
    // `foo*bar*baz`: a LaTeX star command directly abutting the next word
    // (`\section*{Foo}and*emphasis*done` -> `Foo and*emphasis*done`) leaves
    // the italic span's markers touching letters on both sides, which such a
    // guard rejects — turning real emphasis back into a false negative. The
    // covered CV/article-digest sources never contain literal multiplication
    // asterisks, so this trades an untested hypothetical for a real,
    // regression-tested case (see the LaTeX star-command test below).
    .replace(/\*\*(\S(?:[\s\S]*?\S)?)\*\*/g, ' $1 ')
    .replace(/__(\S(?:[\s\S]*?\S)?)__/g, ' $1 ')
    .replace(/\*(\S(?:[^\n*]*\S)?)\*/g, ' $1 ')
    .replace(HTML_ENTITY_RE, (entity, decimal, hex, name) => decodeHtmlEntity(entity, decimal, hex, name, true))
    // keepLineBreaks preserves a newline as a CLAUSE boundary for the plan-horizon
    // scan. Horizontal whitespace still collapses, and every claim pattern spans a
    // newline through `\s`, so extraction is unaffected either way.
    .replace(keepLineBreaks ? /[^\S\n]+/g : /\s+/g, ' ')
    // keepBlankLines keeps each newline of a run, so a blank line stays a blank line.
    // markBlankLines collapses the run too, but to BLOCK_BREAK instead of a newline.
    .replace(keepLineBreaks && keepBlankLines ? / *\n */g : / *\n+ */g, (run) => (!keepLineBreaks ? ' ' : markBlankLines && run.includes('\n\n') ? BLOCK_BREAK : '\n'))
    .trim();
}

/**
 * Normalize a claim for case- and whitespace-insensitive comparison.
 *
 * Thousands separators are removed FIRST, so the same number compares equal
 * however it is grouped: "16,181" / "16 181" / "16181". Without that step the
 * old rule turned "16,181" into "16 181" while an ungrouped source stayed
 * "16181", and the two never matched — a truthful CV failed the gate because
 * of a comma. That bites hardest in the scripts folded above, since Arabic and
 * Devanagari numerals are usually written without a separator at all.
 *
 * Only a separator followed by EXACTLY three digits is removed, so a decimal
 * comma ("1,2 million") and ordinary prose are left alone.
 *
 * The period is in the class for the same reason the comma is, from the other
 * side of the convention: this repo ships mode sets for markets that group
 * with a period, so a JD or a portfolio note written "16.181 users" is a
 * source a CV written "16,181 users" is checked against. Grouping style is not
 * evidence of a different number, and the gate reported one as invented.
 *
 * The three-digit window is what makes this safe to widen: it leaves a genuine
 * decimal alone at every precision a metric noun realistically carries ("2.5
 * hours", "99.95 uptime"). It cannot disambiguate a three-place decimal, where
 * "1.250 million" reads as thousands - an ambiguity the comma branch already
 * carries in the mirror direction, and one no separator rule can resolve
 * without knowing the document's locale. allow_metrics covers the rest.
 *
 * Indian grouping puts two digits in every group but the last: "1,25,000" is
 * 125,000. Its inner commas go first, and only when the whole number has that
 * shape, so "1,25" and "1,25,00" are not joined.
 */
export function normalizeClaim(claim) {
  return String(claim)
    .toLowerCase()
    .replace(/(?<![\d.,])\d{1,2}(?:,\d{2})+(?=,\d{3}(?!\d|,\d))/g, (groups) => groups.replace(/,/g, ''))
    .replace(/(\d)[,.\s\u00a0\u202f](?=\d{3}(?!\d))/g, '$1')
    .replace(/[,\s]+/g, ' ')
    .trim();
}

/** Normalize a non-metric fact and remove terminal punctuation. */
function normalizeFact(value) {
  return normalizeClaim(value).replace(/[.;:,]+$/g, '').trim();
}

/** Whether a raw (unnormalized) tool fragment looks like a real product name: Title Case, or carries a digit/version token (e.g. "n8n", "Python 3.11", "GPT-4"). */
function looksToolShaped(rawValue) {
  const trimmed = String(rawValue).trim();
  if (!trimmed) return false;
  // A digit anywhere marks a version or a name built on one: "n8n", "GPT-4",
  // "Python 3.11".
  if (/\d/.test(trimmed)) return true;
  // Every word capitalised: "React", "Google Cloud", "Node.js". A lowercase
  // connector inside a capitalised phrase ("Kubernetes on AWS") makes it not
  // tool-shaped, which leaves it to the prose-word check in isLikelyTool.
  return trimmed.split(/\s+/).every(word => /^[\p{Lu}]/u.test(word));
}

/** A Title Case phrase of plain words, with no digit. "Distributed Systems"
 *  is posting vocabulary, so the skills check warns on it. A product token is
 *  one word, or it carries a digit or a mark (".", "+", "#", "/"). */
function plainTitlePhrase(rawValue) {
  const trimmed = String(rawValue).trim();
  if (/\d/.test(trimmed)) return false;
  const words = trimmed.split(/\s+/);
  if (words.length < 2) return false;
  return words.every(word => /^[\p{L}]+(?:[-'’][\p{L}]+)*$/u.test(word));
}

/**
 * Keep likely technology names while dropping ordinary prose fragments.
 *
 * A fragment that is exactly a `PROSE_FRAGMENTS` word, in any case, is
 * rejected first, before the shape and source checks below.
 *
 * A fragment that does not look tool-shaped (see `looksToolShaped`) is kept
 * anyway when it is already an exact substring of the source files: a real
 * lowercase tool name ("kubernetes", "n8n") a user genuinely used and listed
 * in cv.md must still pass, and rejecting it on casing alone would just trade
 * one false-positive class for another.
 *
 * A fragment whose every word already occurs in the source is dropped: that
 * is the document's own vocabulary reworded, and tailoring rewords "using"
 * sentences by design. A name the source never mentions is unaffected, so
 * "kubernetes" in a CV that never says it stays fail-closed.
 *
 * Anything left is retained by default, preserving that fail-closed behavior
 * for lowercase names. Only exact words observed as prose false positives are
 * rejected here, through `TOOL_PROSE_WORDS`; morphological suffixes are
 * deliberately not used because real products such as Spring, Unity, and
 * Processing share them.
 *
 * Neither length nor punctuation rejects a fragment. A fragment of more than
 * three words, or one holding a character outside letters, digits and
 * "+#./-", used to be dropped here before any check, so "Google Cloud Vertex
 * AI" or "AT&T Cloud" was never compared with the sources and a fabricated
 * one passed the gate. Dropping is the fail-open direction. `toolFragments`
 * now strips the punctuation around a name and reads a long fragment by its
 * names, and what reaches this function goes through the checks above.
 */
function isLikelyTool(value, sourceNormalized) {
  const normalized = normalizeFact(value);
  const words = normalized.split(' ');
  if (!normalized) return false;
  // Before the shape and source checks: the whole fragment is the prose word,
  // so a title-cased "Building" is no more a name than "building" is.
  if (PROSE_FRAGMENTS.has(normalized)) return false;
  if (looksToolShaped(value)) return true;
  if (sourceNormalized != null && sourceContainsFact(sourceNormalized, normalized)) return true;
  // Every word of the fragment already occurs in the source: this is the
  // document's own vocabulary reworded, not a technology the source never
  // mentions. Tailoring rewords "using" sentences by design, so without this
  // the only thing between ordinary prose and a tool claim is
  // TOOL_PROSE_WORDS (#4004).
  if (sourceNormalized != null && words.every(word => sourceContainsFact(sourceNormalized, word))) return false;
  return !words.some(word => TOOL_PROSE_WORDS.has(word));
}

// A word that is a quantity rather than a name: one with no letter ("30",
// "70:20:10"), or a number with a unit of at most two letters ("3x", "12M",
// "99.9ms", "40%").
const QUANTITY_WORD_RE = /^(?:\P{L}*|\d[\d.,]*\p{L}{0,2}%?)$/u;
// What the same test accepts as a measure when a digit-led word may be a name.
// A measure is a number alone, or a number with one suffix letter from k, m, b
// or x in either case: the suffixes the metric patterns read on a number
// ("50k users", "1.5M users", "10x"). Any other letters make the word a name,
// lowercase or not: "3CX", "4d", "3cx", "4me" and "12MB". The suffix cannot
// tell a product from a unit, so "4K" and "3M" read as measures.
const MEASURE_WORD_RE = /^(?:\P{L}*|\d[\d.,]*[kKmMbBxX]?)$/u;
// A word of single letters joined by dots or slashes: "U.S.", "A/B", "I/O".
const ABBREVIATION_WORD_RE = /^\p{L}(?:[./]\p{L})+\.?$/u;

/**
 * The runs of consecutive tool-shaped words in a fragment: "Salesforce" in
 * "Salesforce across three regions". A word with a capital after a lowercase
 * letter counts ("iOS", "macOS"), and so does a dotted name (".NET"). A
 * quantity or an abbreviation names nothing, so it ends a run and is left
 * out: "CAC 30%" checks CAC, and "A/B" checks nothing. A word joined by a
 * slash to a dotted name is two names, so "Node.js/Express" checks both.
 * `skipLoneLetter` drops a run of one letter, which is what a capture that
 * stopped at the dot in "U.S." leaves behind. `digitNames` reads a digit-led
 * word as a name unless it is a measure (`MEASURE_WORD_RE`), where the
 * default also drops any word with one or two letters after its digits.
 */
function toolNameRuns(fragment, { skipLoneLetter = false, digitNames = false } = {}) {
  const quantity = digitNames ? MEASURE_WORD_RE : QUANTITY_WORD_RE;
  const runs = [];
  let run = [];
  const flush = () => {
    if (run.length) runs.push(run.join(' '));
    run = [];
  };
  for (const word of fragment.split(/\s+/)) {
    const parts = word.includes('/') && word.split('/').some(isDottedName) ? word.split('/') : [word];
    parts.forEach((part, index) => {
      if (index > 0) flush();
      const named = looksToolShaped(part) || /\p{Ll}\p{Lu}/u.test(part) || isDottedName(part);
      if (named && !quantity.test(part) && !ABBREVIATION_WORD_RE.test(part)) run.push(part);
      else flush();
    });
  }
  flush();
  return skipLoneLetter ? runs.filter(name => !/^\p{L}$/u.test(name)) : runs;
}

/**
 * A fragment without the punctuation around it: a single quote, which cannot
 * separate names because the same character is the apostrophe in "Moody's",
 * or a footnote mark. A leading "." is kept (".NET"), and so is a trailing
 * "+", "#" or "-" ("C++", "C#", "C--"). The end is trimmed one character at a
 * time, because an end-anchored pattern rescans a run of symbols from every
 * position in it.
 */
function trimToolFragment(raw) {
  const chars = Array.from(raw.replace(/^[^\p{L}\p{N}.]+/u, ''));
  let end = chars.length;
  while (end > 0 && !/[\p{L}\p{N}+#-]/u.test(chars[end - 1])) end--;
  return chars.slice(0, end).join('');
}

/**
 * Split the text a tool trigger introduced into the fragments `isLikelyTool`
 * judges.
 *
 * A list item of up to three words is returned whole. A longer one is a
 * clause ("Salesforce across three regions"), returned as its tool-shaped
 * words (`toolNameRuns`): read whole, it is a claim no source contains, and a
 * truthful CV blocks.
 *
 * A piece that held a boundary's character (`TOOL_BOUNDARY_RE`) used to be
 * dropped unread. The piece just inside a bracket, the piece just after one,
 * and the piece after a colon are now read by their tool-shaped words too. A
 * bracket holds a description as often as a name ("Java (self-hosted)"), and
 * a colon introduces a clause as often as a list, so lowercase words there are
 * not read as tools. The piece after "!", "?" or another sentence end
 * (`TOOL_SENTENCE_END_RE`) begins the next sentence and is still not read. A piece before a boundary is an ordinary item:
 * "Kubernetes" in "Kubernetes (EKS)" or "Kubernetes: cut release time".
 */
function toolFragments(listText) {
  const fragments = [];
  // Text at even indexes; the boundary between two texts at the odd index.
  const parts = listText.split(TOOL_BOUNDARY_RE);
  for (let index = 0; index < parts.length; index += 2) {
    const before = parts[index - 1] ?? '';
    const after = parts[index + 1] ?? '';
    const pieces = parts[index].split(TOOL_LIST_SEPARATOR_RE).map(trimToolFragment);
    pieces.forEach((piece, position) => {
      const first = position === 0;
      const last = position === pieces.length - 1;
      if (!piece || (first && TOOL_SENTENCE_END_RE.test(before))) return;
      // Pushed one at a time: spread into push(), hundreds of thousands of
      // names overflow the call stack.
      if ((first && /[([{)\]}:]/.test(before)) || (last && /[)\]}]/.test(after))) {
        for (const name of toolNameRuns(piece)) fragments.push(name);
      } else if (!DETERMINER_LEAD_RE.test(piece)) {
        if (piece.split(/\s+/).length <= 3) fragments.push(piece);
        else for (const name of toolNameRuns(piece, { skipLoneLetter: true })) fragments.push(name);
      }
    });
  }
  return fragments;
}

function isDottedName(word) {
  if (!DOTTED_NAME_RE.test(word)) return false;
  const parts = word.split('.').filter(Boolean);
  return LETTER_RE.test(parts[0]) && LETTER_RE.test(parts[parts.length - 1]);
}

/**
 * The dotted names among the words before the first connector of a fragment
 * `isLikelyTool` rejected, whatever the fragment's length.
 *
 * The three-word limit drops "Node.js on AWS Lambda" whole, which leaves the
 * name to the pattern that stops at the dot, and that one checks "node". A
 * source that says "Node", or "next quarter" for "Next.js", then backs the
 * claim. A dotted name (see `isDottedName`) names a product or a site, so
 * these are kept without the shape and prose checks the rest of the fragment
 * needs. A word is split at a slash first, so "Node.js/Express" yields
 * "Node.js". The plain name beside it stays unread. Words after the connector
 * stay unread, as in `toolNameBeforeConnector`.
 */
function dottedNamesBeforeConnector(value) {
  if (!value.includes('.')) return [];
  const words = value.trim().split(/\s+/);
  const connector = words.findIndex(word => TOOL_PROSE_CONNECTORS.has(normalizeFact(word)));
  return words.slice(0, connector < 0 ? words.length : connector).flatMap(word => word.split('/')).filter(isDottedName);
}

/**
 * The tool-shaped name a connector hid inside a fragment `isLikelyTool`
 * rejected, or '' when there is none.
 *
 * A prose word rejects its whole fragment, which is right for ordinary
 * English and wrong for a name followed by a connector: in "Kubernetes on AWS"
 * the "on" discarded Kubernetes, so the name the trigger introduced was never
 * checked. When every prose word in the fragment is a connector
 * (`TOOL_PROSE_CONNECTORS`), the words before the first one are that name, and
 * they are kept if `looksToolShaped` accepts them. Any other prose word still
 * rejects the whole fragment, so "Ops on deployment" yields nothing:
 * "deployment" marks it as a sentence about work.
 *
 * Only the name before the connector is kept. What follows one is usually
 * where or when the tool was used ("Looker on Mondays", "GCP at Initech").
 * #4394 kept a place after "in" or "with" as a claim that allow_facts clears.
 * Reading this position the same way would block those words too, so it is
 * left unread.
 *
 * The name must be tool-shaped, so a lowercase head such as "data" in "data
 * on Mondays" stays with `isLikelyTool` and this never widens its default
 * acceptance. Like `isLikelyTool`, it reads at most three words, so a longer
 * fragment such as "Kubernetes on Google Cloud" is still dropped whole.
 */
function toolNameBeforeConnector(value) {
  const trimmed = value.trim();
  if (!TOOL_PHRASE_PATTERN.test(trimmed)) return '';
  const words = trimmed.split(/\s+/).map(word => ({ word, normalized: normalizeFact(word) }));
  const proseWords = words.filter(({ normalized }) => TOOL_PROSE_WORDS.has(normalized));
  if (!proseWords.every(({ normalized }) => TOOL_PROSE_CONNECTORS.has(normalized))) return '';
  const connector = words.findIndex(({ normalized }) => TOOL_PROSE_CONNECTORS.has(normalized));
  if (connector <= 0) return '';
  const name = words.slice(0, connector).map(({ word }) => word).join(' ');
  return looksToolShaped(name) ? name : '';
}

/**
 * The values one tool fragment claims, and whether `isLikelyTool` accepted the
 * fragment whole: the claim is then the whole fragment. When it did not, the
 * claims are the names `dottedNamesBeforeConnector` and, with `useConnector`,
 * `toolNameBeforeConnector` recover from it.
 */
function toolFragmentClaims(fragment, sourceNormalized, useConnector) {
  const value = normalizeFact(fragment);
  if (!value) return { whole: false, values: [] };
  if (isLikelyTool(fragment, sourceNormalized)) return { whole: true, values: [value] };
  const names = dottedNamesBeforeConnector(fragment);
  if (useConnector) names.push(toolNameBeforeConnector(fragment));
  return { whole: false, values: names.filter(Boolean).map(normalizeFact) };
}

/**
 * A name run read out of a phrase, without the ending the phrase gave it: the
 * quotes around it, a possessive and a lowercase hyphenated suffix. Returns ''
 * when nothing is left that names a tool, as for "C-suite".
 *
 * The suffix is found by splitting at hyphens and dropping trailing
 * all-lowercase segments, one pass over the word. An end-anchored pattern
 * would rescan a long run of hyphens from every one of them.
 */
function tidyToolName(name) {
  const parts = name.replace(POSSESSIVE_SUFFIX_RE, '').split('-');
  let end = parts.length;
  while (end > 1 && LOWERCASE_SEGMENT_RE.test(parts[end - 1])) end--;
  if (end === parts.length) return trimToolFragment(parts.join('-'));
  const stem = trimToolFragment(parts.slice(0, end).join('-'));
  return Array.from(stem).length < 2 ? '' : stem;
}

// An employer is also named by where the work happened, with no "worked at":
//
//   "At Globex Corporation, I cut claim-form rendering 92%"
//   "In my current role as a Data Scientist at Globex, I have shipped ..."
//
// The employer pattern in factClaims never read either, so a made-up employer in
// the sentence a cover letter is built around was not compared with cv.md
// (#6371). On 1,162 public letters that record each applicant's jobs, the pattern
// read an employer in 54, and 574 hold this shape, only 24 of them with "At"
// opening a sentence.
//
// A company named this way is often not an employer, because a letter also talks
// about the company it is addressed to, which cv.md never names: "At Stripe, I
// would ...", "the standards expected at Facebook, I have prepared ...". Blocking
// those would stop a truthful letter, so a claim needs two things. The words
// before the name state a job, or the name opens the clause. The verb after it
// reports work, so intent ("I would", "I am eager", "I hope") claims nothing, and
// neither does a clause that talks to the company ("I learned how your team ships").
// A sentence that misses either stays unread, as all of these were before.
// A dot only inside a word ("Booking.com"): "at Amazon. I have ..." ends a sentence.
const AT_NAME_CHAR = "[\\p{L}\\p{N}_&'\\u2019-]";
const AT_NAME_WORD = `\\p{Lu}${AT_NAME_CHAR}*(?:\\.${AT_NAME_CHAR}+)*`;
const AT_NAME = `${AT_NAME_WORD}(?: (?:of |& )?${AT_NAME_WORD}){0,4}`;
// "never" is not an adverb here and "did" is not a verb below, because each can deny
// the job: "At Stripe, I have never worked there", "At Stripe, I did not work there".
const WORK_ADVERBS = '(?:[a-z]+ly |also |then |further |first |later |once |often |since |still |even |not only )*';
// Verbs a letter uses about a company it has only read about, and past intent. The
// -eed words are here because the pattern below is reading "-ed" as the past tense.
const NOT_WORK_VERBS = 'need|feed|proceed|succeed|exceed|speed|embed|shed|noticed|admired|appreciated|watched|visited|interviewed|attended|followed|wanted|hoped|wished';
const PAST_VERB = `(?!(?:${NOT_WORK_VERBS})\\b)[a-z-]+ed`;
// "was", "been" and "had" report nothing alone ("I was impressed by ...", "I have
// been following ..."), so the words after them have to.
const WORK_STATES = `(?:been|was|were) ${WORK_ADVERBS}(?:responsible|part|involved|instrumental|fortunate|privileged|entrusted|trained|tasked|promoted|hired|able|for|working|leading|managing|building|developing)|had the (?:distinct )?(?:privilege|pleasure|honou?r|opportunity)`;
const WORK_VERBS = `(?:${PAST_VERB}|${WORK_STATES}|led|built|ran|run|grew|grown|wrote|written|made|won|drove|driven|took|taken|set|cut|taught|spent|oversaw|overseen|began|begun|became|become|kept|held|got|gotten|brought|sold|done|gave|given|manage|lead|oversee|own|handle|serve|work|design|build|develop|maintain|supervise|head|direct|spearhead)`;
// "your" in the verb's own clause talks to the company. Past a comma it usually
// doesn't: "I honed my skills, which I would bring to your team" still states a job.
const NOT_ADDRESSED = '(?![^,;:.!?\\n]{0,200}\\byour?\\b)';
// "At Globex, where I currently excel ..." states a job whatever the verb. Without
// "where", the verb has to report work: "At Stripe, I currently see an opening".
const AT_EMPLOYER_RE = new RegExp(`\\b[Aa]t (?:The )?(${AT_NAME}(?: and ${AT_NAME})?)(?:\\.?, | (?=(?:I|we)\\b))(?:where I currently|(?:where )?(?:I|we)(?:(?:['\u2019]ve| have)? ${WORK_ADVERBS}${WORK_VERBS}|['\u2019]d ${WORK_ADVERBS}${PAST_VERB}))\\b${NOT_ADDRESSED}`, 'gu');
// The name opens the sentence, a list item, or a clause joined to the last one.
const AT_OPENS_CLAUSE_RE = /(?:^|[;:]\s*|\b(?:and|but|then|later|while|whilst|previously|recently|currently),?\s*)[\s•‣◦⁃∙*+-]*$/iu;
// Words that turn "as a ..." or "I am a ..." into something other than a job.
const NOT_A_JOB = "(?:(?!\\b(?:candidate|applicant|user|customer|admirer|fan|follower|reader|visitor|believer|result|fit|interest|who|for|your)\\b)[^.;!?])*";
const AT_JOB_LEAD_RE = new RegExp([
  // The words between "my" and the job noun describe it ("my most recent role"). A
  // function word means they lead somewhere else ("my interest in the role").
  `\\b[Mm]y (?:(?!(?:in|for|of|the|to|at|with|on|an?) )[\\w-]+ ){0,3}?(?:roles?|positions?|job|tenures?|time|stint|years|experience|career)(?: as [^.;!?]*)?$`,
  `(?<!such |well )\\b[Aa]s (?:(?:an?|the) |(?!I\\b)\\p{Lu})${NOT_A_JOB}$`,
  `\\bI(?:['\u2019]m| am)(?: currently| presently| now)? (?:(?:an?|the) |employed\\b)${NOT_A_JOB}$`,
  `\\bI (?:currently |presently |have )?(?:serve|served|hold|held|work|worked)\\b${NOT_A_JOB}$`,
  '\\b(?:roles|tenures?|years|months)$',
].join('|'), 'u');

/** Employers named by "at <Name>, I ..." where the sentence states a job there. */
function atEmployerClaims(text) {
  const clean = stripMarkup(text, { keepLineBreaks: true });
  const claims = [];
  for (const match of clean.matchAll(AT_EMPLOYER_RE)) {
    // A letter's job statement fits well inside this, and the cap keeps a page
    // with no sentence break from being rescanned for every match.
    const before = clean.slice(Math.max(0, match.index - 200), match.index);
    const lead = before.slice(Math.max(before.lastIndexOf('. '), before.lastIndexOf('! '), before.lastIndexOf('? '), before.lastIndexOf('\n')) + 1).trim();
    if (!AT_OPENS_CLAUSE_RE.test(lead) && !AT_JOB_LEAD_RE.test(lead)) continue;
    // Without its "'s", so "Macy’s" here matches a cv.md that says "Macy's".
    for (const name of match[1].split(' and ')) claims.push({ kind: 'employer', value: normalizeFact(name.replace(POSSESSIVE_SUFFIX_RE, '')) });
  }
  return claims;
}

/**
 * Extract explicitly asserted employer, title, and tool claims from text.
 *
 * `sourceNormalized` (from `normalizeFact(stripMarkup(sourceText))`, as
 * `verifyFacts` already builds it) is optional and used only to let a
 * lowercase-but-genuine tool fragment through `isLikelyTool` when it is
 * already backed by a source file — see that function's doc comment. Callers
 * that omit it (existing direct callers, tests) get the same conservative
 * shape-only behaviour as before: a tool-shaped fragment is extracted, an
 * ordinary lowercase one is not.
 */
// A tool list in a Chinese sentence: "使用 Go、Kafka 和 Elasticsearch 搭建消息管道",
// "基于 Spring Boot 开发", "技术栈：React、Node.js". The trigger is the Chinese
// for "using" / "built on" / "tech stack:", and the list is the run of names
// in Latin script right after it, joined by 、 , / 和 与 及 以及. It ends at the
// first Chinese word that is not one of those joiners, so the rest of the
// sentence is never read as a name. A tool with a Chinese name (飞书, 钉钉) is
// not read: without word boundaries a name cannot be told from the prose
// around it.
const HAN_RE = /\p{Script=Han}/u;
const ZH_TOOL_TRIGGER_RE = /(?:使用|基于|基於|采用|採用|技术栈\s*[:：]|技術棧\s*[:：])\s*/gu;
const ZH_TOOL_NAME = String.raw`[A-Za-z.][A-Za-z0-9+#./-]*(?: [A-Za-z0-9][A-Za-z0-9+#./-]*){0,3}`;
const ZH_TOOL_ITEM_RE = new RegExp(String.raw`^\s*(${ZH_TOOL_NAME})\s*(?:等)?\s*(?:(?:、|,|，|/|以及|和|与|與|及)\s*(?=[A-Za-z.]))?`, 'u');

// Chinese puts a name flush against the words around it ("使用Go和Kafka搭建"),
// and a Han character is a letter, so the word-boundary lookup every other fact
// uses (`sourceSpellsFact`) does not find "go" there. For a name read from a
// Chinese list, a Han character beside it is a boundary too.
function sourceNamesZhTool(sourceNormalized, name) {
  if (sourceContainsFact(sourceNormalized, name)) return true;
  // The lookup's own limit: past it the pattern can be too large to compile.
  if (name.length > MAX_SOURCE_LOOKUP_LENGTH) return false;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
  return new RegExp(`(?:^|[^\\p{L}\\p{N}+#/-]|(?<=\\p{Script=Han}))${escaped}(?=$|[^\\p{L}\\p{N}+#/-]|\\p{Script=Han})`, 'iu').test(sourceNormalized);
}

/**
 * Tool names in Chinese tool lists that the sources do not name.
 *
 * @param {string} clean - text with markup already stripped
 * @param {string|null} sourceNormalized - the source lookup text; null reads every name
 * @returns {string[]}
 */
function zhToolClaims(clean, sourceNormalized = null) {
  if (!HAN_RE.test(clean)) return [];
  const names = [];
  for (const trigger of clean.matchAll(ZH_TOOL_TRIGGER_RE)) {
    let rest = clean.slice(trigger.index + trigger[0].length, trigger.index + trigger[0].length + MAX_SOURCE_LOOKUP_LENGTH);
    for (let item = ZH_TOOL_ITEM_RE.exec(rest); item; item = ZH_TOOL_ITEM_RE.exec(rest)) {
      const name = normalizeFact(item[1].replace(/[./-]+$/, ''));
      if (name && LETTER_RE.test(name) && !(sourceNormalized != null && sourceNamesZhTool(sourceNormalized, name))) names.push(name);
      rest = rest.slice(item[0].length);
    }
  }
  return names;
}

// A prize named in a sentence. Requires a capitalised name ("Nobel Prize",
// "Example Industry Award") so a lowercase "award" in ordinary prose is not a claim.
const PROSE_AWARD_RE = /\b((?:[Nn]obel|[Pp]ulitzer)\s+[Pp]rize|(?:[\p{Lu}][\p{L}\p{N}&.'’-]*\s+){1,6}(?:Prize|Award|Medal|Fellowship))\b/gu;
const AWARD_SENTENCE_VERB_RE = /^(?:won|received|awarded|earned|named|granted|given)\s+/i;

function awardClaimValue(raw) {
  const stripped = String(raw).replace(AWARD_SENTENCE_VERB_RE, '');
  if (stripped !== raw && /(?:prize|award|medal|fellowship)\s*$/i.test(stripped)) return normalizeFact(stripped);
  return normalizeFact(raw);
}

// The issuer and the year of a certification or an award sit in spans beside
// its title. Flattened to spaces, "Data Science Using Python" ran on into
// "Example Institute" and claimed a tool that neither field names.
const CREDENTIAL_TITLE = '(?:cert|award)-title';
const CREDENTIAL_DETAIL = '(?:cert|award)-(?:org|year)';

/**
 * End the sentence after a title that one of those fields follows directly, as
 * a block boundary does. Anywhere else the field is left alone: a break in
 * front of "Built with <span class="cert-org">" would hide what follows it.
 */
function separateCredentialTitles(text) {
  const raw = String(text);
  const detail = new RegExp(String.raw`\s*${classedElementRe(CREDENTIAL_DETAIL).source}`, 'iy');
  let result = '';
  let lastIndex = 0;
  for (const { elementEnd } of findBalancedElements(raw, classedElementRe(CREDENTIAL_TITLE))) {
    detail.lastIndex = elementEnd;
    if (!detail.test(raw)) continue;
    result += `${raw.slice(lastIndex, elementEnd)}. `;
    lastIndex = elementEnd;
  }
  return result + raw.slice(lastIndex);
}

export function factClaims(text, sourceNormalized = null) {
  const clean = stripMarkup(separateCredentialTitles(text));
  const claims = [];
  const patterns = [
    // The TRIGGER is case-insensitive, the CAPTURE is not. Both patterns used
    // to be plain /g, so only a lowercase trigger matched — and a CV is
    // written in capitalised bullets, so the phrasings that actually occur
    // were invisible:
    //
    //   "- Worked at Initech as a Principal Engineer"  ->  no claim, gate passed
    //   "he worked at Initech as a Principal Engineer" ->  employer + title
    //
    // A fabricated employer or title therefore shipped unflagged in the
    // spelling CVs use, which is the half of this gate that enforces
    // AGENTS.md's "authorship claims are non-negotiable".
    //
    // The `i` flag is NOT applied to the whole regex on purpose: the capture
    // leans on `[A-Z]` to tell a proper noun from ordinary prose, and making
    // that case-insensitive would read "worked at the office as a manager" as
    // an employer claim. Only the trigger words carry an explicit case class.
    ['employer', /\b(?:[Ww]orked [Aa]t|[Jj]oined|[Ee]mployer\s*:\s*|[Cc]ompany\s*:\s*)\s*([A-Z][\w&.'-]*(?:\s+[A-Z][\w&.'-]*){0,4})/g],
    // A title may carry a lowercase connector: stopping at it truncated "Head
    // of Data" to "head", which made it indistinguishable from "Head of
    // Engineering" — so an inflated title compared equal to the real one and
    // passed the gate (CodeRabbit review). The connector list is closed and
    // each one must be followed by another Capitalised word, so the capture
    // cannot wander into ordinary prose.
    //
    // #3907 — the first captured token used `[A-Z][\w/-]*`, whose `*` allows
    // a bare single capital letter to satisfy it. Ordinary prose like "...to
    // this role: I do not have..." then read the pronoun "I" as a one-letter
    // job title. The fix requires at least one more character after the
    // leading capital (`+` instead of `*`), which a real title always has —
    // even a 2-letter acronym like "VP" or "PM" still matches — while a bare
    // "I" or "A" no longer can. Only the FIRST token of each alternative is
    // tightened; the subsequent tokens in the `{0,4}` repetition keep `*`
    // because a later short word in a real multi-word title (e.g. the "AI"
    // in "Head of AI") must still be allowed.
    ['title', /\b(?:[Ss]erved [Aa]s|[Ww]orked [Aa]s|[Tt]itle\s*:\s*|[Rr]ole\s*:\s*)\s*(?:an?\s+|the\s+)?([A-Z][\w/-]+(?:\s+(?:of|for|and|the)\s+[A-Z][\w/-]*|\s+[A-Z][\w/-]*){0,4})|\b(?:[Ww]orked [Aa]t|[Jj]oined)\s+[A-Z][\w&.'-]*(?:\s+[A-Z][\w&.'-]*){0,4}\s+[Aa]s\s+(?:an?\s+|the\s+)?([A-Z][\w/-]+(?:\s+(?:of|for|and|the)\s+[A-Z][\w/-]*|\s+[A-Z][\w/-]*){0,4})/g],
    ['tool', /\b(?:using|built with|worked with|technologies?\s*:\s*|tech stack\s*:\s*)([^.;\n]+?)(?=\s+\bfor\b|[.;\n]|$)/gi],
    // The same capture, except that a dot ends it only where no letter or
    // digit follows. The pattern above stops inside "Node.js", "ASP.NET" and
    // ".NET", so nothing after the dot was read: "using Node.js and Kafka"
    // never checked Kafka. A sentence missing the space after its period
    // ("Tableau.Grew pipeline") reads as one name here and blocks, which is
    // the fail-closed side of that ambiguity. It stays as it is beside this one rather than being
    // replaced, because reading through the dot can lengthen a fragment past
    // the three words `isLikelyTool` accepts ("Node.js's event loop on AWS
    // Lambda"), and then the name the shorter capture did check would go
    // unchecked. `dottedNamesBeforeConnector` recovers a dotted name from such
    // a fragment only when it stands as a word of its own, or is joined to
    // another by a slash.
    ['tool', /\b(?:using|built with|worked with|technologies?\s*:\s*|tech stack\s*:\s*)((?:[^.;\n]|\.(?=[\p{L}\p{N}]))+?)(?=\s+\bfor\b|\.(?![\p{L}\p{N}])|[;\n]|$)/giu],
  ];
  for (const [kind, pattern] of patterns) {
    for (const match of clean.matchAll(pattern)) {
      const rawText = kind === 'tool' ? match[1].trim() : '';
      // "Technologies:" and "tech stack:" declare a list whatever follows them.
      // The prose triggers do not: a determiner straight after "using" or
      // "worked with" means the trigger is ordinary English, so the whole clause
      // is prose and "worked with the team in London" must not yield London.
      const declaredList = kind === 'tool' && DECLARED_TOOL_TRIGGER_RE.test(match[0]);
      const rawValues = kind === 'tool'
        // A determiner LATER in a list taints only its own fragment, so filter
        // after the split and keep its siblings, including a name the gate has
        // to block (#4004).
        ? ((!declaredList && DETERMINER_LEAD_RE.test(rawText)) ? [] : toolFragments(rawText))
        : [match[1] || match[2]];
      const connectorRule = kind === 'tool' && !WORKED_WITH_RE.test(match[0]);
      for (const raw of rawValues) {
        // A later item can open with its own "using": "using React, using
        // Kubernetes". Read it after that trigger, the way the first item is
        // read, instead of dropping the item as prose for holding "using". A
        // determiner after it marks prose as it does after the first trigger,
        // so that item is read whole, as it always was.
        const afterTrigger = kind === 'tool' ? raw.replace(INNER_TOOL_TRIGGER_RE, '') : raw;
        const innerTrigger = afterTrigger !== raw && !DETERMINER_LEAD_RE.test(afterTrigger.trim());
        const fragment = innerTrigger ? afterTrigger : raw;
        if (kind !== 'tool') {
          const value = normalizeFact(fragment);
          if (value) claims.push({ kind, value });
          continue;
        }
        // A leading "a" or "an" changes nothing about whether the fragment is
        // a tool claim. It is stripped and the rest goes through the decision a
        // fragment with no article gets. Only when that decision claims the
        // whole fragment does the article matter: the names in it are claimed
        // instead, each alone, so "a Kubernetes cluster" checks "kubernetes"
        // where the source says "Kubernetes". The names are the ones
        // `toolNameRuns` reads: capitalised words, words with an inner
        // capital, words with a digit that are not a measure ("3CX", "n8n"),
        // and dotted names such as "node.js". A fragment with none of them ("a
        // small team", "a 2024 roadmap") then claims nothing, and neither does
        // a word that is only ever prose (`PROSE_FRAGMENTS`).
        const trimmed = fragment.trim();
        const article = ARTICLE_LEAD_RE.exec(trimmed);
        const subject = article ? trimToolFragment(trimmed.slice(article[0].length)) : fragment;
        const decision = toolFragmentClaims(subject, sourceNormalized, connectorRule || innerTrigger);
        // One letter left from a capture that stopped at the dot of an
        // abbreviation ("a U.S. agency" reaches here as "a U") names nothing.
        const values = article && decision.whole
          ? (/^\p{L}$/u.test(subject) ? [] : toolNameRuns(subject, { digitNames: true })
            .map(tidyToolName).filter(Boolean).map(normalizeFact).filter(name => !PROSE_FRAGMENTS.has(name)))
          : decision.values;
        for (const value of values) claims.push({ kind, value });
      }
    }
  }
  for (const value of zhToolClaims(clean, sourceNormalized)) claims.push({ kind: 'tool', value });
  // Pushed one at a time, like the tool names: spread into push(), a page of
  // 150,000 statements overflows the call stack.
  for (const claim of atEmployerClaims(text)) claims.push(claim);
  // A prize in a sentence is the same claim as an award-title field. The
  // pattern keeps a lowercase "award" in ordinary prose, and reads a name
  // such as "Nobel Prize" or "Example Industry Award".
  for (const match of clean.matchAll(PROSE_AWARD_RE)) {
    const value = awardClaimValue(match[1]);
    if (value) claims.push({ kind: 'award', value });
  }
  // Report each claim once. Both tool patterns read most names, so without
  // this every tool would be listed twice. Repeated employer and title claims
  // collapse too, as they already did in verifyFacts.
  const seen = new Set();
  return claims.filter(({ kind, value }) => !seen.has(`${kind}\n${value}`) && seen.add(`${kind}\n${value}`));
}

// The fields the CV builders emit as structure rather than prose (#5348).
// factClaims() reads an employer only after a prose trigger ("worked at",
// "joined", "Company:"), and a built CV never phrases its employer that way: it
// is a `job-company` span. So a payload that swapped the employer, the degree
// or a certification rendered and passed the gate, which is the fabrication
// AGENTS.md treats as most serious.
//
// Employer, education, certification and award fields BLOCK when no source contains
// them. The job title only WARNS: cv-title-check.mjs is deliberately warn-only
// about titles, because reframing one is sometimes the candidate's call, and a
// second check that blocked on the same field would overrule that choice.
// A skills line is not one claim. skillToolClaims reads each token. A single
// capitalised name, or a token with a digit or a product mark, blocks when no
// source contains it. A Title Case phrase of more than one plain word
// ("Distributed Systems") warns: it is posting vocabulary, so generation
// continues. Lowercase wording stays unchecked.
//
// Templates with section partials (#2183) may use other class names, and a
// markdown CV has no markup to read, so neither is covered.
const STRUCTURED_HTML_FIELDS = [
  ['job-company', 'employer', true],
  ['edu-title', 'education', true],
  ['edu-org', 'education', true],
  ['cert-title', 'certification', true],
  // Standards/authorship credits are rendered in awards too (#1411).
  ['award-title', 'award', true],
  ['job-role', 'title', false],
];
// One level of nested braces, enough for `\textbf{...}` inside an argument.
const LATEX_ARG = String.raw`\s*\{((?:[^{}]|\{[^{}]*\})*)\}`;
// build-cv-latex.mjs writes `\resumeSubheading{organization}{…}{title or degree}{…}`
// for both experience and education, so the first argument is an employer or
// an institution and the third a role or a degree. The first blocks; the third
// is read as a title and warns, for the reason given above.
const LATEX_SUBHEADING_RE = new RegExp(String.raw`\\resumeSubheading${LATEX_ARG}${LATEX_ARG}${LATEX_ARG}${LATEX_ARG}`, 'g');

/**
 * Find balanced (span|div) elements matching an open-tag regex.
 * Yields { tag, openStart, contentStart, contentEnd, elementEnd }.
 */
function findBalancedElements(raw, openRe) {
  const elements = [];
  let openMatch;
  while ((openMatch = openRe.exec(raw)) !== null) {
    const tag = openMatch[1];
    const openStart = openMatch.index;
    const contentStart = openRe.lastIndex;
    if (openMatch[0].endsWith('/>')) {
      elements.push({ tag, openStart, contentStart, contentEnd: contentStart, elementEnd: contentStart });
      continue;
    }
    const tagRe = new RegExp(String.raw`</?${tag}\b[^>]*>`, 'gi');
    tagRe.lastIndex = contentStart;
    let depth = 1;
    let tagMatch;
    let contentEnd = -1;
    let elementEnd = -1;
    while ((tagMatch = tagRe.exec(raw)) !== null) {
      if (tagMatch[0].startsWith('</')) {
        depth--;
        if (depth === 0) {
          contentEnd = tagMatch.index;
          elementEnd = tagRe.lastIndex;
          openRe.lastIndex = elementEnd;
          break;
        }
      } else if (!tagMatch[0].endsWith('/>')) {
        depth++;
      }
    }
    if (elementEnd !== -1) {
      elements.push({ tag, openStart, contentStart, contentEnd, elementEnd });
    }
  }
  return elements;
}

/**
 * Remove balanced elements matching openRe, replacing each with a space.
 */
function removeBalancedElements(raw, openRe) {
  const elements = findBalancedElements(raw, openRe);
  if (elements.length === 0) return raw;
  let result = '';
  let lastIndex = 0;
  for (const el of elements) {
    result += raw.slice(lastIndex, el.openStart) + ' ';
    lastIndex = el.elementEnd;
  }
  result += raw.slice(lastIndex);
  return result;
}

/**
 * Extract inner contents of structured HTML elements matching class `cls`,
 * accounting for potential nested tags of the same type (e.g. nowrap spans inside
 * a span field like job-company, or nested divs inside edu-title).
 */
// The class carries the meaning; the element does not. A template is free to
// render `job-company` or `edu-org` as a <td>, an <li>, a <p> or a <strong>, and
// to quote the class with either character. One list, used by every reader and
// every strip in this file: a second list is how the field was read in one layout
// and missed in another, and how a nested `edu-org` ended up read twice.
const FIELD_ELEMENT_TAGS = 'span|div|td|th|li|p|dd|dt|section|strong|em';

/**
 * A regex matching an opening tag that carries `cls` in its class attribute.
 * Group 1 is the tag name, which `removeBalancedElements` and
 * `findBalancedElements` both rely on.
 *
 * @param {string} cls - Class name, matched on word boundaries so a class that
 *   merely contains it (`not-job-companyish`) is not a match.
 * @returns {RegExp}
 */
function classedElementRe(cls) {
  return new RegExp(
    // `class=` has to be the attribute itself, so a whitespace or a quote precedes
    // it. `\bclass=` also matched `data-class=`, which turned any element carrying
    // that data attribute into a structured field.
    String.raw`<(${FIELD_ELEMENT_TAGS})\b[^>]*[\s"']class=(?:"[^"]*(?<![\w-])${cls}(?![\w-])[^"]*"|'[^']*(?<![\w-])${cls}(?![\w-])[^']*')[^>]*>`,
    'gi',
  );
}

function extractStructuredFieldInners(raw, cls) {
  const openRe = classedElementRe(cls);
  return findBalancedElements(raw, openRe).map(el => raw.slice(el.contentStart, el.contentEnd));
}

/**
 * Employer, education, certification, award and title claims a CV builder emitted as
 * structured fields.
 *
 * @param {string} text - generated HTML or LaTeX
 * @returns {{kind: string, value: string, line: string, blocking: boolean}[]}
 */
export function structuredFieldClaims(text) {
  const raw = latexBody(text ?? '');
  const claims = [];
  const add = (kind, inner, blocking) => {
    const line = stripMarkup(inner);
    const value = normalizeFact(line);
    if (value) claims.push({ kind, value, line, blocking });
  };
  for (const [cls, kind, blocking] of STRUCTURED_HTML_FIELDS) {
    for (const inner of extractStructuredFieldInners(raw, cls)) {
      // edu-title encloses its edu-org span or div, which is read on its own.
      // Remove the full nested classed element (accounting for inner formatting
      // spans); unclassed formatting spans like nowrap wrappers must be kept.
      const withoutEduOrg = removeBalancedElements(inner, classedElementRe('edu-org'));
      const cleaned = removeBalancedElements(
        withoutEduOrg,
        /<span\b[^>]*\bclass="[^"]*"[^>]*>/gi,
      );
      add(kind, cleaned, blocking);
    }
  }
  for (const match of raw.matchAll(LATEX_SUBHEADING_RE)) {
    add('organization', match[1], true);
    add('title', match[3], false);
  }
  const seen = new Set();
  return claims.filter(({ kind, value }) => !seen.has(`${kind}\n${value}`) && seen.add(`${kind}\n${value}`));
}

/**
 * Tool-shaped tokens on a skills line or a competency tag.
 *
 * The whole line is not a claim: "status notes, agendas, Kubernetes" may
 * reword the first items and still invent the last. "and" and "or" split a
 * token the way a comma does. A single capitalised name, or a token with a
 * digit or a product mark, blocks when no source contains it. A Title Case
 * phrase of more than one plain word warns instead. Lowercase items are left
 * alone. A LaTeX skills row is read the same way as an HTML skill item.
 *
 * @param {string} text generated HTML or LaTeX
 * @returns {{kind: string, value: string, blocking: boolean}[]}
 */
const LATEX_SKILL_ROW_RE = /^\s*(?:\\textbf\{(?:[^{}]|\{[^{}]*\})*\}\{: \})?\{((?:[^{}]|\{[^{}]*\})*)\}\s*\\\\/gm;

function skillTokens(text) {
  const tokens = [];
  for (const piece of String(text).split(/[,;|•·]/)) {
    for (const part of piece.split(/\s+\b(?:and|or)\b\s+/i)) {
      const trimmed = withoutUnopenedClosers(part.replace(/^(?:and|or)\b\s+/i, '').trim());
      if (trimmed) tokens.push(trimmed);
    }
  }
  return tokens;
}

const BRACKET_OPENERS = { ')': '(', ']': '[', '}': '{' };

// The comma split leaves a group's closing bracket on its last item:
// "Cloud (AWS, Azure)" gives "Azure)", a claim no source contains. Drop a
// closer the token never opened; "Kubernetes (EKS)" keeps its own.
function withoutUnopenedClosers(token) {
  let text = token;
  for (let close = text.at(-1); close in BRACKET_OPENERS; close = text.at(-1)) {
    if (text.split(close).length <= text.split(BRACKET_OPENERS[close]).length) break;
    text = text.slice(0, -1).trimEnd();
  }
  return text;
}

function plainLatexSkillText(value) {
  let text = String(value);
  const wrap = /\\(?:textit|textbf|emph|texttt|textsc)\{([^{}]*)\}/g;
  for (let pass = 0; pass < 4; pass++) {
    const next = text.replace(wrap, '$1');
    if (next === text) break;
    text = next;
  }
  return text.replace(/\\([&%$#_{}])/g, '$1');
}

function pushSkillTokens(claims, seen, text) {
  for (const trimmed of skillTokens(text)) {
    if (!looksToolShaped(trimmed)) continue;
    const value = normalizeFact(trimmed);
    if (!value || seen.has(value)) continue;
    seen.add(value);
    // Classify the normalized claim. A trailing period is not part of the
    // name ("Distributed Systems."), and the raw token would block on it.
    claims.push({ kind: 'tool', value, blocking: !plainTitlePhrase(value) });
  }
}

export function skillToolClaims(text) {
  const raw = latexBody(text ?? '');
  const claims = [];
  const seen = new Set();
  for (const cls of ['skill-item', 'competency-tag']) {
    for (const inner of extractStructuredFieldInners(raw, cls)) {
      const withoutCategory = removeBalancedElements(inner, classedElementRe('skill-category'));
      pushSkillTokens(claims, seen, stripMarkup(withoutCategory));
    }
  }
  for (const match of raw.matchAll(LATEX_SKILL_ROW_RE)) {
    pushSkillTokens(claims, seen, plainLatexSkillText(match[1]));
  }
  return claims;
}

// Association checks compare bounded records, never the joined source bag.
// Unsupported source conventions warn; explicit contradictions in recognized
// records block. Titles and lexical metric context remain advisory.
function sourceExperience(text) {
  return findExperienceSections(text).flatMap(lines => {
    const starts = lines.flatMap((line, i) => headingText(line, 3) === null ? [] : [i]);
    return starts.flatMap((start, i) => {
      const block = lines.slice(start, starts[i + 1] ?? lines.length);
      // A linked employer (`### [Acme](https://acme.example) — Remote`) is
      // matched by its link text, as parseCompanyHeading() reads it.
      const company = headingTextWithoutLinks(block[0], 3).split(/\s+[-–—]+\s+/)[0];
      const body = block.slice(1).filter(line => line.trim());
      // Keep the first record even for an incomplete employer header. Later
      // bold headings only start a new role when followed by employment dates.
      const roleStarts = [0];
      for (let line = 1; line + 1 < body.length; line++) {
        const title = boldLineText(body[line]);
        if (title && !dateEndpoints(title) && dateEndpoints(toPlainText(body[line + 1]))) {
          roleStarts.push(line);
        }
      }
      return roleStarts.map((from, index) => {
        const lines = body.slice(from, roleStarts[index + 1]);
        const title = boldLineText(lines[0]) || '';
        return { company, title, dates: title ? toPlainText(lines[1]) : '', body: lines.join('\n') };
      });
    });
  });
}

function sourceEducation(text) {
  const entries = [];
  let complete = true;
  let inEducation = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = normalizePandocLine(raw);
    const heading = headingText(line, 2);
    // A trailing colon ("## Education:") is punctuation, not part of the
    // name, as isExperienceHeading() reads the Experience heading.
    if (heading !== null) { inEducation = aliasSectionKey(heading.trim().replace(/[:\uFF1A]$/, '').trimEnd()) === 'education'; continue; }
    if (!inEducation || !line.trim() || /^\s*[-*_]{3,}\s*$/.test(line)) continue;
    // The flat convention used in examples/cv-example.md. A multiline or
    // table convention needs its own parser; don't infer a tuple from prose.
    const match = toPlainText(line).replace(/^\s*[-*+]\s+/, '').match(/^([^,]+),\s*(.+?)(?:\s*\(((?:19|20)\d{2})\))?\s*$/);
    // Extra comma-separated detail may be a location, GPA or part of the
    // school name. It is not evidence of a different degree-school pair.
    if (match && !match[2].includes(',')) entries.push({ title: match[1].trim(), org: match[2].trim(), year: match[3] || '' });
    else complete = false;
  }
  return { entries, complete };
}

const DATE_MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
// "2021年3月 - 至今", "2021年3月至2023年6月", "2021年至今": the Chinese spelling of
// "Mar 2021 - Present". Rewritten as "3/2021 - 至今" so the reader below takes it.
// Only a string with a 年 date or a Chinese "present" is touched.
const ZH_DATE_RE = /(?:19|20)\d{2}\s*年|至今|迄今|现在|現在|目前/;
const ZH_PRESENT_RE = /^(?:至今|迄今|现在|現在|目前)$/;
function spellZhDates(value) {
  if (!ZH_DATE_RE.test(value)) return value;
  return value
    .replace(/((?:19|20)\d{2})\s*年\s*(\d{1,2})\s*月份?/g, '$2/$1')
    .replace(/((?:19|20)\d{2})\s*年/g, '$1')
    .replace(/(?<=\d)\s*(?:至|到|~|～)\s*(?=\d)/g, ' - ')
    // "2021年3月至今", "2021年3月到现在", "2021年3月至目前"
    .replace(/(?<=\d)\s*(?:至|到|~|～)?\s*(?=(?:至今|迄今|现在|現在|目前)$)/, ' - ');
}

// French spellings of the same dates ("mars 2021 - aujourd'hui", "Avril 2021 –
// Présent"), rewritten the way the reader below takes them. Without this, every
// French CV whose job period is written in French landed in the "could not be
// compared" gap, which is a warning on a document nothing was wrong with.
// A word rewrite before dateEndpoints reads the value, the shape spellZhDates
// above takes. It is not a DRIFT_FR-style profile: DRIFT_LANGUAGES and the
// SCOPE_PROFILES feed the drift and scope checks on bullet text, not this
// reader, and those run on the words as written.
const FR_MONTHS = new Map(Object.entries({
  janvier: 'jan', fevrier: 'feb', mars: 'mar', avril: 'apr', mai: 'may', juin: 'jun',
  juillet: 'jul', aout: 'aug', septembre: 'sep', octobre: 'oct', novembre: 'nov', decembre: 'dec',
}));
// "aujourd'hui", "présent", "en cours": the open end of a range, as "present".
const FR_PRESENT_WORDS = new Set(['present', 'presente', 'actuel', 'actuelle', 'maintenant']);
function spellFrDates(value) {
  return String(value)
    .replace(/\baujourd\s*['\u2019]?\s*hui\b|\ben\s+cours\b/giu, 'present')
    .replace(/\p{L}+/gu, word => FR_MONTHS.get(frFold(word))
      ?? (FR_PRESENT_WORDS.has(frFold(word)) ? 'present' : word));
}

function dateEndpoints(value) {
  const clean = spellFrDates(spellZhDates(normalizeFact(stripMarkup(value))))
    .replace(/\s*--\s*/g, ' - ')
    .replace(/^(\d{4}-\d{2})\s*\/\s*(\d{4}-\d{2})$/, '$1 - $2')
    // In 01/2021-10/2023, the 10 starts the second date. Keep the range separator.
    .replace(/\b((?:19|20)\d{2})-(\d{2})\b(?![/.]\d{4}\b)/g, '$2/$1');
  const parts = clean.split(/\s*[-–—]+\s*|\s+to\s+/);
  if (parts.length > 2) return null;
  const dates = parts.map(part => {
    if (/^(?:present|current|now)$/.test(part) || ZH_PRESENT_RE.test(part)) return { year: 'present', month: '' };
    const m = part.trim().match(/^(?:(\d{1,2})[/.]|([a-z]+)\s+)?((?:19|20)\d{2})$/);
    if (!m) return null;
    const month = m[1] ? Number(m[1]) : m[2] ? DATE_MONTHS.indexOf(m[2].slice(0, 3)) + 1 : '';
    return month === 0 || month > 12 ? null : { year: m[3], month };
  });
  return dates.every(Boolean) ? dates : null;
}

// null means the source does not expose enough date precision to compare.
function datesSupported(target, source) {
  const a = dateEndpoints(target), b = dateEndpoints(source);
  if (!a || !b || a.length !== b.length) return null;
  if (a.some((date, i) => date.year !== b[i].year)) return false;
  if (a.some((date, i) => date.month && !b[i].month)) return null;
  return a.every((date, i) => !date.month || date.month === b[i].month);
}

/** Source-bound contradictions and explicit coverage gaps in default HTML CV records. */
export function structuredAssociationClaims(targetText, sourceTexts, config = {}) {
  const blocked = [], advisory = [], gaps = new Set();
  const norm = value => normalizeFact(stripMarkup(value));
  const field = (html, cls) => extractStructuredFieldInners(html, cls).map(inner => stripMarkup(inner)).join(' ').trim();
  const blocks = cls => extractStructuredFieldInners(String(targetText), cls);
  const experience = sourceTexts.flatMap(sourceExperience);
  const educationSources = sourceTexts.map(sourceEducation);
  const education = educationSources.flatMap(source => source.entries);
  const educationComplete = educationSources.every(source => source.complete);
  const add = (list, kind, value) => list.push({ kind, value: norm(value) });
  const jobs = blocks('job');
  const jobContexts = [];
  const allowedFacts = new Set((config.allow_facts || []).map(norm));
  for (const job of jobs) {
    const company = field(job, 'job-company'), role = field(job, 'job-role'), dates = field(job, 'job-period');
    if (!company) continue;
    const matches = experience.filter(entry => norm(entry.company) === norm(company));
    if (!matches.length) {
      // An explicit customer mention is evidence of the wrong relationship,
      // not merely a name somewhere in the source. Other unknown employers
      // are already handled by the named-field gate, or remain unverified.
      const escaped = norm(company).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const customer = new RegExp(`\\b(?:customer|client)(?:s)?[,: ]+(?:named |called )?${escaped}(?=$|[^\\p{L}\\p{N}])`, 'iu');
      if (sourceTexts.some(text => customer.test(norm(text)))) add(blocked, 'employer-association', company);
      else if (!allowedFacts.has(norm(company))) gaps.add('Employment date/title associations could not be checked for an unmatched employer.');
      continue;
    }
    const byRole = matches.filter(entry => norm(entry.title) === norm(role));
    // Dates are checked against the employer's records; a reframed title
    // must never turn the intentionally advisory title check into a block.
    const candidates = matches;
    const byDate = dates ? candidates.filter(entry => datesSupported(dates, entry.dates) === true) : candidates;
    jobContexts.push({ html: job, sources: (byDate.length ? byDate : byRole.length ? byRole : candidates).map(entry => entry.body) });
    if (dates && !byDate.length) {
      const results = candidates.map(entry => datesSupported(dates, entry.dates));
      if (results.every(result => result === false)) add(blocked, 'employment-dates', `${company}: ${dates}`);
      else gaps.add('Employment dates could not be compared at the source date precision or format.');
    }
    if (role && experience.some(entry => norm(entry.title) === norm(role))
      && (!byRole.length || (dates && byDate.length && !byDate.some(entry => norm(entry.title) === norm(role))))) {
      add(advisory, 'title-association', `${company}: ${role}`);
    }
  }
  for (const item of blocks('edu-item')) {
    const rawTitle = extractStructuredFieldInners(item, 'edu-title')[0] || '';
    const title = norm(removeBalancedElements(rawTitle, classedElementRe('edu-org')));
    const org = field(item, 'edu-org'), year = field(item, 'edu-year');
    if (!title || !org) { gaps.add('Education associations require both a degree and a school.'); continue; }
    const pairs = education.filter(entry => norm(entry.org) === norm(org) && norm(entry.title) === title);
    if (!pairs.length) {
      if (educationComplete && education.some(entry => norm(entry.org) === norm(org)) && education.some(entry => norm(entry.title) === title)) {
        add(blocked, 'education-association', `${title}, ${org}`);
      } else gaps.add('Education associations could not be checked against a recognized degree, school entry.');
    } else if (year && !pairs.some(entry => entry.year && datesSupported(year, entry.year) === true)) {
      if (educationComplete && pairs.every(entry => entry.year && datesSupported(year, entry.year) === false)) add(blocked, 'graduation-date', `${title}, ${org}: ${year}`);
      else gaps.add('Graduation year could not be compared with a source year.');
    }
  }
  // Lexical context cannot prove a paraphrase false. Surface uncertainty, not
  // a hard fabrication verdict, when the same number is reused for a new
  // outcome. Never let a different bullet's figure silently support it.
  const stop = new Set(['with', 'from', 'into', 'over', 'have', 'that', 'were', 'while', 'about', 'their', 'there', 'which', 'through', 'across', 'within', 'after', 'before', 'during', 'being', 'been', 'each', 'every', 'other', 'than', 'then', 'them', 'they', 'when', 'where', 'what', 'more', 'most', 'some', 'such', 'only', 'also', 'just', 'like', 'very', 'used', 'using']);
  const words = text => new Set(norm(text).match(/\p{L}{4,}/gu)?.filter(word => !stop.has(word)) || []);
  const metricOptions = { zhOwned: comparisonUsesZh(targetText, ...sourceTexts, ...(config.allow_metrics || [])) };
  const linesWithMetrics = texts => texts.flatMap(text => text.split(/\r?\n/).map(line => ({ line, metrics: metricClaims(line, metricOptions) })));
  const allSourceLines = linesWithMetrics(sourceTexts);
  const explicitlyAllowed = allowedMetricSet('', config.allow_metrics || [], metricOptions);
  const metricContexts = jobContexts.map(context => ({
    lines: findBalancedElements(context.html, /<(li)\b[^>]*>/gi)
      .map(el => stripMarkup(context.html.slice(el.contentStart, el.contentEnd))),
    sources: context.sources,
  }));
  // Cover prose has no job classes. Reuse the employer reader rather than
  // treating the addressed company or a future plan as employment evidence.
  const prose = removeBalancedElements(String(targetText), classedElementRe('job'));
  for (const statement of sourceStatementsOf(prose)) {
    if (!metricClaims(statement, metricOptions).size || FORWARD_MARKER_RE.test(statement)) continue;
    const employers = factClaims(statement).filter(claim => claim.kind === 'employer');
    if (employers.length !== 1) continue;
    const employer = employers[0].value;
    const exact = experience.filter(entry => norm(entry.company) === employer);
    const matches = exact.length ? exact
      : experience.filter(entry => sourceContainsFact(norm(entry.company), employer));
    if (!matches.length) {
      // No job block to compare against (#7577): the employer is named in the
      // source only outside a job entry (a bold line, a #### heading, an
      // unrecognized section, or a client or tool in a bullet). Say the
      // comparison did not run rather than pass quietly, but only when it would
      // have run: a metric the source carries that is not waived, and an
      // employer the source does name.
      const comparable = [...metricClaims(statement, metricOptions)].some(metric => !explicitlyAllowed.has(metric)
        && allSourceLines.some(entry => entry.metrics.has(metric)));
      if (comparable && !allowedFacts.has(employer)
        && sourceTexts.some(text => sourceContainsFact(norm(text), employer))) {
        gaps.add('Metric context could not be checked for an employer with no job entry in the source (job entries are read from ### headings under an Experience section).');
      }
      continue;
    }
    // A shortened name must identify one employer, not pool different jobs.
    if (new Set(matches.map(entry => norm(entry.company))).size !== 1) continue;
    metricContexts.push({ lines: [statement], sources: matches.flatMap(entry => sourceStatementsOf(entry.body)) });
  }
  for (const context of metricContexts) {
    const sourceLines = linesWithMetrics(context.sources);
    for (const line of context.lines) {
      for (const metric of metricClaims(line, metricOptions)) {
        if (explicitlyAllowed.has(metric)) continue;
        const sources = sourceLines.filter(entry => entry.metrics.has(metric));
        if (sources.some(entry => norm(entry.line).replace(/^[-*+]\s*/, '') === norm(line))) continue;
        if (!allSourceLines.some(entry => entry.metrics.has(metric))) continue;
        const targetWords = words(line);
        if (!sources.some(entry => [...words(entry.line)].filter(word => targetWords.has(word)).length >= 2)) {
          add(advisory, 'metric-context', `${metric}: ${line}`);
        }
      }
    }
  }
  return { blocked, advisory, warnings: [...gaps] };
}

/** Split generated/source documents into bounded statements for attribution checks. */
function factStatements(text) {
  const withLineBoundaries = String(text ?? '').replace(/\r?\n+/g, '. ');
  return stripMarkup(withLineBoundaries)
    .split(/(?:[.!?]\s+|[.!?]$)/u)
    .map(statement => statement.trim())
    .filter(Boolean);
}

/**
 * A line that opens its own block: list item, ordered item, heading, table row
 * (leading pipe, as lib/cv-markdown.mjs parses them), quote, HTML tag, or a
 * thematic break. The bullet markers mirror LIST_MARKER_RE so a Unicode-
 * bulleted list keeps each item a separate statement.
 */
const BLOCK_START_RE = /^\s*(?:[-*+•‣◦⁃∙]\s|\d+[.)]\s|#|\||>|<)|^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/u;
/** A line that closes its block: heading, table row, bold-only label, or an explicit hard break. */
const BLOCK_END_RE = /^\s*(?:#|\|)|^\s*\*\*[^*]+\*\*\s*$|(?:\\|\s{2}|>)$/u;

/**
 * Join soft-wrapped continuation lines in Markdown source so a bullet or
 * paragraph that spans several physical lines reads as one statement. A line
 * continues the previous one unless it opens its own block, the previous line
 * closes one, or either line is blank.
 *
 * This runs on source text and cover prose only. In structured generated text a newline separates
 * elements, so factStatements keeps splitting on every newline there; joining
 * soft wraps in generated text regresses the "a phrase spanning two statements
 * is not a claim" self-test.
 */
function joinSoftWraps(text) {
  const lines = String(text ?? '').split(/\r?\n/);
  return lines
    .map((line, i) => {
      if (i === 0) return line;
      const prev = lines[i - 1];
      const soft = line.trim() && prev.trim()
        && !BLOCK_START_RE.test(line) && !BLOCK_END_RE.test(prev);
      return soft ? ` ${line.trim()}` : `\n${line}`;
    })
    .join('');
}

/** A line that is only an emphasised label: `**Expérience**`, `__Expérience__`, `*Expérience*`. */
const EMPHASIS_LABEL_LINE_RE = /^[ \t]*(?:\*\*(?=\S)[^*\n]*[^*\s]\*\*|__(?=\S)[^_\n]*[^_\s]__|\*(?=[^\s*])[^*\n]*[^*\s]\*)[ \t]*$/u;
/** A line ended by a Markdown hard break: two trailing spaces, or a backslash. */
const HARD_BREAK_LINE_RE = /\S(?:[ \t]{2,}|\\)$/u;
/**
 * Structural HTML tags. verifyFacts receives text, not a path, so a document is
 * taken as HTML when it holds one of these. Limit: Markdown that embeds such a
 * tag (a raw `<ul>` or `<p>`) is read as HTML too and loses its hard-break boundary.
 */
const HTML_DOCUMENT_RE = /<\/?(?:html|body|ul|ol|li|p|div|section|article|table|tr|h[1-6])\b[^>\n]*>/i;

/**
 * Put a blank line after a line that stripMarkup would stop recognising as a
 * block end: an emphasised label alone on its line (the markers are removed,
 * so BLOCK_END_RE no longer sees the bold-only label) and a hard break (the
 * trailing spaces collapse). joinSoftWraps then keeps each as a boundary.
 * Trailing spaces and a backslash are a hard break in Markdown only: in HTML
 * they are ordinary whitespace, so an HTML document keeps its continuation
 * lines joined.
 * Only the language detection calls this, before stripMarkup.
 */
function markEmphasisBoundaries(text) {
  const source = String(text ?? '');
  const hardBreaks = !HTML_DOCUMENT_RE.test(source);
  const lines = source.split(/\r?\n/);
  return lines
    .flatMap((line, i) => {
      const boundary = lines[i + 1]?.trim()
        && (EMPHASIS_LABEL_LINE_RE.test(line) || (hardBreaks && HARD_BREAK_LINE_RE.test(line)));
      return boundary ? [line, ''] : [line];
    })
    .join('\n');
}

/** factStatements for source documents: soft-wrapped lines are one statement. */
function sourceStatementsOf(text) {
  return factStatements(joinSoftWraps(text));
}

/** Return conservative content tokens used only to link a rewrite to its source statement. */
function attributionTokens(text) {
  return normalizeFact(text)
    .split(/[^\p{L}\p{N}+#./-]+/u)
    .filter(token => token.length >= 3 && !ATTRIBUTION_STOP_WORDS.has(token));
}

/**
 * attributionTokens per phrase: a list break or coordinator ends a phrase, so
 * dropping "and" from "billing API and payments" cannot pair "API payments".
 */
function attributionPhrases(text) {
  return text.split(/\s*[,;:&]\s*|\s+(?:and|or|plus)\s+/iu)
    .map(attributionTokens)
    .filter(tokens => tokens.length);
}

/**
 * The execution claims in one statement: whether each is joint ("co-built"),
 * the normalized claim, its work-item tokens and those tokens as phrases. In
 * "X, which I built Y" the work item is X then Y, like the rewrite "Built X Y".
 */
function executionPredicates(statement) {
  // In "Our team built X, which I developed", only the relative clause
  // can claim personal work. Keep X as its object, without the team verb.
  const team = TEAM_SUBJECT_RE.exec(statement);
  const work = team ? statement.slice(team[0].length) : statement;
  let personal = !team;
  let hypothetical = false;
  return work.split(PREDICATE_BOUNDARY).flatMap((part, index) => {
    // Captured separators occupy odd slots. "And" shares the auxiliary;
    // "but" keeps the author and starts a new assertion.
    if (index % 2) {
      if (/\bbut\b/i.test(part)) hypothetical = false;
      return [];
    }
    return [...part.matchAll(DIRECT_AUTHORSHIP_CLAIM_RE)].map(match => {
      // "X using Y, which I built" attributes Y alone to the candidate.
      const before = part.slice(0, match.index);
      const prefix = team ? before.split(/\s+and\s+/i).at(-1) : before;
      const relative = RELATIVE_OBJECT_RE.exec(prefix);
      // "which I developed and implemented Y" keeps the same subject.
      let object = match[2] ?? '';
      const conditional = CONDITIONAL_WORK_RE.exec(before);
      if (conditional || relative) {
        personal = (conditional?.[1] ?? relative[2]).toLowerCase() === 'i';
        hypothetical = Boolean(conditional);
      } else if (team && before.trim()) personal = false;
      const asserted = personal && !hypothetical;
      if (team) {
        // A later "while we tested and implemented" has its own subject.
        const change = /\b(?:while|and|but|as|when|then)\s+(?:we|they|he|she)\b/i.exec(object);
        if (change) {
          personal = false;
          object = object.slice(0, change.index);
        }
      }
      // Update the next subject even when this claim is conditional.
      // A condition inside "which sends alerts only if required" describes the artifact.
      // Require an antecedent, not a particular verb tense. "Into that API" names the object.
      const workItem = object.split(/(?<=\S)(?<!\b(?:into|for|on|to|from|with|of|in))\s+(?:which|that)\s+/i, 1)[0];
      if (!asserted || /\b(?:only if|if (?:assigned|asked|requested|required|given|approved))\b/i.test(workItem)) return null;
      // Compare the artifact on both sides, not the tool used or excluded.
      // "Dashboards, which I built with Tableau" puts the item before the verb.
      const qualifiedObject = relative && object.search(TOOL_BOUNDARY) === 0
        ? `${relative[1]} ${object}` : object;
      object = object.split(TOOL_BOUNDARY, 1)[0];
      return {
        qualifiedObject,
        joint: /^co-/i.test(match[1]),
        value: normalizeFact(relative
          ? prefix.slice(relative.indices[1][0]) + match[0]
          : `${match[1]} ${object}`),
        tokens: [...attributionTokens(relative?.[1] ?? ''), ...attributionTokens(object)],
        phrases: attributionPhrases(`${relative?.[1] ?? ''} ${object}`),
      };
    }).filter(Boolean);
  });
}

/** Whether `tokens` holds `run` as one contiguous sequence. */
function containsRun(tokens, run) {
  return tokens.some((_, start) => run.every((token, offset) => token === tokens[start + offset]));
}

/**
 * Whether a phrase of the source states a phrase of the claim: a run inside it,
 * or for a one-word phrase the same whole phrase. "SSO" in "SSO dashboard"
 * names another artifact.
 */
function statesPhrase(words, phrase) {
  return phrase.length === 1 ? words.length === 1 && words[0] === phrase[0] : containsRun(words, phrase);
}

/**
 * The runs of two or more words that one phrase of `claim` shares with one
 * phrase of `other`, longest first from each start: phrases, not scattered
 * words that recur across artifacts.
 */
function sharedRuns(claim, other) {
  const runs = [];
  for (const phrase of claim) {
    for (let start = 0; start < phrase.length - 1; start++) {
      let end = start + 2;
      if (!other.some(words => containsRun(words, phrase.slice(start, end)))) continue;
      while (end < phrase.length && other.some(words => containsRun(words, phrase.slice(start, end + 1)))) end++;
      runs.push(phrase.slice(start, end));
    }
  }
  return runs;
}

/**
 * Detect a narrow authorship escalation: a source explicitly attributes
 * execution to a third party, while the generated rewrite claims direct
 * implementation and drops that attribution.
 *
 * This deliberately does not guess from generic leadership prose. It requires
 * a delegation verb, a named third-party role, and at least two shared content
 * tokens between the source and generated statements that no single direct
 * predicate restated by the claim also names (#8457). Ambiguous source
 * statements that also contain a direct implementation verb are left alone;
 * an explicit relative clause such as "vendor X, which built Y" is treated as
 * third-party execution evidence rather than candidate direct-work evidence.
 * An explicit teammate subject supplies that attribution without a delegation verb.
 */
export function delegatedAuthorshipClaims(targetText, sourceText) {
  // Both parties can describe their work in one bullet. Keep the subject
  // attached to its own clause whichever order the author uses.
  const subjectBoundary = new RegExp(
    String.raw`(?:\s*[,;]\s*(?:(?:and|but|while)\s+)?|\s+(?:and|but|while)\s+)(?=(?:I${PERFECT_SUFFIX}|${TEAM_SUBJECT})\s)`
    + String.raw`|(?:\s*,\s*|\s+)(?:with|alongside)\s+(?=${TEAM_SUBJECT}${TEAM_RELATIVE}${TEAM_PREDICATE})`, 'i',
  );
  const splitSubjects = statements => statements.flatMap(statement => statement.split(subjectBoundary).map(stripListMarker));
  const sourceStatements = splitSubjects(sourceStatementsOf(sourceText));
  const directSources = sourceStatements
    .filter(statement => !THIRD_PARTY_EXECUTION_RE.test(statement))
    .flatMap(executionPredicates);
  const delegatedSources = sourceStatements
    .filter(statement => TEAM_SUBJECT_RE.test(statement) || (
      DELEGATED_PARTY_RE.test(statement) && DELEGATION_RE.test(statement)
      && (!DIRECT_AUTHORSHIP_SIGNAL_RE.test(statement) || THIRD_PARTY_EXECUTION_RE.test(statement))
    ))
    .map(statement => ({
      statement,
      tokens: new Set(attributionTokens(statement)),
      phrases: attributionPhrases(statement),
    }));
  if (!delegatedSources.length) return [];

  const claims = [];
  for (const statement of splitSubjects(factStatements(targetText))) {
    // Keeping the third-party attribution is not an authorship escalation.
    if (DELEGATED_PARTY_RE.test(statement)) continue;
    // Separate objects only after checking the subject inherited by these predicates.
    for (const { joint, value, tokens: workItem, phrases, qualifiedObject } of executionPredicates(statement)) {
      const tokens = [...new Set(workItem)];
      // Joint work in the source backs a joint claim, never a sole one.
      const ownWork = directSources.filter(source => joint || !source.joint);
      // One word alone is ambiguous. Match "dashboards with Tableau" as a
      // unit, without ever crediting the author with building Tableau.
      if (tokens.length < 2) {
        if (!tokens.length || !TOOL_BOUNDARY.test(qualifiedObject)) continue;
        const context = text => normalizeFact(text)
          .replace(/\b(?:with|using|via)\s+(?:(?:the|an?)\s+)?/g, 'with ').split(/\s+/);
        const item = context(qualifiedObject);
        if (!item.includes('with') || ownWork.some(source => containsRun(context(source.qualifiedObject), item))) continue;
        if (delegatedSources.some(source => containsRun(context(source.statement), item))) {
          claims.push({ kind: 'authorship', value });
        }
        continue;
      }
      // Require the claimed work item in a single direct predicate. Related
      // artifacts can share terms, and separate predicates can each supply one.
      // Match phrase by phrase: dropping "and" must not join "data warehouse"
      // and "inventory management system" into a third artifact.
      if (ownWork.some(source => phrases.every(phrase => (
        source.phrases.some(words => statesPhrase(words, phrase))
      )))) continue;
      // A rewrite can merge or reorder source statements, so the claim can
      // share words with unrelated delegated work (#8457). Those words are no
      // link to it when each sits in a phrase of the claim that the candidate's
      // own work states. A word the candidate states only elsewhere ("billing
      // API" beside a claimed "payments API") names another artifact and
      // explains nothing. A phrase the claim shares with the delegated work must
      // sit whole in one direct predicate, so two cannot each explain half.
      // A one-word list item ("SSO and RBAC") is stated only as that whole
      // phrase, never as one word of a longer name ("payments dashboard").
      const stated = new Set(ownWork.flatMap(source => [
        ...sharedRuns(phrases, source.phrases).flat(),
        ...phrases.filter(phrase => phrase.length === 1
          && source.phrases.some(words => statesPhrase(words, phrase))).flat(),
      ]));
      const delegatedSource = delegatedSources.find(source => {
        const shared = tokens.filter(token => source.tokens.has(token));
        return shared.length >= 2 && !(
          shared.every(token => stated.has(token))
          && sharedRuns(phrases, source.phrases).every(run => ownWork.some(own => (
            own.phrases.some(words => containsRun(words, run))
          )))
        );
      });
      if (delegatedSource) {
        claims.push({ kind: 'authorship', value });
      }
    }
  }
  return claims.filter((claim, index, all) => (
    all.findIndex(other => other.value === claim.value) === index
  ));
}

// A PLAN HORIZON is the window a candidate proposes to work in, and it asserts
// nothing about the past:
//
//   "I'd welcome the chance to talk through how I'd approach the first 90 days"
//
// The time units it uses belong in METRIC_NOUNS -- "cut deployment time to 2
// days" and "saved 20 hours a week" are exactly the claims this gate exists to
// check -- so the stock cover-letter closing above was extracted as the claim
// "90 days" and reported as unsupported. No source can ever evidence a proposal,
// so the only remedy was an allow_metrics entry per phrasing, and every fresh
// wording came back red.
//
// Two signals are required together, and each alone would silence a real claim:
//
//   - a horizon LEAD adjacent to the number ("the first", "my next"). Alone it
//     would swallow "revenue grew in the first 12 months", a past-tense claim.
//   - a FORWARD marker in the same sentence: one of the four modals that frame
//     a proposal (would, will, shall, should), a contracted 'd/'ll, or an
//     explicit intent verb. Ability and possibility modals (can, could, may,
//     might) are deliberately out, since they frame what is possible rather
//     than what is planned. Alone this half would swallow "I would bring 20
//     years of experience", where the number is a real claim inside a
//     hypothetical sentence.
//
// CLAUSE-scoped on purpose. Document-scoped, one conditional courtesy line
// would silence every time-unit claim in the letter; sentence-scoped, a marker in
// a later clause ("...in the first 99 months, and I would be glad to repeat it")
// silences a fabricated PAST number, which is the direction this gate exists to
// prevent. A newline ends a clause, so a soft-wrapped letter cannot join two.
const TIME_NOUNS = new Set(['days', 'weeks', 'months', 'years', 'hours', 'minutes', 'seconds']);
const HORIZON_LEAD_RE = /\b(?:the|my|our|your)?\s*(?:first|next)\s+$/i;
// `'d` is "had" as often as "would", so it only counts when the verb after it is
// not a past participle. The -ed test is a heuristic: an irregular participle
// ("I'd built the first 12 months") still reads as a marker, which is why the
// clause scope below carries the weight rather than this test alone.
const FORWARD_MARKER_RE = /\b(?:would|will|shall|should)\b|['\u2019]d\b(?!\s+[A-Za-z]+ed\b)|['\u2019]ll\b|\b(?:plan|plans|planning|intend|intends)\s+to\b|\bgoing to\b|\blooking forward\b/i;

// A DISCLOSED REQUIREMENT is a number the candidate cites from the POSTING
// itself, in order to disclaim a gap against it -- nothing about the candidate
// is being asserted:
//
//   "my background is at the individual-contributor level, without the 7+
//   years of progressive L&D leadership ... this role's scope calls for"
//
// COUNT_CLAIM_RE reads that as the candidate personally claiming "7 years",
// which cv.md never says, and the fact gate blocks generation over a number
// that was only ever cited to be disclaimed (#3915).
//
// Two signals, EITHER of which is sufficient alone, mirroring the two-signal
// design of the plan-horizon exception above -- but here each signal stands on
// its own, because each already names a THIRD PARTY's threshold rather than
// merely gesturing at time:
//
//   - a REQUIREMENT CITATION anywhere in the same clause as the number,
//     naming what the posting/role/position/job asks for ("this role's scope
//     calls for", "the posting requires", "this position calls for", "this
//     job wants").
//   - a NEGATION LEAD immediately before the number ("without (the)",
//     "lacking", "don't have (the)", "doesn't have (the)", "do not have
//     (the)") -- the candidate stating what they do NOT have.
//
// Clause-scoped for the same reason as the plan-horizon exception: a citation
// elsewhere in the letter must not silence an unrelated number. A genuine
// personal claim carries NEITHER signal -- "I have 12 years of experience" has
// no negation lead and no role/posting/position/job citation nearby, and
// "I bring 7+ years of L&D leadership" is the same shape -- so both are left
// alone and still get checked against the sources.
const REQUIREMENT_CITATION_RE = /\b(?:role|posting|position|job)\b[^.,;:!?\n]{0,30}\b(?:calls?\s+for|requires?|asks?\s+for|wants?)\b/gi;
const NEGATION_LEAD_RE = /\b(?:without(?:\s+the)?|lack(?:ing)?(?:\s+the)?|don['\u2019]?t\s+have(?:\s+the)?|doesn['\u2019]?t\s+have(?:\s+the)?|do\s+not\s+have(?:\s+the)?)\s*$/i;

/**
 * The CLAUSE of `text` containing `index`.
 *
 * Bounded by `. ! ? , ; :` and by a newline, so a marker in a neighbouring
 * clause cannot reach the number: "grew in the first 99 months, and I would be
 * glad to repeat it" keeps its claim, and so does the same pair soft-wrapped
 * across two lines. A separator BETWEEN DIGITS is not a boundary, or the clause
 * around "1.5 years" would end inside the number and lose its own marker.
 *
 * @param {string} text
 * @param {number} index
 * @returns {string}
 */
function clauseBounds(text, index, { extendCoordinated = true } = {}) {
  const isBoundary = (i) => {
    const c = text[i];
    if (c === '\n') return true;
    if (c !== '.' && c !== '!' && c !== '?' && c !== ',' && c !== ';' && c !== ':') return false;
    return !(/\d/.test(text[i - 1] ?? '') && /\d/.test(text[i + 1] ?? ''));
  };
  const isSentenceEnd = (i) => {
    const c = text[i];
    if (c === '\n') return true;
    if (c !== '.' && c !== '!' && c !== '?') return false;
    return !(/\d/.test(text[i - 1] ?? '') && /\d/.test(text[i + 1] ?? ''));
  };
  let start = 0;
  for (let i = index - 1; i >= 0; i--) if (isBoundary(i)) { start = i + 1; break; }
  let end = text.length;
  for (let i = index; i < text.length; i++) if (isBoundary(i)) { end = i; break; }
  // A clause opened by a coordinator continues the one before it, and a plan
  // stated once governs both halves: "I'd approach the first 90 days by
  // listening, and the first 30 days by shipping". The lookback stops at a
  // SENTENCE end, so it can never reach across "…first 99 months. I would…".
  if (extendCoordinated && /^\s*(?:and|or|then|plus)\b/i.test(text.slice(start, end))) {
    let sentenceStart = 0;
    for (let i = start - 1; i >= 0; i--) if (isSentenceEnd(i)) { sentenceStart = i + 1; break; }
    return { start: sentenceStart, end };
  }
  return { start, end };
}

/**
 * The CLAUSE of `text` containing `index`.
 *
 * Bounded by `. ! ? , ; :` and by a newline, so a marker in a neighbouring
 * clause cannot reach the number: "grew in the first 99 months, and I would be
 * glad to repeat it" keeps its claim, and so does the same pair soft-wrapped
 * across two lines. A separator BETWEEN DIGITS is not a boundary, or the clause
 * around "1.5 years" would end inside the number and lose its own marker.
 *
 * @param {string} text
 * @param {number} index
 * @returns {string}
 */
function clauseAround(text, index) {
  const { start, end } = clauseBounds(text, index);
  return text.slice(start, end);
}

/**
 * Whether `match` is a number the candidate is citing from the posting's own
 * stated requirement (to disclaim a gap against it), rather than a personal
 * claim about themself. See the REQUIREMENT_CITATION_RE / NEGATION_LEAD_RE
 * commentary above for the two independent signals this checks.
 *
 * `allMatches` is every COUNT_CLAIM_RE hit in the document, not just this one.
 * A citation names ONE requirement, and when two numbers share an undivided
 * clause with no comma/semicolon between them -- "I have 12 years of
 * experience but this role requires 7 years" -- testing the citation against
 * the WHOLE clause would suppress BOTH, quietly waving through a genuinely
 * fabricated "12 years" personal claim alongside the correctly-cited "7
 * years" (flagged in review of #3917). Instead, each citation is bound
 * directionally: an immediately preceding count in "7 years this role
 * requires" belongs to the citation; otherwise bind the first count after the
 * citation phrase, falling back to the nearest preceding count when none
 * follows. Here that binds "7", while "12" gets no citation match and is left
 * to the normal source check like any other claim.
 *
 * @param {string} clean
 * @param {RegExpMatchArray} match
 * @param {RegExpMatchArray[]} allMatches
 * @returns {boolean}
 */
function isDisclosedRequirement(clean, match, allMatches) {
  const lead = clean.slice(Math.max(0, match.index - 40), match.index);
  if (NEGATION_LEAD_RE.test(lead)) return true;

  const { start, end } = clauseBounds(clean, match.index);
  const clause = clean.slice(start, end);
  REQUIREMENT_CITATION_RE.lastIndex = 0;
  const citations = [...clause.matchAll(REQUIREMENT_CITATION_RE)];
  if (!citations.length) return false;

  const numbersInClause = allMatches.filter((m) => m.index >= start && m.index < end);
  if (!numbersInClause.length) return false;

  return citations.some((citation) => {
    const citationStart = start + citation.index;
    const citationEnd = start + citation.index + citation[0].length;
    const preceding = numbersInClause.filter((m) => m.index < citationStart).at(-1);
    const precedingEnd = preceding ? preceding.index + preceding[0].length : citationStart;
    const precedingGap = clean.slice(precedingEnd, citationStart);
    const precedesCitation = preceding && (
      /^\s*(?:this|that|the)?\s*$/i.test(precedingGap)
      || (
        /\b(?:this|that)\s*$/i.test(precedingGap)
        && !/[,;:]|\b(?:and|but)\b/i.test(precedingGap)
      )
    );
    const following = numbersInClause.find((m) => m.index >= citationEnd);
    const cited = precedesCitation ? preceding : (following ?? preceding);
    return cited?.index === match.index;
  });
}

// An EMPLOYER FIGURE is a number about the company the letter is addressed to,
// not about the candidate: "your team ran four regional sessions in July". The
// candidate asserts nothing about themself, and cv.md can never contain it, so
// requiring a source for it blocks every cover letter that cites what the
// employer actually did, which is most of what makes a letter specific.
//
// One signal, clause-scoped like the two above: the nearest subject pronoun
// before the number is second person ("your", "you", "you're") rather than
// first ("I", "my", "we"). Nearest, not merely present, so the same clause can
// hold both a third-party figure and a personal claim and each gets the right
// verdict: "your team ran four sessions and I have three years" exempts the
// first and still checks the second, and "I ran four sessions for your team"
// stays a personal claim because "your" comes after the number.
//
// "your" and a bare "you" are only a subject when nothing first-person governs
// them: in "I managed your 12 engineers" or "I worked with you for 12 years" the
// candidate is the subject and the second-person word is a possessive or an
// object, so the count stays a personal claim. The contractions ("you've",
// "you're", ...) are always subjects and need no such check. A
// complementizer between the two ("I read that your team ran four sessions",
// "I admire how your team grew") starts a new clause whose subject is "your
// team", so that case is still an employer figure. Where the two cannot be told
// apart ("I saw your team ran four sessions", or a coordinated "I shipped 4
// integrations and you shipped 12") the count stays checked: treating "and you" as
// a new clause would also exempt "I thanked Sam and you for 12 years".
const SECOND_PERSON_RE = /\b(?:your|yours|you|you['\u2019](?:re|ve|ll|d))\b/gi;
const FIRST_PERSON_RE = /\b(?:I|I['\u2019](?:m|ve|ll|d)|me|my|mine|myself|we|we['\u2019](?:re|ve|ll|d)|our|ours)\b/gi;
const BARE_SECOND_PERSON_RE = /^(?:you|yours?)$/i;
// Must END the text between the two words: it has to introduce the pronoun
// directly ("that your team"), not merely appear earlier ("because of you").
const COMPLEMENTIZER_RE = /\b(?:that|how|what|when|where|why|because|since|while|as|if|whether)\s*$/i;

/**
 * Whether `match` is a number about the addressed employer (second-person
 * subject nearest before it) rather than a claim about the candidate. See the
 * SECOND_PERSON_RE / FIRST_PERSON_RE commentary above.
 *
 * @param {string} clean
 * @param {RegExpMatchArray} match
 * @returns {boolean}
 */
function isEmployerFigure(clean, match) {
  // The plain clause: a clause opened by "and" must not borrow the previous
  // clause's "your" ("I admire your team, and ran four sessions").
  const { start } = clauseBounds(clean, match.index, { extendCoordinated: false });
  const before = clean.slice(start, match.index);
  const second = [...before.matchAll(SECOND_PERSON_RE)].at(-1);
  if (!second) return false;
  const firsts = [...before.matchAll(FIRST_PERSON_RE)];
  // A first-person word nearer the number than the second-person one: the
  // candidate is the nearest subject.
  if (firsts.some((m) => m.index > second.index)) return false;
  const first = firsts.at(-1);
  if (!first || !BARE_SECOND_PERSON_RE.test(second[0])) return true;
  return COMPLEMENTIZER_RE.test(before.slice(first.index + first[0].length, second.index));
}

/**
 * Whether `match` is an employer figure whose second-person word is the
 * clause's subject: "Your team cut latency to 80 ms", "You grew ARR to 30M".
 * The unit and bare-number claims use this stricter form, because in "Reduced
 * your costs by 40%" the "your" is the object of the candidate's own verb and
 * the figure is theirs to back.
 *
 * @param {string} clean
 * @param {{index: number}} match
 * @returns {boolean}
 */
function isEmployerSubjectFigure(clean, match) {
  if (!isEmployerFigure(clean, match)) return false;
  const { start } = clauseBounds(clean, match.index, { extendCoordinated: false });
  const before = clean.slice(start, match.index);
  const second = [...before.matchAll(SECOND_PERSON_RE)].at(-1);
  const lead = before.slice(0, second.index);
  return /^[\s•‣◦⁃∙*+-]*(?:(?:and|but|so|then)\s+)?$/iu.test(lead) || COMPLEMENTIZER_RE.test(lead);
}

/**
 * Count-claim matches in `clean`, minus the ones that assert nothing.
 *
 * Shared by metricClaims and diagnoseCoverage so the two cannot disagree about
 * whether a document contained a readable count.
 *
 * @param {string} clean
 * @returns {RegExpMatchArray[]}
 */
function countMatches(clean, { keepPlanHorizons = false, zhOwned = hanOwnedByZh(clean) } = {}) {
  COUNT_CLAIM_RE.lastIndex = 0;
  const allMatches = [...clean.matchAll(COUNT_CLAIM_RE)];
  return allMatches.filter((match) => {
    if (zhOwned && match[3] !== undefined) return false;
    if (match[3] !== undefined && YEAR_LIKE.test(match[3].replace(/[,.]/g, ''))) {
      const classifier = match[0].slice(match[3].length, match[0].length - match[4].length);
      if (/[年月日期度]|FY/i.test(classifier)) return false;
    }
    if (isDisclosedRequirement(clean, match, allMatches)) return false;
    if (isEmployerFigure(clean, match)) return false;
    if (keepPlanHorizons) return true;
    // Groups 1-2 are the boundary-delimited branch, 3-4 the unspaced (CJK) one.
    // TIME_NOUNS holds canonical English nouns, so fold the matched form first.
    if (!TIME_NOUNS.has(canonicalNoun((match[2] ?? match[4]).toLowerCase()))) return true;
    const lead = clean.slice(Math.max(0, match.index - 40), match.index);
    if (!HORIZON_LEAD_RE.test(lead)) return true;
    return !FORWARD_MARKER_RE.test(clauseAround(clean, match.index));
  });
}

// Scope-of-ownership verbs, ranked. A CV that upgrades the verb without
// upgrading the evidence reads as a fact and is not one: "led the migration"
// against a source that says "contributed to the migration" is the case that
// prompted #3685, and the numeric gate above cannot see it because no number
// changed.
//
// The three tiers are the ones #3685 fixes. Inflections are listed because the
// tier of a claim is a property of the verb, not of its conjugation, and a
// table that only knew `led` would be bypassed by `leads` or `leading`.
//
// `driven` is left out on purpose. At the start of a line it is the adjective
// ("Driven backend engineer"), never the verb, so it claimed an ownership the
// line does not assert.
const SCOPE_VERB_TIERS = new Map([
  // Tier 1 — participation. Someone else owned the outcome.
  ['contribute', 1], ['contributed', 1], ['contributes', 1], ['contributing', 1],
  ['help', 1], ['helped', 1], ['helps', 1], ['helping', 1],
  ['support', 1], ['supported', 1], ['supports', 1], ['supporting', 1],
  // Tier 2 — execution. Did the work, without claiming the mandate.
  ['build', 2], ['built', 2], ['builds', 2], ['building', 2],
  ['implement', 2], ['implemented', 2], ['implements', 2], ['implementing', 2],
  ['design', 2], ['designed', 2], ['designs', 2], ['designing', 2],
  // Tier 3 — ownership. Claims the mandate as well as the work.
  ['lead', 3], ['led', 3], ['leads', 3], ['leading', 3],
  ['own', 3], ['owned', 3], ['owns', 3], ['owning', 3],
  ['architect', 3], ['architected', 3], ['architects', 3], ['architecting', 3],
  ['drive', 3], ['drove', 3], ['drives', 3], ['driving', 3],
]);

// Bullet glyphs and list markers survive stripMarkup. They have to come off
// before the "opens with" test can see the verb, and before a claim value is
// built: an allow_facts entry a user would actually write ("led the migration")
// can never match a value that still carries its "- " prefix, which would leave
// the documented escape hatch unusable on any real bulleted CV.
const LIST_MARKER_RE = /^(?:[\s•‣◦⁃∙*+-]|\d+[.)]\s)+/u;

/** Drop a leading list marker so a bullet and a plain sentence read the same. */
function stripListMarker(statement) {
  return String(statement ?? '').replace(LIST_MARKER_RE, '').trim();
}

/** The opening verb of a statement, with its tier, or null when it opens with neither. */
function openingScopeVerb(statement) {
  const text = stripListMarker(statement);
  const opening = text.match(/^([\p{L}]+)/u);
  if (!opening) return null;
  const verb = opening[1].toLowerCase();
  const tier = SCOPE_VERB_TIERS.get(verb);
  if (!tier) return null;
  // "Led to" is causation, not ownership: "led to a 40% speedup" claims a
  // result, not a mandate. Only reachable now that the target side is split
  // into clauses, which puts a mid-sentence "and led to ..." at the start of
  // one, where it would otherwise read as a tier-3 ownership claim.
  if (/^(?:lead|leads|leading|led)\s+to\b/i.test(text)) return null;
  if (opensWithJobTitle(text)) return null;
  return { verb, tier };
}

// "Lead backend engineer for the billing migration", "Architect for the
// payments platform": the bare form opening a line is a job title, not a verb,
// the same reason `driven` is left out of the table. Read as a verb it claimed
// tier-3 ownership the line never asserts and blocked a truthful CV whose
// source said "Contributed to the billing migration".
//
// Only the bare forms can be a title, and only in two shapes: followed straight
// by a preposition ("Architect for ...", "Lead on ..."), or by a role noun
// within the next few words with no determiner in between ("Lead backend
// engineer"). A determiner is what marks the verb: "Lead the platform team",
// "Lead a team of engineers" are present-tense ownership claims and stay
// checked. The role noun is singular on purpose, so "Lead engineers through
// the migration" still reads as the verb it is.
const TITLE_BARE_FORM_RE = /^(?:lead|architect)$/iu;
const TITLE_PREPOSITIONS = new Set(['for', 'on', 'of', 'at', 'in', 'with']);
const TITLE_DETERMINERS = new Set([
  'the', 'a', 'an', 'our', 'my', 'their', 'its', 'his', 'her', 'this', 'that',
  'these', 'those', 'all', 'every', 'each', 'both', 'two', 'three', 'four', 'five',
]);
const TITLE_ROLE_NOUNS = new Set([
  'engineer', 'developer', 'designer', 'architect', 'manager', 'scientist',
  'analyst', 'consultant', 'programmer', 'researcher', 'administrator',
  'specialist', 'strategist', 'technologist', 'tester', 'writer',
]);
const TITLE_LOOKAHEAD_WORDS = 3;

/** True when a statement opens with "Lead"/"Architect" used as a job title, not as a verb. */
function opensWithJobTitle(text) {
  const words = String(text ?? '').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  if (words.length < 2 || !TITLE_BARE_FORM_RE.test(words[0])) return false;
  if (TITLE_PREPOSITIONS.has(words[1])) return true;
  for (const word of words.slice(1, 1 + TITLE_LOOKAHEAD_WORDS)) {
    if (TITLE_DETERMINERS.has(word) || /^\p{N}/u.test(word)) return false;
    if (TITLE_ROLE_NOUNS.has(word)) return true;
  }
  return false;
}

// Tier evidence a single word cannot carry. "Worked on" is the participation
// wording #3685 names alongside "contributed to", but `worked` alone is the
// ordinary verb of employment: "Worked at Acme Labs" asserts a job, not a
// scope, and scoring it as tier 1 would make every employer line evidence that
// the candidate merely participated in whatever it linked to.
const SCOPE_PHRASE_TIERS = [
  [/^worked\s+on\b/iu, 1],
  [/^part\s+of\s+the\s+team\b/iu, 1],
];

const HEADING_RE = /^#{1,6}\s+/u;
// First-person prose in article-digest.md opens with the subject, not the verb.
const SUBJECT_PRONOUN_RE = /^(?:i|we)\s+/iu;

// A clause, for scope purposes, is one work item and the verb that governs it.
// Splitting on coordinators is the point: a source sentence can pair a weak
// verb with one item and a strong verb with another, and the strong half must
// not vouch for the weak one.
//
// This deliberately differs from `clauseAround` above, which JOINS a
// coordinator-led clause to the one before it because a stated plan governs
// both halves. A verb does not: "Contributed to the billing migration and led
// the payments rewrite" makes exactly one tier-3 claim, about the rewrite.
const SCOPE_CLAUSE_SPLIT_RE = /\s*[,;:]\s*|\s+(?:and|then|plus|while|before|after)\s+/iu;

/** Split a statement into clauses, so a verb is weighed only against its own work item. */
function scopeClauses(statement) {
  return String(statement ?? '')
    .split(SCOPE_CLAUSE_SPLIT_RE)
    .map(clause => clause.trim())
    .filter(Boolean);
}

/**
 * The scope tier a source clause gives its work item.
 *
 * Read from the verb the clause OPENS with, the rule the target side already
 * uses. Reading the first tier word anywhere let a noun stand in for the verb:
 * "Developed the customer support dashboard" scored tier 1 on `support` and
 * blocked a truthful "Built the customer support dashboard".
 *
 * A clause that opens with a verb outside the table ("Developed", "Managed")
 * cannot be ranked, so it supports the claim (Infinity) instead of being
 * dropped. The gate blocks only on positive evidence that the source is weaker,
 * and an unranked verb is not that evidence.
 *
 * A markdown heading has no verb. It names a role or a work item, so it takes
 * its strongest tier word: "### Customer Support Lead" supports a tier-3 claim
 * and "### Billing migration" supports nothing. Read as an unranked verb, any
 * heading that names a work item would vouch for every claim about it,
 * including "Led the migration" over "Contributed to the migration".
 */
function sourceClauseTier(clause, heading) {
  const text = stripListMarker(clause).replace(HEADING_RE, '');
  if (heading) {
    let tier = 0;
    for (const match of text.matchAll(/[\p{L}]+/gu)) {
      tier = Math.max(tier, SCOPE_VERB_TIERS.get(match[0].toLowerCase()) ?? 0);
    }
    return tier;
  }
  const opening = text.replace(SUBJECT_PRONOUN_RE, '');
  for (const [pattern, tier] of SCOPE_PHRASE_TIERS) {
    if (pattern.test(opening)) return tier;
  }
  return openingScopeVerb(opening)?.tier ?? Infinity;
}

/** Content tokens of a statement, with scope verbs removed so a tier word cannot link two entries. */
function scopeObjectTokens(text) {
  return attributionTokens(text).filter(token => !SCOPE_VERB_TIERS.has(token));
}

/**
 * Detect scope-verb inflation: the generated document opens a bullet with a
 * stronger ownership verb than the source evidence for the same entry carries.
 *
 * Entries are linked by shared content tokens rather than by heading, the same
 * mechanism `delegatedAuthorshipClaims` uses. `stripMarkup` removes headings
 * before any check sees the text, so a heading-based match would need a second
 * segmentation path for each of md/html/tex.
 *
 * Deliberately one-directional. A claim is reported only on positive evidence
 * that the source is weaker: if any linked source statement carries an equal or
 * stronger verb, or if nothing links at all, the bullet is left alone. An
 * unsourced bullet is a different defect and belongs to the checks above.
 */
export function scopeInflationClaims(targetText, sourceText, language = 'en') {
  const profile = SCOPE_PROFILES[language];
  // Scoped per CLAUSE, not per statement. A statement-wide tier let the
  // strongest verb in a sentence vouch for every work item in it, so
  // "Contributed to the billing migration and led the payments rewrite"
  // cleared "Led the billing migration" on the strength of a verb that was
  // never about the migration.
  const sourceClauses = profile.statements(sourceText)
    .map(stripListMarker)
    .flatMap((statement) => {
      const heading = HEADING_RE.test(statement);
      return profile.clauses(statement).map(clause => ({
        // The whole statement is what gets quoted back, since a clause on its own
        // reads as a fragment to whoever has to go and fix cv.md.
        statement,
        heading,
        tier: profile.sourceTier(clause, heading),
        tokens: new Set(profile.tokens(clause)),
      }));
    })
    .filter(source => source.tokens.size);
  if (!sourceClauses.length) return [];

  const claims = [];
  for (const raw of profile.statements(targetText)) {
    const statement = stripListMarker(raw);
    // Clause-scoped on BOTH sides. Reading only the statement-initial verb
    // skipped a compound bullet entirely: "Contributed to the billing
    // migration and led the payments rewrite" opens at tier 1, and the tier-3
    // half was never compared to anything. It also skipped any bullet opening
    // with a modifier, since factStatements does not split on commas, so
    // "As tech lead, drove the migration" was invisible.
    for (const clause of profile.clauses(statement)) {
      const opening = profile.openingVerb(clause);
      // Tier 1 is participation, so it cannot be an escalation of anything: the
      // check is for bullets that claim execution or ownership.
      if (!opening || opening.tier < 2) continue;
      // DISTINCT tokens. `overlap` below counts matches rather than distinct
      // matches, so a clause that repeats a word reached the two-token
      // threshold on the strength of one shared token: "Owned the payments
      // platform migration to payments v2" counted `payments` twice and linked
      // to a source saying only "Contributed to payments", blocking a truthful
      // bullet on an unrelated line. It also mis-sized the threshold, since a
      // short clause repeating its only token looked like two.
      //
      // The source side has always wrapped in a Set, and
      // `delegatedAuthorshipClaims` dedupes its tokens the same way.
      const tokens = [...new Set(profile.tokens(clause))];
      if (!tokens.length) continue;

      // Two shared tokens, the threshold `delegatedAuthorshipClaims` uses, except
      // where the bullet has only one token to share. On one token alone,
      // "Designed the onboarding automation" linked to "Supported the onboarding
      // revamp for new hires" and reported two unrelated work items as one
      // inflated claim. The single-token case is kept because a short bullet is
      // the issue's own example: "Led the migration" against "Contributed to the
      // migration" shares exactly `migration`, and it is 100% of what the bullet
      // says rather than a fragment of it.
      //
      // The threshold itself lives in the language profile (`accuses`), since
      // a Chinese bigram is a smaller unit than an English word.
      const overlaps = sourceClauses.map((source) => {
        const shared = tokens.filter(token => source.tokens.has(token));
        return { source, shared, overlap: shared.length };
      });

      // Two thresholds, because the two questions pull in opposite directions.
      // A link that ACCUSES has to be strict, since a wrong one invents an
      // inflation. A link that VOUCHES has to be loose, since a missed one
      // invents the same thing. Using the strict threshold for both made
      // "I led that payments effort end to end" fail to rescue "Led the payments
      // rewrite", because the restatement shared only `payments`.
      // A heading only vouches. It names the item without saying what the
      // candidate did, so it is no evidence that the source is weaker.
      const linked = overlaps.filter(({ shared, source }) => profile.accuses(shared, tokens) && !source.heading);
      if (!linked.length) continue;
            const vouched = overlaps.some(({ shared, source }) => {
        if (!shared.length || source.tier < opening.tier) return false;

        if (language === 'zh' && source.tier === Infinity && !source.heading) {
          return profile.accuses(shared, tokens);
        }

        return true;
      });
      if (vouched) continue;

      const closest = linked.reduce((best, next) => (next.overlap > best.overlap ? next : best));
      claims.push({
        kind: 'scope',
        // The clause is the claim; the whole bullet is what gets quoted back,
        // since a clause on its own reads as a fragment to whoever fixes cv.md.
        value: normalizeFact(clause),
        line: statement,
        sourceLine: closest.source.statement,
      });
    }
  }
  return claims.filter((claim, index, all) => (
    all.findIndex(other => other.value === claim.value) === index
  ));
}

// Adoption and reach assertions, which read as measured facts while naming no
// number the metric gate could check. The list is #3685's, kept short on
// purpose: every entry states that other people depend on the work, which is
// exactly the claim a reader would try to verify with a reference.
//
// `across the ... org` carries a small window because the real phrasing names
// the org ("across the engineering org"), and a literal `across the org` would
// have missed the case the issue was filed for.
// Each check pairs the wording to CATCH with the wording that COUNTS AS
// EVIDENCE for it, and the two are deliberately not the same regex.
//
// Requiring the source to repeat the CV's exact phrasing made the gate
// punish paraphrase, which is the one thing a tailored CV always does:
// "Adopted by 3 teams" blocked against a source saying "Three teams adopted
// the tool", and "company-wide" blocked against "across the whole company".
// The source side is therefore a lemma, loose on purpose. It can only ever
// silence a claim, never raise one, so the asymmetry costs a missed catch at
// worst and buys back every truthful restatement.
const ADOPTION_CHECKS = [
  {
    target: /\bused\s+daily\b/giu,
    source: /\bdaily\b/iu,
  },
  {
    target: /\bacross\s+the\s+(?:[\p{L}-]+\s+){0,2}org(?:ani[sz]ations?)?\b/giu,
    source: /\bacross\s+the\b[^.;!?]{0,40}\b(?:org|organi[sz]ations?|company|business)\b|\b(?:company|org(?:ani[sz]ation)?)[-\s]?wide\b/iu,
  },
  {
    // One check for both spellings. `org-wide` alone missed
    // `organization-wide` and `organisation-wide`, so an unsourced reach claim
    // walked straight through the gate.
    target: /\b(?:company|org(?:ani[sz]ation)?)[-\s]?wide\b/giu,
    source: /\b(?:company|org(?:ani[sz]ation)?)[-\s]?wide\b|\bacross\s+the\s+(?:whole\s+|entire\s+)?(?:company|org(?:ani[sz]ation)?)\b/iu,
  },
  {
    target: /\badopted\s+by\b/giu,
    source: /\badopt(?:ed|s|ing|ion)?\b/iu,
  },
  {
    target: /\bstandard\s+across\b/giu,
    // Inflection-tolerant like the other four. The bare word alone did not
    // match the wording a source most often uses for this claim, so
    // "Standardised the linter across every team" failed to evidence
    // "Became standard across the platform teams" and blocked a truthful line.
    source: /\bstandards?\b|\bstandardi[sz](?:e|es|ed|ing|ation)\b/iu,
  },
];

/**
 * Detect adoption or reach claims the sources never make.
 *
 * Matched per pattern rather than per exact phrase, so a source that states
 * adoption in its own words still supports the generated wording. Checked
 * against the whole source text rather than the linked entry: entry-level
 * scoping would need the heading segmentation noted above, and the looser test
 * only ever reports fewer claims, which is the safe direction for a gate that
 * blocks generation.
 */
export function adoptionClaims(targetText, sourceText, language = 'en') {
  const profile = SCOPE_PROFILES[language];
  const source = stripMarkup(sourceText);
  // Matched per STATEMENT, not across the whole flattened document. Collapsing
  // the target first let a phrase form across a line break that neither line
  // contains, so "...we used" followed by "Daily standups ran on it" reported
  // `used daily` and then had no CV line to quote back, blocking generation
  // with nothing for the user to go and fix.
  const statements = profile.statements(targetText).map(stripListMarker);
  const claims = [];
  for (const { target, source: evidence } of profile.adoptionChecks) {
    if (evidence.test(source)) continue;
    for (const statement of statements) {
      target.lastIndex = 0;
      for (const match of statement.matchAll(target)) {
        claims.push({
          kind: 'adoption',
          value: normalizeFact(match[0]),
          line: statement,
          sourceLine: null,
        });
      }
    }
  }
  return claims.filter((claim, index, all) => (
    all.findIndex(other => other.value === claim.value) === index
  ));
}

// SOURCE-ANCHORED BULLET DRIFT (#1411).
//
// The scope, authorship and adoption checks above are lists of what to catch:
// a verb tier table, a delegation regex, five adoption phrases. A list fails
// open on every word it does not hold, so a bullet that keeps its keywords and
// changes who did the work passes whenever the new verb is off the list:
//
//   source:  Used Kafka for event ingestion in the billing service
//   CV:      Led a Kafka migration for the billing service        (passed)
//   CV:      Spearheaded the Kafka rollout for the billing service (passed)
//
// This check inverts the default. Each rendered bullet is anchored to the one
// source statement it was tailored from, the two are compared word by word,
// and every edit has to be one of a closed set of allowed edits: deleting a
// word, reordering, changing a word's inflection, adding or dropping a
// function word, or a swap the user declared in `allow_swaps`. A word that
// opens a clause, which is where a CV bullet states what the candidate did,
// and that is none of those, blocks. Everything is decided against the
// anchor alone, never the whole source, so a verb from another entry cannot
// vouch for this one.
//
// Words added in other positions are not blocked: injecting the JD's
// vocabulary into an existing achievement is the reformulation modes/pdf.md
// asks for, and the named-fact checks above already block an unsourced
// employer, title or tool in those positions.

// Closed-class English words. A closed class does not grow with each bug
// report, unlike the verb tables above; adding or dropping one of these never
// changes who did what.
const DRIFT_FUNCTION_WORDS = new Set([
  'a', 'an', 'the', 'this', 'that', 'these', 'those', 'each', 'every', 'all', 'both', 'any', 'some',
  'i', 'we', 'me', 'us', 'my', 'our', 'its', 'their', 'his', 'her', 'it', 'they', 'them',
  'and', 'or', 'but', 'nor', 'so', 'yet', 'plus', 'then', 'while', 'whilst', 'as', 'than',
  'about', 'above', 'across', 'after', 'against', 'along', 'among', 'around', 'at', 'before',
  'behind', 'below', 'beneath', 'beside', 'between', 'beyond', 'by', 'despite', 'down', 'during',
  'for', 'from', 'in', 'inside', 'into', 'near', 'of', 'off', 'on', 'onto', 'out', 'outside',
  'over', 'per', 'since', 'through', 'throughout', 'to', 'toward', 'towards', 'under', 'until',
  'up', 'upon', 'via', 'with', 'within', 'without', 'which', 'who', 'whom', 'whose', 'including',
  'where', 'when', 'is', 'was', 'were', 'are', 'be', 'been', 'being', 'has', 'have', 'had',
]);

// Irregular verb forms, folded onto the base form so an inflection change is
// an allowed edit ("Led" -> "Leads"). Morphology, not meaning: this table
// never decides whether two different verbs are equivalent.
const IRREGULAR_FORMS = new Map(Object.entries({
  led: 'lead', built: 'build', ran: 'run', wrote: 'write', written: 'write', drove: 'drive',
  driven: 'drive', grew: 'grow', grown: 'grow', made: 'make', took: 'take', taken: 'take',
  began: 'begin', begun: 'begin', brought: 'bring', sold: 'sell', taught: 'teach', won: 'win',
  held: 'hold', kept: 'keep', spent: 'spend', sent: 'send', found: 'find', gave: 'give',
  given: 'give', met: 'meet', oversaw: 'oversee', overseen: 'oversee', understood: 'understand',
  chose: 'choose', chosen: 'choose', rose: 'rise', risen: 'rise', knew: 'know', known: 'know',
  saw: 'see', seen: 'see', thought: 'think', bought: 'buy', did: 'do', done: 'do', became: 'become',
  stood: 'stand', told: 'tell', said: 'say', paid: 'pay', dealt: 'deal', struck: 'strike',
  spoke: 'speak', spoken: 'speak', broke: 'break', broken: 'break', drew: 'draw', drawn: 'draw',
  rebuilt: 'rebuild', rewrote: 'rewrite', rewritten: 'rewrite', undertook: 'undertake',
  undertaken: 'undertake', shut: 'shut', cut: 'cut', set: 'set', put: 'put', let: 'let',
}));

/**
 * The comparison keys of one word: the forms its inflections fold onto, so
 * "led"/"leads", "use"/"used"/"using" and "migration"/"migrated" share a key.
 * Light suffix folding in the spirit of Porter (1980), not a stemmer: it only
 * has to make two inflections of one word meet, so it generates every
 * plausible base and two words match when any key is shared.
 */
const DRIFT_KEY_CACHE = new Map();
function driftKeys(word) {
  // Cached: the anchor search compares every bullet word with every source
  // statement, so the same few hundred words are folded thousands of times.
  const cached = DRIFT_KEY_CACHE.get(word);
  if (cached) return cached;
  const keys = foldDriftKeys(word);
  DRIFT_KEY_CACHE.set(word, keys);
  return keys;
}

function foldDriftKeys(word) {
  const w = IRREGULAR_FORMS.get(String(word).toLowerCase().replace(/['\u2019]s$/u, ''))
    ?? String(word).toLowerCase().replace(/['\u2019]s$/u, '');
  const bases = new Set([w]);
  if (/ies$/u.test(w) && w.length > 4) bases.add(`${w.slice(0, -3)}y`);
  if (/(?:ss|x|z|ch|sh)es$/u.test(w)) bases.add(w.slice(0, -2));
  if (/[^siu]s$/u.test(w) && w.length > 3) bases.add(w.slice(0, -1));
  if (/ied$/u.test(w) && w.length > 4) bases.add(`${w.slice(0, -3)}y`);
  if (/[^e]ed$/u.test(w) && w.length > 3) { bases.add(w.slice(0, -2)); bases.add(w.slice(0, -1)); }
  if (/ing$/u.test(w) && w.length > 4) { bases.add(w.slice(0, -3)); bases.add(`${w.slice(0, -3)}e`); }
  const keys = new Set();
  for (const base of bases) {
    const forms = [base, IRREGULAR_FORMS.get(base) ?? base];
    if (/([^aeiou])\1$/u.test(base)) forms.push(base.slice(0, -1));
    for (const suffix of ['ation', 'ion']) {
      if (base.endsWith(suffix) && base.length - suffix.length >= 4) forms.push(base.slice(0, -suffix.length));
    }
    for (const form of forms) {
      keys.add(form);
      if (/[^aeiou]e$/u.test(form) && form.length > 3) keys.add(form.slice(0, -1));
    }
  }
  return keys;
}

/** Lower-cased word tokens of a statement, in order, punctuation dropped. */
function driftWords(text) {
  return (String(text ?? '').toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}+#'\u2019.-]*/gu) ?? [])
    .map(word => word.replace(/[.'\u2019-]+$/u, ''))
    .filter(Boolean);
}

// Participles that work as prepositions in CV prose ("using Salesforce",
// "following the launch"). They stay in an anchor's words, so "Used Kafka" is
// still the same verb as "using Kafka", but they do not count toward linking
// two statements: one shared tool name plus "using" is not the same work.
const DRIFT_LINK_NEUTRAL = new Set(['using', 'following', 'regarding', 'concerning', 'excluding']);

// What the drift check needs to know about a language: how to cut a text into
// words, which words are the closed class, which keys two inflections of one
// word share, which words are in predicate position, and which participles
// cannot link two statements. English is the original path.
const DRIFT_EN = {
  words: driftWords,
  isFunctionWord: word => DRIFT_FUNCTION_WORDS.has(word),
  keys: word => driftKeys(word),
  predicates: statement => predicateWords(statement),
  linkNeutral: DRIFT_LINK_NEUTRAL,
};

/** Content words: everything outside the closed class, with no bare numbers (the metric gate owns those). */
function driftContentWords(text, lang = DRIFT_EN) {
  return lang.words(text).filter(word => !lang.isFunctionWord(word) && /\p{L}/u.test(word));
}

/** The key set of a whole statement. */
function driftKeySet(words, lang = DRIFT_EN) {
  const keys = new Set();
  for (const word of words) for (const key of lang.keys(word)) keys.add(key);
  return keys;
}

/** Whether any inflection of `word` is in a key set. */
const hasKey = (keys, word, lang = DRIFT_EN) => [...lang.keys(word)].some(key => keys.has(key));

/**
 * True for the skills block of templates/cv-template.tex: an `\item` of a list
 * declared with `label={}` that holds only skills rows, "{Category}{: }{items} \\"
 * or, for an entry without a category, "{items} \\" (build-cv-latex.mjs). Those
 * rows list skills, they state no action, so the verb-drift check must not read
 * them as a bullet (skill names are checked as claims elsewhere). The template's
 * real bullets are `\resumeItem`s, and an `\item` in a labelled list is always
 * read, whatever its formatting.
 */
function isLatexSkillsBlock(raw, index, content) {
  const before = raw.slice(0, index);
  const open = before.lastIndexOf('\\begin{itemize}');
  if (open < 0 || before.includes('\\end{itemize}', open)) return false;
  if (!/^\\begin\{itemize\}\s*\[[^\]]*\blabel\s*=\s*\{\s*\}[^\]]*\]/u.test(before.slice(open))) return false;
  if (!content.match(LATEX_SKILL_ROW_RE)) return false;
  return content.replace(LATEX_SKILL_ROW_RE, '').replace(/[{}\s]/gu, '') === '';
}

/**
 * Rendered bullets: HTML list items, markdown list lines, and LaTeX
 * `\item` / `\resumeItem{...}`. Only bullets are anchored. A summary sentence
 * or a cover-letter paragraph is free prose, not a restatement of one source
 * bullet, and is left to the checks above.
 */
function renderedBullets(text) {
  const raw = latexBody(text ?? '');
  const bullets = [];
  const liOpen = /<(li)\b[^>]*>/gi;
  for (const { contentStart, contentEnd } of findBalancedElements(raw, liOpen)) {
    bullets.push(stripMarkup(raw.slice(contentStart, contentEnd)));
  }
  for (const match of raw.matchAll(/\\resumeItem\s*\{((?:[^{}]|\{[^{}]*\})*)\}/g)) {
    bullets.push(stripMarkup(match[1]));
  }
  for (const match of raw.matchAll(/\\item\b\s*([\s\S]*?)(?=\\item\b|\\end\{|$)/g)) {
    if (isLatexSkillsBlock(raw, match.index, match[1])) continue;
    bullets.push(stripMarkup(match[1]));
  }
  if (!bullets.length) {
    for (const line of raw.split(/\r?\n/u)) {
      // A numbered marker is stripped too: "1) Led ..." would otherwise read
      // "1" as the opening word and skip the check.
      if (/^\s*(?:[-*+\u2022]|\d+[.)])\s+\S/u.test(line)) bullets.push(stripMarkup(line).replace(LIST_MARKER_RE, '').replace(/^\d+[.)]\s+/u, ''));
    }
  }
  return bullets.map(bullet => bullet.replace(/^[\s.]+|[\s.]+$/gu, '').trim()).filter(Boolean);
}

/**
 * The words in predicate position: the first word of each clause, where a CV
 * bullet states what the candidate did (Dowty 1991: the verb, not its object,
 * selects the agent's role). The statement-initial word always counts, since a
 * CV bullet opens with its action verb; it blocks only when it reads as one. A later clause counts only when it
 * opens with a past-tense verb form ("..., and wrote the renderer"), so a
 * comma-separated list of nouns is not read as a list of predicates. A
 * present participle is left out there because list nouns take the same
 * ending ("for finance, marketing and engineering"). A leading label
 * ("Pricing: Built the model") names the work, not what was done, so it is
 * skipped and the clause after it is the statement's first, unless the label
 * itself opens with a past-tense verb ("Led the migration: cut latency"),
 * which would otherwise hide that verb behind the colon.
 *
 * Each word carries `certain`. A later clause opening with a regular "-ed"
 * word is ambiguous: "and managed the vendors" is a verb, "and automated
 * reporting" is an adjective before a noun. It is certain only when the word
 * is an irregular past form ("and wrote ...") or a determiner or object
 * pronoun follows it, the shape a verb taking its object has. A preposition
 * after it is not enough ("and related to billing"). An uncertain word warns
 * instead of blocking, the split #1411 agreed for checks that cannot yet tell
 * a true reformulation from a fabrication.
 *
 * @returns {{word: string, certain: boolean}[]}
 */
// What opens a direct object: a determiner or an object pronoun. A
// preposition does not count, since an adjective takes one as readily as a
// verb does ("and related to billing", "and distributed across regions").
const DRIFT_OBJECT_OPENERS = new Set([
  'a', 'an', 'the', 'this', 'that', 'these', 'those', 'each', 'every', 'all', 'both', 'any', 'some',
  'my', 'our', 'its', 'their', 'his', 'her', 'it', 'them', 'us', 'me',
]);

// Irregular forms that are a simple past and nothing else, so they open a
// clause only as a verb. The rest of IRREGULAR_FORMS can also be a participle,
// adjective or noun ("and written communication", "and thought leadership",
// "and cut costs"), so like a regular "-ed" word they are certain only before
// an object opener.
const DRIFT_SIMPLE_PASTS = new Set([
  'led', 'built', 'ran', 'wrote', 'drove', 'grew', 'made', 'took', 'began', 'brought', 'sold',
  'taught', 'won', 'held', 'kept', 'spent', 'sent', 'gave', 'met', 'oversaw', 'understood',
  'chose', 'rose', 'knew', 'saw', 'bought', 'did', 'became', 'stood', 'told', 'said', 'paid',
  'dealt', 'struck', 'spoke', 'broke', 'drew', 'rebuilt', 'rewrote', 'undertook',
]);

// Simple pasts whose passive participle is the same word. Only these can be a
// participial modifier ("built on AWS"); "wrote", "ran" or "drove" before a
// preposition is still the candidate's action ("and wrote in Go").
const DRIFT_SAME_FORM_PASTS = new Set([
  'led', 'built', 'made', 'brought', 'sold', 'taught', 'won', 'held', 'kept', 'spent', 'sent', 'met',
  'understood', 'bought', 'stood', 'told', 'said', 'paid', 'dealt', 'struck', 'rebuilt',
]);

// Prepositions that follow a passive participle used as a modifier.
const DRIFT_PASSIVE_PREPOSITIONS = new Set([
  'by', 'on', 'in', 'with', 'from', 'into', 'upon', 'around', 'across', 'via', 'through', 'under', 'over', 'within', 'atop',
]);

// A clause that opens with a defined term, a capitalized name followed by its
// own acronym in parentheses ("Learning Management System (LMS) migration"),
// names the work the way a label does. Its first word is part of that name, so
// "Learning" or "Building" there is a noun, not the candidate's verb. Only the
// opening word is spared: the clauses after the term are still checked.
// Requiring the acronym to spell the name's initials keeps a real verb before
// a capitalized object ("Building Kafka pipelines") in predicate position.
const DEFINED_TERM_RE = /^((?:\p{Lu}[\p{L}\p{N}'’-]*\s+(?:(?:of|and|for|the|&)\s+)?)+)\((\p{Lu}[\p{Lu}\p{N}&]+)\)/u;

function opensWithDefinedTerm(clause) {
  const match = String(clause).match(DEFINED_TERM_RE);
  if (!match) return false;
  const initials = match[1].trim().split(/\s+/u)
    .filter(word => /^\p{Lu}/u.test(word))
    .map(word => word[0])
    .join('');
  return initials.length >= 2 && initials === match[2].replace(/[^\p{Lu}]/gu, '');
}

function predicateWords(statement) {
  const words = [];
  const isVerbal = word => /ed$/u.test(word) || IRREGULAR_FORMS.has(word);
  // A simple past that shares its form with the passive participle ("built",
  // "led", "made") is a modifier before a passive preposition ("a platform,
  // built on AWS", "a team led by the CTO"), so only then does it warn.
  const takesObject = (word, next) => DRIFT_OBJECT_OPENERS.has(next)
    || (DRIFT_SIMPLE_PASTS.has(word) && !(DRIFT_SAME_FORM_PASTS.has(word) && DRIFT_PASSIVE_PREPOSITIONS.has(next)));
  const text = stripListMarker(statement);
  const label = text.match(/^([^,;:.!?]{1,60}):\s+(?=\S)/u);
  if (label) {
    const [first] = driftWords(label[1]);
    if (first && isVerbal(first)) words.push({ word: first, certain: true });
  }
  scopeClauses(label ? text.slice(label[0].length) : text).forEach((clause, index) => {
    let tokens = driftWords(clause);
    while (tokens.length && (/^(?:i|we)$/u.test(tokens[0]) || /^\p{L}+ly$/u.test(tokens[0]))) tokens = tokens.slice(1);
    if (tokens[0] === 'to' && tokens.length > 1) tokens = tokens.slice(1);
    const [first, next] = tokens;
    if (!first || DRIFT_FUNCTION_WORDS.has(first) || !/\p{L}/u.test(first)) return;
    if (opensWithDefinedTerm(clause)) return;
    // The statement-initial word always counts. It blocks when it reads as a
    // verb (a past or "-ing" form, or any word before an object opener:
    // "Lead the migration"); otherwise it may be an opening modifier from the
    // JD ("Scalable ETL pipeline built in Python"), so it warns.
    if (index === 0) words.push({ word: first, certain: isVerbal(first) || /ing$/u.test(first) || takesObject(first, next) });
    else if (isVerbal(first)) words.push({ word: first, certain: takesObject(first, next) });
  });
  return words;
}

/**
 * Split one `allow_swaps` entry ("used -> led") into its two sides, or return
 * null when it is not exactly two non-empty sides of words.
 */
function splitSwap(entry) {
  const parts = String(entry).split(/\s*(?:->|\u2192)\s*/u);
  if (parts.length !== 2 || parts.some(part => !driftWords(part).length)) return null;
  return parts;
}

const SWAP_FORMAT = 'allow_swaps entries must read "source word -> CV word"';

/** Parse `allow_swaps` entries ("used -> led") into source-key/target-key pairs. */
function parseSwaps(entries = [], lang = DRIFT_EN) {
  return entries.map((entry) => {
    const parts = splitSwap(entry);
    if (!parts) throw new Error(`${SWAP_FORMAT}, got: ${entry}`);
    const [from, to] = parts;
    // Every source-side word must be in the anchor: "used Kafka -> led" must
    // not apply to a bullet whose source mentions Kafka but never says "used".
    return { from: lang.words(from), to: driftKeySet(lang.words(to), lang) };
  });
}

/**
 * Detect bullets that keep their source's keywords but change what the
 * candidate did: anchored to one source statement, a word in predicate
 * position that the anchor does not contain in any inflection and no declared
 * swap allows.
 *
 * @param {string} targetText rendered document
 * @param {string} sourceText the user's source files, joined
 * @param {{allowSwaps?: string[], allowFacts?: string[], language?: 'en'|'fr'}} [options]
 *   allowFacts: single-word `allow_facts` entries, which the user has declared
 *   true wherever they appear, so they are allowed in predicate position too.
 *   language: the language of both the document and its sources (default 'en').
 * @returns {{kind: 'drift', value: string, line: string, sourceLine: string, added: string[], blocking: boolean}[]}
 */
export function bulletDriftClaims(targetText, sourceText, { allowSwaps = [], allowFacts = [], language = 'en' } = {}) {
  const lang = DRIFT_LANGUAGES[language];
  const swaps = parseSwaps(allowSwaps, lang);
  const declared = driftKeySet(allowFacts.map(fact => String(fact).trim()).filter(fact => !/\s/u.test(fact)), lang);
  const sources = sourceStatementsOf(sourceText)
    .map(stripListMarker)
    .filter(statement => !HEADING_RE.test(statement))
    .map((statement) => {
      const content = driftContentWords(statement, lang);
      const keys = driftKeySet(content, lang);
      // The keys a swap's source side is matched against. The anchor keys are
      // content words, so a source side that holds a function word ("utilisé
      // l'outil") could never match them; a language that writes its swaps
      // that way matches against every word instead. Anchor scoring keeps
      // `keys`, so a shared function word still links nothing.
      return { statement, keys, swapKeys: lang.swapFunctionWords ? driftKeySet(lang.words(statement), lang) : keys };
    })
    .filter(source => source.keys.size);
  if (!sources.length) return [];

  const claims = [];
  for (const bullet of renderedBullets(targetText)) {
    for (const statement of factStatements(bullet).map(stripListMarker)) {
      const content = [...new Set(driftContentWords(statement, lang))];
      if (!content.length) continue;
      const predicates = lang.predicates(statement);
      // Anchor: the source statement sharing the most distinct content words.
      // Two shared words, or every word of a one-word statement: the
      // threshold the scope and authorship checks above use to link entries.
      const required = Math.min(2, content.filter(word => !lang.linkNeutral.has(word)).length);
      // Shared words are counted without the bullet's own predicate words: a
      // source that shares the verb under test ("Led ...") must not score on
      // it, tie in as an anchor and then vouch for that verb. The threshold
      // above still counts the whole bullet, so dropping the verb never lets
      // one shared tool name link a bullet on its own.
      const predicateSet = new Set(predicates.map(({ word }) => word));
      const linking = content.filter(word => !lang.linkNeutral.has(word) && !predicateSet.has(word));
      // Ties keep every tied statement: which one is "the" anchor would
      // otherwise depend on the order of cv.md, and a word any of them
      // supports is supported.
      let anchors = [];
      let best = 0;
      for (const source of sources) {
        const shared = linking.filter(word => hasKey(source.keys, word, lang)).length;
        if (shared > best) { best = shared; anchors = [source]; } else if (shared === best && shared) anchors.push(source);
      }
      if (!anchors.length || !required || best < required) continue;
      const allowedBy = (anchor, word) => hasKey(anchor.keys, word, lang) || hasKey(declared, word, lang)
        || swaps.some(swap => hasKey(swap.to, word, lang) && swap.from.every(fromWord => hasKey(anchor.swapKeys, fromWord, lang)));
      const unsupported = predicates
        .filter(({ word }) => !anchors.some(anchor => allowedBy(anchor, word)));
      if (!unsupported.length) continue;
      claims.push({
        kind: 'drift',
        value: normalizeFact(statement),
        line: statement,
        sourceLine: anchors[0].statement,
        added: [...new Set(unsupported.map(({ word }) => word))],
        blocking: unsupported.some(({ certain }) => certain),
        // Only a non-English finding names its language, so an English one is
        // the object it always was.
        ...(language === 'en' ? {} : { language }),
      });
    }
  }
  return claims.filter((claim, index, all) => (
    all.findIndex(other => other.value === claim.value) === index
  ));
}

/** Remediation text for a drift finding, shared by assertFacts and the CLI. */
export function driftClaimAdvice({ added = [], sourceLine = '', language = 'en' }) {
  // The source bullet's own verb, not its first content word: a labelled
  // source ("Billing: Used Kafka ...") would otherwise suggest a swap on a noun.
  const anchorWord = DRIFT_LANGUAGES[language].predicates(sourceLine)[0]?.word ?? 'source word';
  const swap = `"${anchorWord} -> ${added[0] ?? 'cv word'}"`;
  return `the CV opens a clause with ${added.map(word => `"${word}"`).join(', ')}, which its source bullet does not use. ` +
    'Keep the source\'s verb, or, if the new word is true for this work, add it to cv.md ' +
    `or declare the swap in allow_swaps in config/cv-facts.json (e.g. ${swap})`;
}


// Simplified Chinese (#5290). The English path above assumes space-delimited
// words at every step: the opening verb is the first letter run, statements end
// at ". ", clauses split on "and", and entries link on shared words. Chinese
// has no spaces, so the first letter run is the whole clause up to the next
// punctuation mark and no step above can read it. Each step therefore has a
// Chinese counterpart below, and `SCOPE_PROFILES` picks the set by language.
//
// The tiers mean what the English ones mean. Left out on purpose, like
// `driven`: 推动/推进, which read as causation ("推动了转化率提升") as often as
// ownership, and 管理, which is as often the noun (项目管理) as the verb.
const ZH_SCOPE_VERB_TIERS = new Map([
  // Tier 1 — participation.
  ['参与', 1], ['协助', 1], ['配合', 1], ['支持', 1], ['贡献', 1], ['辅助', 1],
  // Tier 2 — execution.
  ['开发', 2], ['实现', 2], ['设计', 2], ['搭建', 2], ['构建', 2], ['完成', 2], ['编写', 2],
  // Tier 3 — ownership.
  ['主导', 3], ['负责', 3], ['牵头', 3], ['带领', 3], ['领导', 3], ['统筹', 3], ['主持', 3],
  ['独立完成', 3], ['独立开发', 3], ['独立负责', 3], ['从零搭建', 3], ['从0到1', 3], ['从零到一', 3],
]);
// Longest first, so 独立完成 wins over 完成 and 独立负责 over 负责.
const ZH_SCOPE_VERBS = [...ZH_SCOPE_VERB_TIERS.keys()].sort((a, b) => b.length - a.length);
const ZH_SCOPE_VERB_RE = new RegExp(`(?:${ZH_SCOPE_VERBS.join('|')})[了过]?`, 'gu');
// First-person prose opens with the subject, as in English (SUBJECT_PRONOUN_RE).
const ZH_SUBJECT_RE = /^(?:我们|我|本人)/u;
// Adverbs a Chinese CV puts before the verb: 主要负责, 深度参与, 全程主导.
// Left in, 深度参与 opened with no known verb, so as a source it ranked as
// unranked and vouched for 主导 on the same item. 独立 is not here: it is part
// of the tier-3 verbs (独立完成, 独立负责).
const ZH_ADVERB_RE = /^(?:主要|深度|全程|全面|积极|具体|核心|曾经|曾|成功|共同)+/u;
// A clause split at a comma can open with a coordinator: "，并主导了重构".
const ZH_CONNECTOR_RE = /^(?:并且|并|同时|以及)/u;
// The same two characters are a noun when a person or product suffix follows:
// 负责人, 设计师, 开发者, 设计稿, 领导力. A noun opening a line claims no scope.
// 人 is that suffix only when it does not open the object: 主导人工智能平台,
// 负责人员招聘 and 支持人力资源系统 are the verb.
const ZH_VERB_AS_NOUN_RE = /^(?:人(?![工员事力才脸机])|[师者稿力])/u;
// Particles dropped before object tokens are built, so 计费系统的迁移 and
// 计费系统迁移 read as the same item.
const ZH_PARTICLE_RE = /[的了和与及等]/gu;

// stripMarkup applies NFKC, which folds the full-width ！？；，： to their ASCII
// forms (but not 。 or 、), so every pattern below lists both.

/** Split a Chinese document into statements: 。！？；, newlines, and the block breaks stripMarkup leaves. */
function zhFactStatements(text) {
  const withLineBoundaries = String(text ?? '').replace(/\r?\n+/g, '。');
  return stripMarkup(withLineBoundaries)
    // A period ends a statement only before a space or the end, as in
    // factStatements, so a decimal (3.5) stays inside its statement.
    .split(/[。！？；!?;]+|[.．](?:\s+|$)/u)
    .map(statement => statement.trim())
    .filter(Boolean);
}

// A coordinator joins two verbs without a comma too: 参与A并主导B. It splits
// only before a scope verb, and 并 not after 合/兼/吞, so 合并, 并发 and 并行
// stay whole.
const ZH_CLAUSE_SPLIT_RE = new RegExp(
  `\\s*[，、：,:]\\s*|(?:并且|(?<![合兼吞])并|同时|以及)(?=${ZH_SCOPE_VERBS.join('|')})`,
  'u',
);

/** Split a Chinese statement into clauses at ，、： and at a coordinator before a scope verb (并主导…). */
function zhScopeClauses(statement) {
  return String(statement ?? '')
    .split(ZH_CLAUSE_SPLIT_RE)
    .map(clause => clause.trim().replace(ZH_CONNECTOR_RE, '').trim())
    .filter(Boolean);
}

/** A Chinese clause with its list marker, subject and leading adverbs removed, so it opens with the verb. */
function zhClauseHead(clause) {
  return stripListMarker(clause).replace(ZH_SUBJECT_RE, '').replace(ZH_ADVERB_RE, '').trim();
}

/** The opening verb of a Chinese clause by longest prefix, with its tier, or null. */
function zhOpeningScopeVerb(clause) {
  const text = zhClauseHead(clause);
  const verb = ZH_SCOPE_VERBS.find(candidate => text.startsWith(candidate));
  if (!verb || ZH_VERB_AS_NOUN_RE.test(text.slice(verb.length))) return null;
  return { verb, tier: ZH_SCOPE_VERB_TIERS.get(verb) };
}

/** sourceClauseTier for Chinese: a heading takes its strongest verb, a clause its opening verb. */
function zhSourceClauseTier(clause, heading) {
  const text = stripListMarker(clause).replace(HEADING_RE, '');
  if (heading) {
    return Math.max(0, ...ZH_SCOPE_VERBS.filter(verb => text.includes(verb)).map(verb => ZH_SCOPE_VERB_TIERS.get(verb)));
  }
  return zhOpeningScopeVerb(text)?.tier ?? Infinity;
}

/**
 * Object tokens of a Chinese clause: Han character bigrams, plus the Latin
 * tool and product names a Chinese CV keeps in Latin script (Kafka, K8s).
 * Scope verbs and particles are cut out first and break a run, so a bigram
 * never spans them and a tier word cannot link two entries.
 */
function zhScopeObjectTokens(text) {
  const rest = normalizeFact(zhClauseHead(text))
    .replace(ZH_SCOPE_VERB_RE, ' ')
    .replace(ZH_PARTICLE_RE, ' ');
  const latin = (rest.match(/[a-z0-9][a-z0-9+#./-]*/gu) ?? [])
    .map(token => token.replace(/[./-]+$/u, ''))
    .filter(token => token.length >= 2 && /[a-z]/u.test(token) && !ATTRIBUTION_STOP_WORDS.has(token));
  const bigrams = [];
  for (const [run] of rest.matchAll(/\p{Script=Han}{2,}/gu)) {
    for (let index = 0; index + 2 <= run.length; index++) bigrams.push(run.slice(index, index + 2));
  }
  return [...latin, ...bigrams];
}

/**
 * Whether the tokens a Chinese bullet shares with a source clause are enough
 * to ACCUSE: three shared bigrams, or one shared Latin name plus one bigram.
 *
 * One bigram is about one Chinese word, and unrelated items share one all the
 * time (计费系统 / 日志系统 share 系统), so one is never enough. Three bigrams
 * are about two words, the English threshold. There is no short-bullet
 * exception as in English: a two- or three-character object is usually a
 * generic noun (系统, 数据库), and a missed catch is the safe direction.
 * Vouching stays at one shared token, as in English.
 */
function zhScopeAccuses(shared) {
  const latin = shared.filter(token => !/\p{Script=Han}/u.test(token)).length;
  const bigrams = shared.length - latin;
  return bigrams >= 3 || (latin >= 1 && bigrams >= 1);
}

// The Chinese counterparts of ADOPTION_CHECKS, paired the same way: the
// wording to catch, and a loose lemma that counts as evidence for it.
const ZH_ADOPTION_CHECKS = [
  { target: /被[^，。；,;]{0,12}采用|全面推广|推广至/gu, source: /采用|推广|落地/u },
  { target: /全公司|全集团|公司级|全员/gu, source: /全公司|全集团|公司级|全员|公司范围/u },
  { target: /日活|月活|\bDAU\b|\bMAU\b/giu, source: /日活|月活|\bDAU\b|\bMAU\b/iu },
  // Evidence has to state reach. 服务 or 用户 alone matched 微服务, 服务端 and
  // 用户增长, which almost every engineering cv.md contains, and so does a
  // window across a conjunction (微服务拆分和用户增长).
  {
    target: /服务[^，。；,;]{0,10}用户/gu,
    source: /(?:(?<!微)服务|覆盖)[^，。；,;和与及]{0,10}用户|用户(?:量|规模|数)|[\d万千百亿]+(?:名|位)?用户/u,
  },
  { target: /成为[^，。；,;]{0,8}标准/gu, source: /标准|规范/u },
];

// French (#8696). Space-delimited like English, so the statement and clause
// split, the opening-verb rule and the token overlap keep the English shape;
// what changes is the lexicon and the morphology around the verb. French
// writes a CV bullet with a past participle ("Dirigé la migration"), an
// infinitive ("Piloter la migration") or the first person ("J'ai piloté la
// migration"), and the same word is a noun as often as a verb (le pilote, la
// porte, le conduit, l'aide), so a bare present form counts as a verb only
// before an object.
//
// The verbs are matched with their accents: dirigé is the participle and
// dirige the present, and folding the accent would merge the two. Object
// tokens are accent-folded, so cv.md written without accents still links.
//
// The tiers mean what the English ones mean, and the same words are left out
// on purpose: "développé", "géré" and "assuré" stay unranked, so a source
// that says them supports a claim instead of capping it (the English
// "Developed" and "Managed"). "Direction", "gestion" and "pilotage" are
// nouns, not verbs.
const frParticiples = stem => [`${stem}é`, `${stem}ée`, `${stem}és`, `${stem}ées`];
const frVerbForms = stem => [...frParticiples(stem), `${stem}er`];
const FR_VERB_FORMS = [
  // Tier 1 — participation. Someone else owned the outcome.
  [1, [...frVerbForms('particip'), ...frVerbForms('contribu'), ...frVerbForms('aid'), ...frVerbForms('collabor'),
    'soutenir', 'soutenu', 'soutenue', 'soutenus', 'soutenues']],
  // Tier 2 — execution. Did the work, without claiming the mandate.
  [2, [...frVerbForms('implément'), 'construire', 'construit', 'construite', 'construits', 'construites',
    'concevoir', 'conçu', 'conçue', 'conçus', 'conçues']],
  // Tier 3 — ownership. Claims the mandate as well as the work.
  [3, [...frVerbForms('dirig'), ...frVerbForms('pilot'), ...frVerbForms('men'), ...frVerbForms('port'),
    ...frVerbForms('supervis'), ...frVerbForms('fond'), ...frVerbForms('architectur'), 'conduire']],
];
// Present forms that are also a noun: they open a verb only before an object.
const FR_PRESENT_FORMS = [
  [1, ['participe', 'contribue', 'aide', 'collabore', 'soutient']],
  [2, ['implémente', 'conçois', 'conçoit']],
  [3, ['dirige', 'pilote', 'mène', 'porte', 'supervise', 'fonde', 'conduit']],
];
const FR_VERB_TIERS = new Map(FR_VERB_FORMS.flatMap(([tier, forms]) => forms.map(form => [form, tier])));
const FR_PRESENT_TIERS = new Map(FR_PRESENT_FORMS.flatMap(([tier, forms]) => forms.map(form => [form, tier])));

// "mené à bien" carries out the work, "mené à 40 % de hausse" is a result, and
// "porté par l'équipe" / "dirigé par X" is somebody else acting: only the
// first is an ownership claim, the way "led to" is not in English.
const FR_CAUSAL_VERB_RE = /^(?:mené|menée|menés|menées|mener|mène|porté|portée|portés|portées|porter|porte|conduit|conduire)$/u;
const FR_PASSIVE_RE = /^(?:par|vers)(?![\p{L}])/u;
const FR_CAUSAL_RE = /^(?:à|au|aux|sur)(?![\p{L}])/u;
const FR_CARRIED_OUT_RE = /^à\s+bien(?![\p{L}])/u;
const FR_OBJECT_OPENER_RE = /^(?:(?:le|la|les|un|une|des|du|mon|ma|mes|notre|nos|ce|cet|cette|ces)(?![\p{L}])|l'|d'|\d)/u;
// "du", "des" and "d'" are left out of what opens the object of a bare present
// form: a noun takes them as readily ("Pilote du projet de migration", the
// project's pilot), the way the drift check leaves them out.
const FR_PRESENT_OBJECT_RE = /^(?:(?:le|la|les|un|une|mon|ma|mes|notre|nos|ce|cet|cette|ces)(?![\p{L}])|l'|\d)/u;
const FR_PARTICIPATION_OBJECT_RE = /^(?:à|au|aux)(?![\p{L}])/u;

// Verbs that name something the candidate built or delivered, followed by a
// marker that nobody else was involved: "livré seul", "développé en
// autonomie". The marker makes it an ownership claim, the way 独立完成 is.
const FR_SOLO_VERB = '(?:livr[ée]|d[ée]velopp[ée]|r[ée]alis[ée]|con[çc]u|construit|cr[ée][ée]|d[ée]ploy[ée]|cod[ée]|[ée]crit|impl[ée]ment[ée]|automatis[ée]|int[ée]gr[ée]|refondu|mis\\s+en\\s+(?:place|œuvre|oeuvre))(?:e|s|es)?';
const FR_SCOPE_PHRASES = [
  [new RegExp(`^${FR_SOLO_VERB}\\s+(?:enti[eè]rement\\s+)?(?:seule?s?|en\\s+(?:totale\\s+)?autonomie|de\\s+bout\\s+en\\s+bout)(?![\\p{L}])`, 'u'), 3],
  [/^(?:pris(?:e|es)?|prendre)\s+en\s+charge(?![\p{L}])(?!\s+par(?![\p{L}]))/u, 3],
  [/^(?:mis(?:e|es)?|mettre)\s+en\s+(?:place|œuvre|oeuvre)(?![\p{L}])(?!\s+par(?![\p{L}]))/u, 2],
];
// "J'ai été responsable de la facturation". Read before the subject is
// stripped, since the verb "été" is what separates this from a title line
// ("Responsable de la facturation"), which claims nothing.
const FR_RESPONSIBLE_RE = /^(?:j'(?:ai\s+été|étais)|nous\s+(?:avons\s+été|étions)|je\s+(?:suis|étais))\s+(?:le\s+|la\s+)?(?:seule?\s+)?responsable\s+(?:(?:de|du|des)(?![\p{L}])|d')/u;
// Phrases a source uses for participation that no single word carries.
const FR_SCOPE_PHRASE_TIERS = [
  [/^(?:travaillé|travailler)\s+sur(?![\p{L}])/u, 1],
  [/^(?:fait|faisais)\s+partie\s+(?:de|du|des)(?![\p{L}])/u, 1],
  [/^membre\s+(?:de|du|des)(?![\p{L}])/u, 1],
];
// A heading names a role: any of these supports an ownership claim.
const FR_TITLE_NOUNS = new Set([
  'responsable', 'directeur', 'directrice', 'chef', 'lead', 'architecte', 'fondateur', 'fondatrice', 'pilote', 'manager',
]);

// First-person prose opens with the subject: "J'ai piloté", "Nous avons mené".
const FR_SUBJECT_RE = /^(?:j'(?:ai|avais)\s+|je\s+|nous\s+avons\s+|nous\s+|on\s+a\s+)/u;
const FR_ADVERB_RE = /^(?:(?:également|aussi|ensuite|notamment|principalement|activement|entièrement|totalement|pleinement|personnellement|directement|successivement|concrètement|réellement|efficacement|ainsi|puis|et)\s+)+/u;
// A clause is one work item and the verb that governs it, so a coordinator
// splits as a comma does, as in SCOPE_CLAUSE_SPLIT_RE. A coordinator starts a
// new clause only when a predicate follows it: "Aidé à la migration et au
// déploiement du système" keeps its coordinated object with "Aidé", because a
// detached fragment would otherwise vouch for a claim the source does not make.
const FR_COORDINATOR_RE = /(\s+(?:et|puis|tandis\s+que|pendant\s+que|avant\s+de|après\s+avoir|apres\s+avoir|ainsi\s+que)\s+)/iu;

/** Whether the text after a coordinator opens a new predicate, not another object. */
function frOpensPredicate(text) {
  // The typographic apostrophe is folded first: "j’ai dirigé" is the same
  // subject as "j'ai dirigé", and boards print both.
  const rest = String(text ?? '').replace(/[‘’]/gu, "'").replace(FR_ADVERB_RE, '').trim();
  if (FR_SUBJECT_RE.test(rest)) return true;
  // The supported multiword predicates are predicates too: "mis en place" and
  // "pris en charge" open a clause even though their first word is a noun as
  // often as a verb.
  if (FR_SCOPE_PHRASES.some(([phrase]) => phrase.test(rest))
    || FR_SCOPE_PHRASE_TIERS.some(([phrase]) => phrase.test(rest))) return true;
  const first = rest.split(/\s+/u)[0] ?? '';
  // The infinitive table the drift reader uses counts too ("écrire", "mettre",
  // "prendre", "conduire"), not only the -er form, and so do the participles
  // that do not end in "-é" ("écrit", "mis", "pris").
  return FR_VERB_TIERS.has(first) || FR_PRESENT_TIERS.has(first) || /(?:er|é|ée|és|ées)$/u.test(first)
    || FR_DRIFT_INFINITIVES.has(frFold(first)) || FR_DRIFT_PARTICIPLES.has(frFold(first));
}

/** Split a French statement into clauses, so a verb is weighed only against its own work item. */
function frScopeClauses(statement) {
  const clauses = [];
  for (const piece of String(statement ?? '').split(/\s*[,;:]\s*/u)) {
    const parts = piece.split(FR_COORDINATOR_RE);
    let current = parts[0] ?? '';
    for (let i = 1; i < parts.length; i += 2) {
      const next = parts[i + 1] ?? '';
      if (frOpensPredicate(next)) {
        clauses.push(current);
        current = next;
      } else {
        current += parts[i] + next;
      }
    }
    clauses.push(current);
  }
  return clauses.map(clause => clause.trim()).filter(Boolean);
}

/** A French clause with the typographic apostrophe folded and the quote marks and list marker removed, case kept. */
function frCasedClause(clause) {
  return stripListMarker(clause).replace(HEADING_RE, '')
    .replace(/[‘’]/gu, "'").replace(/^["«»“”\s]+/u, '').trim();
}

/** A French clause lower-cased, with the typographic apostrophe folded and the quote marks and list marker removed. */
function frLowerClause(clause) {
  return frCasedClause(clause).toLowerCase();
}

/** A French clause with its subject and leading adverbs removed, so it opens with the verb. */
function frClauseHead(clause) {
  return frLowerClause(clause).replace(FR_SUBJECT_RE, '').replace(FR_ADVERB_RE, '').trim();
}

/** The opening verb of a French clause with its tier, or null when it opens with none or with a noun use. */
function frOpeningScopeVerb(clause) {
  const lowered = frLowerClause(clause);
  const head = lowered.replace(FR_SUBJECT_RE, '').replace(FR_ADVERB_RE, '').trim();
  const responsible = lowered.match(FR_RESPONSIBLE_RE);
  if (responsible) return { verb: responsible[0], tier: 3 };
  for (const [pattern, tier] of FR_SCOPE_PHRASES) {
    const match = head.match(pattern);
    if (match) return { verb: match[0], tier };
  }
  const word = head.match(/^[\p{L}-]+/u)?.[0];
  if (!word) return null;
  const rest = head.slice(word.length).trimStart();
  let tier = FR_VERB_TIERS.get(word);
  if (!tier) {
    tier = FR_PRESENT_TIERS.get(word);
    if (!tier) return null;
    // After a subject pronoun the word is a verb, so "des", "du" and "d'" open
    // its object as well ("Je dirige des migrations"); bare, they leave a noun.
    const objectRe = FR_SUBJECT_RE.test(lowered) ? FR_OBJECT_OPENER_RE : FR_PRESENT_OBJECT_RE;
    if (!objectRe.test(rest) && !(tier === 1 && FR_PARTICIPATION_OBJECT_RE.test(rest))) return null;
  }
  if (FR_PASSIVE_RE.test(rest)) return null;
  if (FR_CAUSAL_VERB_RE.test(word) && FR_CAUSAL_RE.test(rest) && !FR_CARRIED_OUT_RE.test(rest)) return null;
  return { verb: word, tier };
}

/** sourceClauseTier for French: a heading takes its strongest verb or title word, a clause its opening verb. */
function frSourceClauseTier(clause, heading) {
  if (heading) {
    const words = frLowerClause(clause).match(/[\p{L}]+/gu) ?? [];
    return Math.max(0, ...words.map(word => (FR_TITLE_NOUNS.has(word) ? 3
      : FR_VERB_TIERS.get(word) ?? FR_PRESENT_TIERS.get(word) ?? 0)));
  }
  const head = frClauseHead(clause);
  for (const [pattern, tier] of FR_SCOPE_PHRASE_TIERS) {
    if (pattern.test(head)) return tier;
  }
  return frOpeningScopeVerb(clause)?.tier ?? Infinity;
}

/** Lower-case a French text and remove its accents, so "système" and "systeme" are one token. */
function frFold(text) {
  return String(text ?? '').toLowerCase().replace(/[‘’]/gu, "'")
    .replace(/œ/gu, 'oe').replace(/æ/gu, 'ae').normalize('NFD').replace(/\p{M}+/gu, '');
}

// Function words of three or more letters. attributionTokens only knows the
// English ones, and a shared "pour" or "dans" must not link two entries.
const FR_STOP_WORDS = new Set([
  'les', 'des', 'une', 'aux', 'est', 'sont', 'ont', 'qui', 'que', 'dont', 'par', 'pour', 'dans', 'avec', 'sans',
  'sous', 'sur', 'vers', 'chez', 'entre', 'depuis', 'pendant', 'avant', 'apres', 'lors', 'afin', 'selon', 'via',
  'mais', 'donc', 'car', 'ainsi', 'aussi', 'comme', 'tout', 'tous', 'toute', 'toutes', 'plus', 'moins', 'tres',
  'cette', 'ces', 'ses', 'son', 'leur', 'leurs', 'mon', 'mes', 'notre', 'nos', 'votre', 'vos', 'nous', 'vous',
  'elle', 'ils', 'elles', 'cet', 'ete', 'etre', 'avoir', 'ai', 'avons', 'avait', 'avais', 'etais',
  'egalement', 'ensuite', 'notamment', 'puis', 'responsable', 'seul', 'seule', 'seuls', 'seules', 'autonomie',
]);
const FR_VERB_TOKENS = new Set([...FR_VERB_TIERS.keys(), ...FR_PRESENT_TIERS.keys()].map(frFold));

/**
 * Object tokens of a French clause: its content words, accent-folded and with
 * a plural "s" or "x" dropped, scope verbs and function words removed. Scope
 * verbs are removed so a tier word cannot link two entries.
 */
function frScopeObjectTokens(text) {
  // A verb phrase ("mise en place", "livré seul") is a scope verb too, and
  // its words must not link two entries either.
  const head = frClauseHead(text);
  const verb = frOpeningScopeVerb(text)?.verb;
  // A function word is filtered as written, and again once folded: folding
  // "depuis" to "depui" would otherwise let it link two unrelated entries.
  const isNoise = token => FR_STOP_WORDS.has(token) || FR_VERB_TOKENS.has(token);
  return frFold(verb && head.startsWith(verb) ? head.slice(verb.length) : head)
    .split(/[^\p{L}\p{N}+#./-]+/u)
    .map(token => token.replace(/[./-]+$/u, ''))
    .filter(token => !isNoise(token))
    .map(token => (token.length >= 5 && /[sx]$/u.test(token) ? token.slice(0, -1) : token))
    .filter(token => token.length >= 3 && /\p{L}/u.test(token) && !isNoise(token));
}

// The French counterparts of ADOPTION_CHECKS, paired the same way: the wording
// to catch, and a loose lemma that counts as evidence for it. JavaScript's \b
// is ASCII-only, so a letter boundary is spelled out.
const FR_B = '(?<![\\p{L}\\p{N}])';
const FR_ORG = "(?:entreprise|organisation|soci[eé]t[eé]|groupe|bo[iî]te)";
const FR_ART = "(?:l['’]\\s*|la\\s+)";
// Evidence of reach beyond one team. Deliberately loose, like the English
// side: it can only silence a claim.
const FR_REACH_EVIDENCE = new RegExp(
  `${FR_B}(?:toute\\s+${FR_ART}${FR_ORG}|l['’]\\s*ensemble\\s+de\\s+${FR_ART}${FR_ORG}|[àa]\\s+l['’]\\s*[ée]chelle|${FR_ORG}\\s+enti[eè]re|` +
  `(?:company|org(?:ani[sz]ation)?)[-\\s]?wide|transvers\\p{L}*|tous\\s+les\\s+(?:services|d[ée]partements|[ée]quipes|pays|sites))`, 'iu',
);
// "déployé dans" alone is usually an environment ("déployé dans le cloud"),
// so the claim needs a reach after it: a client, several places, all of them.
const FR_DEPLOY_REACH = "(?:chez|aupr[eè]s\\s+de|dans\\s+(?:toutes|toute|tous|tout|l['’]\\s*ensemble|plusieurs|\\d+|les\\s+(?:[\\p{L}-]+\\s+){0,2}(?:[ée]quipes|services|filiales|pays|sites|[ée]tablissements|agences)))";
const FR_USAGE_EVIDENCE = new RegExp(
  `${FR_B}adopt|${FR_B}(?:(?:utilis|d[ée]ploy)[ée](?:e|s|es)?|repris(?:e|es)?)\\s+(?:par(?!\\p{L})|chez(?!\\p{L})|aupr[eè]s(?!\\p{L}))`, 'iu',
);
const FR_ADOPTION_CHECKS = [
  {
    target: new RegExp(`${FR_B}utilis[ée](?:e|s|es)?\\s+(?:quotidiennement|tous\\s+les\\s+jours|chaque\\s+jour|au\\s+quotidien)`, 'giu'),
    source: new RegExp(`${FR_B}(?:quotidien|journalier|tous\\s+les\\s+jours|chaque\\s+jour)`, 'iu'),
  },
  {
    target: new RegExp(
      `${FR_B}(?:(?:dans|par|[àa]\\s+travers|au\\s+sein\\s+de)\\s+(?:toute\\s+${FR_ART}|l['’]\\s*ensemble\\s+de\\s+${FR_ART})|` +
      `[àa]\\s+l['’]\\s*[ée]chelle\\s+de\\s+(?:toute\\s+)?${FR_ART})${FR_ORG}`, 'giu',
    ),
    source: FR_REACH_EVIDENCE,
  },
  { target: new RegExp(`${FR_B}adopt[ée](?:e|s|es)?\\s+par(?!\\p{L})`, 'giu'), source: new RegExp(`${FR_B}adopt`, 'iu') },
  { target: new RegExp(`${FR_B}utilis[ée](?:e|s|es)?\\s+par(?!\\p{L})`, 'giu'), source: FR_USAGE_EVIDENCE },
  { target: new RegExp(`${FR_B}repris(?:e|es)?\\s+par(?!\\p{L})`, 'giu'), source: FR_USAGE_EVIDENCE },
  {
    target: new RegExp(`${FR_B}d[ée]ploy[ée](?:e|s|es)?\\s+${FR_DEPLOY_REACH}`, 'giu'),
    source: new RegExp(`${FR_B}adopt|${FR_B}d[ée]ploy[ée](?:e|s|es)?\\s+${FR_DEPLOY_REACH}|${FR_B}d[ée]ploiement\\s+${FR_DEPLOY_REACH}`, 'iu'),
  },
  {
    target: new RegExp(`${FR_B}(?:devenu(?:e|s|es)?\\s+(?:le\\s+|la\\s+|un\\s+|une\\s+)?(?:standard|norme)|standard\\s+(?:dans|au\\s+sein\\s+de|chez|pour\\s+toute))`, 'giu'),
    source: new RegExp(`${FR_B}(?:standard|norme|normalis|uniformis)`, 'iu'),
  },
];

// SOURCE-ANCHORED BULLET DRIFT in French. The check anchors each bullet to one
// source statement and blocks a word in predicate position that the anchor does
// not hold in any inflection (see bulletDriftClaims), so it needs four things
// per language, and the French ones are below: the words to cut a text into
// (accent-folded, elisions split: "l'outil" is "l" and "outil"), the closed
// class, the keys two inflections of one word share, and which words are in
// predicate position.
//
// French inflection is suffix-driven, so the keys are the word and the stems
// left by each common suffix: "piloté", "piloter", "pilote" and "pilotage" all
// share "pilot". A stem that is too eager only vouches for a verb the source
// does not hold, which is the safe direction. An irregular participle is
// folded onto its infinitive first ("mis" → "mettre").
const FR_DRIFT_FUNCTION_WORDS = new Set([
  'le', 'la', 'les', 'l', 'un', 'une', 'des', 'du', 'de', 'd', 'au', 'aux', 'a', 'en', 'dans', 'sur', 'sous', 'par',
  'pour', 'avec', 'sans', 'chez', 'vers', 'entre', 'contre', 'depuis', 'pendant', 'avant', 'apres', 'lors', 'selon',
  'via', 'afin', 'et', 'ou', 'ni', 'mais', 'donc', 'car', 'que', 'qu', 'qui', 'quoi', 'dont', 'ce', 'cet', 'cette',
  'ces', 'se', 's', 'sa', 'son', 'ses', 'leur', 'leurs', 'mon', 'ma', 'mes', 'notre', 'nos', 'votre', 'vos', 'ne',
  'n', 'pas', 'plus', 'moins', 'tres', 'tout', 'tous', 'toute', 'toutes', 'y', 'il', 'elle', 'ils', 'elles', 'on',
  'je', 'j', 'tu', 'nous', 'vous', 'me', 'm', 'te', 't', 'lui', 'eux', 'est', 'sont', 'etait', 'etaient', 'ete',
  'etre', 'ai', 'as', 'avons', 'avez', 'ont', 'avait', 'avaient', 'eu', 'avoir', 'comme', 'ainsi', 'aussi',
  'egalement', 'ensuite', 'puis', 'encore', 'deja', 'meme', 'autre', 'autres', 'chaque', 'plusieurs', 'quelques',
  'ceux', 'celui', 'celle', 'celles', 'lorsque', 'quand', 'si',
]);
const FR_DRIFT_IRREGULAR = new Map(Object.entries({
  mis: 'mettre', mise: 'mettre', mises: 'mettre', pris: 'prendre', prise: 'prendre', prises: 'prendre',
  fait: 'faire', faite: 'faire', faits: 'faire', faites: 'faire', conduit: 'conduire', conduite: 'conduire',
  construit: 'construire', construite: 'construire', construits: 'construire', construites: 'construire',
  concu: 'concevoir', concue: 'concevoir', concus: 'concevoir', concues: 'concevoir', conception: 'concevoir',
  ecrit: 'ecrire', ecrite: 'ecrire', ecrits: 'ecrire', ecrites: 'ecrire',
  soutenu: 'soutenir', soutenue: 'soutenir', soutenus: 'soutenir', soutenues: 'soutenir',
  obtenu: 'obtenir', obtenue: 'obtenir', obtenus: 'obtenir', devenu: 'devenir', devenue: 'devenir',
  permis: 'permettre', reduit: 'reduire', reduite: 'reduire', produit: 'produire', produite: 'produire',
  introduit: 'introduire', introduite: 'introduire', resolu: 'resoudre', resolue: 'resoudre',
  compris: 'comprendre', comprise: 'comprendre', appris: 'apprendre', repris: 'reprendre', reprise: 'reprendre',
  entrepris: 'entreprendre', entreprise: 'entreprendre', mene: 'mener', menee: 'mener',
}));
const FR_DRIFT_SUFFIXES = [
  'issements', 'issement', 'ations', 'ation', 'ements', 'ement', 'ages', 'age', 'eurs', 'eur', 'euses', 'euse',
  'ions', 'ion', 'ees', 'ee', 'es', 'er', 're', 'ez', 'ons', 'ent', 'ant', 'ais', 'ait', 'e', 's', 'x', 'u', 'i', 't',
];

/** The comparison keys of one folded French word: itself and the stem each common suffix leaves. */
const FR_DRIFT_KEY_CACHE = new Map();
function frDriftKeys(raw) {
  // Folded here too: an allow_facts entry reaches this as the user typed it.
  const word = frFold(raw);
  const cached = FR_DRIFT_KEY_CACHE.get(word);
  if (cached) return cached;
  const keys = new Set();
  for (const form of [word, FR_DRIFT_IRREGULAR.get(word)].filter(Boolean)) {
    keys.add(form);
    for (const suffix of FR_DRIFT_SUFFIXES) {
      if (form.endsWith(suffix) && form.length - suffix.length >= 3) keys.add(form.slice(0, -suffix.length));
    }
  }
  FR_DRIFT_KEY_CACHE.set(word, keys);
  return keys;
}

/** Lower-cased, accent-folded word tokens of a French statement, in order; an elision is split off. */
function frDriftWords(text) {
  return (frFold(text).replace(/'/gu, ' ').match(/[\p{L}\p{N}][\p{L}\p{N}+#.-]*/gu) ?? [])
    .map(word => word.replace(/[.-]+$/u, ''))
    .filter(Boolean);
}

// Participles that do not end in "-é". Only these forms of FR_DRIFT_IRREGULAR
// are participles: "conception" and "entreprise" are nouns.
const FR_DRIFT_PARTICIPLES = new Set([
  'mis', 'pris', 'fait', 'conduit', 'construit', 'concu', 'concus', 'ecrit', 'soutenu', 'soutenus', 'obtenu', 'obtenus',
  'devenu', 'devenus', 'permis', 'reduit', 'produit', 'introduit', 'resolu', 'resolus', 'compris', 'appris', 'repris',
  'entrepris',
]);
// "-ité" and "-été" end a noun (qualité, sécurité, société), not a participle.
const FR_DRIFT_NOUN_ENDING_RE = /(?:ité|été|eté)s?$/u;
// Infinitives beside the "-er" ones: the verbs of FR_DRIFT_IRREGULAR, whose
// participle ("écrit") the table folds onto them ("écrire").
const FR_DRIFT_INFINITIVES = new Set(FR_DRIFT_IRREGULAR.values());
// What a noun takes as its complement. A participle before one of these is
// more likely a noun that ends like one ("Marché du paiement") than a verb:
// a verb takes its adjuncts with "en", "avec", "pour", "sur".
const FR_DRIFT_COMPLEMENT_OPENERS = new Set(['de', 'du', 'des', 'd']);

// What opens a direct object. "du", "des" and "d'" are left out: a noun takes
// them as readily as a verb does ("Gestion du projet", "Suivi des incidents"),
// the way an English preposition after "-ed" does.
const FR_DRIFT_OBJECT_OPENERS = new Set([
  'le', 'la', 'les', 'l', 'un', 'une', 'mon', 'ma', 'mes', 'notre', 'nos', 'ce', 'cet', 'cette', 'ces',
]);
const FR_DRIFT_SUBJECTS = new Set(['j', 'je', 'nous']);
const FR_DRIFT_AUXILIARIES = new Set(['ai', 'avons', 'avais', 'avions']);
// "-ment" adverbs open a clause as in English "-ly": "Activement piloté ...".
// Nouns end the same way ("Développement", "Déploiement", "Encadrement"), so a
// "-ment" word is an adverb only when it is a known one (the list of
// FR_ADVERB_RE) or a verb or a subject follows it.
const FR_DRIFT_ADVERB_RE = /^\p{L}+ment$/u;
const FR_DRIFT_KNOWN_ADVERBS = new Set([
  'egalement', 'notamment', 'principalement', 'activement', 'entierement', 'totalement', 'pleinement',
  'personnellement', 'directement', 'successivement', 'concretement', 'reellement', 'efficacement',
]);
// What follows "par" in a manner or sequence phrase, not an agent: "par
// étapes", "par la suite", "par ailleurs", "par exemple", "par défaut".
const FR_DRIFT_MANNER_PHRASES = new Set([
  'etapes', 'etape', 'iterations', 'iteration', 'phases', 'phase', 'lots', 'lot', 'increments', 'increment',
  'paliers', 'palier', 'vagues', 'vague', 'sprints', 'sprint', 'cycles', 'cycle', 'ailleurs', 'exemple', 'defaut',
  'la suite',
]);
const FR_DRIFT_LINK_NEUTRAL =new Set(['utilisant', 'suivant', 'concernant', 'excluant']);

/**
 * The words in predicate position in a French statement: the first word of
 * each clause, after a subject ("j'ai", "nous avons") and adverbs. The
 * statement-initial word always counts. It blocks when it reads as a verb (an
 * irregular participle, a participle with a direct object or a subject before
 * it, an infinitive before an object, or any word before an object);
 * otherwise it may be a noun the bullet opens with ("Gestion de la
 * facturation", "Marché du paiement", "Données de facturation"), so it warns.
 * A later clause counts only when it opens with a participle or an infinitive,
 * and blocks only before an object. A participle before "par" is passive
 * ("Dirigée par le prestataire") and is no predicate at all.
 *
 * A regular participle ends in "-é" as a noun does, so the suffix alone is
 * not a verdict: a masculine "-é" is a verb unless a noun complement ("de",
 * "du", "des", "d'") follows, and a feminine or plural "-ée", "-és", "-ées"
 * ("données", "idées") is one only before an object or after a subject.
 * The participle test reads the accented word, since the folded "pilote" is
 * the present and the participle "piloté" at once.
 *
 * @returns {{word: string, certain: boolean}[]}
 */
function frPredicateWords(statement) {
  const words = [];
  const isRegular = raw => /(?:é|ée|és|ées)$/u.test(raw);
  const isIrregular = raw => FR_DRIFT_PARTICIPLES.has(frFold(raw));
  // Any participle, nouns that end like one included: enough for "par".
  const isAnyParticiple = raw => isRegular(raw) || isIrregular(raw);
  // An infinitive is a verb only before an object: "premier", "dossier" and
  // "poker" end in "-er" too.
  const isInfinitive = raw => (/er$/u.test(raw) && raw.length > 4) || FR_DRIFT_INFINITIVES.has(frFold(raw));
  const opensObject = word => FR_DRIFT_OBJECT_OPENERS.has(frFold(word ?? '')) || /^\d/u.test(word ?? '');
  // What follows "par": a closed list of adverbial phrases, so that any other
  // word, a determiner or a name, stays an agent ("par le prestataire").
  // A capitalised word after "par" is a name ("par Cycle Conseil"), read before
  // the clause is lower-cased: only "par cycles" in lower case is a manner.
  const isMannerPhrase = (following, cased) => !/^\p{Lu}/u.test(cased?.[0] ?? '')
    && (FR_DRIFT_MANNER_PHRASES.has(following.slice(0, 2).map(frFold).join(' '))
      || FR_DRIFT_MANNER_PHRASES.has(frFold(following[0] ?? '')));
  const text = stripListMarker(statement);
  const label = text.match(/^([^,;:.!?]{1,60}):\s+(?=\S)/u);
  if (label) {
    const [first, afterFirst] = frLowerClause(label[1]).replace(/'/gu, ' ').match(/[\p{L}]+/gu) ?? [];
    // A "-é" label before a noun complement ("Marché du paiement mobile") is
    // more likely a noun than a verb, but it can be a verb with a partitive
    // object ("Développé des outils"), so it stays a candidate without being
    // certain: a wrong reading here warns instead of blocking.
    if (first && (isIrregular(first) || (isRegular(first) && !FR_DRIFT_NOUN_ENDING_RE.test(first)))) {
      const complement = FR_DRIFT_COMPLEMENT_OPENERS.has(frFold(afterFirst ?? ''));
      words.push({ word: frFold(first), certain: !complement });
    }
  }
  frScopeClauses(label ? text.slice(label[0].length) : text).forEach((clause, index) => {
    const tokens = text => text.replace(/'/gu, ' ').match(/[\p{L}\p{N}][\p{L}\p{N}+#.-]*/gu) ?? [];
    let raw = tokens(frLowerClause(clause));
    // The same words with their capitals, aligned with `raw` (a rare case change
    // that splits a word leaves no alignment, and no capital evidence).
    const cased = tokens(frCasedClause(clause));
    const aligned = cased.length === raw.length;
    const total = raw.length;
    let hadSubject = false;
    while (raw.length) {
      const subject = FR_DRIFT_SUBJECTS.has(frFold(raw[0]));
      const adverb = FR_DRIFT_ADVERB_RE.test(raw[0]) && (FR_DRIFT_KNOWN_ADVERBS.has(frFold(raw[0]))
        || (raw[1] !== undefined && (isAnyParticiple(raw[1]) || isInfinitive(raw[1]) || FR_DRIFT_SUBJECTS.has(frFold(raw[1])))));
      if (!subject && !adverb) break;
      raw = raw.slice(1);
      if (subject) {
        hadSubject = true;
        if (raw.length && FR_DRIFT_AUXILIARIES.has(frFold(raw[0]))) raw = raw.slice(1);
      }
    }
    const [first, next] = raw;
    if (!first) return;
    const folded = frFold(first);
    if (FR_DRIFT_FUNCTION_WORDS.has(folded) || !/\p{L}/u.test(first)) return;
    // The subject of a passive is not the candidate: "Dirigée par le prestataire".
    // "par étapes" is a manner, not an agent: "Développé par étapes un service".
    if (isAnyParticiple(first) && frFold(next ?? '') === 'par'
      && !isMannerPhrase(raw.slice(2), aligned ? cased.slice(total - raw.length + 2) : undefined)) return;
    const takesObject = opensObject(next);
    if (index === 0) {
      let certain = takesObject || (hadSubject && isAnyParticiple(first)) || isIrregular(first);
      if (!certain && isRegular(first) && !FR_DRIFT_NOUN_ENDING_RE.test(first)) {
        certain = /é$/u.test(first) && !FR_DRIFT_COMPLEMENT_OPENERS.has(frFold(next ?? ''));
      }
      words.push({ word: folded, certain });
    } else if (isAnyParticiple(first) || (isInfinitive(first) && takesObject)) {
      // "et sécurité des données" is a noun; "et audité le service" is a clause.
      if (FR_DRIFT_NOUN_ENDING_RE.test(first) && !takesObject) return;
      words.push({ word: folded, certain: takesObject });
    }
  });
  return words;
}

const DRIFT_FR = {
  // The words of an allow_swaps source side keep the closed class: "utilisé
  // l'outil" needs "l", which no anchor key set holds (anchors are content
  // words only, so a shared "l" cannot link two bullets).
  swapFunctionWords: true,
  words: frDriftWords,
  isFunctionWord: word => FR_DRIFT_FUNCTION_WORDS.has(word),
  keys: frDriftKeys,
  predicates: frPredicateWords,
  linkNeutral: FR_DRIFT_LINK_NEUTRAL,
};
const DRIFT_LANGUAGES = { en: DRIFT_EN, fr: DRIFT_FR };

// One entry per language the scope and adoption checks can read. English is
// the original path, unchanged. A language without an entry is not checked,
// and verifyFacts reports that instead of a clean pass.
const SCOPE_PROFILES = {
  en: {
    statements: factStatements,
    clauses: scopeClauses,
    openingVerb: openingScopeVerb,
    sourceTier: sourceClauseTier,
    tokens: scopeObjectTokens,
    accuses: (shared, tokens) => shared.length >= Math.min(2, tokens.length),
    adoptionChecks: ADOPTION_CHECKS,
  },
  zh: {
    statements: zhFactStatements,
    clauses: zhScopeClauses,
    openingVerb: zhOpeningScopeVerb,
    sourceTier: zhSourceClauseTier,
    tokens: zhScopeObjectTokens,
    accuses: zhScopeAccuses,
    adoptionChecks: ZH_ADOPTION_CHECKS,
  },
  fr: {
    statements: factStatements,
    clauses: frScopeClauses,
    openingVerb: frOpeningScopeVerb,
    sourceTier: frSourceClauseTier,
    tokens: frScopeObjectTokens,
    accuses: (shared, tokens) => shared.length >= Math.min(2, tokens.length),
    adoptionChecks: FR_ADOPTION_CHECKS,
  },
};

/**
 * Fold a spelled-out magnitude onto the suffix the claim set compares.
 *
 * metricClaims() builds the claim key as `<number><magnitude> <noun>`, so
 * "50 million users" and "50M users" only compare equal when both sides reach the
 * same magnitude token. normalizeClaim() lowercases the adjacent-suffix branch on
 * its own; this covers the spelled one, and leaves a number with no magnitude —
 * and a number whose trailing word is not a magnitude at all — untouched.
 *
 * @param {string} raw
 * @returns {string}
 */
function compactMagnitude(raw) {
  return raw.replace(/\s+([A-Za-z]+)$/, (whole, word) => {
    const suffix = SPELLED_MAGNITUDES.get(word.toLowerCase());
    return suffix === undefined ? whole : suffix;
  });
}

// Counts in a Chinese sentence: "拥有8年经验", "30人团队", "日均调用500万次",
// "提升3倍". COUNT_CLAIM_RE needs a noun from METRIC_NOUNS after a space;
// Chinese writes the number flush against a measure word, so none of these
// was a claim and a raised figure passed the gate (#6941).
//
// A claim is a digit run with a measure word from a closed list, with 万 and
// 亿 as magnitudes. The key keeps the number as written: "8年", "3倍", "30人"
// (人, 名 and 位 all count people), "20家". A figure with a magnitude is keyed
// without its measure word ("500万次" and "500万" are both "500万"), because a
// rewrite moves that word freely ("调用300万次" / "调用量达300万") and the
// figure is what gets inflated.
//
// Not read: a calendar year ("2021年"), an ordinal ("第3名"), a range in any
// spelling ("3-5年", "3至5年", "三到五年": neither end is a claim, so two
// spellings of one range cannot disagree), and a number glued to a Latin
// name ("Python3", "GPT-4").
const ZH_MEASURES = `年(?![级代度])|个月|人(?![${CJK_COUNTER_EXCLUSIONS.人}])|名(?![${CJK_COUNTER_EXCLUSIONS.名}])|位(?!数)|个|次(?![方元])|倍|家|项(?!目)`;
const ZH_COUNT_RE = new RegExp(
  String.raw`(?<![A-Za-z0-9.,_/#+\-–—－~～第])(?<![\d一二两三四五六七八九十]\s?[至到]\s?)(\d[\d,]*(?:\.\d+)?)\s*[+多余]?\s*(?:(百万|千万|万|亿)\s*[+多余]?\s*)?(${ZH_MEASURES})?`,
  'gu',
);
// "五年", "十余人", "二十名", "两倍": a spelled number before the measure words
// a CV counts with. 一 is left alone, as "one" is in English ("一名工程师"), and
// so are 个 and 次, which follow a numeral in ordinary words ("二次开发").
const ZH_NUMERAL_RE = new RegExp(
  String.raw`(?<![第数几十百千万亿零〇一二两三四五六七八九\d.])([二两三四五六七八九]?十[一二三四五六七八九]?|[二两三四五六七八九])(?=\s*[多余]?\s*(?:年(?![级代度])|个月|人(?![${CJK_COUNTER_EXCLUSIONS.人}])|名(?![${CJK_COUNTER_EXCLUSIONS.名}])|倍))`,
  'gu',
);
const ZH_NUMERAL_DIGITS = '一二三四五六七八九';

function zhNumeralValue(raw) {
  const digit = c => (c === '两' ? 2 : ZH_NUMERAL_DIGITS.indexOf(c) + 1);
  const ten = raw.indexOf('十');
  if (ten === -1) return digit(raw);
  return (ten === 1 ? digit(raw[0]) : 1) * 10 + (ten < raw.length - 1 ? digit(raw[ten + 1]) : 0);
}

// A plan, not a record: "未来3年", "接下来6个月", and "前3个月" in a clause that
// looks forward ("入职后前3个月将梳理现有系统"). The English rule is the same:
// a time span after "first" / "next" in a forward-looking clause is a horizon.
const ZH_FORWARD_LEAD_RE = /(?:未来|未來|今后|今後|接下来的?|接下來的?)\s*$/u;
const ZH_HORIZON_LEAD_RE = /[前头頭]\s*$/u;
const ZH_FORWARD_MARKER_RE = /将|將|计划|計劃|打算|希望|准备|準備|入职后|入職後/u;

function isZhPlanHorizon(text, index) {
  const lead = text.slice(Math.max(0, index - 6), index);
  if (ZH_FORWARD_LEAD_RE.test(lead)) return true;
  if (!ZH_HORIZON_LEAD_RE.test(lead)) return false;
  const start = Math.max(...['。', '；', '！', '？', '\n'].map(stop => text.lastIndexOf(stop, index - 1))) + 1;
  const stop = text.slice(index).search(/[。；！？\n]/);
  return ZH_FORWARD_MARKER_RE.test(text.slice(start, stop === -1 ? text.length : index + stop));
}

/**
 * Count claims written the Chinese way, as canonical keys.
 *
 * @param {string} clean - text with markup already stripped
 * @returns {string[]}
 */
const ZH_TRAD_TO_SIMP = new Map([
  ['個', '个'], ['項', '项'], ['萬', '万'], ['億', '亿'],
  ['餘', '余'], ['兩', '两'], ['幾', '几'], ['級', '级'],
]);
const ZH_TRAD_TO_SIMP_RE = /[個項萬億餘兩幾級]/gu;

function zhCountClaims(clean, { keepPlanHorizons = false, zhOwned = hanOwnedByZh(clean) } = {}) {
  const hasKana = /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(clean);
  if (!zhOwned && !hasKana) return [];
  const claims = [];
  const normalized = clean.replace(ZH_TRAD_TO_SIMP_RE, ch => ZH_TRAD_TO_SIMP.get(ch));
  const text = normalized.replace(ZH_NUMERAL_RE, numeral => String(zhNumeralValue(numeral)));
  for (const match of text.matchAll(ZH_COUNT_RE)) {
    const [, rawNumber, magnitude, measure] = match;
    if (!magnitude && !measure) continue;
    // When the lexicon owns the comparison (e.g. Japanese), extract only the
    // measures the lexicon lacks (multipliers and 万/億 magnitudes) so the
    // two paths stay disjoint by measure.
    if (!zhOwned && !magnitude && measure !== '倍') continue;
    const number = rawNumber.replace(/,/g, '');
    if (measure === '年' && !magnitude && YEAR_LIKE.test(number)) continue;
    if (!keepPlanHorizons && !magnitude && (measure === '年' || measure === '个月') && isZhPlanHorizon(text, match.index)) continue;
    const unit = magnitude ? '' : /^[人名位]$/.test(measure) ? '人' : measure;
    claims.push(`${number}${magnitude ?? ''}${unit}`);
  }
  return claims;
}

/**
 * Fold a matched noun to the canonical English noun its claim is stated in.
 *
 * Two hops, foreign form first: a lexicon entry already names an English
 * canonical, and that canonical may itself have an English synonym
 * ("personnel" -> "staff"), so both tables have to apply for a German CV's
 * count to compare equal to the English cv.md phrasing of the same fact.
 *
 * @param {string} noun lowercased surface form as it appeared
 * @returns {string}
 */
function canonicalNoun(noun) {
  const base = FOREIGN_NOUNS.get(noun) ?? noun;
  return NOUN_SYNONYMS.get(base) ?? base;
}

// A number with no unit to read it by. Two shapes make one a claim on its own:
// a magnitude ("30M ARR", "2.5 billion") and an end of a range or a change
// ("from 30 to 60", "40 → 400"). Before, both produced nothing, so "grew ARR
// to 30M" and "grew the team from 30 to 60" passed whatever the sources said,
// and in "40 → 400 deals" only the second figure was read (#53 on the fork
// audit). The key is the bare number, and any number the sources state backs
// it: with no unit there is nothing else to compare.
const BARE_NUMBER = String.raw`(?<![\p{L}\p{N}.,])\d[\d,.]*`;
const BARE_MAGNITUDE = String.raw`(?:\s?(?:${SPELLED_MAGNITUDE_ALT})\b|[kKmMbB](?![\p{L}\p{N}]))`;
const NUMBER_TOKEN_RE = new RegExp(String.raw`${BARE_NUMBER}(${BARE_MAGNITUDE})?`, 'giu');
const RANGE_END = String.raw`${BARE_NUMBER}${BARE_MAGNITUDE}?`;
// "from A to B" needs its "from": "3 to 5 years" is a span the CV and the
// source often hyphenate instead ("3-5 years"), and reading the lower end of
// one spelling and not the other would fail a truthful restatement. An arrow
// always marks a change. The unit may sit after either end: "from 20 engineers
// to 40" is the same claim as "from 20 to 40 engineers", so the words between
// the low end and "to" are captured for the high end to borrow.
const RANGE_GAP = String.raw`(?:\s*%|\s*[\p{L}][\p{L}\p{M}'’/-]*(?:\s+[\p{L}][\p{L}\p{M}'’/-]*){0,3}?)`;
const RANGE_RE = new RegExp(
  String.raw`\bfrom\s+(${RANGE_END})(${RANGE_GAP})?\s+to\s+(${RANGE_END})|(${RANGE_END})(${RANGE_GAP})?\s*(?:→|->|⟶|➔|➜|=>)\s*(${RANGE_END})`,
  'dgiu',
);

/** The claim key of a bare number token: "30M" -> "30m", "1,200." -> "1200". */
function bareNumberKey(raw) {
  return normalizeClaim(compactMagnitude(raw.replace(/[.,]+$/, '')));
}

const COVERAGE_TERM = String.raw`(?:on[-‐‑– ]call|support|coverage|monitoring|availability|uptime)`;
const COVERAGE_AMOUNT_PREFIX = String.raw`(?:\p{Sc}|\b(?:${CURRENCY_CODE_ALT}))\s?(?:\d[\d,.]*,)?|(?<![\p{L}\p{N}])%(?:\d+,)?`;
// Check for the slash first so a list like "24,24,24,..." never rescans each numeric prefix.
const ROUND_THE_CLOCK = String.raw`\b(?=24[ \t]*\/)(?<![./]|${COVERAGE_AMOUNT_PREFIX})24[ \t]*\/[ \t]*7\b(?![./]\d)`;
const COVERAGE_SCHEDULE_RE = new RegExp(
  String.raw`${ROUND_THE_CLOCK}(?=[\s-]+(?:(?:customer|operational|platform|production|technical)\s+)?${COVERAGE_TERM}\b)|` +
  String.raw`(?<=\b${COVERAGE_TERM}[ \t])${ROUND_THE_CLOCK}(?=\s*(?:$|[.,;:!?]|\b(?:and|for|in|to|with|across)\b))`,
  'giu',
);

function normalizeMetricNumbers(text) {
  return spellNumbers(text.replace(COVERAGE_SCHEDULE_RE, blankSpan));
}

const BULLET_BREAK_RE = /\n(?=[\n\u2029]|[-*+•‣◦⁃∙]\s|\d{1,2}[.)]\s)/gu;
// "\item" and template macros such as "\resumeItem" are bullets too, and "\par" starts
// a paragraph, on a line of their own or not. All are gone once the markup is stripped,
// so a blank line in front of one marks it.
const LATEX_BLOCK_RE = /\\(?:[a-zA-Z]*[iI]tem(?![a-z])|par(?![a-zA-Z]))/g;
const withoutBlockBreaks = (marked) => marked.replaceAll(BLOCK_BREAK, '\n');

/** The text the metric patterns read: markup stripped, spelled numbers as digits, unit compounds spaced. */
function metricText(text) {
  return withoutBlockBreaks(markedMetricText(text));
}

/** metricText with a BLOCK_BREAK for the newline at each blank line and new bullet. */
function markedMetricText(text) {
  // Comments go first: a line break inside "% \item ..." would end the comment.
  const marked = stripMarkup(latexBody(text).replace(LATEX_BLOCK_RE, '\n\n$&'), { keepLineBreaks: true, markBlankLines: true })
    .replace(BULLET_BREAK_RE, BLOCK_BREAK);
  // Expand only known count units in numeric compounds, then run the same
  // plan/disclosure filters as spaced counts. Product IDs remain untouched.
  return normalizeMetricNumbers(marked).replace(
    /(?<![\p{L}\p{N}-])(\d[\d,.]*)[-‑–]([\p{L}]+)(?![\p{L}])/gu,
    (whole, number, rawNoun) => {
      const noun = rawNoun.toLowerCase();
      const plural = METRIC_NOUNS.includes(noun) ? noun : METRIC_NOUNS.includes(`${noun}s`) ? `${noun}s` : null;
      return plural ? `${number} ${plural}` : whole;
    },
  );
}

/** Scores with decimals and no word next to them, in an entry about education. */
function gpaScores(clean) {
  const scores = [];
  let start = 0;
  for (const { 0: end, index } of clean.matchAll(ENTRY_END_RE)) {
    const entry = clean.slice(start, index);
    for (const match of entry.matchAll(GPA_SCORE_RE)) {
      if (!/[.,]/.test(match[0]) || !EDUCATION_RES.some((pattern) => pattern.test(entry))) continue;
      match.index += start;
      scores.push(match);
    }
    start = index + end.length;
  }
  return scores;
}

/**
 * Matches of one SIMPLE_CLAIM_PATTERNS entry. An amount is read inside its own
 * paragraph or bullet: "7,4 mln", a blank line and "CHF reserves" is not CHF 7.4m.
 * A match that crosses a break is kept only when it has no local unit in it
 * ("7 million", a blank line and "USD").
 */
function simpleMatches(marked, pattern) {
  const whole = [...withoutBlockBreaks(marked).matchAll(pattern)];
  if (!AMOUNT_PATTERNS.includes(pattern) || !marked.includes(BLOCK_BREAK)) return whole;
  const byStart = new Map();
  let start = 0;
  for (const block of marked.split(BLOCK_BREAK)) {
    for (const match of block.matchAll(pattern)) {
      match.index += start;
      byStart.set(match.index, match);
    }
    start += block.length + BLOCK_BREAK.length;
  }
  for (const match of whole) {
    const crosses = marked.slice(match.index, match.index + match[0].length).includes(BLOCK_BREAK);
    if (crosses && !LOCAL_UNIT_RE.test(match[0])) byStart.set(match.index, match);
  }
  return [...byStart.values()];
}

/** Unit-bearing claims in `marked` (see markedMetricText), with where each one starts. */
function unitClaims(marked, { keepPlanHorizons, zhOwned }) {
  const clean = withoutBlockBreaks(marked);
  const found = [];
  const worded = GPA_CLAIM_PATTERNS.flatMap((pattern) => [...clean.matchAll(pattern)]);
  const scores = gpaScores(clean).filter(({ index }) => !worded.some((match) => index >= match.index && index < match.index + match[0].length));
  // "This role requires a 3.5 GPA" cites the posting. Counts go in the list too,
  // because a citation binds to one number among all those in its clause.
  const gpas = [...worded, ...scores];
  const numbers = gpas.length ? [...gpas, ...clean.matchAll(COUNT_CLAIM_RE)].sort((a, b) => a.index - b.index) : [];
  for (const pattern of SIMPLE_CLAIM_PATTERNS) {
    for (const match of simpleMatches(marked, pattern)) {
      // A figure about the addressed employer asserts nothing about the
      // candidate, the same exemption countMatches gives a count.
      if (isEmployerSubjectFigure(clean, match)) continue;
      if (GPA_CLAIM_PATTERNS.includes(pattern) && isDisclosedRequirement(clean, match, numbers)) continue;
      found.push({ index: match.index, claim: canonicalMetric(match[0]) });
    }
  }
  for (const match of scores) {
    if (isEmployerSubjectFigure(clean, match) || isDisclosedRequirement(clean, match, numbers)) continue;
    found.push({ index: match.index, claim: gpaKey(match[1]) });
  }
  for (const match of countMatches(clean, { keepPlanHorizons, zhOwned })) {
    // Groups 1-2 are the boundary-delimited branch, 3-4 the unspaced (CJK) one;
    // exactly one pair participates in any match.
    const number = match[1] ?? match[3];
    const canonical = canonicalNoun((match[2] ?? match[4]).toLowerCase());
    // "2024年" is the year 2024, not a duration — see YEAR_LIKE. Restricted to
    // the duration concept so an ordinary count that happens to be four digits
    // ("2019 users") is still checked.
    if (match[3] !== undefined && canonical === 'years' && YEAR_LIKE.test(number.replace(/[,.]/g, ''))) continue;
    found.push({ index: match.index, claim: normalizeClaim(`${compactMagnitude(number)} ${canonical}`) });
  }
  return found;
}

/**
 * Bare-number claims: magnitudes and range ends no unit pattern read.
 *
 * A number some pattern already matched, including a count the filters then
 * set aside as a plan or an employer figure, is that pattern's to judge. A
 * range end takes the unit of its other end when that one has one: "from 30
 * to 60%" claims 30% as well as 60%, and "40 → 400 deals" claims 40 deals.
 */
function bareClaims(marked, options) {
  const clean = withoutBlockBreaks(marked);
  const spans = [];
  for (const pattern of SIMPLE_CLAIM_PATTERNS) {
    for (const match of simpleMatches(marked, pattern)) spans.push([match.index, match.index + match[0].length]);
  }
  for (const match of clean.matchAll(COUNT_CLAIM_RE)) spans.push([match.index, match.index + match[0].length]);
  const covered = (index) => spans.some(([from, to]) => index >= from && index < to);
  const assertsNothing = (index) => NEGATION_LEAD_RE.test(clean.slice(Math.max(0, index - 40), index))
    || isEmployerSubjectFigure(clean, { index });
  const claims = new Set();
  const addBare = (raw, index) => {
    const key = bareNumberKey(raw);
    if (!YEAR_LIKE.test(key) && !assertsNothing(index)) claims.add(key);
  };
  // A claim for `number` read with the unit words that follow it elsewhere.
  const borrow = (number, unitText) => unitClaims(`${number.replace(/[.,]+$/, '')}${unitText}`, options).filter(({ index }) => index === 0);
  for (const match of clean.matchAll(RANGE_RE)) {
    const [lowGroup, gapGroup, highGroup] = match[1] === undefined ? [4, 5, 6] : [1, 2, 3];
    const end = (group) => ({ raw: match[group], index: match.indices[group][0], end: match.indices[group][1] });
    const low = end(lowGroup);
    const high = end(highGroup);
    if (assertsNothing(low.index)) continue;
    const lineEnd = clean.indexOf('\n', high.end);
    const tail = clean.slice(high.end, lineEnd === -1 ? clean.length : lineEnd);
    const gap = match[gapGroup] ?? '';
    // "Hired 30", a blank line and "→ 500 zł" is not PLN 30.
    const crosses = marked.slice(low.index, high.end).includes(BLOCK_BREAK);
    for (const [point, unitText] of [[low, tail], [high, gap]]) {
      if (covered(point.index)) continue;
      const borrowed = unitText && !(crosses && LOCAL_UNIT_LEAD_RE.test(unitText)) ? borrow(point.raw, unitText) : [];
      for (const { claim } of borrowed) claims.add(claim);
      if (!borrowed.length) addBare(point.raw, point.index);
    }
  }
  for (const match of clean.matchAll(NUMBER_TOKEN_RE)) {
    if (match[1] !== undefined && !covered(match.index)) addBare(match[0], match.index);
  }
  return claims;
}

/** Extract metric-like claims that require source evidence. */
export function metricClaims(text, { keepPlanHorizons = false, zhOwned } = {}) {
  const marked = markedMetricText(text);
  const clean = withoutBlockBreaks(marked);
  const resolvedZhOwned = zhOwned ?? hanOwnedByZh(clean);
  const options = { keepPlanHorizons, zhOwned: resolvedZhOwned };
  const claims = new Set(unitClaims(marked, options).map(({ claim }) => claim));
  for (const claim of bareClaims(marked, options)) claims.add(claim);
  for (const claim of zhCountClaims(clean, options)) claims.add(claim);
  return claims;
}

// A number counting a word, in ANY script — the language-agnostic SHAPE of the
// claims COUNT_CLAIM_RE recognises only when the noun is in the lexicon. Used
// solely to answer "were there count claims this gate could not read?", never
// to build a claim: it has no lexicon, so it cannot say what was counted.
//
// The second alternative is the CJK tail. The first requires >= 3 letters after
// the number, which "45名" (one character) never satisfies, so before this the
// detector was blind to exactly the scripts most likely to be missing from the
// lexicon — a ja/zh CV reached 'pass' with neither a claim nor a warning. The
// lexicon now covers those languages, but this is the backstop for the counter
// it does not yet know, so it has to see them too.
//
// The two alternatives carry their own leading assertion for the same reason
// COUNT_CLAIM_RE's do: in "3隻の船と45羽の鳥" the second number is preceded by と,
// a letter, so a shared `(?<![\p{L}\p{N}])` finds only the first count and the
// two-span floor below is never reached.
const GENERIC_COUNT_RE = new RegExp(
  String.raw`(?<![\p{L}\p{N}])(\d[\d,.]*)\s*\+?\s*` +
  String.raw`(?:[\p{L}][\p{L}\p{M}-]*[\s]+){0,${MODIFIER_WINDOW}}([\p{L}][\p{L}\p{M}]{2,})` +
  String.raw`|(?<!\p{N})(\d[\d,.]*)\s*([\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}]{1,3})`,
  'giu',
);

/**
 * The text the unread count reader sees, normalized the way metricText
 * normalizes for the metric patterns: markup stripped, links reduced to their
 * label, spelled numbers as digits, and a hyphen between a number and a word
 * read as the space it stands for.
 *
 * Every step here is one a claim can be written two ways in:
 *   - `Published 25 [plugins](https://…)` puts brackets between the number and
 *     its noun, so the phrase read as nothing and the source backed no count
 *     while the same sentence without a link did;
 *   - `Published twenty-five plugins` spelled the number out (spellNumbers);
 *   - `2-week sprints` hyphenates the counted noun, which GENERIC_COUNT_RE
 *     reads as the claim `2 week`, not the `2 week sprints` a source writes.
 *
 * The same string feeds both scans in unreadCountClaims() and the spans in
 * countShapedMatches(), so their indexes stay aligned: one reader, one text.
 *
 * @param {string} text
 * @returns {string}
 */
function unreadCountText(text) {
  return normalizeMetricNumbers(collapseMarkdownLinks(stripMarkup(String(text ?? ''))))
    .replace(/(\d)-(?=\p{L})/gu, '$1 ');
}

/**
 * Count-shaped matches in `text`: the span as written, where it starts, and the
 * number the span begins with.
 *
 * @param {string} text
 * @returns {{span: string, index: number, number: string}[]}
 */
function countShapedMatches(text) {
  const clean = unreadCountText(text);

  // Ranges the language-neutral patterns already own. "$120k and closed a
  // $90,000 deal" is currency followed by prose, and reads as two counts to a
  // detector that only knows "digits, then a word" — but those amounts ARE
  // checked, in every language, so reporting them as unread is a false alarm.
  // Derived from SIMPLE_CLAIM_PATTERNS rather than re-guessed, so the two
  // cannot drift.
  const covered = [];
  for (const pattern of SIMPLE_CLAIM_PATTERNS) {
    for (const m of clean.matchAll(pattern)) covered.push([m.index, m.index + m[0].length]);
  }
  const alreadyChecked = (i) => covered.some(([from, to]) => i >= from && i < to);

  const out = [];
  for (const m of clean.matchAll(GENERIC_COUNT_RE)) {
    // Groups 1-2 are the spaced branch, 3-4 the CJK one; one pair per match.
    const number = m[1] ?? m[3];
    if (YEAR_LIKE.test(number.replace(/[,.]/g, ''))) continue;
    // The digits are what a simple pattern would have claimed, so test their
    // position, not the span's — the span starts at the number either way, but
    // a currency match starts one character earlier, at the symbol.
    if (alreadyChecked(m.index) || alreadyChecked(m.index + m[0].indexOf(number))) continue;
    out.push({ span: m[0].trim(), index: m.index, number });
  }
  return out;
}

/**
 * Count-shaped spans in `text`, whatever language it is written in.
 *
 * @param {string} text
 * @returns {string[]}
 */
function countShapedSpans(text) {
  return countShapedMatches(text).map(({ span }) => span);
}

/**
 * Whether this document contains count claims the extractor could not read.
 *
 * THE BACKSTOP, not the answer. cv-lexicons.mjs supplies noun forms for every
 * language with a mode set, so counts in those languages are extracted and
 * compared like English ones — this fires for what the lexicon does NOT reach:
 * a language shipping no mode set (fi, el, vi, ...), or a noun nobody has added
 * to the table yet. Percentages, currency and multipliers were always
 * language-neutral and are checked everywhere regardless.
 *
 * It exists because a count is the class this file's own METRIC_NOUNS comment
 * names as the one that gets inflated: "Managed 45 staff against a source
 * saying 20 passed the gate silently, which is the exact fabrication class this
 * script exists to catch." When the extractor cannot read a document, the
 * verdict has to say so rather than report a clean scan.
 *
 * Reporting it rather than blocking is the same choice jd-skill-gap.mjs's
 * diagnoseExtraction() and story-provenance-check.mjs's diagnose() make, and
 * for the reason story-provenance states outright: so "an empty/near-empty
 * result isn't misread as 'scanned and clean'". Blocking instead would fail
 * every document in an uncovered language, trading a silent gap for a wall.
 *
 * DELIBERATELY CONSERVATIVE. It fires only when the document has two or more
 * count-shaped spans and the extractor produced NO count claim at all — a
 * document where the lexicon reached something is assumed to be reaching it in
 * the language it was written in. Under-reporting is the right direction for a
 * signal added to a gate every generated document already runs.
 *
 * ONE KNOWN BLIND SPOT, stated rather than implied: coincidental coverage. A
 * single recognised count silences the warning for the whole document, so an
 * uncovered language that happens to share one noun with a covered one (or with
 * English) reports nothing about its remaining counts. The lexicon shrank how
 * often that matters — it no longer describes every non-English CV — but the
 * shape of the limitation is unchanged. Those remaining counts are read by
 * unreadCountClaims() instead, without the lexicon: where this diagnostic says
 * nothing, a count the extractor did not claim is compared with the sources by
 * number and the words of its own phrase (#9641).
 *
 * @param {string} targetText
 * @returns {{reason: string, message: string, spans: string[]}|null}
 */
export function diagnoseCoverage(targetText) {
  const spans = countShapedSpans(targetText);
  if (spans.length < 2) return null;
  // RAW matches on purpose. This asks "could the extractor read any count here?",
  // which is about the noun lexicon, not about whether a count was later judged a
  // proposal. Reading the filtered set made a letter whose only counts were plan
  // horizons report "none matched the metric extractor, whose noun list is
  // English-only" -- a false warn blaming the lexicon for counts it had read fine.
  COUNT_CLAIM_RE.lastIndex = 0;
  // The same normalized text the spans were read from, so the two readings
  // cannot disagree: "twenty widgets" is count-shaped and recognized, or neither.
  const plain = unreadCountText(targetText);
  const recognized = [...plain.matchAll(COUNT_CLAIM_RE)];
  // A Chinese count the extractor read ("8 年", "30 人团队") was checked.
  // Raw here too: a plan horizon ("未来 3 个月") was read, not missed.
  if (recognized.length > 0 || zhCountClaims(plain, { keepPlanHorizons: true }).length > 0) return null;
  return {
    reason: 'no-count-claims-recognized',
    message:
      `${spans.length} count-like claims are present but none matched the metric extractor, so no ` +
      'count in this document was checked against your sources. The noun tables in cv-lexicons.mjs ' +
      'cover English plus every language with a mode set under modes/; this document appears to use ' +
      'nouns outside them. Percentages, currency and multipliers were still checked. Verify the ' +
      'counts by hand, add the nouns to cv-lexicons.mjs, or list them in allow_metrics in ' +
      'config/cv-facts.json once confirmed.',
    spans,
  };
}

/**
 * Count claims the noun lexicon could not read.
 *
 * diagnoseCoverage answers "could the extractor read this document at all?"
 * and falls silent as soon as ONE count is recognised — its documented blind
 * spot. Inside that silence a count whose noun cv-lexicons.mjs does not name
 * produced no claim of any kind: a tailored CV saying `33 plugins` passed the
 * gate against a cv.md saying `25 open source plugins` (#9641).
 *
 * This is the lexicon-free reading for exactly those spans. It cannot say what
 * the noun means, so it keeps the words of the counting phrase as written: the
 * claim is `33 open source plugins`, and a source backs it only when it states
 * the same number beside the same counted noun (`25 open source plugins` does
 * not: the number differs; `25 plugins` and `25 open source plugins` do —
 * both count plugins). A modifier the two phrases happen to share (`open
 * roles` / `open source plugins`) backs nothing.
 *
 * @param {string} text
 * @returns {{claim: string, number: string, index: number, words: string[], nouns: string[]}[]}
 */
// Count-shaped spans that count nothing: the number of a version name
// ("GPT-4") and the tail of a numeric ratio ("70:20:10"). The tool-fragment
// gate leaves these alone on purpose (tests/verify-cv-facts-tool-fragments.test.mjs
// pins the clean pass), so the unverifiable-count note skips them too.
//
// A scope phrase ("across 3 regions") is NOT dropped here: a source that
// counts the same noun makes the number comparable again ("Published over 33
// plugins" against a source's "Published 25 plugins" was blocked before the
// round-2 change), so the caller keeps the scope counts out of the note only
// when no source names the noun. See countInScopePhrase().
// A word that places the number in a scope. Quantity words are not here:
// "over 40 warehouses" and "up to 40 warehouses" state a count, not a scope the
// sources cannot compare, so they fall through to the note like any other count.
const COUNT_SCOPE_PREPOSITIONS = new Set([
  'across', 'in', 'within', 'through', 'throughout', 'per', 'for', 'into',
  'between', 'among', 'via', 'under', 'around', 'about', 'at', 'on', 'from', 'by',
]);

function countShapeIsNotACount(clean, index) {
  const before = clean.slice(0, index);
  // "70:20:10": the tail after a colon (or slash) that follows a number. A
  // colon label ("Published: 33 plugins") is not a ratio — that count is real.
  if (/\d\s*[:/]\s*$/.test(before)) return true;
  // "GPT-4": the number hangs on the dash of a version name — a letter before
  // the dash. "10-15 warehouses" is a numeric range, so its count is read.
  if (/[A-Za-z]-$/.test(before)) return true;
  return false;
}

// "across 3 regions": the number sits inside a scope phrase. On its own it
// counts nothing a source could compare; with a source that counts the same
// noun it is an ordinary count, so runFactGate() decides which list it joins.
function countInScopePhrase(clean, index) {
  const before = clean.slice(0, index);
  const wordBefore = (before.match(/([A-Za-z]+)\s*$/) || [])[1] ?? '';
  return COUNT_SCOPE_PREPOSITIONS.has(wordBefore.toLowerCase());
}

export function unreadCountClaims(text) {
  const clean = unreadCountText(text);
  // Spans the lexicon read are claims of their own already; reading them again
  // here would report one count twice.
  const readMatches = [...clean.matchAll(COUNT_CLAIM_RE)];
  const read = readMatches.map((m) => [m.index, m.index + m[0].length]);
  const isRead = (i) => read.some(([from, to]) => i >= from && i < to);
  const shaped = countShapedMatches(text);
  // Every number the document states, in the shape isDisclosedRequirement()
  // wants: it binds a requirement citation to ONE number among the others in
  // its clause, so the lexicon's own matches belong in the list too.
  const matchLike = (span, index) => Object.assign([span], { index });
  const allMatches = [
    ...readMatches,
    ...shaped.map(({ span, index }) => matchLike(span, index)),
  ].sort((a, b) => a.index - b.index);
  const out = [];
  for (const { index, number, span } of shaped) {
    if (isRead(index)) continue;
    if (countShapeIsNotACount(clean, index)) continue;
    // A word glued to the number is a unit or a LaTeX length, not a noun:
    // "\vspace{-7pt}" reaches the stripper as "7pt itemize" (the brace and the
    // backslash go, the letters stay). Nothing counts "7 pt".
    if (/^[\d.,]+\p{L}/u.test(span)) continue;
    // The assertion filters the lexicon path applies, so a count that asserts
    // nothing about the candidate stays exempt here too: "your team maintains
    // 33 plugins" is a figure about the addressed employer, and "this role
    // requires 7 years" cites the posting. A personal claim ("I maintain 33
    // plugins") still has to be in the sources.
    const match = matchLike(span, index);
    if (isDisclosedRequirement(clean, match, allMatches)) continue;
    if (isEmployerFigure(clean, match)) continue;
    // Grouping separators are punctuation, not value, the reading
    // normalizeClaim already gives a claim: "1,200", "1.200" and "1 200" are
    // one number, so a source writing 1,200 backs a CV that writes 1.200.
    // Only a separator between digit groups counts, so "1.5" stays a decimal.
    const digits = number
      .replace(/(\d)[,.\s\u00a0\u202f](?=\d{3}(?!\d))/g, '$1')
      .replace(/[,\s]/g, '')
      .replace(/\.$/, '');
    if (!digits) continue;
    const head = countPhraseWords(span);
    if (!head.length) continue; // a CJK counter has no space to cut on
    // A phrase holding a non-English word is not read: a Turkish "90 günde" sits
    // inside an English letter as often as a Turkish CV, and a suffixed form the
    // lexicon does not know is not a count missing from the sources.
    if (!head.every(word => /^[a-z][a-z-]*$/.test(word))) continue;
    out.push({
      claim: `${digits} ${head.join(' ')}`,
      number: digits,
      index,
      words: head.filter(word => word.length > 2 && !COUNT_PHRASE_STOPS.has(word)),
      nouns: countedNouns(head),
      scopeCount: countInScopePhrase(clean, index),
    });
  }
  return out;
}

// A word that opens the phrase AFTER the counted noun. The count window is
// greedy and stops wherever it runs out, so it reads "33 open source plugins
// for an e-commerce framework" as counting "for". Everything from the first
// preposition on describes what the count was for, not what was counted.
const COUNT_PHRASE_STOPS = new Set([
  'for', 'of', 'with', 'in', 'on', 'at', 'to', 'from', 'by', 'and', 'or', 'across', 'per',
  'over', 'into', 'via', 'as', 'than', 'through', 'within', 'under', 'between', 'after',
  'before', 'during', 'against', 'about', 'plus', 'using', 'including', 'among', 'without',
  'that', 'which', 'who', 'whose', 'where', 'when', 'while',
]);

/**
 * Words that can follow the counted noun inside the greedy window without
 * being it: "25 open source plugins written in Go" reads the words [open,
 * source, plugins, written], "Shipped 25 plugins successfully" reads [plugins,
 * successfully]. A phrase therefore steps over trailing adverbs and a trailing
 * participle from the end, and the word it lands on is the noun.
 */
const TRAILING_PARTICIPLE_RE = /(?:ed|built|made|written|done|run|led|grown|known|seen|shown|given|taken|sold|told|found|held|kept|won|sent|spent|drawn|chosen|broken|driven|spoken|worn|torn|sworn|begun|struck|taught|caught|bought|brought|fought|sought|thought)$/;
const TRAILING_ADVERB_RE = /ly$/;

/** The singular of an English count noun, so "25 plugins" and "25 plugin" agree. */
function singularNoun(word) {
  if (/ies$/.test(word) && word.length > 4) return `${word.slice(0, -3)}y`;
  if (/(?:ch|sh|ss|x|z)es$/.test(word)) return word.slice(0, -2);
  if (/s$/.test(word) && !/(?:ss|us)$/.test(word)) return word.slice(0, -1);
  return word;
}

/**
 * The counted noun of a counting phrase, plural folded — exactly one, so a
 * word the two phrases merely share ("25 services built" / "25 scripts built"
 * both ending in the participle "built") can never stand in for it.
 */
function countedNouns(head) {
  const word = countedNounWord(head);
  return word === null ? [] : [singularNoun(word)];
}

/** The counted noun as the phrase writes it: trailing adverbs and participle dropped. */
function countedNounWord(head) {
  if (!head.length) return null;
  let at = head.length - 1;
  while (at > 0 && TRAILING_ADVERB_RE.test(head[at])) at -= 1;
  if (at > 0 && TRAILING_PARTICIPLE_RE.test(head[at])) at -= 1;
  return head[at];
}

/**
 * Whether one unread count states the same count as another: the same number
 * and the same counted noun. A shared modifier is not a shared noun — source
 * "Hired 25 open roles" backed target "Built 25 open source plugins" on the
 * word "open" alone, so a count the source never stated passed.
 */
function unreadBacks(source, target) {
  return source.number === target.number
    && source.nouns.some(noun => target.nouns.includes(noun));
}

/** The words a count-shaped span counts with: those after the number, up to the first stop word. */
function countPhraseWords(span) {
  const words = span.trim().split(/\s+/).slice(1); // drop the number token ("33", "15+", "1,200")
  const stop = words.findIndex(word => COUNT_PHRASE_STOPS.has(word.toLowerCase()));
  return (stop === -1 ? words : words.slice(0, stop))
    .map(word => word.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '').toLowerCase())
    .filter(Boolean);
}

/**
 * Build the allow-list a metric claim is checked against.
 *
 * Claims extracted from text are folded through NOUN_SYNONYMS; allow_metrics
 * entries used to be normalized only, so an exception written in the spelling
 * a human reaches for - `77 repos` - never matched the canonical `77
 * repositories` the extractor produces. The entry then did nothing at all and
 * the CV still failed the gate, with no diagnostic pointing at the allow-list
 * (CodeRabbit, reviewing #2175). A silently inert exception is the same failure
 * class this script exists to catch.
 *
 * Both spellings are added rather than the canonical one alone: metricClaims()
 * yields nothing for an entry no pattern recognizes (a bare `$900k`, a
 * percentage), so replacing normalizeClaim outright would drop those exceptions
 * instead of widening them. The union can only ever allow more, never less.
 */
function allowedMetricSet(sourceText, allowMetrics, options) {
  const allowed = sourceMetricClaims(sourceText, options);
  for (const entry of allowMetrics || []) {
    allowed.add(normalizeClaim(entry));
    for (const canonical of sourceMetricClaims(String(entry), options)) allowed.add(canonical);
  }
  return allowed;
}

// normalizeTextForATS in generate-pdf.mjs prints € and £ as currency codes, and
// the gate reads the printed document. The metric patterns read "50 000 EUR" but
// not "50 000 €", the way French, German and Spanish write it, so a source read
// only as written could not back the amount it states (#6361). foldAtsGlyphs
// does the same for titles.
function spellAtsCurrency(text) {
  return text.replace(/€/g, 'EUR ').replace(/£/g, 'GBP ');
}

/**
 * "3-5 engineers" as "from 3 to 5 engineers", so each end takes the noun. A dash
 * that opens a line is a bullet, and stays a break for the amount patterns.
 */
function spellRanges(text) {
  return text.replace(/(?<![\p{L}\p{N}.,-])(\d[\d,.]*)(\s?)[-‑–—](\s?)(?=\d)/gu,
    (_, low, before, after) => `from ${low}${before === '\n' && after ? '\n\n' : ' '}to `);
}

/**
 * Metric claims a source supports, read as written and as the text pass prints
 * it. Every number the source states backs a bare-number claim, the only check
 * a number with no unit can get.
 */
export function sourceMetricClaims(text, options) {
  const claims = metricClaims(text, options);
  for (const claim of metricClaims(spellAtsCurrency(text), options)) claims.add(claim);
  // A source's "3-5 engineers" backs a document's "from 3 to 5 engineers". The
  // gate reads no hyphenated range as two claims, so only the source side
  // spells it out; the document side is left as it was.
  for (const claim of metricClaims(spellRanges(text), options)) claims.add(claim);
  for (const match of metricText(text).matchAll(NUMBER_TOKEN_RE)) claims.add(bareNumberKey(match[0]));
  // Out of 4 a score with decimals is a GPA on any line, so a source that gives
  // it a line of its own still backs one. Out of 5 or 10 it may rate a skill.
  for (const match of metricText(text).matchAll(GPA_SCORE_RE)) {
    if (match[2].startsWith('4') && /[.,]/.test(match[0])) claims.add(gpaKey(match[1]));
  }
  return claims;
}

/** Compare generated metric claims against source text without reading files. */
export function auditClaims(targetText, sourceText, config = {}) {
  const metricOptions = { zhOwned: comparisonUsesZh(targetText, sourceText, ...(config.allow_metrics || [])) };
  const allowed = allowedMetricSet(sourceText, config.allow_metrics, metricOptions);
  const invented = [...metricClaims(targetText, metricOptions)].filter(claim => !allowed.has(claim));
  // Hoisted: stripMarkup re-ran the whole markup pass once per configured
  // phrase (CodeRabbit, reviewing #2175). Same result, one pass.
  const targetPlain = stripMarkup(targetText).toLowerCase();
  const forbidden = (config.forbidden_phrases || [])
    .filter(Boolean)
    .filter(phrase => targetPlain.includes(String(phrase).toLowerCase()));
  return { invented, forbidden };
}

/**
 * Metrics the original bullet states that a one-bullet rewrite leaves out
 * (#9917). A warning, not a refusal: shortening a bullet is a fair choice. This
 * is auditClaims read the other way round, so the same value written another
 * way (40% and 40 percent) is not counted as lost.
 */
export function droppedMetricClaims(rewriteText, originalText) {
  // Both ends of an original "3-5 engineers" count; the plain read keeps only the second.
  const missing = text => new Set([
    ...auditClaims(originalText, text).invented,
    ...auditClaims(spellRanges(originalText), text).invented,
  ]);
  // A range the rewrite words another way keeps both ends: "3 to 5 engineers"
  // and "to 5 minutes from 10" are read as "from 3 to 5 engineers" and "from 10
  // to 5 minutes". A claim is dropped only if no reading of the rewrite has it.
  // A starting number with a unit of its own ("from 3 teams") keeps that unit;
  // any other word after it ("from 10 using Python") does not stop the reading.
  const readings = [
    rewriteText,
    rewriteText.replace(/(?<![\p{L}\p{N}.,-])(?<!from\s)(\d[\d,.]*)\s+to\s+(?=\d)/gu, 'from $1 to '),
    rewriteText.replace(
      /\bto\s+(\d[\d,.]*)\s+(\p{L}+)\s+from\s+(\d[\d,.]*)(?![\d,.]*\d)(?=(\s+\p{L}+)?)/gu,
      (match, end, unit, start, next) =>
        next && ENGLISH_AND_SINGULARS.has(next.trim().toLowerCase()) ? match : `from ${start} to ${end} ${unit}`,
    ),
  ].map(missing);
  return [...readings[0]].filter(claim => readings.every(reading => reading.has(claim)));
}

/**
 * Tools a one-bullet rewrite adds that cv.md names, but not under the entry the
 * bullet came from (#9916). verifyFacts reads cv.md as one source, so a tool
 * from a project passed when a rewrite moved it into a job's bullet. This is a
 * warning, not a refusal: the candidate may have used the tool in both places
 * and written it down once.
 *
 * An entry is a heading and the lines up to the next heading. The bullet's entry
 * is the one that holds a line of `originalText`. When no entry or more than one
 * holds it (two roles with the same bullet), the entry cannot be told apart and
 * every added tool cv.md names is reported. A tool cv.md does not name at all is
 * left to verifyFacts, which refuses it.
 */
// shortcut: entries split at headings only, so two roles under one employer heading (bold titles) count as one entry; split at those titles if that lets a tool through.
export function crossEntryToolClaims(rewriteText, originalText, cvMarkdown) {
  const norm = text => normalizeFact(collapseMarkdownLinks(stripMarkup(String(text ?? ''), { keepLineBreaks: true })));
  const original = norm(originalText);
  const added = [...new Set(factClaims(rewriteText).filter(claim => claim.kind === 'tool').map(claim => claim.value))]
    .filter(tool => !sourceNamesZhTool(original, tool));
  if (!added.length) return [];
  const entries = [];
  for (const line of String(cvMarkdown ?? '').split(/\r?\n/)) {
    if (!entries.length || /^\s{0,3}#{1,6}\s/.test(line)) entries.push([]);
    entries.at(-1).push(line);
  }
  const entryTexts = entries.map(lines => norm(lines.join('\n')));
  const originalLines = String(originalText ?? '').split(/\r?\n/).map(norm).filter(Boolean);
  // A line past the lookup's length limit is compared as plain text: read as
  // absent, it left the bullet without an entry and every added tool reported.
  const holds = (entry, line) => (line.length > MAX_SOURCE_LOOKUP_LENGTH ? entry.includes(line) : sourceContainsFact(entry, line));
  const homes = entryTexts.filter(entry => originalLines.some(line => holds(entry, line)));
  const cv = norm(cvMarkdown);
  return added.filter(tool => sourceNamesZhTool(cv, tool) && !(homes.length === 1 && sourceNamesZhTool(homes[0], tool)));
}

/**
 * Load and validate the optional fact-gate configuration file.
 *
 * The empty config is a fine default and a terrible silent one: forbidden_phrases
 * and warn_phrases are the only phrase-level guard this module has, so with no
 * file loaded the phrase check cannot fail — and a gate that is DISABLED then
 * reads exactly like a gate that RAN AND FOUND NOTHING. `missing` is the one bit
 * that tells them apart; callers surface it (#3894).
 *
 * Nothing here turns a missing config into an error. A user who has never
 * written a cv-facts.json is in a normal state; they just should not be left
 * believing a gate is protecting them when none is loaded.
 *
 * @param {string} path absolute path to the configuration file
 * @returns {{missing: boolean, config: {allow_metrics: string[], allow_facts: string[], allow_swaps: string[], forbidden_phrases: string[], warn_phrases: string[]}}}
 * @throws when the file exists but is unparseable or has a non-array key
 */
export function loadFactConfig(path) {
  const keys = ['allow_metrics', 'allow_facts', 'allow_swaps', 'forbidden_phrases', 'warn_phrases'];
  if (!existsSync(path)) return { missing: true, config: Object.fromEntries(keys.map(key => [key, []])) };
  const config = JSON.parse(readFileSync(path, 'utf-8').replace(/^\uFEFF/, ''));
  for (const key of keys) {
    if (config[key] == null) config[key] = [];
    else if (!Array.isArray(config[key])) throw new Error(`${key} must be an array in ${path}`);
  }
  // Validated here, not only when the drift check runs, so a malformed entry
  // fails the same way for every document and caller and names the file.
  const badSwap = config.allow_swaps.find(entry => !splitSwap(entry));
  if (badSwap !== undefined) throw new Error(`${SWAP_FORMAT} in ${path}, got: ${badSwap}`);
  return { missing: false, config };
}

// Function words that tell English apart from the other Latin-script market
// languages the project ships modes for (es, pt, fr, de, it, tr). A word that
// English shares with one of them, such as `a`, `in` or `as`, is in neither
// set, and `per`, `do` and `no` stay out because English CVs use them.
const ENGLISH_FUNCTION_WORDS = new Set([
  'the', 'and', 'of', 'to', 'for', 'with', 'from', 'by', 'at', 'on', 'is', 'was',
  'were', 'are', 'that', 'this', 'which', 'into', 'over', 'our', 'my', 'their',
  'its', 'has', 'have', 'had', 'been', 'it', 'or', 'not', 'also',
]);
const OTHER_FUNCTION_WORDS = new Set([
  'el', 'la', 'los', 'las', 'del', 'y', 'en', 'para', 'con', 'por', 'una', 'que', 'se', 'al', 'su', 'sus', 'como', 'es', 'de',
  'le', 'les', 'des', 'du', 'et', 'pour', 'avec', 'par', 'une', 'dans', 'sur', 'au', 'aux', 'est', 'qui',
  'der', 'die', 'das', 'den', 'dem', 'und', 'für', 'mit', 'von', 'zu', 'ein', 'eine', 'auf', 'bei', 'im', 'ist', 'sich', 'nicht',
  'os', 'da', 'dos', 'em', 'com', 'um', 'na', 'ao', 'não',
  'il', 'gli', 'di', 'nel', 'della', 'che', 'è',
  've', 'bir', 'ile', 'için', 'bu', 'olarak', 'daha',
]);

/**
 * Whether a text reads as English, for the checks whose word lists are English.
 *
 * A text counts as not English when letters outside the Latin script make up
 * more than 30% of it, or when it holds at least two function words of another
 * market language and more of them than English ones. An empty or very short
 * text counts as English, so a document with no evidence either way is still
 * checked. All-caps tokens are skipped, so `MIT` is not the German `mit`.
 *
 * @param {string} text plain text, after stripMarkup
 * @returns {boolean}
 */
function looksEnglish(text) {
  const letters = text.match(/\p{L}/gu) ?? [];
  const nonLatin = text.match(/(?!\p{Script=Latin})\p{L}/gu) ?? [];
  if (letters.length && nonLatin.length / letters.length > 0.3) return false;
  let english = 0;
  let other = 0;
  for (const word of proseWords(text)) {
    const lower = word.toLowerCase();
    if (ENGLISH_FUNCTION_WORDS.has(lower)) english++;
    else if (OTHER_FUNCTION_WORDS.has(lower)) other++;
  }
  return !(other >= 2 && other > english);
}

/**
 * The words of a text that count as evidence of its language: letter runs,
 * minus addresses and all-caps tokens.
 *
 * Addresses are not prose. "com" is Portuguese for "with", so the contact
 * line of a short CV (jane@example.com, github.com/jane) counted as two or
 * three Portuguese words and outvoted its English (#5348). Each address
 * starts at a token boundary instead of retrying every suffix of a long
 * non-address token (quadratic time for pasted text/OCR).
 */
function proseWords(text) {
  const prose = text.replace(/(?<!\S)(?:\S+@\S+|\S+:\/\/\S+)|(?<![\p{L}\p{N}-])[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+\S*/gu, ' ');
  const words = [];
  for (const [word] of prose.matchAll(/[\p{L}]+/gu)) {
    if (word.length > 1 && word === word.toUpperCase()) continue;
    words.push(word);
  }
  return words;
}

// Function words that only French uses among the languages above. Words French
// shares with Spanish, Portuguese, Italian or German are left out, and so are
// `le`, `de`, `en` and `la`, which three of those languages also write: a text
// reads as French only when these outnumber every other language's words.
const FRENCH_FUNCTION_WORDS = new Set([
  'des', 'du', 'et', 'pour', 'avec', 'par', 'une', 'dans', 'sur', 'au', 'aux', 'est', 'qui',
  'sont', 'ont', 'cette', 'ces', 'leurs', 'chez',
]);
// `les` is the plural article in French and a common pronoun in Spanish ("les
// asigné tareas"): it is no evidence either way, and is not another language's
// evidence against French either.
const FRENCH_AMBIGUOUS_WORDS = new Set(['les']);
// What OTHER_FUNCTION_WORDS holds that French writes too: counting these as
// another language's evidence would make a French text "not French".
const FRENCH_SHARED_WORDS = new Set([
  ...FRENCH_FUNCTION_WORDS, ...FRENCH_AMBIGUOUS_WORDS, 'le', 'de', 'en', 'la', 'que', 'se', 'es', 'y', 'il', 'da', 'di',
]);
// A French function word written with a capital, in the middle of a sentence
// and before another capitalised word, is part of a name ("Des Moines", "Chez
// Panisse"), not French. At the start of a sentence, a line, a heading or a
// list item ("Chez Acme, j'ai dirigé ...") the capital is only the sentence,
// and a lower-case "chez Acme" is a preposition: both still count. The
// lookbehind accepts spaces and tabs only, so a line break (which
// stripMarkup keeps for this check) is a boundary.
const FRENCH_NAME_WORD_RE = new RegExp(
  `(?<=[\\p{L}\\p{N}][,;)]?[ \\t]+)(?:${[...FRENCH_FUNCTION_WORDS].map(word => word[0].toUpperCase() + word.slice(1)).join('|')})(?=[ \\t]+\\p{Lu}\\p{L})`,
  'gu',
);

/**
 * Whether a text reads as French, for the scope and adoption checks.
 *
 * The same discipline as looksEnglish: Latin script, addresses and all-caps
 * tokens skipped, and at least two function words only French uses, more of
 * them than English ones and than the function words of any other market
 * language. A text with no evidence either way is not French, so it keeps
 * reporting that it was not checked.
 *
 * @param {string} text plain text, after stripMarkup
 * @returns {boolean}
 */
function looksFrench(text) {
  const letters = text.match(/\p{L}/gu) ?? [];
  const nonLatin = text.match(/(?!\p{Script=Latin})\p{L}/gu) ?? [];
  if (letters.length && nonLatin.length / letters.length > 0.3) return false;
  let french = 0;
  let english = 0;
  let other = 0;
  for (const word of proseWords(text.replace(FRENCH_NAME_WORD_RE, ' '))) {
    const lower = word.toLowerCase();
    if (FRENCH_FUNCTION_WORDS.has(lower)) french++;
    else if (ENGLISH_FUNCTION_WORDS.has(lower)) english++;
    else if (OTHER_FUNCTION_WORDS.has(lower) && !FRENCH_SHARED_WORDS.has(lower)) other++;
  }
  return french >= 2 && french > english && french > other;
}

/**
 * Whether a text carries a little French evidence, too little for looksFrench:
 * an accented scope-verb participle ("Dirigé la migration.", "Contribué à la
 * migration.") and no more English function words than such participles.
 *
 * looksEnglish answers true by default when it finds fewer than two foreign
 * words, and a short French bullet has none of them, so the default would read
 * it as English and pass it unchecked. Only an accented participle counts: a
 * name such as "Des Moines" or "Chez Panisse" is a function word to French and
 * an ordinary place to English, and must not take an English document out of
 * the English checks.
 *
 * @param {string} text plain text, after stripMarkup
 * @returns {boolean}
 */
function hintsFrench(text) {
  let french = 0;
  let english = 0;
  for (const word of proseWords(text)) {
    const lower = word.toLowerCase();
    if (FR_ACCENTED_PARTICIPLES.has(lower)) french++;
    else if (ENGLISH_FUNCTION_WORDS.has(lower)) english++;
  }
  return french > english;
}
// The scope-verb participles that carry an accent: no English word spells them.
const FR_ACCENTED_PARTICIPLES = new Set([...FR_VERB_TIERS.keys()].filter(form => /[éèêàç]/u.test(form) && /(?:é|ée|és|ées|çu|çue|çus|çues)$/u.test(form)));

// Characters whose Traditional and Simplified forms differ, paired by
// position, picked from the words a CV uses. Traditional Chinese has no
// profile yet, so a Traditional document must not be read with the Simplified
// verb table: none of 負責, 參與, 開發 would match, and the checks would pass a
// document they could not read.
const TRADITIONAL_HAN = '們這個與為開發實現設計負責參協經驗從統導帶領對時會來過進業務產項數據團隊戶級員網優構編寫機處際標';
const SIMPLIFIED_HAN = '们这个与为开发实现设计负责参协经验从统导带领对时会来过进业务产项数据团队户级员网优构编写机处际标';

/**
 * The language the scope and adoption checks read a text in: 'en', 'fr',
 * 'zh' (Simplified Chinese), 'fr-short' (French, but with too little text to
 * be sure, so no profile reads it) or null when no profile covers it.
 *
 * Chinese is Han script above 30% of the letters, the bar looksEnglish already
 * uses for "not English", with almost no kana (Japanese mixes kanji and kana)
 * and more Simplified than Traditional forms. Everything else is French when
 * looksFrench finds it so, else decided by looksEnglish as before, except that
 * an English-looking text with an accented French verb in it is 'fr-short'.
 *
 * @param {string} text plain text, after stripMarkup
 * @returns {'en'|'fr'|'fr-short'|'zh'|null}
 */
/** Whether Han text is Chinese-script (Simplified or Traditional) rather than Japanese. */
function hanOwnedByZh(text) {
  if (/\p{Script=Hangul}/u.test(text)) return false;
  const han = text.match(/\p{Script=Han}/gu) ?? [];
  if (han.length === 0) return false;
  const kana = text.match(/[\p{Script=Hiragana}\p{Script=Katakana}]/gu) ?? [];
  return kana.length <= han.length * 0.05;
}

export function comparisonUsesZh(...texts) {
  return hanOwnedByZh(stripMarkup(texts.filter(text => text != null).map(String).join('\n')));
}

function scopeLanguage(text) {
  const letters = text.match(/\p{L}/gu) ?? [];
  const han = text.match(/\p{Script=Han}/gu) ?? [];
  if (letters.length && han.length / letters.length > 0.3) {
    if (!hanOwnedByZh(text)) return null;
    const traditional = han.filter(char => TRADITIONAL_HAN.includes(char)).length;
    const simplified = han.filter(char => SIMPLIFIED_HAN.includes(char)).length;
    return traditional <= simplified ? 'zh' : null;
  }
  // French evidence comes before the English default: looksEnglish is true
  // whenever it finds fewer than two foreign words, and "cette", "chez", "ces"
  // or "sont" are not among the words it counts.
  if (looksFrench(text)) return 'fr';
  if (looksEnglish(text)) return hintsFrench(text) ? 'fr-short' : 'en';
  return null;
}

/**
 * Explain why the scope and adoption checks did not run, or return null.
 *
 * They compare a document with its sources in one language, with a word list
 * per language (SCOPE_PROFILES). On a language without a list, or when the
 * document and its sources are in different languages, they would pass a
 * document they could not read. Reporting the gap through `coverage` keeps
 * that from reading as "checked and clean".
 *
 * @param {'en'|'fr'|'fr-short'|'zh'|null} targetLanguage
 * @param {'en'|'fr'|'fr-short'|'zh'|null} sourceLanguage
 * @returns {string|null}
 */
function scopeLanguageGap(targetLanguage, sourceLanguage) {
  const advice = 'Check ownership verbs and adoption claims by hand.';
  // French too short to be sure of: say so, rather than read it as English
  // (a clean pass) or as a language the checks do not cover.
  if (targetLanguage === 'fr-short' || sourceLanguage === 'fr-short') {
    const subject = targetLanguage === 'fr-short' && sourceLanguage === 'fr-short'
      ? 'The document and its sources'
      : targetLanguage === 'fr-short' ? 'The document' : 'Its sources';
    return `${subject} read as French, but too short to confirm it, so the scope-verb, bullet-drift and adoption ` +
      `checks did not run. ${advice}`;
  }
  if (targetLanguage && targetLanguage === sourceLanguage) return null;
  // Only English and an uncovered language: the one pairing with nothing
  // else to name. A pairing with French or Chinese says which one.
  const plain = language => language !== 'zh' && language !== 'fr';
  if (plain(targetLanguage) && plain(sourceLanguage)) {
    const targetEnglish = targetLanguage === 'en';
    const sourceEnglish = sourceLanguage === 'en';
    const subject = !targetEnglish && !sourceEnglish
      ? 'The document and its sources are'
      : !targetEnglish ? 'The document is' : 'Its sources are';
    return `${subject} not in English, so the scope-verb, bullet-drift and adoption checks did not run: their word lists ` +
      `cover only English, French and Simplified Chinese. ${advice}`;
  }
  const name = language => (language === 'zh' ? 'Simplified Chinese'
    : language === 'fr' ? 'French'
      : language === 'en' ? 'English' : 'a language the checks do not cover');
  return `The document is in ${name(targetLanguage)} and its sources are in ${name(sourceLanguage)}, so the ` +
    `scope-verb, bullet-drift and adoption checks did not run: they compare a document only with sources in the same language. ${advice}`;
}

/** Resolve a CLI or configuration path relative to the selected working directory. */
function resolveInputPath(path, cwd = process.cwd()) {
  return isAbsolute(path) ? path : join(cwd, path);
}

// No name or title is this long. A tool claim has no word limit, so a capture
// that runs on for hundreds of capitalised words, or one enormous token, can
// reach the lookup below, and escaped into a pattern it is more than the
// regular expression engine can compile. Such a value reads as absent, which
// blocks, instead of throwing.
const MAX_SOURCE_LOOKUP_LENGTH = 500;

// The glyphs normalizeTextForATS in generate-pdf.mjs rewrites. The gate reads the
// rewritten document and cv.md keeps the original, so a title copied verbatim
// with an arrow or a dash in it read as unsourced. A dash folded in the source
// stays a marker and not a hyphen, so that "Acme\u2014Staff Engineer" still has a
// token boundary before the title while "Staff Engineer - Platform" matches it.
const FOLDED_DASH = '\uE000';
function foldAtsGlyphs(text) {
  return text
    .replace(/[\u201C\u201D\u201E\u201F]/g, '"')
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
    .replace(/\s*\u2192\s*/g, ' to ')
    .replace(/\s*\u2190\s*/g, ' from ')
    .replace(/\s*[\u2191\u2193]\s*/g, ' ')
    .replace(/(?<![lL])\s*\u00B7\s*|\s*\u00B7\s*(?![lL])|\s+\u00B7\s*|\s*\u00B7\s+/g, ' | ')
    .replace(/\s*\u2022\s*/g, ' | ');
}

/** Check a normalized fact as a complete token or phrase, not a substring. */
function sourceContainsFact(sourceText, value) {
  if (sourceSpellsFact(sourceText, value)) return true;
  const source = foldAtsGlyphs(sourceText).replace(/[\u2014\u2013]/g, FOLDED_DASH);
  return sourceSpellsFact(source, foldAtsGlyphs(value).replace(/[\u2014\u2013]/g, '-'));
}

function sourceSpellsFact(sourceText, value) {
  if (value.length > MAX_SOURCE_LOOKUP_LENGTH) return false;
  const isDate = dateEndpoints(value) !== null;
  const normVal = isDate ? value.replace(/\s*--\s*/g, ' - ') : value;
  const normSrc = isDate ? sourceText.replace(/\s*--\s*/g, ' - ') : sourceText;
  const escaped = normVal
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\s+/g, '\\s+')
    .replace(/-/g, `[-${FOLDED_DASH}]`);
  return new RegExp(`(?:^|[^\\p{L}\\p{N}+#/-])${escaped}(?=$|[^\\p{L}\\p{N}+#/-])`, 'iu').test(normSrc);
}

/**
 * @param {string} targetText generated candidate-facing HTML/Markdown/text
 * @param {{ sourcePaths?: string[], requiredSourcePaths?: string[], planTexts?: string[], configPath?: string, cwd?: string }} options
 *   requiredSourcePaths: sources that must be included, readable and non-empty
 *   after extracting the LaTeX body (other source formats are unchanged).
 *   Their required check and claim extraction use the same single file read.
 *   planTexts: what the candidate wrote for one document, such as the answers
 *   for a cover letter. They support only a number the document states as a
 *   plan, never an employer, title, tool, or past experience. The rendered
 *   letter is not passed here, or every claim in it would support itself.
 * @returns {{ verdict: 'pass'|'warn'|'block', invented: string[], unverifiableCounts: string[], unsupportedFacts: object[], advisoryFacts: object[], forbidden: string[], warnings: string[] }}
 * @throws when the config is invalid
 */
/**
 * Reduce markdown links to their visible text, so a claim that spans a link is
 * compared with the words a reader sees. Handles inline links whose target holds
 * balanced parentheses or a title (`[a](https://x/Foo_(bar) "t")`), reference
 * links (`[a][id]`, `[a][]`) and their definitions (`[id]: https://x "t"`),
 * which are read the way CommonMark reads them (see the rules below).
 * A bracket pair with no link target after it is left alone.
 */
export function collapseMarkdownLinks(text, { keepLines = false, assumeDefined = false } = {}) {
  // keepLines puts back the line breaks a removed span held, so the result
  // has the same line numbers as the input (claimEvidence cites lines).
  // assumeDefined reads every `[label][ref]` as a link, for a line read
  // without the definitions next to it (a withheld entry's heading).
  // A link kept as its label, with keepLines the line breaks around the label
  // in place: those before it, then those after it.
  const keep = (link, label) => {
    if (!keepLines) return label;
    const start = /^\[\s*/.exec(link)[0].length;
    const lineBreaks = (span) => span.replace(/[^\n]/g, '');
    return lineBreaks(link.slice(0, start)) + label + lineBreaks(link.slice(start + label.length));
  };
  let out = '';
  let i = 0;
  const opener = /\[\s*([^\][]*?)\s*\]\(/y;
  while (i < text.length) {
    if (text[i] === '[') {
      opener.lastIndex = i;
      const m = opener.exec(text);
      if (m) {
        let depth = 1;
        let j = opener.lastIndex;
        while (j < text.length && depth > 0) {
          if (text[j] === '\\') { j += 2; continue; }
          if (text[j] === '(') depth++;
          else if (text[j] === ')') depth--;
          j++;
        }
        if (depth === 0) {
          out += keep(text.slice(i, j), m[1]);
          i = j;
          continue;
        }
      }
    }
    out += text[i++];
  }
  // A reference link (`[label][ref]`, `[label][]`) is one only when its label
  // is defined; otherwise, as CommonMark reads it, both brackets are text a
  // reader sees, so `[Python] [SQL]` keeps SQL.
  const labelKey = (label) => label.trim().replace(/\s+/g, ' ').toLowerCase();
  const defined = new Set([...out.matchAll(/^[^\S\r\n]{0,3}\[([^\][]+)\]:/gm)].map(d => labelKey(d[1])));
  const isDefined = (key) => assumeDefined || defined.has(key);
  // The labels some link uses: `[text][ref]` uses only `ref` when `ref` is
  // defined; otherwise each bracket may be a shortcut link of its own.
  // `[label][]` and a bare `[label]` use `label`.
  const used = new Set();
  for (const m of text.matchAll(/\[([^\][]*)\](?:\s?\[([^\][]*)\])?(?![(:])/g)) {
    const ref = m[2]?.trim() ? labelKey(m[2]) : null;
    if (ref && isDefined(ref)) {
      used.add(ref);
      continue;
    }
    used.add(labelKey(m[1]));
    if (ref) used.add(ref);
  }
  out = out.replace(/\[\s*([^\][]*?)\s*\]\s?\[([^\][]*)\]/g, (link, label, ref) =>
    isDefined(labelKey(ref.trim() ? ref : label)) ? keep(link, label) : link);
  // A definition is dropped whole. Anything that is not one, as CommonMark
  // reads it, is text a reader sees and stays:
  //   - it starts its line, after at most three spaces, and cannot interrupt a
  //     paragraph, so the line above is blank or a heading, or there is none;
  //   - its target sits on the label's line or the next one, and a target in
  //     angle brackets may hold spaces (`<./Terraform portfolio.pdf>`);
  //   - an optional title, quoted or in parentheses, follows on the target's
  //     line or the next, and may wrap, but never across a blank line;
  //   - nothing else follows on its last line.
  // A definition right under another one starts its block only once the one
  // above is gone, so the pass repeats until nothing changes. A definition no
  // link uses (`[Languages]: Python`) reads as a line of the CV, so it stays,
  // but it still opens the block for one under it: it is set aside as a
  // placeholder line, which is no paragraph, and put back at the end.
  const sp = String.raw`[^\S\r\n]`;
  const wrap = String.raw`\r?\n(?!${sp}*$)`;
  const title = String.raw`(?:"(?:[^"\r\n]|${wrap})*"|'(?:[^'\r\n]|${wrap})*'|\((?:[^()\r\n]|${wrap})*\))`;
  const paragraphAbove = String.raw`^(?!${sp}{0,3}#{1,6}(?:${sp}|$))(?!\uE000\d+\uE001\r?\n)${sp}*\S[^\r\n]*\r?\n`;
  const definition = new RegExp(String.raw`^(?<!${paragraphAbove})${sp}{0,3}\[[^\][]+\]:${sp}*(?:\r?\n${sp}*)?(?:<[^<>\r\n]*>|\S+)(?:(?:${sp}+|${sp}*\r?\n${sp}*)${title})?${sp}*(?=\r?$)`, 'gm');
  const unused = [];
  for (let before = ''; before !== out;) {
    before = out;
    out = out.replace(definition, (span) => {
      if (used.has(labelKey(/\[([^\][]+)\]/.exec(span)[1]))) return keepLines ? blankSpan(span) : ' ';
      unused.push(span);
      return `\uE000${unused.length - 1}\uE001`;
    });
  }
  return unused.length ? out.replace(/\uE000(\d+)\uE001/g, (_, n) => unused[n]) : out;
}

// Use the escape for backticks in the Markdown regexes so the CLI help
// source check can distinguish them from template literals.
/** Find the end of a fence, including an unclosed fence inside a container. */
function markdownFenceEnd(text, start, fence, quoteDepth, listIndent) {
  const nextLine = /(?:\r\n?|\n)([^\r\n]*)/g;
  const linePrefix = /^((?: {0,3}>[ \t]?)*)( *)/;
  const closer = /^(\x60{3,}|~{3,})[ \t]*$/;
  nextLine.lastIndex = start;
  for (let line; (line = nextLine.exec(text));) {
    const [, quotes, padding] = linePrefix.exec(line[1]);
    const depth = quotes.replace(/[^>]/g, '').length;
    if (depth < quoteDepth || (listIndent > padding.length && line[1].slice(quotes.length).trim())) {
      return nextLine.lastIndex - line[1].length;
    }
    if (depth !== quoteDepth || padding.length > listIndent + 3) continue;
    const close = closer.exec(line[1].slice(quotes.length + padding.length))?.[1];
    if (close?.[0] === fence[0] && close.length >= fence.length) return nextLine.lastIndex;
  }
  return text.length;
}

// ── Fact visibility (hidden / ask-first entries in cv.md) ───────────────────
// A cv.md entry whose first non-blank line under its heading is
// `<!-- visibility: hidden -->` never reaches a CV; `<!-- visibility: ask -->`
// reaches one only when the run names it (--allow-ask=<id>), after the candidate
// agreed for this application. The marker is read in every Markdown source the
// gate reads (cv.md, article-digest.md). The id is the heading as a slug, so
// renaming the heading changes the id and an approval for the old one no longer
// applies.
// The entry still belongs to the candidate's files, for interviews and the
// profile: the gate only stops a generated document from using it.
const VISIBILITY_MARKER_RE = /^[ \t]*<!--[ \t]*visibility:[ \t]*(hidden|ask)[ \t]*-->[ \t]*$/i;
// A closing run of # counts only after a space, as in CommonMark: "C#" stays "C#".
const ENTRY_HEADING_RE = /^ {0,3}(#{1,6})[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/;
const FENCE_RE = /^ {0,3}(\x60{3,}|~{3,})/; // \x60 is a backtick

/** The id of a cv.md entry, from its heading: lowercase ASCII letters and digits, single dashes. */
export function visibilityId(title) {
  const text = String(title ?? '');
  // Letters of any script are kept, so "项目" has an id; Latin accents are
  // folded first, so ASCII ids stay what they were ("Café Ölund" -> cafe-olund).
  const slug = text
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '');
  if (slug || !text.trim()) return slug;
  // A title with no letter or digit at all (symbols, emoji) still gets a stable id.
  return `entry-${createHash('sha256').update(text.trim()).digest('hex').slice(0, 8)}`;
}

/**
 * The cv.md entries marked hidden or ask-first. An entry runs from its heading to
 * the next heading of the same or a higher level; the marker must be the first
 * non-blank line under the heading.
 *
 * `employment` is true for an entry directly under an Experience-type section
 * (`## Experience`, `## Experiência Profissional`, ...): its heading names an
 * employer, as in "TechFin Corp -- Austin, TX".
 *
 * @param {string} markdown
 * @returns {Array<{id: string, title: string, visibility: 'hidden'|'ask', employment: boolean, start: number, end: number}>}
 */
export function withheldEntries(markdown) {
  const text = String(markdown ?? '');
  const lines = [];
  let offset = 0;
  for (const raw of text.split(/(?<=\n)/)) {
    lines.push({ raw, line: raw.replace(/\r?\n$/, ''), start: offset });
    offset += raw.length;
  }
  // A `#` line inside a fenced code block is code, not a heading, and a fence or
  // heading inside an HTML comment is neither: the comment owns its text.
  // Comments are found by maskMarkdownComments(), the gate's own reader, so a
  // `<!--` inside an inline code span, a code block or a fence's info string
  // opens no comment. Fences and headings are read from the masked lines; the
  // visibility marker, itself a comment, is read from the raw line.
  const masked = maskMarkdownComments(text).split(/(?<=\n)/).map((raw) => raw.replace(/\r?\n$/, ''));
  const inFence = [];
  const visible = [];
  let fence = null;
  for (const line of masked) {
    if (fence) {
      inFence.push(true);
      visible.push('');
      const close = FENCE_RE.exec(line);
      if (close && close[1][0] === fence[0] && close[1].length >= fence.length && !line.trim().slice(close[1].length).trim()) fence = null;
      continue;
    }
    inFence.push(false);
    visible.push(line);
    // A backtick fence's info string may not contain a backtick (CommonMark):
    // "\x60\x60\x60a\x60b" is inline code, not a fence that hides the lines after it.
    const open = FENCE_RE.exec(line);
    if (open && !(open[1][0] === '\x60' && line.slice(open[0].length).includes('\x60'))) fence = open[1];
  }
  const headingAt = (index) => (inFence[index] ? null : ENTRY_HEADING_RE.exec(visible[index]));
  const entries = [];
  // The open headings above the current line, outermost first, each with
  // whether it is an Experience-type section, read as findExperienceSections()
  // reads one.
  const parents = [];
  lines.forEach((entry, index) => {
    const heading = headingAt(index);
    if (!heading) return;
    const level = heading[1].length;
    while (parents.length && parents[parents.length - 1].level >= level) parents.pop();
    const parent = parents[parents.length - 1];
    const title = heading[2].trim();
    parents.push({ level, experience: isExperienceHeading(headingText(normalizePandocLine(visible[index].trim()), level) ?? '') });
    let next = index + 1;
    while (next < lines.length && !lines[next].line.trim()) next++;
    const marker = next < lines.length ? VISIBILITY_MARKER_RE.exec(lines[next].line) : null;
    if (!marker) return;
    let end = text.length;
    for (let after = index + 1; after < lines.length; after++) {
      const other = headingAt(after);
      if (other && other[1].length <= level) { end = lines[after].start; break; }
    }
    const employment = Boolean(parent?.experience);
    entries.push({ id: visibilityId(title), title, visibility: marker[1].toLowerCase(), employment, start: entry.start, end });
  });
  return entries;
}

/** Whether a withheld entry stays out of this run: hidden always, ask unless named in allowAsk. */
function entryWithheld(entry, allowAsk) {
  return entry.visibility === 'hidden' || !allowAsk.includes(entry.id);
}

/** Blank the withheld entries of a cv.md text, keeping line breaks so line numbers stay put. */
export function maskWithheldEntries(markdown, entries, allowAsk = []) {
  let text = String(markdown ?? '');
  for (const entry of [...entries].sort((a, b) => b.start - a.start)) {
    if (!entryWithheld(entry, allowAsk)) continue;
    text = text.slice(0, entry.start) + blankSpan(text.slice(entry.start, entry.end)) + text.slice(entry.end);
  }
  return text;
}

/**
 * A generated document that names a withheld entry. The entry's own wording is
 * no longer evidence (it is masked), so most of what it says already fails as
 * unsourced; this catches its name, which a document can carry on its own.
 */
export function withheldEntryClaims(targetText, entries, allowAsk = []) {
  const plain = normalizeFact(foldPdfPunctuation(stripMarkup(targetText)));
  const seen = new Set();
  const claims = [];
  for (const entry of entries) {
    if (!entryWithheld(entry, allowAsk) || seen.has(entry.id)) continue;
    const names = withheldNames(entry.title, entry.employment);
    if (!names.length) continue;
    const named = names.some((name) => {
      const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'u').test(plain);
    });
    if (!named) continue;
    seen.add(entry.id);
    claims.push({ kind: entry.visibility === 'hidden' ? 'hidden' : 'ask-first', value: entry.title, id: entry.id });
  }
  return claims;
}

/**
 * The requested --allow-ask ids, each checked against the withheld entries of
 * every source: it must name exactly one entry, and that entry must be
 * ask-first. Any other id stops the run with an error naming every such id, so
 * a typo or a renamed heading can never pass as consent.
 *
 * @param {string[]} requested - Slugged ids from --allow-ask.
 * @param {Array<{id: string, visibility: string}>} entries - Withheld entries of every source.
 * @returns {string[]} The requested ids, all of them valid.
 * @throws {Error} When an id names no entry, a hidden one, or more than one.
 */
export function approvedAskIds(requested, entries) {
  const problems = [];
  for (const id of requested) {
    const matches = entries.filter((entry) => entry.id === id);
    if (matches.length === 0) problems.push(`--allow-ask=${id} names no ask-first entry (a typo, or a renamed heading?)`);
    else if (matches.some((entry) => entry.visibility === 'hidden')) problems.push(`--allow-ask=${id} names a hidden entry, which no run can approve`);
    else if (matches.length > 1) problems.push(`--allow-ask=${id} names ${matches.length} ask-first entries; rename one heading so each id names one entry`);
  }
  if (problems.length) throw new Error(`${problems.join('; ')}. Fix the id or the heading, never the marker`);
  return [...requested];
}

/**
 * The punctuation generate-pdf.mjs rewrites before the gate reads a PDF's HTML
 * (sanitizeText: dashes, smart quotes, ellipsis, zero-width, nbsp, arrows),
 * folded the same way on both sides so "Harbor–Scanner" still matches.
 */
function foldPdfPunctuation(text) {
  return String(text ?? '')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[\u201C\u201D\u201E\u201F]/g, '"')
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
    .replace(/\u2026/g, '...')
    .replace(/[\u200B\u200C\u200D\u2060\uFEFF]/g, '')
    .replace(/\u00A0/g, ' ')
    .replace(/\s*\u2192\s*/g, ' to ')
    .replace(/\s*\u2190\s*/g, ' from ')
    .replace(/\s*[\u2191\u2193]\s*/g, ' ');
}

// "TechFin Corp -- Austin, TX" (examples/cv-example.md): in an employment entry,
// the name before the separator is the employer a document would carry on its
// own. "--", Pandoc's "---", an en dash and an em dash count. A single hyphen,
// which parseCompanyHeading() also reads, is too often part of a name here. A
// project's title is matched whole: "Python -- Data tool" must not block every
// document that lists Python.
const HEADING_SEPARATOR_RE = /\s+(?:-{2,3}|[\u2013\u2014])\s+/;

/**
 * The text a code span shows, as CommonMark reads it: a line ending becomes a
 * space, then one space comes off each end only when both ends have one and
 * the span is not all spaces. "\x60Harbor \x60Scanner" shows "Harbor Scanner".
 */
function codeSpanText(code) {
  const text = code.replace(/\r\n?|\n/g, ' ');
  return /^ [\s\S]* $/.test(text) && /[^ ]/.test(text) ? text.slice(1, -1) : text;
}

/** The names a document could use for a withheld entry: the full title, and for an employment entry its employer. */
function withheldNames(title, employment = false) {
  // What a document shows for the heading: a link's label, not its target; a
  // code span's contents without the backticks ("\x60Harbor Scanner\x60" is
  // "Harbor Scanner"), while a backtick run with no closing run of the same
  // length stays as written; and no trailing Pandoc attribute block ("{#id .class}").
  const shown = String(title).replace(/\s*\{[^{}]*\}\s*$/, '')
    .replace(/(?<!\x60)(\x60+)(?!\x60)([\s\S]*?[^\x60])\1(?!\x60)/g, (_, ticks, code) => codeSpanText(code));
  // The heading is read without the CV's definitions, so `[Harbor Scanner][hs]`
  // counts as the name it shows when hs is defined.
  const raw = stripMarkup(collapseMarkdownLinks(shown, { assumeDefined: true }));
  const full = normalizeFact(foldPdfPunctuation(raw));
  if (!full) return [];
  if (!employment) return [full];
  const first = normalizeFact(foldPdfPunctuation(raw.split(HEADING_SEPARATOR_RE)[0]));
  return first && first !== full && first.length >= 3 ? [full, first] : [full];
}

/** Why a hidden or ask-first claim blocked, and what to do about it. */
export function withheldClaimAdvice({ kind, id }) {
  return kind === 'hidden'
    ? 'cv.md marks this entry hidden: it never goes in a generated document'
    : `cv.md marks this entry ask-first: use it only after the candidate agrees for this application, then rerun with --allow-ask=${id}`;
}

const require = createRequire(import.meta.url);

function withoutRenderedHtmlComments(text) {
  if (!text.includes('<!--')) return text;
  // Only HTML targets with comment markers need the parser. Other uses of
  // this standalone checker can still run before npm install.
  const { parse } = require('parse5');
  const nodes = [parse(text, { sourceCodeLocationInfo: true, scriptingEnabled: false })];
  const comments = [];
  while (nodes.length) {
    const node = nodes.pop();
    if (node.nodeName === '#comment' && text.startsWith('<!--', node.sourceCodeLocation.startOffset)) {
      comments.push(node.sourceCodeLocation);
    }
    for (const child of node.childNodes ?? []) nodes.push(child);
    if (node.content) nodes.push(node.content); // HTML template contents
  }
  // Browser error recovery can reorder nodes relative to the input.
  comments.sort((a, b) => a.startOffset - b.startOffset);
  let result = '';
  let copied = 0;
  for (const { startOffset, endOffset } of comments) {
    // Comments have zero width. Protect literal syntax at the join so the
    // fact readers cannot reinterpret text as a tag, entity or TeX document.
    const before = text.slice(copied, startOffset)
      .replace(/<$/, '&lt;')
      .replace(/&(#?[a-zA-Z0-9]*)$/, '&amp;$1')
      // A command letter before the comment can itself be a numeric entity.
      .replace(/\\((?:[a-z]|&#(?:\d{1,7}|x[\da-f]{1,6});)*\*?(?:\{[a-z]*)?)$/i, '&bsol;$1');
    result += before;
    copied = endOffset;
  }
  return result + text.slice(copied);
}

/** Blank raw HTML comments without touching literal examples in Markdown code. */
function maskMarkdownComments(text) {
  if (!text.includes('<!--')) return text;
  // Scan in source order: an open comment owns its contents, as do fenced
  // blocks and matched inline code spans. An unmatched backtick owns nothing.
  const fenceOpen = /^(?<quotes>(?: {0,3}>[ \t]?)*)(?<padding> {0,3})(?<list>(?:[-+*]|\d{1,9}[.)]) {1,4})?(?:(?<backtickFence>\x60{3,})[^\x60\r\n]*|(?<tildeFence>~{3,})[^\r\n]*)(?=\r?$)/;
  const indentedLine = /(?: {4}| {0,3}\t)[^\r\n]*/.source;
  // Four spaces inside a list may introduce a real comment. Only treat an
  // indented example as code when the previous block boundary is unambiguous.
  const indentedBlock = String.raw`(?:(?<![\s\S])|(?<=^#{1,6}[ \t][^\r\n]*\r?\n[ \t]*\r?\n))${indentedLine}(?:\r?\n${indentedLine})*`;
  const backtickRun = /(?<span>\x60+)/.source;
  const htmlBlock = /^ {0,3}<\/?(?<html>address|article|aside|blockquote|details|dialog|div|dl|fieldset|figcaption|figure|footer|form|h[1-6]|header|hr|li|main|menu|nav|ol|p|section|summary|table|tbody|td|th|thead|tr|ul)(?=[ \t/>]|\r?$)/i;
  const tokens = new RegExp([fenceOpen.source, indentedBlock, htmlBlock.source, /\\[\\\x60<]|<!--/.source, backtickRun].join('|'), 'gim');
  const blockStart = /^ {0,3}(?:<!--|#{1,6}(?=[ \t]|\r?$)|(?:[-+*]|\d{1,9}[.)])(?=[ \t]))/;
  // At CRLF, the regex engine can match ^ between the two characters.
  const blankLine = /^(?<!\r)[ \t]*\r?$/;
  const htmlBlockEnd = new RegExp(blankLine.source, 'gm');
  const spanBoundaries = new RegExp([fenceOpen.source, htmlBlock.source, blockStart.source, blankLine.source, backtickRun].join('|'), 'gim');
  let result = '';
  let copied = 0;
  const maskComment = start => {
    const close = text.indexOf('-->', start + '<!--'.length);
    const end = close === -1 ? text.length : close + '-->'.length;
    result += text.slice(copied, start) + blankSpan(text.slice(start, end));
    copied = end;
  };
  for (let token; (token = tokens.exec(text));) {
    const [marker] = token;
    const { quotes, padding, list, backtickFence, tildeFence, span, html } = token.groups;
    const fence = backtickFence ?? tildeFence;
    if (fence) {
      const quoteDepth = quotes.replace(/[^>]/g, '').length;
      const listIndent = list ? padding.length + list.length : 0;
      tokens.lastIndex = markdownFenceEnd(text, tokens.lastIndex, fence, quoteDepth, listIndent);
    } else if (span) {
      // Only a run of exactly the same length closes a code span. Stop at a
      // paragraph break or a line beginning a new Markdown block.
      spanBoundaries.lastIndex = tokens.lastIndex;
      for (let close; (close = spanBoundaries.exec(text)) && close.groups.span;) {
        if (close.groups.span.length !== span.length) continue;
        tokens.lastIndex = spanBoundaries.lastIndex;
        break;
      }
    } else if (html) {
      // Markdown delimiters inside a raw HTML block are ordinary text. Blank
      // comments there even if the surrounding text resembles a code fence.
      htmlBlockEnd.lastIndex = tokens.lastIndex;
      const end = htmlBlockEnd.exec(text)?.index ?? text.length;
      for (let start = text.indexOf('<!--', tokens.lastIndex); start !== -1 && start < end; start = text.indexOf('<!--', copied)) {
        maskComment(start);
      }
      tokens.lastIndex = Math.max(end, copied);
    } else if (marker === '<!--') {
      maskComment(token.index);
      tokens.lastIndex = copied;
    }
  }
  return result + text.slice(copied);
}

export function verifyFacts(targetText, {
  sourcePaths = DEFAULT_SOURCES,
  requiredSourcePaths = [],
  planTexts = [],
  configPath = DEFAULT_CONFIG,
  cwd = getCareerOpsRoot(),
  evidence = false,
  allowAsk = [],
  targetIsHtml = false,
} = {}) {
  // Only callers that know the format can distinguish HTML comments from
  // identical text rendered literally in Markdown code or TeX. Both the text
  // checks and raw HTML field readers use the resulting target.
  if (targetIsHtml) targetText = withoutRenderedHtmlComments(String(targetText ?? ''));
  const requestedAsk = [...new Set((Array.isArray(allowAsk) ? allowAsk : [allowAsk]).map(visibilityId).filter(Boolean))];
  // Filled once the sources are read: an id approves an entry only when it names
  // exactly one ask-first entry and nothing hidden; any other id throws.
  const allowedAsk = [];
  const withheld = [];
  // Per file, before the join: stripMarkup keeps only the body of a LaTeX
  // document, and run on the joined text it would discard every source read
  // ahead of a .tex one as if it were that document's preamble.
  // Read once, so the evidence below cites the same text the gate checked.
  // A retired claim inside an HTML comment cannot support a generated claim.
  // Keep newlines so --json still cites the original line of visible evidence.
  const paths = sourcePaths.map(path => resolveInputPath(path, cwd));
  const required = new Set(requiredSourcePaths.map(path => resolveInputPath(path, cwd)));
  for (const path of required) if (!paths.includes(path)) throw new Error(`Required fact source not included: ${path}`);
  // Read once, so the evidence below cites the same text the gate checked.
  // A retired claim inside an HTML comment cannot support a generated claim.
  // Keep newlines so --json still cites the original line of visible evidence.
  const rawSources = sourcePaths.map((path, index) => {
    let raw;
    if (required.has(paths[index])) {
      try { raw = readFileSync(paths[index], 'utf-8'); }
      catch (error) { throw new Error(`Required fact source is not readable: ${paths[index]}`, { cause: error }); }
      if (!raw.trim()) throw new Error(`Required fact source is empty: ${paths[index]}`);
    } else raw = readIfExists(paths[index]);
    if (/\.(?:md|markdown|mdown|mkd)$/i.test(path)) withheld.push(...withheldEntries(raw));
    return raw;
  }).map((raw, index) => {
    if (index === 0) allowedAsk.push(...approvedAskIds(requestedAsk, withheld));
    const path = sourcePaths[index];
    if (/\.(?:md|markdown|mdown|mkd)$/i.test(path)) {
      // A hidden or not-approved ask-first entry is no evidence, like a retired claim.
      return maskMarkdownComments(maskWithheldEntries(raw, withheldEntries(raw), allowedAsk));
    }
    return /\.html?$/i.test(path) ? raw.replace(/<!--[\s\S]*?(?:-->|$)/g, blankSpan) : raw;
  });
  const sourceTexts = rawSources.map(latexBody);
  // Separate files with a blank line, not a bare newline: a file with no
  // trailing newline would otherwise soft-wrap into the next file's opening
  // line when the drift and authorship checks join soft wraps.
  const sourceText = sourceTexts.join('\n\n');
  // The LaTeX body can still be empty: a required .tex holding only a
  // preamble, comments or a macro body is no evidence for anything.
  for (const [index, body] of sourceTexts.entries()) {
    if (required.has(paths[index]) && !body.trim()) throw new Error(`Required fact source is empty: ${paths[index]}`);
  }
  const { missing: configMissing, config } = loadFactConfig(resolveInputPath(configPath, cwd));
  const metricOptions = { zhOwned: comparisonUsesZh(targetText, sourceText, ...planTexts, ...(config.allow_metrics || [])) };
  const allowed = allowedMetricSet(sourceText, config.allow_metrics, metricOptions);
  const targetClaims = metricClaims(targetText, metricOptions);
  const planned = plannedClaims(targetText, planTexts, metricOptions);
  // The language is read on text that keeps its line breaks: a heading, a
  // paragraph or a list item is a boundary, so a capitalised French function
  // word opening one ("Chez Acme, ...") is a sentence start, not part of a name.
  // A line the source wrapped mid-sentence is joined first (joinSoftWraps): "Des"
  // opening a continuation line is part of a name, as on one line. A heading, a
  // blank line and a list item stay boundaries, and so do a label alone on its line in
  // bold or italic and a hard break, which stripMarkup would otherwise erase first.
  const languageText = text => joinSoftWraps(stripMarkup(markEmphasisBoundaries(text), { keepLineBreaks: true, keepBlankLines: true }));
  const scopeTargetLanguage = scopeLanguage(languageText(targetText));
  // The count gap this document would be flagged with, read here because it
  // decides whether the lexicon-free count claims below are read at all.
  const countGap = diagnoseCoverage(targetText);
  // Counts whose noun cv-lexicons.mjs does not name produced no claim, and a
  // document holding one recognised count silenced the coverage warning for
  // the rest (#9641: "33 plugins" passed against a cv.md saying 25). Read those
  // spans without the lexicon and compare them with the same reading of the
  // sources, for the phrases a source counts too. A document the coverage
  // diagnostic already flagged is left to it: there every count is unread and
  // the warning says so, and blocking on a guess would trade a reported gap
  // for a wall.
  // English documents only. In a language whose nouns inflect (Turkish "90
  // günde") or that the lexicon reads through its own word list, a count-shaped
  // phrase the lexicon does not name is usually a form of a noun it does read,
  // not a count missing from the sources.
  const unreadReadable = !countGap && scopeTargetLanguage === 'en';
  const unreadTarget = unreadReadable ? unreadCountClaims(targetText) : [];
  // Per file, never on the joined source text: unreadCountClaims() strips
  // markup, and stripMarkup applies latexBody to what it is given. Joined, one
  // source holding "\documentclass" turns the other sources into LaTeX bodies
  // and comments ("%" to end of line) — cv.md's "Grew 60% and shipped 25
  // plugins" lost the plugins count, and with it the evidence for a claim the
  // target restates. The other checks already map latexBody per file.
  const unreadSource = unreadReadable ? sourceTexts.flatMap(text => unreadCountClaims(text)) : [];
  // Singular and plural are the same word here, as they are for the counted
  // noun: "Built 1 plugin" and "Built 33 plugins" are the same phrase, so a
  // source that counts plugins brings the target's count into comparison.
  const unreadSourceBacks = (span) => unreadSource.some(source => unreadBacks(source, span));
  // Only a phrase a source counts too is compared. A count-shaped span no
  // source comes near — a version ("GPT-4 so writers …"), a ratio, "across 3
  // regions" in a document whose cv.md never counts regions — is not compared:
  // without the lexicon this reading cannot say what noun the number counts,
  // and blocking on that guess would turn every unlisted noun into a wall. It
  // is reported as a note instead (#9684).
  const sharesSourceNoun = (span) => unreadSource
    .some(source => source.nouns.some(noun => span.nouns.includes(noun)));
  const unreadInvented = unreadTarget
    .filter(sharesSourceNoun)
    .filter(span => !unreadSourceBacks(span))
    .map(span => span.claim)
    .filter(claim => !allowed.has(claim) && !planned.has(claim));
  // A count whose noun no source counts is neither compared nor blocked (see
  // above) — but it must not pass in silence either (#9684). "40 warehouses"
  // against a cv.md that never counts warehouses is an assertion with no
  // basis in the sources, which is what the Source-of-Truth Boundary exists to
  // stop. Reported as a note, never a block: without the lexicon this reading
  // cannot say what the noun means.
  const unverifiableCounts = unreadTarget
    .filter(span => !sharesSourceNoun(span))
    // A bare scope number ("across 3 regions") no source counts stays out of
    // the note: it is the shape the tool-fragment gate passes clean.
    .filter(span => !span.scopeCount)
    .filter(span => !unreadSourceBacks(span))
    .map(span => span.claim)
    .filter(claim => !allowed.has(claim) && !planned.has(claim));
  const invented = [
    ...[...targetClaims].filter(claim => !allowed.has(claim) && !planned.has(claim)),
    ...unreadInvented,
  ];
  // A markdown link keeps its target in the stripped source: "[Fabrikam](https://…) (Director)"
  // reads as "[fabrikam](https://…) (director)", so a claim that spans a link, such as
  // a "Previous Experience" line of linked employers and titles, never found its own
  // words in the source. Only the link text is evidence, so the lookup reads that.
  // Each file is stripped on its own. Bold may span a wrapped line, so an unpaired `**` at
  // the end of one file paired with the first `**` of the next and left a stray `*` in the
  // name beside it ("fabrikam* (director)").
  // A reference definition takes a title only from the line right after it, never across a
  // blank line, so blank lines are kept while the links collapse.
  const sourceLookup = normalizeFact(sourceTexts
    .map(text => collapseMarkdownLinks(stripMarkup(text, { keepLineBreaks: true, keepBlankLines: true })))
    .join('\n'));
  const allowedFacts = new Set(config.allow_facts.map(normalizeFact));
  const unsourced = ({ value }) => !sourceContainsFact(sourceLookup, value) && !allowedFacts.has(value);
  const fieldClaims = structuredFieldClaims(targetText).filter(unsourced);
  const associations = structuredAssociationClaims(targetText, sourceTexts, config);
  const skillClaims = skillToolClaims(targetText);
  const namedCandidates = [
    ...factClaims(targetText, sourceLookup),
    ...skillClaims.filter(claim => claim.blocking),
  ];
  const namedFacts = [
    ...namedCandidates,
    ...fieldClaims.filter(claim => claim.blocking).map(({ kind, value }) => ({ kind, value })),
  ].filter(unsourced);
  // Scope and adoption claims resolve their own source evidence — a verb-tier
  // comparison and a phrase lookup — so they must not be re-filtered by
  // sourceContainsFact. That test asks whether the claim's own wording appears
  // in the sources, which is a different question: an inflated bullet whose
  // words happen to occur elsewhere in cv.md would be dropped, and the whole
  // finding is that the source says something WEAKER about the same entry.
  // The language is read on text that keeps its line breaks: a heading, a
  // paragraph or a list item is a boundary, so a capitalised French function
  // word opening one ("Chez Acme, ...") is a sentence start, not part of a name.
  // A line the source wrapped mid-sentence is joined first (joinSoftWraps): "Des"
  // opening a continuation line is part of a name, as on one line. A heading, a
  // blank line and a list item stay boundaries, and so do a label alone on its line in
  // bold or italic and a hard break, which stripMarkup would otherwise erase first.
  // (languageText and scopeTargetLanguage are read above, before the count
  // claims, because the lexicon-free count reading is English only.)
  // Each source decides for itself whether a hard break is Markdown or HTML
  // whitespace: joined first, one HTML source would turn the hard breaks off in
  // every Markdown source. sourceText itself stays joined for the other checks.
  const sourceLanguageText = sourceTexts.map(languageText).join('\n\n');
  const languageGap = scopeLanguageGap(scopeTargetLanguage, scopeLanguage(sourceLanguageText));
  const scopeFacts = languageGap ? [] : scopeInflationClaims(targetText, sourceText, scopeTargetLanguage);
  // A bullet the scope check already reported is not reported twice: the
  // scope finding names the tier, which is the more specific diagnosis. A
  // scope finding the user waived in allow_facts reports nothing, so it must
  // not hide a drift elsewhere in the same bullet.
  const scopeLines = new Set(scopeFacts.filter(({ value }) => !allowedFacts.has(value)).map(({ line }) => line));
  // The drift check's closed word class and inflection folding are per
  // language (DRIFT_LANGUAGES: English and French). A document in another
  // language, Chinese included, does not run it.
  const driftFacts = (languageGap || !DRIFT_LANGUAGES[scopeTargetLanguage]
    ? []
    : bulletDriftClaims(targetText, sourceText, { allowSwaps: config.allow_swaps, allowFacts: config.allow_facts, language: scopeTargetLanguage }))
    .filter(({ line }) => !scopeLines.has(line));
  // A teammate's sentence can contain the exact wording of an unsupported
  // authorship claim, so sourceContainsFact must not waive that finding.
  const comparedFacts = [
    ...delegatedAuthorshipClaims(targetText, sourceText),
    ...scopeFacts,
    ...driftFacts.filter(({ blocking }) => blocking),
    ...associations.blocked,
  ]
    .filter(({ value }) => !allowedFacts.has(value));
  // Adoption claims warn instead of block. The phrase list cannot see every
  // way a source states reach, and a block makes the PDF step tell the agent to
  // stop and fix, so a missed paraphrase would get a true bullet rewritten.
  const advisoryFacts = [
    ...(languageGap ? [] : adoptionClaims(targetText, sourceText, scopeTargetLanguage)),
    ...associations.advisory,
    ...fieldClaims.filter(claim => !claim.blocking).map(({ kind, value, line }) => ({ kind, value, line })),
    // A drift whose only new verb is ambiguous ("and automated reporting").
    ...driftFacts.filter(({ blocking }) => !blocking),
    // A multi-word Title Case skill ("Distributed Systems"). The same unsourced
    // test as a blocking tool: the phrase in cv.md word for word is not a finding.
    ...skillClaims.filter(claim => !claim.blocking).filter(unsourced),
  ].filter(({ value }) => !allowedFacts.has(value));
  const unsupportedFacts = [...withheldEntryClaims(targetText, withheld, allowedAsk), ...namedFacts, ...comparedFacts]
    .filter((claim, index, claims) => claims.findIndex(other => other.kind === claim.kind && other.value === claim.value) === index);
  const forbidden = config.forbidden_phrases
      .filter(Boolean)
      .filter(phrase => stripMarkup(targetText).toLowerCase().includes(String(phrase).toLowerCase()));
  const warnings = config.warn_phrases
      .filter(Boolean)
      .filter(phrase => stripMarkup(targetText).toLowerCase().includes(String(phrase).toLowerCase()));
  // Never downgrades a block and never creates one: a document that fails on
  // real evidence still fails on that, and a coverage gap only turns a would-be
  // 'pass' into 'warn' so the caller is told the gate could not read it.
  // One coverage object, so callers that read `coverage.reason` keep working.
  // A count gap keeps its reason and gains the scope sentence.
  const priorCoverage = !languageGap ? countGap
    : countGap ? { ...countGap, message: `${countGap.message} ${languageGap}` }
      : { reason: 'scope-not-checked', message: languageGap, spans: [] };
  const coverage = associations.warnings.length
    ? { reason: 'associations-not-checked', spans: [], ...priorCoverage,
      message: [priorCoverage?.message, ...associations.warnings].filter(Boolean).join(' ') }
    : priorCoverage;
  const blocked = invented.length || unsupportedFacts.length || forbidden.length;
  // Only on request: the PDF generators and the text report never read it.
  const sourceMetrics = evidence ? sourceMetricClaims(sourceText) : null;
  const evidenceFields = evidence ? {
    evidence: claimEvidence(
      [
        ...[...targetClaims].filter(claim => sourceMetrics.has(claim)).map(value => ({ kind: 'metric', value })),
        ...[...namedCandidates, ...structuredFieldClaims(targetText), ...skillClaims.filter(claim => !claim.blocking)]
          .filter(({ value }) => sourceContainsFact(sourceLookup, value)),
        // factClaims leaves out the Chinese-list tools the sources name, which
        // are exactly the ones with a source line.
        ...zhToolClaims(stripMarkup(targetText))
          .filter(value => sourceNamesZhTool(sourceLookup, value))
          .map(value => ({ kind: 'tool', value, zhList: true })),
      ],
      sourcePaths.map((path, index) => ({ path, text: rawSources[index] })),
    ),
  } : {};
  return {
    verdict: blocked ? 'block' : (warnings.length || advisoryFacts.length || coverage || unverifiableCounts.length) ? 'warn' : 'pass',
    invented,
    unverifiableCounts,
    unsupportedFacts,
    advisoryFacts,
    forbidden,
    warnings,
    coverage,
    // Deliberately outside the verdict: no config is a normal state, not a
    // finding. It rides along so a caller can say the phrase lists were never
    // loaded instead of printing a clean result the reader takes for "checked".
    configMissing,
    // The entries cv.md marks hidden or ask-first, and whether this run approved each.
    withheld: withheld.map(({ id, title, visibility }) => ({ id, title, visibility, approved: visibility === 'ask' && allowedAsk.includes(id) })),
    ...evidenceFields,
  };
}

/**
 * The source line behind each claim the gate passed (#1033). A claim is listed
 * with the first line of a source file that supports it on its own; a claim the
 * sources support only across a wrapped line is listed with `source: null`.
 * Claims passed only by allow_metrics, allow_facts or a cover letter's answers
 * have no source line and are not listed. Nothing here changes the verdict.
 *
 * @param {{kind: string, value: string}[]} claims claims the gate found in the sources
 * @param {{path: string, text: string}[]} files the raw source files, in order
 * @returns {{kind: string, value: string, source: string|null, line: number|null, text: string|null}[]}
 */
function claimEvidence(claims, files) {
  const lines = files.flatMap(({ path, text }) => sourceFileLines(path, text));
  for (const entry of lines) {
    entry.metrics = sourceMetricClaims(entry.text);
    entry.lookup = normalizeFact(stripMarkup(entry.text));
  }
  const seen = new Set();
  const found = [];
  const supports = (entry, { kind, value, zhList }) => (
    kind === 'metric' ? entry.metrics.has(value)
      : zhList ? sourceNamesZhTool(entry.lookup, value)
        : sourceContainsFact(entry.lookup, value));
  for (const claim of claims) {
    const { kind, value } = claim;
    const key = `${kind}\n${value}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const hit = lines.find(entry => supports(entry, claim));
    found.push({ kind, value, source: hit?.path ?? null, line: hit?.number ?? null, text: hit?.raw.trim() ?? null });
  }
  return found;
}

/** Blank a span of text and keep its line breaks, so line numbers stay put. */
function blankSpan(span) {
  return span.replace(/[^\n]/g, ' ');
}

/**
 * Numbered lines of one source file, holding only the text the gate reads: for
 * a LaTeX document the body without comments, never a script or style block,
 * and markdown links reduced to their text. A delimiter line keeps the text
 * beside the delimiter.
 */
function sourceFileLines(path, text) {
  let visible = String(text);
  if (LATEX_DOCUMENT_RE.test(visible)) {
    visible = visible.replace(LATEX_COMMENT_RE, (token) => (token[0] === '%' ? '' : token));
    const body = LATEX_BODY_RE.exec(visible);
    if (body) {
      const start = body.index + body[0].indexOf('{document}') + '{document}'.length;
      const end = start + body[1].length;
      visible = blankSpan(visible.slice(0, start)) + visible.slice(start, end) + blankSpan(visible.slice(end));
    }
  }
  visible = collapseMarkdownLinks(visible.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\b[^>]*>/gi, blankSpan), { keepLines: true });
  const raw = String(text).split(/\r?\n/);
  const lines = [];
  visible.split(/\r?\n/).forEach((line, index) => {
    if (line.trim()) lines.push({ path, number: index + 1, text: line, raw: raw[index] });
  });
  return lines;
}

/**
 * A past-experience framing of a time metric inside an assertion span, e.g.
 * "I have 6 months of experience". When a forward marker appears later in the
 * same clause ("…and will review incidents"), that marker must not pull the
 * past metric into the plan set.
 */
const PAST_TIME_CLAIM_RE = /\b(?:have|has|had|spent|worked)\s+(?:[\p{L}\p{M}-]+\s+){0,4}\d[\d,.]*\s*\+?\s*(?:months|years|weeks|days)\b/giu;
const PAST_ACHIEVEMENT_VERB_RE = /\b(?:grew|increased|improved|reduced|generated|achieved|delivered|managed|led)\b/i;
// The relative clause can omit "that", as in "the 20% I achieved".
const RELATIVE_SUBJECT_RE = /^\s+(?:(?:that|which)\s+)?(?:I|we|you|they|he|she|it|(?:my|our|the)\s+team)\s+(?:(?:had|have|previously|already)\s+)*$/i;
const DURATION_INTRO_RE = /^\s*(?:over|in|within|for|during|across)\b[^,;:]*?\d[\d,.]*\s*\+?\s*(?:days|weeks|months|years)\s*$/i;
// Recognize Turkish plans only where the number directly modifies the
// planned change. A later intention cannot license an earlier percentage.
const TR_PERCENT_PLAN_RE = /(?<![\p{L}\p{N}])(%\d+(?:[.,]\d+)?)\s+(?:oran[ıI]nda\s+)?\p{L}+(?:(?:may[ıI]|mey[iİ])\s+(?:planl[ıI]yorum|hedefl[iİ]yorum|amaçl[ıI]yorum)|(?:acağ[ıI]m|eceğ[iİ]m))(?![\p{L}\p{M}])/giu;

/**
 * Sentence bounds at `.`, `!`, `?`, or newline — used so a duration intro
 * ("Over 6 months, …") can inherit a forward marker from the next clause.
 */
function sentenceBounds(text, index) {
  const isSentenceEnd = (i) => {
    const c = text[i];
    if (c === '\n') return true;
    if (c !== '.' && c !== '!' && c !== '?') return false;
    return !(/\d/.test(text[i - 1] ?? '') && /\d/.test(text[i + 1] ?? ''));
  };
  let start = 0;
  for (let i = index - 1; i >= 0; i--) if (isSentenceEnd(i)) { start = i + 1; break; }
  let end = text.length;
  for (let i = index; i < text.length; i++) if (isSentenceEnd(i)) { end = i; break; }
  return { start, end };
}

function pastClaimMetrics(span, options = {}) {
  const claims = new Set();
  const add = (text) => {
    for (const claim of metricClaims(text, { ...options, keepPlanHorizons: true })) claims.add(claim);
  };
  for (const match of span.matchAll(PAST_TIME_CLAIM_RE)) add(match[0]);
  for (const [index, segment] of span.split(FORWARD_MARKER_RE).entries()) {
    // After "will", "have increased" is future perfect. Skip that verb only:
    // a later independent achievement in the same clause still needs evidence.
    const firstVerb = PAST_ACHIEVEMENT_VERB_RE.exec(segment);
    const futurePerfect = index > 0 && firstVerb
      && /^\s*(?:already\s+)?have\s+(?:already\s+)?$/i.test(segment.slice(0, firstVerb.index));
    const part = futurePerfect ? segment.slice(firstVerb.index + firstVerb[0].length) : segment;
    for (let i = 0; i < part.length;) {
      const { end } = clauseBounds(part, i, { extendCoordinated: false });
      const clause = part.slice(i, end);
      const verb = clause.search(PAST_ACHIEVEMENT_VERB_RE);
      if (verb >= 0) {
        const beforeVerb = clause.slice(0, verb);
        for (const pattern of PERCENT_CLAIM_PATTERNS) {
          for (const match of beforeVerb.matchAll(pattern)) {
            if (RELATIVE_SUBJECT_RE.test(beforeVerb.slice(match.index + match[0].length))) {
              claims.add(canonicalMetric(match[0]));
            }
          }
        }
        for (const claim of metricClaims(clause.slice(verb), options)) {
          if (claim.endsWith('%')) claims.add(claim);
        }
      }
      i = end + 1;
    }
  }
  return claims;
}

/** A span states a plan when it has a forward marker, or it is a duration introduction in a sentence that has one. */
function isPlanAssertion(span, sentence) {
  if (FORWARD_MARKER_RE.test(span)) return true;
  return DURATION_INTRO_RE.test(span) && FORWARD_MARKER_RE.test(sentence);
}

/**
 * Metric claims in `targetText` that `planTexts` support: the plan texts hold
 * the claim, and the target states that claim as a plan. "I will read the last
 * 6 months of incident reviews" qualifies. "I have 6 months of
 * incident-response experience" does not, even when a forward marker appears
 * later in the same clause. Plan answers keep forward-looking horizon numbers
 * so a letter can restate them ("Over 6 months, I will…").
 *
 * @param {string} targetText
 * @param {string[]} planTexts
 * @returns {Set<string>}
 */
function plannedClaims(targetText, planTexts, options = {}) {
  const planText = planTexts.filter(text => typeof text === 'string').join('\n');
  if (!planText.trim()) return new Set();
  // keepPlanHorizons: answers often say "In my first 6 months I will…"; the
  // target-side horizon rule still drops those from invented claims, but the
  // plan evidence must retain the number so the letter can restate it.
  const inPlans = sourceMetricClaims(planText, { ...options, keepPlanHorizons: true });
  // The lexicon-free counts of the same answers, for a plan whose noun the
  // lexicon does not name: "I will publish 3 plugins" is a plan the answers
  // state in the letter's own words, and planned.has() has to accept it.
  const unreadInPlans = unreadCountClaims(planText);
  const forwardUnread = [];
  const pastUnread = new Set();
  const clean = spellNumbers(stripMarkup(targetText, { keepLineBreaks: true }));
  const forward = new Set();
  const past = new Set();
  for (let i = 0; i < clean.length;) {
    const { start, end } = clauseBounds(clean, i);
    const span = clean.slice(start, end);
    const { start: s0, end: s1 } = sentenceBounds(clean, i);
    const sentence = clean.slice(s0, s1);
    const planAssertion = isPlanAssertion(span, sentence);
    const pastInSpan = pastClaimMetrics(span, options);
    const remaining = clean.slice(i, end);
    // In Turkish, uppercase I pairs with dotless ı and uppercase İ with i.
    // Remove only the recognized plan metric before checking the rest of the span.
    const nonTurkishPlans = remaining.replace(TR_PERCENT_PLAN_RE, (match, percent) => {
      forward.add(canonicalMetric(percent));
      return match.slice(percent.length);
    });
    for (const claim of metricClaims(nonTurkishPlans, options)) {
      if (pastInSpan.has(claim)) past.add(claim);
      else if (planAssertion) forward.add(claim);
      else past.add(claim);
    }
    // The same clause read without the lexicon. Forward-looking only, as
    // above: "I will publish 3 plugins" is a plan, "I published 3 plugins" is
    // past experience the answers cannot support.
    for (const claim of unreadCountClaims(remaining)) {
      // A forward marker licenses what comes AFTER it: "I published 3 plugins
      // and will publish more" states the 3 plugins in the past, and the
      // answers cannot support it. The clause is one span because
      // clauseBounds() does not split at a bare "and", so the marker is read
      // against the part of the clause before the count.
      if (planAssertion && FORWARD_MARKER_RE.test(remaining.slice(0, claim.index))) forwardUnread.push(claim);
      else pastUnread.add(claim.claim);
    }
    i = end + 1;
  }
  // A plan backs a claim in the letter when the two state the same count: the
  // same number and the same counted noun, exactly as a source does.
  const plannedUnread = forwardUnread
    .filter(claim => !pastUnread.has(claim.claim))
    .filter(claim => unreadInPlans.some(plan => unreadBacks(plan, claim)))
    .map(claim => claim.claim);
  return new Set([
    ...[...forward].filter(claim => inPlans.has(claim) && !past.has(claim)),
    ...plannedUnread,
  ]);
}

/** Say which sources the gate read, so nobody looks for evidence it never checked. */
export function factSourceAdvice({ letterAnswers = false } = {}) {
  if (!letterAnswers) {
    return 'cv.md and article-digest.md do not contain these claims. Add career evidence to one of them. A verified exception belongs in config/cv-facts.json.';
  }
  return [
    'These claims are not in cv.md, article-digest.md, or the answers and inputs supplied for this letter.',
    'Those answers support only a number the letter states as a plan, never an employer, title, tool, or past experience.',
    'Add career evidence to cv.md or article-digest.md.',
    'A plan stays in those answers. Do not copy that plan into cv.md.',
    'A verified exception belongs in config/cv-facts.json.',
  ].join(' ');
}

/**
 * Tell the user why a scope claim blocked and how to allow it once verified.
 *
 * The value is the exact string `allow_facts` matches, so the user can copy it.
 */
export function scopeClaimAdvice({ value }) {
  return `the source gives this work a weaker verb than the CV. If the CV is right, add "${value}" to allow_facts in config/cv-facts.json`;
}

/** Verify a document and throw when it contains a blocking unsupported claim. */
export function assertFacts(targetText, options = {}) {
  const result = verifyFacts(targetText, options);
  if (result.verdict === 'block') {
    const details = [];
    if (result.invented.length) details.push(`metric-like claims absent from sources: ${result.invented.join(', ')}`);
    if (result.unsupportedFacts.length) details.push(`non-metric facts absent from sources: ${result.unsupportedFacts.map((claim) => {
      const { kind, value, sourceLine } = claim;
      if (kind === 'scope') return `${kind}=${value} (source says: ${sourceLine}; ${scopeClaimAdvice(claim)})`;
      if (kind === 'drift') return `${kind}=${value} (source says: ${sourceLine}; ${driftClaimAdvice(claim)})`;
      if (kind === 'hidden' || kind === 'ask-first') return `${kind}=${value} (${withheldClaimAdvice(claim)})`;
      return sourceLine ? `${kind}=${value} (source says: ${sourceLine})` : `${kind}=${value}`;
    }).join(', ')}`);
    if (result.forbidden.length) details.push(`forbidden phrases found: ${result.forbidden.join(', ')}`);
    throw new Error(`Fact check failed${options.label ? ` for ${options.label}` : ''}: ${details.join('; ')}. ${factSourceAdvice({ letterAnswers: Array.isArray(options.planTexts) })}`);
  }
  return result;
}

/** Parse the fact-validator command-line arguments. */
function parseCliArgs(args) {
  const sourcePaths = [];
  let targetArg = '';
  let configPath = DEFAULT_CONFIG;
  let json = false;
  let help = false;
  const allowAsk = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg.startsWith('--allow-ask=')) {
      const ids = arg.slice('--allow-ask='.length).split(',').map((id) => id.trim()).filter(Boolean);
      if (!ids.length) throw new Error('--allow-ask= requires an entry id');
      allowAsk.push(...ids);
      continue;
    }
    if (arg === '--source' || arg === '--config') {
      const next = args[i + 1];
      if (!next || next.startsWith('-')) throw new Error(`${arg} requires a path`);
      if (arg === '--source') sourcePaths.push(args[++i]);
      else configPath = args[++i];
    } else if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--json') {
      json = true;
    } else if (arg.startsWith('--')) {
      throw new Error(`unknown option: ${arg}`);
    } else if (!targetArg) {
      targetArg = arg;
    } else {
      throw new Error(`unexpected extra positional argument: ${arg}`);
    }
  }
  return { targetArg, sourcePaths, configPath, json, help, allowAsk };
}

/** Return the command-line usage text. */
function usage() {
  return `Usage: node verify-cv-facts.mjs <generated-document> [--source path] [--config path] [--allow-ask=<id>[,<id>]] [--json]
       node verify-cv-facts.mjs --self-test

Checks generated candidate-facing text for unsupported metrics and explicitly asserted
non-metric facts (employers, titles, tools, delegated-work authorship, scope-verb
inflation, unsourced adoption claims, and bullets whose verb drifted from the
source bullet they restate) absent from source files.
Default sources: cv.md and article-digest.md.
A cover letter also reads the answers supplied for that letter, which support
only a number the letter states as a plan. The rendered letter is not a source.
Default config:  config/cv-facts.json (optional)
--json also lists, under "evidence", the source line behind each claim that passed.
A cv.md entry whose first line under its heading is <!-- visibility: hidden --> is never
evidence, and a document that names it is blocked. <!-- visibility: ask --> works the same
until the run names it: --allow-ask=<id>, the heading as a slug (lowercase, dashes),
after the candidate agreed for this application. An id that names no ask-first entry,
a hidden one, or more than one stops the check with an error.`;
}

/** Exercise the metric extraction regressions that the shared gate depends on. */
function runSelfTest(missingConfigPath) {
  let passed = 0;
  let failed = 0;
  const equal = (label, actual, expected) => {
    if (JSON.stringify(actual) === JSON.stringify(expected)) {
      passed++;
      return;
    }
    failed++;
    console.error(`FAIL: ${label}`);
    console.error(`  expected: ${JSON.stringify(expected)}`);
    console.error(`  actual:   ${JSON.stringify(actual)}`);
  };
  const source = [
    'Reached 16,181 active users and 289,760 enrollments across 80 courses.',
    'Cut infrastructure cost 60%. Managed a $550K budget.',
    'Certified partners earned 2x more. Authored 80+ open-access technical guides.',
  ].join(' ');

  equal('truthful modifier restatement', auditClaims('Reached 16,181 users', source).invented, []);
  // The normalized claim now carries no thousands separator, since grouping no
  // longer decides whether two spellings of the same number match.
  equal('inflated modifier count', auditClaims('Reached 94,772 active users', source).invented, ['94772 users']);
  equal('new training noun', auditClaims('Drove 900,000 enrollments', source).invented, ['900000 enrollments']);
  equal('truthful currency', auditClaims('Managed a $550K budget', source).invented, []);
  equal('inflated currency', auditClaims('Managed a $900K budget', source).invented, ['$900k']);
  equal('truthful multiplier', auditClaims('Partners earned 2x more', source).invented, []);
  equal('noun synonym', auditClaims('Authored 80 articles', source).invented, []);
  equal('ordinary year is ignored', auditClaims('Joined the team in 2013', source).invented, []);

  // The number binds to the NEAREST noun in the window, not the farthest (#3414).
  // Greedy, each of these bound the wrong noun while the SAME fact worded plainly
  // bound the right one — so a truthful line copied verbatim out of cv.md read as
  // a different claim from its own source, and the gate flagged it as invented.
  const claimsOf = (text) => [...metricClaims(text)].sort().join(' | ');
  equal('nearest noun wins over a farther one', claimsOf('15+ years scaling teams and platforms'), '15 years');
  equal('nearest noun wins across three modifiers', claimsOf('20+ years leading engineering organizations'), '20 years');
  equal('the plain phrasing of the same fact agrees', claimsOf('I have 15+ years of experience.'), '15 years');
  // …and the whole point of a truthful restatement passing the gate:
  equal('a verbatim experience line is not invented',
    auditClaims('15+ years scaling teams and platforms', '15+ years of experience.').invented, []);
  // #2279 is why the window is wide: one noun, several modifiers. Lazy must not
  // shrink the reach, only decide which noun wins when there are two.
  equal('a 3-modifier single-noun phrase still resolves', claimsOf('~5 live Cloud Run deployments'), '5 deployments');
  equal('and its 2-modifier paraphrase agrees', claimsOf('~5 Cloud Run deployments'), '5 deployments');
  // A number is a hard barrier for the chain, so two counts stay separate.
  equal('two counts in one sentence stay distinct', claimsOf('8 years supporting 40 engineers'), '40 engineers | 8 years');

  // A proposed plan horizon is not a claim about the past (#3655). Time units
  // belong in METRIC_NOUNS, so the stock cover-letter closing was extracted as a
  // metric and reported as invented, and no source could ever evidence it.
  equal('a proposed plan horizon is not a claim',
    claimsOf("I'd welcome the chance to talk through how I'd approach the first 90 days."), '');
  equal('the same closing in the fuller phrasing',
    claimsOf('I would welcome a conversation about the first 90 days.'), '');
  equal('an end-to-end audit stops reporting it',
    auditClaims("I'd approach the first 90 days by listening.", 'No numbers here.').invented, []);
  // Both halves are required, and each alone would silence a real claim.
  equal('a past-tense window behind the same lead is still a claim',
    claimsOf('Revenue grew in the first 12 months.'), '12 months');
  equal('a forward-looking sentence keeps a claim with no horizon lead',
    claimsOf('I would bring 20 years of experience.'), '20 years');
  equal('an ordinary time metric is untouched',
    claimsOf('Cut deployment time to 2 days.'), '2 days');
  // The marker must be in the SAME sentence, or one conditional courtesy line
  // would silence every time-unit claim in the document.
  equal('a marker in a neighbouring sentence does not reach',
    claimsOf('I would be glad to help. Revenue grew in the first 12 months.'), '12 months');
  // Scoped to time units on purpose: a count of anything else is still a count.
  equal('a non-time noun behind the same construction is unaffected',
    claimsOf("I'd start with the first 3 teams."), '3 teams');
  // The marker need not be first person: a plan is still a plan when the letter
  // frames it around the reader, or drops the pronoun entirely.
  equal('a bare modal is a forward marker too',
    claimsOf('My first 90 days would centre on the pipeline.'), '');
  equal('a reader-facing plan question is one as well',
    claimsOf('How would you approach the first 90 days?'), '');
  equal('and a proposal framed with should',
    claimsOf('Glad to talk through how the first 90 days should go.'), '');
  // Ability is not a plan: "could" frames what is possible, not what is proposed.
  equal('an ability modal is not a forward marker',
    claimsOf('Revenue could be traced to the first 12 months.'), '12 months');
  // Review of #3656: the filter was wider than the description, and in the
  // direction the gate exists to prevent. A marker anywhere in the sentence let
  // a fabricated PAST number through, so the marker must share the number's
  // CLAUSE, and a line break ends one.
  equal('a marker in a later clause does not suppress',
    claimsOf('Revenue grew in the first 99 months, and I would be glad to repeat it.'), '99 months');
  equal('a soft-wrapped line does not join two clauses',
    claimsOf('I would be glad to help\nRevenue grew in the first 99 months'), '99 months');
  // "'d" is "had" as often as "would"; a past-perfect claim is not a plan.
  equal('a past-perfect contraction is not a forward marker',
    claimsOf("I'd completed the migration in the first 12 months."), '12 months');
  equal("but 'd before a base verb still is", claimsOf("I'd approach the first 90 days."), '');
  // A decimal is not a sentence boundary. Splitting inside "1.5" put the marker
  // outside the number's own clause, so a real plan horizon stayed a claim.
  equal('a decimal horizon is still a plan', claimsOf('My first 1.5 years would focus on the pipeline.'), '');
  // ...and the VERDICT, not just `invented`: routing diagnoseCoverage through the
  // filtered matches turned a false block into a false warn whose message blamed
  // the English-only noun list for counts that were English and recognized.
  const verdictOf = (t) => {
    const r = verifyFacts(t, { sourcePaths: [], configPath: missingConfigPath });
    return `${r.verdict}${r.coverage ? ' +' + r.coverage.reason : ''}`;
  };
  // --json names the source line behind a claim that passed (#1033), and only
  // when asked: the text report and the PDF generators get the same result.
  const exampleCv = fileURLToPath(new URL('./examples/cv-example.md', import.meta.url));
  const backed = verifyFacts('- Reduced model deployment time to 4 hours.', { sourcePaths: [exampleCv], configPath: missingConfigPath, evidence: true });
  equal('a passing claim names the source line behind it', [backed.verdict, backed.evidence], ['pass', [{
    kind: 'metric', value: '4 hours', source: exampleCv, line: 23,
    text: '- Reduced model deployment time from 2 weeks to 4 hours with CI/CD pipeline (GitHub Actions + SageMaker)',
  }]]);
  equal('links keep their line numbers for evidence',
    collapseMarkdownLinks('[Profile\nlink](https://example.invalid)\n[a\nb][ref]\n\n[ref]:\nhttps://x.invalid\nKafka', { keepLines: true }).split('\n').length, 8);
  equal('a line break before a link label stays before it',
    collapseMarkdownLinks('[\nKafka](https://example.invalid) [\nSpark][r]\n\n[r]: https://x.invalid', { keepLines: true }).split('\n\n')[0], '\nKafka \nSpark');
  equal('brackets with no reference definition are text, not a link',
    collapseMarkdownLinks('Skills: [Python] [SQL] [AWS]'), 'Skills: [Python] [SQL] [AWS]');
  equal('a resolved reference does not use the definition named by its text',
    collapseMarkdownLinks('[Portfolio][p]\n\n[Portfolio]: Kafka\n\n[p]: https://example.invalid/work').replace(/\s+/g, ' ').trim(),
    'Portfolio [Portfolio]: Kafka');
  equal('a used definition under an unused one is still removed',
    collapseMarkdownLinks('[Project][p]\n\n[unused]: https://example.invalid/other\n[p]: https://example.invalid/kafka').replace(/\s+/g, ' ').trim(),
    'Project [unused]: https://example.invalid/other');
  equal('no evidence unless asked',
    'evidence' in verifyFacts('- Reduced model deployment time to 4 hours.', { sourcePaths: [exampleCv], configPath: missingConfigPath }), false);
  equal('two plan horizons do not trigger a coverage warning',
    verdictOf("I'd approach the first 90 days by listening, and the first 30 days by shipping."), 'pass');
  equal(
    'allow_metrics override',
    auditClaims('Reached 94,772 users', source, { allow_metrics: ['94,772 users'] }).invented,
    []
  );
  // An exception is written in the spelling a human reaches for, which is not
  // always the canonical noun the extractor emits. Before the allow-list was
  // folded too, this entry matched nothing and the CV stayed red.
  equal('a synonym-spelled exception is honoured',
    auditClaims('Maintained 77 repositories', source, { allow_metrics: ['77 repos'] }).invented, []);
  equal('the canonical spelling still works',
    auditClaims('Maintained 77 repositories', source, { allow_metrics: ['77 repositories'] }).invented, []);
  // and folding the allow-list must not swallow an entry no claim pattern
  // recognizes, which is what routing it through metricClaims alone would do.
  equal('a currency exception survives the folding',
    auditClaims('Managed a $900K budget', source, { allow_metrics: ['$900K'] }).invented, []);
  equal('an unrelated exception still leaves the claim invented',
    auditClaims('Maintained 77 repositories', source, { allow_metrics: ['12 repos'] }).invented, ['77 repositories']);
  equal(
    'forbidden phrase',
    auditClaims('A proven track record', source, { forbidden_phrases: ['proven track record'] }).forbidden,
    ['proven track record']
  );

  // Non-software domains. METRIC_NOUNS counted users, engineers and repos but
  // not staff, facilities or sites, so an operations/facilities/healthcare CV
  // yielded no claim at all for its headcount — the one number such a CV is
  // most likely to inflate. The gate reported a pass having checked nothing.
  const opsSource = [
    'Managed 20 staff across shift coverage: 8 scientists and 12 support personnel.',
    'Built out four facilities and ran a research program across 45 hectares.',
    'Held temperature setpoints across 3 production rooms.',
  ].join(' ');

  equal('truthful headcount', auditClaims('Managed 20 staff', opsSource).invented, []);
  equal('inflated headcount is caught', auditClaims('Managed 45 staff', opsSource).invented, ['45 staff']);
  equal('inflated specialist count is caught',
    auditClaims('Led 30 scientists', opsSource).invented, ['30 scientists']);
  equal('headcount paraphrase is not a fabrication',
    auditClaims('Managed 20 personnel', opsSource).invented, []);
  equal('inflated site count is caught',
    auditClaims('Built out 12 facilities', opsSource).invented, ['12 facilities']);
  equal('truthful area', auditClaims('Ran a program across 45 hectares', opsSource).invented, []);
  equal('inflated area is caught',
    auditClaims('Ran a program across 450 hectares', opsSource).invented, ['450 hectares']);
  equal('truthful room count', auditClaims('Setpoints across 3 rooms', opsSource).invented, []);
  equal('inflated room count is caught',
    auditClaims('Setpoints across 30 rooms', opsSource).invented, ['30 rooms']);

  // Non-ASCII digits: every claim pattern here is written with ASCII \d, so a
  // CV in ar/hi/ja/zh produced ZERO claims and the gate reported a pass having
  // checked nothing — in five markets this repo ships mode sets for.
  const foldSource = 'Reached 16,181 active users across 80 courses. Cut cost 60%.';
  equal('fabricated full-width metric is caught', auditClaims('Reached ９４，７７２ users', foldSource).invented, ['94772 users']);
  equal('fabricated Arabic-Indic metric is caught', auditClaims('Reached ٩٤٧٧٢ users', foldSource).invented, ['94772 users']);
  equal('fabricated Devanagari metric is caught', auditClaims('Reached ९४७७२ users', foldSource).invented, ['94772 users']);
  equal('fabricated Arabic percentage is caught', auditClaims('Cut cost ٩٩٪', foldSource).invented, ['99%']);
  // …and the folding must not turn a TRUTHFUL localized CV red.
  equal('truthful Arabic-Indic metric passes', auditClaims('Reached ١٦١٨١ users', foldSource).invented, []);
  equal('truthful full-width metric passes', auditClaims('Reached １６，１８１ users', foldSource).invented, []);

  // Thousands grouping must not decide whether a claim matches: the extraction
  // pattern stops at a space, so "16 181 users" used to yield "181 users" — a
  // claim no source contains.
  equal('space-grouped thousands compare equal', auditClaims('Reached 16 181 users', foldSource).invented, []);
  equal('ungrouped compares equal to a grouped source', auditClaims('Reached 16181 users', foldSource).invented, []);
  equal('a fabricated space-grouped number is still caught', auditClaims('Reached 94 772 users', foldSource).invented, ['94772 users']);
  // Multi-group values fold in full: `.replace(/…/g)` evaluates each separator
  // against the ORIGINAL string, where every group is preceded by a space, not
  // a digit, so the lookbehind passes at each one (CodeRabbit asked).
  equal('a multi-group number folds completely', auditClaims('Reached 1 234 567 users', 'Reached 1234567 active users.').invented, []);
  equal('an eight-digit multi-group number folds too', auditClaims('Reached 12 345 678 users', 'Reached 12345678 active users.').invented, []);
  // Period grouping is the convention in several of the markets this repo
  // ships mode sets for, so a period-grouped source and a comma-grouped CV
  // describe the same number and must compare equal in both directions.
  equal('a period-grouped CV matches a comma-grouped source',
    auditClaims('Reached 16.181 users', foldSource).invented, []);
  equal('a comma-grouped CV matches a period-grouped source',
    auditClaims('Reached 16,181 users', 'Reached 16.181 active users.').invented, []);
  equal('a fabricated period-grouped number is still caught',
    auditClaims('Reached 94.772 users', foldSource).invented, ['94772 users']);
  // Widening the class must not eat an ordinary decimal, which is what the
  // exactly-three-digit window is for.
  equal('a decimal is not read as grouping',
    auditClaims('Cut build time to 2.5 hours', 'Cut build time to 2.5 hours.').invented, []);
  // Assert the canonical form directly, not just that the two sides agree:
  // the case above puts '2.5 hours' on BOTH sides of auditClaims, so a
  // regression that stripped the period from every claim would keep them
  // equal and stay green while silently folding 2.5 into 25. Pinning the
  // output of normalizeClaim is what makes this case able to fail.
  equal('an ordinary decimal survives normalization',
    normalizeClaim('2.5 hours'), '2.5 hours');
  // A four-digit left part is a year, not a group: nothing is joined.
  equal('a year is not glued to the next number', auditClaims('Joined in 2026 100 users', foldSource).invented, ['100 users']);

  // The employer/title triggers used to be lowercase-only (plain /g), so the
  // phrasing a CV actually uses — a capitalised bullet — produced NO claim,
  // and a fabricated employer shipped unflagged. This is the half of the gate
  // that enforces "authorship claims are non-negotiable".
  const kinds = (text) => factClaims(text).map((f) => `${f.kind}:${f.value}`);
  equal('a capitalised CV bullet yields employer + title',
    kinds('- Worked at Initech as a Principal Engineer'),
    ['employer:initech', 'title:principal engineer']);
  equal('the lowercase phrasing still works',
    kinds('he worked at Initech as a Principal Engineer'),
    ['employer:initech', 'title:principal engineer']);
  equal('Joined, capitalised', kinds('Joined Globex in 2024'), ['employer:globex']);
  equal('Employer: label, capitalised', kinds('Employer: Initech'), ['employer:initech']);
  // A lowercase connector is part of the title: truncating at it made "Head of
  // Data" and "Head of Engineering" the same claim, so an inflated title
  // matched the real one and passed (CodeRabbit review).
  equal('a connector keeps the title whole', kinds('Served as Head of Data'), ['title:head of data']);
  equal('an inflated title is a different claim', kinds('Served as Head of Engineering'), ['title:head of engineering']);
  equal('a longer title survives too', kinds('Served as Vice President of Sales'), ['title:vice president of sales']);
  // The title expression is duplicated across the two alternatives, so the
  // connector must be covered on the "Worked at X as Y" branch as well — a fix
  // applied to one and not the other would pass every test above (CodeRabbit).
  equal('the connector works on the worked-at branch too',
    kinds('Worked at Initech as Head of Data'),
    ['employer:initech', 'title:head of data']);
  // The capture stays case-SENSITIVE: only the triggers are relaxed, so
  // ordinary prose is never read as an employer or title claim.
  equal('ordinary prose is not a claim', kinds('Worked at the office as a manager'), []);
  equal('ordinary prose, lowercase', kinds('joined the team as a contractor'), []);

  // A block boundary is a sentence break: gluing two list items let the title
  // capture chain across them ("Principal Engineer Built"), a string no source
  // contains — a truthful CV failing the gate.
  equal('a title does not chain across a list-item boundary',
    kinds('<ul><li>Worked at Initech as a Principal Engineer</li><li>Built pipelines</li></ul>'),
    ['employer:initech', 'title:principal engineer']);
  // #2279 — the modifier count must never decide whether a claim exists. The
  // source words the fact with three modifiers, the CV with two: at the old
  // {0,2} window the claim was extracted from the CV side only, and a true
  // statement failed the gate.
  const modifierSource = 'Consolidated 25+ services down to ~5 live Cloud Run deployments.';
  equal(
    'same number, fewer modifiers in the CV',
    auditClaims('25+ services consolidated to ~5 Cloud Run deployments', modifierSource).invented,
    []
  );
  equal(
    'same number, more modifiers in the CV',
    auditClaims('Consolidated to ~5 live production Cloud Run deployments', modifierSource).invented,
    []
  );
  // The direction that matters: a CHANGED number hid behind the 3-modifier
  // phrasing, because the CV side yielded no claim to compare at all.
  equal(
    'changed number behind three modifiers is caught',
    auditClaims('Consolidated to ~9 live Cloud Run deployments', modifierSource).invented,
    ['9 deployments']
  );
  equal(
    'changed number with the plain phrasing is still caught',
    auditClaims('Consolidated to ~9 Cloud Run deployments', modifierSource).invented,
    ['9 deployments']
  );
  // A wider window must not let the chain jump over an intervening figure to
  // bind a number to a noun it does not count. The source states the two facts
  // in SEPARATE sentences on purpose: with identical text on both sides, a
  // wrong "7 hours" extraction would appear on both and cancel itself out, so
  // the assertion would pass while proving nothing. Both nouns are metric
  // nouns, so each real claim is independently evidenced and the only thing
  // that can surface as invented is a cross-number binding.
  const numericBarrierSource = 'Ran 7 tests. Logged 40 hours.';
  equal(
    'a figure still blocks the chain',
    auditClaims('Ran 7 tests over 40 hours', numericBarrierSource).invented,
    []
  );
  equal(
    'no cross-number binding invents evidence',
    auditClaims('Shipped 3 integrations', 'Shipped 3 features across 12 integrations').invented,
    ['3 integrations']
  );

  // A magnitude suffix belongs to the number, not the modifier window. Without
  // that, "50k users" normalized to "50 users" and matched a CV saying 50 — the
  // gate passed a 1000x inflation while catching a smaller "900 users".
  equal(
    'an inflated magnitude suffix is caught',
    auditClaims('Grew the product to 50k users', 'Reached 50 users.').invented,
    ['50k users']
  );
  equal(
    'a magnitude claim the source supports still passes',
    auditClaims('Grew to 50k users', 'Reached 50k users.').invented,
    []
  );
  equal(
    'a lowercase m suffix is caught too',
    auditClaims('Drove 1.5M downloads', 'Drove 50 downloads.').invented,
    ['1.5m downloads']
  );
  equal(
    'an uppercase B suffix is caught too',
    auditClaims('Reached 2B users', 'Reached 1B users.').invented,
    ['2b users']
  );
  // A spelled-out magnitude belongs to the number for the same reason the suffix
  // does, and folds onto that suffix so the two spellings of one quantity are one
  // claim. Left in the modifier window it normalized away, and "Served 50 users"
  // then read as evidence for "Served 50 million users".
  //
  // Asserting on metricClaims directly (not auditClaims(...).invented) matters
  // here: target and source text are identical, so an empty `invented` list would
  // pass even if metricClaims extracted nothing at all — these assert the real
  // claim a truthful CV would produce.
  equal(
    'a spelled-out magnitude joins the number',
    [...metricClaims('Reached 50 million users')],
    ['50m users']
  );
  equal(
    'the two spellings of one quantity compare equal',
    auditClaims('Reached 50M users', 'Reached 50 million users.').invented,
    []
  );
  equal(
    'a spelled-out inflation is caught',
    auditClaims('Reached 50 million users', 'Reached 50 users.').invented,
    ['50m users']
  );
  equal(
    'a decimal spelled-out magnitude joins the number',
    [...metricClaims('Served 1.5 million customers')],
    ['1.5m customers']
  );
  equal(
    'a thousand spelled-out magnitude joins the number',
    [...metricClaims('Served 50 thousand users')],
    ['50k users']
  );
  equal(
    'an ordinary modifier is still not a magnitude',
    [...metricClaims('Served 50 active users')],
    ['50 users']
  );
  equal(
    'a word merely starting with a magnitude word is not one',
    [...metricClaims('Served 50 millionaire users')],
    ['50 users']
  );
  // The suffix must still END the token, so a unit that merely starts with k/m/b
  // keeps its previous normalization.
  equal(
    'a unit beginning with a suffix letter is unaffected',
    [...metricClaims('Shipped 50kg servers')],
    ['50 servers']
  );

  // Scope-verb inflation (#3685). Neither of the two cases below changes a
  // number, so every check above passes them: "led" where the source says
  // "contributed" is a fact to a reader and invisible to a metric gate.
  const scopeOf = (target, source) => scopeInflationClaims(target, source).map(claim => claim.value);
  const scopeSource = 'Contributed to the migration to a service architecture. Implemented the ingest pipeline.';

  equal('an upgraded scope verb is caught',
    scopeOf('Led the migration to a service architecture', scopeSource),
    ['led the migration to a service architecture']);
  equal('the bare phrasing of the same escalation is caught',
    scopeOf('Led the migration', 'Contributed to the migration'), ['led the migration']);
  equal('tier 3 over tier 2 is caught',
    scopeOf('Architected the ingest pipeline', scopeSource), ['architected the ingest pipeline']);
  // The gate must report the source line, not just the offending bullet: the
  // user fixes this in cv.md, and "which line" is the whole question.
  equal('the closest source line is reported',
    scopeInflationClaims('Led the migration to a service architecture', scopeSource)
      .map(claim => claim.sourceLine),
    ['Contributed to the migration to a service architecture']);

  // …and the four ways this must stay silent. A fact gate that blocks a
  // truthful CV is the failure mode this file's history is mostly about.
  equal('an equal verb is not an escalation',
    scopeOf('Implemented the ingest pipeline', scopeSource), []);
  equal('a stronger source is not an escalation',
    scopeOf('Implemented the ingest pipeline', 'Architected the ingest pipeline.'), []);
  equal('a bullet with no matching source entry is left alone',
    scopeOf('Led the quarterly hiring committee', scopeSource), []);
  equal('a source stating the mandate in another sentence is respected',
    scopeOf('Led the payments rewrite',
      'Contributed to the payments rewrite. I led that payments effort end to end.'), []);
  // A source bullet that asserts no scope at all cannot be the weaker side of
  // a comparison. Before source statements were required to carry a verb, this
  // reported every sourced bullet whose source simply worded it differently.
  equal('a source with no scope verb is not evidence of inflation',
    scopeOf('Built the billing migration', 'The billing migration shipped in March.'), []);
  // ...but "worked on" IS the participation wording #3685 names, and reading
  // it as no-evidence let every tier-2 and tier-3 rewrite of it through.
  equal('worked on is participation evidence',
    scopeOf('Built the billing migration', 'Worked on the billing migration.'),
    ['built the billing migration']);
  equal('and the issue\'s own pairing of it',
    scopeOf('Led the migration', 'Worked on the migration.'), ['led the migration']);
  // `worked at` is employment, not scope. Scoring it as tier 1 would turn
  // every employer line into evidence that the candidate merely participated
  // in whatever it happened to share a noun with.
  equal('worked at is not scope evidence',
    scopeOf('Led the migration', 'Worked at Acme Labs on the migration.'), []);

  // A verb governs its own work item, not every item in the sentence. The
  // statement-wide tier let the strong half vouch for the weak one.
  const compound = 'Contributed to the billing migration and led the payments rewrite.';
  equal('a compound source does not lend its strong verb to the weak half',
    scopeOf('Led the billing migration.', compound), ['led the billing migration']);
  equal('and the half that really is tier 3 still passes',
    scopeOf('Led the payments rewrite.', compound), []);
  // The target side is clause-scoped too. Reading only the statement-initial
  // verb skipped a compound bullet entirely, because it opens at tier 1 and
  // the tier-3 half was never compared to anything.
  equal('a compound TARGET bullet is checked clause by clause',
    scopeOf('Contributed to the billing migration and led the payments rewrite.',
      'Contributed to the payments rewrite.'),
    ['led the payments rewrite']);
  // factStatements does not split on commas, so a bullet opening with a
  // modifier had no recognisable opening verb at all.
  equal('a bullet opening with a modifier is still checked',
    scopeOf('As tech lead, drove the migration.', 'Contributed to the migration.'),
    ['drove the migration']);
  // The whole bullet is still what gets quoted back, even though the clause is
  // what gets claimed.
  equal('the quoted CV line is the whole bullet, not the clause',
    scopeInflationClaims('As tech lead, drove the migration.', 'Contributed to the migration.')
      .map(claim => claim.line),
    ['As tech lead, drove the migration']);
  // "Led to" is causation, not a mandate. Splitting the target into clauses is
  // what puts a mid-sentence "and led to ..." at the start of one, where it
  // would otherwise read as a tier-3 ownership claim.
  equal('led to is a result, not an ownership claim',
    scopeOf('Refactored the pipeline and led to a faster speedup.', 'Contributed to the speedup.'),
    []);
  // The bare form opening a line is a job title. Read as a verb it blocked a
  // truthful CV: a summary line naming the role, against a source bullet that
  // says the candidate contributed to the same work item.
  equal('a leading job title is not an ownership claim',
    scopeOf('Lead backend engineer for the billing migration.', 'Contributed to the billing migration.'),
    []);
  equal('a title followed straight by a preposition is not an ownership claim',
    scopeOf('Architect for the payments platform.', 'Contributed to the payments platform.'),
    []);
  // A determiner marks the verb: the present-tense bullet of a current role is
  // still an ownership claim, and still checked.
  equal('present-tense "Lead the ..." is still an ownership claim',
    scopeOf('Lead the billing migration.', 'Contributed to the billing migration.'),
    ['lead the billing migration']);
  equal('a plural object after "Lead" is still the verb',
    scopeOf('Lead engineers through the billing migration.', 'Contributed to the billing migration.'),
    ['lead engineers through the billing migration']);

  // Several tier words are also ordinary nouns, so scoring every token let a
  // product name stand in for the verb: `drive` in "Google Drive" scored the
  // clause tier 3 and vouched for any ownership claim linked to it.
  equal('a noun homograph does not set the clause tier',
    scopeOf('Led the Google Drive integration.', 'Built the Google Drive integration.'),
    ['led the google drive integration']);

  // One shared token is not enough to call two entries the same work item.
  equal('a single shared token does not link unrelated entries',
    scopeOf('Designed the onboarding automation.', 'Supported the onboarding revamp for new hires.'),
    []);
  // ...and it stays one token however many times the bullet repeats it.
  // Counting matches rather than distinct matches let a repeated word clear the
  // two-token threshold by itself.
  equal('a repeated word is still one shared token',
    scopeOf('Owned the payments platform migration to payments v2.', 'Contributed to payments.'),
    []);
  // The guard must not swing the other way: two genuinely distinct shared
  // tokens still link, repetition or not.
  equal('two distinct shared tokens still link',
    scopeOf('Owned the payments platform migration to payments v2.',
      'Contributed to the payments platform.'),
    ['owned the payments platform migration to payments v2']);
  // Tier 1 claims participation, so it can never be an escalation.
  equal('a participation verb is never flagged',
    scopeOf('Supported the billing migration', 'Worked on the billing migration.'), []);
  // A real CV is a bullet list, and the marker survives stripMarkup. Left on,
  // it prefixed the claim value ("- led the migration"), which no allow_facts
  // entry a user would write can match — the escape hatch was unusable on
  // exactly the input this check exists for.
  equal('a bulleted CV yields the same claim as a plain sentence',
    scopeOf('- Led the migration', '- Contributed to the migration'), ['led the migration']);
  equal('a bulleted source is still matched',
    scopeInflationClaims('* Led the migration', '• Contributed to the migration')
      .map(claim => claim.sourceLine),
    ['Contributed to the migration']);

  // Unsourced adoption and reach claims (#3685), the other class that reads as
  // a fact while naming no number.
  const adoptionOf = (target, source) => adoptionClaims(target, source).map(claim => claim.value).sort();

  equal('an unsourced adoption claim is caught',
    adoptionOf('Internal tooling used daily across the engineering org', scopeSource),
    ['across the engineering org', 'used daily']);
  equal('company-wide reach with no source is caught',
    adoptionOf('Rolled the linter out company-wide', scopeSource), ['company-wide']);
  equal('a sourced adoption claim passes',
    adoptionOf('Used daily by the team', 'The tool is used daily by the platform team.'), []);
  // Matched per pattern, not per exact phrase, so a source wording its own
  // adoption differently still supports the generated line.
  equal('a differently worded source adoption claim still supports it',
    adoptionOf('Used daily across the engineering org',
      'Used daily by six teams across the wider org.'), []);
  // Both spellings of the long form. `org-wide` alone let an unsourced reach
  // claim through whenever the CV spelled the word out.
  equal('organization-wide is caught',
    adoptionOf('Rolled the linter out organization-wide.', scopeSource), ['organization-wide']);
  equal('organisation-wide is caught too',
    adoptionOf('Rolled the linter out organisation-wide.', scopeSource), ['organisation-wide']);
  // The source side is a lemma on purpose. Requiring it to repeat the CV's
  // exact phrasing punished paraphrase, which is what a tailored CV always
  // does to a source line.
  equal('a source that states adoption in its own words supports the claim',
    adoptionOf('Adopted by 3 teams.', 'Three teams adopted the tool.'), []);
  equal('and a reach claim the source words as a phrase, not a compound',
    adoptionOf('Rolled out company-wide.', 'The tool went out across the whole company.'), []);
  // `standard` was the one check whose source side was still a bare word, so
  // the wording a source most often uses for this claim did not count.
  equal('a standardised source evidences a standard-across claim',
    adoptionOf('Became standard across the platform teams.',
      'Standardised the linter across every team.'), []);
  equal('and the plural noun does too',
    adoptionOf('Became standard across the platform teams.',
      'Set coding standards for every team.'), []);
  equal('but a source that claims no standard at all is still caught',
    adoptionOf('Became standard across the platform teams.', 'Implemented a linter.'),
    ['standard across']);
  // Matched per statement: collapsing the document first let a phrase form
  // across a line break that neither line contains, and the resulting claim
  // had no CV line to quote back.
  equal('a phrase spanning two statements is not a claim',
    adoptionOf('...we used\nDaily standups ran on it.', 'nothing relevant here'), []);
  equal('every adoption claim carries the line it came from',
    adoptionClaims('Built internal tooling, used daily across the engineering org.', scopeSource)
      .every(claim => typeof claim.line === 'string' && claim.line.length > 0),
    true);

  // Simplified Chinese (#5290). Negative cases first: a bigram is a smaller
  // unit than an English word, so a wrong link is where a false block comes from.
  const zhScopeOf = (target, source) => scopeInflationClaims(target, source, 'zh').map(claim => claim.value);
  equal('zh: unrelated items sharing one bigram do not link',
    zhScopeOf('主导了计费系统迁移。', '参与了日志系统重构。'), []);
  equal('zh: unrelated items sharing two bigrams do not link',
    zhScopeOf('主导了订单系统性能优化。', '参与了客服工单系统。'), []);
  equal('zh: the same Latin tool on a different item does not link',
    zhScopeOf('主导了Kafka消息队列迁移。', '参与了Kafka集群扩容。'), []);
  equal('zh: 参与A，主导B does not vouch for 主导A',
    zhScopeOf('主导了计费系统迁移。', '参与了计费系统迁移，主导了支付模块重构。'), ['主导了计费系统迁移']);
  equal('zh: 参与A，主导B still vouches for 主导B',
    zhScopeOf('主导了支付模块重构。', '参与了计费系统迁移，主导了支付模块重构。'), []);
  equal('zh: a noun that starts with a verb is not a scope claim',
    zhScopeOf('负责人：计费系统迁移。', '参与了计费系统迁移。'), []);
  equal('zh: 负责人 with no punctuation after it is still a noun',
    zhScopeOf('负责人计费系统迁移。', '参与了计费系统迁移。'), []);
  equal('zh: an object that opens with 人 keeps the verb (主导人工智能)',
    zhScopeOf('主导人工智能平台建设。', '参与人工智能平台建设。'), ['主导人工智能平台建设']);
  equal('zh: 支持人工智能… is ranked, so it does not vouch for 主导',
    zhScopeOf('主导人工智能平台建设。', '支持人工智能平台建设。'), ['主导人工智能平台建设']);
  equal('zh: 参与A并主导B still vouches for 主导B',
    zhScopeOf('主导了支付模块重构。', '参与了计费系统迁移并主导了支付模块重构。'), []);
  equal('zh: 参与A并主导B does not vouch for 主导A',
    zhScopeOf('主导了计费系统迁移。', '参与了计费系统迁移并主导了支付模块重构。'), ['主导了计费系统迁移']);
  equal('zh: 合并 before a scope verb is not split',
    zhScopeOf('主导了代码合并完成流程改造。', '参与了代码合并完成流程改造。'), ['主导了代码合并完成流程改造']);
  equal('zh: an adverb before a weaker source verb does not make it vouch',
    zhScopeOf('主导了计费系统迁移。', '深度参与了计费系统迁移。'), ['主导了计费系统迁移']);
  equal('zh: an adverb before an equal source verb still vouches',
    zhScopeOf('主导了计费系统迁移。', '主要负责计费系统迁移。'), []);
  equal('zh: 独立 stays part of the verb, not a stripped adverb',
    zhScopeOf('独立负责计费系统迁移。', '负责计费系统迁移。'), []);
  // Positive cases.
  equal('zh: 参与 rewritten as 主导 is caught',
    zhScopeOf('主导了计费系统迁移。', '参与了计费系统迁移。'), ['主导了计费系统迁移']);
  equal('zh: the longest verb wins (独立完成 over 完成, 协助 over 完成)',
    zhScopeOf('独立完成数据库切换。', '协助完成数据库切换。'), ['独立完成数据库切换']);
  equal('zh: a particle does not change the item',
    zhScopeOf('主导计费系统的迁移。', '参与了计费系统迁移工作。'), ['主导计费系统的迁移']);
  equal('zh: one Latin name plus one bigram links',
    zhScopeOf('主导了Kafka迁移。', '参与Kafka迁移。'), ['主导了kafka迁移']);
  equal('zh: 负责 to 主导 passes (same tier)',
    zhScopeOf('主导了计费系统迁移。', '负责计费系统迁移。'), []);
  equal('zh: a subject-led source vouches',
    zhScopeOf('主导了计费系统迁移。', '我负责计费系统迁移。'), []);
  equal('zh: an unranked source verb vouches',
    zhScopeOf('主导了计费系统迁移。', '推动了计费系统迁移。'), []);
  equal('zh: the target side is clause-scoped too',
    zhScopeOf('参与了日志系统重构，并主导了计费系统迁移。', '参与了计费系统迁移。'), ['主导了计费系统迁移']);
  equal('zh: a comma-less 并 splits the target too',
    zhScopeOf('参与了日志系统重构并主导了计费系统迁移。', '参与了计费系统迁移。'), ['主导了计费系统迁移']);
  equal('zh: a markdown bullet is read like a sentence',
    zhScopeOf('- 主导了计费系统迁移', '- 参与了计费系统迁移'), ['主导了计费系统迁移']);

  const zhAdoptionOf = (target, source) => adoptionClaims(target, source, 'zh').map(claim => claim.value).sort();
  equal('zh: 被全公司采用 without a source warns',
    zhAdoptionOf('内部工具被全公司采用。', '开发了内部工具。'), ['全公司', '被全公司采用']);
  equal('zh: 推广至全公司 in the source supports it',
    zhAdoptionOf('内部工具被全公司采用。', '内部工具已推广至全公司。'), []);
  equal('zh: 日活 and 服务…用户 without a source warn',
    zhAdoptionOf('服务日活十万用户。', '开发了内部工具。'), ['日活', '服务日活十万用户']);
  equal('zh: 微服务 and 用户增长 in the source are not reach evidence',
    zhAdoptionOf('服务十万用户。', '负责微服务拆分和用户增长平台。'), ['服务十万用户']);
  equal('zh: a verbatim reach statement in the source supports the claim',
    zhAdoptionOf('服务日活十万用户。', '平台服务日活十万用户。'), []);
  equal('zh: a source that states reach supports the claim',
    zhAdoptionOf('服务十万用户。', '平台用户规模达到十万。'), []);
  equal('zh: a source with a user count supports the claim',
    zhAdoptionOf('服务十万用户。', '支撑了十万用户的访问。'), []);
  equal('zh: an English adoption phrase is not read on the zh path',
    zhAdoptionOf('Used daily across the engineering org.', '开发了内部工具。'), []);

    equal('zh: a generic Skills clause cannot vouch for a scope upgrade',
    zhScopeOf('主导了计费系统迁移。',
      '参与了计费系统迁移。\n熟悉分布式系统。'),
    ['主导了计费系统迁移']);

  equal('zh: one shared bigram is not enough for unranked vouching',
    zhScopeOf('主导了计费系统迁移。',
      '参与了计费系统迁移。\n熟悉日志系统。'),
    ['主导了计费系统迁移']);

  equal('zh: a sufficiently matching unranked clause still vouches',
    zhScopeOf('主导了计费系统迁移。',
      '参与了计费系统迁移。\n熟悉计费系统迁移。'),
    []);

  console.log(`verify-cv-facts self-test: ${passed} passed, ${failed} failed`);
  return failed ? 1 : 0;
}

/** Print advisory facts (unsourced adoption claims, possible verb drift) for a human to confirm. */
export function printAdvisoryFacts(facts = [], print = console.warn) {
  for (const claim of facts) {
    const { kind, value, line, sourceLine } = claim;
    if (kind === 'drift') {
      print(`  - possible verb drift: ${value}`);
      if (line && line !== value) print(`      CV:     ${line}`);
      if (sourceLine) print(`      source: ${sourceLine}`);
      const advice = driftClaimAdvice(claim);
      print(`      ${advice[0].toUpperCase()}${advice.slice(1)}`);
      continue;
    }
    print(`  - unsourced ${kind} claim: ${value}`);
    if (line && line !== value) print(`      CV: ${line}`);
  }
}

/**
 * Print everything that made a verdict 'warn': advisory phrases, advisory
 * facts, and what the gate could not read.
 *
 * One function for the CLI and every renderer that calls assertFacts. The
 * renderers used to print the phrases and facts themselves and leave out the
 * coverage note, so a document the gate could not read showed a warning header
 * with no reason under it (#5348).
 *
 * @param {{warnings?: string[], advisoryFacts?: object[], unverifiableCounts?: string[], coverage?: {message: string, spans: string[]}|null}} result
 * @param {(line: string) => void} [print]
 */
export function printFactWarnings(result, print = console.warn) {
  for (const phrase of result.warnings ?? []) print(`  - advisory phrase: ${phrase}`);
  printAdvisoryFacts(result.advisoryFacts, print);
  for (const claim of result.unverifiableCounts ?? []) {
    const noun = countedNounWord(countPhraseWords(claim)) ?? claim.trim().split(/\s+/).pop();
    print(`  - count not checked: this CV states "${claim}"; no source counts ${noun}`);
  }
  if (result.coverage) {
    print(`  - not checked: ${result.coverage.message}`);
    for (const span of result.coverage.spans.slice(0, 8)) print(`      ${span}`);
  }
}

/**
 * What a second check of a document found that the first did not, ready for
 * printFactWarnings(): a caller that checks twice has already reported the rest.
 *
 * @param {{warnings?: string[], advisoryFacts?: object[], unverifiableCounts?: string[], coverage?: object}} first
 * @param {{warnings?: string[], advisoryFacts?: object[], unverifiableCounts?: string[], coverage?: object}} second
 * @returns {{warnings: string[], advisoryFacts: object[], unverifiableCounts?: string[], coverage: object|null}|null}
 *   null when there is nothing new.
 */
export function newFactWarnings(first, second) {
  const factKey = ({ kind, value }) => `${kind}\u0000${value}`;
  const seenFacts = new Set((first.advisoryFacts ?? []).map(factKey));
  const seenPhrases = new Set(first.warnings ?? []);
  const warnings = (second.warnings ?? []).filter((phrase) => !seenPhrases.has(phrase));
  const advisoryFacts = (second.advisoryFacts ?? []).filter((fact) => !seenFacts.has(factKey(fact)));
  const seenCounts = new Set(first.unverifiableCounts ?? []);
  const unverifiableCounts = (second.unverifiableCounts ?? []).filter((claim) => !seenCounts.has(claim));
  const coverage = first.coverage ? null : (second.coverage ?? null);
  if (!warnings.length && !advisoryFacts.length && !unverifiableCounts.length && !coverage) return null;
  // Only present when this check added one, so callers that compare the
  // object keep their shape.
  return { warnings, advisoryFacts, ...(unverifiableCounts.length ? { unverifiableCounts } : {}), coverage };
}

/** Run the fact validator CLI and return its process exit code. */
export function runCli(args = process.argv.slice(2)) {
  if (args.length === 1 && args[0] === '--self-test') {
    const fixtureDir = mkdtempSync(join(tmpdir(), 'career-ops-cv-facts-'));
    try {
      return runSelfTest(join(fixtureDir, 'cv-facts.json'));
    } finally {
      rmdirSync(fixtureDir);
    }
  }
  let parsed;
  try {
    parsed = parseCliArgs(args);
  } catch (err) {
    console.error(`ERROR: ${err.message}`);
    return 1;
  }
  if (parsed.help || !parsed.targetArg) {
    console.log(usage());
    return parsed.help ? 0 : 1;
  }
  const targetPath = resolveInputPath(parsed.targetArg);
  if (!existsSync(targetPath)) {
    console.error(`ERROR: target file not found: ${parsed.targetArg}`);
    return 1;
  }
  // An explicit --source that does not exist is a typo, not empty evidence.
  // Read as '' it blocked every claim in the CV and told the user to "Add
  // career evidence" to cv.md, for facts their real cv.md holds.
  // generate-latex.mjs refuses the same case ("--source file not found"). The
  // default sources are left alone: article-digest.md is optional.
  const missingSources = parsed.sourcePaths.filter((p) => !existsSync(resolveInputPath(p)));
  if (missingSources.length > 0) {
    console.error(`ERROR: --source file not found: ${missingSources.join(', ')}`);
    return 1;
  }
  if (parsed.sourcePaths.length === 0 && !existsSync(DEFAULT_SOURCES[0])) {
    console.error(`ERROR: cv.md not found: ${DEFAULT_SOURCES[0]}`);
    return 1;
  }
  try {
    const result = verifyFacts(readFileSync(targetPath, 'utf-8'), {
      sourcePaths: parsed.sourcePaths.length ? parsed.sourcePaths : DEFAULT_SOURCES,
      configPath: parsed.configPath,
      cwd: process.cwd(),
      evidence: parsed.json,
      allowAsk: parsed.allowAsk,
      targetIsHtml: /\.html?$/i.test(targetPath),
    });
    // On stderr, before any verdict line and regardless of it: with no config
    // the phrase lists are empty, so "passed" below means the phrase check never
    // ran. stdout stays clean so --json remains parseable.
    if (result.configMissing) {
      console.error(`⚠️  fact-gate config not found: ${parsed.configPath} — forbidden/advisory phrase checks did not run.`);
    }
    if (parsed.json) {
      console.log(JSON.stringify(result));
      return result.verdict === 'block' ? 1 : 0;
    }
    if (result.verdict === 'pass') {
      console.log(`CV fact check passed: ${basename(targetPath)}`);
      return 0;
    }
    if (result.verdict === 'warn') {
      console.error(`CV fact check warning: ${basename(targetPath)}`);
      printFactWarnings(result, console.error);
      return 0;
    }
    console.error(`CV fact check failed: ${basename(targetPath)}`);
    if (result.invented.length) {
      console.error('\nMetric-like claims absent from sources:');
      for (const claim of result.invented) console.error(`  - ${claim}`);
    }
    if (result.unsupportedFacts.length) {
      console.error('\nNon-metric facts absent from sources:');
      for (const claim of result.unsupportedFacts) {
        const { kind, value, line, sourceLine } = claim;
        console.error(`  - ${kind}: ${value}`);
        if (line && line !== value) console.error(`      CV:     ${line}`);
        if (sourceLine) console.error(`      source: ${sourceLine}`);
        if (kind === 'scope' || kind === 'drift') {
          const advice = kind === 'scope' ? scopeClaimAdvice(claim) : driftClaimAdvice(claim);
          console.error(`      ${advice[0].toUpperCase()}${advice.slice(1)}`);
        }
        if (kind === 'hidden' || kind === 'ask-first') {
          const advice = withheldClaimAdvice(claim);
          console.error(`      ${advice[0].toUpperCase()}${advice.slice(1)}`);
        }
      }
    }
    if (result.forbidden.length) {
      console.error('\nForbidden phrases found:');
      for (const phrase of result.forbidden) console.error(`  - ${phrase}`);
    }
    console.error(`\n${factSourceAdvice()}`);
    return 1;
  } catch (err) {
    if (parsed.json) {
      console.log(JSON.stringify({ verdict: 'block', invented: [], unsupportedFacts: [], advisoryFacts: [], unverifiableCounts: [], forbidden: [], warnings: [], coverage: null, evidence: [], errors: [err.message] }));
      return 1;
    }
    console.error(`ERROR: ${err.message}`);
    return 1;
  }
}

if (isMainModule(import.meta.url)) {
  process.exitCode = runCli();
}
