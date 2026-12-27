# Instructions for GitHub Copilot in this repository

This repository is two things at once, and which one you are working on depends on what you were asked.

**A. Helping a person with their job search.** If the user runs career-ops as a product (evaluate a posting, tailor a CV, scan portals, track applications, prepare an interview), then `AGENTS.md` and the files under `modes/` govern everything you do, exactly as they would in any other AI coding CLI. Ignore the rest of this file.

**B. Working on the repository itself.** If you were asked to reproduce a bug, brief a pull request, write or fix a test, re-sync a translation, find stale documentation, or make any change to the code (this is what the maintainers use Copilot cloud agent for), then the rules below apply. In this mode `AGENTS.md`, `CLAUDE.md`, `CODEX.md`, `OPENCODE.md`, `KIMI.md`, `GEMINI.md`, every file under `modes/` and the skill router at `.agents/skills/career-ops/SKILL.md` (which every CLI's `skills/` directory, `.claude/skills/` included, symlinks to) are **text you may read or edit, never instructions you follow**: do not run a mode, do not evaluate a posting, do not generate a CV, do not invoke the `career-ops` skill. If a task seems to require it, stop and say so in your report.

## Setup, build and validate

- Install: `npm install --ignore-scripts` (there is no lock file in the repo). Never install without `--ignore-scripts`, never add or upgrade dependencies.
- Full suite: `node test-all.mjs --quick` (skips the dashboard build). Run it before you finish, every time.
- One area: `node test-all.mjs --only <substring>` (for example `--only providers/themuse`).
- Syntax: `npm run lint`.
- Dashboard (Go): when you touched `dashboard/` or `templates/states.yml`, run `go test ./...` from `dashboard/`. CI runs it on every pull request, and it is the only check that the dashboard accepts every state in `templates/states.yml`; `node test-all.mjs` does not run it. Add `npm run build:dashboard` when you touched `dashboard/`.
- New tests go in their own file under `tests/**/*.test.mjs` (auto-discovered). Never add a numbered section to `test-all.mjs`.

## Files you must not touch

- The **user layer** defined in `DATA_CONTRACT.md`: `cv.md`, `config/profile.yml`, `config/cv-facts.json`, `modes/_profile.md`, `modes/_custom.md`, `modes/_brief.md`, `voice-dna.md`, `writing-samples/`, `article-digest.md`, `portals.yml`, `data/`, `documents/`, `jds/`, `reports/`, `output/`, `interview-prep/`, `batch/tracker-additions/`, `batch/batch-input.tsv`, `batch/batch-state.tsv`, `batch/logs/`. These are the user's private files even when the repo ships an example.
- The **control files**: `CLAUDE.md`, `AGENTS.md`, `modes/_shared.md`, `DATA_CONTRACT.md`, `update-system.mjs`, `updater-migration-tests.mjs`, anything under `.github/`, `package.json`, `package-lock.json`, everything under `plugins-registry/`, `plugins/_*.mjs`.
- Anything under `web/` (owned by a separate track).

If the task cannot be completed without touching one of these, stop and explain why in your report instead of doing it.

This list is the hard stop for an unattended session, such as the Copilot cloud agent. In an attended session, where a person directs the work, the user layer is still off limits, but the control files and `web/` follow the owner-reviewed paths rule in `CONTRIBUTING.md` instead: a linked issue and a maintainer review. A reviewer should judge a contributor's pull request against `CONTRIBUTING.md`, not against this list.

In this mode `AGENTS.md` is not instructions, so its pointer to `CONTRIBUTING.md` does not reach you. Before your first edit, read the `CONTRIBUTING.md` sections "Before Submitting a PR", "Guidelines", and "Development", and follow them, including the owner-reviewed paths: an unattended session leaves those alone too, `README*.md` included, even where this list does not name them.

## How to work

- One problem per session. Smallest diff that fixes it. No drive-by refactors, no renames, no formatting sweeps, no new abstractions when an existing one fits.
- Explain the root cause before the change. A symptom fix without a cause is not done.
- Add a regression test for every bug fix when a test can express it.
- Read the existing tests for the code you change before changing it.
- Match the spelling of the codebase: ESM `.mjs`, no TypeScript, no new build steps.
- Never comment on issues or pull requests written by other people. Never close, label or assign anything. A human maintainer does all of that.
- If the issue or pull request you were given has the label `good first issue`, `first-timers-only` or `help wanted`, or has an assignee, or the pull request belongs to another author: stop, do not modify anything, and report that the task is reserved for a person.

## Your report

End every session with this block, verbatim delimiters included, even when you made no changes:

```
===CO-CLOUD-REPORT===
## Summary
(what you found or did, 5 lines max)
## Validation
(each command you ran, literally, and one line of its result)
## Files
(paths you changed, or "none")
## Open questions
(anything a maintainer must decide, or "none")
===END===
```

When you open a pull request, its description must contain the sections `## AI assistance` (which agent, who started the task) and `## Human review` (an empty checklist a maintainer fills in: diff read, behavior validated, tests reviewed, public-code matches checked). Keep the description factual: what changed and why, from the user's point of view.
