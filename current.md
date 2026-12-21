# Current Scrape Snapshot — 2026-12-21 (v3 — Full Multi-Scanner Run)

Combined results after applying your exact location rule (**India = onsite / hybrid / remote; outside India = full remote only**), title-level `N-Myrs` extraction fallback, PRD §6.8 frequent-title review queue ([`data/title-suggestions.md`](data/title-suggestions.md)), and registering **Cutshort** + **Unstop** as `local_parser` entries in [`portals.yml`](portals.yml).

---

## 1. Summary Across Every Scanner Run Today

| Scanner / Source | Scope | Fetched | Passing / Kept | Experience Segregated | Notes |
|---|---|---:|---:|---:|---|
| **`scan.mjs`** (v3, scratch outputs) | 96 companies + 3 job boards (`SolidJobs IT`, `Cutshort`, `Unstop`) | 13,137 | **51** (`1` matched, `50` unstated) | **17** (`16` regex + `1` title) | Unstop succeeded cleanly! Cutshort timed out on keyword #2 (`software developer`, 30s `domcontentloaded`). |
| **`scan-hn.mjs`** | Hacker News Who's Hiring | — | **36** added to [`data/pipeline.md`](data/pipeline.md) | — | Keyword filter mode (no AI key). |
| **`scan-ats-full.mjs`** (capped sample) | 750 of 32,755 companies (Greenhouse, Lever, Ashby, Workday, iCIMS) | — | **2** (`dry-run`: `ambrook`, `a24`) | **1** (`anrok`, `5+ yrs`) | Workday hit HTTP 429 on `abb`/`advantech` (built-in DNS pacing + retry engaged). Run without `--limit` + `--resume` for the full 32,755 sweep. |
| **Unavailable / intentionally excluded** | `internshala` (ToS bans scraping & names AI/LLM), `hirect` (`ERR_CONNECTION_TIMED_OUT`), `jobspy-wrapper` (`python-jobspy` not installed), `echojobs` (retired: HTTP 429 + `robots.txt`) | — | — | — | Kept disabled / non-bypassed. |

---

## 2. `scan.mjs` v3 Breakdown

| Metric | Count |
|---|---:|
| Companies scanned | 96 |
| Job boards scanned | 3 (`SolidJobs IT`, `Cutshort`, `Unstop`) |
| Total jobs fetched | 13,137 |
| Removed by title filter | 12,326 |
| Removed by location filter | 737 *(onsite/hybrid outside India rejected; remote outside India KEPT)* |
| Removed by country eligibility | 0 |
| Duplicates skipped | 6 |
| **Experience (`0-1 yrs`) — matched** | **1** (`Glean | Accounting Apprentice`, `0-2 yrs`) |
| **Experience (`0-1 yrs`) — stretch (kept)** | **0** |
| **Experience (`0-1 yrs`) — unstated (kept)** | **50** |
| **Experience (`0-1 yrs`) — segregated** | **17** (`16` regex + `1` title) |

---

## 3. Notable Passing Links (v3 — 51 total; full list in scratch `pipeline-v3.md`)

- **India (onsite / hybrid / remote):**
  - `Glean` — `Accounting Apprentice (4PM to 1AM IST Shift)` (`Bangalore, India`, **`exp: 0-2 yrs`**)
  - `Glean` — `Software Engineer - Support Tools` (`Bangalore, India`, `exp: unstated`)
  - `Celonis` — `Associate Technology Consultant - Galaxy Graduate Program` (`Bangalore, India`, `exp: unstated`)
  - `CARIAD (Volkswagen)` — `Trainee Consultant` (`Bangalore`, `exp: unstated`)
  - `Allianz` — `SAP CPI & SF Integration Developer_3288` (`Pune, India`, `exp: unstated`)
