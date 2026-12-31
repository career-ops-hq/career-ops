// tests/prompt-rules-contract.test.mjs — text that an instruction file (a mode,
// AGENTS.md, the batch prompt, the skill router) must carry, or must not.
//
// Prompt prose is behavior: an agent does what the file says, so a rule that
// is reworded away or lost in a translation changes a run and nothing errors.
// Each row of RULES is one such rule and reports one result, which names every
// file that breaks it and the text at fault.
//
//   files    globs over tracked files; `!glob` excludes. A glob that matches
//            nothing fails the rule, so a renamed mode file cannot switch it off.
//   atLeast  the fewest files the globs may match, where one is not enough.
//   require  every file must match each of these.
//   forbid   no file may match any of these. Each is [pattern, example], and the
//            example must match, so a pattern that can never fire fails too.
//
// A pattern is an exact string or a RegExp, tested against the whole file with
// LF endings. `prose()` ignores where a sentence wraps, and `line()` wants all
// its parts on one line, in any order.
//
// A new prompt rule is a row here, not a file of its own. One that a glob and a
// pattern cannot state (order, a section's scope, a count, agreement with code
// or with another file) stays a named test in its own suite.
//
// Only tracked files are read: `git add` a new mode file before running this.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, posix, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { trackedFiles } from '../lib/mjs-files.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const source = (part) => {
  if (typeof part === 'string') return escape(part);
  assert.equal(part.flags, '', `line() would drop the flags of ${part}`);
  return part.source;
};

/** The words of `text`, however the file wraps them. */
const prose = (text) => new RegExp(text.trim().split(/\s+/).map(escape).join('\\s+'));

/** One line that holds every part, in any order. `^` and `$` in a part mean that line's. */
const line = (...parts) => new RegExp(`^${parts.map((part) => `(?=.*${source(part)})`).join('')}`, 'm');

const SV_HOLIDAY_ROW = /^\| \*\*Semesterlön och semesterersättning\*\*/;
const SV_INBOX_STEP = /^1\. \*\*Läs\*\* inkorgen/;

