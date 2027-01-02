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

/** A `forbid` entry for wording that was removed, however a file wraps it. */
const retired = (text) => [prose(text), text];

// Documents an agent loads or is sent to, outside modes/.
const AGENT_DOCS = [
  '.agents/skills/career-ops/SKILL.md', '.github/copilot-instructions.md', '.opencode/commands/*.md', 'AGENTS.md',
  'CLAUDE.md', 'CODEX.md', 'DATA_CONTRACT.md', 'GEMINI.md', 'KIMI.md', 'OPENCODE.md', 'batch/batch-prompt.md',
];
const SIGNAL_16 = 'modes/oferta-signals/16-fixed-term-contract-disclosure.md';
const SIGNAL_17 = 'modes/oferta-signals/17-relocation-purchasing-power.md';
const SV_HOLIDAY_ROW = /^\| \*\*Semesterlön och semesterersättning\*\*/;
const SV_INBOX_STEP = /^1\. \*\*Läs\*\* inkorgen/;

const RULES = [
  // ── Repository-wide ───────────────────────────────────────────────────────
  {
    // The root scripts are here for the hints they print.
    name: 'no document or script hint passes a report number as the bare set-status or outcome selector, which is the tracker #',
    ref: '#5204, #5681',
    files: ['*.mjs', 'docs/SCRIPTS.md', 'modes/**/*.md', ...AGENT_DOCS],
    forbid: [[/node (?:set-status|outcome)\.mjs <report#/, '`node set-status.mjs <report#> Applied`']],
  },
  {
    name: 'AGENTS.md says a bare number is the tracker #',
    ref: '#5681, #8646',
    files: ['AGENTS.md'],
    require: ['a bare number is the tracker `#`, not the report number'],
  },
  {
    name: 'no agent document names a slash command that does not exist',
    ref: '#572, #8646',
    files: ['modes/**/*.md', ...AGENT_DOCS],
    forbid: [['tech-translate', '/tech-translate'], [/\/career-ops-scan\b/, '/career-ops-scan']],
  },
  {
    name: "no agent document outside modes/ says to write in the JD's language",
    ref: '#4727, #8646',
    files: AGENT_DOCS,
    forbid: [[
      /(?:generate|write|answer|always)[^.\n]{0,40}in the (?:language of the JD|JD'?s language)|Keep output in the JD language/i,
      'Always answer in the language of the JD.',
    ]],
  },
  {
    name: 'AGENTS.md puts language.output above the language of the JD',
    ref: '#4727, #8646',
    files: ['AGENTS.md'],
    require: ['in `{language.output}` regardless of the language of these instructions or the job description'],
  },
  {
    name: 'the evaluation and prep modes put language.output above the language of the JD',
    ref: '#4727, #8646',
    files: ['modes/_shared.md', 'modes/auto-pipeline.md', 'modes/interview-prep.md'],
    require: [/language\.output[^\n]*whatever the language of the JD/],
  },
  {
    name: 'the fan-out rules take report numbers from reserve-report-num.mjs',
    ref: '#8646',
    files: ['AGENTS.md', 'modes/_headless.md', 'modes/batch.md'],
    require: ['node reserve-report-num.mjs'],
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

  {
    name: 'the router layers a market mode on the English canon, English rules first and no file read twice',
    ref: '#2395, #6627',
    files: ['.agents/skills/career-ops/SKILL.md'],
    require: [
      'always read the English version first (the English `modes/_shared.md` and the English `modes/{mode}.md`',
      'the English rule wins',
      "never adds a file the mode's section does not load",
      'A mode whose section loads no `_shared.md` (such as `triage`) still loads only its mode file',
      'when a localized file contradicts an English workflow rule, follow the English rule',
      'already covered by the English read, so never read it twice',
      "each declared modes_dir directory's version of that mode file, skipping a declared entry that resolves to the English modes directory already read",
      // Once for direct modes, once for delegated ones.
      /(?:skipping a declared entry that resolves to the English modes directory already read[\s\S]*){2}/,
      "use only the FIRST entry's evaluation-mode file for Blocks A-F",
      "only the FIRST entry's evaluation-mode file, later entries contribute context",
    ],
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

  // ── Evaluation ────────────────────────────────────────────────────────────
  {
    name: 'every path that reads a posting runs posting-guard and shows the agent the verdict alone',
    ref: '#9083',
    files: ['batch/batch-prompt-match.md', 'batch/batch-prompt.md', 'modes/auto-pipeline.md', 'modes/oferta.md'],
    require: ['node posting-guard.mjs --in '],
    forbid: [
      [/node posting-guard\.mjs --in (?![^`\n]*--verdict\b)/, '`node posting-guard.mjs --in jd.txt --out clean.txt`'],
      [/node posting-guard\.mjs --in [^`\n]*--json\b/, '`node posting-guard.mjs --in jd.txt --verdict --json`'],
    ],
  },
  {
    name: 'oferta runs the integrity gate always, not only when a guard ran',
    ref: '#9083',
    files: ['modes/oferta.md'],
    require: ['## Integrity gate (always)', '**Posting integrity** (always'],
    forbid: [retired('whenever `posting-guard.mjs` was run')],
  },
  {
    name: 'auto-pipeline runs the integrity gate always',
    ref: '#9083',
    files: ['modes/auto-pipeline.md'],
    require: ['**Integrity gate (always'],
  },
  {
    name: "batch workers read the runner's posting-guard verdict",
    ref: '#9083',
    files: ['batch/batch-prompt-match.md', 'batch/batch-prompt.md'],
    require: ['Posting guard verdict:'],
  },
  {
    name: 'the confidence rubric is about score evidence, not legitimacy or outcomes',
    ref: '#4452',
    files: ['modes/_shared.md'],
    require: [
      '### Evidence confidence for the Global Score',
      'The Machine Summary `confidence` describes the **evidence supporting this evaluation**',
      "Block G's posting-legitimacy tier is a different judgment",
      'all five dimensions are `supported`',
    ],
  },
  {
    name: 'interactive and batch evaluations share the low-confidence cap',
    ref: '#4452',
    files: ['batch/batch-prompt.md', 'modes/_shared.md'],
    require: ['at least two dimensions are `unknown`', 'too incomplete to assess'],
  },
  {
    name: 'the interactive report puts Score Evidence after Risk Summary, then one Positioning band line',
    ref: '#4452, #4720',
    files: ['modes/oferta.md'],
    require: [
      'After Risk Summary, include `## Score Evidence`', 'After `## Score Evidence`, add one line `**Positioning band:**',
      'challenge | target | safety_net | out_of_scope | unknown', 'never changes it', 'never classify from the title alone',
    ],
  },
  {
    name: 'the batch report puts Score Evidence after Risk Summary and keeps High for full evidence',
    ref: '#4452',
    files: ['batch/batch-prompt.md'],
    require: ['After Risk Summary in the saved report, include `## Score Evidence`', '- `## Score Evidence`', 'all five are `supported`'],
  },
  {
    name: 'the positioning band is a label with stated evidence that never moves the score, the tracker or an application',
    ref: '#4720',
    files: ['batch/batch-prompt.md'],
    require: [line(
      /^- `positioning_band` is an optional positioning label/,
      'sits **beside** the 1-5 `score` and **never changes it**',
      'never triggers an application, a tracker status, or a score change',
      '`challenge`', '`target`', '`safety_net`', '`out_of_scope`', '`unknown`',
      'an easy role is **not** automatically a safety net',
      '**never classify from the title alone**', 'never infer missing experience or scope evidence', 'never guess',
      'Thresholds stay profile-defined', '`modes/_profile.md` or `config/profile.yml`',
      '(`role_family`)', 'with required versus preferred gaps (`required_experience`)', '(`scope`)',
      '`seniority` records the resulting level band',
    )],
  },
  {
    name: 'stories are appended in the story-bank template format',
    ref: '#4684',
    files: ['modes/interview-prep.md', 'modes/interview/debrief.md', 'modes/oferta.md'],
    require: ['templates/story-bank.template.md'],
  },
  {
    name: 'oferta appends stories even when story-bank.md does not exist yet',
    ref: '#4684',
    files: ['modes/oferta.md'],
    forbid: [retired('If `interview-prep/story-bank.md` exists')],
  },
  {
    name: 'batch workers never write story-bank.md',
    ref: '#4684',
    files: ['batch/batch-prompt.md'],
    require: ['Never write to `interview-prep/story-bank.md`'],
  },
  {
    name: 'Signal 16 recognizes stated fixed terms, ignores other contract wording and stays informational',
    ref: '#4534',
    files: [SIGNAL_16],
    require: [
      '18 month contract', '6-month contract', '2 year contract', 'fixed-term contract position', 'temporary position', 'term position',
      'customer contracts', 'contract management', 'contract law', 'contractor-status', 'unqualified `contract position`',
      /preserve it verbatim/i, /separate from Signal 6/i, /never changes the 1–5 Global Score/i,
      /High Confidence \/ Proceed with Caution \/ Suspicious tier/i, /application recommendation/i, /never blocks or discourages/i,
      /benefits coverage/i, /renewal uncertainty/i, /transition risk/i, /verify current benchmarks/i,
      /Never state or invent a percentage premium, market rate, entitlement, or legal conclusion/i,
    ],
  },
  {
    name: 'oferta indexes Signal 16 and shows it in the Risk Summary',
    ref: '#4534',
    files: ['modes/oferta.md'],
    require: [
      `**16. Fixed-Term Contract Disclosure**. Read \`${SIGNAL_16}\``,
      '| Fixed-term contract | Fixed-term disclosure signal in Block G (Signal 16) |',
    ],
  },
  {
    name: 'the batch prompt carries Signal 16, which never changes the tier',
    ref: '#4534',
    files: ['batch/batch-prompt.md'],
    require: ['16. **Fixed-Term Contract Disclosure**', 'Signals 10-16 never change the tier'],
  },
  {
    // The location comes from the posting. In a heredoc or a quoted argument it
    // can end the string and run as shell (CWE-78).
    name: 'Signal 17 passes the JD location to the shell as base64 only',
    ref: '#4694, #4696',
    files: ['batch/batch-prompt.md', 'modes/oferta.md', SIGNAL_17],
    forbid: [
      ['--posting-location "<JD', '--posting-location "<JD location>"'],
      [/<<'?JD_LOCATION_EOF'?/, "<<'JD_LOCATION_EOF'"],
      ["cat <<'", "cat <<'EOF'"],
      [/node -e .*Buffer\.from/, 'node -e "console.log(Buffer.from(x))"'],
      ['mktemp', 'f=$(mktemp)'],
    ],
  },
  {
    name: 'Signal 17 runs the real CLI and annualizes only a stated pay period',
    ref: '#4694, #4696',
    files: ['batch/batch-prompt.md', SIGNAL_17],
    require: [
      '--posting-location-b64', 'node salary-gap.mjs --relocation --gross', /not financial or tax advice/i,
      /monthly[\s\S]{0,80}`midpoint × 12`/, /hourly[\s\S]{0,220}(?:JD states weekly hours|JD's stated weekly hours)/,
      /`midpoint × (?:the JD's stated|stated) weekly hours × 52`/, 'never assume a 40-hour week or a 2,080-hour year',
      /missing\/ambiguous period[\s\S]{0,100}(?:not evaluated|annual gross is unknown)/,
    ],
  },
  {
    name: 'oferta indexes Signal 17',
    ref: '#4694',
    files: ['modes/oferta.md'],
    require: ['**17. Relocation Purchasing Power**'],
  },
  {
    name: 'oferta treats recruiter contact as neutral and sends it to Signal 18',
    ref: '#5079',
    files: ['modes/oferta.md'],
    require: ['Recruiter contact alone is Neutral, not a positive legitimacy signal: run Signal 18'],
    forbid: [[/recruiter contact is itself a positive legitimacy signal/i, 'Recruiter contact is itself a positive legitimacy signal']],
  },
  {
    name: 'the batch prompt mirrors Signal 18, its hard stop and its effect on the tier',
    ref: '#5079',
    files: ['batch/batch-prompt.md'],
    require: [
      '18. **Recruiter Identity Verification**', 'Never clone, install, open, or execute anything the recruiter supplied',
      'Signals 1-5, 7-9 and 18 set the tier', 'including outreach that links a public posting', 'never Concerning.',
    ],
    forbid: [retired('a posting URL → `not evaluated`')],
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

  {
    // A form filled from cv.md contradicts the tailored CV attached to it.
    name: 'apply takes experience from the tailored CV, and cv.md is only the fallback',
    ref: '#4412',
    files: ['modes/apply.md'],
    require: [
      prose('## Step 4b — Resolve the tailored CV'), prose('const args = ["application-artifacts.mjs", "--report=" + p.report'),
      'data/pdf-index.tsv', prose('the tailored CV wins'), prose('`cv.md` — the fallback, never the default'),
    ],
    forbid: [
      retired('whose `kind` is `cv`'), // data/pdf-index.tsv has no such column
      retired('a cover letter for the same report is its own'), // it replaces the CV's row
      retired('generate response from the report + cv.md'),
      retired('(`config/profile.yml` / `cv.md`)'),
      retired('only when no tailored CV exists'),
      retired('`cv.md` only when there is none'),
    ],
  },
  {
    name: 'apply sweeps every required control before the action that commits a step, and never submits',
    ref: '#4412',
    files: ['modes/apply.md'],
    require: [
      prose('## Step 7b — Pre-action required-field sweep'), prose('List every required control'),
      prose('Read back the current value of each'), prose('Read state rather than value wherever a control has one'),
      prose('unchecked is the answer and the field is not missing'), prose('Repeat 1-4 until the list stops changing'),
      prose('Click Save, Next or Continue only once a full pass adds no new required control'),
      prose("Submit is the candidate's click, never the agent's"),
      prose('Before every Save, Next, Continue, or Submit on a multi-step form'),
      prose('stop and ask before Save, Next, Continue, or Submit'),
    ],
    forbid: [retired('non-empty before Save/Submit'), retired('before Save or Submit')],
  },
  {
    name: 'apply fills only consented referees and never contacts one',
    ref: '#9421',
    files: ['modes/apply.md'],
    require: [
      '## Step 6a — Reference fields (opt-in)', 'Enter only rows marked `yes`', 'never contact a referee for the user',
      'only complete, eligible rows: `yes` with contact details', 'reconcile the live reference fields',
    ],
  },
  {
    name: 'the references template asks for consent, says rows reach the AI provider and pre-consents nobody',
    ref: '#9421',
    files: ['templates/references.example.md'],
    require: [
      '| Name | Relationship | Organization and dates | Contact | Consent | Notes |', '| ask-first |', '| no |',
      'rows it reads reach its AI provider', 'enter references manually', 'do not let the assistant resume page inspection',
    ],
    forbid: [['| yes |', '| Jane | Manager | Acme | j@example.com | yes | |'], ['never leave your machine', 'never leave your machine']],
  },
  {
    name: 'the data contract keeps data/references.md in the user layer and out of git',
    ref: '#9421',
    files: ['DATA_CONTRACT.md'],
    require: ['`data/references.md`', 'configured data root’s own `.gitignore`', 'git check-ignore -q -- <path>` to exit successfully'],
  },
  {
    name: 'apply, cover and email check the employer AI policy and point at the shared disclosure rule',
    ref: '#8022',
    files: ['modes/apply.md', 'modes/cover.md', 'modes/email.md'],
    require: [prose('employer-policy check'), '`modes/_writing.md` → **AI-use disclosure**'],
  },
  {
    name: 'the AI-use disclosure is opt-in, and a banned use stops the draft',
    ref: '#8022',
    files: ['modes/_writing.md'],
    require: [
      'Only the YAML boolean `include_repo_link: true`', prose('Only the YAML boolean `enabled: true` opts in'),
      prose('missing or false, omit both the tool name and repository link, including in custom wording'),
      prose('tell the candidate what the employer prohibits and stop preparing application material'),
    ],
  },
  {
    name: 'cover puts the AI-use note in the closing, before the language closing',
    ref: '#8022',
    files: ['modes/cover.md'],
    require: [
      /\[Closing[^\n]*\][\s\S]*\[AI-use disclosure[^\n]*\][\s\S]*\[Language closing/,
      '"closing": "{approved closing, including the AI-use note if approved}"',
    ],
  },
  {
    name: 'email puts the AI-use note before the contact block and signature',
    ref: '#8022',
    files: ['modes/email.md'],
    require: [/`hr_application` and `cold_application`, include the optional note[\s\S]*the contact block and signature/],
  },
  {
    name: 'apply adds the AI-use note only to a free-text field it fits',
    ref: '#8022',
    files: ['modes/apply.md'],
    require: [/only to the close of an appropriate free-text\s+field[\s\S]*no field naturally fits or when the note cannot fit the confirmed limit/],
  },
  {
    name: "cover passes the candidate's typed answers through verbatim, not into cv.md",
    ref: '#5495',
    files: ['modes/cover.md'],
    require: ['user_inputs', 'Step 6 answer D, verbatim', /do not\s+add\s+(?:a\s+|that\s+)?plan\s+to\s+cv\.md/i],
  },
  {
    name: "tr: cover passes the candidate's typed answers through verbatim",
    ref: '#5495',
    files: ['modes/tr/cover.md'],
    require: ['user_inputs', 'Adım 6 D yanıtı, olduğu gibi'],
  },
  {
    name: 'contacto falls through to step 1 when a saved contact is missing or declined',
    ref: '#4691',
    files: ['modes/contacto.md'],
    require: ['contact-lookup.mjs', /declines[\s\S]*?continue to step 1 as normal/, /no match exists[\s\S]*?continue straight to step 1/],
  },
  {
    name: 'contacto calls a saved contact a referral only after the candidate confirms the relationship',
    ref: '#4691',
    files: ['modes/contacto.md'],
    require: [
      'internal-referral', 'Internal Referral', prose('only once the candidate has confirmed a real prior relationship'),
      'saved as `peer` explicitly assumed NO prior relationship',
    ],
  },
  {
    name: 'the do-not-apply suggestions say CAREER_OPS_BLOCKLIST wins over CAREER_OPS_BLACKLIST',
    ref: '#8929',
    files: ['modes/followup.md', 'modes/interview-redflag.md'],
    require: ['`CAREER_OPS_BLOCKLIST` when it is set, which wins over `CAREER_OPS_BLACKLIST` when both are set'],
  },

  // ── update ────────────────────────────────────────────────────────────────
  {
    name: 'update works on the target checkout, not the worktree it was started from',
    ref: '#7092',
    files: ['modes/update.md'],
    require: [
      'worktree-without-main', 'worktree list', 'CAREER_OPS_UPDATE_IN_WORKTREE',
      'git -C "$TARGET_DIR" fetch', 'git -C "$TARGET_DIR" diff HEAD..FETCH_HEAD',
      /PRE_UPDATE_REF=\$\(git -C ["']?\$TARGET_DIR["']? rev-parse HEAD\)/,
      'in `TARGET_DIR`', 'node doctor.mjs', 'node verify-pipeline.mjs',
      'treat validation as failed', 'treat it as informational only', // doctor gates, verify-pipeline informs
      'suggest `git merge main` in the worktree', 'Run `git merge main` in this worktree',
    ],
  },
  {
    name: 'update states how the channel is chosen and never falls back to release silently',
    ref: '#7092',
    files: ['modes/update.md'],
    require: [
      '`--channel VALUE` or `--channel=VALUE` wins over `CAREER_OPS_UPDATE_CHANNEL`', 'if neither is set, use `release`',
      'Do not silently substitute `release`', '`main` when `UPDATE_CHANNEL=main`', '`career-ops-v{remote}` when `UPDATE_CHANNEL=release`',
    ],
  },
  {
    name: 'the update preview quotes the script wildcard, so git expands it and not the shell',
    ref: '#7092',
    files: ['modes/update.md'],
    require: [line(/^git -C "\$TARGET_DIR" diff HEAD\.\.FETCH_HEAD --stat/, "'*.mjs'")],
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
    name: 'expand reduces candidate.github to a username before it builds an API URL',
    ref: '#5341',
    files: ['modes/expand.md'],
    require: [
      prose('Normalize `candidate.github` to a bare username'),
      prose('a leading `https://` or `http://`'), prose('a leading `github.com/`'), prose('a leading `@`'),
      prose('stop and ask the user to fix `candidate.github`'), prose('Never guess a username'),
    ],
  },
  {
    name: 'expand reads a repo document only after the user confirms it, as untrusted text',
    ref: '#5728',
    files: ['modes/expand.md'],
    require: [
      prose('documents the evidence did not read'), prose("Ask which reflect the user's own work"),
      prose('Read only what the user confirms'), prose('Never read source code'),
      '`documents`', prose('Untrusted External Content'),
      prose('the branch the way `encodeURIComponent` does'), prose('leave out `?ref=<branch>`'),
    ],
  },
  {
    name: 'add files a certification under Certifications',
    ref: '#7957',
    files: ['modes/add.md'],
    require: ['| a certification / credential | `Certifications` (create if absent) |', '## Publications` or `## Certifications`'],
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

  // ── Interview debrief ─────────────────────────────────────────────────────
  {
    // `\n` in a quote someone said must not turn into a newline in the YAML.
    name: 'the debrief quote rule escapes backslashes before inner double quotes and keeps its omission rules',
    ref: '#6540',
    files: ['modes/interview/debrief.md'],
    require: [line(
      '`stated_priorities`', '`quote`', 'Double-quote every `quote`', 'escape backslashes before escaping inner double quotes',
      /\\n/, 'stays two characters', 'input_source: recall', 'practice-session file',
    )],
  },
  // fr has no stated_priorities rule (#3407).
  ...Object.entries({
    de: ['Backslashes zuerst escapen, dann innere', 'innere doppelte Anführungszeichen', 'zwei Zeichen'],
    es: ['barras invertidas antes que las comillas dobles internas', 'dos caracteres'],
    id: ['escape backslash terlebih dahulu sebelum meng-escape tanda kutip ganda', 'tanda kutip ganda di dalamnya', 'dua karakter'],
    it: ['prima le barre rovesciate e poi le virgolette', 'virgolette doppie interne', 'due caratteri'],
    ja: ['より先にバックスラッシュをエスケープ', '内側のダブルクォート', '2 文字'],
    ko: ['큰따옴표보다 역슬래시를 먼저', '두 글자'],
    pl: ['backslashe, a dopiero potem wewnętrzne', 'wewnętrzne podwójne cudzysłowy', 'dwoma znakami'],
    pt: ['barras invertidas antes das aspas duplas internas', 'dois caracteres'],
    ru: ['сначала обратные слэши, а уже потом внутренние двойные кавычки', 'двумя символами'],
    ua: ['спочатку екрануйте зворотні скісні риски, а вже потім', 'внутрішні подвійні лапки', 'двома символами'],
    zh: ['先转义反斜杠、再转义内部双引号', '两个字符'],
  }).map(([lang, parts]) => ({
    name: `${lang}: the debrief quote rule escapes backslashes before inner double quotes`,
    ref: '#6540',
    files: [`modes/${lang}/interview/debrief.md`],
    require: [line('`stated_priorities`', '`quote`', ...parts)],
  })),

  // ── Translations and market sets ──────────────────────────────────────────
  {
    // A localized mode can load without the English _shared.md. The floor is
    // every set that ships today, so losing one fails.
    name: 'every localized _shared.md keeps each safety guardrail directly above its RULE line',
    ref: '#2395',
    files: ['modes/*/_shared.md'],
    atLeast: 24,
    require: ['authorship', 'no-fabrication', 'source-exclusivity', 'human-approval', 'agency-confirmation']
      .map((guardrail) => new RegExp(`^<!-- guardrail:${guardrail} -->\\n\\*\\*RULE\\s*[:/]\\s*\\S.*\\*\\*`, 'm')),
  },
  // The translated recruiter edge case stands alone: it is not a positive signal,
  // it carries the five checks and the query budget, and it stops on recruiter files.
  ...Object.entries({
    'es/oferta': {
      require: [
        'señales de frescura no disponibles solo si no hay captura de la publicación', '(b), (c) y (e) no hacen búsquedas nuevas',
        'añadir una nota breve y no acusatoria', '(a) ¿la página de empleo o el board ATS público de la propia empresa lista el rol?',
        'Nunca clonar, instalar, abrir ni ejecutar repositorios, archivos o enlaces enviados por el recruiter',
      ],
      was: 'contacto activo del recruiter es señal positiva de legitimidad',
    },
    'ja/kyujin': {
      require: [
        'Posting snapshot がない場合のみ Freshness signals unavailable', '(b)、(c)、(e) は新しい検索をせず',
        'non-accusatory な recruiter identity note', '(a) company 自身の careers page', 'clone / install / open / execute しない',
      ],
      was: 'Active recruiter contact 自体を positive legitimacy signal として note',
    },
    'ru/oferta': {
      require: [
        'сигналы свежести недоступны, только если снимка вакансии нет', '(b), (c) и (e) не делают новых поисков',
        'добавить короткую, необвиняющую заметку',
        '(a) есть ли эта роль на собственной странице карьеры или публичной ATS-доске компании',
        'Никогда не клонировать, не устанавливать, не открывать и не запускать репозитории, архивы или ссылки от рекрутера',
      ],
      was: 'активный контакт рекрутера сам по себе — положительный сигнал легитимности',
    },
    'tr/is-ilani': {
      require: [
        "Tazelik sinyali sadece ilanın snapshot'ı yoksa alınamaz", '(b), (c) ve (e) yeni arama yapmaz',
        'kısa ve suçlamayan bir not ekle',
        "(a) şirketin kendi kariyer sayfası veya herkese açık ATS board'u bu rolü listeliyor mu",
        "Recruiter'ın gönderdiği repo, arşiv veya linki asla klonlama, kurma, açma ya da çalıştırma",
      ],
      was: 'Aktif recruiter temasının kendisinin olumlu bir meşruiyet sinyali olduğunu not et',
    },
  }).map(([mode, { require, was }]) => ({
    name: `${mode}: the recruiter edge case is self-contained and not a positive signal`,
    ref: '#5079',
    files: [`modes/${mode}.md`],
    require,
    forbid: [[was, was], ['modes/oferta.md の Signal 18', 'modes/oferta.md の Signal 18']],
  })),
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
