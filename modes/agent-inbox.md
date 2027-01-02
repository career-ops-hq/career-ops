# Mode: agent-inbox — Queue requests for the next session

A durable bridge between *looking at* the pipeline and *acting on* it. career-ops
runs from an AI session, but there's no place to drop a request when you're not
in one. The agent inbox is that place: a checklist (`data/agent-inbox.md`) that
any tool — this CLI, a dashboard button, a cron job, or you by hand — can append
to, and that the agent drains at the start of a session.

Local-first, human-in-the-loop, zero dependencies: **nothing here auto-submits.**
Queued items are *intents* for the agent to action and the user to review.

## Queue a request

```bash
node agent-inbox.mjs add "evaluate https://acme.com/jobs/42"
node agent-inbox.mjs add "draft a follow-up for application #7"
node agent-inbox.mjs add "run a scan and triage anything new"
```

A job that queues the same alert on every run (a daily follow-up digest from
cron, say) should pass `--supersede` with the fixed start of its text:

```bash
node agent-inbox.mjs add "follow-up alert: 5 overdue" --supersede "follow-up alert:"
```

Before appending, this ticks every still-pending item whose request starts with
that prefix (`→ result: superseded by a newer item`), so the queue holds one
current alert instead of one per run. Resolved items are never touched, and
items are matched on the request text, not the timestamp. Use a prefix only that
job writes: anything pending that starts with it is superseded.

## Inspect / resolve

```bash
node agent-inbox.mjs list            # pending items
node agent-inbox.mjs list --all      # include resolved items
node agent-inbox.mjs resolve 1 --expect "acme.com/jobs/42" --result "scored 4.3 — report 012"
node agent-inbox.mjs reopen 1 --expect "acme.com/jobs/42"  # back to pending, result dropped
node agent-inbox.mjs delete 1 --expect "acme.com/jobs/42"  # remove one item, pending or resolved
node agent-inbox.mjs clear-resolved                       # remove every resolved item
```

Tools that queue or poll a request can ask for JSON instead of console text:
`add "<request>" --json` prints `{"item":7,"state":"pending"}` and
`get 7 --json` prints `{"item":7,"state":"pending"}` or
`{"item":7,"state":"resolved"}`. A lookup never changes the inbox, and an invalid
or missing number prints a JSON `{"error":"..."}` and exits 1 without listing
other items. `item` is the position in this one inbox, not a global id, and the
receipt means "recorded", not "executed".

**Item numbers are file positions, not positions in the pending list.** `add`,
`resolve` and `reopen` never move an item, so `list` shows gaps as items get
resolved (1, 3, 5) — that is the receipt that something was already handled, not
a display bug. `delete` and `clear-resolved` remove lines for good, and every
item below a removed one gets a lower number. Run them only when the user asks.
The user can also do both on the web inbox page while you work, so a number from
an earlier `list` may now belong to another request. Run `list` again after a
removal, and pass `--expect` on every `resolve`, `reopen` and `delete`.

Two loud failures protect the write: resolving an item that is already `[x]`
aborts rather than overwriting its result, and `--expect "<substring>"` aborts
unless the target item contains that substring (case-insensitive). That turns
"right command, wrong row" into an error instead of a plausible-looking wrong
result line. Another item with the same words still passes; to tell those apart,
`--expect-exact "<request>"` compares the whole request and
`--expect-stamp "<YYYY-MM-DD HH:MM>"` the time it was queued. After an abort,
look the item up with `list --all` and retry with its current number, unless it
is gone or already as you wanted it (`[x]` for `resolve`, `[ ]` for `reopen`).

`data/agent-inbox.md` is user-layer (gitignored) and lives under the data root,
like the rest of `data/`: `CAREER_OPS_ROOT` / `CAREER_OPS_DATA_DIR`, the
`.career-ops-data` marker, or `~/career-ops-data` for a plugin install. Set
`CAREER_OPS_INBOX` to put the queue somewhere else. Items look like:

```markdown
- [ ] 2026-06-21 09:30 — evaluate https://acme.com/jobs/42
- [x] 2026-06-20 18:05 — run a scan → result: 3 new, 1 worth evaluating
```

## Agent protocol (when the user invokes this mode, or at session start)

1. Read `data/agent-inbox.md`. If it doesn't exist or has no unchecked items,
   say so and stop.
2. Run each **unchecked** item top-to-bottom by routing it to the right mode
   (a URL → `auto-pipeline`; "follow-up" → `followup`; "scan" → `scan`; etc.).
3. After each, mark it `[x]` and append `→ result: <one line>` — either by hand
   or with `node agent-inbox.mjs resolve <n> --expect "<distinctive words from
   the item>" --result "..."`. Pass `--expect` every time: this is a provenance
   log, and a result stamped onto the wrong item is worse than no result.
   The result starts at the last `→ result:` on the line, so when you mark an
   item by hand, always append one, with no second `→ result:` inside it.
4. Items that need **live user input** (a mock interview, a pasted transcript, a
   decision, anything that would submit an application) → do **not** run them;
   ask the user to start them instead. The inbox never bypasses human review.

This mode pairs naturally with a dashboard: a "queue this" button writes to the
same file, so a click while browsing the tracker becomes work the next session
picks up.