- **Outside India (remote only):**
  - `Supabase` — `Software Engineer - Turso` (`Remote, Global`), `Software Engineer - Pipelines` (`Remote, Global`), `FinOps Data Engineer` (`Remote, Global`), `Software Engineer - Spark (APAC)`, `Developer Relations Engineer` (`Remote, US`)
  - `ElevenLabs` — `Data Engineer` (`Remote`), `Forward Deployed Engineer - Software Engineer` (`USA/UK/Mexico · Remote`), `Developer Experience Engineer` (`Remote`)
  - `Cohere` — `Software Engineer, Data Infrastructure`, `GPU Infrastructure`, `ML Ops`, `ML Workload Platform`, `Product Infrastructure` (all `Remote`)
  - `Hugging Face` — `Open-Source Machine Learning Engineer` (`EMEA Remote` / `US Remote`)
  - `Arize AI` — `Applied AI Engineer` (`Remote (San Francisco)`)
  - `Faculty` — `Machine Learning Engineer` (`Remote (UK)`)
  - `Amplemarket` — `Frontend Software Engineer`, `Fullstack Software Engineer`, `Data Engineer` (`Remote, EMEA/LATAM`)
  - `Anthropic` — `Security Data Engineer` (`Remote-Friendly`)
  - `Clerk` — `Developer Success Engineer` (`Remote or In-Office in San Francisco`)
  - `WorkOS` — `Developer Relations` (`Remote`)
- **BMW Group:** 15 `Intern` roles (no location field in list API → allowed by design; mostly Germany-based).

---

## 4. Segregated Experience-Mismatch Links (v3 — 17, never deleted)

Every entry below is preserved with its exact verbatim quote and source (`regex` or `title`):

| # | Company | Title | Location | Required Exp | Source |
|---:|---|---|---|---|---|
| 1 | Vercel | Security Software Engineer, Detection & Response | Remote - United States | `4+ yrs` | `regex` |
| 2 | Vercel | Software Engineer, Trust & Safety | Remote - United States | `5+ yrs` | `regex` |
| 3 | Arize AI | AI Application Engineer, APJ | Remote (Singapore) | `2-5 yrs` | `regex` |
| 4 | Cohere | Software Engineer, Security | US/Canada · Remote | `5+ yrs` | `regex` |
| 5 | LangChain | Software Engineer, Infrastructure | US/EU/UK · Remote | `3+ yrs` | `regex` |
| 6 | Glean | Software Engineer, Backend | Bangalore, India | `6+ yrs` | `regex` |
| 7 | Glean | Software Engineer, Machine Learning | Bangalore, India | `6+ yrs` | `regex` |
| 8 | Celonis | Full stack AI Engineer | Bangalore, India | `4-5 yrs` | `regex` |
| 9 | Resend | Backend Engineer | Americas · Remote | `8+ yrs` | `regex` |
| 10 | Resend | Software Engineer, Trust & Safety | Europe · Remote | `5+ yrs` | `regex` |
| 11 | Resend | Software Engineer | Americas · Remote | `6+ yrs` | `regex` |
| 12 | Supabase | Software Engineer - Auth | Remote, Global | `4+ yrs` | `regex` |
| 13 | Supabase | Software Engineer - Functions (Compute) | Remote, Global | `5+ yrs` | `regex` |
| 14 | Supabase | OrioleDB Developer | Remote, AMER | `8+ yrs` | `regex` |
| 15 | Supabase | Software Engineer - AI Tooling Infrastructure | Remote, Global | `5+ yrs` | `regex` |
| 16 | Supabase | Software Engineer - AI Tooling | Remote, Global | `5+ yrs` | `regex` |
| 17 | Allianz | Specialist-IT & Information Security-One Identity Developer_3582-7-10yrs | Pune, India | **`7-10 yrs`** | **`title`** |

---

## 5. Frequent Unmatched Titles Queue (PRD §6.8)

Generated automatically at [`data/title-suggestions.md`](data/title-suggestions.md) (all rejected titles appearing **3+ times**). Notable engineering titles worth deciding on:
- `Solutions Engineer` (`10`)
- `DevOps Engineer` (`9`)
- `Forward Deployed Engineer` (`7`)
- `Data Scientist` (`7`)

---

## 6. Known Follow-Ups

- **Cutshort timeout resilience:** Cutshort succeeded cleanly in our standalone test (`10` jobs in `21s`), then hit a single `30s` `page.goto` timeout on keyword #2 (`software developer`) during the `scan.mjs` run. Wrapping each keyword in `try/catch` inside `cutshort-scraper.mjs` will keep keyword #1's results instead of failing the board.
- **Full reverse-ATS sweep:** Run `node scan-ats-full.mjs --since 7 --resume` in your terminal when you want to sweep all `32,755` public ATS companies (checkpoints every 500 companies).
