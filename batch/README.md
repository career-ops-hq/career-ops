# Batch Processing

Process multiple job offers via headless workers. By default (`--mode full`) each worker runs the full evaluation pipeline (A-G report + PDF + tracker line) autonomously. With `--mode match` it runs a single-pass CV match instead: a condensed report and a tracker line, no PDF (the tracker PDF column gets ❌). Workers are `claude -p` by default; `--cli NAME` selects `opencode`, `gemini`, `qwen` or `grok` instead (`--model NAME` picks that CLI's model). Only `claude` workers run in parallel; the other CLIs run one offer at a time. The headless command table in `modes/_headless.md` is not the runner's `--cli` list: it includes CLIs the runner does not launch. Gemini CLI is now a legacy wrapper (see `docs/SUPPORTED_CLIS.md`).

## Quick Start

1. **Add offers** to `batch-input.tsv` (tab-separated: `id`, `url`, `source`, `notes`):

   ```tsv
   id	url	source	notes
   1	https://jobs.example.com/role-a	LinkedIn	
   2	https://greenhouse.io/company/role-b	Greenhouse	priority
   ```

   Or fill it from the Pending section of `data/pipeline.md`: `node sync-batch-input.mjs` adds every Pending row, and `node sync-batch-input.mjs --url <url>` adds only that one (the dashboard's Inbox `e` key runs this). Both skip URLs already in `batch-input.tsv` or `batch-state.tsv`. With `--url`, exit status 3 means there was nothing to queue and 4 means the URL is not an unchecked Pending row the script can read (the URL must be the first cell after `- [ ] `). A row's compensation cell (the 5th, from a provider's structured salary) rides in the notes as `ats_comp=<cell>`, and `batch-runner.sh` writes it into the report's `comp_*` fields when the posting text states no pay.

2. **Dry run** to preview what will be processed:

   ```bash
   ./batch/batch-runner.sh --dry-run
   ```

3. **Run the batch**:

   ```bash
   ./batch/batch-runner.sh
   ```

4. **Results** are automatically merged into `data/applications.md`, processed offers are reconciled out of the `data/pipeline.md` inbox, and integrity is verified with `verify-pipeline.mjs` at the end of the run.

## Options

| Flag | Default | Description |
|------|---------|-------------|
| `--cli NAME` | `claude` | Worker CLI: `claude`, `opencode`, `gemini`, `qwen` or `grok`. Only `claude` runs in parallel. Claude and `grok` retry a rate limit. The others run one offer at a time, one attempt each |
| `--model NAME` | per CLI | Model for the worker CLI. For `claude`, overrides the model resolved from `spend_tier` in `config/profile.yml` |
| `--parallel N` | `3` for `claude`, `1` otherwise | Number of concurrent headless workers; after a rate limit the rest of the batch runs on 1 |
| `--dry-run` | off | Preview pending offers without processing |
| `--retry-failed` | off | Only retry offers marked as `failed` in state, up to `--max-retries`. An offer that has used its tries needs a higher `--max-retries` |
| `--resume-paused` | off | Resume offers paused after a session or rate limit |
| `--start-from N` | `0` | Skip offers with ID below N |
| `--company A,B` | off | Only process offers whose company matches one of the comma-separated names (case- and punctuation-insensitive substring of the URL or of the company in `notes`, i.e. the part before ` - ` in `Company - Role`); applied before `--limit` |
| `--limit N` | no limit | Max number of offers to process in this run; must be a positive integer (`0` is rejected), so omit the flag for no limit |
| `--min-score N` | `0` (off) | Record offers that score below N as `skipped` instead of `completed` |
| `--skip-pdf` | off | Skip PDF generation; the tracker PDF column gets ❌ |
| `--max-retries N` | `2` | Max retry attempts per offer before giving up |
| `--worker-timeout N` | `1800` | Stop a worker that runs longer than N seconds and mark the offer failed (0 = no limit) |
| `--mode NAME` | `full` | Evaluation mode: `full` (A-G report + PDF + tracker line) or `match` (condensed single-pass CV match: report + tracker line, no PDF; implies `--skip-pdf`) |
| `--single-pass` | off | Alias for `--mode match` |
| `--thin-action MODE` | `webfetch` | What to do when no usable JD text could be fetched (JS-rendered page, empty shell). `webfetch`: the worker tries WebFetch. `skip`: record the offer as skipped (`needs-playwright`), spawn no worker. `browser-extract`: render the page with `browser-extract.mjs` (headless Chromium, no model tokens) and give the text to the worker. Retryable outcomes are recorded as `failed` and picked up again by `--retry-failed` (each spends one of `--max-retries`): no HTTP response from the fetch (DNS, refused, timeout, TLS), a transfer that broke off, HTTP 429 or 5xx, and for `browser-extract` a missing Playwright, `empty_text` or `navigation_error`. Anything else is terminal `skipped`; for a sign-in wall served in place of the posting (`sign_in_required`, LinkedIn's when logged out) the note asks for the JD text or the employer's posting URL |
| `--liveness-gate` | off | Before each worker, run `check-liveness.mjs` (no model tokens, `--no-record`, no headed fallback). A posting it reports expired is recorded as `skipped` (`posting closed (liveness): ...`), spawns no worker, and is listed under "Dead postings" in the run summary. Any other outcome (active, uncertain, network error, timeout, no browser) lets the worker run |
| `--stale-days N` | `180` | A posting whose JD carries a labelled posting date (`Posted: 2020-05-28`, `datePosted`, and similar) N or more days old is recorded as `skipped` (`stale requisition (posted <date>, <n> days old)`, no worker, no tokens), whatever its page still shows. Only the JD text the runner holds before a worker starts is read: a thin posting that the worker would fetch itself (`--thin-action webfetch`) and a date that only sits in a page script block (JSON-LD) are not checked. `0` turns it off |
| `--rate-limit-sleep N` | `300` | Maximum adaptive retry delay in seconds (0–2147483647); use `0` to pause the batch immediately |

### Adaptive rate-limit retries (Claude and Grok)

Transient rate limits start at `min(30, N)` seconds, double for each retry
already consumed by the offer (including persisted retries on resume), and
saturate at `N`. A random integer percentage from 0 through 20 is added,
rounded down to whole seconds, then capped at `N`. With the default ceiling,
the first waits are 30–36s and 60–72s. Small ceilings can leave no jitter room.

A Claude worker that stops because the API is overloaded (a 529 error, or "Opus
is experiencing high load", or the same for Fable) counts as a rate limit too:
it is retried with these waits, a parallel run drops to one worker, and
`--rate-limit-sleep 0` pauses the batch. As with a rate limit, an overload that
outlasts the waits uses up the offer's tries, and the offer then needs a higher
`--max-retries` to run again.

The same goes for Claude Code's short server throttle, "Server is temporarily
limiting requests (not your usage limit)". It is not a usage limit, so it does
not pause the batch the way one does.

The current failed attempt's log may override exponential growth with a
standalone `Retry-After: <non-negative integer seconds>` line (case insensitive,
surrounding whitespace and CRLF allowed). Its delay is `max(min(30, N), seconds)`
plus the same capped upward jitter, so it never retries before the requested
time. If several valid lines exist, the largest wins. Values exceeding `N`
pause the batch without consuming a retry, rather than retrying too early.
HTTP dates, fractions, signed values, JSON/embedded prose and malformed lines
are ignored; no worker log text is evaluated as code. Each attempt overwrites
its log, so a prior attempt's header cannot affect the next wait.

There is no new base-delay flag. Waits within the ceiling remain in the worker,
including in serial mode. `--max-retries` still bounds retries; once exhausted,
the existing failure path applies. `--rate-limit-sleep 0` and session-limit
pauses retain their existing behavior. Actual waits appear in the console and
the `rate_limited` state note; the TSV schema is unchanged.

### Checking progress

| Flag | Description |
|------|-------------|
| `--status` | Print batch progress and a per-offer table, then exit |
| `--summary` | With `--status`, print the totals only |
| `--full` | With `--status`, print the per-offer table (the default) |
| `--watch` | Refresh progress live, with the per-offer table, until the run completes |

`./batch/batch-runner.sh --help` prints every flag.

## Directory Layout

```
batch/
  batch-runner.sh          # Orchestrator script
  batch-prompt.md          # Full multi-step prompt template for workers
  batch-prompt-match.md    # Condensed single-pass match prompt template
  batch-input.tsv          # Input offers (you create this)
  batch-state.tsv          # Processing state (auto-managed, resumable)
  logs/                    # Per-offer worker logs ({report_num}-{id}.log)
  tracker-additions/       # TSV lines produced by workers
    merged/                # TSVs already merged into applications.md
```

## How It Works

1. **batch-runner.sh** reads `batch-input.tsv` and `batch-state.tsv` to determine which offers need processing.
2. For each pending offer, it assigns a report number and launches a headless worker with `batch-prompt.md` as the system prompt. Placeholders like `{{URL}}`, `{{REPORT_NUM}}` resolve to stable labels (e.g. `<URL from the job message>`), not the concrete value, so the resolved system prompt is byte-identical across offers and prompt caching can reuse it. The actual URL, JD file, report number, date and batch ID are passed separately in the per-job message the worker also receives.
3. Each worker evaluates the offer, writes a report to `reports/`, generates a PDF to `output/` (full mode only; `--mode match` writes no PDF), and writes a tracker TSV to `tracker-additions/`. The run shares one Chromium, started on the first PDF and stopped when the run ends.
   A worker whose posting breaks one of your hard rules (a dealbreaker or `compensation.minimum`, stated in the JD) stops before evaluating. It writes only a SKIP tracker row that quotes the rule and the JD line. The runner records it as `skipped`, merges the row, moves the posting out of the pipeline inbox, and lists it under "Dealbreaker skips" in the batch summary. To evaluate one anyway, run it in a session and say "evaluate anyway".
   A worker that writes its report but no tracker TSV, or one the merge will refuse (no header row, more than one data row, a required column missing or blank) or that links an earlier attempt's report, still completes: the report is kept and the offer is not evaluated again. The runner prints why, keeps the reason in the offer's `batch-state.tsv` error cell, and lists the offer under "Completed without a tracker row" in that run's batch summary. Fix or write its `tracker-additions/` file, then run `node merge-tracker.mjs`.
4. After all workers finish, batch-runner calls `merge-tracker.mjs` to merge TSVs into `data/applications.md`, `reconcile-pipeline.mjs` to move processed offers out of the `data/pipeline.md` inbox, and `verify-pipeline.mjs` to check integrity.

## Tracker Merge

Workers write one TSV per offer to `batch/tracker-additions/`. The merge script (`npm run merge`) handles:

- Deduplication by company + role fuzzy match and report number
- Column order conversion (TSV has status before score; applications.md has score before status)
- In-place updates when a re-evaluation scores higher than the existing entry
- Moving processed TSVs to `tracker-additions/merged/`
- Leaving `{id}.tsv` where it is, with a warning, while `batch-state.tsv` marks that offer `failed`

Run `npm run merge` manually if you need to merge outside of a batch run.

## Pipeline Reconcile

Batch mode reads offers from `batch-input.tsv`, but the `data/pipeline.md` inbox is a separate list. Without reconciliation, an offer evaluated by a batch run stays in the pipeline "Pendientes" section and gets surfaced again on the next scan or `/career-ops pipeline` run -- producing duplicate reports.

`reconcile-pipeline.mjs` (run as `npm run reconcile`) closes that gap: after the tracker merge, every `completed` or `skipped` offer in `batch-state.tsv` whose URL is still in pipeline "Pendientes" is moved to "Procesadas" with its report link and score (entries without a report file on disk are left in place, except a dealbreaker skip or a posting the runner found closed, which are checked off as `SKIP`). It is idempotent -- safe to run after every batch, or manually.

## Resumability

`batch-state.tsv` tracks the status of every offer (`pending`, `processing`, `completed`, `failed`, `skipped`, `rate_limited`, `paused_rate_limit`, `needs_confirmation`). If the batch is interrupted, re-running `batch-runner.sh` picks up where it left off -- completed offers are skipped automatically, and results that the stopped run never merged into the tracker are merged, even when no offer is left to process. They wait while an offer in `batch-input.tsv` is still marked `processing` or `rate_limited`, because its worker may still be running; a run without filters finishes it and merges everything. Use `node merge-tracker.mjs` when `batch-input.tsv` is empty. When a waiting result belongs to an unfinished offer that is no longer in the input, it merges the rest and leaves that one waiting. `rate_limited` is a non-completed state used while the runner waits before retrying, so interrupted rate-limited jobs are eligible on the next normal run.

An offer whose row you take out of `batch-input.tsv` while a run is going, by hand or with `node sync-batch-input.mjs --prune`, is skipped if the run has not started it yet and it has no row in `batch-state.tsv`. A missing file, or one with nothing in it (not even the header), does not count as taking offers out: to end a run, stop it.

Stopping a run with Ctrl+C or a TERM signal, or by closing its terminal, ends its workers first and then releases `batch-runner.pid`, which can take a few seconds. The offers they were working on stay `processing` (or `rate_limited`) and are evaluated again on the next run. A runner killed with SIGKILL cannot do this: its workers finish on their own, so wait for them before starting another run.

A worker that was already saving its result when the stop came tries to finish that first, so its offer can end with that result's status instead. In a parallel run it has 20 seconds before it is killed. A plain restart goes by the status that was saved:

- `completed` and `skipped` are done and are not run again.
- `failed` is tried again until its tries are used up; after that, raise `--max-retries`.
- `paused_rate_limit` is skipped until you resume it with `--resume-paused`.
- `needs_confirmation` is skipped: evaluate the posting in a session and answer its question there. `./batch/batch-runner.sh --status` shows the question.

If the result cannot be saved in `batch-state.tsv`, or the worker is killed first, the offer keeps its earlier status there, and `--status` shows that one. When a save fails, the runner's warning says whether the result was kept for the next run. A normal run first tries to recover the results that were kept. An offer whose result is recovered goes by its new status, as listed above; any other goes by its earlier status.

`paused_rate_limit` is different: a worker hit a Claude session/usage limit, zero-wait pause, or a `Retry-After` above the configured ceiling, so the runner stopped scheduling new offers and preserved the retry count. A spend cap, a team budget or used-up usage credits pauses the batch the same way, but it does not reset on a timer: add credits or ask your admin to raise the cap first. Resume those rows explicitly after the limit resets:

```bash
./batch/batch-runner.sh --resume-paused
```

If the worker CLI fails on 3 offers in a row (an outage, an expired login, a broken install, a worker timeout), the runner stops starting offers and says why. In a parallel run, workers that finish within about a second of each other have no known order, so the count is approximate there. Workers already running finish, and their results are merged. If an earlier attempt at an offer the run did not get to was cut off, or failed and left a tracker row, the results wait in `batch/tracker-additions/` instead, and the runner says so. Next, run the batch with the options that the notice names, so that it gets to that offer and can merge them. Keep `batch-state.tsv` until then: a new batch that starts its ids over can write over a waiting result. The failed offers used at least one retry each; the offers not started keep their status and retries. Fix the CLI before the next run: a plain run goes in input order and takes the failed offers again, so a run during the outage can use up their retries.

Before an offer that failed runs again, the report and tracker row its last attempt left unmerged move to `batch/logs/quarantine/`. What an offer cut off with its run left, one still marked `processing` or `rate_limited`, moves there when the next run starts, whether or not that run selects the offer, so a later merge cannot take a half-finished result. A report the tracker already links to stays where it is, and so do files named after a report number that another offer also holds. While a result of the offer still waits in `batch-state-recovery.d/`, a run that does not select the offer leaves its files in place. `node merge-tracker.mjs` likewise leaves a row named after an offer marked `processing`, `rate_limited` or `paused_rate_limit`, or linking its report, in `batch/tracker-additions/`, with a warning, while the offer is unfinished.

A PID-based lock file (`batch-runner.pid`) prevents concurrent batch runs. It is created as a hard link, so the filesystem holding `batch/` must support hard links. If a previous run crashed, the stale lock is detected and removed automatically. Only one run at a time can replace a stale lock. If a run is force-killed while doing so, the `batch-runner.pid.recover` directory stays behind. Before removing it, stop all other batch runs and make sure none starts until it is gone.

## Prerequisites

- Your CLI in PATH (see the headless command table in `modes/_headless.md`)
- Node.js >= 22.19, Playwright chromium installed (`npm run doctor` to verify)
- `batch-input.tsv` with at least one offer
