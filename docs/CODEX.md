# Codex Guide

Career-ops supports Codex through the same shared router used by the other CLI integrations.

## How Codex maps to career-ops

- `AGENTS.md` is the shared instruction source.
- Root `CODEX.md` is the thin Codex wrapper that imports `AGENTS.md`.
- This file is the human-facing guide for running career-ops workflows from Codex.

## Interactive Codex

Start Codex in the repository root:

```bash
cd career-ops
codex
```

Codex may not expose a native `/career-ops` slash command. When it does not, ask for the same workflow in plain language:

```text
Evaluate this JD with career-ops auto-pipeline: https://company.com/jobs/123
Run the career-ops scan mode and summarize new matches.
Run the career-ops pipeline mode for data/pipeline.md.
Run the career-ops pdf mode for the latest evaluated role.
Run the career-ops email mode for the latest evaluated role. Draft only; never sends, submits, or clicks.
Run the career-ops tracker mode and summarize the current statuses.
```

## One-shot workers

For single commands, use `codex exec`. It runs in Codex's read-only sandbox by default, so a mode that writes a file fails there. Give those modes `--sandbox workspace-write`, which lets Codex write inside the folder it starts in. That sandbox still blocks the network, so scan, which reads job boards, also needs `-c sandbox_workspace_write.network_access=true`:

```bash
codex exec --sandbox workspace-write -c sandbox_workspace_write.network_access=true "Run career-ops scan mode in this repo and summarize new matches."
codex exec --sandbox workspace-write "Run career-ops email mode for the latest evaluated role. Draft only; do not send, submit, or click anything."
codex exec --sandbox workspace-write "Run career-ops tracker mode and summarize the current statuses."
```

The tracker summary needs `workspace-write` too: `node tracker.mjs query` rebuilds `data/applications.db` when it is missing or when `data/applications.md` or `data/status-log.tsv` changed since the last sync. Never use `--dangerously-bypass-approvals-and-sandbox` (`--yolo`) for career-ops workers.

A headless scan cannot ask you the career-ops Map question, so it stops there until you have answered it once. Answer it before the first headless scan: run `node scan.mjs --index-consent yes` (or `no`) after reading what the Map receives in `modes/scan.md`, or set `index:` in `portals.yml`.

Don't run a mode that renders a CV PDF through `codex exec`: `pdf`, auto-pipeline and pipeline (both run `modes/pdf.md` as auto-pipeline Step 3), or batch. A headless worker never gets more write power than the web grants the same kind (`modes/_headless.md`), and the web runs `pdf` read-only. Run `pdf`, auto-pipeline and pipeline in an interactive `codex` session or from the web UI. Batch starts headless workers even from an interactive session, so under Codex process each posting with auto-pipeline in the interactive session instead. An evaluation also reads untrusted posting text, and under Codex the web's evaluation worker still has write and network access, because Codex has no read-only sandbox that allows the network. To evaluate with an agent that cannot write at all, use the web UI with Claude Code, which denies the worker every write tool.

`workspace-write` lets Codex write only inside the folder it starts in. If `CAREER_OPS_ROOT` or `CAREER_OPS_DATA_DIR` points your data root somewhere else, the files these commands write (`data/pipeline.md`, `data/applications.db`) live there, outside the sandbox. Those runs need that folder granted as writable: add `--add-dir /path/to/data-root` to each `workspace-write` command, or the writes fail. If `CAREER_OPS_TRACKER_DB` puts the tracker index in another folder, add that folder too.

## Notes

- If your Codex environment exposes slash commands, the shared `/career-ops` router semantics still apply.
- If it does not, use the same mode names through prompts or `codex exec`.
- Browser-heavy flows such as `scan`, `pipeline`, and `apply` still depend on Playwright browser tools being available in the active agent setup.
