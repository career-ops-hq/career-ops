# Data Contract

This document defines which files belong to the **system** (auto-updatable) and which belong to the **user** (preserved by updates).

## User Layer (preserved by updates)

These files contain your personal data, customizations, and work product. Updates preserve user-owned files. The updater may create or replace only these system-owned `.gitkeep` scaffolds inside user-layer directories: `data/.gitkeep`, `data/offers/.gitkeep`, `data/parser-output/.gitkeep`, `jds/.gitkeep`, `output/.gitkeep`, and `reports/.gitkeep`. It never checks out or modifies any other user file in those directories.

| File | Purpose |
|------|---------|
| `.career-ops-web/chats/*.json` | Local assistant conversation history (gitignored, not verified profile facts); only the chat API writes these files |
| `.career-ops-web/cv-studio/*.json` | Your CV Studio edits to a tailored CV, one file per report number (gitignored); only the CV Studio API writes these files |
| `.career-ops-web/runs/*.md` | Local logs for finished web worker runs, one file per job ID. A stopped evaluation records its reason, whether confirmation is required, and the message shown to the user. These files are gitignored, preserved by updates, and included in user-layer backups. Only `POST /api/runs/save` writes them. |
| `cv.md` | Your CV in markdown. An entry whose first non-blank line under its heading is `<!-- visibility: hidden -->` never reaches a generated CV; `<!-- visibility: ask -->` only with your OK per application (`verify-cv-facts.mjs --allow-ask=<id>`, the heading as a slug). The same marker works in `article-digest.md`. Renaming a heading changes its id, so an approval for the old id stops the check with an error |
| `config/profile.yml` | Your identity, targets, comp range |
| `config/cv-facts.json` | Your CV fact-check allowlist and forbidden phrases |
| `config/privacy.yml` | Your privacy-guard values: the email, phone, address and other personal details the guard blocks from outbound LLM requests (gitignored; copy `config/privacy.example.yml` here and edit, see `docs/PRIVACY.md`). `CAREER_OPS_PRIVACY` points the guard at another path |
| `config/benchmarks.yml` | Your market calibration benchmark overrides (optional; copy `templates/benchmarks.yml` here and edit — read by `funnel-velocity.mjs`) |
| `config/local-paths.txt` | Files *this clone* owns that upstream does not ship — one repo-relative path per line (optional; copy `config/local-paths.example.txt` here and edit). See [Fork-local paths](#fork-local-paths) below |
| `config/system-overlay.txt` | System files this install edits and wants three-way merged with upstream on every update — one repo-relative file per line (optional). See [System file overlays](#system-file-overlays) below |
| `modes/_profile.md` | Your archetypes, narrative, negotiation scripts |
| `modes/_custom.md` | Your house rules, custom workflows & output preferences (procedural — survives updates) |
| `modes/_brief.md` | Your compact profile brief (~1.5–2K tokens) read by the two-pass triage first pass |
| `voice-dna.md` | Your writing voice guardrail — banned words, anti-AI-slop rules, tone (optional) |
| `article-digest.md` | Your proof points from portfolio |
| `interview-prep/story-bank.md` | Your accumulated STAR+R stories |
| `interview-prep/{company}-{role}.md` | Company-specific interview prep reports (written by `/career-ops interview-prep`) |
| `interview-prep/{company}-{role}-plan.ics` | The `interview/plan` time blocks as a calendar file (written by `plan-ics.mjs`) |
| `interview-prep/sessions/*.md` | Interview sessions — real transcripts + mock sessions (sensitive: real names/companies; gitignored except scaffold). Drives `patterns` Step 1b targeting signal and `interview-redflag` analysis. Scaffold files (`README.md`, `.gitkeep`) are system-owned. |
| `documents/*` | Your profile intake sources — master CV, LinkedIn export, diplomas, reference letters, an AI assistant's export (`docs/INTAKE_AI_EXPORT.md`), and `notes/*.md`, the "What I did" notes saved on a report page (written by `web/src/app/api/match-notes/route.ts`, one file per note, naming its report and requirement) (PII — gitignored except scaffold; read locally by `intake.mjs`, see `modes/intake.md`). Scaffold files (`README.md`, `.gitkeep`) are system-owned. |
| `data/.hired-share-state.json` | Hired Wall ask-state (asked/shared/later/never per hire) — the anti-nag memory; never committed, never read by anything but `hired-share.mjs` |
| `data/.community-asks/` | Community-ask markers (`star`, `manifesto`, `off`): one file per ask, created the moment it is shown — the anti-nag memory of `community-asks.mjs`; never committed, never read by anything else. Updates keep it, so an ask never comes back after an update or a reinstall that keeps the data |
| `data/.career-ops-index.json` | Local state of the career-ops index (`lib/career-ops-index.mjs`): your answer to the one-time question (`consent`: `yes` or `no`, and when) the catalog time of the last complete read (`last_catalog_built_at`), and per search (`searches`) the catalog time of its last complete read, sent as `first_seen_since` on the next scan, plus the cursor to go on from while a read is cut short. Written by `scan.mjs` (the question on a terminal, or `node scan.mjs --index-consent yes|no`), never under `--dry-run`; `index: on` or `off` in `portals.yml` overrides the stored answer. Safe to delete: the question comes back and the next read starts from the last week |
| `data/.career-ops-map-recheck.jsonl` | The career-ops Map offers `--verify` set aside because their page showed no Apply control (or too little text to hold one): one JSON line each with `company`, `title`, `url`, `location` and `held_on`, the day first set aside, plus `employmentType` and `workplaceType` when the Map gave them. A portal is read whole on every scan, so its postings are checked again anyway; the Map only sends what is new, so `scan.mjs` offers these again with each Map read and drops them once decided or after 14 days. Written by `scan.mjs`, never under `--dry-run`; with none left the file goes. Safe to delete: those offers are then not checked again |
| `data/share-companies.json` | The share question after a scan (`employers-gap.mjs`): when it was last shown, the board addresses it counted then, and your answer (`yes` or `no`, and when). The question comes back at most every 30 days, and only with boards it did not count before. Written by `scan.mjs` and `node employers-gap.mjs --answer yes|no`; never in a scheduled run, CI, `--json` or `--dry-run`. Safe to delete: the question can come back after the next scan |
| `data/share-companies.txt` | The boards you chose to share, one address per line, as `node employers-gap.mjs --out data/share-companies.txt` left them (only boards that listed jobs when checked). `--send` sends these addresses to career-ops.org and nothing else; if that fails, the file stays for a pull request. Safe to delete |
| `data/career-ops-map-held.jsonl` | The career-ops Map offers a scan held back past `index_per_company` in `portals.yml` (default 5 per company): one JSON line each with `company`, `title`, `url`, `location` and `held_on`, nothing else. Written by `scan.mjs`, never under `--dry-run`. `node scan.mjs --index-held` lists them; `node scan.mjs --index-held-add all` (or a company name) moves them to `data/pipeline.md` and `data/scan-history.tsv` and removes them here; with none left the file goes. Safe to delete: those offers are then gone, since the Map only sends what is new since the last read |
| `data/.gitkeep` | System-owned empty directory scaffold; the updater writes only this exact file and preserves all user files in `data/` |
| `data/offers/.gitkeep` | System-owned empty directory scaffold; the updater writes only this exact file and preserves all user files in `data/offers/` |
| `data/parser-output/.gitkeep` | System-owned empty directory scaffold; the updater writes only this exact file and preserves all user files in `data/parser-output/` |
| `data/intake-state.json` | Fingerprints of already-ingested intake sources (written by `node intake.mjs --commit`; makes re-runs propose only new material — safe to delete, next intake re-proposes everything) |
| `data/intake-snapshots/` | Extracted text of each committed intake source, one `{sha256 of the documents/ path}.txt` per source (written by `node intake.mjs --commit`, read by `node intake.mjs --diff <path>` to show what changed since the last commit). A second copy of the source text, so it is as personal as `documents/*`. Safe to delete: `--diff` then prints the full text once, and the next `--commit` writes it again |
| `portals.yml` | Your customized company list |
| `config/plugins.yml` | Your plugin activation toggles (opt-in; seeded from `config/plugins.example.yml`) |
| `opencode.json` | Your OpenCode project config (MCP servers, model, formatter, LSP) — gitignored, copy `opencode.example.json` to start |
| `plugins.local/` | Your own / private plugins (never auto-updated) |
| `plugins.lock` | Integrity pins + recorded consent for your enabled plugins (generated; never auto-updated) |
| `templates.lock` | Which template packs `templates.mjs` installed, from where, with a sha256 per file. Lives in the data root; the packs themselves install under `templates/<id>/` in the checkout. Records are grouped by checkout (its path from the data root), so checkouts that share a data root do not touch each other's packs (generated; never auto-updated) |
| `templates/<id>/*` | Files `templates.mjs` installed from a template pack, each listed in `templates.lock`. They are yours once installed: `update-system.mjs apply` does not overwrite or prune a file that the data root's `templates.lock` records for this checkout, even with `--force`. It stops if it cannot read that lock, if a pack is being installed, removed or backed up, or if the release cannot be checked out without replacing a pack's folder or file. By then it may have loaded the release's own updater files; it puts yours back when it stops, but not if it is killed partway. After that, `update-system.mjs rollback --force` restores the committed versions of everything but recorded pack files, and the next `apply` asks you to delete `.update-lock`. A pack file with no such record, because `templates.lock` is missing or the pack was installed with another data root, is treated like any other file under `templates/`: if the release ships the same path, a plain `apply` keeps yours and `apply --force` replaces it, after trying to save a `.bak`. No `.bak` is saved when the release ships a file where the pack's folder is, which `--force` replaces whole, or a folder where the pack's file is, which even a plain `apply` replaces. `update-system.mjs rollback` leaves the same recorded files alone, with or without `--force`: it neither replaces nor removes them, and it skips a path that would take the place of a pack's folder. It also stops, before changing anything, if it cannot read that lock or if a pack is being installed, removed or backed up. `templates.mjs add` refuses an `<id>` whose directory already exists unless the lock says it installed it. |
| `data/applications.md` | Your application tracker (source of truth) |
| `data/role-change-radar/*.json` | Local Role Change Radar baselines, plain-text captures, provenance, timestamps, SHA-256 hashes, comparisons and per-comparison review state. Written only by manually triggered Radar actions through `role-change-radar.mjs`, using locks and atomic replacement. Never overwrites archived reports or the tracker. Gitignored by `data/*`; deleting it loses Radar history and future-check baselines. |
| `data/career-profile.yml` | Your source-backed Master Career Profile; written only after explicit review of imported CV facts |
| `data/applications.db` | Derived query index over `applications.md` and `status-log.tsv` (SQLite, rebuilt by `node tracker.mjs sync`). Its `status_events` table, read by `tracker.mjs history`, is derived from the ledger: every sync rebuilds a row's events from `status-log.tsv` folded through `foldObservations()` in `funnel-velocity.mjs`, so `correction` and retraction lines apply. The one thing it adds is a status the ledger does not explain (a hand edit in `applications.md`, which writes no ledger row), recorded as observed at the sync that saw it and shown by `history` as `(no ledger row; observed at sync)`. Safe to delete: the next sync rebuilds every ledger-derived event exactly, and only those hand-edit observations are lost |
| `data/pipeline-archive.json` | Your pipeline view archive: the tracker rows you put away from the web UI's ALL tab, as a list of row keys. A view flag only: it never changes `applications.md`, a status or a report. Written only by the web UI (ARCHIVED tab), atomically; deleting it brings every archived row back to ALL |
| `data/pipeline.md` | Your URL inbox |
| `data/shortlist.md` | Your first glance at the pending queue (derived: rewritten by `first-glance.mjs` on every successful run that finds a pipeline file, or by the prompt in `docs/AUTOMATION.md`; safe to delete, unless `CAREER_OPS_PIPELINE` or `CAREER_OPS_TRACKER` points at this file: it is then your inbox or your applications tracker, and the only copy) |
| `data/scan-history.tsv` | Your scan history: one tab-separated row per posting the scanners have seen. Columns are append-only — a new column goes at the end and existing ones never move — so older rows may have fewer columns, and a missing cell reads as empty. The column order is declared in `lib/scan-history-columns.mjs`; what each column holds is in the Scan History table of `modes/scan.md`. A cell that would run as a spreadsheet formula is stored with one extra leading `'`; `parseScanHistoryLine` removes it. No scan removes a row. `node detect-reposts.mjs --retain-days N` drops rows first seen more than N days ago and keeps the previous file as `.bak`; a posting whose row is dropped can come back as new if its board still lists it (see `docs/SCRIPTS.md` → reposts). |
| `data/liveness-checks.tsv` | Last liveness verdict per posting URL: `url\tchecked_at\tresult\tcode` (`active`, `expired` or `uncertain`; `checked_at` is the local observation time with its UTC offset, `YYYY-MM-DDTHH:MM:SS+HH:MM`; `code`, the reason the check could not tell, only on an `uncertain` row), one row per URL, rewritten in place by `check-liveness.mjs`. A conclusive verdict always beats an uncertain one, so `uncertain` is kept only while the posting has no conclusive answer; between two of the same kind an older observation never replaces a newer one. Read by `lib/posting-facts.mjs` for the Today page. Safe to delete: the next liveness check starts it again |
| `data/scan-runs.tsv` | Your per-run scan counters (appended by `scan.mjs`, read by `stats.mjs`) |
| `data/scheduled-jobs.json` | Your local scheduled-scan definitions, queue, and bounded run history (written by the web UI and `web/scripts/scheduled-jobs-runner.mjs`) |
| `data/portal-health.tsv` | Consecutive reachability status for scanned portals (appended by `scan.mjs`; statuses: `reachable`, `empty`, `slug_gone`, `network`, `auth`, `server`, `unknown`, `rate_limit`, `unverified_zero`, `partial` — the later ones joined the vocabulary over time, so older files carry only the first four; `rate_limit` means HTTP 429 and counts toward the failure streak, not as an empty board; `unverified_zero` means a provider returned no jobs without any observed successful HTTP response, and `partial` means the provider said it read the board only partly (page cap, rate limit, fetch error; see `lib/board-truncation.mjs`); `unverified_zero` counts toward the failure streak, while `partial` resets it, since the board answered, and repeats are reported on their own line). It gains one row per scanned portal per scan, about 45 bytes each, so 130 portals scanned daily add about 2 MB a year; no command prunes it. Safe to delete when no scan is running: the next scan starts a new file and every streak restarts from zero, so a dead board is flagged again after `portal_health_threshold` more failed runs (default 3), and `stats.mjs --prune` lists no board as never produced until the new file covers `portal_prune_quiet_days` (default 30) |
| `data/dead-boards.tsv` | Boards that returned three consecutive 404s during mass reverse ATS sweeps (written by `scan-ats-full.mjs`; unlike `data/portal-health.tsv`, this does not track the user's configured portals; re-probed after 30 days — safe to delete, the next sweep rebuilds it) |
| `data/unreachable-boards.tsv` | Boards unreachable on their latest check during mass reverse ATS sweeps, with the cause of each (written by `scan-ats-full.mjs`; a board that answers again leaves the file; each sweep reads it to keep the rows for boards it has not checked again; it never changes which boards are scanned — safe to delete, but a row only returns once its board is checked and fails again) |
| `data/cache/provider-ids/<provider>.json` | Values a provider resolved on one scan and reuses on the next, one JSON object per provider (written by `scan.mjs` and `scan-ats-full.mjs` through `provider-id-cache.mjs`; join.com keeps company ids here) — safe to delete, the next scan looks them up again |
| `data/cache/http/` | Board responses saved for a few minutes so a repeat `scan` can reuse them (written by `scan.mjs` through `providers/_http-cache.mjs`). Each file name is a hash. The URL is not stored, because a query string can carry a token. Safe to delete. The next scan downloads the boards again. |
| `data/application-kits/*` | Your application kits from the web **New application** page (`/workspace`): one `{id}.json` per kit (pasted job description and questions, drafted cover letter, answers and outreach, plus `appliedAt` and the tracker row once marked applied) and its tailored CV draft `{id}-cv.md`. Written by `web/src/app/api/application-kit/route.ts` with atomic replacement; tracker and status changes go through `merge-tracker.mjs` and `set-status.mjs`, never written here. Contains personal data, gitignored by `data/*`. Deleting a kit removes only its drafts; the tracker row stays |
| `data/follow-ups.md` | Your follow-up history |
| `data/active-interviews.md` | Your active interview processes, incl. inline `[process-friction]` notes (read by `process-quality.mjs`) |
| `data/agent-inbox.md` | Your request queue drained at session start (written by `agent-inbox.mjs`; `add` appends, and `add --supersede` can also tick existing pending items); `data/agent-inbox.md.once` (beside the real queue file) lists the keys `add --once` queued, so a retried add queues nothing twice: an add whose key cannot be recorded takes its item out again and fails |
| `data/reply-candidates.json` | Your normalized employer-reply candidates (subject, body, sender, signal, plus optional `received_at`/`date` — read by `reply-watch.mjs`; a reliable received date is required for date-guarded company-wide rejection suggestions) |
| `data/reply-proposals/*.json` | Local integration status proposals with quoted evidence; read-only until explicit review in `reply-watch.mjs`. Acceptance writes status plus a `[reply-proposal:<digest>]` Notes receipt atomically through `set-status.mjs`; keep receipts to prevent replay. See `docs/REPLY_PROPOSALS.md` for the v1 draft contract; the format may change until a real producer writes to the directory. |
| `data/mailbox/*` | The `mailbox` mode's state: what each sorted Gmail thread was given (`state.json`, so the next run sees what you archived or starred), every applied label change (`log.jsonl`, for `undo`), the senders you keep (`keep.json`), and the last `report.md`. These hold thread and message ids, sender addresses you kept, sender domains and categories, never email text; the report also names the tracker company and role of each to-do. From `query` to `commit`, each run also has its own folder `run-<id>/`: `query.json` (what the search covered), `fetched.json` (senders and subjects), `records-*.json` (quotes), `plan.json` (quotes, in its proposals' evidence), `failed.json` and `changed.json` (label changes not applied). `commit` deletes that run's folder; `clean --run <id>` does too, after a no or a HALT before the label changes were applied (after a `commit` HALT that keeps the plan, run that commit again instead: its plan is the only record of the applied changes; a HALT that says to start again with `query` has already logged them for `undo` and deleted the run). `clean` without an id deletes the folders of runs older than a day, except one whose commit stopped, so a stopped run's folder can stay on disk until then. `backup.mjs` does not copy run folders. While a `commit` or `plan` runs there is a `commit.lock` or `run-<id>/plan.lock` directory. Written only by `mailbox.mjs` and the mode. Deleting `data/mailbox/` makes the next run treat recent mail as new, sorts kept senders as junk again, and leaves past label changes without `undo`. |
| `data/learning/*` | Your retro state: the candidates and reply files, pending checks, and the ledger of accepted and rejected rules (written by `learn.mjs`, never loaded into a prompt) |
| `data/pdf-index.tsv` | PDF↔report linkage manifest (written by `generate-pdf.mjs`, and by `attach-pdf.mjs` for a PDF made outside career-ops, keyed `tracker:<#>` when its row has no report; read by `find.mjs`, the dashboard, and the `email` mode) |
| `data/offers/*` | Your received offers/contracts, promise notes, prep reports, and reply drafts (PII — gitignored in the default checkout; external data roots need their own ignore rules; written by the `offer-prep` mode) |
| `data/outcomes/*` | Your application outcome logs and archived application artifacts (written by the `outcome` mode) |
| `data/salary-observations.tsv` | Your append-only compensation observation log: `{tracker#}\t{date}\t{desired\|advertised\|actual}\t{amount}\t{currency}\t{source}\t{note}`. Written by interactive modes when a figure is stated/confirmed; never edited in place. Column 1 is a **tracker#** — the `#` of the row in the active tracker file (`data/applications.md` in the default layout), not a report number. The two counters diverge permanently once any row exists without a report, so a number copied off a `reports/{###}-*.md` filename can name a different application; padding is not identity, so `29` and `029` are the same row. Advertised figures come from reports' `advertised_comp` instead — reports are themselves observation sources, reached through the tracker row's Report link rather than by matching numbers. Read by `salary-gap.mjs` |
| `status-log.tsv` (sibling of the active tracker file — `data/status-log.tsv` in the default layout) | Your append-only status transition ledger: `{tracker#}\t{date}\t{from}\t{to}\t{source}\t{note}`. Appended by `set-status.mjs` next to wherever the tracker lives, on every real status change (the tracker stays the source of truth for *state*; the ledger records *when* transitions happened); never edited in place — corrections are new `correction`-source lines. An unknown from- or to-state is the sentinel `-`, never an empty cell; the two columns then diverge, with a from of `-` parsing to null (no prior state) and a to of `-` preserved as the literal unknown-target sentinel, while an empty cell is rejected as `unknown from-state ""` or `unknown to-state ""` for its own column. The source column is a closed set whose members are `VALID_SOURCES` in `funnel-velocity.mjs` — that declaration is the authority, so this contract points at it rather than restating a list that goes stale the next time a writer is added. Any value outside the set parses but is counted as an unknown source and excluded from the funnel, so per-writer detail belongs in the note column rather than namespaced onto the source. Read by `funnel-velocity.mjs` and `company-history.mjs`, and by `tracker.mjs sync`, which derives `applications.db`'s `status_events` from it (see the `data/applications.db` row: the ledger is authoritative, the table adds only status changes no ledger row explains) |
| `data/upskill/*` | Your skill-gap analysis reports (written by the `upskill` mode) |
| `data/blacklist.md` (or `data/blocklist.md`) | Your do-not-apply list (opt-in — absence = no filtering; never auto-populated: only you, or the agent on your explicit instruction, write to it. Its `Scope` is `company` (default: normalized feed company name) or `domain` (the Company cell is a hostname suffix matched to the posting URL); no parent/subsidiary relationship is inferred. Respected by `scan.mjs`, by `discover-new-companies.mjs`, `discover-ats.mjs` and `employers-pick.mjs` (a blacklisted company is never proposed, probed, written to `portals.yml`, or offered back by the picker), and by the `auto-pipeline`/`oferta`/`apply` gates; never a scoring input. The discover scripts, `scan.mjs`, `employers-pick.mjs` and the batch runner read `{DATA_ROOT}/data/blocklist.md` when that file exists and `{DATA_ROOT}/data/blacklist.md` otherwise, overridable with `CAREER_OPS_BLOCKLIST` or `CAREER_OPS_BLACKLIST`; `--include-blocklisted` is the same flag as `--include-blacklisted`) |
| `data/references.md` | Your list of professional references (opt-in — absence = the agent has none to offer; never auto-populated: only you, or the agent on your explicit instruction, write to it; copy `templates/references.example.md` to start). Its `Consent` column (`yes`, `ask-first`, `no`) is the only thing the `apply` mode trusts, at Step 6a: it types a row into a form's reference fields only when the row says `yes`. Third-party contact details (PII): gitignored with the rest of `data/` in the default checkout; external data roots require their own ignore rules (see Custom Data Directory). Reading the list with a hosted AI assistant sends the rows it reads to its AI provider; eligible details are entered into the employer’s form. Never written into reports, the tracker, logs or generated documents |
| `data/assessments.tsv` | Your append-only skills-assessment log: `{date}\t{company}\t{report#\|-}\t{platform}\t{subject}\t{threshold%\|-}\t{score%\|-}\t{stale_note}`. Appended by `node assessment-log.mjs add`; never edited in place. Empty stale_note = no staleness observed. Optional trailing cells for take-home / demo-recording assignments: `{kind}\t{deadline}\t{deliverable}\t{requirements_url}\t{submitted_at}\t{proof}` (kind `skills-test` when absent; a submission is a new appended row via `assessment-log.mjs submit`). Read by `assessment-log.mjs` |
| `data/contacts.tsv` | Your job-search phonebook (third-party PII — gitignored in the default checkout; external data roots need their own ignore rules): `{name}\t{company}\t{type}\t{title}\t{phone}\t{email}\t{linkedin}\t{tracker#\|-}\t{notes}`. `type` optional; when present must be one of the enum (recruiter\|hiring-manager\|peer\|interviewer\|internal-referral\|other), else flagged in `quality`. Written by the `contacto` mode only after you confirm; lines are updated in place when a contact's details change (unlike the append-only salary log). Read by `contacts.mjs` |
| `data/Connections.csv` | Your LinkedIn connections export (third-party PII — gitignored in the default checkout, so external data roots need their own ignore rules; never committed, never touched by the updater). Placed here by you: LinkedIn → Settings → Data Privacy → Get a copy of your data → Connections. Read fresh on every run by `linkedin-join.mjs`, which writes no cache, index or sidecar state, so the file is disposable — delete it after use and re-export when you need it again. The file itself never enters a prompt and never leaves the machine. Its **output** does reach your CLI's context when you ask the agent to run the join, and from there your AI provider sees it: the name, title, LinkedIn URL and email of each matching connection. By default the join matches every company in your tracker and `portals.yml`; `--company <name>` limits it to one; run it in a plain terminal instead if you would rather it didn't. Only rows you paste by hand reach `data/contacts.tsv` |
| `data/writing-profile.json` | Your writing habits, measured from `writing-samples/` by `writing-profile.mjs`: per sample, the mean and longest sentence, contractions and first-person "I" per 100 words, plus the range across your samples. Plain counts, no model involved; each number names the sample it came from. Rebuilt by running `node writing-profile.mjs`, and never edited by the updater. Read by `generate-cover-letter.mjs`, which prints a note on stderr when a letter sits well outside that range (never blocks the PDF). `_profile.md` stays the authority on voice; this file is only a ruler |
| `writing-samples/*` | Your personal writing samples for style calibration (except `writing-samples/README.md`, which is system-owned documentation delivered by updates) |
| `reports/*` | Your evaluation reports, including optional `job_facts_cache` metadata; `reports/.gitkeep` is the system-owned directory scaffold and may be replaced by the updater. `evaluation-cache.mjs` projects only the public allowlist documented in `batch/batch-prompt.md`; candidate-fit data never enters the reusable job-facts payload. Reports and application bundles remain private user-layer files. No sharing or separate cache store is introduced. |
| `batch/tracker-additions/*.tsv` | Pending tracker rows, one TSV per evaluation (gitignored). `merge-tracker.mjs` reads them from the data root, not the checkout |
| `output/*` | Your generated PDFs, named `{NNN}-{company-slug}-{kind}-{candidate-slug}-{YYYY-MM-DD}[-{variant}].{ext}` (#6667, audited by `check-output-names.mjs`); `output/.gitkeep` is the system-owned directory scaffold and may be replaced by the updater. **`output/` holds deliverables only.** Agent working files that are not deliverables (company-history and role-clarity JSON, proposed-CV and CV-change proposals, coverage reports, cover drafts) go in the one subdirectory `output/diagnostics/`, named `{NNN}-{company-slug}-{kind}[-...].{ext}` (for example `024-zep-company-history.json`). Render payloads and render logs are temporary and are deleted after a successful render. `check-output-names.mjs` accepts `diagnostics/` and `upload/` (the recruiter-named CV copies from `generate-pdf.mjs --upload-copy` or `cv.upload_copy`), reports any other subdirectory, and never renames or deletes anything. **One legacy exception:** scans written by `github-evidence.mjs` before #7006 sit in `output/` as `github-evidence-{YYYY-MM-DD}.{md,json}`. New scans are written to `output/diagnostics/` with the same name (they have no report number: they describe you across all repos). `evidence-freshness.mjs` and `github-evidence.mjs` read both places through `lib/github-evidence-paths.mjs` and take the newest by date, so old scans still count. Nothing is moved for you; move them by hand if you like. `check-output-names.mjs` keeps accepting the legacy names in `output/` until the fallback has shipped for a release, then the exemption goes |
| `jds/*` | Your saved job descriptions; `jds/.gitkeep` is the system-owned directory scaffold and may be replaced by the updater |
| `templates/cv-{candidate}-{company-slug}.html`, `templates/cover-{candidate}-{company-slug}.html` | Your per-application generated CVs/cover letters, for installs that save the HTML twin under `templates/` instead of `output/` (#3636). `templates/` is otherwise system-owned (base CV/cover templates), so these are recognized by name rather than directory: anything under `templates/` starting with `cv-` or `cover-` that is NOT one of the shipped `cv-template*.html` / `cover-letter-template*.html` files is treated as your data — see `isGeneratedTemplateArtifact()` in `update-system.mjs` |
| `templates/cv-template.{name}.html` / `.tex`, `templates/cover-letter-template.{name}.html` / `.tex` | Your own named CV/cover-letter template variant, when `{name}` matches `cv.template` / `cover_letter.template` in `config/profile.yml`, or in the profile an exported `CAREER_OPS_PROFILE` names (the updater never loads a `.env`; it reads both, and skips with a warning a data-root profile it cannot parse while the override is the one in force; the convention `cv-templates.mjs`'s `resolveTemplate()` reads — see its `KINDS`). `templates/` is otherwise system-owned, and a variant file this install created shares that directory and naming shape with the real shipped variants (`cv-template.zh-minimal.html`, ...), so it is recognized by cross-referencing the configured template name rather than by directory — see `isUserConfiguredTemplateVariant()` in `update-system.mjs`. An unconfigured or differently-named `cv-template.*.html` file is not covered by this carve-out and is still managed as a system file (updated or pruned normally). This is distinct from `templates/cv-{candidate}-{company-slug}.html` / `templates/cover-{candidate}-{company-slug}.html`, which is generated per-application *output*, not an authored template *variant*. |
| `data/templates/*` | Your own named CV/cover-letter templates, in the same naming as `templates/` (`cv-template.{name}.html`, `cover-letter-template.{name}.html`, or a pack subdirectory). `cv-templates.mjs` searches this directory under the data root alongside the checkout's `templates/`, and a name found in both resolves to your file. The updater never touches it, so a template here needs no `cv.template` / `cover_letter.template` carve-out. `doctor.mjs` warns, without blocking anything, about a template here that no longer resolves or that lacks a slot every shipped variant keeps |

### Fork-local paths

The two lists above describe *this project*. A fork usually carries files the project has never heard of — a nightly runner, an `.mcp.json`, a private fixtures directory. Those files are in the user layer by every definition that matters, but they cannot be added to `USER_PATHS`: that array lives in `update-system.mjs`, which `apply` overwrites and which git re-merges on every sync. The declaration would be erased by the process it exists to constrain.

`config/local-paths.txt` moves the declaration outside that blast radius. It is gitignored by default, read at runtime, and merged into the user layer for both the updater's safety check and `validate-system-paths-coverage.mjs`:

```text
# one repo-relative path per line; blank lines and # comments ignored
run-nightly.ps1
.mcp.json
qa-fixtures/          # trailing slash = everything under this directory
```

Absent file means no extra paths — identical to the behaviour of every install that never creates one.

Three declarations are refused, loudly, naming the entry:

| Refused | Why |
|---------|-----|
| An absolute path, or one containing `..` | Would extend "never touch" over files outside the checkout |
| A path the system layer already ships | The file would silently stop receiving updates, with no other signal that it had been frozen |
| `config/local-paths.txt` itself | It is gitignored by default, so nothing updates it; listing it protects against a threat that does not exist and reads as though it did. A fork whose CI runs the suite un-ignores and commits it (see `config/local-paths.example.txt`); it is then tracked and not ignored, which both guards accept |

### System file overlays

A direct edit to a system-layer file keeps the whole local file and skips upstream's changes to it: `apply` lists the file and leaves it alone, or, with `--force`, replaces it with upstream's version (your copy goes to `<file>.bak`). For an edit you mean to keep across updates while still taking upstream's changes, list the file in `config/system-overlay.txt` under the data root (gitignored, read at runtime):

```text
# one repo-relative file per line; blank lines and # comments ignored
dashboard/internal/ui/screens/pipeline.go
providers/greenhouse.mjs
```

For a listed file, `apply` runs a three-way merge (`git merge-file`) of your version, the upstream version your edits started from, and the new upstream version. After each update, `refs/career-ops/overlay-base` records that starting point per file: the new upstream version for a file that received it, the previous one for a file the update kept as it was. `rollback` restores the record from before the update.

The updater keeps its copies inside the git directory, under `career-ops/overlay/<backup branch>/` (`git rev-parse --git-path career-ops/overlay` prints the path), never next to your files. `<backup branch>` is the `backup-pre-update-*` branch the update created (`git branch --list "backup-pre-update-*"`), and each saved copy or conflict file is printed with its full path when it is written.

- **Clean merge:** the file gets both sides and is staged and committed like the rest of the update, under the normal commit rules (on a branch other than the default, the update is staged and left for you to commit). Your pre-merge version is saved in the run's directory, and the update prints its path.
- **Conflict:** the update stops before it changes any file. The run's directory holds `<file>.merge` with diff3 conflict markers. Resolve the markers in that `.merge` file, leave it where it is, and run the update again: the next run installs your resolution, taken as already merged with that upstream version, and merges only what upstream changed since. Your file itself can stay as it was or hold the same resolution. Editing only your file is not a resolution, and the conflict is reported again. Or use `--force` to take upstream's version.
- **No merge possible** (upstream removed the file or stopped managing it, ships it as a symbolic link, or no earlier upstream version has it): the file is treated like any other local edit, and kept unless you pass `--force`. For the updater itself, which must load upstream's version to run, the update stops instead, and your version is put back. Merged text is only ever written to a regular file.

If an update merges but cannot record `refs/career-ops/overlay-base`, it saves the starting points to `career-ops/overlay/base-retry.json` in the git directory, and the next update records them before merging anything. Until that succeeds, an update with overlaid files stops before changing any file.

An entry must be a single file the system layer ships. A directory, a user-layer path, or a file the updater never touches is refused, naming the entry. Removing a line turns off the merge and hands the file back to the ordinary rules. A merged version an update already committed reads as upstream's, so the next update replaces it with upstream's version and saves no copy; an edit made since is a local edit, kept unless you pass `--force`. Copy the file elsewhere first if you want your edit back later.

Use an overlay as a last resort. User-specific facts and house rules belong in the user-layer files above (`modes/_profile.md`, `modes/_custom.md`, `config/profile.yml`), and new integrations in a plugin. An overlay is for behaviour coupled to core code that neither can reach.

## System Layer (safe to auto-update)

These files contain system logic, scripts, templates, and instructions that improve with each release.

| File | Purpose |
|------|---------|
| `modes/_shared.md` | Eval-core: scoring system, global rules, tools |
| `modes/_writing.md` | Writing guardrails (Voice DNA / Writing Style / ATS) — loaded by the CV/cover/apply writing modes, not by evaluation (#1710) |
| `modes/_custom.template.md` | Template seed for the user's `modes/_custom.md` |
| `modes/_profile.template.md` | Template seed for the user's `modes/_profile.md` |
| `modes/_brief.template.md` | Template seed for the user's `modes/_brief.md` |
| `modes/oferta.md` | Evaluation mode instructions |
| `modes/pdf.md` | PDF generation instructions |
| `modes/cover.md` | Cover letter generation instructions |
| `modes/latex.md` | LaTeX/Overleaf CV export instructions |
| `modes/text.md` | Tailored markdown CV instructions |
| `modes/add.md` | CV addition (project/paper/role) instructions |
| `modes/scan.md` | Portal scanner instructions |
| `modes/batch.md` | Batch processing instructions |
| `modes/apply.md` | Application assistant instructions |
| `modes/auto-pipeline.md` | Auto-pipeline instructions |
| `modes/contacto.md` | LinkedIn outreach instructions |
| `modes/email.md` | Formal application email draft instructions |
| `modes/deep.md` | Research prompt instructions |
| `modes/regional/*` | Regional market calibration modes |
| `modes/ofertas.md` | Comparison instructions |
| `modes/pipeline.md` | Pipeline processing instructions |
| `modes/project.md` | Project evaluation instructions |
| `modes/tracker.md` | Tracker instructions |
| `modes/training.md` | Training evaluation instructions |
| `modes/patterns.md` | Pattern analysis instructions |
| `modes/titles.md` | Adjacent job-title suggestion instructions |
| `modes/upskill.md` | Skill-gap analysis instructions |
| `modes/followup.md` | Follow-up cadence instructions |
| `modes/offer-prep.md` | Offer-stage contract reading companion instructions |
| `modes/interview.md` | Interactive profile/CV onboarding interview instructions |
| `modes/interview-prep.md` | Company-specific interview prep instructions |
| `modes/interview-redflag.md` | Company red-flag detection instructions |
| `modes/outcome.md` | Application outcome instructions |
| `modes/interview/*` | Interview prep planning, practice, and debrief skills |
| `modes/agent-inbox.md` | Agent inbox (queued requests) instructions |
| `modes/reply-watch.md` | Employer reply classification instructions |
| `modes/mailbox.md` | Mailbox sorting instructions (labels, reader rules, proposals) |
| `modes/retro.md` | Session review instructions: propose rules for `learn.mjs` to check |
| `modes/update.md` | System update instructions |
| `modes/ar/*` | Arabic language modes |
| `modes/at/*` | Austria market modes (English) |
| `modes/da/*` | Danish language modes |
| `modes/sv/*` | Swedish language modes |
| `modes/de/*` | German language modes |
| `modes/es/*` | Spanish language modes |
| `modes/fr/*` | French language modes |
| `modes/hi/*` | Hindi language modes |
| `modes/id/*` | Indonesian language modes |
| `modes/in/*` | India market modes (English) |
| `modes/it/*` | Italian language modes |
| `modes/ja/*` | Japanese language modes |
| `modes/ko/*` | Korean language modes |
| `modes/nb/*` | Norwegian (Bokmål) language modes |
| `modes/nl/*` | Dutch language modes |
| `modes/pl/*` | Polish language modes |
| `modes/pt/*` | Portuguese language modes |
| `modes/ru/*` | Russian language modes |
| `modes/tr/*` | Turkish language modes |
| `modes/ua/*` | Ukrainian language modes |
| `modes/vi/*` | Vietnamese language modes |
| `modes/zh/*` | Chinese language modes |
| `modes/heuristics/*` | Shared candidate-facing application heuristics |
| `CLAUDE.md` | Agent instructions (Claude Code) |
| `OPENCODE.md` | Agent instructions (OpenCode) |
| `CODEX.md` | Agent instructions (Codex) |
| `KIMI.md` | Agent instructions (Kimi CLI) |
| `GEMINI.md` | Points Gemini CLI to `AGENTS.md` without importing it (Antigravity loads both files) |
| `AGENTS.md` | Canonical agent instructions (imported by CLI-specific wrappers) |
| `*.mjs` | Utility scripts |
| `providers/` | Job-source provider modules for the zero-token scanner |
| `plugins/` | Bundled plugins + the plugin engine (opt-in external integrations) |
| `plugins.mjs` | Plugin CLI (list/run/available/add/new/enable/skill/trust/remove) |
| `plugins-registry/` | Curated community plugins, one `<id>.json` per plugin (the trust root) |
| `plugin-install.mjs` / `plugin-audit.mjs` / `validate-plugin-registry.mjs` | Plugin install/audit/registry-validation utilities |
| `templates-registry/` | Curated community template packs, one `<id>.json` per pack (the trust root) |
| `validate-template-registry.mjs` / `lib/templates-registry.mjs` | Template-pack registry shape gate and loader |
| `templates.mjs` / `lib/templates-install.mjs` | Template-pack CLI (list/available/add/remove) and its installer |
| `seeds/` | Scanner seed sources: the VC portfolio fetchers (`seeds/vc-portfolios.mjs`) and the employer registry's tools: validator, inbox rules, importer and fold (`seeds/employers-*.mjs`) |
| `employers/` (except `inbox/`) | The employer registry: community-maintained pointers from an employer to its ATS board, CC BY 4.0 (see `employers/README.md`). Each update ships `boards/`, `contributions/` (the manifests, which carry the attribution), `LICENSE`, `THIRD_PARTY_NOTICES.md`, `README.md`, `CHANGELOG.md`, `schema.json` and `OWN_DOMAIN_CONTRIBUTORS` |
| `employers-gap.mjs` | Lists the job boards in your own files (portals, pipeline, scan history; tracker and reports with `--include-applied`) that the registry does not have, after asking each one, through the scanner's provider, whether it lists jobs. Shares nothing on its own: only `--send <file>`, run after your yes to the share question, sends the board addresses in that file to career-ops.org (`lib/share-client.mjs`), and nothing else |
| `config/plugins.example.yml` | Plugin activation template (seed for `config/plugins.yml`) |
| `opencode.example.json` | OpenCode project config template (seed for `opencode.json`; ships Playwright MCP registration) |
| `batch/batch-prompt.md` | Batch worker prompt |
| `batch/batch-runner.sh` | Batch orchestrator |
| `dashboard/*` | Go TUI dashboard |
| `templates/*` | Base templates |
| `fonts/*` | Self-hosted fonts |
| `.claude/skills/*` | Skill definitions (Claude Code) |
| `.opencode/skills/*` | Skill definitions (OpenCode) |
| `.qwen/skills/*` | Skill definitions (Qwen Code) |
| `.antigravitycli/skills/*` | Skill definitions (Antigravity CLI) |
| `.grok/skills/*` | Skill definitions (Grok Build CLI) |
| `docs/*` | Documentation |
| `VERSION` | Current version number |
| `DATA_CONTRACT.md` | This file |
| `writing-samples/README.md` | System-owned onboarding documentation for the writing-samples directory |
| `seed-fixture.mjs` / `test-fixtures/*` | Upgrade-test fixtures and seeder (system layer; fictional data, never user data) |
| `upgrade-tests.mjs` | Dynamic upgrade regression harness (PR gate: old install applies the commit under test hermetically) |
| `employers-pick.mjs` | Picks employers from the registry by name, website or ATS and, only with `--write`, adds their boards to `portals.yml` as `tracked_companies` entries, after a copy of the file (`portals.yml.bak-<time>`). Skips retired rows, boards on an ATS whose terms prohibit automated extraction, and boards `portals.yml` already has. No network |

## Repository only (not updated on installs)

Tracked in the repository, but `update-system.mjs` never writes, updates or deletes them on an install: they are neither system layer nor user layer.

| File | Purpose |
|------|---------|
| `employers/inbox/` | Where a pull request stages new employer registry rows before the fold moves them into `employers/boards/` (see `employers/README.md`) |

## The Rule

**If a file is user-owned, no update process may modify or delete it.** The only files the updater writes inside user-layer directories are the system-owned scaffolds listed above: the exact `.gitkeep` files, and the `README.md` in `documents/`, `interview-prep/sessions/` and `writing-samples/`.

**If a file is in the System Layer, it can be safely replaced with the latest version from the upstream repo.**

That is what `update-system.mjs apply` does with every system file this install has not changed. A system file this install did change is kept by default: `apply` lists it, tries to save a `.bak` copy, and leaves your version in place, so that file stops receiving upstream changes. `apply --force` replaces it with the upstream version instead, even when the `.bak` could not be written (`apply` names that file and the error). The updater's own files (`update-system.mjs` and the modules it imports) are always replaced, because `apply` has to run their new versions; a local edit to one survives only in its `.bak`, and is lost if that `.bak` could not be written. To keep a customization without giving up its updates, put it in the user layer (`modes/_profile.md`, `modes/_custom.md`, `config/profile.yml`) rather than in a system file.

## Custom Data Directory

**Git ignore boundary:** the checkout’s `.gitignore` covers its own paths only. If an external data root is in another Git repository, add `/data/` to the configured data root’s own `.gitignore` (or use the full repository-relative path, such as `/private/career/data/`, in the repository-root `.gitignore`) before storing references or other third-party data there (including `data/contacts.tsv`, `data/Connections.csv` and `data/offers/*`). Ignore rules do not untrack files already committed: resolve each sensitive path's real location first (a `data/` symlink can point into another Git repository) and, when that location is inside a Git repository, run from that repository and require `git check-ignore -q -- <path>` to exit successfully for each sensitive path before storing details (a data root outside any Git repository needs no ignore rule) (`-v` can print a matching negated rule and still exit successfully for a file that is not ignored), and separately check that the path is untracked before staging. Gitignore does not prevent an AI provider receiving files an assistant reads, or an employer retaining values entered into its form.

By default, a checkout keeps all User Layer files inside the project repository root. A Claude Code plugin install keeps them in `~/career-ops-data` instead (see the Plugin Install Default below). Either way, you can configure a separate, external directory for your personal data.

### Resolution Precedence:
1. **Environment Variables (`CAREER_OPS_ROOT` or `CAREER_OPS_DATA_DIR`):** Set this to the absolute or relative path of your custom data directory. A directory inside a Claude Code plugin install copy is refused, here and in the marker file, because Claude Code replaces that copy on every plugin update.
2. **Marker File (`.career-ops-data`):** A repository-level marker file named `.career-ops-data` containing the path (absolute or relative) to the user data directory.
3. **Plugin Install Default (`~/career-ops-data`):** When neither is set and the code runs from a Claude Code plugin install copy (inside `~/.claude/plugins/cache/`, `marketplaces/` or `synced/`). Claude Code replaces that copy on every plugin update, so it can never hold User Layer files. See [docs/CLAUDE_PLUGIN.md](docs/CLAUDE_PLUGIN.md).
4. **Repository Default:** Otherwise, defaults to the codebase/repository root directory.

When resolved, all User Layer files/directories (e.g. `cv.md`, `config/profile.yml`, `modes/_profile.md`, `modes/_custom.md`, `data/`, `reports/`, `output/`, `portals.yml`, `batch/tracker-additions/`) will be resolved relative to that path. System Layer files (scripts and the shipped files in `modes/` and `templates/`; the User Layer table above lists the user files that live in those two directories) continue to be resolved relative to the codebase/repository root, keeping code and personal data completely separate. In code, `path-resolver.mjs` exports the two as `getDataRoot()` (also exported under its older name, `getCareerOpsRoot()`) and `getCodeRoot()`; the web UI reaches the code root through `web/src/lib/core/code-root.mjs`.

### Tracker Path & Writes:
- **`CAREER_OPS_TRACKER`** can be set to override the applications tracker file path directly (a relative path resolves against the repository root: the CLI scripts use the checkout that holds `path-resolver.mjs`, whatever the working directory; the web UI uses `CAREER_OPS_CODE_ROOT` when set, otherwise the parent of its working directory, which `web/server.mjs` pins to `web/`; the Go dashboard uses the first checkout above its working directory, otherwise the one above its binary).
- **`CAREER_OPS_BLOCKLIST`** (or its older name **`CAREER_OPS_BLACKLIST`**, which it outranks when both are set) overrides the do-not-apply list path read by `scan.mjs`, `discover-new-companies.mjs`, `discover-ats.mjs` and the batch runner (the same pattern as their `CAREER_OPS_PORTALS` / `CAREER_OPS_SCAN_HISTORY` overrides). Unset, they read `{DATA_ROOT}/data/blocklist.md` when that file exists and `{DATA_ROOT}/data/blacklist.md` otherwise; both variables name the same list, and `data/blocklist.md` is read whenever it is the file the install has.
- **Read Resolution:** If no tracker override is set, reading resolves to `{DATA_ROOT}/data/applications.md` if it exists; otherwise falls back to `{DATA_ROOT}/applications.md`.
- **Write Resolution:** Writes, merges included, go to the tracker that read resolution finds. Only when that file does not exist is it created: at the `CAREER_OPS_TRACKER` path when that is set, otherwise at `{DATA_ROOT}/data/applications.md`.
