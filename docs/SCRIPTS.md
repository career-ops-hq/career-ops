# Scripts Reference

All scripts live in the project root as `.mjs` modules. Most are exposed via
`npm run <name>`; agent-invoked utilities (bottom section) run via
`node <script>` directly.

## Quick Reference

| Command | Script | Purpose |
|---------|--------|---------|
| `npm run doctor` | `doctor.mjs` | Validate setup prerequisites |
| `npm run verify` | `verify-pipeline.mjs` | Check pipeline data integrity |
| `npm run normalize` | `normalize-statuses.mjs` | Fix non-canonical statuses |
| `npm run dedup` | `dedup-tracker.mjs` | Remove duplicate tracker entries |
| `npm run fix-report-links` | `fix-report-links.mjs` | Rewrite tracker Report cells whose link points at a missing file to `—` |
| `npm run merge` | `merge-tracker.mjs` | Merge batch TSVs into applications.md |
| `npm run pdf` | `generate-pdf.mjs` | Convert HTML to ATS-optimized PDF |
| `npm run pdf:verify` | `verify-pdf.mjs` | Check a PDF on disk the way `pdf` checks each render when Poppler is installed: structure, encryption, embedded Unicode fonts, selectable text |
| `npm run jd:similarity` | `jd-similarity.mjs` | Compare a new JD with a previous JD/CV and recommend reuse, edits, or regeneration |
| `npm run img-to-pdf` | `img-to-pdf.mjs` | Convert a single screenshot/image into a single-page PDF |
| `node build-cv-latex.mjs` | `build-cv-latex.mjs` | Build .tex from structured JSON payload |
| `node backfill-shifts.mjs` | `backfill-shifts.mjs` | Add the shift, hours, weekend work and employment type a saved JD states to existing reports (dry run by default) |
| `npm run sync-check` | `cv-sync-check.mjs` | Validate CV/profile consistency. Use `npm run sync-check -- --review-brief-comp` to review an existing triage brief alongside the configured compensation policy. |
| `npm run cv:verify-facts` | `verify-cv-facts.mjs` | Check a generated CV against `cv.md` and `article-digest.md` (read-only) |
| `npm run cv:verify-ats` | `verify-ats.mjs` | Score a generated CV HTML for ATS parseability, 0–100 (read-only) |
| `npm run cv:verify-all` | `verify-all.mjs` | Every pre-send check on one file: facts, ATS (HTML), voice, and with `--links` dead links and unpinned repos (read-only) |
| `npm run test:cv-visual` | `playwright.cv.config.mjs` | Visual regression suite for CV templates; canonical run is the Linux container in [CV_VISUAL_TESTING.md](CV_VISUAL_TESTING.md) |
| `npm run patterns` | `analyze-patterns.mjs` | Analyze tracker outcomes and report patterns |
| `npm run keyword-match` | `keyword-match.mjs` | Report which keywords from a report the CV actually covers (read-only; never edits the CV) |
| `npm run calibrate` | `calibrate.mjs` | Compare your evaluation scores with recorded outcomes (read-only) |
| `npm run career-profile` | `career-profile.mjs` | Import CV facts into `data/career-profile.yml` (preview by default; `--review` to save) |
| `npm run upskill` | `upskill.mjs` | Aggregate skill-gap map from tracked reports (or `--url-text <url\|file>` for a single-JD targeted gap analysis) |
| `npm run add` | `add-entry.mjs` | Dedup + insert a `/career-ops add` entry into cv.md / article-digest.md |
| `node clean-markers.mjs` | `clean-markers.mjs` | Audit or strip invisible Unicode from generated text files (see [CLEAN_MARKERS.md](CLEAN_MARKERS.md)) |
| `node backup.mjs --dest <dir>` | `backup.mjs` | Copy your User Layer (the updater's `USER_PATHS`) to a folder you choose, or a cloud drive with `--provider` (never deletes at the destination; the contact files `data/Connections.csv`, `data/contacts.tsv`, `data/reply-candidates.json` and `output/contacts.vcf` (and any other `.vcf` file) only with `--include-contacts`, refused with `--provider` or a `--dest` inside a provider folder at its default location unless `--allow-synced-contacts` is also passed; a synced folder moved elsewhere is not detected, so keep contact exports out of any synced folder; `--include-claude-memory` also copies Claude Code's auto-memory for the checkout into `claude-memory/`, or from a folder you name with `--claude-memory-dir <dir>`) |
| `npm run update:check` | `update-system.mjs check` | Check for a newer published release |
| `npm run update` | `update-system.mjs apply --confirm` | Apply upstream update |
| `npm run rollback` | `update-system.mjs rollback` | Rollback last update |
| `npm run update:test` | `updater-migration-tests.mjs` | Developer check: source-level safety tests for the updater (not a job-search command) |
| `node update-system.mjs status` | `update-system.mjs status` | Print installed version + short SHA |
| `node update-system.mjs apply --include-web --confirm` | `update-system.mjs apply --include-web --confirm` | Apply the upstream update and replace `web/` with the same commit's, as one unit (opt-in) |
| `node update-system.mjs recover-web` | `update-system.mjs recover-web` | Restore the `web/` an interrupted `--include-web` update left |
| `npm run liveness` | `check-liveness.mjs` | Test if job URLs are still active. A verdict says whether the posting is still listed, never whether an application to it is alive: the `Results:` line is followed by a scope line that says candidacy was not evaluated (#9028) |
| `node check-liveness.mjs --tracker [--status=Evaluated,Applied]` | `check-liveness.mjs` | Check the postings of open tracker rows (`Evaluated` and `Applied` by default). Each row's posting is its URL cell or its report's `**URL:**`. Rows with neither are listed by number. Each verdict shows the row's status as `(tracker: Applied)`: the status copied from the tracker, not a verdict on that application |
| `node check-liveness.mjs --tracker --discard-expired [--apply]` | `check-liveness.mjs` | Check the postings of Evaluated and Applied tracker rows, then move Evaluated rows whose posting is `expired` to Discarded with the note `posting closed YYYY-MM-DD`. Without `--apply` it is a dry run. Uncertain verdicts and Applied rows stay as they are |
| `npm run extract` | `browser-extract.mjs` | Headless read-only page extractor (opt-in `scan.extractor: cli`) — compact JSON for scan/JD; a posting whose ATS is in `JD_TEXT_API_ATS` (`liveness-api.mjs`) is first read without a browser, falling back to the page when that read is inconclusive, and an empty jd extraction exits 1 with `code: empty_text` (LinkedIn's sign-in wall in place of a LinkedIn posting: `code: sign_in_required`) |
| `node fetch-jd.mjs <url>` | `fetch-jd.mjs` | JD text on stdout, read without a browser (including canonical and short-link Workable postings with description, requirements and benefits), for a posting whose ATS is in `JD_TEXT_API_ATS` (`liveness-api.mjs`) — exit 1 with empty stdout for any other ATS and for an inconclusive read, so a caller falls back to its browser/WebFetch path |
| `npm run scan` | `scan.mjs` | Zero-token portal scanner |
| `npm run scan:full` | `scan-ats-full.mjs` | Reverse ATS discovery scanner |
| `npm run scan:hn` | `scan-hn.mjs` | Hacker News "Who is hiring?" scanner, filtered by `hn_hiring.keywords` |
| `npm run scan:interamt` | `scan-interamt.mjs` | Interamt.de scanner via Playwright (the board has no HTTP API). `--dry-run` writes nothing to the pipeline or scan history |
| `npm run scan:dayforce` | `scan-dayforce.mjs` | Dayforce (Ceridian) scanner via Playwright. `--dry-run` writes nothing to the pipeline or scan history; `--tenant NAME` scans one board |
| `npm run scan:topdev` | `scan-topdev.mjs` | TopDev (Vietnam) scanner via Playwright (the listing is hydrated in the browser). `--dry-run` writes nothing to the pipeline or scan history; `--keyword TEXT` scans one keyword |
| `node web/scripts/scheduled-jobs-runner.mjs` | `web/scripts/scheduled-jobs-runner.mjs` | Run one due local scheduled scan (normally invoked by the OS scheduler: Task Scheduler, launchd or cron) |
| `node web/scripts/scheduled-jobs-task.mjs` | `web/scripts/scheduled-jobs-task.mjs` | What the Windows scan task runs: sets the path overrides passed as `--env KEY=VALUE`, then runs the scheduled-jobs runner with its errors appended to `--log` (written by `install-scan-schedule.ps1`) |
| `powershell.exe -NoProfile -ExecutionPolicy Bypass -File web/scripts/install-scan-schedule.ps1` | `web/scripts/install-scan-schedule.ps1` | Install the 15-minute Windows scheduled-jobs queue worker for the logged-in current user |
| `sh web/scripts/install-scan-schedule.sh` | `web/scripts/install-scan-schedule.sh` | Install the 15-minute scheduled-jobs queue worker on macOS (launchd) or Linux (cron) for the current user |
| `sh web/scripts/uninstall-scan-schedule.sh` | `web/scripts/uninstall-scan-schedule.sh` | Remove the macOS launchd agent or Linux cron line for the scheduled-jobs queue worker |
| `node web/scripts/web-service.mjs install` | `web/scripts/web-service.mjs` | Install the web dashboard as a login service for the current user (macOS launchd, Linux `systemd --user`, Windows Task Scheduler). It installs dependencies and builds only when the lockfile, Node version or checkout changed. `--dry-run` prints the definition and changes nothing |
| `node web/scripts/web-service.mjs uninstall` | `web/scripts/web-service.mjs` | Stop and remove the web dashboard service (keeps the log). `restart` rebuilds first when the code changed, and `status` shows the service's state |
| `npm run company:funded` | `company-funded.mjs` | Review-first discovery of recently funded companies |
| `npm run harvest:buildlist` | `harvest-buildlist.mjs` | Resolve BuildList's company roster to scannable ATS boards |
| `npm run validate:portals` | `validate-portals.mjs` | Validate portals.yml shape before scanning |
| `npm run tracker` | `tracker.mjs` | SQLite derived index over applications.md — sync/query/history/export |
| `npm run find` | `find.mjs` | Resolve a report#/tracker#/company query to its full pipeline identity |
| `npm run attach-pdf -- 12 old-cv.pdf` | `attach-pdf.mjs` | Add a CV or cover letter made outside career-ops to its tracker row; `find` then lists the CV |
| `npm run ics-interview -- invite.ics` | `ics-interview.mjs` | Read an interview invite's `.ics` (first VEVENT: start/end/length, time zone, link, organizer) and print a row to paste into `data/active-interviews.md` (read-only) |
| `npm run plan-ics -- plan.json --out interview-prep/acme-analyst-plan.ics` | `plan-ics.mjs` | Write the `interview/plan` time blocks and the interview as one `.ics` to import into a calendar |
| `npm run panelist-roles -- invite.txt` | `panelist-roles.mjs` | Classify the panelists named in an interview invite (pasted text or `.ics`) by title into recruiter / hiring manager / privacy-compliance / technical / peer / executive, with a one-line prep focus per role (offline, read-only) |
| `npm run invite-match` | `invite-match.mjs` | Fuzzy-match a pasted interview-invite email against `data/applications.md`; invites also get a draft-only clarification email (`--no-clarification-draft` to omit). An invite that also says no to a call gets a warning (`refusedCall`) instead of the draft, and `--apply` then needs `--id` |
| `npm run application:init` | `application-artifacts.mjs` | Initialize one versioned application-scoped JD/CV/PDF artifact bundle |
| `npm run paste-reply` | `paste-reply.mjs` | Manual/no-Gmail input into the `reply-watch.mjs` classification pipeline |
| `npm run closing-soon` | `closing-soon.mjs` | List tracker rows whose Notes (or matching `jds/` capture) carry a closing date within N days, plus separate `overdue` and `unparsed` groups (read-only) |
| `npm run close-stale` | `close-stale.mjs` | Close long-silent `Applied` rows in bulk (dry run by default; `--confirm` writes through the locked tracker path, tags the note and logs each transition) |
| `npm run import-tracker -- export.csv` | `import-tracker.mjs` | Add the applications in a CSV export from another tracker (Teal, Huntr, Simplify, a spreadsheet) to the tracker (dry run by default; `--confirm` adds the rows through `merge-tracker.mjs`) |
| `npm run reeval-candidates` | `reeval-candidates.mjs` | List `Evaluated` tracker rows whose last evaluation predates the latest change to `cv.md`, `article-digest.md`, `config/profile.yml` or `modes/_profile.md` (read-only) |
| `npm run freshness` | `check-table-freshness.mjs` | Staleness validator for jurisdiction data tables (`as_of` / `next_effective` watchdog) |
| `npm run jd-archive` | `check-jd-archive.mjs` | Validate every `reports/*.md` has an archived JD (embedded section, numbered `jds/` capture, or a capture its tracker row links) — `missing-jd-archive` with no tracker to join, `jd-archive-review-due` for a live row |
| `npm run openai:tailor` | `openai-tailor.mjs` | Tailor a CV via any OpenAI-compatible endpoint (headless companion to `openai-eval.mjs`) |
| `npm run or` | `openrouter-runner.mjs` | Run scan/evaluate/pipeline/apply on OpenRouter free models — no Claude CLI required |
| `npm run reconcile` | `reconcile-pipeline.mjs` | Remove batch-evaluated offers from pipeline.md "Pendientes"; `--refilter` also drops pending offers the current filters reject |
| `npm run cover-letter` | `generate-cover-letter.mjs` | Render a cover-letter JSON payload to PDF |
| `npm run verify:portals` | `verify-portals.mjs` | Probe ATS endpoints to confirm portals.yml slugs resolve (network) |
| `node fix-slugs.mjs` | `fix-slugs.mjs` | Write `verify-portals.mjs`'s suggested ATS slug fixes back to portals.yml (dry run by default, `--fix` to write) |
| `node audit-portals.mjs` | `audit-portals.mjs` | Audit what each portals.yml board actually serves — provider, posting count, sample titles — not just whether it answers (network; `--baseline` diffs against an earlier `--json` run) |
| `npm run reposts` | `detect-reposts.mjs` | Flag re-listed (ghost) postings from scan history |
| `npm run filter-audit` | `filter-audit.mjs` | Show which `title_filter.positive` keywords never match, add nothing, or bring mostly low-scored offers, replayed over scan history (read-only) |
| `npm run interview-jd-terms` | `interview-jd-terms.mjs` | Suggest `content_filter.positive` terms that appear more in the JDs of postings that reached an interview than in applied-but-no-interview ones (read-only, advisory) |
| `node coverage-check.mjs <url> --company <name> --title <title>` | `coverage-check.mjs` | Explain why the scanners missed a posting you found by hand, and propose the `portals.yml` change that would have caught it (read-only, zero-network) |
| `node rank-pipeline.mjs` | `rank-pipeline.mjs` | Opt-in LLM relevance re-ranker — annotates pending pipeline rows with a score + reason (off by default) |
| `npm run gemini:eval` | `gemini-eval.mjs` | Evaluate a JD with Google Gemini (free-tier alternative) |
| `npm run ollama:eval` | `ollama-eval.mjs` | Evaluate a JD with a local Ollama model |
| `npm run openai:eval` | `openai-eval.mjs` | Evaluate a JD via any OpenAI-compatible endpoint |
| `npm run eval:golden` | `eval-golden.mjs` | Compare a candidate model's score block to the frozen golden set (`--replay` is offline) |
| `npm run star` | `match-star.mjs` | Match a behavioural question to your best STAR story (zero-LLM) |
| `npm run archive` | `archive-posting.mjs` | Save a live job posting as PDF before it disappears |
| `npm run prepare:application` | `prepare-application.mjs` | Print an ATS prefill summary (read-only, never POSTs) |
| `npm run build:dashboard` | `build-dashboard.mjs` | Build the Go TUI dashboard binary cross-platform |
| `npm run manifesto` | `manifesto.mjs` | Print the manifesto couplet and open the signing page in a browser |
| `node community-asks.mjs next` | `community-asks.mjs` | The one-time community asks (star, then manifesto): prints at most one line, never in CI or headless runs; `off` turns them off |
| `node upgrade-tests.mjs --pr-gate` | `upgrade-tests.mjs` | Upgrade an install seeded from the pinned baseline release to this commit and prove user data survived (CI gate; `--canary` proves the gate can fail) |
| `node linkedin-join.mjs` | `linkedin-join.mjs` | Warm-intro finder — join a LinkedIn `Connections.csv` export against tracker + `portals.yml` companies to answer "do I know anyone here?" (offline, zero-token, read-only; see [LINKEDIN_JOIN.md](LINKEDIN_JOIN.md)) |

---

## doctor

Validates that all prerequisites are in place: Node.js >= 22.19, dependencies installed, Playwright chromium, required files (`cv.md`, `config/profile.yml`, `modes/_profile.md`, `portals.yml`), fonts directory, and auto-creates `data/`, `output/`, `reports/` if missing.

```bash
npm run doctor
```

**Exit codes:** `0` all checks passed, `1` one or more checks failed (fix messages printed).

---

## verify

Health check for pipeline data integrity. Runs 19 checks over `data/applications.md` and the files around it, numbered as in `verify-pipeline.mjs`. Checks marked *warning* are reported but never fail the run; the rest are errors.

1. Statuses are canonical (a `templates/states.yml` id or alias), with no markdown bold and no date in the cell.
2. No two rows share a company+role pair (*warning*).
3. Every report link points to an existing file. A report that cannot be inspected (a permission or I/O error) is a *warning*, since it may exist.
4. Scores read as a number followed by `/5` (e.g. `4/5`, `4.25/5`), or one of the no-score values `N/A`, `DUP`, `—`, `-`.
5. Every row has a cell for each of the tracker's columns.
6. No pending TSVs in `batch/tracker-additions/` (*warning*).
7. No markdown bold in scores (*warning*).
8. Stale report-number reservations (`reports/NNN-RESERVED.md` files older than 4 hours, left by `reserve-report-num.mjs`) are deleted. This is the only check that writes; each removal is a *warning*.
9. No two `reports/*.md` files cover the same company+role, unless each carries its own distinct `**URL:**` (*warning*, #1425). Duplicate reports can be legitimate, e.g. a re-evaluation after a JD change.
10. Every report has a tracker row referencing it (*warning*, #1425).
11. Via channel consistency: an unknown employer (`?`) must name its agency in the Via column (a *warning* instead when the tracker has no Via column yet); a company written as a confidentiality placeholder and the same company+role reached through two channels are *warnings*.
12. No `#` value is used by more than one row.
13. Statuses in `applications.md` and `data/active-interviews.md` agree, via `tracker-sync-check.mjs` (drift is a *warning*; a sync check that cannot run is an error).
14. `data/follow-ups.md`, when present, has a table `stats.mjs` and `followup-cadence.mjs` can parse (an error when no row parses, a *warning* when only some rows would be skipped).
15. Every enabled `portals.yml` entry is claimed by a provider, checked offline. An entry that sets `scan_method` is handed off to the agent instead and is not flagged; an unclaimed or unnamed entry without one is a *warning*, an unknown `provider` is an error.
16. No invisible control characters in tracker cells.
17. Every report has an archived JD, via `check-jd-archive.mjs` (a missing archive is an error, review-due findings are *warnings*).
18. Report-numbered files in `output/` follow the filename standard, via `check-output-names.mjs` (*warning*).
19. Each row's URL cell names the same posting as the `**URL:**` header of the report it links, via `verify-tracker-url-match.mjs` (#6061). Only two distinct employer-controlled URLs are flagged; aggregator URLs, a one-sided `?language=` and a missing URL on either side are skipped.

```bash
npm run verify
```

**Exit codes:** `0` pipeline clean (zero errors), `1` errors found. Warnings (e.g. possible duplicates) do not cause a non-zero exit.

---

## normalize

Maps non-canonical statuses to the canonical states in `templates/states.yml` (`Evaluated`, `Applied`, `Responded`, `Assessment`, `Interview`, `Offer`, `Hired`, `Rejected`, `Discarded`, `SKIP`) and strips markdown bold from the status column (and from the score on any row whose status it changes). Aliases are read from `states.yml`, so `Enviada` becomes `Applied`, `CERRADA` becomes `Discarded`, `Mülakat` becomes `Interview`, etc. A few legacy forms are handled in the script itself: a known status loses its date however the date is written (`Applied 2026-03-02`, `Applied (2026-03-02)`, `2026-03-02 Applied`, `Aplicado 2026-03-02`), with any words after the date (`Applied 2026-03-02 via referral`) moved to the notes column, and `DUPLICADO` / `DUP`, `Repost #NNN` and an empty, `—` or `-` status become `Discarded`, with the DUPLICADO / DUP / Repost text moved to the notes column. Moved text goes first in the notes, as its own `; `-separated entry, so `set-status.mjs --note` and `--replace-note` still find the note beside it. A tracker with no notes column has nowhere to put the words after a date, so those rows are listed and left as they are. Anything else it cannot map is listed as unknown and left as it is.

```bash
npm run normalize             # apply changes
npm run normalize -- --dry-run  # preview without writing
```

Saves `applications.md` as `applications.md.pre-normalize.bak` before writing.

**Exit codes:** `0` always (changes or no changes), `1` on an unknown flag or when the tracker lock cannot be acquired.

---

## dedup

Removes duplicate entries from `applications.md` by grouping on normalized company name + fuzzy role match. Keeps the entry with the highest score. If a removed entry had a more advanced pipeline status, that status is promoted to the keeper.

```bash
npm run dedup             # apply changes
npm run dedup -- --dry-run  # preview without writing
```

A row with a cell too many (an extra `|`) stays out of a merge when that would drop text, when its Status may be another cell, or when it may have a job link that is read as part of the note. The run names it: remove the extra `|` and run it again.

Saves `applications.md` as `applications.md.pre-dedup.bak` before writing.

**Exit codes:** `0` always.

---

## fix-report-links

Repairs the rows `verify-pipeline.mjs` reports as `Report not found: ...` (Check 3). Rewrites **only** the Report cell of a row whose markdown link does not resolve to a regular file to `—`, the tracker's existing "no report" value. Every other cell, the row order, cell padding and the file's line endings (LF or CRLF) stay byte-for-byte as they were; nothing is re-sorted or re-formatted. "Broken" is decided by `findDeadReportLink()` in `tracker-utils.mjs` (the link is resolved from the tracker's directory, then from the data root; a directory is not a report), the same function `verify-pipeline.mjs` and `merge-tracker.mjs` use, so the tools always agree. The Report column is located by header name, so extra columns (`Via`, `URL`, `Location`) or aliased headers are fine; a tracker without a Report column is reported and left alone.

```bash
npm run fix-report-links             # apply changes
npm run fix-report-links -- --dry-run  # list the rows (#, company, role, dead link), write nothing
```

A Report cell that is anything other than exactly one link (two links, or a link plus text) is never rewritten; it is listed under "skipped, please check by hand", and so is a row with a cell too many when its Report cell may be another one. Cells that are `—`, `N/A` or empty are left alone. Saves `applications.md` as `applications.md.pre-fix-links.bak` before writing, and writes through the shared tracker lock. It does not guess why a report is missing and does not regenerate it. A second run changes nothing.

**Exit codes:** `0` always (changes or no changes), `1` on an unknown flag or when the tracker lock cannot be acquired.

---

## merge

Merges batch tracker additions (`batch/tracker-additions/*.tsv`) into `applications.md`. Handles 9-column TSV, 8-column TSV, and pipe-delimited markdown formats. Detects duplicates by report number, entry number, and company+role fuzzy match. Higher-scored re-evaluations update existing entries in place.

```bash
npm run merge                 # apply merge
npm run merge -- --dry-run    # preview without writing
npm run merge -- --verify     # merge then run verify-pipeline
node merge-tracker.mjs --backfill-urls            # explicitly add/backfill the optional URL column
node merge-tracker.mjs --backfill-urls --dry-run  # preview the schema migration and fills
```

Processed TSVs are moved to `batch/tracker-additions/merged/`. When that directory already holds the same file name for another report, the new one is archived as `<name>.2.tsv` (then `.3`, and so on), so neither is lost.

`--backfill-urls` is an explicit, idempotent migration for legacy trackers. If
the tracker has no `URL` header, it appends the column and empty cells first,
then fills URLs that can be resolved from linked report metadata in the same
atomic write. Unresolvable rows keep an empty URL cell. Normal merges do not
add the column or otherwise change a legacy tracker's schema.

**Exit codes:** `0` success, `1` verification errors (with `--verify`).

---

## validate:portals

Validates `portals.yml` before running the scanner. The validator is offline: it reads YAML, loads local provider IDs from `providers/*.mjs`, and checks common configuration mistakes without fetching any job boards.

It reports errors for invalid YAML shape, unknown explicit providers, malformed URLs, empty filter keywords, invalid local parser blocks, and `field_filters` / `filter_on` declarations that would not filter (an unknown key, a block with no keyword, a `filter_on` naming a field with no block). `tracked_companies` and `job_boards` entries are checked against the same schema, and their names share one namespace: a duplicate enabled name — within either list or across the two — is a warning (it may be intentional during a migration, but is worth reviewing).

```bash
npm run validate:portals
npm run validate:portals -- --file templates/portals.example.yml
node validate-portals.mjs --self-test
```

**Exit codes:** `0` no errors (warnings allowed), `1` one or more errors found.

---

## upgrade-tests

The dynamic upgrade regression harness (#2358). `update-system.mjs` has the
largest blast radius in the repo — it rewrites system files in place on someone
else's install — and this is the only test that exercises a *real* upgrade
against a seeded user install instead of asserting on the updater's source.

It is hermetic: a temporary `GIT_CONFIG_GLOBAL` rewrites the canonical GitHub
URL to a local bare mirror whose `main` ref is forced to the commit under test,
so no leg ever reaches the network. The old install runs its own `apply`, which
self-reexecs into the target updater — so the migration code being tested is the
one the PR ships, not the one already installed.

Two modes:

```bash
node upgrade-tests.mjs --pr-gate    # BASELINE_TAG -> this commit
node upgrade-tests.mjs --canary     # plant a user-file clobber; the harness MUST report it
```

`--pr-gate` starts from `BASELINE_TAG` in `upgrade-tests.mjs`, a pinned release
tag, so cutting a release does not change what an open PR tests. It seeds an
install from that era's fixture state and upgrades it to the commit under
review. The leg is red unless all of it holds: `apply` exits 0; a system file
that genuinely changed between the two revisions now carries the target's blob
(the non-vacuity oracle — VERSION is never used, since `apply` has no version
gate); every user file is byte-identical; every path the new manifest adds is
present; `data/applications.md` still parses with the expected row and status
counts; `data/salary-observations.tsv` still parses; and `doctor.mjs --json`
reports `onboardingNeeded: false`. It needs the release tags, which is why CI
checks out with `fetch-depth: 0`.

`--canary` exists because a gate never seen red proves nothing. It commits a
poisoned mirror — `cv.md` tracked and added to `SYSTEM_PATHS`, so the old
updater checks it out over the user's CV — and then requires the harness to
report that clobber. A canary that comes back green means the harness detected
the planted damage; a red canary means the gate is incapable of failing and its
green runs are worthless.

Both modes run on every PR that changes more than docs and in the merge queue,
as the `upgrade-gate` job in `.github/workflows/test.yml`. Move `BASELINE_TAG`
forward in a PR of its own.

---

## fix-slugs

Write-side twin of `verify-portals.mjs` (#1703). `verify-portals` already probes every tracked company's ATS slug and, for a failing Greenhouse/Ashby/Lever entry, cross-probes slug variants across all three ATSes and attaches `suggested: { ats, slug }` when one resolves. That tool is read-only; this one patches the matching `tracked_companies` or `job_boards` entry in `portals.yml`. It imports the same probe and suggestion logic rather than re-implementing it, so the two can never disagree about what a broken slug is (network, like `verify-portals`).

**It is a dry run by default: writing requires an explicit `--fix` (or its alias `--apply`).** A bare `node fix-slugs.mjs` prints the diff it *would* apply and changes nothing, so the safe invocation is also the shortest one. `--dry-run` exists only to say that out loud.

Only entries `verify-portals` classifies as `missing` **and** for which it found a `suggested` alternate are touched. Live entries, empty entries, and entries whose slug genuinely could not be resolved are left completely alone.

The file is edited as text — line-level surgery inside the matching company's block — rather than through a YAML parse-and-dump round trip, because `portals.yml` carries hand-written comments and documentation blocks that `yaml.dump()` would silently discard. The edited text is parsed before it is kept. If anything but that entry's `careers_url`, `api` and `notes` changed, or the file no longer parses, the edit is dropped and the entry is listed as `Not fixed` with the values to set by hand.

```bash
node fix-slugs.mjs                            # dry run (default, safe): print the diff, write nothing
node fix-slugs.mjs --dry-run                  # same as above, explicit
node fix-slugs.mjs --fix                      # write the resolved slugs back to portals.yml
node fix-slugs.mjs --apply                    # alias for --fix
node fix-slugs.mjs --file templates/portals.example.yml
```

The default path is `portals.yml`, overridable with `--file` or the `CAREER_OPS_PORTALS` environment variable. A missing portals file is reported and treated as nothing to do, not as an error.

**Exit codes:** `0` on every normal run, `1` if the run itself fails or `--fix` lists an entry as `Not fixed`. Unlike `check-table-freshness`, pending fixes in a dry run do **not** fail the run, so this is a maintenance tool rather than a CI gate.

---

## audit-portals

Content audit of `portals.yml`, the companion to `verify-portals.mjs`. `verify-portals` asks "does this endpoint answer with postings?" and is the right gate for a broken slug. It cannot ask the question that actually costs coverage: *whose* postings are these? An entry can rot into uselessness in two ways a reachability check reports as healthy: no provider claims its `careers_url` (so `scan.mjs` skips it silently on every run while it still reads as coverage), or it points at a real, healthy board belonging to the wrong entity (a parent company, a regional subsidiary, an unrelated same-named tenant).

The script fetches each enabled board through the same `providers/` modules `scan.mjs` uses and prints provider, posting count and sample titles/locations per entry next to a verdict, worst first:

| Verdict | Meaning |
|---------|---------|
| `no-provider` | enabled, but no provider claims it — `scan.mjs` skips it on every run |
| `error` | the fetch itself failed |
| `empty` | answers with zero postings |
| `small` | answers, but under `--small-threshold` (default 5). Not an error: a quiet board and a wrong board look identical from here, which is why the samples are printed |
| `ok` | answers with a healthy number of postings |

**Honest limit:** no heuristic reliably detects "right company, wrong entity" — a parent-company board is well-formed and full of real jobs. The tool surfaces count + samples compactly enough for a human or an agent to judge, and with `--baseline` flags the collapse that usually follows an ATS migration (a migrated board drops toward zero rather than 404ing). Treat `small` and a large negative drift as prompts to look, not as verdicts.

```bash
node audit-portals.mjs                       # audit every enabled company
node audit-portals.mjs --summary             # one line per company
node audit-portals.mjs --json                # machine-readable, for --baseline
node audit-portals.mjs --company Adyen       # audit a single company
node audit-portals.mjs --file <path>         # use a specific portals file
node audit-portals.mjs --baseline prev.json  # flag boards that lost ≥50% of their postings
node audit-portals.mjs --small-threshold 10  # what counts as a small board
node audit-portals.mjs --strict              # exit 1 on any non-ok verdict
```

The offline half — *which enabled entries does no provider claim?* — is pure config matching, so `verify-pipeline.mjs` runs it as check 15 at zero network cost: an entry naming an unknown provider is an error (it can never scan), an entry no provider claims is a warning, and an absent `portals.yml` is not a finding. The live half stays here because it needs one fetch per board.

**Exit codes:** `0` on every normal run; `1` if the run itself fails, or under `--strict` when any verdict is not `ok` or any board lost ≥50% of its `--baseline` count. A `--baseline` file that is missing, is not JSON, or has no rows exits `1` before any board is fetched.

---

## pdf

Renders an HTML file to a print-quality, ATS-parseable PDF via headless Chromium. Resolves font paths from `fonts/`, normalizes Unicode for ATS compatibility (em-dashes, smart quotes, zero-width characters), and reports page count and file size.

```bash
npm run pdf -- input.html output.pdf
npm run pdf -- input.html output.pdf --format=letter   # US letter
npm run pdf -- input.html output.pdf --format=a4        # A4 (default)
npm run pdf -- input.html output.pdf --allow-nonchronological   # keep a deliberate role order (warns instead of failing)
```

Generation fails when the Work Experience entries are not newest-first, and the error quotes the dates of the role that starts later than the one above it. Put the roles back in reverse-chronological order and rerun: tailor a CV through the summary, competencies, and bullet selection, not by moving roles. If the candidate wants a different order, pass `--allow-nonchronological` to turn the failure into a warning. With `--batch`, only the out-of-order CV fails and the rest still render.

Generation also fails when the CV states a metric or fact that `cv.md` and `article-digest.md` do not back (the same gate as `verify-cv-facts.mjs`); it runs whenever the workspace has a `cv.md`. Pass `--skip-fact-check` to render anyway. With `--batch`, every manifest entry goes through the gate: a blocked entry is recorded as failed in `<manifest>.results.json` and the rest still render.

When Poppler is installed, the rendered PDF is verified before it is published (`lib/pdf-verify.mjs`, #1926). The bytes Chromium returned go to a hidden temp file beside the output; Poppler's `pdfinfo`, `pdffonts` and `pdftotext` read that file, and it is renamed into place only if it parses, is not encrypted, has every font embedded with a Unicode map, and yields selectable text. Only then is `data/pdf-index.tsv` updated. A failure prints why and exits `1`; the PDF already at the output path and the manifest are left as they were. Without Poppler the default (`CAREER_OPS_PDF_VERIFY=auto`) publishes and indexes the PDF unverified, with a "not verified" warning on stderr; `data/pdf-index.tsv` does not record which PDFs were verified. `require` refuses instead, and `off` skips the check. With `--batch`, an entry in `<manifest>.results.json` carries `verification` (`verified`, `unverified` or `skipped`) only when its PDF was published: a failed entry (`ok: false`) and an over-budget draft (`draftPath`) have none. [SETUP.md](SETUP.md#checking-generated-pdfs) has the install commands.

The check does not prove who produced a file. `pdfinfo`'s Producer (`Skia/PDF …` for Chromium) is a string any tool can write, so it is never a pass condition; what ties a published PDF to the render is that the verified file is the one renamed into place.

**Exit codes:** `0` PDF generated, `1` missing arguments, generation failure, or a PDF that failed verification.

---

## pdf:verify

Runs the same checks on a PDF already on disk. A PDF that was copied, renamed or edited after `generate-pdf.mjs` wrote it is a different file: run this on the exact file you are about to upload.

```bash
npm run pdf:verify -- output/cv-jordan-example-acme-2026-12-11.pdf
npm run pdf:verify -- some.pdf --json            # the full result: checks, fonts, metadata
npm run pdf:verify -- cover.pdf --min-text=20    # lower the selectable-text floor (default 50 characters)
```

It prints the Producer as metadata only; it cannot tell who made the file.

**Exit codes:** `0` verified, `1` failed or usage error, `2` one or more Poppler tools not found on PATH: the byte structure and the tools that are there found no problem, but the check is incomplete.

---

## img-to-pdf

Converts a single screenshot or image (PNG, JPEG, GIF, WEBP, BMP, SVG) into a single-page PDF via headless Chromium — for ATS upload fields that require a PDF specifically and reject images. Embeds the image as a base64 `data:` URI in a minimal HTML page and renders it with `page.pdf()`, sized to the image's own pixel dimensions so the page is neither cropped nor padded. Zero new dependencies — reuses the `playwright` dependency `generate-pdf.mjs` already uses, and is a deliberately standalone script: it does not go through `generate-pdf.mjs`, so it is never subject to that script's cv.md section-order validation.

```bash
npm run img-to-pdf -- screenshot.png output.pdf
npm run img-to-pdf -- screenshot.png output.pdf --force   # overwrite an existing output file
node img-to-pdf.mjs --self-test
```

MVP scope: one image in, one PDF page out. Multi-image/multi-page conversion is not implemented.

**Exit codes:** `0` PDF generated, `1` missing arguments, unsupported image type, missing input file, existing output without `--force`, or generation failure.

---

## build-cv-latex.mjs

Builds a `.tex` file from a structured JSON payload, handling template merge and LaTeX escaping automatically. The JSON is produced by the agent during evaluation — this script replaces the manual LaTeX generation step in `modes/latex.md`.

```bash
node build-cv-latex.mjs input.json output.tex
node build-cv-latex.mjs --test
```

**Exit codes:** `0` file generated, `1` missing inputs, invalid JSON, unresolved placeholders, or template not found.

---

## sync-check

Validates that the career-ops setup is internally consistent: `cv.md` exists and is not too short, `config/profile.yml` exists with required fields, no hardcoded metrics in `modes/_shared.md` or `batch/batch-prompt.md`, and `article-digest.md` freshness (warns if older than 30 days).

```bash
npm run sync-check
```

**Exit codes:** `0` no errors (warnings allowed), `1` errors found.

---

## cv:verify-facts

Checks a generated CV (HTML, Markdown, or `.tex`) against the user's own source files. It reports quantified claims that do not appear in those sources. It does not edit the CV. Default sources are `cv.md` and `article-digest.md` in the data root; `--source` replaces that list (repeatable) and `--config` points at a different `config/cv-facts.json`.

```bash
npm run cv:verify-facts -- output/cv.html
npm run cv:verify-facts -- output/cv.html --source cv.md --source article-digest.md
npm run cv:verify-facts -- --self-test
```

PDF generation runs the same check: a `block` verdict stops the PDF, and a `warn` stops it only with `--strict-fact-check` — except an unverifiable-count note (a count the reading could not compare against the sources), which is printed but does not stop a strict render. With `--skip-fact-check`, or with no `cv.md` in the data root, the PDF path runs no check at all.

Besides metrics, it blocks a bullet whose verb drifted from the source bullet it restates (#1411). Each rendered bullet (HTML `<li>`, markdown list item, LaTeX `\item` / `\resumeItem`) is anchored to the source statement that shares the most content words with it, and the two are compared word by word. Deleting words, reordering, changing a word's inflection, adding function words and adding JD keywords are allowed. A word that opens a clause, where a bullet says what the candidate did, must appear in that anchor in some inflection, so "Used Kafka for event ingestion" rendered as "Led a Kafka migration" blocks, while "Built a Python ETL pipeline" rendered as "Building Python ETL pipelines for FP&A reporting" passes. A true verb change is declared in `config/cv-facts.json`:

```json
{ "allow_swaps": ["evaluated -> conducted", "used -> led"] }
```

A swap is pairwise: `"used -> led"` allows "led" only in a bullet whose source says "used". A later clause that opens with an "-ed" word or an irregular participle that no determiner or object pronoun follows ("…and automated reporting", "…and related to billing", "…and written communication") is ambiguous between verb and adjective, so it warns instead of blocking; simple-past irregular forms ("…and wrote …", unless a passive preposition follows: "…, built on AWS" warns) and words before a determiner ("…and managed the vendors") still block. The same holds for the bullet's first word: one that does not read as a verb ("Scalable ETL pipeline built in Python") warns. Bullets with no source anchor, and documents not in English, are left to the other checks.

---

## cv:verify-ats

Scores one generated CV HTML for whether an applicant-tracking system can parse it. Deterministic and read-only: no model, no network, no writes. Prints a 0–100 structural score, a letter grade, and a list of fixable issues. Keyword coverage is reported only when you pass `--keywords` or `--role`, and it never changes the structural score.

```bash
npm run cv:verify-ats -- output/cv.html
npm run cv:verify-ats -- output/cv.html --keywords "python,kubernetes" --role "Senior Backend Engineer"
npm run cv:verify-ats -- output/cv.html --min-score 80 --json
npm run cv:verify-ats -- --self-test
```

Mixed date ranges (`date-format-consistency`) and decorative icons beside contact details (`contact-glyphs`) produce advisory warnings in `issues`. Neither affects the score, grade, or exit code.

Exit `0` when the structural score is at least `--min-score` (default 70) and there is no critical issue; `1` otherwise.

---

## cv:verify-all

Runs every pre-send check on one candidate-facing file in one command: `verify-cv-facts.mjs`, `verify-ats.mjs` (HTML files only) and the voice check from `cv-voice.mjs` against `cv.md` (skipped when the file is `cv.md` itself). Read-only.

With `--links` it also fetches every http(s) link in the file. A 4xx/5xx or no answer fails. linkedin.com only warns, because it refuses scripts. A name that does not resolve fails too. Loopback and private-network hosts are never dialled: redirects are followed by hand and every hop goes through the same egress guard as the JD page fetch (literal check, DNS pre-check, connect-time address check), so a link that resolves or redirects to a private address is reported as not checked. A malformed link always fails, even when the network checks are skipped. Those checks are skipped, with an `[info]` line, when `CAREER_OPS_NO_DNS_CACHE` turns off the connect-time address guard, or when `NODE_USE_ENV_PROXY` is set without `CAREER_OPS_TRUST_PROXY_EGRESS=1` (an HTTP proxy would hide the destination from the guard); no link is then fetched. A bare relative path names a file in the data root (`CAREER_OPS_ROOT`); start it with `./` to mean the working directory. When the file links a `github.com/<user>` profile and `gh` is signed in, it warns about public repos the file names that are not pinned on that profile; without `gh` that step is skipped and says so.

```bash
npm run cv:verify-all -- output/cv-acme.html
npm run cv:verify-all -- output/cv-acme.html --links
npm run cv:verify-all -- --self-test
```

Exit `0` when every check passes, `1` when one fails, `2` on a usage error. Warnings never fail.

---

## test:cv-visual

Playwright visual regression suite for the CV templates. It renders fictional fixtures only — it does not read `cv.md`, a profile, or a photo. The committed snapshots are Linux baselines, so the canonical run is the container in [CV_VISUAL_TESTING.md](CV_VISUAL_TESTING.md), which also covers `npm run test:cv-visual:update` for an intentional, reviewed snapshot update. Do not commit snapshots taken on macOS, Windows, or ARM.

```bash
npm run test:cv-visual
```

---

## patterns

Analyzes application outcomes, scores, archetypes, blockers, remote policy, and company size from `data/applications.md` and linked reports. New reports should include `## Machine Summary` YAML; `analyze-patterns.mjs` uses it first and falls back to legacy markdown parsing for older reports.

```bash
npm run patterns
npm run patterns -- --summary
npm run patterns -- --min-threshold 3
node analyze-patterns.mjs --self-test
```

**Exit codes:** `0` analysis succeeded, `1` insufficient data or parser self-test failure.

---

## upskill

Aggregates skill gaps across every tracked report (#1520, phase 1). Extracts skill tokens from each report's Machine Summary `hard_stops`/`soft_gaps` and Gap table, removes skills already present in `cv.md`/`config/profile.yml` (exact-alias matching only — an umbrella term never suppresses a specific skill), and weights each gap by inverse report score (`5.0 − score`, counted once per report).

**Comments do not count as known skills.** YAML `#` comments and markdown `<!-- ... -->` comments are dropped before extraction, so a note like `# not using Kubernetes anymore` no longer suppresses Kubernetes from the gap map. There is one exception: if `config/profile.yml` cannot be parsed, extraction falls back to its raw text, comments included, rather than contributing nothing — which would flood the map with skills you already have. The fallback prints a warning to **stderr** naming the parse error, and stdout stays valid JSON.

Tiers (Critical/High/Medium/Low) use fixed thresholds over the share of low-fit (score < 4.0) reports naming the gap. Output carries `schema_version` so the `upskill` mode's diff-vs-previous section never compares across extraction-rule changes, plus coverage stats (`reportsWithMachineSummary` vs `reportsRead`). The script emits data only; the `upskill` mode reads the tiered `gaps` JSON and, in phase 2b (#1740), layers a **web-searched learning plan** (free-first resources per Critical/High gap — plus Medium when the map is small) onto the aggregate report. The plan is generated by the agent, not this script — no web-search logic lives in `upskill.mjs`.

The output also carries `skipBlockers` from `skip-blockers.mjs`. It reads `requirement_importance` from the last 20 SKIP or Discarded reports and ranks each critical or high requirement marked `missing` or `partial`. A skip whose report has no `requirement_importance` rows still counts toward those 20. A requirement shows only when at least two of those skips name it, and the list stops at the top five. Tool names group by skill, a short theme table groups people management, pre-sales, security clearance, and PhD, and any other requirement groups by its wording. `--summary` prints it as a second table, and the CV page shows it under the gap map.

```bash
npm run upskill
npm run upskill -- --summary
npm run upskill -- --min-reports 3
node upskill.mjs --url-text https://boards.greenhouse.io/acme/jobs/123   # targeted: gaps for one JD
node upskill.mjs --url-text ./jds/my-job.txt                            # targeted: --url-text also takes a local file
node upskill.mjs --self-test
```

In targeted mode a local `--url-text` path is a **required** input, so it is read strictly: a path that is missing, a directory, unreadable, or empty prints one `Fatal:` line to stderr and exits `1`. The optional `cv.md`/`config/profile.yml` reads keep the opposite contract — unreadable degrades to empty rather than aborting the run.

**Exit codes:** `0` analysis succeeded (including graceful `{error}` JSON for insufficient data), `1` self-test failure, a missing `--url-text` argument, unreadable targeted input, a failed JD fetch, a redirect blocked by the URL security check, or any other unexpected failure inside targeted analysis.

---

## keyword-match

Diagnostic only. Reads the keyword section of an evaluation report and a CV, and reports which of those keywords the CV actually covers, the way an ATS parser would. It never edits the CV and never inserts keywords. `.html` passed to `--cv` is text-extracted first, so you can point it at the tailored CV you are about to send. Defaults to `cv.md` in the data root.

```bash
npm run keyword-match -- reports/001-acme.md
npm run keyword-match -- reports/001-acme.md --cv output/cv.html
npm run keyword-match -- reports/001-acme.md --json
npm run keyword-match -- --self-test
```

---

## calibrate

Reads the tracker and the outcome journals under `data/outcomes/` and reports whether higher evaluation scores actually convert better for you. Advisory and read-only: it never edits scoring rules, thresholds, or any user file. Applications still in flight are excluded from every rate and counted separately. A row closed by `close-stale.mjs --confirm` counts as a `no_response` outcome until its status changes. The stage an application reached still counts after it closes: `interview_progress` followed by `rejected` or `no_response` counts as an interview, and `offer_received` followed by `rejected` counts as an interview and an offer. A score band with fewer than `--min-band-n` resolved applications (default 5) is printed without a percentage.

```bash
npm run calibrate
npm run calibrate -- --json
npm run calibrate -- --min-band-n 5
npm run calibrate -- --self-test
```

---

## career-profile

Imports facts from a CV into `data/career-profile.yml`, a reviewable profile where every item keeps a pointer back to the source line. `import` previews candidates and writes nothing. `--review` asks you to approve, edit, or skip each item, and only approved items are saved. `validate` checks structure and source evidence. `prepare-cv` and `verify-cv` take JSON paths resolved from the data root; neither renders a CV and neither replaces `cv:verify-facts`.

```bash
npm run career-profile -- import cv.md
npm run career-profile -- import cv.md --review
npm run career-profile -- validate
npm run career-profile -- prepare-cv --payload base.json --selection selection.json
npm run career-profile -- verify-cv --payload base.json --selection selection.json --prepared prepared.json
```

---

## salary-gap

Folds compensation observations into per-application desired/advertised/actual values and gap aggregates. Sources: `reports/*.md` Machine Summary `advertised_comp` (advertised, source `jd` — historical reports backfill automatically), `data/salary-observations.tsv` (desired/actual/stated, append-only), and `config/profile.yml` `compensation.target_range` (desired default). Fold precedence: highest trust tier wins, then latest date (`actual`: contract > offer-letter > recruiter-verbal > user). Aggregates group by (company, role) and per currency — no FX conversion. Unparseable amounts, orphaned tracker numbers, mislabeled report links, sample sizes, and staleness are always reported. An `advertised_comp` that lists one range per location ("Springfield, IL: $150,000 - $170,000; New York, NY: $180,000 - $205,000") is read as the band for the candidate's location (`candidate.location`, then `location.city` in `config/profile.yml`): same city, else same state, else an "all other" or national tier. The note names the band used. The location needs its state ("San Francisco, CA"): a city alone matches no band. With no band for that location the amount stays unparseable and the posted bands are listed.

```bash
node salary-gap.mjs             # JSON
node salary-gap.mjs --summary   # table + data-quality section
node salary-gap.mjs --stated-for <tracker#>   # prior `stated` observations for one tracker#, JSON
node salary-gap.mjs --self-test
```

Observation line format (TSV, one per line, `#`-prefixed lines are comments):

```text
{tracker#}\t{YYYY-MM-DD}\t{desired|advertised|actual|stated}\t{amount}\t{currency}\t{source}\t{note}\t{round}\t{interviewer}
```

Amounts: number + optional k/K suffix, ranges allowed ("80-90k"), annual gross unless noted. Sources: jd | profile | user | recruiter-verbal | offer-letter | contract | third-party (`advertised` only: an unverified aggregator/salary-estimate figure, lowest tier, flagged `unverified` in output and superseded by any `jd`/`recruiter-verbal`/`user` row).

**Column 1 is a tracker#, not a report#** (#4351). It is the `#` of the row in the active tracker file (`data/applications.md` in the default layout), and that row is where the observation's company and role come from. Do not read the number off a `reports/{###}-*.md` filename: those are two independent counters that diverge permanently once any row exists without a report — the same divergence `set-status.mjs` documents below — so on a diverged tracker `#5` and report 5 are different applications. To log a figure, find the application's tracker row and copy its `#`. Padding is not identity — `29` and `029` are the same tracker#, so either spelling matches, and a row that has no report at all still folds normally.

A report's own `advertised_comp` reaches a row through that row's Report link, never by matching numbers, and the three ways that can be unclear are reported instead of guessed: an id that is both a tracker row and a different row's report (`ambiguousIds`), one report linked from several rows — a repost or a duplicate row, counted once on the first (`sharedReports`), and a Report link whose numeric label disagrees with the file it points at, e.g. `[5](../reports/006-globex-….md)` (`mislabeledReports` — the target is the report that gets joined, the label is only reported, so one row can never collect two companies' figures).

**`stated` observations** are a narrower-purpose addition (#1852): a specific compensation number the candidate verbally committed to, in a specific interview round, to a specific interviewer — so a later round doesn't accidentally contradict it. `round` and `interviewer` are two optional trailing columns, meaningful only for `stated` rows (existing rows without them still parse — they default to `''`). `stated` observations carry no trust tier and never participate in the desired/advertised/actual fold or gap math; look them up with `getStatedObservations(observations, num)` or `--stated-for`. Interview-prep modes (`modes/interview/plan.md`, `modes/interview-prep.md`) check this before generating comp-related prep content — see their Inputs sections.

**Exit codes:** `0` always (missing sources produce an explanatory empty result), `1` self-test failure.

---

## funnel-velocity

Funnel calibration vs market benchmarks + stage velocity. Three payloads, decreasing availability: **calibration** — your funnel rates (canonical `ever*` definition imported from `stats.mjs`) vs candidate-side benchmark ranges from `templates/benchmarks.yml` (override: `config/benchmarks.yml` or `--benchmarks <path>`); **waiting** — in-flight Applied rows and elapsed days vs the typical first-response window (per-row factual reporting; applied-date priority: status-log observation > `Applied YYYY-MM-DD` in tracker notes > unknown, never guessed); **velocity** — median/p75 days per stage hop (Applied→Responded→Assessment→Interview→Offer, Applied→Rejected separate) folded from `data/status-log.tsv`.

Statistical honesty is enforced in code: right-censored counts printed next to every median ("n still waiting, excluded"), same-day catch-up hops excluded and counted, no comparative multiplier claims below n=20 applied, above-range output carries a selection-bias note, every benchmark mention carries its year + "directional". Coverage, orphaned tracker numbers, unparseable lines, and unknown sources are always reported.

```bash
node funnel-velocity.mjs             # JSON
node funnel-velocity.mjs --summary   # human-readable
node funnel-velocity.mjs --self-test
node funnel-velocity.mjs --benchmarks path/to/benchmarks.yml
```

Ledger line format (TSV, appended by `set-status.mjs`, for a status a kept duplicate takes over, `dedup-tracker.mjs`, and for a bulk close of silent rows, `close-stale.mjs`; `#`-prefixed lines are comments):

```text
{tracker#}\t{YYYY-MM-DD}\t{from}\t{to}\t{source}\t{note}
```

`from` may be `-` (unknown prior state); `to` = `-` retracts the row's latest observation; a later `correction`-source line with the same (tracker#, to) replaces the earlier observation's date. Sources are the closed set `VALID_SOURCES` in `funnel-velocity.mjs`. `backfill`, `manual`, `dedup-tracker` and `close-stale` are counted but kept out of day-math, because they record a transition found after the fact rather than observed when it happened.

**Exit codes:** `0` always (missing tracker/ledger produce an explanatory empty result), `1` self-test or benchmarks-load failure.

---

## assessment-log

Logs "received a skills assessment" as a structured per-application event (eSkill, HackerRank, Criteria, Predictive Index, ...) instead of burying it in free-text notes. Each event records platform, subject tested, pass threshold vs score achieved (both optional — vendors often hide them), and a candidate-observed staleness note (e.g. "test content references Adobe Acrobat 9, a 2008-era version"; empty = no staleness observed). Events append to `data/assessments.tsv` (user layer, created on first `add`, never rewritten). Aggregates count events, pass/fail (only when both threshold and score are known), and stale-flagged events per platform; malformed lines are always reported, never dropped silently.

```bash
node assessment-log.mjs add --company Acme --report 042 --platform eSkill --subject "MS Office" --threshold 70 --score 92 --stale "references Adobe Acrobat 9 (2008-era)"
node assessment-log.mjs             # JSON
node assessment-log.mjs --summary   # per-event + per-platform table
node assessment-log.mjs --self-test

# Take-home / demo-recording assignments (#5733)
node assessment-log.mjs add --kind take-home --company Acme --platform "candidate portal" --subject "Demo lesson" --deadline 2026-11-02T17:00:00-08:00 --deliverable video --requirements-url https://example.com/guide
node assessment-log.mjs submit --company Acme --subject "Demo lesson" --submitted-at 2026-11-01T10:00:00-05:00 --proof "on-screen thanks, no email"
node assessment-log.mjs open [--tz America/Toronto] [--json]
```

Take-home rows add optional trailing columns `kind, deadline, deliverable (video|file|link), requirements_url, submitted_at, proof`; older rows parse unchanged as `skills-test`. The deadline must carry the sender's UTC offset (or Z). `submit` appends a new row (the log is never rewritten) and `open` folds rows per company + report# + subject. `open` converts deadlines to `--tz`, else `location.timezone` in `config/profile.yml` when it is an Area/City IANA name, else the machine timezone, and marks deadlines within 48 hours (and overdue ones) when no `submitted_at` is recorded. The tool only records and reminds; it never submits anything.

Log line format (TSV, one per line, `#`-prefixed lines are comments; for `report#`, `threshold%`, and `score%`, `-` or an absent trailing cell = unknown; an empty `stale_note` means no staleness was observed, not unknown):

```text
{YYYY-MM-DD}\t{company}\t{report#|-}\t{platform}\t{subject}\t{threshold%|-}\t{score%|-}\t{stale_note}
```

**Exit codes:** `0` success (a missing log produces an explanatory empty result), `1` invalid `add` arguments or self-test failure.

---

## company-history

Read-only per-company evidence-card aggregator. Joins `data/applications.md` (tracker), `data/follow-ups.md`, `data/scan-history.tsv` and `status-log.tsv` per company. The days since an application count from the applied date in the row's notes, else the one in `status-log.tsv`, else the row's evaluation date; `dateBasis` on each fact says which. Companies are joined on a normalized key (`normalizeCompany`); rows whose company normalizes to an empty key (e.g. non-Latin names that strip to nothing) are never merged into another company's card — they are excluded and counted in `dataQuality.unjoinable` instead.

Each card covers two independent fact axes, never combined into a single verdict:

- **`responsiveness`** — has this company ever responded to you, or gone silent on an Applied row past the silence window? A rejection counts as a response (it's an answer, not silence). Labels: `responded-before`, `silent-on-you`, `mixed`, `no-history`. Rows younger than the silence window are **pending** — right-censored, never labeled silent. Facts older than 365 days are **stale** and excluded from label computation unless `--include-stale` is passed. Follow-ups sent never change the label — they only annotate a silent fact's `confidence` (`confirmed-by-followups` vs `unconfirmed`).
- **`postingChurn`** — does this company repost the same role repeatedly (evergreen requisition / re-opened search), sourced from `detect-reposts.mjs` clusters over `data/scan-history.tsv`. Labels: `reposts-detected`, `none-detected`, `no-scan-data`, `aggregator-not-evaluated`. The last two both mean the check did not run — `no-scan-data` because there is no scan history, `aggregator-not-evaluated` because the company is marked `aggregator: true` in `portals.yml` (a multi-employer board, where an identical title is a different employer's job, so the "same company + same title = same opening" assumption fails). Neither is the same claim as `none-detected`, which means the check ran and found nothing.

The script deliberately reports **facts, not verdicts** — output is always descriptive and past-tense ("silent 34d since 2026-05-01"), never "ghosted" or "risk". Every silent fact carries a dated `clearInstruction` (the exact `set-status.mjs` command to run if the company actually did respond and it just wasn't logged), and every card with a silent fact is accompanied by an innocent-explanations line: high-volume inboxes, evergreen requisitions, re-opened searches, and the candidate's own unlogged responses all produce the same raw signals as genuine silence. Before trusting the output against real data, run a dry read (`node company-history.mjs --summary`) and sanity-check a few cards where you already know the real story.

```bash
node company-history.mjs                        # full JSON evidence cards to stdout
node company-history.mjs --summary               # human-readable cards (hygiene nudge, then silent-first, window caveat printed once)
node company-history.mjs --company "Acme"         # single-card lookup (unknown company returns the minimal no-history/no-scan-data shape)
node company-history.mjs --input company.json     # same lookup, name read from {"company": "..."}; use it for a name taken from a posting, which never belongs on a command line
node company-history.mjs --silence-window 21      # override the default silence window in days
node company-history.mjs --include-stale          # include facts older than 365d in label computation
node company-history.mjs --self-test
```

Default silence window: `templates/benchmarks.yml` `days_first_response.range_days[1] * 2` when that file exists, else `28` days.

**Exit codes:** `0` success, including empty/no-data runs (a missing tracker, follow-ups, scan-history, or status-log source degrades gracefully rather than failing), `1` unrecognized CLI flag or an unexpected runtime error.

---

## contacts

Your job-search phonebook, exportable to your phone. Reads `data/contacts.tsv` (one contact per line — the schema is the vCard fields, nothing more) and emits vCard 3.0 (`VERSION:3.0` for iOS/Android import compatibility) with CRLF line endings, byte-safe 75-octet line folding, and a stable deterministic UID `careerops-{uidPart(name)}--{uidPart(company)}` (double-dash boundary between the two parts). Each `uidPart` starts from the value with letter case, whitespace and Unicode composition (NFC vs NFD) folded and accents kept; the part is that value's lowercase slug (non-alphanumeric runs collapsed to single dashes, ends trimmed) suffixed with an 8-hex sha1 of the same folded value — e.g. `jane-doe-bc225ac5`; when the slug is empty — a fully non-ASCII value such as a CJK name — the part is the bare 8-hex hash. Hashing the folded value (not the lossy slug) keeps distinct inputs that slug identically — e.g. `José` and `Josè` both slug to `jos` (the accented char drops out), and `Acme Inc` and `Acme, Inc.` both to `acme-inc` — from colliding into one UID. Re-importing updates existing entries instead of duplicating them on platforms that honor vCard UID (iOS fallback: assign imports to a group, delete the group to bulk-remove). Exports made before composition was folded into the slug gave an NFD spelling (an `e` plus a combining accent rather than `é`) a different UID, so the first re-import after updating can add a second card for that contact; remove or merge the old card by hand. `--caller-id` renders the display name as `Jane Doe (Acme recruiter)` so the lock screen tells you which recruiter is calling — useful when a phone number is known (often it isn't). Malformed rows are reported in a `quality` block, never dropped silently.

```bash
node contacts.mjs                    # JSON (contacts + quality + total)
node contacts.mjs --summary          # human-readable table
node contacts.mjs --vcf [path]       # write vCard file (default output/contacts.vcf)
node contacts.mjs --vcf --caller-id  # FN as "Jane Doe (Acme recruiter)"
node contacts.mjs --self-test
```

Contact line format (TSV, one per line, `#`-prefixed lines are comments):

```text
{name}\t{company}\t{type}\t{title}\t{phone}\t{email}\t{linkedin}\t{tracker#|-}\t{notes}
```

`type`: recruiter | hiring-manager | peer | interviewer | internal-referral | other — optional; when present it must be one of the enum, else it is flagged in `quality`. `internal-referral` (#4691) is distinct from `peer`: `peer` assumes no prior relationship (do not ask for a job), `internal-referral` exists only because a real one already does (a past interviewer, or a contact saved from an earlier application at the same company) — see `contact-lookup.mjs` below and `modes/contacto.md`. Only name + company are required (>= 4 cells); all channels are optional; `-` for the tracker number when the contact precedes an application. Lines are updated in place when a contact's details change — unlike the append-only salary log. If two lines resolve to the same generated UID (`careerops-{uidPart(name)}--{uidPart(company)}` — normally rows with the same name + company), the LAST one wins the `--vcf` export (JSON keeps all rows and reports the clash in `quality.duplicates`). Import: send the `.vcf` to your phone (AirDrop/email/messaging) and open it — iOS Contacts offers "Add All Contacts", Android imports via Contacts → Fix & manage → Import.

**Exit codes:** `0` always (an empty/missing store prints an explanatory message and writes no file), `1` self-test failure or a `--vcf` path escaping the project directory.

## contact-lookup

Saved-contact company lookup over `data/contacts.tsv`, run by the `contacto`
mode (#4691) before any cold WebSearch — "do I already have a saved contact
at this company?" A real prior relationship (a past interviewer, or a contact
from an earlier, different-role application) is a far stronger outreach
target than a fresh search, so a match is surfaced first and offered as an
`internal-referral` ask. A contact matches when its company has the same
`normalizeCompany()` key as `--company`, or when
`companiesMatchIgnoringCorporateForm()` accepts the pair, so a contact saved
as "Acme Inc." surfaces for "Acme". Both helpers live in `tracker-utils.mjs`
and are the rule `set-status.mjs` and `outcome.mjs` use to find a company's
tracker row. The corporate-form rule only lets the names differ by a trailing
legal suffix or generic descriptor ("Acme Robotics" never matches "Acme"), and
it is deliberately not `linkedin-join.mjs`'s fuzzy token matching, since
`contacts.tsv`'s company column is normally written from the same string
already in the tracker.

```bash
node contact-lookup.mjs --company "Acme"            # JSON: saved contacts at "Acme"
node contact-lookup.mjs --company "Acme" --summary  # human-readable
node contact-lookup.mjs --self-test
```

**Exit codes:** `0` on a successful lookup (including zero matches), `1` for a missing `--company`, self-test failure, or an unrecognized flag.

## contact-extract

Extract a recruiter or interviewer from a pasted reply, attach the contact to a
matching tracker row, and create or update the corresponding name+company row
in `data/contacts.tsv`. The script is local-only: it never sends a message and
never changes application status. Without `--yes`, it asks before writing.

```bash
node contact-extract.mjs --file email.txt
node contact-extract.mjs --file email.txt --company "Acme Inc" --tracker 42
```

The input format is `Subject:`, `From:`, a blank line, then the message body.
Use `--type recruiter|hiring-manager|peer|interviewer|internal-referral|other` to override the
inferred type. `--company` and `--tracker` are validated against the same
tracker row, so a contact cannot be attached across companies.

---

## github-evidence

Optional GitHub evidence step of the `expand` mode (#5295). Reads the pull
requests you authored through your existing `gh auth` (no new token) and checks
what `cv.md` claims against them. Read-only: PR title, state, repository,
stars, visibility, commit counts/dates, and document file names. README reading
is separately opt-in through `github_evidence.read_readmes: true`; it never
reads source code or file contents and never writes `cv.md`. Candidates reach
`cv.md` only through `expand`'s confirm gate and
`add-entry.mjs`.

```bash
node github-evidence.mjs          # writes output/diagnostics/github-evidence-{date}.{md,json}
node github-evidence.mjs --json   # same, and prints the JSON on stdout
node github-evidence.mjs --skip-document-listing # omit document names and tree queries
```

- Only PRs and commits you authored count as contribution evidence. Your own
  repos (owning is not authorship) and forks are listed by name and counts only
  for PR authorship; confirmed document names can still inform `expand` proposals.
- A private repo is evidence only when listed in `config/profile.yml`:
  `github_evidence.private_allowlist: ["owner/repo"]` (empty by default). Any
  other private repo, or one whose visibility could not be read, appears by
  name and count only, never with PR titles.
- `readmes` (only when `github_evidence.read_readmes: true`): the README of
  each allowlisted repo, your own private repos
  included, read with `gh api repos/<owner>/<repo>/readme` (raw), control
  characters dropped and capped at 6000 characters (`truncated` says when).
  A fork, or a repo whose visibility could not be read, is skipped; a repo
  without a README is skipped too. `own` marks your own repos. The text is in
  the JSON only; the Markdown report lists which READMEs were read.
- `claimCheck.mergedNotNamed`: third-party repos with merged PRs that `cv.md`
  does not name. `claimCheck.namedNoMerge`: repos `cv.md` names where you have
  no merged PR. Matching is literal and case-insensitive (`owner/repo`, then
  the repo name, then the owner), and each row says which one matched.
- Commits you authored on each repo's default branch (the commit author is your
  GitHub account) are counted too, so a repo you push to directly, with no PR,
  still shows up. Each row carries `commits`: `count`, `first` and `last` date,
  and `exact`. They sit apart from the PR counts and are never added to them,
  since a squash-merged PR is also an authored commit. Dates appear only where
  PR titles would (public and allowlisted repos); other private repos and forks
  show the count only. Commit messages and diffs are never read.
  `claimCheck.commitsNotNamed`: third-party repos with commits, no merged PR,
  and no mention in `cv.md`.
- Commits are found with one commit search (`search/commits?q=author:<you>`,
  newest first, 100 per page, pages one second apart, since GitHub rate-limits
  commit search harder than the rest of the API). It covers every repo your
  token can read, private and organization repos included. Your own repos and
  the allowlisted ones are then counted from the repo itself
  (`repos/<owner>/<repo>/commits?author=<you>&per_page=1`: the `Link` header's
  last page is the count, and that page holds the oldest commit). Calls on top
  of the PR step: one search page per 100 authored commits (at most 10); one
  count call per own or allowlisted repo that is not a fork, plus one for its
  oldest date when it has more than one commit and its dates are shown; one
  metadata call per allowlisted repo neither search returned. A repo only the
  commit search found takes its visibility and fork flag from that result, so
  its stars read `?`.
- GitHub search returns at most 1000 results per query; the `truncated` flags
  say when a list may be incomplete, and a commit count with `exact: false` is
  then a lower bound with `first: null` (the search reads newest first). A failed or partial commit search does not change the
  exit code: the report is written as usual, and `commitSearch.status` (`ok`,
  `partial`, `failed`) and `commitSearch.detail` say what happened.

**Exit codes:** `0` report written, `1` usage error or `candidate.github`
missing/malformed (normalized as in `expand`'s Input step, so a repo link such
as `github.com/janesmith/tool` is malformed), `2` a GitHub query failed (nothing written), `3` `gh` not
installed or not logged in (nothing written; with `--json`, stdout carries
`{"status":"gh-unavailable","reason":...}`). Only an auth error from `gh`
counts as not logged in: a login check that fails any other way (no stderr,
`gh` crashed or was killed) is a `2` naming the exit status. On exit `2` or
`3`, `expand` continues with its zero-key behaviour; on exit `1` it asks the
user to fix `candidate.github` (its Input steps 2–4).

**Document names (`documents`, #5728).** PRDs, requirement-change notes, data
contracts and acceptance baselines kept under `docs/` are invisible to a README
read and to PR evidence. The report therefore also lists document file names on
the default branch of your own non-fork repos (the 30 most recently pushed, via
one GraphQL query) and of each allowlisted repo that is not a fork: one
`repos/<owner>/<repo>/git/trees/<branch>?recursive=1` call per repo, plus one
metadata call per allowlisted repo the own-repo query did not return. A document
is a file under `docs/`, `doc/` or `documentation/` (`.md`, `.mdx`, `.rst`,
`.adoc`, `.txt`, `.docx`, `.pdf`, `.pptx`, `.xlsx` and similar), or a top-level
document other than README, CHANGELOG, LICENSE, CONTRIBUTING and the like.
Names matching a product or requirement keyword in English or Chinese (`prd`,
`requirement`, `spec`, `acceptance`, `contract`, `design`, 需求, 契约, 口径,
验收, …) carry them in `keywords`, and flagged names are listed first, at most
40 per repo (`filesCapped`). Names only: no file is opened and no source code is
read. Names are listed for public repos and allowlisted private ones; any other
private repo or repo with unknown visibility shows counts only, with names
hidden (`namesShown: false`). This visibility rule applies only to the
`documents` section; the existing PR metadata section continues to show
non-allowlisted private repositories by name and count. Hidden document rows
also omit repository names, branch names and raw GitHub error paths from JSON,
Markdown and stderr while retaining safe error types and HTTP status codes. A truncated tree sets
`treeTruncated`. A failed call is a gap in `documents.gaps` (`status` `partial`
or `failed`) and changes neither the rest of the report nor the exit code. The
Markdown report adds the same list as its last section. `expand` asks you which
of these documents are your own work before reading any of them.

Pass `--skip-document-listing` for one run, or set
`github_evidence.skip_document_listing: true` in `config/profile.yml` to skip
document tree queries by default. PR and commit evidence still runs, and the
report marks the document listing as skipped.

---

## weekly-digest

Rolls up `interview-prep/sessions/*.md` — the structured, machine-readable transcripts `interview/debrief` and `interview/practice` already write (schema in `interview-prep/sessions/README.md`) — into a single digest for a date range (default: the current ISO week, Monday–Sunday). Groups sessions by company/role into a per-company round rollup (round type + date per round), counts `<!-- competency: tag[, tag...] -->` annotations across all sessions in range and flags any tag appearing 2+ times as recurring, and — best-effort, since `interview-prep/question-bank.md` has no fixed schema — attributes 🔴-tagged lines to whichever in-range company's heading they fall under. Purely mechanical: front-matter parsing, date filtering, and tag counting, no LLM judgment calls.

```bash
node weekly-digest.mjs                                   # JSON, current ISO week
node weekly-digest.mjs --summary                          # human-readable digest
node weekly-digest.mjs --from 2026-07-13 --to 2026-07-19  # explicit date range
node weekly-digest.mjs --dir path/to/sessions             # override sessions dir (test isolation)
node weekly-digest.mjs --self-test
```

`interview-prep/sessions/` is gitignored, and session content contains real interviewer names and companies — see the "Privacy — important" section of `interview-prep/sessions/README.md` for the source of that statement. A fresh clone or a week with no interviews reports "no interviews recorded in this range" and exits `0`, never an error.

**Exit codes:** `0` always (missing sessions dir/question bank, or an empty range, produce an explanatory empty result), `1` invalid `--from`/`--to` or self-test failure.
## check-table-freshness

Staleness validator for the jurisdiction data tables (umbrella #2026). The tables' correctness decays on a schedule — minimum wages adjust annually, pre-announced legal changes land on known dates — and every row already carries the metadata to watch: a mandatory `as_of` verification date and, for rate-style rows, `next_effective`. This script is the watchdog: zero LLM, zero network, zero writes.

Discovery is schema-agnostic: any `templates/*.yml` (non-recursive) whose parsed YAML contains at least one object row with an `as_of` field is treated as a jurisdiction table — rows may sit in a top-level array or in an array under any top-level key (e.g. `covenants:`). Files without `as_of` rows (`states.yml`, `portals.example.yml`, `benchmarks.yml`) are silently skipped, so new tables are picked up automatically with no per-table registration. On a checkout with no jurisdiction tables yet, the script reports zero tables and exits `0` — that is the designed empty state, not an error.

Two finding types:

- **`expired`** (hard) — the row has a `next_effective` date, today ≥ `next_effective`, and the row was not re-verified on or after that date (`as_of` < `next_effective`): the pre-announced change has arrived and the table hasn't been updated.
- **`review-due`** (soft) — `as_of` is older than the review threshold (default 12 months): nobody has re-verified the row in a legal cycle. Threshold precedence: `--max-age-months` flag > `config/profile.yml` `table_freshness.max_age_months` > default. Thresholds are strict positive integers — an invalid flag value is a usage error (exit 1, fail-fast, never a silent fallback); an invalid config value is reported as a warning and the default applies.

Each finding copies the row's `sources`, so whoever picks it up knows exactly where to re-verify. Malformed or missing dates produce a warning entry and the row is skipped — never a crash: once an array qualifies as a row-set (≥1 row with `as_of`), a sibling row that *forgot* its mandatory `as_of` warns too, instead of silently vanishing from validation. All date math is UTC-midnight calendar math (no time-of-day drift); dates in tables are quoted `YYYY-MM-DD` strings.

```bash
npm run freshness
node check-table-freshness.mjs                    # JSON
node check-table-freshness.mjs --summary          # human-readable table
node check-table-freshness.mjs --max-age-months 6 # override review threshold
node check-table-freshness.mjs --today 2026-10-02 # deterministic date for tests
node check-table-freshness.mjs --self-test
```

**Exit codes (CI-friendly):** `1` if any `expired` finding or on invalid usage (bad `--max-age-months` / `--today` values), `0` otherwise — `review-due` alone never fails the run, so a scheduled job only goes red when a known legal change has actually landed unaddressed.

---

## check-jd-archive

Validator for JD archival (#2789). A report's `**URL:**` header is a live pointer, not an archive — it rots once a posting closes, which reliably happens somewhere between applying and a later interview round. `modes/oferta.md` and `modes/pdf.md` require every report to archive the JD's verbatim text, primarily as an embedded `## Job Description (archived verbatim)` section (the report is the one artifact guaranteed to get written and tracked), with a `jds/{file}` capture as an acceptable alternative. This script is the watchdog: zero LLM, zero network, zero writes.

A report counts as archived when ANY of these holds:

- it carries a `## Job Description` section (with or without the `(archived verbatim)` suffix) at least 40 characters long once HTML comments are stripped and its ends trimmed (whitespace inside the text counts), and the section is none of the shapes below, which are rejected however long they are:
  - the unfilled placeholder from `modes/oferta.md` or a localized evaluation mode (the set is read from the templates), alone or under a filled-in `Posted:` line;
  - the pointer sentence alone (`See jds/{file} for the full archive.`): the capture it names has to resolve through one of the next two rules instead;
  - a page that was never the posting: a sign-in/login wall, a 404 shell, a paywall, a "please enable JavaScript" shell, or a bot-verification page;
  - a paraphrase or restatement that says so, in the section or in its heading (`## Job Description (paraphrase, not verbatim)`);
- a `jds/` capture with a numeric report-number prefix exists for it, resolved via `jd-capture.mjs`'s `findCaptureForReport` (the same report-number lookup `outcome.mjs` already relies on) using the report number and company slug parsed straight from the report's own filename (`{###}-{company-slug}-{YYYY-MM-DD}.md`). `archive-posting.mjs --report=N` writes captures this way; or
- the report's tracker row links a `jds/` capture ending in `.md`, `.txt` or `.pdf`, under any name, in its Report or Notes cell (`local:jds/acme-senior-engineer.md`). The file has to exist, and a link that leads outside the data root is ignored. This is how the date-prefixed, sha1-suffixed and bare company-role captures (see "JD captures (`jds/`)" below) are credited, since they have no report number to key on.

A report with none of these gets a finding, and its severity depends on the report's own tracker row:

| Tracker | Finding |
|---------|---------|
| none to join against: no tracker file, an unreadable tracker or `templates/states.yml`, or `--no-tracker` | `missing-jd-archive`, which fails the run |
| the row is in a terminal state: Rejected, Discarded, SKIP or Hired | none |
| the row is in a live state (Evaluated, Applied, Responded, Assessment, Interview, Offer), no row links the report, two rows do, or the status is not a canonical state | `jd-archive-review-due`, a warning that never fails the run |

Offer counts as live even though `templates/states.yml` marks it terminal, since the JD may still be needed for negotiation or comparison. When the section was rejected as a page that was never the posting, or as a paraphrase, the finding's `detail` names the reason ("looks like a sign-in/login wall, not a posting").

The JSON output (and the `--summary` table) also carries `unarchivedApplications`: tracker rows in a sent state (Applied, Responded, Interview, Offer, Hired, Rejected) with no report file and no linked capture, each typed `application-no-archive`. The report scan never sees these rows, since they have no report to scan. They never change the exit code.

```bash
npm run jd-archive
node check-jd-archive.mjs                      # JSON
node check-jd-archive.mjs --summary             # human-readable table
node check-jd-archive.mjs --reports-dir <path>  # override reports/ (testing)
node check-jd-archive.mjs --jds-dir <path>      # override jds/ (testing)
node check-jd-archive.mjs --tracker <path>      # override data/applications.md (testing)
node check-jd-archive.mjs --no-tracker          # skip the tracker join: every miss is missing-jd-archive
node check-jd-archive.mjs --self-test
node check-jd-archive.mjs --help
```

**Exit codes:** `1` if any `missing-jd-archive` finding, `0` otherwise: with only `jd-archive-review-due` findings, and in the empty-repo case (`reports/*.md` is gitignored, so a fresh checkout has nothing to scan). Wired into `test-all.mjs`'s `--self-test` invocation; backfilling JD text for pre-existing reports that predate this validator is explicitly out of scope (#2789) — this only prevents the gap going forward.

---

## clean-markers

Audits or cleans generated text files (CVs, cover letters, application answers) for invisible Unicode that untrusted job text can smuggle in: zero-width marks, bidi controls, tag characters, variation selectors, soft hyphens. Dependency-free; full usage and the `--keep-script-joiners` rules are in [CLEAN_MARKERS.md](CLEAN_MARKERS.md).

```bash
node clean-markers.mjs audit output/acme-cv.html              # report only, never modifies
node clean-markers.mjs clean output/acme-cover-letter.md
node clean-markers.mjs clean --ascii output/cover-letter.txt  # also normalize smart quotes / dashes
```

**Exit codes:** `audit` exits `1` if any file fails, so it works as a pre-send gate.

---

## rejection-latency

Post-interview response-latency signal. Cross-references `data/active-interviews.md` (latest interview date per application — company + role, fuzzy role match via `role-matcher.mjs`, and the company also matches with or without its legal form, so `Acme, Inc.` finds an `Acme` row) with `data/applications.md` (rows still in `Interview` state — i.e. no `Responded`/`Offer`/`Rejected` transition recorded since) and flags applications whose silence exceeds a soft **courtesy** threshold (30-day default, no legal claim attached) from `rejection_latency.courtesy_days` or `--courtesy-days`. (An earlier revision also shipped a jurisdiction-backed statutory tier; it was removed — the underlying legal threshold could change and the script has no way to re-verify it.) Each flag carries a ready-to-copy `data/blacklist.md` row (same suggestion-only bridge as `modes/interview-redflag.md`, #1854/#1856) — the script never writes to `data/blacklist.md`, `data/applications.md`, or `data/active-interviews.md` (#1742 opt-in guarantee). Surfaced by the `followup` mode.

```bash
node rejection-latency.mjs             # JSON
node rejection-latency.mjs --summary   # human-readable table + suggested blacklist rows
node rejection-latency.mjs --courtesy-days 21
node rejection-latency.mjs --today 2026-07-17   # deterministic runs/tests
node rejection-latency.mjs --self-test
```

**Exit codes:** `0` always (missing data files produce an explanatory empty result), `1` self-test failure.

---

## role-clarity

Six-point role-clarity check on one posting's text (#6091). For each of: direct supervisor and department, scope of work, deliverables and their format, success measure in the first 3-6 months, teams or people the role coordinates with, and delivery cadence, it reports `present`, `partial` or `missing` with the quoted evidence (always an exact substring of the posting). A separate soft-verb signal lists wording such as "participate in", "support", "potential implementation" and "other duties as assigned"; three or more hits mark it `heavy`. When three or more points are `missing`, `askBeforeYouCommit` is true and `questions` lists one question per missing or partial point, which `modes/oferta.md` (Block G, Role-clarity check) turns into a recruiter question draft. Advisory only: it never changes the 1-5 score, never sends anything and never writes a file. The posting is treated as data and only pattern-matched. English keyword matching only; locale mode sets can pass `extraSoftVerbs` to `analyzeRoleClarity()` to extend the soft-verb list.

```bash
node role-clarity.mjs jds/{slug}.md             # JSON
node role-clarity.mjs jds/{slug}.md --summary   # human-readable
node role-clarity.mjs --self-test
```

**Exit codes:** `0` on success (an empty posting returns `emptyInput: true`), `1` for a missing file, an unrecognized flag, or a self-test failure.

---

## closing-soon

Surfaces tracker rows whose posting is about to close. Posting closing dates have no structured home, so people type them into Notes (`closes 2026-10-22`, `deadline Nov 4`); this script reads them and lists the rows closing within `--within N` days (default 7), soonest first. Dates are recognized only after a marker (`closes`, `closing date`, `closing`, `deadline`, `apply by`): ISO `2026-10-22`, `Mon D, YYYY`, `Mon D` (this year, or next year when it passed more than 60 days ago, or last year when that passed less: `Dec 30` read on Jan 10 is overdue) and `MM/DD/YYYY` only when unambiguous. Anything else after a marker (`04/05/2026`, `4 Nov 2026`, `TBD`) is listed under `unparsed` instead of being guessed. Rows already past their date go in a separate `overdue` group (most recently overdue first). When a row's Notes carry no marker at all, the `jds/` capture resolved by report number (`jd-capture.mjs`; text captures only) is read instead. Several dates in one row surface the earliest. Rows are filtered by `--status` (default `Evaluated`; any canonical state from `templates/states.yml`, comma-separated).

Read-only and zero-LLM: the tracker is read once and parsed defensively through `tracker-parse.mjs`; nothing is written and no lock is taken, so a concurrent session rewriting the tracker cannot be disturbed. No tracker column or schema is involved.

```bash
node closing-soon.mjs                          # JSON (closingSoon, overdue, unparsed)
node closing-soon.mjs --summary                # human-readable table
node closing-soon.mjs --within 14 --status Evaluated,Applied
node closing-soon.mjs --today 2026-10-17       # deterministic runs/tests
node closing-soon.mjs --tracker path/to/applications.md --jds path/to/jds
node closing-soon.mjs --clashes --clash-min 3  # warn when closings pile up on an interview day
```

**Interview-day clashes (opt-in):** `--clashes` reads `data/active-interviews.md` (the leading `YYYY-MM-DD` of the Date/Time cell; rows whose Status is Rejected, Declined, Ghosted or Done are skipped, emoji prefixes tolerated; unreadable dates are skipped silently). For each interview date inside the `--within` window it counts the closing-soon rows closing on that day or the day before; at `--clash-min` (default 2) or more it adds a `clashes` group `[{date, interview, closing}]` and a one-line hint in `--summary`. `--interviews <path>` overrides the file. Without `--clashes` the output is unchanged.

**Exit codes:** `0` on a report (a missing tracker yields an empty result with a warning), `1` unrecognized flag, `2` invalid `--today` / `--within` / `--status` value.

---

## close-stale

Closes long-silent `Applied` rows in bulk. `set-status.mjs` and `outcome.mjs <selector> no_response` act on one row at a time, so a long search ends up with hundreds of rows that still read as "in flight" to the funnel, the follow-up cadence and the dashboard. This applies the existing `no_response` -> `Discarded` convention (`modes/outcome.md`) to every row that has gone quiet. Zero-LLM, no network, no schema change.

**Dry run by default**: nothing is written without `--confirm`.

A row is a candidate when its status resolves to `Applied` (aliases such as `Sent` count) and it is **older than** `--days` (default 60; a row exactly N days old is kept). Age runs from the latest of the Date column, an `Applied YYYY-MM-DD` date in Notes and the day `status-log.tsv` recorded the move to Applied. A candidate is **skipped**, with its reason reported, when something later suggests an answer may still come:

| Reason | Meaning |
|--------|---------|
| `active-interview` | the company has an entry in `data/active-interviews.md` (company match only, with or without the legal form, so `Acme, Inc.` covers an `Acme` row and a role-title mismatch never closes an application you are interviewing for) |
| `status-log` | `data/status-log.tsv` holds a transition after Applied |
| `open-follow-up` | `data/follow-ups.md` has a follow-up logged for this row within the last `--days` days, or an uncleared `next #N` pin dated today or later (the pin `followup-seed.mjs` writes at apply time is long past on a stale row and does not count) |
| `previously-auto-closed` | the note tag or a `close-stale` ledger line is already present: a row you reopened stays open |
| `duplicate-num` | two rows share the tracker # (#1704), so the ledger cannot say which one a transition belongs to |
| `extra-cell` | the row has a cell too many, and its Status cell may be another one: remove the extra `\|` from the row |

Every other state (Evaluated, Responded, Assessment, Interview, Offer, Hired, Rejected, Discarded, SKIP) is never touched.

`--confirm` rewrites the candidates inside one tracker transaction (the lock and atomic replace `dedup-tracker.mjs` uses): Status becomes `--status` (default `Discarded`; any canonical state except `Applied`, aliases accepted), the fixed tag `no response (auto-closed YYYY-MM-DD, Nd)` is appended to Notes so these rows can be told apart from real rejections and found again if a reply arrives, and one `source=close-stale` line per row is appended to `data/status-log.tsv`. If those lines cannot be written, the command fails and tries to put the tracker back, so that no row is closed without its ledger line. That holds when the write left the log unchanged and the tracker could be put back. If the tracker cannot be put back, the rows stay closed with no ledger line. If the failed write may have left lines in the log (it changed the log's size, or the size could not be checked), the rows stay closed to match them. In both cases the error names `data/status-log.tsv`: check its last lines before running `close-stale` again. To reopen a row that did get a reply, use `set-status.mjs`. Re-running changes nothing.

```bash
node close-stale.mjs                       # dry run, JSON (metadata, candidates, skipped)
node close-stale.mjs --summary             # dry run, counts + a sample
node close-stale.mjs --days 45 --status Discarded
node close-stale.mjs --confirm             # write
node close-stale.mjs --today 2026-10-17    # deterministic runs/tests
```

Paths follow `CAREER_OPS_ROOT` / `CAREER_OPS_DATA_DIR` / `CAREER_OPS_TRACKER`. Dates are compared as `YYYY-MM-DD` strings at UTC midnight, so the result does not depend on the host timezone.

**Exit codes:** `0` on a report, `1` unrecognized flag, `2` invalid `--days` / `--today` / `--status` value or a tracker with no Notes column, `4` tracker lock timeout (nothing written).

---

## import-tracker

Adds the applications in another tracker's CSV export to `data/applications.md`. It is for a user who already kept a search in Teal, Huntr, Simplify or a spreadsheet: export that tracker as CSV and import it once, instead of adding each row by hand. Zero-LLM, no network.

**Dry run by default**: nothing is written without `--confirm`. The preview names the column it read for each field, the columns it ignores, and reports the outcome for every row. It shows up to 20 importable rows and five rows for each other outcome, with an `... N more` line when details are omitted.

The cells may be separated by commas or by semicolons, which Excel writes wherever the decimal sign is a comma (German, French, Spanish and other regions). The file has to be UTF-8, which is Excel's `CSV UTF-8` format. Excel's plain `CSV` format is not UTF-8 once a cell holds an accented letter or a curly quote, and such a file is refused. Columns are matched by header name, so their order does not matter. The file needs a company column (`Company`, `Company Name`, `Employer`) and a role column (`Job Position`, `Job Title`, `Position Title`, `Title`, `Role`). Status, date, posting URL, location and notes are optional; `--help` lists every recognized header. Stage names resolve through `templates/states.yml` first, then through a small table of other trackers' stages (`Interviewing` becomes `Interview`, `Negotiating` becomes `Offer`, `Not Selected` becomes `Rejected`, `No Response`, `Withdrawn` and `Archived` become `Discarded`). A row with an empty stage is read as `Applied`.

| Outcome | Meaning |
|---------|---------|
| to import | a new application, added with the `N/A` score, `—` report and `❌` PDF that a hand-added row carries |
| already in the tracker | same posting URL as a row, or the same company and role when either side has no URL or the two links are one posting (a Lever link with `?source=LinkedIn` is the link without it). The tracked row is never changed. Use `set-status.mjs` to move it |
| repeated in this file | the same posting appears on an earlier row |
| not applied yet | `Bookmarked`, `Wishlist`, `Saved`, `Applying` and similar. In career-ops these postings go in the pipeline, where they get evaluated |
| unknown stage | a stage neither table knows. Rename it in the file to a tracker state and run again |
| missing company or role | the row is left out |

Dates are read as `YYYY-MM-DD` (a time part is dropped), `Jul 3, 2026`, `3 Jul 2026`, or a slash date. A named-month date may lead with its weekday and write the day as an ordinal (`Friday, July 3rd, 2026`); a weekday that does not fall on the date leaves the row with no readable date. Slash dates are read month first unless a date in the file has a first part above 12, which proves day first. A dotted date (`05.11.2026`) also makes the file day first, since that is how dotted dates are written. `--day-first` forces day/month/year and skips that check, so a mixed file is not refused. A slash date that does not fit the chosen order has no readable date. It gets today's date and `no date in source` in Notes. Normalize the dates in the file before importing. Notes also carry `imported from <file>` and the source stage when it differs from the tracker state.

`--confirm` reserves numbers with `reserve-report-num.mjs`, writes one headed tracker-addition TSV per row, runs `merge-tracker.mjs` and releases the numbers. A missing tracker is created first, with a `URL` column when the file has posting links. On a tracker with no `URL` column the preview says the links cannot be kept, and `--confirm` refuses the import until `node merge-tracker.mjs --backfill-urls` adds the column. A row merge refuses (for example a report link to a number `batch-state.tsv` marks failed) is not lost: its TSV stays in the printed temp directory with its number reserved, the import exits `1`, and the message gives the `merge-tracker.mjs` command to re-run after the fix. Use that command, not a second import. The refused row is not in the tracker, so importing the file again plans it again under a new number. After an import that completes, re-running the same file adds nothing. Imports do not write to `data/status-log.tsv`, so `funnel-velocity.mjs` has no pre-import stage timing for those rows.

```bash
node import-tracker.mjs teal-export.csv              # preview
node import-tracker.mjs teal-export.csv --confirm    # add the rows
node import-tracker.mjs sheet.csv --day-first        # 03/04/2026 is 3 April
```

Paths follow `CAREER_OPS_ROOT` / `CAREER_OPS_DATA_DIR` / `CAREER_OPS_TRACKER`.

**Exit codes:** `0` on a preview or a completed import, `1` for a usage error, an unreadable file, a file with no company or role column, or a date column that mixes both orders. Under `--confirm` the exit code is `merge-tracker.mjs`'s, or `1` when the tracker has no `URL` column and the file has links, or when merge left a row unapplied.

---

## reeval-candidates

Lists tracker rows that were scored against older candidate evidence. A row's score is fixed when the role is evaluated, while the primary sources the evaluation read keep changing (`expand` adds proof points, `add` adds a project, the profile gains a target). This script compares each row's last evaluation date with the last change to `cv.md`, `article-digest.md`, `config/profile.yml` (through `getProfilePath()`, so `CAREER_OPS_PROFILE` is honored) and `modes/_profile.md`, all under the data root, and lists the rows that predate it, oldest evaluation first, with the source(s) that changed after each one.

- **When a source last changed:** the committer date of the last commit that touched it, when the file is tracked in the git repository that contains it and has no uncommitted changes. Otherwise (no git, an untracked or gitignored file, which is the default layout, or uncommitted edits) the file's mtime, labelled `mtime` because it is approximate: a copy, sync, restore or checkout moves it without changing the content.
- **When a row was last evaluated:** the latest of the Date column (which `merge-tracker.mjs` rewrites on a re-evaluation), every `Re-eval YYYY-MM-DD` marker in Notes, and the header date of each linked report (the first bold header field holding an ISO date, in any label language), falling back to the date in the report filename. The latest wins because a re-evaluation writes its score through to the row. A report link to a missing file is flagged and the row is still dated from the tracker; a row with no readable date at all is listed under `undated`.
- **Rule:** a row is listed when a source changed on a later calendar day than its evaluation date. A change on the same day is not listed, since the evaluation date has no time of day.
- **Statuses:** `--status` (default `Evaluated`; any canonical state from `templates/states.yml`, comma-separated). Applied, Rejected, Discarded and the rest are checked only when asked.

Read-only and zero-LLM: it never re-evaluates a row and never writes the tracker, a report or any other file (its `git status` runs with `--no-optional-locks`, so not even the index is refreshed). To refresh a score, evaluate the posting again; the merge updates the row in place.

```bash
node reeval-candidates.mjs                          # JSON (sources, candidates, undated)
node reeval-candidates.mjs --summary                # human-readable table
node reeval-candidates.mjs --status Evaluated,Applied
node reeval-candidates.mjs --tracker path/to/applications.md
```

**Exit codes:** `0` on a report (a missing tracker or missing sources yield an empty result with a warning), `1` unrecognized flag, `2` invalid `--status` value or `--json` together with `--summary`.

---

## update:check

Checks whether a newer career-ops release is published. Changes merged to `main` between releases never report an update: `update` installs the release, not `main`. Outputs JSON to stdout:

```bash
npm run update:check
```

Possible JSON responses:

| `status` | Meaning |
|----------|---------|
| `up-to-date` | Local version matches remote |
| `update-available` | Newer version exists (includes `local`, `remote`, `target_ref`, `changelog`). With `--channel main`, also reported when system files differ from `main`, when the comparison with `main` fails, or when main's commit cannot be resolved, and it carries `reason` |
| `dismissed` | User said no to this release (`update-system.mjs dismiss --version X.Y.Z`); a newer release reports again |
| `offline` | Could not reach GitHub (carries `detail`: what failed and why). With `--channel main`, both curl sources and a `git ls-remote` fallback failed |
| `no-remote-version` | GitHub answered without a usable `career-ops-vX.Y.Z` release (with `--channel main`, may carry `detail` when the git fallback reached upstream but found no release tag) |
| `worktree-without-main` | Run from a linked git worktree while no checkout has `main` checked out (see **update** below) |
| `checkout-unreadable` | A git checkout whose commit git cannot read (git missing, no commit yet, or git refusing the directory, e.g. "detected dubious ownership"). Carries `detail`: the first line of the error. No version verdict, on either channel |

For `update-available`, `target_ref` names the offered release tag (`career-ops-v{remote}`) or `main`. The session prompt uses `changelog` only for the matching release tag. On `main`, the excerpt can describe a separate release, even one for `web/`.

`check --force` ignores a dismissal. `check --channel main` keeps the previous behaviour for installs that follow `main`: main's `VERSION` plus system-file drift. Its `reason` is the first that applies: `system-files-changed` when system files differ from `main` or when fetching `main` or comparing the trees fails, `version-changed` when the remote version is newer, and `main-commit-unresolved` when the lookup of main's commit failed in a git checkout, since `check` then cannot tell whether the install matches `main`.

The `local` field in the JSON output stays a bare semver string (e.g., `"1.32.0"`). A separate `local_sha` field is provided alongside it when the install is a git checkout — containing the short commit SHA (e.g., `"ae919b6f"`). For tarball installs without git metadata, `local_sha` will be omitted. This lets a bug report identify the exact tree under test, not just the release name (two installs pulled days apart can share a version string while running different code — see #3203).

**`web`: whether `web/` is behind.** `web/` is its own release component (tagged `web-vX.Y.Z`) and a plain `update` never changes it (#3269), so an install keeps the `web/` it was cloned with until you ask for it with `--include-web` (see **update** below). That includes `web/scripts/scheduled-jobs-runner.mjs`, which a scheduled-scan service runs. `up-to-date`, `dismissed` and `update-available` therefore also carry a `web` object. It compares the `version` in the installed `web/package.json` with the one the target ships: `web/package.json` at the release tag, or at `main` with `--channel main`. `status` still describes the core only.

| `web.status` | Meaning |
|---|---|
| `absent` | No `web/` in this checkout. Nothing to compare, and nothing is fetched |
| `current` | Same version as the target (`local`, `remote`, `ref`) |
| `stale` | Older than the target. `check` also prints a notice on stderr naming `apply --include-web --confirm`; stdout stays one JSON line |
| `ahead` | Newer than the target, as in a checkout ahead of the release |
| `unknown` | One side's version could not be read (missing or unparseable `web/package.json`, or the target's could not be fetched). `detail` says which. Never treated as stale |

The comparison is by web release version, so on `--channel main` a `web/` that matches main's web version but predates commits made since that web release reads as `current`.

To bring a stale `web/` up to date, run `node update-system.mjs apply --include-web --confirm` (see **Updating `web/` too** under **update**). Pass `apply` the same `--channel` you passed `check`: after `check --channel main`, a command without the flag installs the latest release (or whatever `CAREER_OPS_UPDATE_CHANNEL` names), not the `main` this `web` object was compared with. The flag overrides the variable. It updates the core as usual, then replaces `web/` as one unit, installs, builds and restarts the dashboard service if it was running. An interrupted `web/` update is reported on stderr too, with the `recover-web` command that restores it; stdout is unchanged.

The manual steps below do the same without the updater, for example with an installed updater from before `--include-web`. Run them in the checkout `check` reported on. That is the checkout you ran `check` in, including a linked worktree that has `main` checked out. The one exception is a linked worktree on another branch: `check` redirects from there to the checkout that has `main` (see **update** below), so run the steps in that checkout. With `CAREER_OPS_UPDATE_IN_WORKTREE=1` set, `check` reports on the worktree itself. The steps replace any change you made under `web/`. Use `refs/heads/main` in place of the tag if you follow `main`:

```bash
git fetch https://github.com/career-ops-hq/career-ops.git refs/tags/career-ops-vX.Y.Z \
  && git restore --source=FETCH_HEAD --staged --worktree -- web/ \
  && git commit -m "chore: update web/ to career-ops-vX.Y.Z" -- web/
```

The `&&` stops at the first failure: after a failed fetch, `FETCH_HEAD` may still name an older fetch, and restoring from it would install the wrong `web/`.

Then, if the web app runs as a service, `node web/scripts/web-service.mjs restart`: it reinstalls and rebuilds before serving (see `web/README.md`). Otherwise, stop the web app if you started it by hand (`npm start` in `web/`, or `npm run ui` from the repository root), run `npm ci && npm run build` in `web/`, and once both succeed start it again with `npm start`. If you only use `npm run dev`, `npm ci` is enough.

**Exit codes:** `0` always.

---

## status

Prints the installed version to stdout — a quick human-readable alternative to parsing `check` JSON.

```bash
node update-system.mjs status
```

Example output:

```
career-ops v1.32.0 (ae919b6f)
```

On a tarball install with no git metadata the short SHA is omitted:

```
career-ops v1.32.0
```

**Exit codes:** `0` always.

---

## update

Applies the upstream update. Creates a timestamped backup branch (`backup-pre-update-<version>-<YYYYMMDDTHHMMSSZ>`), fetches the latest published release from the canonical repo (`--channel main`: main's tip instead), checks out only system-layer files, runs `npm install`, and commits. The timestamp is derived from UTC ISO time with separators and milliseconds removed (for example, `backup-pre-update-1.8.1-20260608T071302Z`). User-owned files (`cv.md`, `config/profile.yml`, and files in `data/`, `reports/`, `output/`, and `jds/`) are preserved; only the system-owned scaffold files listed in `DATA_CONTRACT.md` may be replaced: the exact `.gitkeep` files, and the `README.md` in `documents/`, `interview-prep/sessions/` and `writing-samples/`. Each current-format backup has an internal paired target ref at `refs/backup-pre-update-target/<backup-branch>` so rollback can identify files introduced by that update. Target refs are retained while their backup branch exists; a later update prunes only paired refs whose backup branch was deleted. A run to the same target that starts from the very commit an earlier run left (its core commit, or the `web/` commit `--include-web` made on top of it: the retry after an updater that predates the flag, or the same command run again) is linked to that run's backup (`refs/backup-pre-update-continues/<backup-branch>/<earlier-backup-branch>`, found through `refs/backup-pre-update-installed/<earlier-backup-branch>`, or, when that ref was never written, through the `Career-Ops-Update-Target: <commit>` line in the core commit's message), and `rollback` follows the link back to the state before the first run; these refs are pruned with their backup branch too. When git fails while `update` looks for that earlier run, it stops before the new backup becomes a rollback point. The backup becomes one only when `update` is about to write its first file, so `rollback` passes over an update whose target was refused, and one that failed later and put everything back, when an earlier backup has a paired target ref. When none has one (they were made by an updater from before these refs, or there are none), `rollback` takes the newest backup branch, which can be that attempt's own. An update that timed out, or left anything changed, stays a rollback point: `rollback` returns the system files to their state before it, or, for a run linked to an earlier one, before the first run. After a finished update, only the newest 3 of these timestamped backup branches are kept and older ones are deleted. The exception is rollback: when none of the newest 3 has a paired target ref and an older one does, cleanup also keeps that older backup, because it is the one `rollback` restores. A branch with any other name, or one checked out in a worktree, is never deleted, and a failed cleanup prints a warning without failing the update.

A system file this install has changed is not replaced. `update` lists it, tries to save a `.bak` copy beside it, and keeps your version, which then stops receiving upstream changes. `--force` replaces it with the upstream version. The updater's own files are the exception: `update` must run the new versions of those, so it always replaces them and leaves your version only in the `.bak`. If a `.bak` cannot be written, `update` says so next to the file and continues, so with `--force` that file is replaced without a copy. See "The Rule" in `DATA_CONTRACT.md`.

```bash
npm run update
```

When confirming a session offer, pass the `target_ref` returned by `check`, for example `node update-system.mjs apply --confirm --expect-ref career-ops-v2.0.0`. The updater resolves the configured channel as usual. If it now points to a different release tag or the channel changed, it stops before creating a backup. Run `check` again and ask for fresh confirmation. The optional `--expect-ref` compares only the release tag or branch name (`main`). Use `--expect-sha` to verify a specific commit.

**From a linked git worktree** (the default session layout of agents such as Claude Code), `check`, `update`, `rollback`, `dismiss` and `recover-web` re-run themselves in the checkout that has `main` checked out, so the update is committed to `main` rather than the worktree's throwaway branch. Afterwards, `git merge main` inside the worktree picks it up. If no checkout has `main`, or that checkout has uncommitted changes to tracked files, `update` and `rollback` refuse without changing anything. Set `CAREER_OPS_UPDATE_IN_WORKTREE=1` to update the worktree's own branch instead.

**One update at a time.** `apply`, `rollback` and `recover-web` hold `.update-lock` in the checkout while they run; a second one stops with `Update already in progress`. The lock names the processes holding it and the machine. When none of them is running any more (the update was killed, or the machine stopped), the next update removes the lock itself and says so. A lock whose process still runs is never removed. One written by an updater older than this, or on another machine (a checkout on a shared drive), names nothing the updater can check: delete `.update-lock` by hand once you are sure no update is running. Process ids are only checked on the same machine name: a checkout shared between two systems that report the same name (WSL and Windows on `/mnt/c`, a container sharing the host's name on a bind mount) should not run updates from both at once.

**Updating `web/` too (`--include-web`).** A plain `update` leaves `web/` as it is and, when the target ships a newer web version, says so. To update it as well, ask for it explicitly:

```bash
node update-system.mjs apply --include-web --confirm
```

It takes the same channel as a plain `update`: pass the same `--channel` as the `check` that reported the stale `web/`.

**From an install whose updater predates `--include-web`, run it twice.** The installed updater starts every update, and an older one does not know the flag, so it cannot hand it on. The first run updates the core only and ends with `web/ was not updated … The updater that started this run predates --include-web`. That run also installs the new updater, so the same command run a second time updates `web/`. Nothing is lost in between: the first run leaves `web/` as it was.

`--include-web` without `--confirm` is refused like any unconfirmed update, and nothing but the command line can request it (an environment variable cannot). After the core update is committed, `web/` is replaced with the tree of the same commit the core came from, as one unit and in a commit of its own (`chore: auto-update system files to vX.Y.Z: web/ A -> B`). It is never merged file by file, so `web/` never holds files of two versions:

- **Local changes defer it.** A tracked file under `web/` that you changed (uncommitted, staged, or committed by you) and that the target ships differently, or an untracked file where the target ships one, cannot be kept without mixing versions. Staged content counts on its own: a file staged one way and left on disk as the target ships it still defers the update, since replacing `web/` resets its index entry. A deletion counts only when it is staged (`git rm`): a tracked file that is only missing from disk does not defer the update, and comes back if the target ships it. So does a file under `web/` marked `assume-unchanged` or `skip-worktree`, since git cannot say whether you changed it. `web/` is then left exactly as it is, the files are listed, and the core update still stands (exit `4`). Commit them elsewhere or remove them, then run the command again. There is no `--force` for `web/`.
- **Your other files under `web/` are kept**: untracked and ignored files such as `web/.env.local` move into the new tree. They are listed again once the scheduled-scan locks are held, the dashboard is stopped and the new tree is checked out, just before they move, so a file written while the update was waiting goes along too. An edit to a tracked file made in that time, or a new file where the target ships one, undoes the update before anything moved, as it would have stopped it at the start. A file written after that, while the update runs, stays with the old tree, in a run folder that is kept and named (see **Files you write meanwhile** below). Install and build output written in that time is not kept: it is deleted with the old tree like the rest of that output, unless a declaration of yours covers it (`DATA_CONTRACT.md`: the path itself, or a directory it is in), which keeps the folder like any other late write. An ignored file at a path the new tree ships is saved under `<git-dir>/career-ops/web-update/saved/<run>/`. Here and below, `<git-dir>` is the checkout's git directory, which `git rev-parse --absolute-git-dir` prints: `.git` in an ordinary checkout, but a folder under the main checkout's `.git/worktrees/` in a linked worktree, where `.git` is a file. Install and build output (`node_modules/`, `.next*/`, `out/`, `dist/`, `.turbo/`, `next-env.d.ts`, `*.tsbuildinfo`) stays with the old tree, which is kept until the update finishes so a failure can put it back without a network, and is deleted with it afterwards. A path you declared as yours in `config/local-paths.txt` is the exception to both: where it sits inside that install or build output (at any depth, tracked or not, ignored or not), is an ignored file at a path the new tree ships, or is a tracked file the target changes or removes, the update defers like a local change (exit `4`), lists it, and leaves `web/` as it is until you move it out of there or remove the declaration. A declaration that cannot be read, or a declared path that cannot be looked at, defers it too.
- **Install and build.** `npm ci` (from `web/package-lock.json`) and `npm run build` run in the new `web/`, through the dashboard service's own prepare step, so the service finds them current. A failure in either, or in any step before it, puts the previous `web/` back with its own dependencies and build and undoes the `web/` commit (exit `4`). Budgets: `CAREER_OPS_WEB_INSTALL_TIMEOUT_MS` and `CAREER_OPS_WEB_BUILD_TIMEOUT_MS` (15 minutes each).
- **Services.** If the dashboard service (`node web/scripts/web-service.mjs install`: launchd, `systemd --user` or Task Scheduler) is running, it is stopped before the swap and started again afterwards, on whichever `web/` is then in place. One that is installed but stopped stays stopped, and no service is ever installed, enabled or removed. The service has one name per user, so the one installed may run another checkout's `web/`: the updater reads the folder its definition runs in, and leaves another checkout's dashboard alone (it says so). On macOS it also reads the folder of the job launchd has loaded, which is the plist as it was when loaded: after an interrupted install the two can differ. Another checkout's loaded job is left alone even under a plist that names this checkout, and this checkout's loaded job under a plist that names another defers the update, since a stop could not be followed by a start. A launchd that does not answer, or does not give the loaded job's folder, defers the update too, whichever checkout the plist names: the plist is what an install wrote, not what launchd loaded, so it does not say whose dashboard the loaded job is (the update names the `bootout` command for a job that is this checkout's, and that command stops the job by its shared name, whoever installed it: the `arguments` that `launchctl print gui/$(id -u)/io.career-ops.web` lists name the `web/scripts/web-service.mjs` of the checkout that did, so read them first and leave another checkout's job alone; the run after that `bootout` finds the dashboard stopped and does not start it, so start it afterwards with `node web/scripts/web-service.mjs install` in this checkout). The service's name is shared, and no service manager stops a job only if it still runs a given folder, so do not install the dashboard from another checkout while an update or `recover-web` is running here: a stop issued just after such an install would reach the other checkout's dashboard. On Linux that definition is the unit the `systemd --user` manager has loaded (`systemctl --user show`), not a file under the shell's `XDG_CONFIG_HOME`, since the manager acts on what it loaded. A state it cannot read (the service manager does not answer, including a `systemctl --user` that cannot reach the manager) defers the update rather than count as stopped; a machine without systemd has no service to stop. On macOS the same goes for a plist that cannot be read, and for a dashboard job launchd still has loaded after its plist was deleted (it keeps running until `launchctl bootout` or the end of the session): the update defers and names the `bootout` command, since nothing says which `web/` that job runs and nothing could start it again. With no plist, only launchd's own "no such job" (or no such session) counts as no dashboard; a query that times out or fails any other way defers too. Should the update be killed after `web/` is settled but before the service starts again, `<git-dir>/career-ops/web-update/restart-pending.json` remembers it, and `recover-web` (or the next `--include-web` run) starts it. A start counts as made once the service manager reports the service running (launchd's `state = running`, systemd's `active`, a running task). That is the manager's word for the service's own process, which installs and builds when it has to before it serves, and tries again after a failed start: it does not say the dashboard answers, so open the dashboard after an update to see that it does. If it does not, `node web/scripts/web-service.mjs restart` starts it again, and its log says why it failed. A scheduled scan that is running defers the update (`CAREER_OPS_WEB_LOCK_WAIT_MS`, default 10 seconds, is how long it waits for one to finish); while `web/` is replaced the scan runner's lock is held (its store's folder is created for it if no scan has run yet), so a scan due meanwhile waits for the next tick. The scan job is read again once its locks are held, so one installed again on another store while the update waited is covered, and the first store's lock is kept as well for a tick already started on it. The job's command names the store as it was resolved when the job was installed, but the scan runner resolves its store again each time it starts, from the path variables it is started with and, with none set, from the checkout's `.career-ops-data` marker as it is then. So the store that runner would use now is resolved the same way and locked as well, with the variables pinned into the command and, under those, the ones its scheduler hands it: `CAREER_OPS_ROOT`, `CAREER_OPS_DATA_DIR` or `CAREER_OPS_SCHEDULED_JOBS_PATH` lines above the job in the crontab, a plist's `EnvironmentVariables`, and on macOS the environment launchd reports for the loaded job. A marker changed since the install, or an update run under a `CAREER_OPS_DATA_DIR` of its own, is covered that way. The locks are for the job, the variables and the marker as they were read when the locks were taken, and nothing ties the runner to them afterwards: until the update or `recover-web` has ended, do not change `.career-ops-data`, the crontab's path variables or the scan job, or a scan can start on a store that is not locked. If that store cannot be resolved, the update defers. On macOS the store of the scan job launchd has loaded is locked too when it is not the plist's, which is what an interrupted scan install leaves. Only launchd's own "no such job" counts as no loaded job: a query that fails, or a loaded job whose command names no store, defers the update (and makes `recover-web` wait), because which lock a scan would take cannot be told. One installed again while `web/` is being replaced is not: leave the scan installer alone until the update ends. If the service does not start again after a good build, `web/` stays updated and the update says so (exit `4`); once the cause is fixed, start it with `node update-system.mjs recover-web`. That loads the service's definition again where the update unloaded it (launchd's `bootout` on macOS), which `node web/scripts/web-service.mjs restart` cannot: it only restarts a job the manager still has.
- **Interrupted.** Each step is recorded in `<git-dir>/career-ops/web-update/journal.json` before it runs. If the update is killed (or the machine stops) part way, `check` reports it on stderr, and `update` and `rollback` refuse to start until `node update-system.mjs recover-web` has restored the `web/` you had before, or kept the new one if it was already installed and built (see **recover-web**). The journal is synced to disk before each step, so a power loss leaves a whole journal or one recovery refuses to act on, never a mix.
- **Files you write meanwhile.** The previous and the failed `web/` trees wait in `<git-dir>/career-ops/web-update/<run>/` until the update ends. If either holds a file that is in neither version (one you wrote or edited under `web/` while the update ran, or between a crash and `recover-web`), that directory is kept, and the update names it and an example file, instead of deleting it. Move what you want back into `web/`, then delete the directory. Install and build output (`node_modules/`, `.next*/` and the rest of the list above) does not count as such a file, whoever wrote it, except what a declaration of yours covers, matched as it is when the update is planned.
- **Commits made meanwhile.** The `web/` commit is made only if `HEAD` is still where it was when the update started. If you commit while `npm ci` or the build runs and that step then fails, the previous `web/` files are put back but `HEAD` is left alone: the `web/` commit stays in history, the output names it, and `git revert <commit>` drops it.
- **Staging meanwhile.** The update records what the index holds under `web/` before it looks at anything, and sets the index's `web/` entries to the new commit only under git's own `index.lock`, after checking they are still what it recorded. Anything staged under `web/` since stops the `web/` commit and undoes the update, with your entry still staged; a `git add` while that lock is held is refused by git, as with any git command writing the index. A `web/` you staged yourself before the update is left as it was if the update is undone.
- **Commit hooks and signing.** The `web/` commit goes through the repository's `pre-commit`, `prepare-commit-msg`, `commit-msg` and `post-commit` hooks (hook files, `core.hooksPath`, and hooks defined in git config with `hook.<name>.event`), in the order `git commit` runs them, and is signed when `commit.gpgSign` is set. A hook that fails stops the commit, and the update is undone. So does a `pre-commit` hook that changes the files being committed, staged or not, since `web/` is taken from the target unchanged. Running the hooks needs git 2.36 or later; with an older git and any of those hooks present, `web/` is not updated (update git, then run the same command again).
- **Where it does not run.** While a merge, cherry-pick, revert or rebase is in progress. On a branch other than the default one, where the core update is staged but not committed, `web/` waits too (add `--commit-on-branch` to commit both there). From an older installed updater it takes two runs (above). A `web/` that exists but is not tracked by git, or a git directory on another filesystem than the checkout, defers the update.
- **Not detected:** a dashboard you started by hand (`npm start` or `npm run dev` in `web/`, or `npm run ui`). Stop it before updating `web/` and start it again afterwards. On Windows, a file under `web/` held open by another program makes the swap fail after a few retries; the update is then undone and `web/` is as before. On Windows the dashboard task's state comes from PowerShell's `Get-ScheduledTask`, which reads the same in every system language; when it cannot be read (PowerShell missing or refused), the update defers rather than guess that the dashboard is stopped.
- **Scheduled scans on another data directory:** the scan job keeps the `CAREER_OPS_ROOT`, `CAREER_OPS_DATA_DIR` and `CAREER_OPS_SCHEDULED_JOBS_PATH` it was installed with, which may differ from the shell running the update. The update reads the job's store from the job itself (the launchd plist, the crontab line, or the Windows task's arguments) and holds that store's runner lock as well as its own. An installed job whose store cannot be read makes the update defer, since a scan might be running; reinstalling the job with `web/scripts/install-scan-schedule.sh` or `.ps1` rewrites it in a form the update reads. Not seen: a scan that was already running when you reinstalled the job for a different store. It holds the old store's lock, which neither the job nor this shell names any more, and the installer does not wait for it. After moving the job to another store, let a running scan finish before you update `web/`.

`rollback --include-web --confirm` does the same in reverse (see **rollback**).

**Exit codes:** `0` success, `1` lock conflict or safety violation, `3` the update was applied but `npm install` failed (run `npm install`), `4` the core update was applied but the `web/` update you asked for was not completed: deferred, undone after a failure, the dashboard service did not start again, or the target's own updater predates `--include-web` and so left `web/` as it is (the output says which). An installed updater from before exit code `3` reports that case as `1`, after its own "self-reexec failed" lines.

---

## rollback

Restores system-layer files from the most recent backup branch created during an update. Rollback prefers the newest timestamped branch matching `backup-pre-update-<version>-<YYYYMMDDTHHMMSSZ>` that has a paired target ref (see **update**), takes the newest one when none has, even if an update that was refused or undone left it, and still accepts legacy `backup-pre-update-<version>` branches for older installs. When a newer backup has a paired target ref too (the backup it restores was reached through a link, or an update in another checkout of the repository made one meanwhile), rollback first records the one it restores again, right before it writes the first core file: a new backup branch with the current time, for the same commit and the same target, written together or not at all. Nothing is removed. If the rollback is cut short once the backup's own updater is back, plain `rollback` then restores the same commit, also with an updater that does not know `rollback-pinned` or the links between runs, except one from before 1.9.0: that one picks the backup whose commit has the latest date, which can be another; files already restored count as uncommitted changes there (see `--force` below). The new branch counts toward the newest 3 a later update keeps.

Rollback does not keep local edits the way `update` does. It checks the backup's version of each system file out over the one on disk, apart from paths it reports as unsafe and leaves alone. When a file it would overwrite or remove has uncommitted changes, rollback names those files and stops without changing anything. An update that `update` left staged off the default branch does not count: undoing it is what rollback is for, so a file still matching what the update staged goes through, while one edited since then blocks. Commit or stash them and run it again, or pass `--force` to roll back anyway: it first copies each of those files into a new directory, `.git/career-ops/rollback/<YYYYMMDDTHHMMSSZ>-<random>/`, at its repo-relative path, and prints where. Every forced run gets its own directory, so a later rollback never replaces an earlier one's copies. User-layer files are never touched.

```bash
npm run rollback
node update-system.mjs rollback --force
node update-system.mjs rollback --include-web --confirm
node update-system.mjs rollback --expect-backup <commit> --expect-head <commit>
node update-system.mjs rollback-pinned --expect-backup <commit> --expect-head <commit>
```

`--expect-backup <commit>` takes the full commit SHA of a backup branch (`git rev-parse backup-pre-update-...^{commit}`). Rollback then restores only a backup at that commit: if the one it selects under its lock is at another, because an update or a rollback ran in between, it refuses with exit code `1` and changes nothing. It pins the commit only, not the branch name or the target the backup is paired with (`refs/backup-pre-update-target/<branch>`, which decides the files rollback removes as the update's own): two backup branches at the same commit pass the same check, and rollback still picks between them by its own rules.

`--expect-head <commit>` takes the full commit SHA the checkout is on (`git rev-parse HEAD`). Rollback refuses the same way when HEAD is another commit by the time it holds its lock. The update mode passes both, so that its question about restoring `web/` and the rollback are about the same backup and the same current `web/`. Each flag is accepted once; a repeated one is refused. Both flags come with `--include-web`: an updater from before it ignores all three. `rollback-pinned` is the same rollback with both flags required. An updater from before it prints its usage, exits `1` and changes nothing, so a caller that needs the flags checked uses this command.

A plain rollback leaves `web/` as it is. When the backup's `web/` differs, it says so and names `rollback --include-web --confirm`, unless the updater it restored predates that flag. `rollback --include-web --confirm` restores the backup's `web/` with the same one-unit replacement, install, build and service handling as `update --include-web` (see **update**), and does so before the core files: restoring them can put back an updater without `recover-web`, so `web/` is settled while this one is installed. A dashboard service that was running is therefore started again on the restored `web/` before the core files are restored: until the rollback ends it runs against the core being replaced, and if the core part then stops (a file edited meanwhile, a failed checkout) it keeps running that way until the same command is run again. A scheduled scan that ticks in that interval does the same: the scan lock is held while `web/` is restored, not while the core is. That pairing, a `web/` older than the core, is the one every install has after an update without `--include-web`. A backup with no `web/` is reported and leaves `web/` as it is (exit `4`): the updater does not remove one. Exit `4` also covers a `web/` that was restored while the dashboard service did not start again, and a backup whose updater has no `recover-web` while `web/` is not settled: the core is then left as it is, so the same command can be run again (or a plain `rollback` restores only the core). A plain `rollback` to such a backup while a dashboard start is still owed prints the steps to make that start by hand: they first check whose `web/` the dashboard service runs (on macOS the job launchd has loaded, and the plist only when none is loaded), and the record is removed only once that check and the service's state both hold. When the `web/` step leaves its update journal in place (the journal could not be removed, or the restore did not finish), rollback leaves the core as it is and exits `1`: run `recover-web`, then the same command again. A system file edited while `web/` was rebuilt is not overwritten without `--force`, which saves a copy first (again for a file `--force` had already saved and that was edited once more). Without `--confirm` that flag is refused before anything changes.

**Exit codes:** `0` success, `1` no backup branch found, uncommitted changes to files rollback would overwrite (without `--force`), `--include-web` without `--confirm`, an interrupted `web/` update not yet recovered, a `web/` step that left its update journal in place (the core is left as it is), git error, or a failed `npm install` after the files were restored (rollback reinstalls so `node_modules` matches the restored `package.json`; run `npm install`), `4` with `--include-web`, one of: the core was rolled back but `web/` was not restored (deferred or undone, as for **update**); `web/` was restored but the dashboard service did not start again; or the core was left as it is because the backup's updater has no `recover-web` and `web/` is not settled.

---

## recover-web

Finishes what an interrupted `update --include-web` (or `rollback --include-web`) left. It reads `<git-dir>/career-ops/web-update/journal.json` (`<git-dir>` is what `git rev-parse --absolute-git-dir` prints: `.git` in an ordinary checkout, and a folder under the main checkout's `.git/worktrees/` in a linked worktree), puts the `web/` from before that update back from what is on disk (the old tree is kept until an update finishes), undoes the `web/` commit if that update made one, and starts the dashboard service again if that update had stopped it. The core files, and the core update the interrupted run committed, are not changed. It needs no network and installs nothing. An update that had in fact finished and was only interrupted while cleaning up is cleaned up instead. If that update was killed while holding `index.lock` (only for the moment it sets the index's `web/` entries), it removes that lock first. The update writes the lock into its journal before git can see it, as a file under a second name of its own (`career-ops-index-lock-*` beside the index) that it keeps for as long as it holds the lock, so a kill at any point leaves a lock recovery can find. Recovery removes `index.lock` only while it and that second name are the same file, which a lock another git command has taken since never is. The comparison and the removal are two steps, and no filesystem call makes them one, so do not remove `index.lock` by hand while an update or `recover-web` is still running in the checkout: wait for it to exit, which is also when its message tells you to. Any other `index.lock` it finds while the journal still records the update's lock is left where it is, and recovery stops there with the journal kept, rather than report a recovery that leaves git unable to write the index: let a running git command finish, or remove the file if none is running, then run `recover-web` again. That includes a lock the update took on a filesystem without hard links, where there is no second name and so no proof that the lock is its own. A journal whose lock record names anything but this checkout's index lock (the path git gives for its index, plus `.lock`), and beside it a name the updater makes, is refused with nothing removed. With no journal left, but a dashboard service an earlier run stopped and was interrupted before starting again (`restart-pending.json` beside the journal), it starts that service and nothing else. That record names the start that is owed, not the service as it was installed then: if you have since reinstalled the dashboard from this checkout and stopped it yourself, `recover-web` (or the next `--include-web` run) still starts it once, and you stop it again. The record goes as soon as the updater sees the service running, so running `recover-web` right after the update that left it avoids this. If that service is no longer installed, or the per-user service now runs another checkout's `web/` (which is left alone), there is nothing left to start: the record is removed, and the output says that nothing was started (not that the service is running).

```bash
node update-system.mjs recover-web
```

Run it before anything else once an update was interrupted. Until it has run, nothing but the updater itself waits for it: a login can start an installed dashboard service, and a scheduled scan can tick, on a `web/` that is only partly replaced. `recover-web` stops the dashboard and waits for a running scan before it restores the files, but it cannot undo what either did meanwhile, so do not leave an interrupted update for later.

**In a linked git worktree, recover where the update ran.** From a worktree on another branch, `recover-web` re-runs in the checkout that has `main`, like `update` (see **update**). If the interrupted update ran in the worktree itself, with `CAREER_OPS_UPDATE_IN_WORKTREE=1`, set the variable again for the recovery: `CAREER_OPS_UPDATE_IN_WORKTREE=1 node update-system.mjs recover-web`. Without it, recovery looks in the `main` checkout and can report nothing to recover, while the worktree keeps its journal and its dashboard stays stopped.

**Nothing moves while `web/` may be in use.** Before restoring, `recover-web` holds the scheduled-scan locks the update holds, stops the dashboard service if it is running (one that came back on its own after a reboot, say) and starts it again afterwards, and checks that no process of yours is working in `web/` or in the update's run folder: an `npm ci` or build the interrupted update started (they can outlive an updater that was killed on its own), or a dashboard started by hand. Processes are read from `/proc` on Linux and with `lsof` on macOS and other systems. If a scan is running, a process is working in `web/`, the service will not stop, or the service's state or the process list cannot be read, it stops before moving any file and says which. The service is left as it was, with one exception: where the interrupted update had got as far as carrying your files out of `web/` (or replacing it), a dashboard that `recover-web` stopped stays stopped, because `web/` may not be a tree it should run on, and the refusal says so. That goes by the step the update had recorded, so it also holds for an update stopped just before that step's first file moved. Run `recover-web` again once the cause is gone: it restores `web/` and then starts the dashboard. On Windows no process list is read: Windows refuses to rename a folder that a running program has as its working directory, so the restore's first step fails there and nothing is moved. Cleaning up after an update that had finished leaves `web/` alone, so it checks only the run folder and does not stop the dashboard.

**Folders it keeps.** A run folder is deleted only when its journal names it and it holds nothing but the two `web/` versions and their install and build output. It is kept, and named, when it holds a file in neither version, a file that was carried out of `web/`, or the only copy of `web/` (when `web/` is missing). Run folders with no journal are never deleted: `recover-web` lists them.

Afterwards, run the same update again. An update interrupted after the new `web/` was installed and built is finished instead: the new `web/` stays and only what the update left is cleaned up. If `HEAD` moved on from the `web/` commit since, the files are still put back, `HEAD` is left alone, and the output names the commit to revert. A journal that cannot be read, or whose fields are missing or not ones the updater writes (a path outside `web/`, a ref that is not a commit id, no record of whether `web/` existed), is reported with its path and left in place, with nothing renamed or deleted: compare `web/` with `HEAD` (`git status -- web/`), and delete the journal once `web/` is right.

**Exit codes:** `0` recovered, or nothing to recover; `1` lock conflict, an unreadable journal, a scan, service or process that may be using `web/` (or whose state cannot be read), a restore that failed, or a dashboard service that did not start again (fix the cause, then run `recover-web` again: the start stays on record until it is made).

---

## update:test

Developer check for the updater, not a job-search command. Runs the source-level migration safety tests in `updater-migration-tests.mjs`: an older installed updater must be able to fetch newly introduced system paths without touching user data.

```bash
npm run update:test
```

---

## liveness

Tests whether job posting URLs are still live. Two rungs: a zero-token API check first (`liveness-api.mjs` — Greenhouse, Lever, Ashby, Workday, LinkedIn), falling back to headless Chromium (`liveness-browser.mjs`) for everything else or when the API is inconclusive. The browser rung detects expired patterns (e.g. "job no longer available"), HTTP 404/410, ATS redirect patterns, and apply-button presence, and supports multi-language expired patterns (English, German, French).

Many ATS are single-page apps that render the posting after the HTML has loaded, so the browser rung reads the page straight away and again every 250 ms until the verdict is decisive, giving up after 4 s; a page that still has no recognised apply control or still shows too little text at that point keeps that verdict. Same-origin iframes are read on every pass as part of the page, since iCIMS renders the whole posting inside one, and so is an iframe on another origin whose own address names the posting (an embedded Ashby or Greenhouse application form); controls inside open shadow roots count too; if the poll gives up while such a frame is present, the check waits up to 6 s more for the frames to fill and reads the page once more. A page with no text at all by then reads `uncertain` (`empty_page`): it shows no posting, no closure notice and no error page. A page with a little text but no closure notice reads `uncertain` too (`insufficient_content`). A posting whose own host has no usable address reads `uncertain` with the DNS outcome as its code: `dns_no_addresses` when the lookup returns nothing, `dns_sinkhole` when a DNS filter answers `0.0.0.0`, `::` or an address in `192.0.0.0/24` (NordVPN's Threat Protection). Neither proves the posting is gone, since an outage or the user's own filter looks the same, so `scan --verify` keeps it; a host that resolves into private space reads `blocked_host`, which `--verify` records for good.

The LinkedIn rung reads the guest posting endpoint, which returns the rendered posting as HTML and answers HTTP 200 for closed postings as well as live ones. Liveness therefore comes from two independent signals in the body — the "No longer accepting applications" banner and the apply control — and the rung only concludes when they agree: banner without apply control is expired, apply control without banner is live, a body carrying both or neither is `uncertain`. That `uncertain` is final rather than a fall-through, because a headless fetch of `linkedin.com/jobs/view/{id}` lands on a generic search page rather than the posting, so the browser rung has nothing better to offer. The endpoint is unauthenticated and rate-limited, so the rung spaces its own requests.

Per-job ATS endpoints (Greenhouse, Lever, Workday) treat a 200 as proof the posting is live; Ashby's public API is org-level (the whole job board), so that rung parses the board and confirms the specific job id is still listed. A definitive 404/410 from any ATS API is authoritative and short-circuits the browser check entirely — zero tokens, no browser launch.

Workday answers a withdrawn posting with a 403 whose body carries `errorCode: "S22"` ("permission denied"). That exact body is authoritative the same way a 404 is; any other 403 — a bot wall, or a different Workday error code — stays inconclusive and falls back to the browser.

```bash
npm run liveness -- https://example.com/job/123
npm run liveness -- https://a.com/job/1 https://b.com/job/2
npm run liveness -- --file urls.txt
npm run liveness -- --no-fallback https://a.com/job/1   # stay fully headless (no headed retry on anti-bot walls)
npm run liveness -- --throttle=5000 --file urls.txt      # jittered wait between checks (rate-based WAFs)
npm run liveness -- --no-record https://a.com/job/1     # check without writing the verdict to scan-history
```

Each URL gets a verdict: `active`, `expired`, or `uncertain` with a reason.

The headed retry on an anti-bot wall runs only when the site's `robots.txt` permits the path (`robots-check.mjs`, #5776). It is read once per host per run, as `career-ops`, and it fails closed: only a policy that allows the path, a 404/410 or an empty file lets the retry run, while a 401/403, 5xx, timeout, unresolvable or private host, or a 200 that is not a robots.txt skips it. A skipped retry keeps the headless `uncertain` verdict, with `(headed retry skipped: robots.txt …)` added to its reason, so it never turns a posting into `expired`. The first, headless request is not gated. `scan --verify --headed-fallback` applies the same gate.

An `expired` verdict is also written to `data/scan-history.tsv` as a `skipped_expired` row, so a posting confirmed dead stops resurfacing in the web "new matches this week" feed. Only URLs the history already knows get a row, and each gets one until it is relisted. An `uncertain` verdict writes nothing. That includes a short page with no closure notice, no 404/410 and no apply control (`insufficient_content`): it is usually a posting that has not rendered yet, so it reads `uncertain`, not `expired`. `--no-record` makes the run leave no trace.

**Exit codes:** `0` all URLs active, `1` any expired or uncertain.

---

## scan

Zero-token portal scanner. Runs configured local parsers for SSR/static career pages and hits ATS APIs (Greenhouse, Ashby, Lever) directly — no LLM tokens consumed. Reads `portals.yml` for target companies, outputs matching listings to stdout, and optionally appends to `data/pipeline.md`.

`--verify` checks new URLs through the shared liveness API rung first, with up to 10 concurrent checks and each provider's own rate limit. API verdicts need no browser; unsupported cases or API checks that return `null` fall back to sequential Playwright checks. An explicit `uncertain` API verdict, such as LinkedIn's ambiguous response, is final and does not fall through. Chromium is loaded and launched only when needed. `--throttle[=ms]` spaces browser checks, and `--headed-fallback` still retries browser challenges. If browser verification is needed but Chromium is unavailable, the scan fails with installation guidance rather than silently skipping verification.

`--rediscover-404` also recognizes authoritative API 404/410 verdicts: for a tracked company with a careers domain, it searches that domain and requires a confirmed live replacement before migrating the URL. Soft closure signals do not trigger rediscovery.

`scan_history.recheck_after_days` in `portals.yml` lets old `added` and `skipped_expired` URLs become eligible for recheck after the configured number of days. If absent, scan-history dedup keeps the historical behavior and dedups forever. Under the window a `skipped_dup` row lasts while any other scan-history row for the URL still pins it, whatever its own date, so a repeat sighting neither pins the URL nor restarts the clock. A `skipped_dup` row with no such row in scan-history ages out by its own `first_seen`, and a tracker or pipeline entry for that URL still pins it. A row in `pipeline.md` that was only ticked off lets go of its company and title together with its URL, so the job comes back once per window while the board still lists it. That holds only while no saved report names its URL and its company is not in the tracker at all; without a tracker file nothing comes back this way. Permanent invalid statuses such as blocked host and malformed URL remain permanent. The other writers of the pipeline apply the same window to the same history: `scan-ats-full.mjs`, `scan-dayforce.mjs`, and everything admitted through `lib/admission-gate.mjs` (`scan-interamt.mjs`, `scan-hn.mjs`, `openrouter-runner.mjs`, plugin ingest). Plugin ingest drops a posting `pipeline.md` already lists only while the gate still holds it, so a checked-off entry the window released comes back there too. These other writers go by the URL alone: a saved report, or a tracker row without that URL, does not keep the job away there.

`scan_history.dedup_include_location` (optional, opt-in, default off) adds the posting location to the company+role dedup key. Off, two postings that share a company and a title are one role however many cities they name — the collapse that keeps an employer with one req per city from leaking a city variant into the pipeline on every scan. On, `Staff Engineer — London` and `Staff Engineer — Dublin` stay two entries instead of the scan keeping whichever one the ATS returned first. Turn it on when eligibility is location-bound (work authorization, relocation, an office to be near): `location_filter` cannot discriminate between two cities it both allows, so the arbitrary survivor may be the city the user cannot legally take. A configured `location_filter.workplace_policy` turns the same split on unless `dedup_include_location` is false. Sources that record no location (a tracker without a Location column, a processed pipeline row) still seed a key matching every city, so a role already applied to never resurfaces city by city.

The location component is the canonical **set** of the places a posting names, not the provider's display string. That field is free text and is often not one place: live Greenhouse boards pack several into one value with `;`, `|`, `/` or the word `or`, sometimes mixing two separators in the same value, and several providers here (greenhouse, ashby, eightfold, gem, ibm, echojobs) fold a multi-site role's extra cities into the string themselves in whatever order the upstream array arrived. Keying that string verbatim is stable only while the order holds, so a re-ordered list would read as a new posting and re-enter the pipeline. Splitting on those separators, normalizing each place, deduplicating and sorting makes the key depend on which places a posting names rather than the order it names them in. `,` is not a separator - it delimits city from region inside one place.

When a provider reads the employer's requisition id from a dedicated ATS field (`Job.requisitionId`, e.g. SmartRecruiters `refNumber`), company+role dedup uses it the way it uses a Workday requisition: two postings with one title but different requisitions stay two entries, while an unknown requisition on either side keeps the duplicate. The id is recorded in scan-history (`requisition_id`), and tracker and pipeline rows pick it up from the scan-history row with the same URL, so the check also holds across runs.

`scan_history.dedup_include_language` (optional, opt-in, default off) keeps language versions of one posting apart. An employer can publish one requisition in more than one language (for example German and English) with the same title and location in each; off, the scan keeps whichever version the ATS returned first. On, two postings whose languages are both known (`Job.language`, recorded in scan-history's `language` column) and differ are not duplicates. A language code is reduced to its canonical language subtag with `Intl.Locale`, so `en-GB`, `en-US` and `en` are one language and so are `deu` and `de`; anything that isn't a language tag, such as a display name, is compared whole, ignoring case. Turn it on when you read several languages and want every version as its own row; to get one row per posting in the language you apply in, use `preferred_languages` (below). An unknown language on either side keeps the duplicate, so a provider that doesn't report a language behaves exactly as before. Where an ATS serves every version of a posting at one URL that differs only by a `language` / `lang` / `locale` param (Personio, Recruitee), the URL check is language-aware too: a seen row's language is its scan-history `language` column, else the param on its URL, else the version of this scan whose title matches the row's, else the posting's default-language version, which the provider returns first. While the switch is on, Personio requests the default careers page plus one page per further language, at most 5 per tenant, and skips any languages past that cap with a warning; while it is off, it returns one version per posting (its default language, or the one a `?language=` on `careers_url` asks for). Recruitee carries every translation in the offers response it already fetches, so the switch adds no request there: on, every translation comes back, the default one first, except one with no title or with the same text as a version already returned; off, each offer's default-language version (or the one a `?lang=` on `careers_url` asks for), or its top-level fields with no language when no translation matches them.

`preferred_languages` (optional, top-level, a list of language codes, best first) picks the version of a posting the scan keeps. It is an order of preference, not a filter: it never drops a posting, and a posting with no version in these languages comes back in its default language as before. Before its filters, `scan.mjs` orders each provider's jobs so that versions in a preferred language come first, best first, and everything else keeps the provider's order. With `dedup_include_language` off, the scan keeps one version per posting, the first it meets, so it keeps the version in the language that comes first in the list where the posting has one, and the default version otherwise; that is one row per posting however many languages the list names. With `dedup_include_language` on, every version is kept, in every language, and the preferred ones come first. Codes are compared the same way as above (`en-GB` = `en`). The language-aware URL check still reads the provider's own order, so the default-language-first rule it relies on is unaffected. Providers receive the list as `ctx.preferredLanguageRank(code)`, and those that return versions selectively return the preferred ones too: Personio requests one more careers page per preferred language that some posting has, at most 5 per tenant (none when the entry has its own `?language=`), and with `dedup_include_language` it requests the preferred languages first, best first, so the same cap of 5 skips the other languages (with a warning) before it skips a preferred one; Recruitee returns the preferred translations from the response it already fetches (none when the entry has its own `?lang=`). Providers that already return every version, such as SmartRecruiters, need nothing more. A version the scan's own dedup drops is counted under "Duplicates skipped" in the scan summary; a version the provider never returns, such as a Recruitee translation in a language that is not preferred, is not counted.

For custom SSR pages, configure a tracked company with `scan_method: local_parser` and a `parser` block. The parser can be written in JavaScript, Python, or any language available as a local executable. Company-specific parsers usually already know their source URL and only need to print JSON jobs to stdout:

```yaml
parser:
  command: node
  script: local/example-company-jobs.js
  format: jobs-json-v1
```

Use `args` only for reusable parsers that intentionally accept runtime parameters such as `{careers_url}` or `{company}`.

The script must resolve inside the repo root or the data root's `local/` folder (security boundary in `providers/local-parser.mjs`). Keep a private, non-contributed parser in `local/`: gitignored in a checkout, so it is never staged, and under the data root in a Claude Code plugin install, where a plugin update replaces the code root. `portals.yml` itself is already gitignored. Use `scripts/parsers/` only for a parser you intend to upstream. See [local-parser-cookbook.md](local-parser-cookbook.md).

If a parser writes full extraction artifacts for debugging or audit, store them under `data/parser-output/{company}/`. `scan.mjs` reads stdout and does not require those JSON files after parsing. Keep generated JSON artifacts out of git; `.gitkeep` placeholders are the only exception for preserving directory structure.

When the ATS provider's list API returns a description, each new offer is fingerprinted for cross-listing detection. See [Cross-listing detection](#cross-listing-detection) under `scan:full` for details.

**Company blacklist (#1742):** if the candidate's do-not-apply list exists (user layer, opt-in — see `templates/blacklist.example.md`), postings from listed companies are skipped. The list is `data/blocklist.md` when that file is present and `data/blacklist.md` otherwise, `CAREER_OPS_BLOCKLIST` or `CAREER_OPS_BLACKLIST` names a file outside the data root, and when both files exist `data/blocklist.md` is the one read: an entry that sits only in `data/blacklist.md` does not filter. `Scope: company` is the default and matches the feed-provided company label case- and punctuation-insensitively with the same normalization the tracker scripts share. `Scope: domain` makes the Company cell a hostname suffix: `ibm.com` matches a posting at `jobs.ibm.com`, not `notibm.com`. It is explicit rather than inferred — the scanner never guesses parent/subsidiary ownership from a URL. Skips are never silent: the run summary reports `N skipped (blacklist)` and the count is persisted to `data/scan-runs.tsv` as `filtered_blacklist`. Pass `--include-blacklisted` (or `--include-blocklisted`, the same flag) to bypass the filter for auditing — matching postings flow through annotated (`note: blacklisted: {reason}` in `data/pipeline.md`). No blacklist file = no filtering; nothing ever adds a company to the list automatically. A list that is there but cannot be read (its folder is closed to you, or it is a link to a file that is gone) is not "no file": the run stops, names the list and saves nothing.

```bash
npm run scan
node scan.mjs --include-blacklisted   # audit: let blacklisted companies through, annotated
```

**Host pacing and rate-limited boards:** a board whose request meets a 429 or a Cloudflare challenge (`cf-mitigated: challenge`) is not dropped: it is re-queued and retried after the sweep in up to `rate_limit_retry.rounds` rounds (default 3), each waiting Retry-After or an exponential backoff measured from when the board failed (`base_delay_s` 60, doubling, capped at `max_delay_s` 300), with `concurrency` boards (default 2) in flight. A round that reads none of its boards ends the retries, since the refusal is evidently not wearing off with time. A board still refused is listed in the summary's ❌ block of boards NOT read this run (a failed board is never reported like an empty one) and counted in `scan-runs.tsv` `boards_failed`; boards rescued by any retry are counted in `boards_recovered`, and the `--json` receipt carries `failed_boards` and `recovered_boards`.

`host_pacing` gives a whole host family ONE request budget (`providers/_host-pacing.mjs`): for Workday, every `*.myworkdayjobs.com` / `*.myworkdaysite.com` tenant shares it, because they share one edge and per-hostname limits never see the sum; for Greenhouse, every board read from `boards-api.greenhouse.io`. Request starts are spaced to `requests_per_minute`; a 429 or challenge anywhere in the family (for Greenhouse also a 403) doubles the spacing (up to 8x) and holds the family for Retry-After or 30 s; 20 successes in a row halve it back. Greenhouse is paced at 360/min unless you set another rate: its API limits each client by request rate, and about 10 requests/s gets a 429. Workday is opt-in because on 2026-11-20 pacing Workday to 60/min did not reduce its challenges (83 of 90 boards either way): those challenges were not rate-triggered. Pacing only ever waits; it never solves a challenge or changes headers. `scan:full` reads only the `greenhouse` entry of this block. `CAREER_OPS_HOST_PACING=0` turns it off for one run.

```yaml
host_pacing:
  workday:            # opt-in
    requests_per_minute: 60
  greenhouse:         # default shown
    requests_per_minute: 360
rate_limit_retry:     # defaults shown
  rounds: 3
  base_delay_s: 60
  max_delay_s: 300
  concurrency: 2
```

**Parallel search lanes (#2271):** all four of `scan.mjs`'s files are overridable by environment variable, so a second search with different targeting (a bridge/income track, a career-change track, or a partner sharing the checkout) can be fully self-contained in one clone:

| Variable | Default |
|---|---|
| `CAREER_OPS_PORTALS` | `portals.yml` |
| `CAREER_OPS_PROFILE` | `config/profile.yml` |
| `CAREER_OPS_PIPELINE` | `data/pipeline.md` |
| `CAREER_OPS_SCAN_HISTORY` | `data/scan-history.tsv` |

```bash
CAREER_OPS_PORTALS=portals.bridge.yml \
CAREER_OPS_PIPELINE=data/pipeline.bridge.md \
CAREER_OPS_SCAN_HISTORY=data/scan-history.bridge.tsv \
  node scan.mjs
```

Give a lane its own `CAREER_OPS_SCAN_HISTORY`, not just its own pipeline. That file is the dedup source, so lanes sharing it silently suppress each other: a posting surfaced in one lane counts as a duplicate in the other and never appears there, with only the `Duplicates: skipped` counter to show for it.

Defaults are unchanged, so a single-lane setup needs none of this. Note that the remaining outputs (`data/scan-runs.tsv`, `data/portal-health.tsv`, `data/applications.md`) are still shared across lanes, so `stats.mjs` and the other analytics scripts pool lanes together.

**Progress:** every 25 sources, and once at the end, the scan prints a line such as `[14:02:31] scan: 50/120 sources done` to stderr. It prints under `--quiet` too, so a long unattended scan never looks stalled, and it stays out of the `--json` receipt on stdout.

**Exit codes:** `0` scan completed, `1` configuration error or no portals.yml found.

---

## scan:full

Reverse ATS discovery scanner. Where `scan.mjs` scans the companies you track in `portals.yml`, this inverts the direction: it walks public directories of companies per ATS (Greenhouse, Lever, Ashby, Workday, iCIMS, BambooHR, Paylocity, join.com, Workable) and surfaces fresh postings matching your `portals.yml` `title_filter` / `location_filter` — no manual company curation. Company directories come from the public [job-board-aggregator](https://github.com/Feashliaa/job-board-aggregator) dataset, cached in `data/cache/` for 24 hours. The join.com directory is join.com's own company sitemap (`https://join.com/companies/sitemap.xml`), cached the same way.

join.com reads each board's jobs by a numeric company id that only the company's careers page shows. The provider keeps the ids it finds in `data/cache/provider-ids/join.json` (the same file `scan.mjs` uses for the join entries in `portals.yml`), so a sweep reads a careers page only for a company it has not seen, or whose id it last checked more than 30 days ago. The join endpoint is rate-limited for all tenants together, so the join source runs two boards at a time.

Workable has no company directory: the workable source reads Workable's public XML job feed (`https://www.workable.com/boards/workable.xml`), which holds every tenant's postings. The first run downloads it, about 140 MB, and keeps a gzipped copy in `data/cache/ats-companies/` with the feed's `Last-Modified` date. Every later run sends that date in `If-Modified-Since`: while the feed is unchanged Workable answers 304 and the copy is read; when it changed (about once an hour) the new feed is downloaded and kept. Workable refuses a second full download inside an hour (HTTP 429); when a request is refused, the copy is read and the source is reported as stale. `title_filter_overrides` match the employer name for this source, and a `--resume` that stops inside it runs the source again from the start.

Pass `--history-seeds` to derive board seeds locally from posting URLs already
in the user's tracker and `data/scan-history.tsv`. A normal run does not read
either history source. With the flag, known ATS hosts route to the
matching installed provider; an unknown host remains its hostname rather than
being discarded. Add `--probe-unknown-hosts` to also make one plain GET per
distinct unknown host (verdict cached, response read capped) and route hosts
whose page carries SuccessFactors markers (branded RMK/CSB career sites) to the
`successfactors` provider; a failed or blocked probe leaves the label unchanged,
and nothing is written back to `portals.yml`. Known vendor labels become scannable automatically if a
matching provider is added later. This is read-only input: no tracker column or
apply-time browser capture is required, and history is never uploaded or pooled.

BambooHR's and iCIMS's list pages both carry no publish date, so every match from either is undated on first pass; the scanner enriches it from the job's detail endpoint (one extra request per match that already cleared the title/location filters), then applies `--since` as usual.

Postings without a usable publish date are dropped by default — a reverse scan targets fresh postings, and an undated flood would defeat that — but `--include-undated` keeps them (each marked `dateStatus: "unknown"` in `--json` output; the human log shows `n/a` for the date). New matches are appended to `data/pipeline.md` and `data/scan-history.tsv` in the same format as `scan.mjs`.

`data/blacklist.md` is respected here too: blacklisted companies are skipped by default and reported in the summary. Pass `--include-blacklisted` to audit them instead; matching postings flow through annotated (`note: blacklisted: {reason}` in `data/pipeline.md`).

### Domain filter — gating boards on the company (opt-in)

Out here `title_filter` runs on the wrong axis. It asks the title to answer both *is this the right role* and *is this employer in my industry*, and a title cannot answer the second one — "Senior Backend Engineer" is character-for-character identical at a Solana infrastructure company and at a supermarket chain. `scan.mjs` never has that problem, because `tracked_companies` settles the employer before any title is read. The sweep deletes that premise, which leaves a choice with no good branch: keep broad keywords and every board matches, or drop them and go blind to exactly the roles the sweep exists to discover.

An optional `domain_filter` list in `portals.yml` gates the **board** instead. Before any title is filtered, the sweep asks whether *any* posting on that board matches a domain keyword; if none does, the board is skipped whole.

```yaml
domain_filter:
  - "solana"
  - "defi"
  - "stem:smart contract"
```

- **Opt-in.** No `domain_filter` key, no gate — every existing `portals.yml` sweeps exactly as before.
- **Free.** The board is already fully in memory when filtering starts, so the gate costs one pass over an array and no HTTP request. A skipped board is *cheaper* than a scanned one: its postings are never title-filtered and never date-enriched, and undated providers (iCIMS) issue a detail request per surviving job that a gated board never pays for.
- **The threshold is one matching posting**, and that is measured rather than cautious. Over 546 postings on 249 boards, raising it to two kept twelve boards and lost every genuine one: ten of the twelve qualified on `defi` appearing repeatedly inside a Portuguese "Deficiência" or an Ohio "Defiance". A repeated false-positive substring is a property of big boards, while a real find is one opening at a small company.
- **Entries are matched as whole words by default** — the opposite of `title_filter`, where a plain keyword is a substring. A plain substring admitted 32 boards on one sweep of which 28 were junk, and one bad match admits a whole catalogue rather than one row. Prefix with `stem:` when the longer form is the common spelling (`stem:smart contract` for "Smart Contracts"); `word:` is accepted and is the default said explicitly. Both prefixes mean what they mean in `title_filter`.
- **A truncated board is not gated on the truncated page.** Workday can cut a response short, and the sweep retries a *transient* cut sequentially. A board whose fetched page carries no domain term is therefore *deferred*, not skipped: it stays queued for the retry and the fuller result decides it. A *structural* cut (a fixed slice, depth or page budget) is never retried, since a repeat run reaches the same bound, so a structurally truncated board with no domain term is admitted ungated at once rather than deferred to a retry that would never run. This is the one case where the gate is not free — a board that ends up skipped has been fetched twice — and it is the price of not dropping an employer on evidence the code knew was incomplete. A truncated board that already matches is admitted immediately, and the retry never takes that back. A deferred board whose retry comes back truncated again is admitted ungated, not skipped: there is no third fetch, and the skipped-board count must only ever mean a board the gate could actually judge. It is still counted as an error for staying truncated. If the retry fetch fails outright, the deferred board's first page is processed ungated, so a match it already carried is not lost. A deferred board survives an interruption: the checkpoint records it, and `--resume` retries it even though the resume offset has moved past it. An iCIMS board stopped at the provider's page cap is never retried either, so, like a structural Workday cut, it is admitted ungated when its fetched pages carry no domain term.
- **Skipped boards are counted, never silent.** The run summary reports how many boards were skipped and how many postings were never filtered; `--verbose` names each one, and `--json` carries `domainFilterActive`, `domainGatedBoards` and `domainGatedPostings`. The gate's real failure mode is a domain term you forgot, and a missing term costs a board — so keep the list generous and read the count.
- **Not applied to `--seeds`.** A VC portfolio is already a curated corpus; gating it would be redundant.

**Known limit — aggregators.** The gate assumes one board is one employer. A job aggregator carrying some in-domain roles passes at every threshold under every matcher and brings its unrelated postings with it. No threshold fixes that: the board is simply not an employer, and there the gate degrades to the ungated behaviour.

### Cross-listing detection

`data/scan-history.tsv` carries a **SimHash fingerprint** of the JD text in its 8th column (`fingerprint`), and the original posting date in its 9th column (`posted_at`). The fingerprint column exists to catch a specific double-submission hazard: the same role posted by the direct employer **and** by a recruitment agency, often with the employer name stripped from the agency listing. URL dedup and company+role dedup both miss this pair because the URLs and company names are different — but agencies rarely rewrite the requirements text, so a near-identical JD body is a reliable signal.

The 12th column (`normalized_company`) stores the **canonical company key** — the raw company (col 5) run through the shared `normalizeCompanyName` (lowercased, punctuation/whitespace folded, trailing legal-entity suffixes stripped), so `Acme Inc.`, `Acme, Inc.` and `ACME  Inc` all resolve to `acme`. Rows written before a change to `normalizeCompanyName` keep the key they were written with, so a company whose key changed (for example a Japanese name with a 株式会社 form after #8625) can appear as two clusters in `detect-reposts.mjs` across that boundary. The column is append-only and is not rewritten; the split is one-time and stops growing once new rows are scanned. It is written at scan time so repost/name-matching (`detect-reposts.mjs`) keys on a stable value instead of re-deriving it or routing a legitimacy signal through script execution. The 15th column (`listing_key`) stores the v1 strong ATS identity digest when Greenhouse, Ashby or Lever supplies a complete provider, board and posting ID triple; `scan.mjs` uses it to deduplicate URL aliases across and within scans. It is blank when that identity is incomplete. Both columns are **additive and trailing**: rows written before they existed simply omit them (backward-compatible). All columns beyond col 7 are append-only — index-based readers (including the web parser, which reads only cols 0-6) are unaffected.

How it works:

- When the ATS provider's list API returns a description field (e.g. Lever's description, `lists`, `salaryDescriptionPlain` and `additionalPlain`), the scanner computes a **64-bit SimHash** of the normalized text and stores it as the 8th column.
- SimHash is locality-sensitive: near-duplicate texts land within a few bits of each other. The scanner flags any two rows from **different companies** whose fingerprints are ≥ 92 % similar (at most 5 of 64 bits differ) and that appeared within a 90-day window.
- The check is **warn-only**: nothing is dropped automatically. If one side is an agency, apply through ONE channel only — a double submission burns the candidate with both parties.
- Postings without a usable description get an **empty fingerprint** and are never flagged. No body → no signal, no false positives.
- The fingerprint is computed **locally** from the text already returned by the API. No extra network request is made and the JD body itself is not stored in the TSV.

Same detection logic applies to `scan.mjs` (the standard portal scanner) — the sub-section above is shared between both commands.

```bash
npm run scan:full                              # all ATS directories, last 3 days
node scan-ats-full.mjs --since 7               # postings from the last 7 days
node scan-ats-full.mjs --ats greenhouse,workday # subset of sources
node scan-ats-full.mjs --history-seeds          # also scan boards found in local history
node scan-ats-full.mjs --history-seeds --ats successfactors # history-derived SF boards only
node scan-ats-full.mjs --limit 200             # max companies per ATS
node scan-ats-full.mjs --dry-run               # preview without writing
node scan-ats-full.mjs --liveness              # Playwright-verify matches first
node scan-ats-full.mjs --include-blacklisted   # audit blacklist matches instead of skipping
node scan-ats-full.mjs --md-out notes/scans    # also write a dated markdown digest
npm run scan:seeds                             # probe VC portfolio seed companies (--seeds yc,a16z)
npm run scan:yc                                # Y Combinator portfolio only (--seeds yc)
```

`--seeds <list>` fetches comma-separated VC portfolio sources (e.g. `yc,a16z`)
and probes those companies via the ATS providers instead of (or in addition
to) the directory walk. Other flags: `--verbose`, `--json`, `--include-undated`,
`--shuffle`.

`--resume` continues an interrupted sweep from its checkpoint, and refuses when
the run would mix two configurations: different `--ats`, `--limit` or
`--include-undated` flags, `--shuffle`, or a `portals.yml` filter edited since
the checkpoint was written (`title_filter` / `title_filter_full`,
`title_filter_overrides`, `location_filter`, `content_filter`,
`domain_filter`). The error names the filter that changed; restore it to finish
the sweep, or delete the checkpoint to start fresh. A `--shuffle` sweep records
`shuffle: true` in its checkpoint, and that checkpoint is refused even when the
next run drops `--shuffle`, because no flags reproduce its order;
`--resume-if-compatible` starts a fresh sweep instead. A checkpoint written
before this marker existed does not carry it and is not refused, so if it came
from a `--shuffle` sweep, delete it rather than resuming.

A source marked `stopOn429` in `SOURCES` stops when its host keeps throttling
the sweep, even after the retries of each board. Such a source is parked: the
sweep records where that source stopped and continues with the next source. In
every other source, a throttled board counts as an unreachable board, and the
source is not parked. The summary lists the parked sources, and the `--json`
result carries them in `parkedSources`. The seed passes wait for the run that
finishes the parked sources. `--resume` continues each parked source from the
place where it stopped and skips the sources that finished. If the company list
of a parked source changed, that source starts again from the first company. If
the list cannot be downloaded, the sweep uses the expired cached copy of it. The
source stays parked only when there is no cached copy either. A run of DNS
failures still stops the whole sweep, because a refusing resolver fails every
source.

`--resume-if-compatible` continues the same way when the checkpoint matches.
When it does not, the command warns and starts a fresh sweep. A scheduled full
scan passes this flag so a leftover checkpoint cannot exit 1 on every later run.

The sweep reads Greenhouse boards at 360 requests per minute across all
workers: the `greenhouse` family of `host_pacing` (see [`scan`](#scan)). After a
429 or a rate-limit 403, every Greenhouse request waits until the limit has
ended, so a board does not use all its retries inside the limit. To change the
rate, set `host_pacing.greenhouse.requests_per_minute` in `portals.yml`. The
summary line `Host pacing:` shows the requests, the rate-limited answers and the
time spent waiting.

### DNS pacing

A full sweep resolves one hostname per Workday, iCIMS and BambooHR tenant — 25,205 distinct hostnames across the current datasets (3,781 Workday + 10,108 iCIMS + 11,316 BambooHR). Greenhouse, Lever, Ashby, Paylocity, join.com and Workable serve every board from a single hostname each, so they add only 6 more. Those per-tenant lookups are irreducible (nothing to cache: every hostname is distinct), and issued unpaced they trip the per-client rate limit on a resolver like Pi-hole, which then refuses queries for the whole machine — the scan reports thousands of misleading `fetch failed` lines while the boards themselves are fine (#2229).

Uncached, non-coalesced lookups are therefore paced at **400 per minute** by default. The token is spent *before* `dns.lookup()` runs, so a name answered locally — from `/etc/hosts`, say — still costs one; the ceiling meters what the process asks to resolve, not what leaves the machine.

How many upstream queries that becomes depends on the OS resolver: `dns.lookup()` delegates to `getaddrinfo`, which may answer without any query at all, but on a typical glibc host with `autoSelectFamily` it emits an A **and** an AAAA query — roughly 800 queries/minute, measured against a Pi-hole. That is under a stock Pi-hole's 1,000/minute with headroom for the rest of the machine; size it against your own resolver's limit.

Cache hits and lookups that coalesce onto an in-flight one are free, so only uncached, non-coalesced lookup keys count against the ceiling — a hostname not in the cache, or a cached one requested with different resolver options (the cache key is hostname plus `family`/`all`/`hints`/`verbatim`).

```bash
CAREER_OPS_DNS_LOOKUPS_PER_MIN=800 npm run scan:full   # raise the ceiling
CAREER_OPS_DNS_LOOKUPS_PER_MIN=0 npm run scan:full     # no pacing (pre-#2229 behaviour)
CAREER_OPS_NO_DNS_CACHE=1 npm run scan:full            # no DNS cache, no pacing AND no connect-time address guard
```

The cost is real: a full Workday + iCIMS + BambooHR sweep becomes DNS-bound at roughly 63 minutes (25,205 hostnames ÷ 400/min default pacing). Raise the ceiling if your resolver has the budget — but if you see `fetch failed` in bulk from one ATS section, suspect the resolver before the boards.

**Exit codes:** `0` scan completed, a `--json` stop whose result has `stoppedEarly: true`, or a sweep that stopped itself after DNS failures or throttling (`stoppedByOutage: true`); read those flags before treating 0 as finished. `1` configuration error (no portals.yml, unknown `--ats` source) or fatal scan error. `2` the sweep ran to its end and reached nothing: no company list could be downloaded, or not one board answered. A Workable that refuses its feed (HTTP 429, for example) did answer.

---

## scan:hn

Scans the newest Hacker News "Ask HN: Who is hiring?" thread and queues the top-level posts whose header line ("Company | Role | Location | URL") matches `hn_hiring.keywords`:

```yaml
hn_hiring:
  keywords: [Software Engineer, Data Engineer]   # default: [Software Engineer]
```

The keywords are this scanner's positive list, since a post header is not an ATS title. `title_filter.negative`, `location_filter` and `data/blacklist.md` apply as in `scan.mjs`, and postings already in the tracker, the pipeline or `data/scan-history.tsv` are skipped by normalized URL. The run summary counts each skip reason. A post that links nowhere is queued under its own `news.ycombinator.com/item?id=` permalink.

With `GEMINI_API_KEY` set (also read by `gemini-eval`), Gemini extracts the company, title and location of each post that already matched the keywords; a post that matches none is never sent. `GEMINI_MODEL` overrides the model. If every Gemini call fails, the run exits 1.

---

## scan:interamt

Scans [Interamt.de](https://interamt.de) public-sector postings. The site is a stateful Apache Wicket app with no HTTP API, so this drives a real Chromium session (same reason as `scan:dayforce`) and does not fit `scan.mjs`'s HTTP-only provider contract. It reads `interamt_searches` from `portals.yml`, and falls back to a generic set of German IT keywords when that section is absent.

```bash
npm run scan:interamt
npm run scan:interamt -- --dry-run
npm run scan:interamt -- --all                      # skip the date filter; use for a first scan
npm run scan:interamt -- --keyword "Softwareentwickler"
npm run scan:interamt -- --debug                    # save a screenshot and the page HTML to output/
```

`--dry-run` scans and reports, and writes nothing to the pipeline or scan history.

---

## scan:dayforce

Scans Dayforce (Ceridian) Recruiting boards listed under `dayforce_boards` in `portals.yml`. The job-search API is behind Cloudflare and a NextAuth CSRF token, so a plain `fetch` is refused and this script drives Playwright instead. It fetches the full posting text only for listings that already passed the title, location, content, country, and visa filters.

```bash
npm run scan:dayforce
npm run scan:dayforce -- --dry-run
npm run scan:dayforce -- --tenant gnghcm            # one configured tenant; `--tenant=name` is rejected as an unrecognized flag
npm run scan:dayforce -- --debug                    # keep the browser visible
```

`--dry-run` writes nothing to the pipeline or scan history. Session cookies are not saved; each tenant gets a fresh browser context that is closed when that tenant finishes.

---

## company:funded

Review-first discovery for companies that recently raised funding. It reads structured public RSS/API sources and prints a candidate report for manual review. It never edits `portals.yml` and does not probe company websites.

```bash
npm run company:funded -- --dry-run --limit 20
npm run company:funded -- --dry-run --limit 20 --months 3 --json
npm run company:funded -- --dry-run --sort score --limit 20
npm run company:funded -- --sources techcrunch,prnewswire,guardian,hn
npm run company:funded -- --self-test
```

Defaults: last 3 months, `--sort date`, sources `techcrunch,prnewswire,guardian,hn`. `siliconangle` is available opt-in via `--sources`. `--sort score` ranks by source and funding-detail confidence instead.

Runs without `--dry-run` write JSON and a Markdown report under `output/`.

Source diagnostics are included in JSON output and surfaced in human output when a source has errors, is blocked, returns no items, or when no candidates are found.

**Exit codes:** `0` discovery completed, `1` invalid arguments or fatal runtime error.

---

## harvest:buildlist

Turns [BuildList](https://buildlist.xyz)'s company roster into companies `scan.mjs` can read. BuildList indexes ~820 hard-tech startups (AI, robotics, aerospace, defense, energy), and every "Apply" link on it points at the company's own ATS — so its value here is the **company list**, not the job feed. Harvest once and the companies are yours; scanning never touches BuildList again.

It reads the public sitemap and public company pages only (`robots.txt` disallows `/api/` for every agent), and **never writes `portals.yml`**: it writes a file for you to review and paste. It runs on your machine but reads a whole site, so it keeps to the pace rule 6 of the Source Indexing Policy (`CONTRIBUTING.md`) sets for the project's own indexing layer: one request at a time, at least a second apart, longer when `robots.txt` states a `Crawl-delay`, and a `Retry-After` is honoured. Every request is also checked against the live `robots.txt` first (`robots-check.mjs`, read once per run, fail-closed), so a changed policy stops the harvest instead of being ignored. A run fetches at most 2,000 company pages, whatever the sitemap lists; a full harvest of today's roster takes about 15 minutes.

```bash
npm run harvest:buildlist -- --out buildlist-portals.yml
npm run harvest:buildlist -- --limit 25 --summary     # quick sample
npm run harvest:buildlist -- --out buildlist-portals.yml --resume   # continue
npm run harvest:buildlist -- --json                   # machine-readable
npm run harvest:buildlist -- --self-test
```

**The output is `tracked_companies:` entries for every resolved board**, with no job-count test. That test (`discover-ats.mjs` admits a board only if it lists a job today) is right when a slug was *guessed*: an empty board is then indistinguishable from a wrong guess. Here the board is read off the page, so it is known-good and the job count is only today's weather. `tracked_companies` is a standing watch whose purpose is catching a role the day it opens, and `title_filter` still does the per-scan filtering on live postings. The list is not handed to `discover-ats.mjs`, because it probes a slug on every vendor in turn and keeps the first that answers: a Lever board named `initech` could come back as another company's Greenhouse board of the same name.

**Why it reads the page instead of guessing the slug.** BuildList's URL slug is frequently not the ATS board id: `altos-labs` is Greenhouse `altoslabs`, `altana` is `altanaai`, `agility-robotics` is a Greenhouse embed. Feeding guessed slugs to `discover-ats.mjs` resolved 6 of 20 in testing. Each Apply link is read back to its board by `parseBoardUrl` (`seeds/employers-import.mjs`), the reverse of the `lib/ats-board-url.mjs` builders that `discover-ats.mjs` and the employer registry use, so a board comes out in the same canonical form: EU Greenhouse and Lever boards keep their region, Ashby ids keep their case, Workday boards keep their three coordinates, and a vendor's own pages (`www.greenhouse.io/…`, `jobs.ashbyhq.com/api/…`) are not boards. One exception to that shared rule: an Ashby board whose id holds a space (`jobs.ashbyhq.com/Hippocratic%20AI`) is live and answers only in that spelling, so it is kept, with the space encoded; the shared slug rule has no space in it.

Boards it emits: Greenhouse (including links to the `boards-api` host and `?for=` embeds), Ashby, Lever, Rippling, Workable, SmartRecruiters, Join, Recruitee, Breezy, BambooHR, Pinpoint and Workday, plus Gem, iCIMS, Personio, Teamtailor and Comeet (the tenant's `www.comeet.com/jobs/<slug>/<uid>` page, whose careers-api token the provider reads), which `scan.mjs` reads but the registry does not cover.

It skips companies `portals.yml` already tracks, by name **or** by board (`dedupeAgainstPortals` from `discover-ats.mjs`, with each existing `careers_url` read back to its canonical board, so an entry on a legacy host still matches), because a duplicate entry silently double-scans. A `portals.yml` that does not parse is reported on screen and in the output, not treated as empty. `--include-tracked` turns the skip off; `--portals-file` points at a different file (default: `portals.yml` in the data root, so a `CAREER_OPS_ROOT` override is honoured); `--disabled` stages entries as `enabled: false` so you can widen the scan gradually. When two BuildList companies link the same board (a parent and a subsidiary), it is emitted once and the other name is listed in a comment.

**Interrupted runs.** With `--out`, progress is saved to `<file>.progress.json` every 25 companies, and kept while anything is left to do (pages that failed, or companies `--limit` did not reach). Run the same command with `--resume` to continue; a progress file that does not check out is ignored entry by entry, never trusted.

**Guards.** `--out` refuses any file named `portals.yml` in any letter case, the file `--portals-file` names (followed through symlinks and hard links), and an `--out` whose progress file would land on it. An unrecognized flag or a malformed number (`--limit abc`) is an error, not a silent fallback to the default. `--summary` and `--json` print instead of writing, so they cannot be combined with `--out`.

Company profile text (sector, description, HQ, headcount, funding) is BuildList's own editorial content, carried into the `notes:` field as context only. It is never a scoring input and never reaches generated user-facing content. Page text is untrusted: a board is emitted only when its link reads back to a valid board, names are quoted unless they are plainly a string, and control characters and line breaks are stripped from anything printed or written to a comment, so nothing read off a page can add or change an entry in the file you paste.

**Exit codes:** `0` harvest completed, `1` invalid arguments or fatal runtime error.

---

## backfill-shifts

Adds the seven `shift_*` fields to the `## Machine Summary` of reports that already exist (#8281). For each report it finds the JD text saved in `jds/` for the report's `**URL:**` and parses the shift, hours, weekend work and employment type that text states (`lib/shift-fields.mjs`). It makes no LLM call and no network request.

```bash
node backfill-shifts.mjs                        # dry run: count what would change
node backfill-shifts.mjs --apply --expect 12    # write; 12 is the dry run's "would write" count
node backfill-shifts.mjs --json                 # the same counts as JSON
node backfill-shifts.mjs --file reports/042-acme-2026-01-15.md --apply            # one report
node backfill-shifts.mjs --file reports/042-acme-2026-01-15.md --jd jd.txt --apply # read this JD instead
```

Only `.md` and `.txt` captures that `archive-posting.mjs` or `capture-jd.mjs` named after the posting URL are read. A report with no such capture is counted as "no saved JD text" and left alone, because nothing is guessed from the report's own prose. A posting that says nothing about a field gets `not stated`, except `shift_start`, `shift_end`, `shift_fte` and `shift_raw`, which are `null`. The saved JD is the source, so a run replaces a `shift_*` value that differs from it, a hand edit included.

A batch run needs no backfill: `batch-runner.sh` calls the `--file --jd` form with the JD the worker read. It also runs `lib/shift-fields.mjs --gate`, which adds a `Parsed shift:` line to the worker's message when the profile's `dealbreakers` hold a shift rule such as `1st shift only`.

The fields appear as `shift_*` columns in `node tracker.mjs query --json`, on the Pipeline row and on the report page of the web app.

**Exit codes:** `0` done, `1` a report or JD could not be read or written, `2` usage error, `3` `--expect` does not match the live count (nothing is written).

---

## tracker

SQLite **derived index** for the applications tracker (RFC #918, phase 1). `data/applications.md` stays the source of truth; `data/applications.db` is built from it (and from the status-log ledger, see below) by `sync` and is safe to delete at any time — it regenerates on the next sync, losing only status changes no ledger row explains. All writes keep going to the markdown exactly as today (`merge-tracker.mjs`, hand edits); the index is read-only infrastructure.

Why: at hundreds of rows a markdown table degrades structurally (encoding corruption, column drift, `|` inside cells shifting columns), and agents grepping it get model-dependent results. The index normalizes on sync, so a query returns the same rows for every model on every CLI — and corruption is detected at sync time instead of propagating silently.

Zero new dependencies — uses `node:sqlite`, built into Node (no flag needed from 22.13).

```bash
node tracker.mjs sync                     # (re)build applications.db from applications.md
node tracker.mjs sync --check             # diagnose corruption only, no write (exit 1 if issues found)
node tracker.mjs query --status Applied --since 2026-05-01
node tracker.mjs query --company acme --json
node tracker.mjs query --since 2026-09-01 --csv > output/tracker.csv  # open in a spreadsheet
node tracker.mjs query --status Evaluated --min-score 4  # scored 4.0/5 or higher, not yet applied to
node tracker.mjs history --id 42          # status transitions from status-log.tsv (Applied → Interview → ...)
node tracker.mjs history 42               # same read as --id 42
node tracker.mjs export                   # inverse: index → markdown table on stdout
node tracker.mjs export --out repaired.md # write to a file (existing file backed up to <file>.pre-export.bak first)
node tracker.mjs export --out repaired.md --force  # write even when columns would be dropped
node tracker.mjs delete --num 42 --dry-run # preview: which row would go, and the report it would orphan
node tracker.mjs delete --num 42          # remove row 42 from applications.md (backed up to .pre-delete.bak first) + reindex
```

`query` and `history` auto-resync when the markdown or `status-log.tsv` changed since the last sync, so the index can never serve stale reads.

`sync` detects and reports the corruption classes markdown accumulates — mojibake placeholder cells, scores stranded in the status column, non-canonical statuses (resolved via `templates/states.yml` aliases), missing/malformed/duplicate ids, stray pipes — and normalizes them **in the index only**; the markdown is never modified. Fix at the source with `normalize-statuses.mjs` / `dedup-tracker.mjs`, then re-sync. `history` reads a `status_events` table that each sync rebuilds from the transition ledger, `status-log.tsv` beside the tracker (written by `set-status.mjs`, folded with `funnel-velocity.mjs`'s `foldObservations()` so `correction` and retraction lines apply), so every transition keeps its own date and two changes between syncs stay two (#5555). A status the ledger does not explain — one changed by hand in `applications.md` — is recorded as an event dated with the sync that saw it and shown as `(no ledger row; observed at sync)`. That event is the only part of the index a rebuild cannot reproduce. It stays with its row when the row's index id changes, as a duplicate `#` row's assigned id does whenever a higher number joins the tracker, and an event whose row can no longer be identified is dropped rather than moved to another application (#9101).

`delete` removes the row numbered `--num` from `applications.md` under the same lock as `merge-tracker.mjs`, after copying the tracker to `applications.md.pre-delete.bak`, and then rebuilds the index. `--dry-run` previews and writes nothing, the backup included. The row's report file is left on disk and named in the output.

`query --csv` prints one row per application with a header row: `id,date,company,role,score,status,pdf,report,notes`. The score is a plain number (empty when the row has none), `pdf` is `yes` or `no`, and `report` is the report's path. A cell that starts with `=`, `+`, `-` or `@` gets a leading `'` so a spreadsheet does not run it as a formula. Every other `query` flag filters the rows the same way.

`query --json` also prints `title_level`, the level word of the role title (`C-Level`, `EVP`, `SVP`, `VP`, `AVP`, `Head`, `Senior Director`, `Director`, `Principal`, `Staff`, `Senior Manager`, `Manager`, `Lead`, `Sr`, `III`, `II`, `I`, `Jr` or `Intern`), or `null` when the title names none. It is read from the English words and abbreviations on every sync and is only in the index.

`export` is the inverse of `sync`. It writes to stdout by default and never touches `applications.md` unless you explicitly pass it as `--out`. Phase 2 of #918 (DB becomes source of truth, markdown becomes a rendered view) is a separate, explicit per-user opt-in — not part of this script yet.

**The round-trip carries the layout, not only the values (#3703).** `sync` maps columns by header NAME, so a customized tracker (a `Location`, `Via` or `URL` column, or one of your own) indexes correctly — but `export` used to write nine fixed columns in a fixed order under a fixed `# Applications Tracker` title, so adopting its output cost you those columns with no warning, right after `sync` reported a clean index. Losing the `URL` column in particular disables `merge-tracker.mjs`'s deterministic dedup pass, which is not visible in the file either. `export` now replays the header row it read, puts unmapped cells back in their own columns, and keeps the lines before and after the table (your own title, a legend, a trailing note) plus the file's line endings. The schema itself is still the canonical nine fields — extra columns ride along by position, so they are preserved by `export` but not queryable via `query`.

**What "lossless" covers, exactly.** The guarantee is about *structure*, not bytes: `export` preserves the layout and every value it does not deliberately repair. Concretely it keeps the title, preamble and trailing lines *with their own whitespace* (they are copied, not re-rendered), the header and separator, the column set and every row's position in it, and CRLF vs LF. Enforced by `tests/tracker-columns.test.mjs`, including localized headers career-ops cannot name, unknown user columns, indented tables and indented prose.

The round-trip `md → db → md` is **byte-identical** only for a one-table file that is already in canonical form and where `export` reports no losses. Three things change bytes without being losses, because each is either the point of the tool or cosmetic:

- **Repairs.** `export` is offered as *a repaired copy you can review and adopt*, so it emits what `sync` normalized: canonical statuses, mojibake placeholders, a score recovered from the status column, reassigned duplicate ids. Status canonicalization can be silent — `aplicado` is a recognized alias in `templates/states.yml`, so `sync --check` reports no corruption and exports `Applied` anyway. That is the feature, not data loss.
- **Whitespace inside table cells.** A column-aligned table (`| 1    | Acme   |`) or an indented table comes back single-spaced, because `export` renders row values rather than replaying raw rows.
- Nothing else. Any *other* difference is reported (below) and gated.

If you want to know what a run would change before adopting it, diff the export against the tracker rather than relying on the exit code: `node tracker.mjs export | diff data/applications.md -`.

Everything else that cannot be reproduced is reported, never quietly changed. `export` names each one on stderr and `--out` over an existing file **refuses to write** until you re-run with `--force`:

| Reported | Why it cannot be rebuilt |
|----------|--------------------------|
| A cell outside the columns the header declares | The header has no column to put it in |
| A line between the first and last table row (a heading, a second table's header) | A single rebuilt table has nowhere to put it |
| A row belonging to a later table (an `## Archive (2025)` section) | It was indexed against the **first** table's header, so re-emitting it there would move archived data into the active table under columns it never had |
| A cell whose value had to be rewritten to survive as a cell (a stray `\|` folded into Notes comes back as `│`) | The value itself changed |

Data loss is a decision you make, not a side effect of adopting a repaired copy.

**Exit codes:** `0` success, `1` validation error, missing prerequisites (Node < 22.13, no `applications.md` to index), corruption found by `sync --check`, or `export --out` refusing to overwrite an existing file because something in it cannot be reproduced (re-run with `--force` to accept the loss). Nothing is written in that last case, so `1` from `export --out` always means the target is untouched.

---

## find

Resolves a report number, tracker number, or company/role fragment to its full pipeline identity: company, role, tracker#, report#, canonical status, PDF path (from `data/pdf-index.tsv`), and report path. "Apply to #13" is ambiguous — report numbers and tracker row numbers diverge — and answering it used to require opening three files; this does it in one read-only lookup.

Zero dependencies, strictly read-only. Numeric queries match **both** the tracker # column and the report number from the Report link (`012` and `12` are the same number), so collisions between the two numbering schemes surface as multiple rows instead of a silent wrong pick. Text queries match company/role by case-insensitive substring, with the shared fuzzy matcher (`role-matcher.mjs`) as fallback for multi-word phrases.

```bash
node find.mjs 13                # report# OR tracker# 13 — shows both if they differ
node find.mjs acme              # company fragment
node find.mjs "data engineer"   # role phrase (fuzzy via role-matcher)
node find.mjs acme --json       # machine-readable output
```

Multiple matches print as a table; zero matches print a clean message.

**Exit codes:** `0` at least one match, `1` no match, missing query, or no `applications.md`.

---

## attach-pdf

Adds a PDF made outside career-ops to its tracker row: a CV or cover letter sent before you found career-ops (for example an application brought in with `import-tracker.mjs`), or one you made by hand. Only PDFs rendered by `generate-pdf.mjs` get a `data/pdf-index.tsv` row otherwise, so `find` could not show which CV such an application was sent with.

It copies the file into `output/` (the standard name from `lib/output-names.mjs` when the row has a report and the profile has a candidate name, else `{company}-{kind}-{candidate}-{date}.pdf`, with the role added after the company when another row at the same company already holds that name for the same day), never overwriting a file, and indexes it under the row's report number, or under `tracker:<#>` when the row has no report. The `html` and `format` columns stay empty: the PDF was not rendered here and never passed the CV fact gate. The tracker row is not changed. `find` lists the attached CV; it does not list cover letters, attached or generated. A CV indexed under the row's report number comes first: if the row later gets a report with its own CV, `find` shows that one, and the CV attached under `tracker:<#>` stays in the index but is no longer the one listed. If the index cannot be written, the copy is removed again. Use `--dry-run` first to see the key.

**Attaching over a generated CV replaces it.** When the report already has a CV indexed (one `generate-pdf.mjs` rendered, say), attaching a CV to it replaces that index row, so `find`, the dashboard and the web app use the attached file from then on. The generated PDF stays in `output/`, but nothing points at it any more. The attached row has no source HTML, so neither the dashboard's regenerate key nor CV Studio can start from it. Generating the CV again (the `pdf` mode, or Generate in the web app) renders a new one from `cv.md`, and its row replaces the attached one in turn.

```bash
node attach-pdf.mjs 12 ~/Documents/cv-acme.pdf               # a CV, dated by the tracker row
node attach-pdf.mjs 12 letter.pdf --kind=cover --date=2026-05-03
node attach-pdf.mjs 12 cv.pdf --dry-run                      # show the name and key, write nothing
node attach-pdf.mjs --missing                                # tracker rows with no CV indexed
```

**Exit codes:** `0` done (or listed), `1` no tracker, no such row, a duplicated tracker number, a file that is not a PDF, or a name already taken in `output/`, `2` bad arguments.

---

## ics-interview

Reads the `.ics` that usually comes with an interview invite (#5743) — the one place holding the exact start, end, time zone and link — and prints, for the first `VEVENT`: start/end as sent (original `TZID` kept), the same instant in the display zone, `durationMinutes` (from `DTEND` or `DURATION`), summary, location, a meeting URL found in `LOCATION`/`DESCRIPTION`/`URL`, organizer and attendee names, and a ready-to-paste `| Company | Role | Round | Date/Time | Interviewer | Status | Notes |` row for `data/active-interviews.md`. It never writes that table.

```
node ics-interview.mjs invite.ics [--summary] [--tz America/Toronto] [--match "<invite text or file>"]
node ics-interview.mjs < invite.ics
```

- Display zone: `--tz`, else `config/profile.yml` `location.timezone` (when Intl recognizes it), else the machine zone. A value that is not a zone is reported, not guessed.
- Unreadable fields are an em dash in the row. All-day events are reported as a date, floating times (no zone, no `Z`) as written without conversion, and a `TZID` that is not an IANA name (e.g. Outlook's `Eastern Standard Time`) is converted with the file's own `VTIMEZONE` block. Without a readable `VTIMEZONE` it is reported as `unknown-tzid` without conversion. `RRULE` is ignored with a warning.
- A cancellation (`METHOD:CANCEL` or `STATUS:CANCELLED`) gives no row and a `cancelled` warning, since it carries the same start and end as the invite it cancels.
- `--match` hands the invite text (or a file holding it) to `invite-match.mjs` to suggest the tracker row; Company and Role are filled in only when exactly one candidate matches the company exactly. The length shown comes from the `.ics`.
- Hand-written parser for the handful of properties needed; zero-LLM, no dependency.

## plan-ics

Writes the time blocks of an `interview/plan` prep plan as one calendar file, so the candidate imports the plan in one step instead of copying each block into a calendar by hand. The mode writes the blocks as JSON; the script checks them and writes the `.ics` (RFC 5545).

```bash
node plan-ics.mjs plan.json --out interview-prep/acme-data-analyst-plan.ics
node plan-ics.mjs - --tz Europe/Lisbon < plan.json          # print to stdout
```

```json
{
  "company": "Acme", "role": "Data Analyst",
  "interview": { "start": "2026-12-03T14:00", "minutes": 60 },
  "blocks": [
    { "start": "2026-12-02T09:00", "minutes": 90, "title": "Lock your narrative", "notes": "Timeline; why Acme" }
  ]
}
```

- Every time, the interview's included, is a wall-clock time in `--tz`, else `config/profile.yml` `location.timezone`, else the machine zone (the same order as `ics-interview`); times are written as UTC, so no `VTIMEZONE` is needed. An interview time stated in another zone (an invite's, say) must be converted to that zone first: `ics-interview` prints an invite's start in the `--tz` zone. With no `--tz` and no profile zone it warns that the machine's zone was used.
- A relative `--out` is resolved against the data root, and a missing folder is created. A file that cannot be written stops it with a message (exit `1`).
- Each event's UID comes from the company, role (slugs plus a digest of the exact pair) and block number: importing a rebuilt plan updates the same events. A rebuilt plan with fewer blocks leaves the extra old ones in the calendar.
- `interview` is optional; when given it becomes its own event, and a block ending after it starts is warned about, as are overlapping blocks.
- An impossible time, a time the zone skips when the clocks go forward (02:30 on the night New York moves to summer time, say), a length outside 1 to 1440 minutes or a missing title stops it with every problem listed. A time the zone repeats when the clocks go back is read as its first occurrence, with a warning: an interview meant for the second one is better added from the invite.

**Exit codes:** `0` written, `1` unreadable or invalid plan, or an `--out` that cannot be written, `2` bad arguments. Zero LLM, zero network.

## panelist-roles

Reads who is on an interview panel from the invite itself (#5797) and tags each person's role, so the prep can change with the audience: a privacy officer probes confidentiality, a hiring manager delivery, a recruiter fit and logistics, a technical peer depth. `invite-match.mjs` reads the company, date and requisition and `ics-interview.mjs` reads the calendar file; neither looked at the people.

```
node panelist-roles.mjs invite.txt [--summary] [--table config/panelist-roles.yml]
node panelist-roles.mjs invite.ics --summary
node panelist-roles.mjs < invite.txt
```

- Input is the pasted invite text, a file holding it, or an `.ics` (first `VEVENT`: `SUMMARY`, `DESCRIPTION`, organizer and attendee display names). Extracted from that text only: `Name - Title` (hyphen, dash or pipe), `Name, Title` (only when the title carries a known title word), `meeting with Name` lead-ins (name with no title), and a sign-off block (name and title, or a title alone). Duplicates are merged, preferring the entry that has a title.
- Each title is matched against `templates/panelist-roles.yml`. The first role (in file order) with a keyword hit is the `role`; any later role that also hits is listed under `alsoMatches` (so "Director, ... and Privacy Officer" is `privacy-compliance` with `hiring-manager` as a second reading). No hit is `unknown`. The table is data: the default is system layer and replaced on update, so to change keywords or the `focus` line copy it to a path of your own and pass `--table`.
- Output (JSON, or `--summary` with one line per panelist): `panelists` (`name`, `title`, `role`, `alsoMatches`, `source`, `prepFocus`), a `roles` roll-up with one prep-focus line per role, and `warnings`. `modes/interview/plan.md` reads this when it builds a per-panelist plan.
- Zero-LLM, offline, no dependency beyond the YAML loader. No network and no LinkedIn or other profile lookup. It writes nothing, including the tracker. Panelist names are third-party personal data: they appear in the output only and are never stored by the script.
- Extracted text is data. Names and titles are echoed with control characters stripped and length capped, and classified by keyword; an instruction-like line in an invite is never followed.
- Heuristic, not exhaustive: a lead-in such as "meeting with Example Co" can read a company as a name (role `unknown`), and signature or organizer entries are the sender, who may not be on the panel (a warning says so). Check the list against the invite.

**Exit codes:** `0` on a report (including no panelists found), `1` unreadable input or unrecognized flag, `2` invalid `--table`.

## paste-reply

Manual, no-Gmail input path into `reply-watch.mjs`'s classification pipeline (#1802). `reply-watch.mjs` already classifies employer replies and matches them to tracker rows, but its only input is `data/reply-candidates.json`, and the only planned way to populate that file is a Gmail scanner (#1583, unbuilt, requires OAuth inbox-read access). `paste-reply.mjs` normalizes a pasted (or file-provided) email's subject/from/body into the exact candidate shape `reply-watch.mjs` expects and appends it — existing candidates are never overwritten, including when several runs overlap (the append is serialized by the shared `pipeline-lock.mjs` lock, #4920). It does not classify the reply itself (that stays `reply-watch.mjs`'s job) and never runs `reply-watch.mjs` or touches `data/applications.md`.

```bash
npm run paste-reply                    # interactive: prompts for subject, from, body
node paste-reply.mjs --file email.txt  # read subject/from/body from a file
```

`--file` format (header lines optional, blank line separates headers from body):

```text
Subject: <subject line>
From: <sender>

<body text...>
```

If no `Subject:`/`From:` header lines are found, the whole file is treated as the body. After appending, run `node reply-watch.mjs` to classify the new candidate and review suggested tracker updates.

**Exit codes:** `0` candidate appended, `1` missing `--file` argument, input file not found, or no subject/body text found.

---

## or (OpenRouter runner)

Runs the pipeline on OpenRouter free models with automatic fallback — no
Claude Code CLI required.

```bash
npm run or:scan                 # scan configured companies for new listings
npm run or:eval -- <url>        # evaluate a job by URL (no URL: paste interactively)
npm run or:pipeline             # process pending URLs
npm run or:apply                # application assistance
```

Each request asks for at most 8192 output tokens and waits 120 s. A reasoning
model pinned with `CAREER_OPS_MODEL` (glm-5.3, a thinking Qwen) can spend the
whole cap thinking through a full evaluation: the reply then fails as cut off at
`max_tokens`. Raise the cap with `CAREER_OPS_MAX_TOKENS` (32768, the
`openai-eval.mjs` default, fits a full A-G report plus the reasoning) and the
wait with `CAREER_OPS_TIMEOUT_MS` (in milliseconds; `OPENROUTER_TIMEOUT_MS` also
works). The free-model rotation keeps 8192 unless you set the variable.

---

## reconcile

Syncs the `data/pipeline.md` "Pendientes" section with `batch/batch-state.tsv`.
`batch-runner.sh` records evaluated offers in the state file but never writes
back to `pipeline.md`, so batch-processed offers would otherwise be
re-surfaced by every later scan or pipeline run.

```bash
npm run reconcile
npm run reconcile -- --refilter --dry-run   # list pending offers today's filters reject
npm run reconcile -- --refilter             # remove them from Pendientes
```

`--refilter` is opt-in. After you tighten `portals.yml` or `data/blacklist.md`,
it replays the scanner's own filters over every row still in "Pendientes" and
removes the rows they now reject, so those offers cannot reach scoring. It
replays `data/blacklist.md`, `title_filter` (a `tracked_companies` entry's own
`title_filter` replaces the global one, as in a scan) and the `location_filter`
tiers (`block_hard`, `always_allow`, `block`, `allow`). A row is dropped only
when every entry that may have found it rejects it: the `tracked_companies`
entries with that name, every `job_boards` entry, and every local-parser entry
(which can name another employer). The scanner writes a `|` in a cell as `/`,
so a title or location with `/` is tried with each `/` as `/` and as `|`, and
dropped only when every reading is rejected. A row without a location cell is
kept, and filters that need the job description or provider fields
(`content_filter`, `salary_filter`, `workplace_policy`, `skip_tiers` and the
like) are not replayed. With `--dry-run` it lists each row and the filter that
rejects it and writes nothing. A live run takes the pipeline lock, logs each
removed row to `data/discard.log` (`{ISO8601}\t{url}\trefilter: {reason}`,
the format `modes/pipeline.md` describes; `node discard-analytics.mjs` reads
it) and saves the old file as `pipeline.md.pre-reconcile.bak`. If the log
cannot be written, `pipeline.md` is not changed. If the backup cannot be made,
no row is logged or removed. A second run with the same rules changes nothing.

---

## cover-letter

Renders a cover-letter JSON payload to PDF: fills
`templates/cover-letter-template.html` with the payload, then renders via the
same Playwright pipeline as CVs.

```bash
npm run cover-letter -- payload.json
node generate-cover-letter.mjs --payload payload.json --out output/slug-cover.pdf
node generate-cover-letter.mjs --payload payload.json --report 42 --max-pages 1 --strict-pages
```

Flags are parsed strictly: an unknown flag, a stray argument, or a flag with
no value (`--report --out x.pdf`) exits 1 with the usage text instead of being
ignored. `--report` takes a numeric report number. The page budget defaults to
1 page and only warns when the letter runs longer; `--max-pages N` changes the
budget and `--strict-pages` makes overflow an error.

---

## verify:portals

Online ATS-slug validator — complements the offline `validate:portals`. A wrong
slug or a dead board 404s silently on every future scan, so this probes each
portals entry to confirm it still resolves: Greenhouse / Ashby / Lever slugs
directly, every other host through the same provider plugins the scanner uses.
Both `tracked_companies` and `job_boards` entries are swept — a job board
going dark is as invisible on the next scan as a company board 404ing. An entry
that no provider claims (no `provider:` field and no plugin `detect()` match) is
reported `skipped`, not confirmed — those are a coverage gap, not a pass.

```bash
npm run verify:portals
```

---

## reposts

Repost detector. Reads `data/scan-history.tsv`, fuzzy-matches role titles per
company, and flags any company+role listed 2+ times with different URLs
within a 90-day window — a strong ghost-job / re-listing signal.

```bash
npm run reposts                 # JSON
node detect-reposts.mjs --summary
node detect-reposts.mjs --retain-days 365 --dry-run  # count the rows a prune would drop
node detect-reposts.mjs --retain-days 365            # drop them, then report
```

`--retain-days N` removes old rows from `data/scan-history.tsv`, which no scan does.
It drops rows whose `first_seen` is more than N days ago, saves the previous file beside
it with `.bak` added to the name (replacing an earlier `.bak`), and then runs the repost
report on what is left. Rows with status `skipped_invalid_url`, `skipped_blocked_host`
or `cooldown:*`, and rows it cannot read or date, stay whatever their age. The counts go
to stderr, so the JSON on stdout still parses.

The scanners use this file to know which postings you have already seen. **A posting
whose row is dropped can come back as new** if its board still lists it and neither
`data/pipeline.md` nor the tracker has it. Repost detection loses those rows too: at any
N, a prune can drop the older half of a repost pair, and with N below `--window` (90 days
by default) no pair can span the whole window. `stats.mjs --prune` can list a board as
never produced when its matches were only dropped.

To let old postings return without deleting anything, set
`scan_history.recheck_after_days` in `portals.yml` instead: it lets a finished
(checked-off or processed) `data/pipeline.md` entry come back too, while a pending entry or
a tracker row still keeps its posting out. The [scan](#scan) section lists the statuses it
covers.

---

## filter-audit

Audit of `title_filter.positive` in `portals.yml`. Replays the scanner's own
keyword matching over the offers in `data/scan-history.tsv` that passed the
title filter, and joins them with the scores in `reports/`. For each keyword
it reports `hits` and `unique` (offers no other keyword catches), and flags:

- **dead** — matches nothing in the history;
- **redundant** — has hits but zero `unique`, so removing it loses no offer;
- **noisy** — 5+ hits whose evaluated offers average below 2.5.

Rank keywords by `unique`, not `hits`. The audit reads only the positive list:
offers that `title_filter.negative` or `location_filter` already drop still
count. Duplicate entries are audited once and listed. A `tracked_companies` entry
with its own `title_filter.positive` replaces the global list for that company,
so its rows are replayed against that list and its keywords are reported in a
separate `companyRows` / "company-level keywords" section instead of landing in
`unmatched`; the row's `company` must match the entry's `name`. `job_boards`
entries are not covered, since an aggregator records each posting's own
employer. Read-only, zero-LLM.

```bash
npm run filter-audit            # human-readable summary
node filter-audit.mjs           # JSON
```

---

## interview-jd-terms

Suggests `content_filter.positive` terms from the job descriptions of postings
that reached an interview. Rows that ever reached Interview or higher (stage
recovery from `data/status-log.tsv`, as `stats.mjs` does) are compared with rows
that reached Applied, Responded or Assessment but never Interview. The JD is the
report's `## Job Description (archived verbatim)` section, else a text capture
in `jds/` found by report number; rows with no readable JD are counted and
reported. Single words, word pairs and `skill-extract.mjs` skills are counted
once per JD and ranked by smoothed log2 lift (Laplace smoothing). Terms already
in `content_filter.positive` are left out, and the commonest terms overall are
listed so boilerplate is visible.

Below 8 interview and 20 baseline JDs it prints counts only, no ratios. Small
samples and selection bias are real: treat the output as a prompt to re-read
the JDs. Read-only and zero-LLM; it never edits `portals.yml`.

```bash
npm run interview-jd-terms          # markdown report
node interview-jd-terms.mjs --json  # JSON
node interview-jd-terms.mjs --self-test
```

---

## coverage-check

For a posting you found by hand: explains why the scanners did not surface
it, and proposes the one `portals.yml` change that would have caught it. The
verdict is one of: already surfaced, seen and dropped by a filter, tracked
but disabled, tracked with no provider, tracked but dropped by the title or
location filter, tracked but not seen yet, company not tracked, or company not
tracked and its job site read by no provider. When no provider reads the
posting's site, it also counts the other postings on that host, and when they
name other companies, the fix leads with a provider for the site, keeping the
per-company change as the fallback. Zero-network: it reads `portals.yml`,
`data/scan-history.tsv`, `data/pipeline.md`, the tracker and the cached reverse-sweep
company lists. It never edits `portals.yml`.

```bash
node coverage-check.mjs <url> --company "Acme" --title "QA Engineer" [--location "Berlin"]
node coverage-check.mjs <url> ... --log [--note "agency posting"]   # also append to data/coverage-misses.tsv
node coverage-check.mjs <url> ... --json                            # machine-readable verdict
```

---

## rank-pipeline

Opt-in LLM relevance re-ranker for `data/pipeline.md`. **Off by default and not
part of any scan** — `scan.mjs` stays 100% zero-token, and this costs nothing
unless you run it yourself.

It **annotates, it does not filter**: eligible pending rows can gain a labeled
`rank: {score}/5 — {reason}` segment, riding after `posted:`/`trust:`/`note:`
like any other labeled segment. No row is removed, reordered, or hidden — the
reason is there so you can disagree with the score. An entry the model scores
but cannot explain is left un-annotated rather than reduced to a bare number,
and a whole batch is left un-annotated if the CLI call fails or returns
unusable JSON.

Cost is bounded and reported. Only pending (`- [ ]`) rows that are not already
annotated are eligible, `--limit` caps each run (default 20, hard ceiling 200
that the flag cannot raise), and a summary prints the entries ranked, the number
of CLI calls, and elapsed time. Re-runs are idempotent — an already-annotated
row is skipped, so you can work through a large pipeline in bounded passes.

`--cli <name>` picks the agent CLI that does the ranking. Without it, the
ranker uses the CLI saved in `CAREER_OPS_CLI` (`node remember-cli.mjs <cli>`)
when that one is installed. Otherwise it takes the first one installed from
its own list in `rank-pipeline.mjs`: `claude`, `opencode`, `codex`, `copilot`,
`qwen`, `agy`, `grok`, `pi`, `omp`. No API key, no new dependency, no new
network endpoint. Each call sends a `cv.md` excerpt (the
first ~2000 chars) and the selected postings through that CLI's own auth and
provider handling — review your chosen CLI's data-retention/provider settings
before running this on sensitive CV content.

Each call asks for one answer, not an agent session. It runs in an empty temp
directory, and where the CLI has a switch for it, with tools off
(`claude --tools "" --disallowedTools "*"`, `grok --disallowed-tools` for its shell, fetch, write and
MCP tools, `codex exec --sandbox read-only`, `pi --no-tools`,
`copilot --available-tools` and `--disable-mcp-server` with one name that
matches no tool or server, so neither built-in nor MCP tools are offered, and opencode with
`OPENCODE_CONFIG_CONTENT` denying every permission). The prompt asks for scores from
the listed company, title and URL text, without opening the postings.
A call times out after 180 s; set `CAREER_OPS_RANK_TIMEOUT_MS` to change that.
Every row left unranked is listed with the reason, and a run where every call
fails or returns no usable JSON exits 1, `--dry-run` included.

```bash
node rank-pipeline.mjs                  # rank up to 20 pending entries
node rank-pipeline.mjs --limit 10
node rank-pipeline.mjs --url <url>      # rank one pending row
node rank-pipeline.mjs --cli codex      # override auto-detection
node rank-pipeline.mjs --dry-run        # print annotations, write nothing
```

`--url <url>` ranks only the first unranked row in the Pending section (from
its heading to the next `##` heading, as `sync-batch-input.mjs` reads it; a
file with no Pending heading is read whole) whose first cell is exactly that
URL. When there is none, because the row was ranked or skipped,
or its URL is not the first cell, the script exits 4 before it looks for a CLI,
so nothing is called. The dashboard's Inbox runs it for its `a` key.

Writes go through `pipeline-lock.mjs`, the same lock `scan.mjs` and
`scan-ats-full.mjs` use, and the file is re-read inside the lock — so a
concurrent scan cannot lose rows to this script.

---

## gemini:eval / ollama:eval / openai:eval

Standalone evaluators — run the same evaluation logic
(`modes/oferta.md` + `modes/_shared.md` + `cv.md`) without an interactive AI
CLI:

- `gemini:eval` — Google Gemini free tier (`GEMINI_API_KEY` in `.env`; copy
  `.env.example` and get a free key at https://aistudio.google.com/apikey)
- `ollama:eval` — fully local and private via Ollama
- `openai:eval` — any OpenAI-compatible endpoint (OpenAI, OpenRouter, Groq,
  DeepSeek, LM Studio, llama.cpp, vLLM, ...)

```bash
npm run gemini:eval -- "We are looking for a Senior AI Engineer..."
node gemini-eval.mjs --file ./jds/my-job.txt
npm run ollama:eval -- "JD text"
npm run openai:eval -- "JD text"
```

---

## eval:golden

Compares a candidate model's `---SCORE_SUMMARY---` block to the frozen golden cases in `evals/`. The metric is agreement with that reference, not absolute correctness. Archetype agreement is the pass/fail gate; score agreement is a tolerance band around the reference score. See [evals/README.md](../evals/README.md).

```bash
npm run eval:golden -- --replay --model cheap-stub     # offline, deterministic, no API key
npm run eval:golden -- --live --model gpt-6-luna      # calls openai-eval; needs a key and cv.md
```

`--replay` reads a recorded fixture. `--live` spends tokens.

---

## star

Zero-LLM, zero-browser behavioural question matcher. Parses
`interview-prep/story-bank.md`, scores each STAR story against the question
text (optionally plus a JD file), and returns the top matches formatted to
ATS paste length (250-500 words).

```bash
npm run star -- "Tell me about a time you disagreed with a decision"
```

Only `### ` blocks in the format of `templates/story-bank.template.md`, with
an `**A (Action):**` line, count as stories. Table rows and blocks without an
Action are listed on stderr as unreadable rather than silently dropped;
`story-provenance-check.mjs` reports the same entries under `malformed`
while still checking their figures.

The answer is checked with that classifier before it prints, because it is
meant to be pasted as-is. A story marked `**Provenance:** user-cannot-confirm`
has every number in its answer, title and tags replaced with
`[unconfirmed figure]`. In any other story, a figure that
does not trace to `cv.md` gets a ⚠️ line naming it and its bucket
(`derived-unverified` or `supportedByResume`), so you can confirm it before
pasting.

---

## archive

Saves a live job posting as PDF via Playwright before it disappears —
postings vanish once filled, and the original requirements matter for
interview prep and salary negotiation evidence.

```bash
npm run archive -- https://example.com/job/123
```

---

## prepare:application

ATS auto-fill helper for Greenhouse, Ashby, and Lever. Detects the ATS from
the apply URL, reads candidate data from `config/profile.yml`, and prints a
prefill summary to stdout. **Never POSTs anything** — you review the output,
open the apply URL, and submit yourself. See
[APPLY_AUTOFILL.md](APPLY_AUTOFILL.md).

```bash
npm run prepare:application -- --url https://boards.greenhouse.io/acme/jobs/123
```

---

## build:dashboard

Cross-platform build wrapper for the Go TUI dashboard: picks the
platform-correct output name (`career-dashboard.exe` on Windows, else
`career-dashboard`), since a bare `go build -o` writes an extension-less
binary on Windows. Requires Go 1.26+.

```bash
npm run build:dashboard
npm run serve:dashboard    # or run the TUI directly without building
```

---

## manifesto

Prints the opening couplet of [MANIFESTO.md](../MANIFESTO.md) and opens the public signing page (`https://career-ops.org/manifesto`) in the system browser. It does not change any file. If no browser opener is available, the URL is still printed.

```bash
npm run manifesto
```

---

## Agent-invoked utilities

These have no `npm run` binding — modes and agents call them with
`node <script>` directly. Each script's header comment documents its flags.

| Invocation | Purpose |
|------------|---------|
| `node onboard-write.mjs --answers <file.json\|-> [--target <dir>] [--force] [--only profile\|portals]` | Onboarding writer: copies `config/profile.example.yml` and `templates/portals.example.yml` line for line and changes only the answered fields (contact, targets, archetypes, narrative, title keywords, extra negatives, location allow-list, 45-day posting age). Keeps existing files unless `--force`, and `--only` limits a run to one file; prints `{"written":[],"kept":[]}` |
| `node verify-tracker-url-match.mjs [--summary]` | Compare each tracker row's URL cell with the `**URL:**` header of the report it links. Read-only; JSON by default, `--summary` for a readable list. Exit 1 on any mismatch. `verify-pipeline.mjs` runs it as check 19 |
| `node set-status.mjs <tracker#\|company> <State> [--note]` | Canonical tracker write path: strict states.yml validation, shared lock, atomic write. Modes call this instead of hand-editing `applications.md` |
| `node mark-pdf-ready.mjs <report#> [--dry-run] [--json]` | Mark the matched tracker's PDF cell ready after the web PDF render path finishes; resolves the report number, uses the shared tracker lock, and writes atomically |
| `node sync-pdf-flags.mjs [--dry-run] [--prune [--write]] [--json]` | Reconcile tracker PDF column against data/pdf-index.tsv; `--prune` drops manifest rows whose PDF is gone from disk (dry run by default, `--write` to commit) |
| `node followup-cadence.mjs [--summary]` | Follow-up cadence per active application; flags overdue entries |
| `node followup-seed.mjs [--backfill]` | Seed `data/follow-ups.md` with a pinned first follow-up date when a row turns Applied |
| `node reply-watch.mjs` | Classify employer replies from `data/reply-candidates.json`, match to tracker rows, print a review digest |
| `node process-quality.mjs [--summary]` | Aggregate `[process-friction]` tags from `data/active-interviews.md` per company |
| `node reserve-report-num.mjs [--count N]` | Atomically reserve report numbers for parallel workers (fixes the #749 race) |
| `node agent-inbox.mjs add "..." [--supersede "prefix"]` | Append a request to the queue the agent drains at the next session start; `--supersede` first resolves pending items whose request starts with the prefix, so a recurring alert leaves one pending item |
| `node agent-inbox.mjs list [--all]` | List pending (or all) queued items by file position — gaps mean already resolved, and `delete` / `clear-resolved` renumber the items below |
| `node agent-inbox.mjs resolve <n> [--expect "..."] [--result "..."]` | Tick item `n` and stamp a one-line result; `--expect` aborts unless the item contains that substring |
| `node generate-latex.mjs <input.tex> [output.pdf] [--compile-only] [--source <path>] [--skip-fact-check] [--help]` | Fact-check, validate and compile a generated `.tex` CV via tectonic or pdflatex. The CV fact gate runs first whenever the data root has a `cv.md`, and a blocked document is not compiled; `--source` adds an evidence file (repeatable; `latex-tex` passes the user's own `.tex`). `--compile-only` skips career-ops template validation so a user-owned `.tex` compiles as-is (`latex-tex` mode) |
| `node install-latex-engine.mjs [--check] [--force] [--json] [--help]` | Opt-in local LaTeX engine: downloads a pinned tectonic release for this platform, verifies its SHA-256 before extracting, and places it in the repo root (gitignored) where `generate-latex.mjs` looks first. Downloads are bounded by a timeout and a size cap. No-op when tectonic is already available (a pdflatex-only host still gets tectonic, which the CJK template needs); `--check` never downloads |
| `node warm-latex-cache.mjs [--check] [--json] [--help]` | Prepares the LaTeX engine before the template checks: builds a probe CV from `lib/latex-bundle.mjs` for each template the engine can render (standard, plus CJK for tectonic), compiles it through `generate-latex.mjs` with the setup budget (`LATEX_SETUP_TIMEOUT_MS`, 10 minutes), and leaves the engine's TeX bundle cache filled. A failure is reported as the template, the network, a timeout, or neither, so a stalled bundle download is not read as a broken template. `--check` reports the plan and compiles nothing. CI runs it in the `Browser and LaTeX suites` job before `test-all.mjs --needs browser,latex` (#8904) |
| `node classify-tier.mjs` | Classify a job title into intern / entry / mid / senior |
| `node validate-template-pack.mjs <pack-dir>` | Structural gate for a template pack: `pack.json` shape, declared files and previews inside the pack, placeholders, `renderLint` (any finding fails) and `atsLint` for a template that claims `ats: true` |
| `node ats-payload.mjs <payload.json> [--summary]` | ATS payload transform: folds `competencies[]` into `skills[]` (one safe, idempotent transform) and reports three judgement calls it deliberately does not apply. Payload on stdout, findings on stderr |
| `node evidence-freshness.mjs` | Opt-in. Before Block A in `oferta` and `auto-pipeline`, once per run in batch: says whether the GitHub evidence behind `cv.md` is stale (age of the newest `github-evidence-*.json` in `output/diagnostics/`, or in `output/` for scans written before #7006, plus PRs authored and merged since in repos the user does not own, from one metadata-only `gh search prs`). Read-only, always exit 0, JSON on stdout. See [evidence-freshness.mjs](#evidence-freshnessmjs) |
| `node plugins.mjs list\|run <id> [hook]` | CLI host for non-provider plugin hooks (see [PLUGINS.md](PLUGINS.md)) |
| `node plugin-install.mjs [--help]` | Clone/scaffold/validate community plugins (allowlisted URLs, pinned SHA); the engine behind the `plugins.mjs` new/add commands, which `--help` points at |
| `node plugin-audit.mjs` | Static safety scan for community/registry plugins |
| `node validate-plugin-registry.mjs` | Shape gate for `plugins-registry/<id>.json` files |
| `node validate-template-registry.mjs [--root <dir>]` | Shape gate for `templates-registry/<id>.json` files |
| `node batch-evaluate-gemini.mjs [--model=NAME] [--limit=N] [--concurrency=N]` | Batch-evaluate pending `pipeline.md` rows with the Gemini SDK. Needs `GEMINI_API_KEY`. Writes reports and checks the rows off. `--limit` caps how many pending rows this run takes (default: all); `--concurrency` defaults to 2. Exits 0 when every started offer was handled, 75 when the daily Gemini quota stopped the run (the rest stays pending), 1 when any offer failed for another reason, even if the quota also ran out |
| `node batch-tailor.mjs [--min-score N]` | Bulk-generate tailored CVs for batch jobs at or above the score (default 4.0). `--help` prints usage |

---

## ats-payload.mjs

Prepares a `build-cv-html.mjs` payload for an ATS parser: **one safe transform,
three lints**. Zero-LLM, deterministic, offline, and read-only with respect to
user-layer files — it consumes a payload and emits a new one, and never writes
back to `cv.md` or `config/profile.yml`.

```bash
node ats-payload.mjs cv.json > cv-ats.json
node ats-payload.mjs cv.json --summary > cv-ats.json     # human findings on stderr
cat cv.json | node ats-payload.mjs - > cv-ats.json
node build-cv-html.mjs cv-ats.json out.html templates/ats/cv-template.ats.html
```

**stdout is the payload and only the payload**; every human-facing word goes to
stderr (JSON by default, a formatted report with `--summary`). That is what makes
`> cv-ats.json` safe and lets the script compose into a pipe.

### The transform (applied)

`competencies[]` is folded into `skills[]` as one comma-delimited category, and
the source array is emptied.

The reason is a fact about parsers, not about any one user. `build-cv-html.mjs`
renders competencies as bare tag spans into a container whose separation is
entirely visual (`.competencies-grid { gap: 8px }`) — there is no delimiter
*character* between one competency and the next, so extracting the text layer
runs adjacent competencies into a single token. And the block ships under
`Core Competencies`, which parsers do not recognise as a section name, so it is
frequently dropped whole rather than merely mangled. `Skills` **is** recognised,
and already renders as `Category: a, b, c` — comma-delimited, under a header
parsers look for. The same facts, expressed two ways, survive or don't depending
on which array they sit in.

Pure data movement: no text is invented, and the transform is reversible and
**idempotent** — a second run is a no-op, and re-added competencies merge into
the existing category rather than creating a duplicate one. A payload carrying a
localized `sections.competencies` keeps its own label as the category name.

### The lints (reported, never applied)

Each needs a decision only the author can make, which is exactly where the
no-fabrication rule in `AGENTS.md` draws the line.

| Code | What it sees | Why it is not applied |
|------|--------------|-----------------------|
| `employer-in-role` | An employer name inside `experience[].role` — the trap for consulting and agency work, where a client's name reads naturally as part of the title. Yields a phantom employer in the parsed record | Deciding "this substring is an employer" is not something a script should be confident about, and silently rewriting a job title is worse than the mangling it prevents |
| `parenthetical-in-company` | `Globex (Cloud Platform Division)` — kept verbatim as part of the employer name, so the record matches no search for the employer | Stripping it is easy; deciding where that detail *goes* instead (role, location, a bullet) is authoring |
| `multiple-date-ranges` | Two date ranges in one `experience[].dates` — two stints at one employer parse as one | Splitting them needs someone to decide which bullets belong to which stint. The script can see the second range; it cannot allocate the bullets |

Findings are **advisory**: the transform still succeeds and the payload on stdout
is still usable, so the script exits 0 with findings present. Exit 1 is reserved
for an unreadable or malformed input.

### Input validation

The three fields the script reads are shape-checked at the CLI boundary, and a
payload that would make the run quietly wrong is **refused, not accommodated** —
nothing reaches stdout, so a shell redirect cannot capture a half-right artifact.

- `skills` present and not an array — folding into it would discard the value you
  supplied and hand back a well-formed-looking payload with the skills gone.
- `experience` present and not an array — the lints would report nothing, which
  prints as "No lint findings" and reads exactly like a clean payload.
- `competencies` present and neither an array nor a comma-separated string, or an
  array holding a member with no scalar value (an object, array or `null`) — that
  member would be dropped rather than folded, thinning the section silently.
- the existing category the fold would merge into holding such a member in its
  `items`, or an `items` that is neither a string nor an array — the merge reads
  it, gets nothing, and overwrites the supplied value. Both are checked only when
  a fold will actually happen, and only for the one category it would touch, so a
  payload that would pass through untouched is never rejected for it.

The line is drawn at what is *lost*, not at what is not a string: a numeric or
boolean member is coerced by `String()` and keeps its value, which is what
`build-cv-html.mjs` does with it too (numeric years and dates must render, not
vanish — `tests/cv-numeric-scalars.test.mjs`). Rejecting those would make this
script stricter than the builder it feeds. An `items` *container* is the other
way round and is refused: the builder's `joinItems()` returns `''` for anything
that is neither a string nor an array, so a scalar there has no value-preserving
path in either tool.

Refusing rather than coercing is deliberate: there is no honest place to put a
string `skills` value inside `skills[]`, and inventing the structure to hold it
is the same authoring the lints exist to avoid.

Reachable from a mode as the payload stage of `ats` — see [`modes/ats.md`](../modes/ats.md) for the agent-facing
workflow, including the rule that the three lints are relayed to the user and never applied by the agent.

Self-test: `node ats-payload.mjs --self-test`.

---

## evidence-freshness.mjs

Says whether the GitHub evidence an evaluation scores against is stale.
`oferta`, `auto-pipeline` and batch workers read `cv.md`, `article-digest.md`
and the profile, and GitHub work reaches those only when the user runs
`expand`, whose optional step (`github-evidence.mjs`) writes
`output/diagnostics/github-evidence-{date}.{md,json}` (older scans in `output/`
are still read). The modes run this once, after their
gates and before Block A. `batch-runner.sh` runs it once per batch run, before
the first offer, and appends the JSON to every worker's prompt, so a batch
makes one `gh` call however many offers it has.

The check is opt-in: it does nothing (status `disabled`, no `gh` call) unless
`config/profile.yml` sets `evidence_freshness.enabled: true`.

```bash
node evidence-freshness.mjs   # JSON on stdout, always exit 0
```

- Finds the newest `github-evidence-{YYYY-MM-DD}.json` in `output/diagnostics/`
  or, for scans written before #7006, `output/` (a file that does not parse,
  or that records another `user`, is skipped) and reads `candidate.github` from the profile, normalized the way `expand` does it.
- Makes one metadata-only call through the user's existing `gh auth`:
  `gh search prs --author <user> --merged --merged-at ">=<scan time>" --limit 100 --json repository -- -user:<user>`.
  Only the count is kept, no repo names or titles. The lower bound is the scan
  file's modification time when it falls on the file's date, otherwise the start
  of that day, so PRs merged earlier on the scan day are not counted again. PRs
  in the user's own repos are left out, since `github-evidence.mjs` never counts
  them as evidence. One search page, so a count of 100 is reported as `100+`
  (`newMergedPrsTruncated`).
- `stale` is true when `newMergedPrs` reaches `min_new_merged_prs` (default 5)
  or the scan is more than `max_age_days` old (default 30), from
  `config/profile.yml` → `evidence_freshness`. With no scan on record it is true
  once there is at least one merged PR to find. Invalid values keep their
  default and are reported on stderr.
- Output: `status`, `stale`, `reason`, `notice` (the one line the modes show
  when stale), `user`, `lastScan`, `scanFile`, `daysSince`, `newMergedPrs`,
  `newMergedPrsTruncated`, `thresholds`.
- `status` is `ok`, or one of `no-github` (`candidate.github` unset or not a
  username, or the profile is missing or unreadable), `disabled` (the default:
  `enabled` is not `true`),
  `gh-unavailable` (`gh` not installed or not logged in) and `gh-query-failed`,
  each with `stale: false` and a `reason`. It never blocks: the exit code is
  always `0`.

It writes nothing and never runs `expand` or `github-evidence.mjs`. The modes
show the notice and continue, never change a score because of it, and record it
in the report as Machine Summary `evidence_freshness` (`fresh` / `stale` /
`not_evaluated`, schema in `batch/batch-prompt.md`) plus a
`**GitHub evidence:**` header line when stale. A `--mode match` batch gets the
same run-wide result: its report has no Machine Summary, so the worker puts the
value in the final JSON (`evidence_freshness`, see `batch/batch-prompt-match.md`)
and adds the same header line when stale. Unattended runs ask nothing.

---

## process-quality.mjs

Aggregates candidate-authored `[process-friction]` tags from the Notes column
of `data/active-interviews.md` into a per-company friction signal. The tag
stays free-text on purpose — there's no enforced taxonomy — but here are a
few example friction patterns worth tagging, illustrative and non-exhaustive:

- `[process-friction: call scheduled for a rejection with no info beyond what email would convey]`
- `[process-friction: prescreen repeated info already given in a prior round]`
- `[process-friction: interview rescheduled 2+ times same week]`
- `[process-friction: no confirmation after stated timeline passed]`

---

## set-status.mjs

Canonical tracker write path: strict `states.yml` validation, shared lock, atomic write. Modes and agents call this instead of hand-editing `applications.md`.

```bash
node set-status.mjs <tracker#|company> <state> [--note "..."] [--on YYYY-MM-DD] [--force] [--dry-run] [--json]
node set-status.mjs --row N <state> [--note "..."]          # explicit tracker row ID
node set-status.mjs --report N <state> [--note "..."]       # row whose Report cell links report #N
node set-status.mjs "Company Name" Applied --role "Role"    # narrow match by role fragment
node set-status.mjs --row 12 Applied
node set-status.mjs --report 345 Applied --on 2026-08-01
node set-status.mjs --row 12 --undo                         # take back the last logged change
node set-status.mjs --help                                  # usage + the canonical states, exits 0
```

`--help`/`-h` prints the usage block followed by every canonical state with its
one-line description, read from `templates/states.yml` rather than duplicated —
so the states are answerable at the prompt instead of requiring another file.
It short-circuits before any tracker access and exits 0. A bare invocation with
no operands still prints usage and exits 1, because missing operands are a usage
error rather than a request for help.

A bare number or company name is convenient, but becomes ambiguous when multiple tracker rows exist for a company or when tracker row IDs and report IDs diverge. That divergence is permanent once it starts: `reserve-report-num.mjs` treats tracker row IDs as occupied when it allocates a report number, so a row that never got a report still consumes a number the report sequence then skips — the two counters leapfrog each other and never realign. On a diverged tracker "5" may mean tracker row #5 or report #5, which are different applications. Base selectors resolve the main target, while explicit selectors and filters disambiguate the target row:

- `--row N`: Selects the row whose `#` cell is `N`.
- `--report N`: Selects the row whose `Report` cell links report `N`.
- `--role <role>`: Narrowing selector that refines a company, report, row, or bare-number match when multiple tracker rows exist for a single target.
- `--on <date>`: Specifies an explicit transition date (YYYY-MM-DD) for status logs and notes.
- `--json`: Formats command output as structured JSON.
- `--expect-row <hash>` / `--expect-status <state>`: For a caller that showed the row to a person before writing (`reply-watch.mjs`). Under the lock, refuse the write if any cell but Status differs from the reviewed row (`trackerRowIdentity` in `tracker-parse.mjs`), or if the status is no longer the reviewed one and not already `<state>`. With `--undo`, a row already back at the prior status also passes when the reviewed status is the one being undone. Unlike `--expect-tracker`, a write to another row does not trip them.

### Undo a status change

`--undo` takes the place of `<state>`. It reads the row's last surviving change from `status-log.tsv`, writes that change's prior status back to the tracker, and appends a retraction line (`to` = `-`). Every ledger reader then drops the change, so a mis-clicked Applied leaves no trace in the funnel, and none in `tracker.mjs history` once its next sync rebuilds history from the ledger. Run it again to step back one more change. It refuses, and writes nothing, when the row has no logged change (`nothing-to-undo`, exit 2), when the tracker shows neither the status of that change nor the one before it because someone edited it since, or only the one before it while another row has the same number (`undo-stale`, exit 3), or when the change has no known prior status (`undo-unknown-prior`, exit 1). If the retraction line cannot be written, it puts the old status back and fails (`undo-not-logged`, exit 1). It does not seed a follow-up or start a JD archive. Undoing a move into Applied removes the follow-up pin that move seeded (`followupRetracted` in `--json`), so applying again later seeds a fresh one. It removes only a pin the seeder wrote for that move: no note, set on or after the day of the move, and due on the cadence default from it. Logged follow-ups, pins with a note, dates you chose, and a pin a concurrent move back into Applied relies on all stay. A failed removal is a warning and the undo still succeeds. An undo that was stopped part-way is finished by running it again. When the row is already back at the prior status, it logs the retraction; the ledger cannot tell a stopped undo from a row you set back by hand, so that counts too. Such a repeat leaves the follow-up pins alone. The pin is removed before the row is written, and put back if the undo then fails and the row stays Applied, unless the row has a newer one by then. When the first run moved text from the Status cell to Notes, a repeat with its old `--expect-row` hash is refused (`row-changed`): read the row again.

`--row` and `--report` are mutually exclusive. Because an explicit selector answers the report-mismatch guard rather than overriding it, `--row` bypasses that guard without needing `--force` (which silences the check while the ambiguity is still real).

This is worth preferring in practice, not just in principle. Once the counters have diverged, a bare number trips the guard whenever the row it matches links a report number other than its own `#`, or links no report at all while a different row claims that number as its report — so on a tracker with a wide gap the check keeps firing, and a check that keeps firing teaches callers to pass `--force` by reflex, which disables it everywhere including the cases it was written to catch. Reach for a selector (or the company name) instead.

### Bare numbers vs. explicit selectors

- **Use a bare number** when tracker row IDs and report IDs are identical or when querying interactively.
- **Use `--row N` or `--report N`** in automated scripts, modes, or whenever row IDs and report IDs have diverged to avoid triggering report-number mismatch guards or ambiguous updates. Use `--role` alongside a base selector to narrow down multiple matching roles for a company.

Exit codes (the shared `CLI_EXIT` contract in `tracker-utils.mjs`, so these values are stable across every canonical tracker writer):

- `0` success, including an idempotent no-op re-run that changed nothing.
- `1` for an invalid or conflicting selector, or a non-canonical state.
- `2` when the selector matches no tracker row.
- `3` when a bare numeric selector triggers the report-number mismatch guard (`report-number-mismatch`), a company matches several rows, a row has a cell too many and its Status cell may be another one (`malformed-row`), or a review guard refuses (`tracker-changed`, `row-changed`, `status-changed`).
- `4` when the shared tracker lock is busy — retryable, unlike the others.

Nothing is written on any non-zero exit.

To identify a row before writing to it, [find](#find) resolves a number, company, or role fragment to its full identity and surfaces collisions between the two numbering schemes rather than picking one silently.

## mark-pdf-ready.mjs

The web PDF render path calls this utility after a CV PDF has been generated so
the matching tracker row can be marked ready. It is not normally a manual
day-to-day command. The argument is the report number from the `reports/NNN-...`
filename or Report cell, not the tracker row's `#` value.

```bash
node mark-pdf-ready.mjs <report#>                  # mark the matching row
node mark-pdf-ready.mjs <report#> --dry-run       # validate without writing
node mark-pdf-ready.mjs <report#> --json          # emit machine-readable output
```

The script resolves the report-to-row link, refuses ambiguous matches, and
leaves an already-ready row unchanged. Writes use the same shared tracker lock
and atomic replacement as `set-status.mjs`, so concurrent tracker updates do
not overwrite one another. Exit status `0` covers a successful mark and an
idempotent no-op; `1` is a usage, column, or write error; `2` means the tracker
or report row was not found; `3` means the report matched more than one row,
or the row has a cell too many and its PDF cell may be another one; and `4` means the tracker lock timed out and the operation should be retried.

---

## sync-pdf-flags.mjs

Reconciles the tracker's PDF column (`applications.md`) against `data/pdf-index.tsv`. When a PDF is generated after initial evaluation, this script upgrades matching tracker rows to `✅`. A manifest row counts only while the CV PDF it names is still on disk inside the workspace, so a deleted PDF no longer sets the flag, and a cover-letter row never does. `merge-tracker.mjs` applies the same rule when it syncs flags.

`--prune` mode reconciles `data/pdf-index.tsv` against disk by dropping manifest rows whose PDF files no longer exist or fall outside the `output/` directory. Prune is dry-run by default — pass `--write` to commit changes. `--dry-run` takes precedence over `--write`.

```bash
node sync-pdf-flags.mjs                          # sync PDF flags to tracker (dry-run with --dry-run)
node sync-pdf-flags.mjs --prune                  # preview stale manifest rows whose PDF is missing
node sync-pdf-flags.mjs --prune --write          # prune missing manifest rows from data/pdf-index.tsv
node sync-pdf-flags.mjs --prune --write --json   # JSON output of prune results
```

Exit status: `0` success, `1` invalid option or write error, `2` missing tracker file or unreadable manifest, `4` tracker lock timeout.

---

## backup.mjs

Copies the User Layer to a backup folder. The file list is `USER_PATHS` in `update-system.mjs` (the updater's own list of what is yours: CV, profile, `portals.yml`, everything under `data/`, `reports/`, `output/`, `jds/`, `interview-prep/`, `documents/`, `writing-samples/`, the web app's `.career-ops-web/` stores and more), plus `config/benchmarks.yml`, plus any paths a fork declares in `config/local-paths.txt`, plus the files under `templates/` that are yours (generated per-application CVs and cover letters, and the template variant `config/profile.yml` selects; the shipped templates are not copied). It reads `CAREER_OPS_ROOT` / `.career-ops-data` like every other script. Files are copied whole, and nothing is ever deleted at the destination. Unchanged files (same size and modification time) are skipped, so a repeat run is cheap.

Never copied: `.env` files, `data/cache/`, lock and temp files (except `plugins.lock`, which is yours), editor swap and autosave files of any file (vim `.name.swp`/`.swo`/`.swn`, emacs `#name#` and `.#name`, and `name~`), `.git/` and `node_modules/` folders inside nested checkouts, symlinks and anything under a symlinked folder, and anything outside the User Layer. `data/Connections.csv` (a LinkedIn export), `data/contacts.tsv` and `data/reply-candidates.json` and `output/contacts.vcf` (and any other `.vcf` file) and their `.bak`/`.orig`/`.old`/`.save` copies such as `contacts.tsv.bak` (other people's contact details), are copied only with `--include-contacts` (their editor swap, autosave and lock files stay excluded even then), which is refused with `--provider` or with a `--dest` inside a provider folder at its default location, because a sync client would upload other people's contact details. Add `--allow-synced-contacts` to say they may be uploaded there; the run then still prints a warning. A synced folder moved elsewhere is not detected, so keep contact exports out of any synced folder.

Claude Code's auto-memory for the checkout is outside the data root, in `<config dir>/projects/<slug>/memory/`: the config dir is `CLAUDE_CONFIG_DIR` or `~/.claude`, and the slug is the checkout path with every non-alphanumeric character replaced by `-`. `--include-claude-memory` copies it to `claude-memory/` at the destination by the same rules as every other file (unchanged files skipped, nothing deleted, `.env` files, editor leftovers and symlinks left out). It works with `--provider` and with a synced `--dest`. Memory files are compared byte for byte before being skipped as unchanged (the size and time check alone is not enough for them). When the folder does not exist the run says so and carries on; a folder that exists but cannot be read is a failure. An empty `--claude-memory-dir` value is a usage error (exit `2`). From a linked git worktree the main checkout's folder is used, because Claude Code shares one memory folder per repository. If Claude Code keeps the memory somewhere else (a session started in another folder, a plugin install, or a Claude Code setting that moves it), name the folder with `--claude-memory-dir <dir>`: it implies the copy, and a folder that does not exist is then a failure (exit `1`). A destination that holds the memory folder, or sits inside it, is refused. If a fork declares its own `claude-memory` path in `config/local-paths.txt`, that path is backed up as usual and the memory copy is reported as failed instead of writing over it. The `--json` result reports the number of memory files as `claudeMemory`; they do not count towards the "nothing to back up" check on the data root.

Nothing is chosen for you: pass `--dest` or `--provider`, or set `CAREER_OPS_BACKUP_DIR`.

```bash
node backup.mjs --dest ~/Backups/career-ops
node backup.mjs --provider google-drive    # <Google Drive>/Backups/career-ops; also dropbox | onedrive | icloud
node backup.mjs --provider google-drive --account work@example.com   # when several accounts are signed in
node backup.mjs --provider dropbox --folder Work/career-ops       # folder under the drive (default Backups/career-ops)
node backup.mjs --dest ~/Backups/career-ops --include-contacts # also copy the four contact files
node backup.mjs --provider google-drive --include-contacts --allow-synced-contacts  # contacts into a synced folder: the sync client uploads them
node backup.mjs --dest ~/Backups/career-ops --include-claude-memory  # also copy Claude Code's auto-memory into claude-memory/
node backup.mjs --dest ~/Backups/career-ops --claude-memory-dir ~/notes/claude-memory  # the same, from a memory folder you name
node backup.mjs --dest ~/Backups/career-ops --dry-run             # print the counts and bytes that would be copied, copy nothing
node backup.mjs --dest ~/Backups/career-ops --json                # machine-readable result
```

Where it goes, first match wins: `--dest`, then `CAREER_OPS_BACKUP_DIR`, then the drive folder `--provider` names. With more than one drive found it stops and asks for `--account` or `--dest` instead of guessing. The destination's parent folder must already exist (so an unmounted drive never gets a stray local folder; for `--provider` that is the drive folder itself, and `Backups/career-ops` is created under it). Agent-tool settings (`.claude/`, `opencode.json`, `plugins.local/`) are left out when the destination is in a recognized sync folder, and the run says so, and a destination inside your career-ops files is refused.

A file that cannot be read or copied is listed and the run carries on with the rest. A run that finds no files at all (a mistyped `CAREER_OPS_ROOT`, say) says so and exits `1` instead of reporting success.

Exit status: `0` success, `1` one or more files failed to copy or nothing was found to copy, `2` no usable destination, invalid option or an unsafe data root (an unreadable one is a failed file, exit `1`).

---

## stats.mjs

Aggregates lifetime pipeline stats into one JSON report. Stats include tracker, scanner, portals, follow-ups and runs. Reads from data/applications.md, data/scan-history.tsv, portals.yml, data/follow-ups.md and data/scan-runs.tsv. If a file doesn't exist yet, the section turns into null.

```bash
node stats.mjs --summary             # returns human-readable table
node stats.mjs                       # returns json
```
On a fresh clone, with no data yet, the JSON format is as follows:

```
{
  "metadata": {
    "generatedAt": "2026-07-07",
    "sources": {
      "tracker": false,
      "scanHistory": false,
      "followups": false,
      "portals": false,
      "scanRuns": false
    }
  },
  "tracker": null,
  "funnel": null,
  "scan": null,
  "portals": null,
  "followups": null,
  "runs": null
}
```

With --summary it returns:

```
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
Pipeline Stats — 2026-07-07
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
Tracker:    — no data (data/applications.md missing)
Scanner:    — no data (data/scan-history.tsv missing)
Portals:    — no data (portals.yml missing)
Follow-ups: — no data (data/follow-ups.md missing)
Runs:       — no data (data/scan-runs.tsv missing; created by the next scan)
```

---

## community-asks.mjs

The one-time community asks. career-ops never phones home, so it asks for support in words, rarely, and at the right moment: a GitHub star after the first saved evaluation report, then the manifesto after five reports and at least seven days after the star. The star ask comes with a small drawing in a fenced block of its own, which the agent copies exactly, and names the user's evaluation count from five reports on. The Hired Wall ask lives in `hired-share.mjs`. Each ask is shown at most once, never two in one run, and never in CI, batch workers (`CAREER_OPS_HEADLESS`, `CAREER_OPS_BATCH_STATE`) or headless Claude Code (`sdk-*` entrypoints).

```bash
node community-asks.mjs next            # prints the one ask that is due, or nothing; always exits 0
node community-asks.mjs open star       # opens the page after the user said yes (or: open manifesto)
node community-asks.mjs status          # the state as JSON
node community-asks.mjs off             # never ask again; CAREER_OPS_NO_ASKS=1 does the same without writing
```

`next` claims `data/.community-asks/<ask>` with an exclusive create before it prints, so an ask comes once even with two sessions open, and a data folder it cannot write means no ask at all. The script makes no request of its own: `open` hands one fixed URL to the system's browser opener, and starring or signing is always the user's own click.

## data/scan-runs.tsv

`scan.mjs` appends one row to this file after each non-dry scan run, recording how many companies/boards it checked, how many postings it found vs. filtered out vs. flagged as duplicates vs. added, and how many errors occurred. `--dry-run` scans never write to this file. The columns, in header order:

* `timestamp` — ISO timestamp of the scan
* `status` — `completed` for a run that finished, `failed` for one that died after the sweep started (#2643). `stats.mjs` counts every accepted row in `totalRuns`, `failedRuns` and `lastRunDate`, and only `completed` rows in `avgFoundPerRun`, `avgNewPerRun` and `filterRemovalPct`
* `companies` — number of companies scanned this run
* `boards` — number of job boards scanned this run
* `found` — total postings found
* `filtered_title` — filtered out by title mismatch
* `filtered_tier` — filtered out by tier
* `filtered_location` — filtered out by location
* `filtered_posting_age` — older than `max_posting_age_days`
* `filtered_salary` — filtered out by salary
* `filtered_content` — filtered out by content
* `filtered_cooldown` — skipped because you recently applied to the same company + role and are still in the waiting period
* `dupes` — duplicate postings skipped
* `new_added` — new postings actually added to the pipeline
* `errors` — number of errors during the run
* `filtered_blacklist` — skipped because the company is on your `data/blacklist.md` do-not-apply list (#1742)
* `filtered_visa` — dropped by `visa_filter`
* `filtered_posted_date` — outside the `--since` / `--posted-after` / `--posted-before` bounds
* `filtered_country_eligibility` — dropped by `country_eligibility_filter` (#2093)
* `boards_failed` — boards the run could not read at all (their postings were never seen), after every retry; listed by name in the run summary's ❌ block
* `boards_recovered` — boards that failed during the sweep (transient error, 429 or Cloudflare challenge) and were read on a retry

As the project is in continuous development, to parse for a stat we recommend doing it by column header instead of position. A file created by an older release keeps its old header while new rows carry the current columns; `node migrate-scan-runs.mjs` reports the mismatch, and `node migrate-scan-runs.mjs --apply` rewrites the file onto the current header after saving `<file>.bak`.
