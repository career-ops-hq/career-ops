# Mode: pdf — ATS-Optimized PDF Generation

Optional passes:
- **`--hm-audit`:** `/career-ops pdf --hm-audit` adds the hiring-manager audit at Step 20 — an adversarial read of the tailored CV by a separate, research-grounded reviewer before it becomes a PDF (`modes/pdf/hm-audit.md`). Off by default: it costs a subagent dispatch plus web research. Turn it on per run with the flag, or for every run in your own `modes/_custom.md`.
- **`--ats`:** `/career-ops pdf --ats` adds Step 21a — a second, ATS-parseable render of the same tailored CV, for the application form you paste into while the styled PDF is the one you attach. Off by default: only candidates applying through ATS text forms need it, and everyone else would pay a second render for nothing. Turn it on per run with the flag, or for every run in your own `modes/_custom.md`.

## Dashboard

A dashboard PDF run asks the model for the JSON Input Schema inside a `<<cv-json>>` envelope. The server builds the HTML with `build-cv-html.mjs`, then runs the title check, the structure check, and the keyword check. Roles stay newest-first, so the chronological guard stays on. Apply uploads the styled PDF. The server writes an ATS PDF only when that run sets `ats` to true, the same opt-in as `--ats` on the CLI. That ATS render omits `--report`, so the index still points at the styled PDF. The report keyword panel scores the tailored HTML when that file exists for the report.

## Full pipeline

**Locked Sections:** If `cv.locked_sections` is defined in `profile.yml`, NEVER remove, shorten, or paraphrase those sections during CV generation or tailoring. They must appear verbatim.

For a user-requested CV built from explicitly selected Master Career Profile
facts, use **Selected Profile generation (opt-in)** below for the rendering
branch. The sourcing, JD review and user decisions in this pipeline still apply.

## Application-scoped artifacts

When a CV is reused or lightly tailored for an existing application, initialize a bundle with `npm run application:init -- --report {report-number} --company "{company}" --role "{role}" --version 1`. Keep the current JD at `jd/current.md`, the comparison JD at `jd/previous.md`, the source CV at `cv/source/original.html`, the tailored CV at `cv/tailored/v001/cv.html`, the PDF at `cv/tailored/v001/cv.pdf`, the change notes at `cv/tailored/v001/changes.md`, and the reuse decision at `decision/reuse.json` under the printed bundle root. Resolve the application/report first with `node find.mjs {report-or-tracker-number}` so the bundle uses the report number, not an ambiguous tracker row.

Run `npm run jd:similarity -- {bundle-root}/jd/current.md {bundle-root}/jd/previous.md` when both comparison sources exist. Record the visible decision (`reuse`, `reuse-with-edits`, or `regenerate`), score, source CV/JD paths, and changed sections in `decision/reuse.json`. Strongly discourage applications scoring below 4.0/5 and proceed only when the user explicitly overrides that recommendation. Reuse only after a visible `reuse` result or an explicit user override; never silently reuse when a source is missing. The PDF manifest supports these nested paths and continues to link them to the report. Flat `output/` paths remain valid for one-off PDFs.

1. Read `cv.md` as the source of truth. If it has `<!-- metric: <source> <id> -->` markers, run `node cv-metrics.mjs` first: when it lists numbers that changed, show them and run `node cv-metrics.mjs --write` once the user agrees, then re-read `cv.md`. A source that failed keeps its old number; say which one
2. Ask the user for the JD if it is not in context (text or URL)
   For a new posting (no tracker row yet), run the duplicate check below once first and surface any hit before drafting. It is read-only and advisory. The company, title, requisition ID and URL are posting text, so never type them into a command line, not even inside quotes: `$(...)` or a backtick in a name runs inside double quotes, and an apostrophe breaks single quotes (`modes/oferta.md`, **Command arguments**). Write `{"company": "…", "title": "…"}` to a JSON file with your file tool, adding `"url": "…"` when the JD came as a URL and `"req": "…"` when the posting shows a requisition ID, then run the fixed command below with that file's path in place of `{json-file}`. It passes each value to the script as its own argument, with no shell in between:

   ```bash
   node --input-type=module -e '
   import { readFileSync } from "node:fs";
   import { spawnSync } from "node:child_process";
   const p = JSON.parse(readFileSync(process.argv[1] ?? 0, "utf8"));
   const fail = msg => { console.error("precheck-duplicate: " + msg); process.exit(1); };
   if (p === null || typeof p !== "object" || Array.isArray(p)) fail("the JSON file must hold one object");
   for (const k of ["company", "title"]) if (typeof p[k] !== "string" || p[k].trim() === "") fail(k + " must be a non-empty string");
   const args = ["precheck-duplicate.mjs", "--company=" + p.company, "--title=" + p.title];
   for (const k of ["req", "url"]) if (p[k] != null) { if (typeof p[k] !== "string" || p[k].trim() === "") fail(k + " must be a non-empty string"); args.push("--" + k + "=" + p[k]); }
   process.exit(spawnSync(process.execPath, args, { stdio: "inherit" }).status ?? 1);
   ' {json-file}
   ```
