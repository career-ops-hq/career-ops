#!/usr/bin/env node

/**
 * classify-tier.mjs — Seniority-tier classifier for job titles
 *
 * Classifies a job title into one of the following tiers:
 *   - 'intern'
 *   - 'entry'
 *   - 'mid'
 *   - 'senior'
 *
 * It uses weighted keyword matching to handle conflicts (higher weight wins).
 * Default tier is 'mid' if no keywords match.
 */

import { validateFlags } from './lib/cli-flags.mjs';
import { isMainModule } from './lib/is-main-module.mjs';

// "CTO" and "Head," are the level only when they are the role itself, so both
// must open the title (#10694). "EA - CEO", "Nurse, Hilton Head, SC" and "CFO
// Advisory Consultant" only mention them.
const ROLE_ENDS = '(?=\\s*(?:$|[,;:|/()\\[&+\\u2013\\u2014]|-\\s|and\\b|of\\b|at\\b|in\\b))';
// "Assistance" is a department, "assistant" is another role.
const NOT_FOR_ANOTHER_ROLE = `(?!.{0,80}\\b(?:assist(?!ance|ed|ing|ive|\\b)\\w*|asist\\w*|secretary|analyst|consultant)\\s*(?:$|[,;:|/()\\[\\u2013\\u2014-]|(?:20\\d{2}|to|in|at|for|with|remote|hybrid|summer|winter|[mwfd]/[mwfd])\\b))`;
// Up to three words may qualify the role ("Interim CFO", "Group CTO").
const QUALIFIERS = '(?:(?!(?:(?:assist|asist|secretar|advis[eo]r)\\w{0,8}|office|ea|pa|to|of|for|with|by|des|du|del|dem|der)\\s)[\\p{L}\\d][\\p{L}\\d.-]{0,29}\\s{1,3}){0,3}';
const CO_TITLE = '(?:(?:(?:co-?)?founder|president|chair(?:man|woman)?)\\s{0,3}(?:[,/(&+\\u2013\\u2014-]|and\\b)\\s{0,3}){0,2}';
// The acronyms of C-Level in lib/title-level.mjs.
const CHIEF_ACRONYM = new RegExp(`^(\\s*${CO_TITLE}${QUALIFIERS}(?:co-)?)c[eftio]o\\b${ROLE_ENDS}${NOT_FOR_ANOTHER_ROLE}`, 'iu');
const chiefAcronymAt = (text) => text.match(CHIEF_ACRONYM)?.[1].length ?? -1;

/**
 * Classifies a job title into exactly one seniority tier.
 *
 * NOTE: Unrecognized or plain titles (e.g., "Software Engineer" with no explicit level
 * indicators) fall back to 'mid' as the default/unknown bucket. Consequently, configuring
 * `skip_tiers: [mid]` in portals.yml will exclude most unmatched/ordinary listings, not
 * just explicit mid-level roles.
 *
 * @param {string} title - The job title to classify.
 * @returns {'intern' | 'entry' | 'mid' | 'senior'}
 */