const RULES = [
  // ── Repository-wide ───────────────────────────────────────────────────────
  {
    name: 'no document passes a report number as the bare set-status or outcome selector, which is the tracker #',
    ref: '#5204, #5681',
    files: ['AGENTS.md', 'docs/SCRIPTS.md', 'modes/**/*.md'],
    forbid: [[/node (?:set-status|outcome)\.mjs <report#/, '`node set-status.mjs <report#> Applied`']],
  },
  {
    name: 'apply selects the tracker row by report number in both of its set-status calls',
    ref: '#5204',
    files: ['modes/apply.md'],
    require: [/(?:node (?:set-status|outcome)\.mjs --report [\s\S]*){2}/],
    forbid: [[/node (?:set-status|outcome)\.mjs (?!--report[\s`])[^\s`]/, '`node set-status.mjs 12 Applied`']],
  },
  {
    name: 'every agent is told to read _custom.md after _profile.md in every mode',
    ref: '#5457',
    files: ['AGENTS.md'],
    require: [line(
      /[Rr]ead `modes\/_custom\.md`/, /[Aa]fter `modes\/_profile\.md`/, /[Ee]very mode/, /[Nn]ever introduces? factual claims/,
      '`--mode match` reads neither', // batch-prompt-match.md bars both files
    )],
  },
  {
    name: 'the CLI entry files import AGENTS.md',
    ref: '#5457',
    files: ['CLAUDE.md', 'CODEX.md'],
    require: [/^@AGENTS\.md$/m],
  },

  // ── Batch prompt ──────────────────────────────────────────────────────────
  {
    name: 'the batch prompt lists _custom.md as a source every worker reads',
    ref: '#5457',
    files: ['batch/batch-prompt.md'],
    require: [line(/^\|/, '`modes/_custom.md`', /\|\s*Always\b/, /[Nn]ever (?:adds|introduces?) factual claims/)],
  },
  {
    name: 'every batch CV path (HTML, PDF, report header) carries the report number, so same-day postings at one company cannot collide',
    ref: '#5391',
    files: ['batch/batch-prompt.md'],
    require: [/(?:cv-candidate-\{\{REPORT_NUM\}\}-\{company-slug\}[\s\S]*){3}/],
    forbid: [['cv-candidate-{company-slug}', 'output/cv-candidate-{company-slug}.html']],
  },

  // ── Pipeline and scan ─────────────────────────────────────────────────────
  {
    // Tokens that stay in English in every translation: file names, commands,
    // issue numbers and machine lines.
    name: 'every auto-pipeline carries the gates and routes of the English one',
    ref: '#8088',
    files: ['modes/auto-pipeline.md', 'modes/*/auto-pipeline.md'],
    require: [
      '#1742', '#4121', '#6166', '(draft)', 'Agency confirmation handoff', 'Dealbreaker gate', 'GitHub evidence freshness',
      'capture-jd.mjs --find', 'community-asks.mjs next', 'confirm-at-employer.mjs', 'data/blacklist.md',
      'evaluation-cache.mjs --invalidate', 'merge-tracker.mjs', 'modes/text.md', 'needs_confirmation: blacklist',
      'needs_confirmation: jd_unavailable', 'needs_confirmation: posting_closed', 'scan.extractor',
    ],
  },
  {
    // modes/sg/pipeline.md follows modes/pipeline.md and names no command.
    name: 'every pipeline mode finds pending items with the bounded search, never by reading the whole inbox',
    ref: '#5205',
    files: ['modes/pipeline.md', 'modes/*/pipeline.md', '!modes/sg/pipeline.md'],
    atLeast: 18,
    require: ["grep -n -m 20 '^- \\[ \\] ' data/pipeline.md"],
  },
  {
    name: 'the pipeline mode stops once only items it left in Pending come back',
    ref: '#5205',
    files: ['modes/pipeline.md'],
    require: ['repeat until the search prints only items you left in Pending this run'],
  },
  {
    name: 'the scan mode does not read its dedup sources whole',
    ref: '#5205',
    files: ['modes/scan.md'],
    forbid: [[/\*\*Read (?:History|Dedup Sources)\*\*/, '3. **Read History**: `data/scan-history.tsv`']],
  },

  // ── Application material ──────────────────────────────────────────────────
  {
    name: 'cover and email run the Writing Style calibration before drafting when there are samples and no cached style',
    ref: '#5956',
    files: ['modes/cover.md', 'modes/email.md'],
    require: [/If `modes\/_profile\.md` has no `## Writing Style` section and `writing-samples\/` holds a file other than `README\.md`, run the Writing Style calibration in `modes\/_writing\.md`(?: now)? and write (?:the result|it) to `modes\/_profile\.md` before drafting/],
  },
  {
    name: 'the email copy and its attachment come from the same tailored CV',
    ref: '#3460',
    files: ['modes/email.md'],
    require: [
      prose('`008` and `8` are the same report'),
      prose('Use the HTML companion, never the PDF'),
      prose('the same company but a different report'),
      prose('alignment guide, not a new source of truth'),
      prose('fall back explicitly to `cv.md`'),
      prose('workspace root (the directory that contains `data/`)'),
      prose('does not by itself mean the tailored PDF is missing'),
      prose("still show that row's PDF when the resolved PDF path exists"),
      prose('Do not select the prose source and attachment from different rows'),
    ],
  },

  // ── expand and ideas ──────────────────────────────────────────────────────
  {
    name: 'expand reads every page of the GitHub repo list, skips forks and stops at the rate limit',
    ref: '#5342',
    files: ['modes/expand.md'],
    require: [
      prose('/users/<username>/repos?type=owner&sort=pushed&per_page=100'),
      prose('`Link` header with `rel="next"`'),
      prose('**Skip forks** (`"fork": true`)'),
      prose('at most the 30 most recently pushed non-fork repos'),
      prose('let the user pick'),
      prose('`X-RateLimit-Remaining: 0`'),
      prose('stop fetching and tell the user'),
    ],
  },
  {
    name: 'ideas takes its gap list from upskill.mjs --url-text',
    ref: '#7929',
    files: ['modes/ideas.md'],
    require: ['node upskill.mjs --url-text', 'Never hand-roll a gap list'],
  },
  {
    name: 'ideas falls back to the archived JD or its jds/ capture for a report number',
    ref: '#7929',
    files: ['modes/ideas.md'],
    require: [prose('## Job Description (archived verbatim)'), 'jds/', 'jd-capture.mjs'],
  },
  {
    name: 'ideas reports an empty gap list without claiming full coverage',
    ref: '#7929',
    files: ['modes/ideas.md'],
    require: [/no\s+gaps were found/i, /Do not report full\s+coverage/i],
  },
  {
    name: 'ideas asks the user to fill in an empty cv.md instead of scoring against the example',
    ref: '#7929',
    files: ['modes/ideas.md'],
    require: ['readable, but is empty', 'ask the user to populate it'],
  },
  {
    name: 'ideas writes to no profile file and hands off to /career-ops add',
    ref: '#7929',
    files: ['modes/ideas.md'],
    require: [prose('Nothing is written to `cv.md`, `article-digest.md`, or `config/profile.yml`'), '/career-ops add'],
  },
  {
    name: 'ideas scores projects with the project.md matrix and verifies free and paid certifications',
    ref: '#7929',
    files: ['modes/ideas.md'],
    require: [
      'modes/project.md', '/career-ops project', '/career-ops training', /free version/i, /paid version/i,
      'Verify certification names, links, and pricing',
    ],
  },

  // ── Translations and market sets ──────────────────────────────────────────
  {
    // modes/interview/README.md describes no evaluation mode.
    name: 'every translated mode README describes the evaluation report as A-H',
    ref: '#6284',
    files: ['modes/*/README.md', '!modes/interview/README.md'],
    atLeast: 20,
    require: [/\bA\s*[-–]\s*H\b/],
    forbid: [[/\bA\s*[-–]\s*[FG]\b/, 'blocks A-F + G']],
  },
  {
    name: 'a market layer reads modes/_shared.md first, and the English rule wins on workflow',
    ref: '#6951, #6964',
    files: ['modes/at/_shared.md', 'modes/in/_shared.md'],
    require: [
      '**RULE: `modes/_shared.md` is read in full before this file.**',
      'when it seems to contradict one, the English rule wins',
      'Decide by the hiring entity, never by the language of the posting',
    ],
  },
  {
    // The web resolver finds the evaluation mode by A-H in its title line.
    name: 'a market evaluation names A-H in its title and runs the canonical oferta.md',
    ref: '#6951, #6964',
    files: ['modes/at/offer.md', 'modes/in/offer.md'],
    require: [/^[^\n]*A[-‐-―]H/, 'run the canonical A-H evaluation from `modes/oferta.md`'],
  },
  {
    name: 'at: monthly pay is annualized on 14 salaries',
    ref: '#6951',
    files: ['modes/at/_shared.md'],
    require: ['annual gross = monthly × 14', 'Never multiply an annual figure'],
  },
  {
    name: "at: the posting's minimum pay is a floor, and a missing one is never called a violation",
    ref: '#6951',
    files: ['modes/at/_shared.md'],
    require: [
      'The salary statement is a floor, not a band', 'Never treat the minimum as the offer',
      'Never call it illegal or a violation',
    ],
  },
  {
    name: 'at: the evaluation adds the Austrian header',
    ref: '#6951',
    files: ['modes/at/offer.md'],
    require: ['**Market:** Austria', '**Salary statement:**'],
  },
  {
    // An amount goes stale with the next KV round or contribution change. A
    // placeholder such as € {amount} is fine.
    name: 'at: no euro amount or percentage rate is written into the mode files',
    ref: '#6951',
    files: ['modes/at/*.md'],
    forbid: [
      [/€\s?\d/, 'at least € 3500'],
      [/\d[\d.,]*\s?(?:€|EUR\b|%|percent\b|Prozent\b)/, 'a rate of 18,12 %'],
    ],
  },
  {
    name: 'in: CTC is never presented as take-home pay',
    ref: '#6964',
    files: ['modes/in/_shared.md'],
    require: ['**Never present CTC as take-home pay**', 'Never estimate in-hand pay from memory'],
  },
  {
    name: "in: a batch outside the posting's required list is a critical Block B row with an HR question",
    ref: '#6964',
    files: ['modes/in/_shared.md'],
    require: [
      'A year outside a list the posting makes a requirement ("only", "eligible batches") is a `critical` row in Block B',
      'Whether it is a hard stop follows the canonical rules in `modes/oferta.md`, not this file',
      'Is the {year} batch eligible for this role?',
    ],
  },
  {
    name: "in: the candidate's stage is decided before Block A",
    ref: '#6964',
    files: ['modes/in/_shared.md'],
    require: ['### Which stage rules apply', 'less than 12 months of full-time work after graduation'],
  },
  {
    name: 'in: identity numbers are never asked for or written',
    ref: '#6964',
    files: ['modes/in/_shared.md'],
    require: ['never ask for, store or write Aadhaar, PAN, bank, passport or UAN numbers'],
  },
  {
    name: 'in: the evaluation adds the Indian header',
    ref: '#6964',
    files: ['modes/in/offer.md'],
    require: ['**Market:** India', '**Career stage:**', '**CTC (INR):**'],
  },
  {
    name: 'in: no rupee amount or percentage rate is written into the mode files',
    ref: '#6964',
    files: ['modes/in/*.md'],
    forbid: [
      [/₹\s?\d/, 'above ₹ 50000'],
      [/\b(?:Rs\.?|INR)\s?\d/i, 'above Rs. 50000'],
      [/\d[\d.,]*\s?(?:₹|INR\b|%|percent\b|lakhs?\b|crores?\b|LPA\b)/i, 'around 12 LPA'],
    ],
  },
  {
    name: 'in: cv.md is read from {DATA_ROOT}, never the project root',
    ref: '#7080',
    files: ['modes/in/_shared.md'],
    require: [/^\| cv\.md \| `\{DATA_ROOT\}\/cv\.md` \|/m],
    forbid: [['(project root)', '| cv.md | `cv.md` (project root) |']],
  },
  {
    name: 'in: apply counts experience from the Step 4b sources, not from cv.md alone',
    ref: '#7080',
    files: ['modes/in/apply.md'],
    require: [prose('Total and relevant experience:** counted from the dates in the Step 4b sources of `modes/apply.md`')],
    forbid: [['counted from the dates in `cv.md`', 'counted from the dates in `cv.md`']],
  },
  {
    name: 'sv: annons passes the company name as its own argument, never inside quoted shell text',
    ref: '#8299',
    files: ['modes/sv/annons.md'],
    require: [line('company-history.mjs', 'eget, enskilt argument', 'aldrig in det i en längre shell-sträng')],
    forbid: [[line('company-history.mjs', /--company\s+["'`]/), 'node company-history.mjs --company "{företag}"']],
  },
  {
    name: 'sv: the holiday-pay row covers termination, changed terms and the three-month case',
    ref: '#8299',
    files: ['modes/sv/_shared.md'],
    require: [line(
      SV_HOLIDAY_ROW, 'upphör', '28 §', '5 §', 'avses pågå i högst tre månader och inte varar längre',
      'avtalat att semesterledighet inte ska läggas ut', 'längre anställning som tar slut i förtid omfattas inte av 5 §',
      'ändras så att semestern läggs ut under intjänandeåret (28 §)',
    )],
    forbid: [
      [line(SV_HOLIDAY_ROW, 'gäller bara vid anställningens slut'), '| **Semesterlön och semesterersättning** | gäller bara vid anställningens slut |'],
      [line(SV_HOLIDAY_ROW, 'Den ersätter inte semesterlön under en löpande'), '| **Semesterlön och semesterersättning** | Den ersätter inte semesterlön under en löpande anställning |'],
    ],
  },
  {
    name: 'sv: the README sources keep 5 § and 28 § semesterlagen apart',
    ref: '#8299',
    files: ['modes/sv/README.md'],
    require: [
      line(/^\| Semesterersättning/, '5 § semesterlagen', 'avses pågå i högst tre månader och inte varar längre',
        'avtalat att semesterledighet inte ska läggas ut', 'tar slut i förtid omfattas inte', /P5 \|$/),
      line(/^\| Semesterersättning/, '28 § semesterlagen', 'som om anställningen hade upphört',
        'ändras så att semesterledighet med semesterlön ska förläggas redan under intjänandeåret'),
    ],
    forbid: [[line(/^\| Semesterersättning/, '28 § semesterlagen', '5 §'), '| Semesterersättning (28 § semesterlagen, jfr 5 §) | P5 |']],
  },
  {
    name: 'sv: _shared.md sends personalization to the user layer, and the dashboard to config/profile.yml',
    ref: '#8299',
    files: ['modes/sv/_shared.md'],
    require: [
      'konfigurera det i `config/profile.yml` under `narrative.dashboard`',
      'kolla `config/profile.yml` -> `narrative.dashboard`',
      'Live-demo eller dashboard för portföljen anges i `config/profile.yml` under `narrative.dashboard`',
      '4. Lägga personliga val',
    ],
    forbid: [
      ['ANPASSA DEN HÄR FILEN', '<!-- ANPASSA DEN HÄR FILEN -->'],
      ['konfigurera det här.', 'Har du en dashboard, konfigurera det här.'],
      ['konfigurera det i `{DATA_ROOT}/modes/_profile.md`', 'konfigurera det i `{DATA_ROOT}/modes/_profile.md`'],
      [line('_profile.md', 'narrative.dashboard'), 'se `narrative.dashboard` i `modes/_profile.md`'],
      [line('4. Lägga personliga val', 'portfölj'), '4. Lägga personliga val och portfölj i `_profile.md`'],
    ],
  },
  {
    name: 'sv: pipeline step 1 resolves the inbox on every run and searches past the first 20 entries',
    ref: '#8299',
    files: ['modes/sv/pipeline.md'],
    require: [line(
      SV_INBOX_STEP, 'sök igen efter varje omgång', 'needs_confirmation', 'utan `-m 20`', 'post 21',
      'vid varje körning, före första sökningen', '.env', 'alltid byts mot `"{INBOX}"`',
      'på varje körning och inte bara för en spårfil',
    )],
    forbid: [[line(SV_INBOX_STEP, 'när inkorgen är en spårfil'), '1. **Läs** inkorgen, när inkorgen är en spårfil']],
  },
];

const matches = (pattern, text) => (typeof pattern === 'string' ? text.includes(pattern) : pattern.test(text));

/** What is wrong with `rule` over `paths`, one line per finding; empty when it holds. */
function problems({ files, atLeast = 1, require = [], forbid = [] }, paths, read) {
  const found = [];
  const hits = (glob) => {
    const hit = paths.filter((path) => posix.matchesGlob(path, glob));
    if (!hit.length) found.push(`${glob}: matches no tracked file`);
    return hit;
  };
  const included = files.filter((glob) => !glob.startsWith('!')).flatMap(hits);
  const excluded = files.filter((glob) => glob.startsWith('!')).flatMap((glob) => hits(glob.slice(1)));
  const covered = [...new Set(included)].filter((path) => !excluded.includes(path));
  if (covered.length < atLeast) found.push(`covers ${covered.length} file(s), expected at least ${atLeast}`);
  for (const [pattern, example] of forbid) {
    if (!matches(pattern, example)) found.push(`forbidden pattern ${pattern} does not match its own example`);
  }
  for (const path of covered) {
    const text = read(path);
    for (const pattern of require) if (!matches(pattern, text)) found.push(`${path}: missing ${pattern}`);
    for (const [pattern] of forbid) if (matches(pattern, text)) found.push(`${path}: must not have ${pattern}`);
  }
  return found;
}

const tracked = trackedFiles(ROOT).map((path) => relative(ROOT, path).split(sep).join('/'));
const read = (path) => readFileSync(join(ROOT, path), 'utf-8').replace(/\r\n/g, '\n');

for (const rule of RULES) {
  test(`${rule.name} (${rule.ref})`, () => {
    assert.ok(rule.require || rule.forbid, 'a rule needs a require or a forbid list');
    assert.deepEqual(problems(rule, tracked, read), []);
  });
}

// ── The checker ─────────────────────────────────────────────────────────────

const FIXTURE = { 'modes/a.md': 'keep this\nrule', 'modes/de/a.md': 'keep\nnothing', 'modes/fr/a.md': 'keep this rule, never that' };
const check = (rule) => problems(rule, Object.keys(FIXTURE), (path) => FIXTURE[path]);

test('a broken rule names each failing file and the text at fault', () => {
  assert.deepEqual(check({ files: ['modes/**/*.md'], require: ['this'], forbid: [['never', 'never']] }),
    ['modes/de/a.md: missing this', 'modes/fr/a.md: must not have never']);
});

test('a glob that matches nothing fails the rule, an exclusion included', () => {
  assert.deepEqual(check({ files: ['modes/a.md', 'modes/gone.md'], require: ['keep'] }), ['modes/gone.md: matches no tracked file']);
  assert.deepEqual(check({ files: ['modes/*/a.md', '!modes/es/a.md'], require: ['keep'] }), ['modes/es/a.md: matches no tracked file']);
});

test('a rule covering fewer files than its floor fails', () => {
  assert.deepEqual(check({ files: ['modes/*/a.md', '!modes/de/a.md'], atLeast: 2, require: ['keep'] }), ['covers 1 file(s), expected at least 2']);
});

test('a forbidden pattern that cannot match its example fails', () => {
  assert.deepEqual(check({ files: ['modes/a.md'], forbid: [[/nevr/, 'never']] }), ['forbidden pattern /nevr/ does not match its own example']);
});

test('prose() spans a line break and line() does not', () => {
  assert.deepEqual(check({ files: ['modes/a.md'], require: [prose('keep this rule'), line('this', 'keep')] }), []);
  assert.equal(check({ files: ['modes/a.md'], require: [line('keep', 'rule')] }).length, 1);
  assert.equal(line(/^b/, /c$/).test('a\nb and c\nd'), true);
});