3. Extract 15-20 keywords from the JD
4. Run the zero-LLM skill-gap check before drafting anything: **always** write the JD to `jds/{slug}.md` first — required, not conditional, even when a report for this application already exists — then `node jd-skill-gap.mjs jds/{slug}.md --summary`. This classifies the JD's explicit requirements against `cv.md` into three buckets — never surface `result.gap` items as if the candidate has them:
   - **JD archival (required, #2789):** this write doubles as the JD archive for this application. A `**URL:**` header alone is a live pointer, not an archive — it rots once the posting closes. When this run is part of a full `oferta` evaluation, the report's own `## Job Description (archived verbatim)` section is the primary archive and this `jds/{slug}.md` write is a secondary copy; when `pdf` is run standalone (no report), this file IS the archive, so prefer naming/keying it to the report with `archive-posting.mjs --report={num}` when a report number exists. `check-jd-archive.mjs` validates every report has one form or the other. Never paraphrase the posting under the verbatim heading: if you cannot quote it in full, capture it with `archive-posting.mjs` through the command below and use the resulting archive reference instead. Never type the URL, slug or report number into a command line, not even quoted (`modes/oferta.md`, **Command arguments**): write `{"url": "…"}` to a JSON file with your file tool for a standalone run, or `{"url": "…", "company": "{company-slug}", "report": "{num}"}` when a report number exists (the slug from the report filename), then run the command, which checks each value and passes each one as its own argument, with no shell. If a posting date is visible anywhere in the source — URL-scraped page text, pasted JD text, or a screenshot being transcribed — include it as the first line of the file: `Posted: {date or relative string as shown}`, or `Posted: not visible in source` when absent. Never substitute the report file's own filesystem mtime/creation time for this — it records when the candidate processed the JD, not when the employer posted it.

     ```bash
     node --input-type=module -e '
     import { readFileSync } from "node:fs";
     import { spawnSync } from "node:child_process";
     const p = JSON.parse(readFileSync(process.argv[1] ?? 0, "utf8"));
     const fail = msg => { console.error("archive-posting: " + msg); process.exit(1); };
     if (p === null || typeof p !== "object" || Array.isArray(p)) fail("the JSON file must hold one object");
     if (typeof p.url !== "string" || !/^https?:\/\//i.test(p.url)) fail("url must be an http(s) URL");
     const args = ["archive-posting.mjs", p.url];
     if (p.company != null) { if (typeof p.company !== "string" || !/^[a-z0-9-]+$/.test(p.company)) fail("company must match ^[a-z0-9-]+$"); args.push("--company=" + p.company); }
     if (p.report != null) { if (!/^[0-9]+$/.test(String(p.report))) fail("report must be a report number"); args.push("--report=" + p.report); }
     process.exit(spawnSync(process.execPath, args, { stdio: "inherit" }).status ?? 1);
     ' {json-file}
     ```
   - `existing` — already a named skill in cv.md's Skills section, safe to lead with
   - `supportedByResume` — not a named skill yet, but cv.md's prose already demonstrates it; legitimate candidates for the Skills section in the user's own words (Step 13's competency grid draws from here first)
   - `gap` — cv.md has no trace of it at all. **Tell the user explicitly which skills are gaps before generating the CV.** Never paper over a gap by inventing a claim, and never silently drop it from the conversation — the user decides whether to proceed, address it in the cover letter/interview, or skip the role

   If the output prints a `🚨 LOW CONFIDENCE` block, zero skills were classified, so the three empty buckets mean "nothing was classified", not "no gaps found". **Never treat this as a pass, whichever reason is given.** Read the JD yourself to identify the required skills before drafting, and tell the user the automated check produced no result. The reason code says which of the three shapes it is:
   - `no-requirements-section` — no requirements section was recognized, so no text was scanned at all
   - `no-skill-candidates` — a requirements section was scanned, but no skill candidates came out of it. This does not mean the skills are absent from the vocabulary; the extractor only picks up capitalized tokens, so a lowercase bullet yields nothing
   - `empty-jd` — the JD file has no content, so there was nothing to read. Check the file was written correctly before continuing

   > ⚠️ **Skill-gap check inconclusive:** [Render in {language.output}: state that the automated skill-gap check returned no classified skills for this JD and so cannot be read as "no gaps"; name which of the three shapes occurred from the reason code (requirements section never found, or found but no candidates extracted, or the JD file was empty); for an empty file, say the JD may not have been saved correctly and should be checked; otherwise say that you will read the JD directly to identify required skills before drafting. Keep the CLI's own English diagnostic out of the user-facing message.]
5. Use `language.output` for the CV language. The JD language and `language.modes_dir` supply market vocabulary and evaluation context, but never override the configured output language.
6. Detect company location → paper format. Skip this when `config/profile.yml` sets `page_format` to `letter` or `a4`, in any casing and with any surrounding spaces; that is the user's standing answer and it already reaches every renderer. Any other value there, except `auto` (below), is ignored, so keep detecting.
   - US/Canada → `letter`
   - Rest of the world → `a4`
   - When `page_format` is `auto`, do not pick a sheet yourself. Read the hiring entity's country from the evaluation's market signals (jurisdiction, currency, benefits and legal vocabulary; for a remote role, the entity that receives the document) and set the payload's `country` to its ISO 3166-1 alpha-2 code, e.g. `"DE"`. Pass the SAME code to `generate-pdf.mjs --country=DE` (or the batch entry's `country`) and leave `--format` off, because an explicit `--format` outranks `auto`. That keeps the body and the sheet matched. The renderers map it: Letter for the countries Unicode CLDR lists with US Letter as the primary size (`LETTER_COUNTRIES` in `lib/page-format.mjs`), A4 for every other. If you cannot tell the country, leave `country` out and the project default applies.
7. Detect role archetype → adapt framing
8. Before tailoring, optionally compare the new JD with the latest tailored CV or JD. Resolve the application/report first with `node find.mjs {report-or-tracker-number}`. Use the resolved report/JD snapshot as `{new-jd.txt}` and the referenced prior CV or prior JD as `{previous-jd-or-cv.txt}`; if either source cannot be located, do not silently reuse a CV. Run `npm run jd:similarity -- {new-jd.txt} {previous-jd-or-cv.txt}` and display the `decision` and `score`. Reuse is allowed only when the recommendation is `reuse` or the user explicitly overrides it; `reuse-with-edits` still requires the listed edits, and `regenerate` requires the normal tailoring flow.
9. Build an internal recruiter-side risk map from the JD using `modes/heuristics/recruiter-side.md`: likely doubts, matching evidence, and which document section should address each doubt
10. Rewrite Professional Summary by injecting JD keywords + the candidate's exit narrative from config/profile.yml → narrative.exit_story and the "Your Exit Narrative" section in modes/_profile.md; use the populated user source(s), adapted to the target role domain, and never invent an exit or founder story
11. Select top 3-4 most relevant projects for the job. If `cv.md` carries an Awards / Honors section, populate `awards[]` with the entries that support this role — for an early-career candidate a contest medal or dean's list often outranks a thin project. Omit the key when there is nothing to list and the section disappears entirely; never invent an award to fill it
12. Reorder experience bullets by JD relevance and by the risk map: strongest matching evidence first
13. Build competency grid from JD requirements (6-8 keyword phrases), prioritizing `existing` and `supportedByResume` skills from Step 4 — never a `gap` skill
14. Inject keywords naturally into existing achievements (NEVER invent)
15. Apply the six-second clarity gate from `modes/heuristics/recruiter-side.md`: top third must make target role, strongest fit, and proof obvious
16. Read `name` from `config/profile.yml` → normalize to kebab-case lowercase (e.g. "John Doe" → "john-doe") → `{candidate}`
17. Build the render payload (see the **JSON Input Schema** below) from the tailored content — emit compact structured JSON, **not** full HTML markup — and write it to `/tmp/cv-{candidate}-{company}.json` — if a report number is already assigned for this run (auto-pipeline, batch, or any parallel fan-out per `modes/_headless.md` → "Parallel fan-outs"), include it: `/tmp/cv-{candidate}-{report}-{company}.json`. Two parallel agents handling the same company on the same day (two reqs at one employer) otherwise write the *same* temp path and can silently read each other's JSON. Wherever a later step names `/tmp/cv-{candidate}-{company}.json` (or its `-ats` variant), use this same path, including the `-{report}` segment when present.
17a. Run the zero-LLM title-consistency check before rendering anything: `node cv-title-check.mjs /tmp/cv-{candidate}[-{report}]-{company}.json --summary`. This pairs each `experience[]` entry in the payload against `cv.md`'s own entry for the same `{company, dates}` and flags any `role` that no longer matches cv.md's canonical title string exactly (case/whitespace normalized only — never a fuzzy or "close enough" match). This is narrower than Step 4's skill-gap check and does not replace it: reordering bullets, reframing the summary, and injecting JD keywords into achievements are legitimate reformulation; a job **title** silently drifting to a more senior-sounding one for the exact same job is not, and is the one thing this check exists to catch.
    - `⚠️` output means at least one title mismatch was found. For each one, surface it before continuing:

      > ⚠️ **Title mismatch:** [Render in {language.output}: state that the tailored CV's stated title for "{company} ({dates})" differs from cv.md's canonical title for that same job; quote both title strings verbatim as literal data — never translate or paraphrase them — as cv.md's title "{cvTitle}" and the tailored CV's title "{tailoredTitle}"; then ask whether this is intentional framing to keep or unintended drift to revert to cv.md's title. Never silently pick one side.]

      A key the CLI reports as ambiguous (more than one cv.md or tailored-CV entry sharing the same `{company, dates}`) is not a clean mismatch and must not be presented as one — surface it the same way but say plainly that multiple titles exist on one or both sides for "{company} ({dates})" and the automated check could not tell which pair to compare, so the user should resolve it by checking `cv.md` and the payload directly.
    - `✅` output means every matched entry's title is unchanged — continue without comment.
    - `⚠️ ... title check did not run` means nothing was compared: either `cv.md`'s Experience section could not be parsed, or no payload entry paired with a cv.md entry by `{company, dates}`. This is not a pass. Surface it before continuing:

      > ⚠️ **Title check did not run:** [Render in {language.output}: state that the title-consistency check compared no entries, so no job title in this tailored CV was checked against cv.md; repeat the CLI's reason; ask the user to verify every title against cv.md directly, and suggest running `node doctor.mjs` if the reason is that cv.md could not be parsed.]

    - Entries the check could not pair to a cv.md entry (e.g. a date phrasing that doesn't line up character-for-character) are reported separately as unmatched, not as a mismatch — they were not checked, so do not present them to the user as a pass. Surface each one:

      > ⚠️ **Unmatched entry:** [Render in {language.output}: state that this experience entry for "{company} ({dates})" could not be paired to a cv.md entry, so its title was not checked, and ask the user to verify it directly against cv.md; keep `{company}` and `{dates}` as literal data — never translate or paraphrase them.]

      An unreviewed unmatched entry is not a clean result.
    - This check is warn-only for completed comparisons: mismatches, ambiguous groups, and unmatched entries do not block the pipeline. If the command fails — `cv.md` or the payload cannot be read or parsed, or an `experience[]` entry in the payload is missing `company`, `role`, or `dates` — this is not a warning to continue past: stop, repair the input, and rerun the check before continuing. Continue to Step 18 only once the user has been shown every mismatch, ambiguous group, and unmatched entry from this run — whether they choose to keep, revert, or resolve them, or to accept an unmatched entry as unreviewable — not solely mismatches and ambiguous groups.
17b. Run the structure check against the payload: `node verify-cv-structure.mjs /tmp/cv-{candidate}[-{report}]-{company}.json`
    - This is a warning, not a hard gate, before HTML is even built. `verify-cv-facts.mjs` (step 19) blocks *fabrication* — a claim absent from cv.md; this check flags the opposite failure, which fabrication-checking cannot see: cv.md content silently *lost* or *reordered* while tailoring. It catches an experience entry's company descriptor (`"Austin, TX · Series B fintech"`) getting dropped down to a bare city/state, and an experience entry (most often the Career Break) rendered out of cv.md's own chronological order.
    - It recognizes `## Experience`, `## Work Experience`, `## Professional Experience`, `## Employment History` and `## Work History` sections whose `### Company {—|–|--|-} Location[ · descriptor]` headers use an em dash, en dash, double hyphen, or single hyphen, written plain or as Pandoc Markdown (`## **[Experience]{.smallcaps}**`, `### **Co** --- City`); a `cv.md` written another way reports `UNVERIFIED`, not a violation. If it warns of a real finding, use judgment: fix the payload to match cv.md's descriptor text and entry order if the loss was unintentional, or proceed if it was a deliberate tailoring choice (e.g. the descriptor genuinely doesn't fit this JD). A structural pass, warn, or `UNVERIFIED` result always exits 0 and never blocks step 18 — but a CLI/input error (a missing or unreadable payload/source file, invalid JSON, or a malformed payload shape) exits 1, meaning the check itself failed to run; fix the invocation rather than treating that as just another warning.
    - This checks structure only (order, descriptor presence) — it does not check every field cv.md carries (e.g. skills-category selection or education descriptions are a judgment call per role, not a hard gate). Still diff the full payload against cv.md's actual content once before building the HTML: carry over every skills category unless there's a specific reason to drop one for the role, and keep education `description` text rather than compressing entries to bare title/org/year.
18. Run `node build-cv-html.mjs /tmp/cv-{candidate}[-{report}]-{company}.json {html-path} {template}`, where `{html-path}` is the active bundle's `cv/tailored/vNNN/cv.html` or `output/{cv-stem}.html` for a one-off CV, and `{template}` is the path printed by **Selecting the template** below (omit it to use the base template). The script owns every tag, CSS class, and HTML escaping. Keep the HTML outside temporary storage because the dashboard's `D` hotkey regenerates from it.

    **Naming standard (#6667).** `{cv-stem}` is `{report}-{company}-cv-{candidate}-{YYYY-MM-DD}`: `{report}` is the report number zero-padded to 3 digits, `{company}` the slug of the tracker's company name (kebab-case, as `companySlug` in `web/src/lib/company-slug.mjs` builds it), never the full report slug, which can carry the role (`024-zep-head-of-fde`) and would break the exact company match Apply and the dashboard use, `{candidate}` the kebab-case name from `config/profile.yml`, and the date is today's. Every file of one CV shares the stem and differs only by variant suffix (`-ats`, `-canva`) and extension, so `output/` sorts by report number. Build it with `buildOutputName()` in `lib/output-names.mjs`; it throws `Ambiguous name` when the company or candidate carries a `cv` or `cover` word, and then (like when no report number exists at all, never for a batch or parallel run) use the legacy `cv-{candidate}-{company}-{YYYY-MM-DD}` stem. `node check-output-names.mjs` audits `output/` against this.
19. Run the fact gate against the generated HTML: `node verify-cv-facts.mjs {html-path}`
    - This is a hard gate before PDF rendering.
    - If it fails, stop and fix the generated HTML by removing invented metrics or adding verified evidence to `cv.md`, `article-digest.md`, or `config/cv-facts.json`.
    - A `drift` finding means a bullet kept its source bullet's keywords but opens a clause with a verb that source bullet does not use ("Used Kafka …" rendered as "Led a Kafka migration …"). Restore the source bullet's verb. A verb swap is declared only by the user: ask before adding a `"source verb -> CV verb"` entry to `allow_swaps` in `config/cv-facts.json`, and never add one to get past the gate.
    - A `hidden` finding means the CV names a `cv.md` entry marked `<!-- visibility: hidden -->`: remove it; it never goes in a CV. An `ask-first` finding means the entry is marked `<!-- visibility: ask -->`: ask the user whether to use it for this application. Only after a yes, re-run with `--allow-ask=<id>` (the id is printed with the finding) and pass the same flag to `generate-pdf.mjs`. Never add the flag without asking, and never remove or edit a marker to get past the gate. In a batch (`--batch`) the flag covers every document in the manifest, so use it there only when the user agreed for each of those applications; otherwise render the approved one on its own. If the gate stops because an `--allow-ask` id names no ask-first entry, a hidden one, or more than one, fix the id or the heading, never the marker.
    - Counts are checked in the CV's own language — `15 Jahren`, `45名の従業員`, `٢٢ موظفا` all resolve to the same canonical claim as their English wording, so a CV and a `cv.md` in different languages still compare correctly (`cv-lexicons.mjs`). Chinese-script text is the exception: it keeps Chinese keys (e.g., `45人`) and is compared Chinese to Chinese, Simplified and Traditional alike. Read the text after a `not checked:` warning rather than assuming every non-English check skipped:
      - If it says `"...count-like claims are present but none matched the metric extractor, so no count in this document was checked against your sources"`, those nouns fall outside `cv-lexicons.mjs`: verify those counts by hand, and add the nouns to `cv-lexicons.mjs` so the next CV in that language is gated properly.
      - If it says `"the scope-verb, bullet-drift and adoption checks did not run"` (either because the document/sources are not in English or Simplified Chinese, or because they are in different languages), counts and structured fields were still checked; verify ownership verbs (`scope-verb`), `bullet-drift`, and `adoption` claims by hand.
20. **Hiring-manager audit — off by default, opt-in only.** Run `modes/pdf/hm-audit.md` if and only if one of these is true; otherwise skip straight to Step 21 without prompting.
    - The invocation carried `--hm-audit` (`/career-ops pdf --hm-audit`, or the same flag on a natural-language request).
    - `modes/_custom.md` turns it on as a house rule.

    The fact gate proves nothing was invented; it cannot tell you whether these are the *right* bullets for the role. The audit researches the likely reviewer, dispatches a separate subagent role-playing them, and returns a bullet-by-bullet keep/cut/rewrite verdict plus a blunt "would I advance this to a screen?" call. It adds a subagent dispatch plus web research on top of the tailoring, which is why it is opted into rather than run on every PDF.

    The audit recommends; the user decides. If they take any rewrite, return to Step 17, rebuild the payload and the HTML, and re-run the fact gate before rendering. The audit is persisted only once that decision is known, and records which rewrites were applied — so the `## HM Audit` section never describes a CV the rendered PDF no longer matches. Do not re-run the audit against the rebuilt CV: a second dispatch doubles the cost for a verdict the user has already acted on.
21. Execute: `node generate-pdf.mjs {html-path} {pdf-path} --format={letter|a4} --report={report number}`. When `page_format` is `auto`, drop `--format` and pass `--country={code}` with the same code the payload carries, since an explicit `--format` outranks `auto`. Here `{pdf-path}` is the active bundle's `cv/tailored/vNNN/cv.pdf` or `output/{cv-stem}.pdf` for a one-off CV. `{report number}` is the NNN from the report filename/link (e.g. `008` for `reports/008-acme-….md`), not the tracker `#` column. Pass it whenever the application has (or will have) a report; it records the PDF↔report linkage in `data/pdf-index.tsv` so the dashboard can open and regenerate the exact nested or flat HTML/PDF pair. Omit it only for one-off CVs with no tracker entry.
    - When Poppler is installed and `CAREER_OPS_PDF_VERIFY` is not `off`, every render is read back before it is written and indexed (#1926). `🔎 Verified with Poppler` means the file parses, is not encrypted, embeds its fonts with Unicode maps and carries selectable text. `PDF verification failed` lists what is wrong; nothing was written to `{pdf-path}` or `data/pdf-index.tsv`. Fix the HTML (text drawn as an image or SVG, a font that did not load) and re-render; never pass the PDF through another tool to get past the check. `⚠️  PDF not verified` means Poppler is missing and the default `auto` mode published the PDF unchecked, so tell the user and point them to `docs/SETUP.md` → "Checking generated PDFs". `⚠️  PDF verification skipped` means `CAREER_OPS_PDF_VERIFY=off`: the PDF was published unchecked on purpose. If the user copies or renames the PDF before uploading it, check that exact file. Its name is the user's, so never type it into a command line, not even quoted (`modes/oferta.md`, **Command arguments**): write `{"pdf": "…"}` to a JSON file with your file tool, then run the command below with that file's path in place of `{json-file}`. Exit `2` means Poppler is missing, so the file was not checked.

      ```bash
      node --input-type=module -e '
      import { readFileSync } from "node:fs";
      import { spawnSync } from "node:child_process";
      const p = JSON.parse(readFileSync(process.argv[1] ?? 0, "utf8"));
      const fail = msg => { console.error("verify-pdf: " + msg); process.exit(1); };
      if (p === null || typeof p !== "object" || Array.isArray(p)) fail("the JSON file must hold one object");
      if (typeof p.pdf !== "string" || p.pdf === "" || p.pdf.startsWith("-")) fail("pdf must be a file path");
      process.exit(spawnSync(process.execPath, ["verify-pdf.mjs", p.pdf], { stdio: "inherit" }).status ?? 1);
      ' {json-file}
      ```
    - The rendered PDF has a two-page warning threshold by default. `--max-pages=N` accepts a positive integer; pass `--max-pages=1` when the user or market prefers a one-page CV.
    - A one-page CV also prints `📐 Page fill: N%`, the share of the page's text area its content uses, and warns below 90%. A third of a page left blank reads as "not much to say": add the next most relevant item from `cv.md` (a project, a bullet from Step 12's ranking), never invented content, and re-render; or leave it and say why in Step 23. Cover letters and longer CVs are not measured. When no `📐 Page fill` line is printed for a one-page CV, the measurement could not run: report "page fill unavailable" and do not guess a value.
    - With no flag, the budget comes from `config/profile.yml` → `cv.max_pages` and `cv.strict_pages` when set (#6325), and the `📐 Page budget` line ends with `from config/profile.yml`. Do not repeat those values as flags. A flag passed for one render still wins. A value that is set but unusable stops the CV render with `Invalid page budget in config/profile.yml: …`: tell the user which key to fix rather than retrying with a flag. When the user says they always want one page, set `cv.max_pages: 1` there, so every CV render path picks it up, batch workers and the web UI included. Cover letters (`--kind=cover`) keep their flag-or-default budget, since the `cv.*` keys do not apply to them.
    - If the rendered PDF exceeds its threshold and the budget is warning-only (no `--strict-pages`, no `cv.strict_pages: true`), generation warns with the actual and allowed page counts plus trimming guidance and exits 0, but **nothing is written to `{pdf-path}`** (#6377): the render goes to a sibling `{pdf-path minus .pdf}.overflow.pdf` draft for inspection (`.overflow-2.pdf` and so on when that name is taken), any PDF already at `{pdf-path}` stays as it was, no `✅ PDF generated` line is printed and nothing is indexed. The `⚠️  Overflow draft:` line names the draft. Treat it as "not rendered yet": trim lower-priority content, rebuild the HTML, re-run the fact gate and render again, and report only the PDF that lands at `{pdf-path}`. Never hand the user the draft as the deliverable, and never rename it into place: it is the version the budget rejected.
    - Pass `--strict-pages`, or rely on `cv.strict_pages: true`, only when the user or market requires a hard limit. A strict overflow writes the rejected render to a sibling `{pdf-path minus .pdf}.overflow.pdf` draft for inspection (`.overflow-2.pdf` and so on when that name is taken, so no existing file is replaced; the error names the path it used), leaves any PDF already at `{pdf-path}` unchanged, and does not report or index it as successful; trim lower-priority content and rerun.
    - **Upload copy for manual applications.** When the user will attach the CV by hand (LinkedIn Easy Apply, Welcome to the Jungle, an email) rather than through the web Apply flow, add `--upload-copy`, or rely on `cv.upload_copy: true` in `config/profile.yml`. A CV render then also writes `{pdf-path dir}/upload/{pdf-path stem}/First-Last-Role-CV.pdf`, the same recruiter-facing name the web Apply flow uploads under (#6399): the name from `candidate.full_name`, the role from the tracker row linked to `--report`, else the CV headline, cut at its first qualifier, and the role dropped when the name would exceed 64 characters. `--upload-role="Analytics Engineer"` sets the role outright (and implies `--upload-copy`). The `📎 Upload copy:` line names the file. It is a plain copy: `{pdf-path}` stays the canonical file, nothing about the copy is indexed in `data/pdf-index.tsv`, and a re-render refreshes the same copy. No copy is written for an overflow draft, a cover letter, or a `--batch` run.
    - Generation fails when Work Experience is not newest-first, quoting the dates of the role that starts later than the one above it. Return to Step 17 with the roles in reverse-chronological order, rebuild the HTML, and re-run the fact gate before rendering; tailor through the summary, competencies, and bullet selection, never by moving roles. Pass `--allow-nonchronological`, which turns the failure into a warning, only when the user explicitly asks for a non-chronological CV.
21a. **ATS variant — off by default, opt-in only.** Run this step if and only if the invocation carried `--ats` (`/career-ops pdf --ats`, or the same flag on a natural-language request) or `modes/_custom.md` turns it on as a house rule; otherwise skip straight to Step 22 without prompting. It runs after Step 21 so the payload is final (any Step 20 rewrites are already in it) and the styled CV is done: the variant is an extra, and a failure here never touches the styled HTML/PDF.
    - **This is not a template swap.** The `ats` template owns the DOM, not the payload. `competencies[]` renders as tags separated only by CSS gap, under a header parsers don't recognise, so it gets dropped whole whatever the template looks like. Fold the payload first, and fold only this copy; the styled payload keeps its competency grid:
      `node ats-payload.mjs /tmp/cv-{candidate}[-{report}]-{company}.json --summary > /tmp/cv-{candidate}[-{report}]-{company}-ats.json`
      The fold moves the competencies into a `skills[]` entry (same facts, comma-delimited, under `Skills`) and invents nothing. Its three lints (`employer-in-role`, `parenthetical-in-company`, `multiple-date-ranges`) print on stderr and are **never** applied by the script. Show each finding to the user and leave the decision to them, the same way as Step 17a. A fix they choose goes into the Step 17 payload and both renders are rebuilt; never patch the ATS payload by hand. Exit 1 means the input was unreadable or malformed. Stop and report it; do not render from a partial file.
    - Resolve the template with `node cv-templates.mjs resolve cv ats` and render: `node build-cv-html.mjs /tmp/cv-{candidate}[-{report}]-{company}-ats.json output/{cv-stem}-ats.html {ats-template}`. The output path is `output/` even when the styled CV lives in an application bundle. In this version the ATS variant is something you paste, not something you attach, so it is not a bundle artifact and not the tracker's `PDF` column. That column still reads from the styled PDF alone.
    - Gate it: `node verify-cv-facts.mjs output/{cv-stem}-ats.html`. The fold cannot add a claim, but Step 19 allows fixing a gate failure in the styled **HTML**, and a fix made there never reaches the JSON this variant is built from. Gating the variant catches that drift instead of shipping it. Pass the same `--allow-ask=<id>` the styled CV was approved with, if any; the variant carries the same entries. If it fails, fix the Step 17 payload (not either HTML file), rebuild both, and re-run both gates.
    - No PDF by default: the user copies the text out of the HTML. If they want an uploadable file too, run `node generate-pdf.mjs output/{cv-stem}-ats.html output/{cv-stem}.ats.pdf --format={letter|a4}` **without** `--report`, with the same `--allow-ask=<id>` as the styled CV, if any. The `.ats.pdf` suffix marks the ATS file, so Apply does not upload it as the styled CV. Under `page_format: auto`, use `--country={code}` in place of `--format`. With `--report`, the ATS PDF would be indexed against the report and replace the styled pair the dashboard opens and regenerates.
21b. **Clean up after a successful render.** Once the PDF exists and the gates passed, delete the render payload JSON(s) written in Step 17 (including the `-ats` payload from Step 21a) and any render log you kept. They are temporary and never belong in `output/`. Keep them if the render failed, so the retry reuses them. Any other working file you want to keep (company-history or role-clarity JSON, a CV-change proposal) goes in `output/diagnostics/` under the rule in `DATA_CONTRACT.md`, never loose in `output/`.
22. Verify ATS keyword coverage of the **tailored** CV against the role's evaluation report (when one exists). Write `{"report": "reports/{###}-{company-slug}-{YYYY-MM-DD}.md", "cv": "{html-path}"}` to a JSON file with your file tool and run the command below; never type either path into a command line, not even quoted (`modes/oferta.md`, **Command arguments**). `report` is the report's full filename (e.g. `reports/008-acme-2026-09-28.md`), not the bare NNN that Step 21's `--report` takes. This text-extracts the HTML you just built and reports coverage %, present and missing keywords — the diagnostic for the document being sent. Surface any missing keywords to the user (reformulate from real experience, never fabricate). If the report has no keyword section, the command prints a `⚠️` line on stderr and scores the skills it finds in the report's archived JD instead. That is a defect in the report, not a pass: tell the user, and add the keyword section to the report. If it exits 1, coverage did not run. Say so in Step 23 rather than leaving the number out.

    ```bash
    node --input-type=module -e '
    import { readFileSync } from "node:fs";
    import { spawnSync } from "node:child_process";
    const p = JSON.parse(readFileSync(process.argv[1] ?? 0, "utf8"));
    const fail = msg => { console.error("keyword-match: " + msg); process.exit(1); };
    if (p === null || typeof p !== "object" || Array.isArray(p)) fail("the JSON file must hold one object");
    if (typeof p.report !== "string" || !/^reports\/[0-9]{3,}-[a-z0-9-]+-[0-9]{4}-[0-9]{2}-[0-9]{2}\.md$/.test(p.report)) fail("report must be reports/{###}-{company-slug}-{YYYY-MM-DD}.md");
    const args = ["keyword-match.mjs", p.report];
    if (p.cv != null) { if (typeof p.cv !== "string" || p.cv === "" || p.cv.startsWith("-")) fail("cv must be a file path"); args.push("--cv", p.cv); }
    process.exit(spawnSync(process.execPath, args, { stdio: "inherit" }).status ?? 1);
    ' {json-file}
    ```
23. Report: PDF path (and the upload copy's path when the `📎 Upload copy:` line printed one, as the file to attach by hand), number of pages, page fill for a one-page CV ("page fill unavailable" when no value was printed, and why, when it stayed under 90%), keyword coverage % and whether its keywords came from the report or the archived JD (when Step 22 ran), the ATS variant's HTML path and any lint findings the user left open (when Step 21a ran), and any skill gaps from Step 4 still unaddressed

## Selected Profile generation (opt-in)

Use this branch only when the user requests selected Profile facts. Follow
`modes/master-profile.md` to keep the original HTML payload, obtain explicit
experience bindings and ordered fact IDs, and create the `selection.json` and
`prepared.json` bundle. Never choose a binding by a company/role label alone.
Selected bullets are verbatim `fact.text`; do not inject keywords, translate
or rewrite them after selection. The Profile remains a reviewed selection
index, not an additional primary source, and the mapping covers only selected
bullets.

Before final generation, review `prepared.payload` under Steps 17a/17b, using
a temporary JSON copy for those CLIs, and handle warnings by the policy above.
Both checks remain warning-only; their successful exit does not resolve a
title mismatch or an `UNVERIFIED` result on the user's behalf. If the user
chooses a change, change the original source-backed payload or selection and
prepare again; original-payload edits require new selection anchors. Do not
edit `prepared.payload`, its mapping or the rendered HTML directly.

Resolve the template as usual, then run:

```bash
node career-profile.mjs generate-cv --payload base.json --selection selection.json --prepared prepared.json --html output/cv-v1.html --pdf output/cv-v1.pdf --template /absolute/path/to/resolved-template.html --report 123
```

All CLI paths resolve from the Data Root; absolute paths work too. Omit
`--report` only when no report exists, and use the resolved report number
otherwise. The default Profile is `data/career-profile.yml`; `--profile`
selects another reviewed Profile file. The resolved template must contain
`{{EXPERIENCE}}` outside comments, and its sibling `sections/experience.html`
partial, if any, must contain `{{BULLETS}}` directly in its `ENTRY` block.
These token checks do not prove rendered visibility or factual truth. Omit
`--template` to use the configured `cv.template` or its base-template fallback.

This command owns Steps 17a, 17b, 18, 19 and 21 for the final artifact: it
re-reads the current Profile, verifies the entire payload and mapping against
the originals, then passes a private snapshot to the existing checks and HTML
builder before invoking the existing PDF generator. It requires a non-empty
`cv.md` and aligned Data Root/tracker workspaces. The HTML and PDF destinations
must be new `.html`/`.pdf` paths inside that workspace; existing files,
directories and symlinks are rejected. Use a new versioned pair for retries.
Both subprocesses use `--no-clobber` and inherit the validated workspace's open
directory descriptor. A Python 3 standard-library helper walks output directories
relative to that descriptor with `O_DIRECTORY | O_NOFOLLOW`, creates temporary
files exclusively, and publishes HTML/PDF with a descriptor-relative atomic
hard link that refuses an existing destination. After the workspace descriptor
opens, replacing an ancestor with a symlink cannot redirect these writes.
Ancestors above the workspace remain trusted during the initial path checks
and descriptor open. Symlinks below the workspace root are
rejected, including links to other directories inside it; root aliases work.
Renderer scratch HTML uses a private OS temporary directory, with relative
resources still resolved from the input HTML's directory.
PDF index updates also use the workspace descriptor and the existing manifest
lock convention. A symlinked index directory or an external `CAREER_OPS_PDF_INDEX`
is refused. `generate-cv` then fails with the PDF-index error, which appears in the
child's stderr, and does not write the delivery marker. The generated PDF stays in place.
The protected writer waits for existing locks and never reclaims a stale lock.

`generate-cv` and standalone `--no-clobber` require `python3` on PATH and POSIX
descriptor-relative filesystem APIs (Linux/macOS; WSL on Windows). They stop if
these are unavailable, without falling back to pathname writes. The default
PDF workflow keeps its existing runtime requirements and overwrite policy.
The command resolves the payload's page format/country once for the PDF sheet
to match the HTML body; do not add separate format flags. It exposes no
fact-check skip or reordering override. Existing title/structure warnings,
section and experience order checks, locked sections and fact checking retain
their policies. The fact check's existing language coverage is unchanged.
Its mandatory `--require-cv-source` makes the actual fact gate require a
readable, non-empty `cv.md`; that requirement and claim extraction use one
read rather than trusting only the earlier preflight. The flag conflicts with
`--skip-fact-check` and is supported only for single-file PDF generation.

If a fact gate fails, return to the source-backed inputs and prepare again.
Never add Profile text or its evidence metadata as a new primary source to
force a pass. A retained HTML draft after a failure is not a successful PDF.
If the renderer reports `Manifest update failed`, surface the warning and keep
the generated files, but do not mark the tracker PDF ready. Resolve the underlying
index/lock/path problem without bypassing workspace protections, repair the index
entry to point to the newly generated HTML/PDF, and verify that the dashboard
linkage resolves to the new CV. Once registration succeeds, continue with Steps
22/23 and the normal post-generation flow. That `Manifest update failed` warning
applies to plain runs only: a protected `generate-cv` run reports the failure and
stops instead.

Optional passes must preserve this preparation boundary:

- **Hiring-manager audit:** before final generation, verify the bundle and
  build an audit preview from a temporary JSON copy of `prepared.payload` using
  the resolved template. Run Step 19's fact gate on that preview before the
  audit, and supply that JSON explicitly as the tailored artifact. Any accepted
  edit returns to the original payload/selection and preparation. The final
  PDF still comes from `generate-cv`, which verifies and builds fresh HTML;
  the preview, including any edited copy, is never its input.
- **ATS copy:** apply Step 21a's payload transform to a separate original-base
  copy, then create matching selection anchors and prepare a separate bundle.
  Keep the user's selected fact IDs/order. For HTML-only output, verify that
  bundle immediately before building its `prepared.payload` with the ATS
  template, then run the fact gate as in Step 21a. If a PDF is requested, use
  `generate-cv` with the ATS template and new paths, without `--report`, to
  preserve the styled pair's report linkage. Keep an `ats` token in both new
  file names (`{cv-stem}-ats.html`, `{cv-stem}.ats.pdf`): without `--report`
  the CLI infers a report number from a `-NNN-` run in the names, and only an
  `ats` name is exempt, so any other name would replace the styled CV's index
  row. Never patch either HTML file or reuse the styled bundle's mapping for a
  transformed payload.

Without this opt-in request, use the normal pipeline above; its default
generation behavior and source files are unchanged.

## ATS Rules (clean parsing)

- Single-column layout (no sidebars, no parallel columns)
- Standard headers: "Professional Summary", "Work Experience", "Education", "Skills", "Certifications", "Projects"
- Optional sections (Professional Summary, Core Competencies, Work Experience, Projects, Education, Certifications, Awards & Honors, Skills) are dropped entirely — header included — when their array is empty or absent, or for Professional Summary when its text is empty or whitespace-only
- No text in images/SVGs
- No critical info in PDF headers/footers (ATS ignores them)
- UTF-8, selectable text (not rasterized)
- No nested tables
- Distributed JD keywords: Summary (top 5), first bullet of each role, Skills section
- No hidden text, keyword stuffing, or white-font tricks. Optimize for parseability plus human review.

The bullets above are the rules. `templates/ats-rules.yml` is the same rules as data — it carries the severity of each and, for each, the **"must not flag"** contract: what a check for that rule must stay quiet about. Read it before changing a rule or reading a lint finding; a rule cannot be added, removed, or silenced without that file changing, and each entry quotes the bullet above that it enforces, so the two cannot drift apart.

**Optional template lint:** `node cv-templates.mjs lint cv [template-name]` checks a CV or cover-letter template against those rules and prints findings as JSON. Advisory, never a blocker: it exits 0 whatever it finds, and it never gates a render. Three rules are implemented today — nested tables, hidden text, and the standard-header enumeration. The rest are in the YAML with no detector, reported under `skipped` with the reason, and they are open items rather than passes.

**What the lint cannot catch** (also in the YAML, under `cannot_catch`): it reads a template's HTML, so nothing about the *rendered text layer* is in scope. Two measured classes sit entirely outside it, and both satisfy every bullet above — CSS `::before` generated content combined with `position:absolute` (the marker glyph never enters the text stream), and `letter-spacing` / `font-variant: small-caps` fragmenting a heading into separate glyph runs (`PROFESSIONAL SUMMARY` extracts as `P R O F E S S I O N A L S U M M A RY`). Catching those needs a rendered PDF and a text extractor; this project extracts with `pdftotext -layout`. A clean lint is not an ATS pass.

**Optional parseability check:** after generating the HTML you can score it for ATS-friendliness with `node verify-ats.mjs {html-path}` (see `modes/ats.md`; `{html-path}` is the file Step 18 wrote, which for an application bundle is `cv/tailored/vNNN/cv.html`). This is deterministic, read-only, and advisory — it reports a 0-100 score plus concrete issues but never blocks generation (unlike the `verify-cv-facts.mjs` fact gate in Step 18).

The `ats` mode also has an earlier, **payload**-level stage (`ats-payload.mjs`), which necessarily runs before the HTML exists and so before the step above. It is **not** a step of this pipeline — whether `pdf` should emit an ATS variant in the same pass is still open in #3202 — but if a user asks for the `ats` mode, read `modes/ats.md` for both stages rather than only the score.

## Recruiter Review Gates

- The summary should answer: "What role is this person targeting, and why this one?"
- The first screen should show 1-2 proof points that map to the JD's highest-risk requirements.
- Bullets should emphasize outcomes, systems, users, or business effects rather than task history.
- Logistics such as location, work authorization, salary, and availability belong in the CV only when appropriate for the market and profile; otherwise handle them in form answers or recruiter scripts.

## PDF Design

- **Fonts**: ATS-safe system sans stack (`"Liberation Sans", 'Helvetica Neue', Arial, 'DejaVu Sans', sans-serif`) to ensure clean PDF text extraction without artificial word spacing; overridable via `config/profile.yml` `style:`
- **Header**: name in 28px bold + gradient line `linear-gradient(to right, hsl(187,74%,32%), hsl(270,70%,45%))` 2px + contact row
- **Section headers**: 12px, uppercase, letter-spacing 0.06em, color cyan primary (`hsl(187, 74%, 32%)`)
- **Body**: 11px, line-height 1.5
- **Company names**: accent purple color `hsl(270,70%,45%)`
- **Margins**: 0.6in
- **Background**: pure white

## Section order (optimized "6-second recruiter scan")

1. Header (large name, gradient, contact, portfolio link)
2. Professional Summary (3-4 lines, keyword-dense)
3. Core Competencies (6-8 keyword phrases in flex-grid)
4. Work Experience (reverse chronological)
5. Projects (top 3-4 most relevant)
6. Education & Certifications
7. Skills (languages + technical)

## Keyword injection strategy (ethical, truth-based)

Examples of legitimate reformulation:
- JD says "RAG pipelines" and CV says "LLM workflows with retrieval" → change to "RAG pipeline design and LLM orchestration workflows"
- JD says "reusable UI components" and CV says "reusable React components" → change to "reusable UI components with React"

**NEVER add skills that the candidate does not have. Only reword real experience using the exact JD vocabulary — a swapped or mapped term must mean the same thing and be backed by the same role, never broadening the candidate's actual scope.**

## Template HTML

**Before generating: read `modes/_custom.md` (if it exists) and apply its formatting/content house rules to every CV in this session — including every item of a batch.** Rules recorded there (date formats, section-order preferences, content to always/never include) are persistent user instructions, not suggestions; in an interactive session, if the user corrects the same thing twice in conversation, propose it through the `retro` mode (`modes/retro.md`), which writes to `modes/_custom.md` only the rules the user accepts. A batch or delegated worker never writes `modes/_custom.md`, `modes/_profile.md`, or `config/profile.yml`. It reports the preference to its parent instead.

### Selecting the template

Resolve which template to fill with the shared resolver (do not hardcode `cv-template.html`):

- If the user named a template this turn (e.g. "use the *modern* template"), run:
  `node cv-templates.mjs resolve cv "<name>"`
- Otherwise run: `node cv-templates.mjs resolve cv`
  (this returns the `cv.template` default from `config/profile.yml`, or the base `cv-template.html` when unset).

The command prints the absolute path of the template to fill; a non-zero exit means the named template is missing or invalid — surface that message to the user instead of silently falling back.

To show the user their options (e.g. "what CV templates do I have?"), run `node cv-templates.mjs list cv` and present each `displayName`.

`build-cv-html.mjs` fills that resolved template from the JSON payload you build — it owns every tag, CSS class, and the HTML escaping, so you **never emit full HTML markup** and do **not** escape `&`/`<`/`>`/quotes yourself. Pass the resolved path as the third argument (`node build-cv-html.mjs <input.json> <output.html> <template.html>`); omit it to fall back to the base `cv-template.html`. This is the HTML twin of `build-cv-latex.mjs` (see `modes/latex.md`) and cuts the PDF step's output tokens from full markup down to the compact payload below (#557).

### JSON Input Schema

Write a JSON file with this structure, then run `node build-cv-html.mjs <input.json> <output.html> [template.html]` (the optional third argument is the template path from **Selecting the template**; omit it for the base `cv-template.html`).

```json
{
  "lang": "en",
  "page_format": "letter",
  "candidate": {
    "name": "Jane Smith",
    "title": "Senior Backend Engineer",
    "phone": "+1 415 555 0100",
    "email": "jane@example.com",
    "linkedin": { "url": "https://linkedin.com/in/janesmith", "display": "linkedin.com/in/janesmith" },
    "github": { "url": "https://github.com/janesmith", "display": "github.com/janesmith" },
    "portfolio": { "url": "https://janesmith.dev", "display": "janesmith.dev" },
    "location": "San Francisco, CA",
    "photo": "",
    "photo_style": "rounded"
  },
  "sections": {
    "summary": "Professional Summary",
    "competencies": "Core Competencies",
    "experience": "Work Experience",
    "projects": "Projects",
    "education": "Education",
    "certifications": "Certifications",
    "awards": "Awards & Honors",
    "skills": "Skills"
  },
  "summary": "Personalized summary with JD keywords injected (honest vs cv.md).",
  "competencies": ["RAG Pipelines", "LLMOps", "Kubernetes & Docker"],
  "experience": [
    {
      "company": "Company Name",
      "role": "Job Title",
      "location": "Remote",
      "context": "Early-stage startup, ~40 people; acquired by BigCo in 2023.",
      "dates": "June 2022 - Present",
      "bullets": ["Achievement bullet with JD keywords injected", "Another quantified-impact bullet"]
    }
  ],
  "projects": [
    { "name": "Project Name", "url": "https://github.com/...", "badge": "Open Source", "tech": "Python, FastAPI", "description": "What it does." }
  ],
  "education": [
    { "title": "B.S. Computer Science", "org": "University Name", "location": "City, ST", "year": "2022", "description": "Optional line." }
  ],
  "certifications": [
    { "title": "Certified Kubernetes Administrator", "org": "CNCF", "year": "2024" }
  ],
  "awards": [
    { "title": "Gold Medal, International Olympiad in Informatics", "org": "IOI", "year": "2021" }
  ],
  "skills": [
    { "category": "Languages", "items": "Python, JavaScript, C++" },
    { "category": "Frameworks", "items": ["FastAPI", "React", "PyTorch"] }
  ]
}
```

### Field reference

| Field | Type | Notes |
|-------|------|-------|
| `lang` | string | CV language code (`en`, `es`, `zh-CN`, `ja`, `ar`). Drives language-specific CSS: `zh-CN` enables Simplified Chinese fonts and strict CJK line breaking; `ja` enables a Japanese CJK font fallback; `ar` enables RTL + Arabic fonts. Defaults to `en`. |
| `page_format` | string | `letter` → `8.5in` page width, `a4` → `210mm`. Omit it and both the body width and the sheet fall back to `config/profile.yml` `page_format`, then to `letter`. Set it and you should pass the SAME value to `generate-pdf.mjs --format=<value>`, so the body and the sheet match. |
| `country` | string | Optional. The employer's ISO 3166-1 alpha-2 code (e.g. `DE`). Read only when the effective `page_format` is `auto`; otherwise ignored. |
| `candidate.name` | string | From `profile.yml`. |
| `candidate.title` | string | Optional professional headline shown directly under the name (e.g. "Senior Backend Engineer"). Read it from `candidate.title` in `config/profile.yml`. An ATS reads this first to place the candidate; a CV with no title forces the reader to infer the role. Omit or leave empty → no title element, byte-identical to before. Tailor it to the JD's own title wording when the candidate's real level supports it (never inflate). Keep it to about 60 characters or fewer: a job title plus two or three keywords, not a sentence. Some application portals reject longer values, and `generate-pdf.mjs` prints a non-blocking warning above 64. Keep the output PDF filename similarly short (64 characters or fewer). |
| `candidate.phone` | string | Optional — **omit or leave empty** to drop the `tel:` link and its separator (no empty cell). |
| `candidate.email` | string | From `profile.yml`. |
| `candidate.linkedin` | `{url, display}` | Optional — omit to drop the item and its separator. |
| `candidate.github` | `{url, display}` | Optional — omit to drop the item and its separator. |
| `candidate.portfolio` | `{url, display}` | Optional — omit to drop the item and its separator. |
| `candidate.location` | string | From `profile.yml`. |
| `candidate.photo` | string | Opt-in profile photo (#264): a local path or `data:` URL. Empty/absent emits **no `<img>`**, rendering pixel-for-pixel identical to the photoless layout (US/UK/many-market ATS penalize photos; opt in for DACH/European markets). |
| `candidate.photo_style` | string | Optional photo framing: `rounded` (default), `circle`, or `square`. Read it from `candidate.photo_style` in `config/profile.yml`; invalid values fail before HTML is written. |
| `sections` | object | Optional localized section titles; any omitted key falls back to the English default shown above. |
| `summary` | string | Personalized summary with keywords. Supports `**…**` emphasis (see **Markdown bold** below). |
| `competencies` | string[] | 6-8 keyword phrases → competency tags. |
| `experience[]` | object | `company`, `role`, `location` (optional), `context` (optional), `dates`, `bullets` (reordered, keyword-injected; `**…**` emphasis supported). `context` is an un-bulleted italic line rendered directly under the role, for one line of background about the company (stage, size, an acquisition), not an achievement. Use only facts already in `cv.md`: when it states none for that role, omit `context` rather than write one. Keep it short; keep achievements in `bullets`. Optional section — omit the key or pass `[]` and the whole block is dropped, header included. Only for candidates with no professional history to list (students, new graduates, career changers); never drop it to hide a gap. |
| `projects[]` | object | `name`, `url` (optional project/repo link), `badge` (optional), `tech` (optional), `description` (a `bullets` array is also accepted and joined into the description line). |
| `education[]` | object | `title` (degree), `org` (institution), `location` (optional, city/state), `year`, `description` (optional). |
| `certifications[]` | object | `title`, `org`, `year`, `url` (optional credential or verification link; the title becomes a link, as with `projects[]`). |
| `awards[]` | object | `title` (award name), `org` (issuing body, optional), `year` (optional), `url` (optional award page link; the title becomes a link). Optional section — omit the key or pass `[]` and the whole block is dropped, header included. Use it for competitive or academic distinctions (olympiad medals, hackathon wins, dean's list) that carry more signal than a thin experience section. |
| `skills[]` | object | `items` (**required**): a non-blank comma-separated string, or a non-empty array of non-blank strings — every element must be text, since the builder joins the whole array. `category` (optional): omitted, the line renders without its prefix. |
| `consent` | string | Opt-in GDPR/RODO consent footer text. Empty/absent emits **no visible footer** (the `.cv-consent:empty { display: none }` CSS rule hides the empty div and its border-top), so existing CVs are unchanged. Mirrors the `{{PHOTO}}` opt-in slot pattern (#264). |

`build-cv-html.mjs` errors out (non-zero exit) if any template placeholder is left unresolved, so a malformed payload fails loudly instead of shipping a broken CV. Run `node build-cv-html.mjs --test` for a self-test render.

**The key names above are enforced, not suggestions (#3523).** Every list section (`experience`, `projects`, `education`, `certifications`, `awards`, `skills`) is rendered from exactly the keys listed in this table. The payload root must be an object. Before rendering, `build-cv-html.mjs` validates each entry:

- **Missing or blank required field → hard error, non-zero exit, no HTML written.** Required: `company` + `role` for experience, `name` for projects, `title` for education, certifications and awards, `items` for skills (a non-blank string or a non-empty array of them; `category` stays optional).
- **A key no builder reads → warning on stderr and in the report's `warnings[]`;** the build proceeds and the key is ignored.
- **A top-level section name the builder does not read → warning**, naming the nearest known key. A payload with `educations` instead of `education` used to validate clean and drop the section silently; it now says so.
- **A populated section the chosen template has no slot for → warning**, naming the template. Of the shipped templates only `cv-template.html` renders `interests`, and the ATS and `zh-minimal` templates have no `consent` footer; pick a template that has the section, or leave it out.

Do **not** substitute the LaTeX builder's vocabulary — `institution`/`degree`/`dates`/`coursework` is the `modes/latex.md` education schema, **not** this one — nor `employer` for a company or `name` for a certification. Such an entry used to render as an empty block while the report still said `"valid": true`, and CVs went out with no education section at all. It is now rejected by name. When in doubt, check `counts.educationEntries` (and its siblings) in the JSON report: a zero there means the section is empty in the PDF.

### Markdown bold

Wrap a span in `**…**` to emphasise it — typically the quantified result a recruiter should catch in the six-second scan:

```json
"bullets": ["Cut p99 latency from 840 ms to **120 ms** across 14 services"]
```

`generate-pdf.mjs` converts it to `<strong>` during ATS normalization (#1728), and the template styles it in both the summary and job bullets. On the HTML path the conversion walks every text node, so **any** field can carry `**…**`.

**The LaTeX twin is narrower — check `modes/latex.md` before reusing a payload across both.** `build-cv-latex.mjs` renders `**…**` as `\textbf{…}` (#3351) only in what it emits inside a `\resumeItem`: `experience[].bullets`, `projects[].bullets`, and the `education[].coursework` line. It has no `summary` field at all, and `projects[].name`, `awards[].title` and the `skills[]` fields print `**` literally. Bullets emphasise the same way in both formats; nothing else is guaranteed to.

**The escaping runs first, and that order is the safety property.** `build-cv-html.mjs` owns the HTML escaping, and only the `**` markers it left untouched are reinterpreted afterwards — a literal `<script>` typed into a bullet stays escaped inside the bold span. Only `**`-delimited spans are affected; single asterisks and unmatched markers stay literal.

**A bold span cannot contain a `*`.** `**tripled *3x* throughput**` matches nothing and ships the asterisks literally — no error, no warning. Rewrite it as `**tripled 3x throughput**` rather than nesting emphasis.

Emphasis is not a substitute for evidence — bold reorders attention, it does not add claims. The no-fabrication rule applies to bolded text exactly as it does to the rest of the bullet, and bolding every other phrase emphasises nothing.

### Profile photo (opt-in, market-specific)

The `{{PHOTO}}` slot is **off by default** and intentionally market-specific:

- **DACH / much of continental Europe** (Germany, Austria, Switzerland): a professional photo is standard and often expected. Opt in by setting `candidate.photo` in `config/profile.yml` (a local file path or a `data:` URL).
- **US / UK / Canada / Australia and many ATS-first markets**: photos are discouraged and can trip bias-avoidance filters. Leave `candidate.photo` empty — the `{{PHOTO}}` line is dropped entirely, no `<img>` is emitted, and the CV renders **pixel-for-pixel identical** to today's photoless layout.

When set, the photo floats into the top corner (mirrored for RTL/Arabic) and the header/summary text wraps beside it; `.cv-photo` in `cv-template.html` controls its size and framing.

Local photo paths may be absolute or relative to the data root, where the user-layer files live: the career-ops project root, unless `CAREER_OPS_ROOT`, `CAREER_OPS_DATA_DIR` or a `.career-ops-data` marker moves them. A relative path not found there is also tried against the checkout. The builder reads a local path only when the payload's `candidate.photo` equals the value in `config/profile.yml`; any other local path is refused, because the payload is written from an untrusted posting. `data:` and `http(s)` values are unaffected.
The builder validates PNG, JPEG, WebP, and GIF inputs and inlines them as data
URLs so the saved HTML remains portable. To inspect the result before PDF
generation, run:

```bash
node build-cv-html.mjs --preview /tmp/cv-{candidate}[-{report}]-{company}.json {template}
```

The preview is written to `output/cv-preview.html`. A missing, unreadable, empty,
or unsupported photo fails with an actionable error before any output is written.

To read a built CV as prose without a browser (headless runs, or diffing against `cv.md`), render the same payload to markdown. It is zero-token, re-runs no tailoring, and uses the same resolved section titles and entry filtering as the HTML:

```bash
node build-cv-html.mjs /tmp/cv-{candidate}[-{report}]-{company}.json --markdown {output.md} {template}
```

Pass the same `{template}` the HTML build used (omit it for the default template) so the markdown follows that template's section order.

## Canva CV Generation (optional)

If `config/profile.yml` has `cv.canva_resume_design_id` set, offer the user a choice before generating:
- **"HTML/PDF (fast, ATS-optimized)"** — existing flow above
- **"Canva CV (visual, design-preserving)"** — new flow below

If the user has no `cv.canva_resume_design_id`, skip this prompt and use the HTML/PDF flow.

### Canva workflow

#### Step 1 — Duplicate the base design

a. `export-design` the base design (using `cv.canva_resume_design_id`) as PDF → get download URL
b. `import-design-from-url` using that download URL → creates a new editable design (the duplicate)
c. Note the new `design_id` for the duplicate

#### Step 2 — Read the design structure

a. `get-design-content` on the new design → returns all text elements (richtexts) with their content
b. Map text elements to CV sections by content matching:
   - Look for the candidate's name → header section
   - Look for "Summary" or "Professional Summary" → summary section
   - Look for company names from cv.md → experience sections
   - Look for degree/school names → education section
   - Look for skill keywords → skills section
c. If mapping fails, show the user what was found and ask for guidance

#### Step 3 — Generate tailored content

Same content generation as the HTML flow (Steps 1-11 above):
- Rewrite Professional Summary with JD keywords + exit narrative
- Reorder experience bullets by JD relevance
- Select top competencies from JD requirements
- Inject keywords naturally (NEVER invent)

**IMPORTANT — Character budget rule:** Each replacement text MUST be approximately the same length as the original text it replaces (within ±15% character count). If tailored content is longer, condense it. The Canva design has fixed-size text boxes — longer text causes overlapping with adjacent elements. Count the characters in each original element from Step 2 and enforce this budget when generating replacements.

#### Step 4 — Apply edits

a. `start-editing-transaction` on the duplicate design
b. `perform-editing-operations` with `find_and_replace_text` for each section:
   - Replace summary text with tailored summary
   - Replace each experience bullet with reordered/rewritten bullets
   - Replace competency/skills text with JD-matched terms
   - Replace project descriptions with top relevant projects
c. **Reflow layout after text replacement:**
   After applying all text replacements, the text boxes auto-resize but neighboring elements stay in place. This causes uneven spacing between work experience sections. Fix this:
   1. Read the updated element positions and dimensions from the `perform-editing-operations` response
   2. For each work experience section (top to bottom), calculate where the bullets text box ends: `end_y = top + height`
   3. The next section's header should start at `end_y + consistent_gap` (use the original gap from the template, typically ~30px)
   4. Use `position_element` to move the next section's date, company name, role title, and bullets elements to maintain even spacing
   5. Repeat for all work experience sections
d. **Verify layout before commit:**
   - `get-design-thumbnail` with the transaction_id and page_index=1
   - Visually inspect the thumbnail for: text overlapping, uneven spacing, text cut off, text too small
   - If issues remain, adjust with `position_element`, `resize_element`, or `format_text`
   - Repeat until layout is clean
e. Show the user the final preview and ask for approval
f. `commit-editing-transaction` to save (ONLY after user approval)

#### Step 5 — Export and download PDF

Build `{cv-stem}` with the naming standard in Step 18 (`buildOutputName()` in `lib/output-names.mjs`, or the legacy `cv-{candidate}-{company}-{YYYY-MM-DD}` stem when it throws). The Canva branch does not run Step 18.

a. `export-design` the duplicate as PDF (format: a4 or letter based on JD location)
b. **IMMEDIATELY** download the PDF using Bash:
   ```bash
   curl -sL -o "output/{cv-stem}-canva.pdf" "{download_url}"
   ```
   The export URL is a pre-signed S3 link that expires in ~2 hours. Download it right away.
c. Verify the download:
   ```bash
   file output/{cv-stem}-canva.pdf
   ```
   Must show "PDF document". If it shows XML or HTML, the URL expired — re-export and retry.
d. Report: PDF path, file size, Canva design URL (for manual tweaking)

#### Error handling

- If `import-design-from-url` fails → fall back to HTML/PDF pipeline with message
- If text elements can't be mapped → warn user, show what was found, ask for manual mapping
- If `find_and_replace_text` finds no matches → try broader substring matching
- Always provide the Canva design URL so the user can edit manually if auto-edit fails

## Cover Letter Sub-flow

After generating the CV PDF, offer to generate a cover letter:

```text
CV PDF generated: output/{path}

Want a cover letter for this role too?
- Say "yes" or "cover letter" to generate one now
- Or run `/career-ops cover {slug}` later
```

Apply `voice-dna.md` (if present) to the cover letter — full guardrail, conversational voice included (Tier 1 + Tier 2). The CV PDF itself stays Tier 1 only (formal ATS register). See `_writing.md` → Voice DNA.

If the user says yes, run the full cover letter flow from `modes/cover.md` in slug mode:
1. Load the existing `## Cover Letter Draft` from the evaluation report as a starting point
2. Run company research (Step 3 of cover.md)
3. Present keyword list for confirmation (Step 4)
4. Surface any gaps (Step 5)
5. Ask the four prompts: why / problems / approach / tone (Step 6)
6. Draft in chat, wait for approval (Steps 7-8)
7. Generate cover letter PDF via `node generate-cover-letter.mjs` (Step 9)
8. Report both PDF paths

Do not auto-generate the cover letter PDF without going through the interactive steps above.

## Post-generation

If the job is already in the tracker, flip its PDF cell from ❌ to ✅ with `node mark-pdf-ready.mjs {report number}` (the same report number passed to `--report` above). Do not edit `data/applications.md` by hand.