export function classifyTier(title) {
  if (typeof title !== 'string') {
    return 'mid';
  }

  // Preprocess title to avoid false positives with common acronyms
  // NFC, so a decomposed accent ("Ju\u0301nior") matches the precomposed matchers.
  let cleanTitle = title.normalize('NFC')
    .replace(/\bA\.I\./ig, 'AI')
    .replace(/\bA\.I\b/ig, 'AI')
    .replace(/\bA\.\s+I\b/ig, 'AI')
    .replace(/\bI\.T\./ig, 'IT')
    .replace(/\bI\.T\b/ig, 'IT')
    .replace(/\bI\.\s+T\b/ig, 'IT')
    .replace(/\bi\/o\b/ig, 'IO')
    // "Semi Senior" is the Spanish name of the rung "Pleno" names below, so it
    // is read as that word: left alone, its "senior" half matches the senior
    // band here and in the guards. "Semi Sr" is the same rung abbreviated. Two
    // separator characters cover "Semi/ Senior"; a spaced dash ("Semi - Senior")
    // is left alone, since it usually splits a title into two parts.
    .replace(/\bsemi[\s.\/\u2010-\u2015-]{0,2}(?:s[eéê]nior|snr|sr)\b/ig, 'Pleno');

  // "distinguished" is senior only when it modifies a role, not an event or
  // series ("Distinguished Lecture Series"); up to two qualifiers may sit
  // between ("Distinguished Software Engineer").
  const DISTINGUISHED_ROLE = "distinguished\\s+(?:[\\w-]+\\s+){0,2}(?:engineer|scientist|architect|fellow|researcher|developer|professor|lecturer|designer)";
  const DISTINGUISHED_ROLE_RE = new RegExp(`\\b${DISTINGUISHED_ROLE}\\b`, 'i');
  // In accounting, law, healthcare, and hospitality, "staff" marks a regular
  // non-management employee rather than the senior engineering band (#10485).
  const STAFF_SENIOR_ROLE = "staff(?![\\s-]+(?:accountant|attorney|nurse|pharmacist|cook)s?\\b)";

  // Define matchers with tier and weight (higher weight wins)
  const matchers = [
    // Senior Tier (weight 4)
    { pattern: /\bchief\b/i, tier: 'senior', weight: 4 },
    {
      pattern: { test: (t) => chiefAcronymAt(t) >= 0, levelWordIndex: chiefAcronymAt },
      tier: 'senior',
      weight: 4,
      yieldsToInternship: true
    },
    { pattern: /\bvp\b/i, tier: 'senior', weight: 4 },
    { pattern: /\bvice\s+president\b/i, tier: 'senior', weight: 4 },
    { pattern: /\bdirector\b/i, tier: 'senior', weight: 4 },
    { pattern: /\bprincipal\b/i, tier: 'senior', weight: 4 },
    { pattern: new RegExp(`\\b${STAFF_SENIOR_ROLE}\\b`, 'i'), tier: 'senior', weight: 4 },
    { pattern: /\blead\b(?![\s-]+(?:generation\b|gen\b(?![\s-]*ai\b)))/i, tier: 'senior', weight: 4 },
    { pattern: /\bsenior\b(?![\s-]+living\b)/i, tier: 'senior', weight: 4 },
    // Spanish and Portuguese spell it with an accent ("Sénior", "Sênior").
    { pattern: /\bs[eéê]nior\b(?![\s-]+living\b)/i, tier: 'senior', weight: 4 },
    { pattern: /\b(?:svp|evp)\b/i, tier: 'senior', weight: 4 },
    { pattern: /\bvice-president\b/i, tier: 'senior', weight: 4 },
    { pattern: DISTINGUISHED_ROLE_RE, tier: 'senior', weight: 4 },
    { pattern: /\bsr\b/i, tier: 'senior', weight: 4 },
    { pattern: /\bsr\./i, tier: 'senior', weight: 4 },
    // British and Australian postings abbreviate Senior as "Snr" (and Junior
    // as "Jnr" below), as prescore.mjs already reads them.
    { pattern: /\bsnr\b/i, tier: 'senior', weight: 4 },
    { pattern: /\bhead\s+of\b/i, tier: 'senior', weight: 4 },
    // "Head, Data Science" is "Head of Data Science"; "Head, Neck ..." is anatomy.
    { pattern: new RegExp(`^\\s*(?:(?:global|group|regional|deputy|interim|acting)\\s{1,3})?head\\s{0,3}(?:[,:(\\u2013\\u2014]|-\\s)(?!.{0,30}\\bneck\\b)${NOT_FOR_ANOTHER_ROLE}`, 'i'), tier: 'senior', weight: 4, yieldsToInternship: true },
    { pattern: /\b[a-z]{2,}[\s-](iii|iv|v)\b/i, tier: 'senior', weight: 4 },

    // Mid Tier (weight 3)
    { pattern: /\bmid-level\b/i, tier: 'mid', weight: 3 },
    { pattern: /\bmid\b/i, tier: 'mid', weight: 3 },
    { pattern: /\b[a-z]{2,}[\s-](ii)\b/i, tier: 'mid', weight: 3 },
    { pattern: /\b(l4|l5)\b/i, tier: 'mid', weight: 3 },
    // Portuguese and Spanish "Pleno" is the rung between Júnior and Sênior, so
    // it is the mid band itself rather than a title with no level word in it
    // (#8990 review). "A tiempo pleno" is full-time work, not a rung, so that
    // phrase is left out of the marker.
    { pattern: /(?<!tiempo\s)\bpleno\b/i, tier: 'mid', weight: 3 },

    // Entry Tier (weight 2)
    { pattern: /\bentry-level\b/i, tier: 'entry', weight: 2 },
    { pattern: /\bentry\b/i, tier: 'entry', weight: 2 },
    { pattern: /\bassociate\b/i, tier: 'entry', weight: 2 },
    { pattern: /\bjunior\b/i, tier: 'entry', weight: 2 },
    { pattern: /\bjr\b/i, tier: 'entry', weight: 2 },
    { pattern: /\bjnr\b/i, tier: 'entry', weight: 2 },
    { pattern: /\bj[uú]nior\b/i, tier: 'entry', weight: 2 },
    { pattern: /\bfreshers?\b/i, tier: 'entry', weight: 2 },
    // "New Grad", "New Graduate" and "Early Career" are explicit. A bare
    // "Graduate" is left out on purpose: it is also a degree.
    { pattern: /\bnew[\s-]+grad(?:uate)?s?\b/i, tier: 'entry', weight: 2 },
    { pattern: /\bearly[\s-]+career\b/i, tier: 'entry', weight: 2 },
    { pattern: /\b[a-z]{2,}[\s-](i)\b/i, tier: 'entry', weight: 2 },
    { pattern: /\b(l1|l2)\b/i, tier: 'entry', weight: 2 },
    // New-grad hiring labels that main's "new grad" pattern above misses ("New College Grad -
    // Process Engineer", "Recent Graduate", "University Grad"). Without them these titles
    // fell through to the 'mid' default and skip_tiers: [mid] dropped them.
    { pattern: /\bnew\s+college\s+grad(?:uate)?s?\b/i, tier: 'entry', weight: 2 },
    { pattern: /\b(?:recent|university)\s+grad(?:uate)?s?\b/i, tier: 'entry', weight: 2 },

    // Intern Tier (weight 1)
    { pattern: /\binternship\b/i, tier: 'intern', weight: 1 },
    { pattern: /\bintern\b/i, tier: 'intern', weight: 1 },
    { pattern: /\btrainee\b/i, tier: 'intern', weight: 1 },
    { pattern: /\bco-op\b/i, tier: 'intern', weight: 1 },
    { pattern: /\bapprentice(?:ship)?\b/i, tier: 'intern', weight: 1 },
    { pattern: /\bworking\s+student\b/i, tier: 'intern', weight: 1 },
    // German, French, Spanish and Portuguese words for an intern or trainee.
    { pattern: /\b(?:werkstudent(?:in)?|praktikant(?:in)?|praktikum|azubi|auszubildende[nr]?|alternance|becari[oa]|pasante|est[aá]gio|estagi[aá]ri[oa])\b/i, tier: 'intern', weight: 1 },
    // Dutch "stagiair" / "stagiair(e)" and French "stagiaire". Keep the word
    // boundary inside the non-(e) branch so "Stagiair(e) Finance" matches the
    // full token instead of backtracking to "Stagiair".
    { pattern: /\bstagiair(?:\(e\)|e?\b)/i, tier: 'intern', weight: 1 },
    // French "stage" collides with English ("Stage Manager", "Early Stage
    // Startup", "On-Stage Technician"), so require "offre de stage" or a
    // whitespace-padded separator before "stage" at a clause boundary.
    { pattern: /\boffre\s+de\s+stage\b|\s[-–—:/]\s*stage\b(?=\s*(?:$|\(|,))/i, tier: 'intern', weight: 1 },
    // German "Ausbildung" marks an apprenticeship unless preceded by "Leiter"
    // ("Leiter Ausbildung", "Leiterin Ausbildung", "Leiter(in) Ausbildung",
    // "Leiter der Ausbildung", "Leiter für Ausbildung").
    { pattern: /(?<!\bleiter(?:\(in\)|in)?\s+(?:(?:der|für|fuer)\s+)?)\bausbildung\b/i, tier: 'intern', weight: 1 },
    {
      pattern: {
        test: (t) => /\bgraduate\b/i.test(t) && /\b(program|scheme)\b/i.test(t),
        // Position of the level word itself, not of the "program" qualifier.
        // Deliberately NOT named `search`: overloading a String.prototype method
        // name on a matcher object makes `pattern.search(title)` read as the
        // built-in, which coerces its argument to a RegExp — CodeQL flagged it
        // as regex injection on the CLI's argv-derived title. The regex here is
        // a literal and nothing is compiled from input, but the name was the
        // problem, for a reader as much as for the analyzer.
        levelWordIndex: (t) => t.search(/\bgraduate\b/i)
      },
      tier: 'intern',
      weight: 1
    }
  ];

  // "CTO - Praktikum" and "Head - Internship Berlin" are internships, whichever
  // word the posting uses for one.
  const namesInternship = matchers.some((m) => m.tier === 'intern' && m.pattern.test(cleanTitle));

  // Guard (a): "Associate <senior noun>" resolves to senior. The `associate`
  // prefix qualifies the seniority band of a senior role; it does not demote it
  // to entry-level. Checked before the position loop because `associate` always
  // precedes the senior noun, so the leftmost-marker rule would fire on
  // `associate` at index 0 and return entry.
  //
  // The noun list is CLOSED, and has to stay that way: in plenty of fields
  // `associate` genuinely does mark the junior variant, and those must keep
  // resolving to entry — Associate Attorney, Associate Editor, Associate
  // Producer, Associate Manager, Associate Consultant. A generic "associate
  // never demotes" rule breaks every one of them.
  //
  // The academic ranks are on the list because `associate` names a RANK there
  // rather than a junior variant: Associate Professor is the rung above
  // Assistant Professor, and Dean/Provost/Chancellor/Superintendent head an
  // institution (#3178). The criterion is institution-level head, not
  // office-level deputy — which is why Registrar, Bursar and Librarian stay
  // off, along with Rector (a parish `associate rector` IS the junior one).
  const associateAt = cleanTitle.search(/\bassociate\b/i);
  if (associateAt >= 0) {
    // A junior marker that LEADS the title still decides it. "Intern, Associate
    // Dean of Student Life" is an internship in a dean's office, not a
    // deanship — the same doctrine the position loop below applies to
    // "Summer Intern, Director of Product". Without this the guard returns
    // early and inverts the very harm #3178 is about, on the same board.
    const juniorAt = cleanTitle.search(/\b(?:intern(?:ship)?|trainee|co-op|graduate|j[uú]nior|(?:jr|jnr)\.?|entry(?:-level)?|apprentice(?:ship)?|early[\s-]career|new[\s-]grad(?:uate)?|working[\s-]student|freshers?|praktikum|alternance|werkstudent(?:in)?|praktikant(?:in)?|azubi|auszubildende[nr]?|becari[oa]|pasante|est[aá]gio|estagi[aá]ri[oa])\b|\bstagiair(?:\(e\)|e?\b)|\boffre\s+de\s+stage\b|\s[-–—:/]\s*stage\b(?=\s*(?:$|\(|,))|(?<!\bleiter(?:\(in\)|in)?\s+(?:(?:der|für|fuer)\s+)?)\bausbildung\b/i);
    if (juniorAt < 0 || juniorAt > associateAt) {
      const afterAssociate = cleanTitle.slice(associateAt + 'associate'.length);
      // WHITESPACE only, and at most two words of gap. Both bounds carry
      // weight. Any comma or dash after `associate` means `associate` is the
      // role and what follows is a separate clause: "Research Associate -
      // Professor Smith Laboratory" and "Administrative Associate, Office of
      // the Dean" are junior roles that a to-end-of-string search reads as
      // senior. The two-word cap then stops "Office of the Dean" and real
      // employers named for a noun on this list — Dean & Company (whose entry
      // title is literally "Associate Consultant"), Dean Foods, Dean Witter,
      // Provost Umphrey. It also keeps the legal pair honest: bare `counsel`
      // is off the list because a firm's associate IS the junior lawyer, and
      // without the bound "Associate Counsel, Office of the General Counsel"
      // would match `general counsel` from the department name.
      if (/^\s+(?:[a-z]+\s+){0,2}(director|vice[\s-]+president|vp|principal|partner|chief|head\s+of|professor|dean|provost|chancellor|superintendent|general\s+counsel)\b/i.test(afterAssociate)
        || (!namesInternship && /^\s/.test(afterAssociate) && chiefAcronymAt(afterAssociate.trim()) >= 0)) {
        return 'senior';
      }
    }
  }

  // Guard (b): [intern/entry marker] + [programme bridge noun] + [senior role noun]
  // resolves to senior. "Intern Program Director" manages an intern programme; it is
  // not itself an internship. The bridge-noun set is a closed list — a generic
  // adjacency rule breaks "Junior Staff Accountant" (staff is a senior matcher but
  // not a bridge word for this construction).
  // "Pleno" is a mid-band word, not a junior one: a programme bridge does not
  // lift it, because a "Pleno Program Director" is a mid-level title rather
  // than a director's (#8990 review). It stays out of this list for that
  // reason, and the position rule below reads it as mid.
  const levelMarkers = "(?:intern(?:ship)?|trainee|co-op|graduates?|j[u\\u00fa]nior|(?:jr|jnr)\\.?|entry(?:-level)?|apprentice(?:ship)?|early[\\s-]career|new[\\s-](?:college[\\s-])?grad(?:uate)?s?|working[\\s-]student|freshers?|praktikum|stagiair(?:e)?|alternance|werkstudent(?:in)?|praktikant(?:in)?|azubi|auszubildende[nr]?|(?<!\\bleiter(?:\\(in\\)|in)?\\s+(?:(?:der|f\\u00fcr|fuer)\\s+)?)ausbildung|becari[oa]|pasante|est[a\\u00e1]gio|estagi[a\\u00e1]ri[oa])";
  const programBridge = new RegExp(`(?:\\b${levelMarkers}|\\bstagiair\\(e\\))\\s+(?:programs?|programmes?|schemes?|talent|cohort)\\b`, 'i');
  // An earlier level marker in its own clause ("Intern, Apprenticeship
  // Programme Director") is the role's level and stays; the guard then does not
  // run, and the position rule below reads the leftmost marker.
  const bridgeAt = cleanTitle.search(programBridge);
  const beforeBridge = bridgeAt > 0 ? cleanTitle.slice(0, bridgeAt) : '';
  // Any clause of its own before the bridge ("Intern, Office of the ...") marks
  // the level; the clause need not end right at the bridge. "associate" is an
  // entry-level role word in its own right, so a leading one keeps its level
  // too: "Administrative Associate, Office of the Jr. Program Director" is an
  // associate role, not the director's (#8990 review).
  // The Pleno rung keeps the full-time exclusion here too: "A tiempo pleno, Jr.
  // Program Director" says full-time, not mid, so the director decides it
  // (#8990 review).
  const earlierLevel = new RegExp(`\\b(?:${levelMarkers}|mid-level|(?<!tiempo\\s)pleno|associate)\\b|\\bstagiair\\(e\\)|\\boffre\\s+de\\s+stage\\b`, 'i');
  // The marker must sit in a clause of its own, closed by a real separator:
  // "Intern, Office of the ..." keeps the level, while "Intern and Graduate
  // Program Director" is one clause about a programme and stays senior. An
  // unspaced hyphen is part of a word, not a separator ("Co-op"), the same
  // reading the role clause below uses (#8922).
  const bridgeParts = beforeBridge.split(/[,;:|/\u2013\u2014]|\s+-|-\s+/);
  // Check the separator-led French " - Stage" against the unsplit prefix of
  // earlier clauses, since split() consumes the dash before "stage".
  const earlierPrefix = bridgeParts.length > 1
    ? beforeBridge.slice(0, beforeBridge.length - bridgeParts[bridgeParts.length - 1].length)
    : '';
  const independentEarlierMarker = bridgeParts.length > 1 && (
    /\s[-–—:/]\s*stage\b(?=\s*(?:$|\(|,))/i.test(earlierPrefix) ||
    bridgeParts.slice(0, -1).some((clause) => earlierLevel.test(clause))
  );
  if (bridgeAt >= 0 && !independentEarlierMarker) {
    // Only the role clause counts: it runs from the bridge to the next real
    // separator. A senior word after the separator names the office, not the
    // role ("Junior Program Analyst, Office of the Director"), and a leading
    // context clause is not the role either ("Engineering, Intern Program
    // Director"). A hyphen inside a word ("Vice-President") is no separator.
    const bridgeMatch = cleanTitle.match(programBridge);
    const rest = cleanTitle.slice((bridgeMatch?.index ?? 0) + (bridgeMatch?.[0].length ?? 0));
    // A hyphen straight after "Lead" belongs to "Lead-Generation", which the
    // senior nouns below already exclude: splitting there would leave a bare
    // "Lead" and lift the title. Only that word takes the exception, so
    // "Coordinator - Generation Director" still splits (#8990 review).
    const sep = rest.search(/[,;:|/\u2013\u2014]|(?<!\blead\s*)(?:\s+-|-\s+)/i);
    const roleClause = (sep >= 0 ? rest.slice(0, sep) : rest).trim();
    if (new RegExp(`\\b(chief|svp|evp|vp|vice[\\s-]+president|director|principal|${STAFF_SENIOR_ROLE}|lead(?![\\s-]+(?:generation\\b|gen\\b(?![\\s-]*ai\\b)))|s[eêé]nior(?![\\s-]+living\\b)|(?:sr|snr)\\.?|head\\s+of|partner|${DISTINGUISHED_ROLE})\\b`, 'i').test(roleClause)
      || chiefAcronymAt(roleClause) >= 0) {
      return 'senior';
    }
  }

  // POSITION decides, not seniority rank. Ranking by weight meant any senior
  // word anywhere outranked an explicit programme marker, and in real titles
  // that word is usually naming the team, office or person the role sits beside
  // — "Summer Intern, Director of Product" is an internship. English job titles
  // put the level first, so the LEFTMOST marker is the role's own level. That
  // still reads "Senior Intern Coordinator" as senior: there the senior word
  // genuinely leads the title.
  //
  // This is not cosmetic: scan.mjs drops a posting whose tier is in
  // `skip_tiers` without naming it, so a junior candidate skipping `senior`
  // silently lost the internships they were scanning for.
  //
  // Weight survives only as the tie-break for two markers at the same offset,
  // which keeps the longer, more specific pattern of an overlapping pair
  // (`mid-level` over `mid`, `entry-level` over `entry`).
  let bestMatch = null;
  let bestIndex = Infinity;

  for (const matcher of matchers) {
    // Match first: the graduate matcher is a COMPOUND condition (graduate AND
    // program/scheme), so its position alone would fire on a bare "Graduate
    // Engineer" that the condition itself rejects.
    if (!matcher.pattern.test(cleanTitle)) continue;
    // "Head, Intern Programs" runs a programme, so a bridge noun keeps it senior.
    if (matcher.yieldsToInternship && namesInternship && (bridgeAt < 0 || earlierLevel.test(beforeBridge))) continue;
    const index = typeof matcher.pattern.levelWordIndex === 'function'
      ? matcher.pattern.levelWordIndex(cleanTitle)
      : cleanTitle.search(matcher.pattern);
    if (index < 0) continue;
    if (index < bestIndex || (index === bestIndex && matcher.weight > bestMatch.weight)) {
      bestMatch = matcher;
      bestIndex = index;
    }
  }

  return bestMatch ? bestMatch.tier : 'mid';
}

export default classifyTier;

// CLI and inline test mode
const isDirect = isMainModule(import.meta.url);

// The title is the only positional, so `--help` was classified as a job title
// and answered `mid` at exit 0 (#2852). Validated up front via
// lib/cli-flags.mjs's validateFlags() (#2775), which also rejects unrecognized
// flags before --help so `--help --bogus` still errors.
const KNOWN_FLAGS = ['--test', '--help', '-h'];

const USAGE = `Usage:
  node classify-tier.mjs "<job-title>"   # print the seniority tier
  node classify-tier.mjs --test          # run the inline test cases
  node classify-tier.mjs --help          # show this message

Tiers: intern, entry, mid, senior. Defaults to mid when no keyword matches.`;

if (isDirect) {
  const args = process.argv.slice(2);
  validateFlags(args, KNOWN_FLAGS, USAGE);
  if (args.includes('--test')) {
    runTests();
  } else if (args.length > 0) {
    console.log(classifyTier(args.join(' ')));
  } else {
    console.log(USAGE);
  }
}

function runTests() {
  const testCases = [
    { title: "Software Engineer Intern", expected: "intern" },
    { title: "Junior Software Engineer", expected: "entry" },
    { title: "Software Engineer I", expected: "entry" },
    { title: "Software Engineer II", expected: "mid" },
    { title: "Senior Software Engineer", expected: "senior" },
    { title: "Staff Engineer", expected: "senior" },
    { title: "Principal Engineer", expected: "senior" },
    { title: "VP of Engineering", expected: "senior" },
    { title: "Engineering Intern Program", expected: "intern" },
    { title: "Software Engineer", expected: "mid" },
    { title: "Senior Intern Coordinator", expected: "senior" },
    // additional checks to verify our regex logic
    { title: "Graduate Engineer", expected: "mid" },
    { title: "Graduate Engineer Program", expected: "intern" },
    { title: "A.I. Researcher", expected: "mid" },
    { title: "I.T. Specialist II", expected: "mid" }
  ];

  let failed = 0;
  console.log("Running classify-tier.mjs tests...");
  for (const { title, expected } of testCases) {
    const result = classifyTier(title);
    if (result === expected) {
      console.log(`✅ [PASS] "${title}" -> ${result}`);
    } else {
      console.error(`❌ [FAIL] "${title}": expected ${expected}, got ${result}`);
      failed++;
    }
  }

  if (failed > 0) {
    console.error(`\nTest run failed: ${failed} failure(s)`);
    process.exit(1);
  } else {
    console.log("\nAll tests passed successfully!");
    process.exit(0);
  }
}
