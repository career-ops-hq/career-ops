# PRD — Personal Job Application Automation System (v12-FINAL)

**Owner:** Krishna Sonar | krishna137work@gmail.com | +91-9076076716
**GitHub:** krishnaS137 | **Location:** Pune, India | **Available:** Immediately (0 notice)
**Hardware:** Jarvis — i5-12450H, 16GB RAM, RTX 3050 4GB VRAM, Windows
**Browser:** Microsoft Edge (Chromium-based — Nanobrowser is Chrome/Edge-agnostic)
**Last updated:** 2026-09-10 (v12 — supersedes v11-FINAL)

---

## ⚠️ INTEGRITY RULE

Nothing is removed from this PRD unless explicitly discussed and agreed upon. Every section is the result of deliberate decisions. Flag anything that seems wrong — don't silently change it. This is the source of truth when switching chatbots.

**What changed since v11:**

- **Action A complete — the 12 corrupted reports (`022`–`033`) have been cleaned up.** These were unmarked back to `[ ]` in `data\pipeline.md` and the corresponding corrupted files removed from `reports\` (they contained a moderation-classifier verdict or leaked tool-call syntax instead of real evaluations, per the v10 diagnosis). This unblocks Action C (the schema-validation gate still needs to exist before these — or any future jobs — are re-evaluated, so they don't silently corrupt again) and Action B (bringing in `gemini-eval.mjs`). **Not yet done:** the validation gate itself (Action C) and re-running evaluation on these now-unmarked jobs (Action D) — cleanup alone doesn't re-evaluate them, it just resets them to pending.

**What changed since v10 (scraper review, fix, build, and live-test session):**

- **Reviewed all four drafted scrapers** (`jobspy-wrapper.mjs`, `instahyre-scraper.mjs`, `cutshort-scraper.mjs`, `unstop-scraper.mjs`) against `scan.mjs`'s own reference pattern. Confirmed all four correctly used shared helpers (`buildTitleFilter`, `buildLocationFilter`, `normalizeUrlForDedup`, `appendToPipeline`, `appendToScanHistory`, `isMainModule` guard). Found and logged real gaps: single-query-per-run instead of looping all `title_filter.positive` keywords; `buildContentFilter`/`buildSalaryFilter` never applied; Unstop's DOM-scrape ran unconditionally instead of as a true API-fallback; `jobspy-wrapper.mjs` had a dead `getCareerOpsRoot` import and a factually wrong comment claiming JobSpy does OR-logic across keywords; no pacing/cooldown logic existed for CAPTCHA-sensitive sites (Naukri, Indeed) despite Section 6.6 calling this in-scope.
- **Corrected the planned fix for the single-query gap — supersedes Action I's original plan.** The original plan (see v10 Action I) was to add new `portals.yml` keys (`instahyre_searches`, `cutshort_searches`, `unstop_searches`) with their own keyword+location lists. **This was unnecessary and has been dropped.** `title_filter.positive` already contains the full keyword list needed. The actual fix: loop over all of `title_filter.positive` (not just index `[0]`), and do **not** cross-multiply against `location_filter.allow` (would be 8 keywords × 9 locations = 72 requests/site — excessive volume and unnecessary ban risk on ToS-restrictive sites). Location is left broad per-search (empty string, or a fixed anchor like `"India"` where a site's API requires *some* value); `buildLocationFilter()`, which already runs on every scraped result, is what enforces the city allowlist. **No `portals.yml` changes were needed for this fix.**
- **All four original scrapers fixed accordingly** — full keyword loop, `buildContentFilter`/`buildSalaryFilter` added, Unstop's DOM-fallback made conditional on a per-page (not cumulative) "API found nothing" flag, `jobspy-wrapper.mjs`'s dead import and wrong comment removed, jittered (not fixed-interval) pacing added for Naukri/Indeed specifically.
- **Six additional scrapers drafted** to close the remaining Job Source Coverage gaps: `wellfound-scraper.mjs`, `hirect-scraper.mjs`, `uplers-scraper.mjs`, `turing-scraper.mjs`, `internshala-scraper.mjs`, `workatastartup-scraper.mjs` — same pattern as the original four (full keyword loop, content/salary filters, conditional DOM-fallback, jittered pacing baked in from the start rather than retrofitted).
- **Internshala scraper deliberately left non-runnable.** Its ToS explicitly bans automated scraping and names AI/LLM tools specifically (Section 9) — stronger language than any other source in the table except LinkedIn. File exists for review only; no `isMainModule()` auto-run guard was added on purpose. Treated identically to the Glassdoor decision — **paused pending an explicit go/no-go, not silently built past.**
- **Live dry-run testing performed** (`--headed --verbose --dry-run`, one file at a time, manually run and observed — see "Working process note" below) surfaced real, file-specific bugs that no amount of static review would have caught:
  - **`cutshort-scraper.mjs` — fixed, confirmed working.** Cutshort is a server-rendered (SSR) Next.js app with no real XHR/GraphQL API to intercept — the original `API_URL_RE` regex matched nothing. Fixed: correct search URL (`/search-jobs?free_text=<query>` instead of `/jobs?keyword=<query>`), navigation `waitUntil` changed from `networkidle` (which never fired — the SPA keeps polling and hangs the whole run) to `domcontentloaded` + a short explicit settle wait, and DOM-card scraping made the **primary**, unconditional extraction path (not a fallback) since there's no API layer to fall back from. Result: 27 raw results across 8 keywords → 10 new offers after filtering.
  - **`instahyre-scraper.mjs` — fixed, confirmed working.** Search URL corrected (`/jobs` → `/search-jobs`), search performed via actual form interaction rather than a constructed URL, job-card `href` matching pattern corrected, job title now derived from the URL slug (site's DOM didn't expose it cleanly elsewhere). Result: 41 survivors after filtering.
  - **`jobspy-wrapper.mjs` — code confirmed working, but Python was not installed** (`Python was not found... status 9009` — the Windows Store execution-alias stub, not real Python). This is an environment gap, not a code bug — the 8-keyword loop fired correctly and `--dry-run` correctly blocked writes even while every underlying call failed. **Resolved this session:** real Python installed, a project-local virtual environment (`.venv`) created and used instead of a global install, `python-jobspy` installed inside it, `requirements.txt` frozen for reproducibility.
  - **Further live testing exposed a deeper problem: JobSpy (the underlying Python library) cannot reliably reach Naukri, Foundit, or Shine at all** — these three sites run Akamai bot protection that blocks traditional scraping libraries outright. Naukri consistently returns 0 results via JobSpy; Foundit and Shine were throwing `KeyError` crashes in the installed `python-jobspy` version (`v1.1.82`) and were **removed from `jobspy-wrapper.mjs`'s site list** to stop the crashes. JobSpy is now effectively only useful for the sites it *can* reach (confirmed working: Indeed India; ZipRecruiter/Glassdoor/LinkedIn are queried by the same library but are out of this project's scope per Section 6.1/6.7). Current dry-run yield: 1 survivor — expected to stay low until bespoke replacements exist for the removed sites (see below).
  - **Bespoke replacement scrapers built in response:** `foundit-scraper.mjs` and `shine-scraper.mjs` — Playwright-based, purpose-built to defeat the same Akamai protection JobSpy can't get past. Both use a **human-mimicking flow**: land on the homepage first (to legitimately acquire Akamai's session cookie, `ak_bmsc`), then interact with the real search bar (type + Enter) instead of hitting a constructed search URL directly, which was triggering "Access Denied" edge blocks. Both include best-effort UI interaction with each site's own experience-level filter (Foundit: "Fresher"/"1-2 Years" checkboxes; Shine: experience dropdown, `< 1 Year`/`1 to 2 Years`) and each uses the same dual API-intercept-with-DOM-fallback extraction pattern as the other scrapers. Shine additionally needed deep verbose JSON-key logging to diagnose non-standard field names that were silently breaking the dedup logic (the site's payload doesn't use the field names other scrapers assumed). **Both written this session; neither has completed a first live confirmation run yet.**
  - **`hirect-scraper.mjs` — blocked.** `ERR_CONNECTION_TIMED_OUT` on navigation — the domain itself did not respond. Root cause not yet diagnosed (could be a wrong/changed domain, a regional block, or the site being genuinely unreachable from this network) — **not yet a confirmed dead end, just unconfirmed.** No stealth/evasion attempted, per standing policy.
  - **`uplers-scraper.mjs` — fix applied, not yet confirmed live.** `API_URL_RE` updated to correctly target the `talent/api` path pattern used by Uplers' actual infrastructure (previous regex was a generic guess). First live dry-run to confirm this fix is still pending.
  - **`unstop-scraper.mjs`, `wellfound-scraper.mjs`, `turing-scraper.mjs`, `workatastartup-scraper.mjs`** — not yet reached in the live-testing pass; still at "drafted with the fixes baked in, unverified selectors/API paths flagged inline" status from the build session. No new information this session.
- **`portals.yml` location filter improved** (config-level fix, not a scraper-code fix): Indian state abbreviations added to `location_filter.allow` (`MH`, `KA`, `TS`, `TN`, `DL`, `UP`, `HR`, etc.). Previously, a job listed as "Pune, MH" was being incorrectly dropped because only the full state name ("Maharashtra") was in the allowlist — this was silently reducing yield across every scraper, not just the new ones. Confirmed fix, already in place.
- **New pending items surfaced by this session's work, not yet started:**
  - **Naukri needs its own bespoke scraper** (`naukri-scraper.mjs`), following the same human-mimicking Playwright pattern as `foundit-scraper.mjs`/`shine-scraper.mjs`, since JobSpy cannot bypass Naukri's bot protection either. Not yet built.
  - **Persistent login-session utility** — a shared Playwright helper using `chromium.launchPersistentContext(dir)`, so sites that gate their best listings behind a login (Cutshort, Uplers) can be logged into once manually and have the session reused automatically on future scraper runs. Proposed, not started, not yet reviewed against the project's earlier "no over-engineering" bias — worth a deliberate scope discussion before building.
  - **Skill-based title filtering (proposed)** — refactor `title_filter` in `scan.mjs` to optionally cross-reference the confirmed-skills list (`config/profile.yml`/`cv.md`) against a job's title/requirements, rather than relying purely on the literal positive/negative keyword lists. Proposed this session, **not yet decided** — this is a different, narrower mechanism than the Pass-2 experience-extraction feature below (that one targets years-of-experience phrasing; this one targets skill-relevance), and the two should not be conflated when scoping either.
  - **Pass-2 experience-extraction feature — design agreed, not yet implemented.** Regex-first pass over each surviving job's description for common "X+ years"-style phrasing, falling back to a **local Ollama call** (reusing the fork's existing Ollama integration, not a new cloud-LLM dependency — deliberate choice to avoid adding more free-tier-churn risk to a project that has already been burned by it twice this quarter) only when regex finds nothing. Design decision made this session: this runs as a **shared helper imported into every scraper's existing per-offer filter loop** (not a standalone post-processing script, and not duplicated ten separate times across scraper files) as the last check before a job reaches `appendToPipeline`. Jobs exceeding a configurable years-threshold get written to a new review file (`data/experience-excluded.md` or `.json`, matching the existing `appendToPipeline`/`appendToScanHistory` file-format conventions) rather than silently dropped — mirroring the existing "queue for human review" pattern already used in Section 6.8's title-filter learning loop. **A build prompt has been drafted; execution has not yet been confirmed as complete.**
- **Working process note (methodology, not a technical decision):** live scraper testing shifted to a strictly manual, one-file-at-a-time workflow this session after an earlier automated multi-file test run consumed excessive chatbot tokens by self-launching background tasks and repeatedly polling them for progress. Current standing rule for any future scraper-testing session: the person runs each command in their own terminal to full completion, pastes the finished output, and the chatbot reacts only to that pasted output — no chatbot-initiated background execution, no polling, one running status-tracking artifact maintained and updated in place (not recreated per file). This is a process note for continuity across chatbot handoffs, not a PRD requirement in the product sense, but worth preserving here since it directly affects how future scraper work in this project should be approached.

---

## 1. CURRENT STATE — Read First

### What's been built
- **career-ops** and **apply-factory** repos forked to `krishnaS137`, cloned to `C:\D drive\Projects\`
- `apply-factory` installed INTO career-ops checkout (not a sibling — its files are copied into `C:\D drive\Projects\career-ops\extensions\apply-factory\`)
- `npm install` done in career-ops root
- `config/profile.yml` — filled and placed ✅
- `cv.md` — created, confirmed loading correctly (27.5k prompt tokens), Copods date fixed to "September 2026" ✅ DONE
- `portals.yml` — written, verified against real upstream schema, placed ✅; **Indian state abbreviations added to `location_filter.allow` this session** ✅
- `SKIP_INTENTS` salary leak fixed in `extensions/apply-factory/learner/learn.py` ✅
- Ollama backend added to `extensions/apply-factory/lib/llm.py` ✅
- `APPLY_LLM_BACKEND=ollama` set permanently via `setx` (confirmed working) ✅
- `OLLAMA_ORIGINS=chrome-extension://*` set permanently via `setx` (confirmed working) ✅
- OpenRouter API key in `.env`, **$10 credit added** ✅, **per-key spend limit set to a hard cap (effectively $0 spend, free models only)** ✅
- `openrouter-runner.mjs` duplicate top-of-file code block — **fixed** ✅
- `node scan-ats-full.mjs` — run successfully, 264 total new matches found, saved to `data/pipeline.md` and `data/scan-history.tsv` ✅
- `node openrouter-runner.mjs pipeline` — **11 confirmed-good reports done as of v10.** The 12 corrupted reports (`022`–`033`) have now been unmarked back to `[ ]` and deleted from `reports\` (Action A, done this session), so those 12 jobs are back in the pending pool awaiting a real re-evaluation — **confirm the exact current pending count directly against `data\pipeline.md` rather than relying on this PRD's running arithmetic**, since it hasn't been re-audited since the cleanup. Stopped on the free-tier daily rate limit before v10; not yet resumed. **Do not resume the batch until the schema-validation gate (9c) exists** — that's what let the corruption through unnoticed the first time.
- **Ten scraper files now exist** (four fixed, six newly drafted) — see Section 6.1 for exact per-file status. Python installed + project-local `.venv` created for `jobspy-wrapper.mjs`'s dependency.

### Build checklist — where we are right now

| # | Step | Status |
|---|---|---|
| 1 | SKIP_INTENTS salary fix | ✅ Done |
| 2 | Ollama backend in lib/llm.py + env var | ✅ Done |
| 3 | portals.yml configured | ✅ Done — location-abbreviation fix added this session |
| 4 | cv.md Copods date fix | ✅ Done |
| 5 | `node scan-ats-full.mjs` | ✅ Done — 264 matches |
| 6 | OpenRouter credit + hard key cap | ✅ Done |
| 7 | Fix duplicate code block in openrouter-runner.mjs | ✅ Done |
| 8 | Set CAREER_OPS_MODEL correctly in .env | ⚠️ Still superseded — unchanged since v10, evaluator work was not touched this session |
| 9a | Unmark + delete the 12 corrupted reports (`022`–`033`) in `pipeline.md`/`reports/` | ✅ **Done this session** |
| 9b | Cherry-pick `gemini-eval.mjs` + `.env.example` Gemini var + `docs/FREE_TIER.md` from upstream into fork | ⬜ **NEXT — now the top evaluator-side priority** |
| 9c | Add schema-validation gate to `cmdEvaluate`/`cmdPipeline` | ⬜ **NEXT — do before resuming the batch, this is what prevented the corruption from being caught the first time** |
| 9d | Resume evaluation on remaining pending jobs via gemini-eval.mjs as primary | ⬜ blocked on 9b–9c |
| 10 | Action B (old) — Section G heading check across all reports | ⬜ unchanged, no dependency |
| 11 | `node merge-tracker.mjs` | ⬜ unchanged |
| 12 | Full end-to-end test (scan → evaluate → manual apply → merge) | ⬜ unchanged |
| 13 | Nanobrowser Phase 0 live LinkedIn test | ⬜ still parked, unchanged this session |
| 14 | Dashboard MVP (Section 6.5) | ⬜ still parallel/parked; now also gates the experience-excluded review queue (see 6.9-equivalent note in changelog) until a flat-file interim exists |
| 15 | JobSpy integration (Naukri, Foundit, Shine, Indeed) | ⚠️ **Revised this session** — JobSpy cannot reach Naukri/Foundit/Shine (Akamai). Foundit + Shine removed from JobSpy's site list; bespoke Playwright scrapers built instead (see below). JobSpy now scoped to Indeed India only within this project's coverage. |
| 16 | Bespoke Playwright scrapers (Instahyre, Cutshort, Unstop, Wellfound, Hirect, Uplers, Turing, Internshala, workatastartup.com) | ⚠️ **In progress, mixed status** — see Section 6.1 for the full per-file table. Cutshort + Instahyre confirmed working live. Others fixed-but-unconfirmed, blocked, or not yet tested. |
| 17 | **NEW** — Foundit + Shine bespoke scrapers (Akamai-bypass, human-mimicking Playwright flow) | ⬜ Written this session, first live confirmation run still pending |
| 18 | **NEW** — Naukri bespoke scraper (same pattern as 17) | ⬜ Not started |
| 19 | **NEW** — Diagnose `hirect-scraper.mjs`'s `ERR_CONNECTION_TIMED_OUT` | ⬜ Not started — root cause unknown (domain / regional / genuinely down) |
| 20 | **NEW** — Confirm `uplers-scraper.mjs`'s `API_URL_RE` fix with a live dry run | ⬜ Not started |
| 21 | **NEW** — Pass-2 experience-extraction shared filter helper (regex + local Ollama fallback) | ⬜ Design agreed, build prompt drafted, not yet confirmed executed |
| 22 | **NEW** — Decide scope on persistent-login-session utility (Cutshort/Uplers) | ⬜ Proposed, not scoped/decided |
| 23 | **NEW** — Decide scope on skill-based title filtering (separate from #21) | ⬜ Proposed, not scoped/decided |

---

## 2. IMMEDIATE NEXT ACTIONS

**Action A — DONE.** The 12 corrupted reports (`022`–`033`) have been unmarked back to `[ ]` in `data\pipeline.md` and their corresponding files deleted from `reports\`. These jobs are now back in the pending pool. **Follow-up not yet done:** re-run `Select-String -Path "data\pipeline.md" -Pattern "^- \[ \] "` to get the current real pending count, since it will have shifted by up to 12 and hasn't been re-audited since cleanup.

**Action B — Bring in gemini-eval.mjs as the primary evaluator.** *(unchanged from v10 — not touched this session)*

**Action C — Add the validation gate to `cmdEvaluate`/`cmdPipeline`.** *(unchanged from v10 — not touched this session)*

**Action D — Resume evaluation on remaining pending jobs.** *(unchanged from v10, blocked on A–C)*

**Action E — Section G heading check.** *(unchanged from v10)*

**Action F — Merge tracker.** *(unchanged from v10)*

**Action G — Full end-to-end sanity test.** *(unchanged from v10)*

**Action H — Dashboard MVP.** *(unchanged from v10 — still needed for skill-gap chips 6.4, title-filter review queue 6.8, and now also the experience-excluded review queue once Action K below is built)*

**Action I — REVISED. Review + wire in the scraper suite.**
Original plan (add `instahyre_searches`/`cutshort_searches`/`unstop_searches` to `portals.yml`) is **dropped and superseded** — see changelog above for reasoning. Current remaining work:
- Confirm live test results for `unstop-scraper.mjs`, `wellfound-scraper.mjs`, `turing-scraper.mjs`, `workatastartup-scraper.mjs` (not yet reached in this session's manual test pass).
- Confirm `uplers-scraper.mjs`'s `API_URL_RE` fix with a live run.
- Diagnose and resolve `hirect-scraper.mjs`'s connection timeout.
- Run first live confirmation on `foundit-scraper.mjs` and `shine-scraper.mjs`.
- `internshala-scraper.mjs` stays paused — no wiring, no `isMainModule` guard — until Action J-equivalent ToS decision is made (see Section 9).
- Once individually confirmed working, wire each into whatever runs the discovery step regularly (cron/manual invocation — not yet decided how these ten scrapers get triggered together going forward).

**Action J — Nanobrowser: live LinkedIn test on temp account.** *(unchanged from v10 — still explicitly parked)*

**Action K — NEW. Build the Pass-2 experience-extraction shared filter.**
Regex-first, local-Ollama-fallback, inline shared helper imported by every scraper's per-offer filter loop, writing excluded jobs to a new flat review file rather than dropping them. Design agreed this session (see changelog); a detailed build prompt has been drafted but execution has not been confirmed complete — this is the next concrete scraper-adjacent action once the remaining live-testing pass (Action I) is done.

**Action L — NEW. Build `naukri-scraper.mjs`.**
Same human-mimicking Playwright pattern as `foundit-scraper.mjs`/`shine-scraper.mjs` (homepage-first cookie acquisition, real search-bar interaction, experience-filter UI clicks, dual API/DOM extraction). Not started.

**Action M — NEW. Scope decision needed: persistent login-session utility.**
Proposed (`chromium.launchPersistentContext`) to let Cutshort/Uplers scrapers see login-gated listings by reusing a manually-established session. Worth weighing against the project's stated bias against over-engineering before committing — flagged as a decision, not yet a commitment.

**Action N — NEW. Scope decision needed: skill-based title filtering.**
Proposed refactor of `title_filter` in `scan.mjs` to cross-reference confirmed skills against job titles/requirements, as a complement to (not a replacement for) the existing literal keyword-list approach. Not yet decided.

---

## 3. THE PROJECT IN ONE PARAGRAPH

*(unchanged from v10)*

Building a personal job application automation system on top of two existing open-source tools: **career-ops** (discovers jobs, evaluates each against your CV, tailors resume/cover letter, tracks pipeline) and **apply-factory** (fills application forms, learns a local Q&A knowledge base, handles LinkedIn). Both repos forked. The project adds India-specific job sources (Naukri, Unstop, Instahyre, etc.), a personal dashboard, and fixes/configuration that the upstream tools don't handle for a fresher in India. **Nothing is rebuilt that already exists in either repo.** Verify before building anything.

---

## 4. WHAT CAREER-OPS ALREADY DOES (do not rebuild)

*(unchanged from v10)*

- A–H evaluation report per job: role summary, CV match, level strategy, comp research, interview prep, scam detection, work-authorization hard-block
- ATS-ready PDF (HTML/Playwright by default — this project uses LaTeX instead via **tectonic**, deliberate deviation, decided this session)
- Cover letter + email drafts (draft only, never sends) — generated on-demand at apply-click time only, not pre-generated in bulk
- `scan-ats-full.mjs`: reverse-ATS scanner — walks ALL public companies on Greenhouse/Lever/Ashby/Workday/iCIMS filtered by title_filter/location_filter. Confirmed working — 264 matches from a single run across 38,854 companies scanned.
- Native ATS support: Greenhouse, Ashby, Lever, Workday, Workable, SmartRecruiters, Breezy HR, iCIMS — no-auth, zero config beyond portals.yml filters
- `openrouter-runner.mjs`: standalone batch evaluator — exactly one OpenRouter request per job in the pipeline path
- Tracker: `data/applications.md` (canonical), `batch/tracker-additions/*.tsv` (staging), `applications.db` (derived SQLite index)
- `data/model-blacklist.json` — prune occasionally
- **Never auto-submits.** Hardcoded in system prompt, no config flag can override it.

## 5. WHAT APPLY-FACTORY ALREADY DOES (do not rebuild)

*(unchanged from v10 — not touched this session)*

- `fill`: generates a prompt from Section G answers + KB → paste into agent in browser → agent fills fields → **human clicks Submit**
- `learn`: ingests form snapshot into SQLite KB (`kb.sqlite`). Corrections always win.
- `linkedin` / `linkedin-easy`: currently in transition (Nanobrowser being evaluated, see Section 8)
- `kb-review` / `briefing`: KB hygiene and daily overview

---

## 6. WHAT THIS PROJECT BUILDS

### 6.1 Job Source Coverage — REWRITTEN this session with confirmed live-test results

| Source | Scraper file | Status | Notes |
|---|---|---|---|
| Greenhouse, Ashby, Lever, Workday, Workable, SmartRecruiters, Breezy HR, iCIMS | — (career-ops native) | Covered | Not touched |
| LinkedIn Easy Apply | — (Nanobrowser path, Section 8) | Phase 0 test in progress | Unchanged |
| Cutshort | `cutshort-scraper.mjs` | ✅ **Working, confirmed live** | Fixed SSR extraction, nav strategy, URL. 27 raw → 10 survivors on last dry run. |
| Instahyre | `instahyre-scraper.mjs` | ✅ **Working, confirmed live** | Fixed search URL, form interaction, href pattern, title-from-slug. 41 survivors on last dry run. |
| Indeed India | `jobspy-wrapper.mjs` | ✅ Working (narrowed scope) | JobSpy library reaches Indeed fine; Naukri/Foundit/Shine removed/failing (Akamai) — see below. |
| Naukri | `jobspy-wrapper.mjs` (returns 0) → **bespoke scraper planned** | ⚠️ Blocked via JobSpy | Akamai bot protection defeats the library. `naukri-scraper.mjs` planned (Action L), not started. |
| Foundit | `foundit-scraper.mjs` (new, replaces JobSpy path) | 🆕 Written, first live run pending | Human-mimicking Playwright flow built to bypass Akamai; JobSpy path removed (was throwing `KeyError`). |
| Shine | `shine-scraper.mjs` (new, replaces JobSpy path) | 🆕 Written, first live run pending | Same Akamai-bypass approach as Foundit; needed extra diagnostics for non-standard field names. |
| Unstop | `unstop-scraper.mjs` | ✅ Built with fixes (keyword loop, filters, conditional DOM-fallback) | Not yet reached in this session's live-test pass. |
| Wellfound | `wellfound-scraper.mjs` | ✅ Built | Not yet live-tested. Selectors/API path unverified. |
| Turing | `turing-scraper.mjs` | ✅ Built | Not yet live-tested. Selectors/API path unverified. |
| workatastartup.com | `workatastartup-scraper.mjs` | ✅ Built | Not yet live-tested. Most YC listings are US-based — `buildLocationFilter` doing real work here is especially important to verify. |
| Uplers | `uplers-scraper.mjs` | ⚠️ Fix applied, unconfirmed | `API_URL_RE` corrected to target Uplers' real `talent/api` path this session; live confirmation still pending. |
| Hirect | `hirect-scraper.mjs` | 🚫 Blocked | `ERR_CONNECTION_TIMED_OUT` — domain unreachable. Root cause undiagnosed. No stealth/evasion attempted. |
| Internshala | `internshala-scraper.mjs` | ⏸️ **Deliberately paused** | ToS explicitly bans scraping and names AI/LLM tools. File exists, not runnable by design (no `isMainModule` guard). Awaiting an explicit go/no-go decision, same posture as Glassdoor. |
| Glassdoor | — | 🚫 Dropped | Unchanged — requires bot-evasion, ruled out on ethical grounds. |

**Integration rule (unchanged):** every new scraper feeds into career-ops's existing auto-pipeline (normalize → filter → dedup → pipeline.md). Not a parallel path.

**Pattern all ten scraper files follow (revised and confirmed this session):**
- Shared helpers imported from `scan.mjs`: `buildTitleFilter`, `buildLocationFilter`, `buildContentFilter`, `buildSalaryFilter`, `matchedTitleKeywords`, `normalizeUrlForDedup`, `loadSeenUrls`, `appendToPipeline`, `appendToScanHistory`, `loadBlacklist`, `parseSinceDays`.
- **Loop over the full `title_filter.positive` keyword list** — one search per keyword, no cross-multiplication with `location_filter.allow`. Location is left broad; `buildLocationFilter()` enforces the city allowlist on results, as originally designed for that helper.
- `buildContentFilter`/`buildSalaryFilter` now applied in the per-offer filter loop of every scraper, alongside title/location filters, matching `scan.mjs`'s own reference loop.
- Dual extraction strategy (API-response interception with a DOM-card fallback) used where a site exposes a real API; DOM-only extraction used where a site is server-rendered with nothing to intercept (Cutshort). Where dual extraction is used, DOM scraping is gated to run **only when API interception found nothing on that page** (a real bug in the original Unstop draft — now fixed).
- Jittered (not fixed-interval) pacing added between requests on sites treated as bot-sensitive; the two newest bespoke scrapers (Foundit, Shine) additionally acquire a legitimate homepage session cookie before searching, and drive the real search UI instead of constructing search URLs directly, to avoid triggering edge-network bot blocks.
- `chromium.launch({headless: !opts.headed})` → `newContext({locale:'en-IN', timezoneId:'Asia/Kolkata'})`, `isMainModule()` guard, `--dry-run`/`--since N`/`--headed`/`--verbose` flags, same summary-table console output style throughout, for consistency across all ten files.
- **No new `portals.yml` keys were needed** to support the multi-keyword loop — this supersedes the plan in the previous PRD version (see changelog).

### 6.2 Profile & Preferences Schema

*(unchanged from v10)*

### 6.3 LLM Strategy

**3-Phase Cost Management Strategy (Added v12)**
To maximize free-tier limits and ensure zero API costs during the job hunt, the evaluation pipeline uses a structured 3-phase fallback approach, double-dipping into two separate pools of free resources provided by Google, followed by open-source alternatives:

- **Phase 1 (Primary - Interactive):** Run the full career-ops agent natively inside the Antigravity CLI (`agy`). This provides the best interactive, agentic experience and authenticates via your Google Account (OAuth), drawing from the daily free-tier limits specifically allocated to the Antigravity application.
- **Phase 2 (Primary - Headless/Batch):** If the Antigravity daily cap is hit, seamlessly switch to the terminal and run `node gemini-eval.mjs <job-url>`. This script uses your `GEMINI_API_KEY` via the Google Generative AI SDK, bypassing the Antigravity CLI entirely. This draws from Google AI Studio's separate free tier, which provides generous limits for `gemini-3.6-flash` (typically ~1,500 requests/day).
- **Phase 3 (Fallback):** If both Google quotas are exhausted (e.g., during massive batch runs of 500+ jobs), or if the primary model becomes unavailable, fall back to `node openrouter-runner.mjs`. This provides access to completely unrestricted free open-source models.

*(Also note: the Pass-2 experience-extraction feature, Section 6.9 below, deliberately uses local Ollama rather than a cloud LLM, consistent with this project's stated preference for local tooling on narrow tasks and its prior experience with cloud free-tier churn.)*

### 6.4 Skill-Gap Tracking

*(unchanged from v10)*

### 6.5 Tracking & Dashboard

*(unchanged from v10 — still not built. Now additionally gates a clean surfaced view of the experience-excluded review queue, Section 6.9, once that feature exists; until then, the flat review file itself is the interim queue.)*

### 6.6 Additional Features Confirmed In Scope

- Dedup/repost detection — unchanged, new scrapers plug into career-ops's existing dedup flow
- Salary cross-check — unchanged, now actually populated by `buildSalaryFilter` calls added to all ten scrapers this session where the source provides structured salary/stipend data
- Per-platform stats — unchanged, not yet built
- **Cooldown/pacing — expanded this session.** Originally scoped to Naukri/Indeed only (Section 6.6, v10). Now implemented as jittered (randomized-interval) delays across all ten scrapers wherever bot-sensitivity is a concern, not a fixed schedule — a fixed interval is itself a detectable automation signal. Foundit and Shine additionally use a homepage-first, real-search-bar-driven flow rather than constructed search URLs, specifically to avoid Akamai edge blocks.

### 6.7 Explicitly Out of Scope / Dropped / Deferred

*(unchanged from v10, plus:)*
- Adding `instahyre_searches`/`cutshort_searches`/`unstop_searches` (or equivalent) keys to `portals.yml` — **dropped this session**, unnecessary once the scraper loop was corrected to read `title_filter.positive` directly.
- Stealth/bot-evasion tooling for `hirect-scraper.mjs`'s connection issue — **not attempted and not planned**, consistent with the standing Glassdoor precedent, even though the failure mode here (timeout) is different in kind from an active bot-block.

### 6.8 Adaptive Title-Filter Learning Loop

*(unchanged from v10)*

### 6.9 Pass-2 Experience-Extraction Filter (NEW this session — design agreed, not yet built)

Addresses a real, confirmed gap: today, experience-level exclusion happens **only** via literal keyword matching against a job's **title** (`title_filter.negative` — "senior," "lead," "staff," etc.). A job titled plainly ("Software Engineer") that states "5+ years required" in its **description** currently passes through undetected, since nothing reads the description for this purpose.

**Agreed design:**
1. **Regex pass first** — check each surviving job's description against a broad set of common experience-phrasing patterns ("X+ years," "minimum X years," "X yrs exp," etc.) and extract the stated minimum, if any pattern matches.
2. **Local Ollama fallback** — only when regex finds no match, make one narrow, cheap local-model call (reusing this fork's existing Ollama integration — not a new cloud dependency) asking specifically for the minimum years required, or "none."
3. **Configurable threshold**, not hardcoded — comparison point still needs a decided home in `portals.yml`/`profile.yml`.
4. **Never silently dropped** — jobs exceeding the threshold are written to a new review file (exact filename/format TBD, matching `appendToPipeline`'s existing conventions) rather than discarded, mirroring the human-review pattern already used in Section 6.8.
5. **Implemented as one shared helper**, imported into every scraper's existing per-offer filter loop — not a standalone post-processing script, and not duplicated across all ten scraper files individually.

**Status:** design fully agreed this session; a detailed build prompt has been drafted specifying all of the above. **Execution has not yet been confirmed complete** — this is Action K.

---

## 7. OPEN DECISIONS (not yet decided)

*(carried forward from v10, unchanged items kept, new items added)*

- ~~Two-tier escalation threshold~~ — resolved, v9.
- ~~CAREER_OPS_MODEL~~ — resolved, v9, still not run-confirmed at volume.
- ~~LaTeX compiler~~ — resolved, v9: tectonic.
- ~~Scraper multi-query design (loop keywords vs. add portals.yml keys)~~ — **resolved this session: loop `title_filter.positive`, no new config keys, don't cross-multiply locations.**
- **Resume-tailoring local-fallback model:** still needs its own bake-off.
- **OpenRouter free-tier at volume:** still unconfirmed at scale.
- **Pass-2 experience extraction:** design agreed this session (Section 6.9); implementation not yet confirmed complete.
- **"Show experience-excluded" toggle:** decided this session that it should exist and follow the same review-queue pattern as Section 6.8's title-filter suggestions — but it depends on the dashboard (6.5), which isn't built. Interim: a flat review file, per 6.9.
- **NEW — Naukri bespoke scraper:** needed (JobSpy can't reach it), not yet built.
- **NEW — `hirect-scraper.mjs` connection timeout:** root cause undiagnosed — wrong domain, regional block, or genuinely down are all still possible.
- **NEW — Persistent login-session utility (Cutshort/Uplers):** proposed, not scoped, not weighed against the project's over-engineering bias yet.
- **NEW — Skill-based title filtering:** proposed as a `scan.mjs` `title_filter` enhancement, cross-referencing confirmed skills against job titles/requirements. Distinct from the Pass-2 experience filter. Not decided.
- **NEW — What triggers the ten scrapers going forward?** (manual, cron, or wired into an existing runner) — not yet decided now that most of them work individually.
- Nanobrowser Phase 0 outcome, reliable model choice, snapshot output — all unchanged from v10, not touched this session.

---

## 8. NANOBROWSER — LinkedIn Easy Apply Replacement (active investigation)

*(unchanged from v10 — not touched this session)*

---

## 9. LINKEDIN & ToS POSTURE

*(unchanged from v10, per-source table below still accurate — no new ToS research was performed this session for Wellfound/Hirect/Uplers/Turing/workatastartup.com; they remain "Unconfirmed." This is still an open gap worth closing before relying on any of them at volume, independent of whether they're technically working.)*

**Per-source ToS table:**

| Source | Login needed | ToS status |
|---|---|---|
| LinkedIn | Yes | Explicitly bans bots/extensions (Section 8.2) |
| Internshala | No | Bans automated scraping, names AI/LLM — **scraper built but deliberately not runnable, pending explicit decision** |
| Instahyre | No | Bans scraping/harvesting — **scraper is live and working; this ToS conflict has not been separately re-resolved, flagged again here for visibility** |
| Glassdoor | No | Bans bots/scraping (also excluded technically) |
| Naukri | No | Treated as public API; not directly confirmed |
| Cutshort, Foundit, Shine, Hirect, Uplers, Turing, Wellfound, workatastartup.com | Varies | **Still unconfirmed** — verify before relying at volume, independent of technical working-status |

---

## 10. FILES & PATHS

```
C:\D drive\Projects\career-ops\
  cv.md                          ← Resume (DONE)
  config\profile.yml             ← Profile config (DONE)
  portals.yml                    ← Discovery filters (DONE; state-abbreviation fix added this session)
  .env                           ← OPENROUTER_API_KEY, hard key-level spend cap set,
                                    CAREER_OPS_MODEL=deepseek/deepseek-chat-v3.1:free
  jds\                           ← Folder for JD text files
  data\pipeline.md               ← 253 pending / 11 done, out of 264 total
  data\scan-history.tsv          ← Scan run history
  data\applications.md           ← Canonical tracker
  data\experience-excluded.md    ← PLANNED (Section 6.9, Action K) — not yet created
  batch\tracker-additions\       ← Staging
  data\model-blacklist.json      ← Prune occasionally
  reports\                       ← 21 files

  # Scraper suite (NEW/updated this session)
  jobspy-wrapper.mjs             ← Working (narrowed to Indeed India; Naukri/Foundit/Shine removed)
  instahyre-scraper.mjs          ← ✅ Working, confirmed live
  cutshort-scraper.mjs           ← ✅ Working, confirmed live
  unstop-scraper.mjs             ← Built with fixes, not yet live-tested this session
  wellfound-scraper.mjs          ← Built, not yet live-tested
  turing-scraper.mjs             ← Built, not yet live-tested
  workatastartup-scraper.mjs     ← Built, not yet live-tested
  uplers-scraper.mjs             ← Fix applied (API_URL_RE), unconfirmed live
  hirect-scraper.mjs             ← Blocked — connection timeout, undiagnosed
  internshala-scraper.mjs        ← Deliberately paused, not runnable, ToS decision pending
  foundit-scraper.mjs            ← NEW — Akamai-bypass, written, first run pending
  shine-scraper.mjs              ← NEW — Akamai-bypass, written, first run pending
  naukri-scraper.mjs             ← PLANNED (Action L), not yet created

  .venv\                         ← NEW — project-local Python virtual environment for jobspy-wrapper.mjs (gitignored)
  requirements.txt               ← NEW — frozen Python deps for the venv above

  extensions\apply-factory\
    learner\learn.py             ← SKIP_INTENTS salary fix (DONE)
    lib\llm.py                   ← Ollama backend (DONE)
    lib\report_parser.py         ← SECTION_G_HEADING regex (confirmed correct, not yet checked against a real report)
    config.yaml                  ← llm.backend: "ollama"
    kb.sqlite                    ← KB (empty, grows with use)
    orchestrator.py              ← Main entry point
    modes\Full_stack\
      linkedin_job_scraper.py    ← Orphaned Selenium scraper — DO NOT RUN
    prompts\
      kimi_fill.md               ← Legacy (Kimi-era, historical)
      kimi_linkedin_easy.md      ← Legacy (Kimi-era, logic being ported)
      nano_linkedin_easy.md      ← PLANNED (Section 8 Phase 1, not yet created)

Windows env vars (permanent via setx):
  APPLY_LLM_BACKEND = ollama
  OLLAMA_ORIGINS = chrome-extension://*

Nanobrowser extension (Edge):
  LLM Providers configured: Ollama (local, http://localhost:11434), OpenRouter (https://openrouter.ai/api/v1)
  Model Selection screen: Planner / Navigator / Validator each need explicit model assignment
```

---

## 11. COMMANDS

```powershell
cd "C:\D drive\Projects\career-ops"

# Discovery — career-ops native ATS scan
node scan-ats-full.mjs

# Discovery — new scraper suite (each supports --dry-run, --headed, --verbose, --since N)
# Python venv must be activated first, in the SAME terminal session, before running jobspy-wrapper.mjs
.venv\Scripts\Activate.ps1
node jobspy-wrapper.mjs --headed --verbose --dry-run
node instahyre-scraper.mjs --headed --verbose --dry-run
node cutshort-scraper.mjs --headed --verbose --dry-run
node unstop-scraper.mjs --headed --verbose --dry-run
node wellfound-scraper.mjs --headed --verbose --dry-run
node turing-scraper.mjs --headed --verbose --dry-run
node workatastartup-scraper.mjs --headed --verbose --dry-run
node uplers-scraper.mjs --headed --verbose --dry-run
node foundit-scraper.mjs --headed --verbose --dry-run
node shine-scraper.mjs --headed --verbose --dry-run
# internshala-scraper.mjs — intentionally not runnable, do not invoke

# Batch evaluate everything pending in data/pipeline.md
node openrouter-runner.mjs pipeline

# Single evaluation
node openrouter-runner.mjs evaluate --file jds\job.txt

# Merge staging into canonical tracker
node merge-tracker.mjs

# apply-factory
python extensions\apply-factory\orchestrator.py briefing
python extensions\apply-factory\orchestrator.py fill <slug>
python extensions\apply-factory\orchestrator.py learn <slug>
python extensions\apply-factory\orchestrator.py kb-review

# Local LLM checks
ollama ps
nvidia-smi

# Python venv setup (one-time, done this session)
python -m venv .venv
.venv\Scripts\Activate.ps1
pip install python-jobspy
pip freeze > requirements.txt

# Diagnostics
Select-String -Path "data\pipeline.md" -Pattern "^- \[ \] "        # pending count
Select-String -Path "data\pipeline.md" -Pattern "^- \[x\] "        # done count
Get-ChildItem "reports\*.md"                                        # report count
Select-String -Path ".env" -Pattern "CAREER_OPS_MODEL"              # confirm pin
```

---

## 12. HOW TO CONTINUE THIS IN A NEW CHAT

Paste this whole PRD as the first message. As of v12, the parallel workstreams are:

1. **Continue the OpenRouter/gemini-eval pipeline work** (Section 2, Actions B–D) — Action A (corrupted-report cleanup) is done; bringing in `gemini-eval.mjs` and adding the schema-validation gate are next, and the gate should exist **before** any re-evaluation resumes on the now-pending 12 jobs.
2. **Finish the scraper live-testing pass** (Action I) — confirm Unstop, Wellfound, Turing, workatastartup.com; resolve Hirect's connection timeout; confirm Uplers' fix; run Foundit/Shine for the first time.
3. **Build the Pass-2 experience-extraction shared filter** (Action K, Section 6.9) — design is agreed, just needs building and confirming.
4. **Build `naukri-scraper.mjs`** (Action L) — same pattern as Foundit/Shine.
5. **Decide** the persistent-session-utility and skill-based-title-filtering proposals (Actions M, N) — both are scope decisions, not yet commitments.
6. **Run the live LinkedIn Nanobrowser test** (Section 8C) — still parked, still gates Phase 1.
7. **Build the dashboard MVP** (Section 6.5) — still gates skill-gap chips, the title-filter review queue, and now the experience-excluded queue's proper surfacing.

Don't re-litigate anything marked ✅ Done or resolved above without a specific reason to suspect it broke.

---

*v12-FINAL. Self-contained — supersedes v11-FINAL, references no versions prior to v11 in detail (see v11 for the full scraper-session history, v10 for evaluator diagnosis history back through v8). Source of truth for handoff between chatbots. Nothing removed without explicit discussion.*
