# Supported CLIs

Career-ops is AI-agnostic and runs on several command-line agent tools. The core logic is shared via `AGENTS.md`, while CLI-specific nuances are handled through entry wrappers in the repository root.

| CLI | Entry File | How to Invoke |
| --- | --- | --- |
| Claude Code | `CLAUDE.md` | Interactive: `claude` (then `/career-ops`). Headless/Batch: `claude -p "prompt"`. From any folder: install the plugin ([CLAUDE_PLUGIN.md](CLAUDE_PLUGIN.md)) |
| Cursor | `AGENTS.md` | Interactive: open the project in Cursor and ask for `career-ops` (auto-discovered from `.agents/skills/career-ops/SKILL.md`) |
| Codex | `CODEX.md` (see [`docs/CODEX.md`](CODEX.md)) | Interactive: `codex` (then use plain text). Headless/Batch: `codex exec "prompt"` |
| OpenCode | `OPENCODE.md` | Interactive: `opencode` (then `/career-ops`). Headless/Batch: `opencode run "prompt"` |
| Pi | `AGENTS.md` | Interactive: `pi` (then `/skill:career-ops`). Headless/Batch: `pi -p --no-approve --no-skills --skill .agents/skills/career-ops "/skill:career-ops <request>"` (Pi 0.79.1+) |
| Antigravity CLI | `AGENTS.md` | Interactive: `agy` (then `/career-ops`). Headless: `agy -p "prompt"`. Batch: not supported by `batch/batch-runner.sh` yet, see [Antigravity CLI and batch](#antigravity-cli-and-batch) |
| Grok Build CLI | `AGENTS.md` | Interactive: `grok` (then `/career-ops`). Headless/Batch: `grok -p "prompt"` |
| Qwen | `AGENTS.md` | Interactive: `qwen`. Headless/Batch: `qwen -p "prompt"` |
| Kimi Code CLI | `KIMI.md` | Interactive: `kimi`. Web read-only workers: `kimi -p "prompt"`. Batch: unsupported. See [Kimi Code CLI](#kimi-code-cli) |
| GitHub Copilot CLI | `AGENTS.md` | Headless/Batch: `copilot -p "prompt"` |
| Gemini | `GEMINI.md` | Legacy wrapper redirecting to `AGENTS.md` (transitioned to Antigravity CLI). |
| Hermes Agent | `AGENTS.md` | Interactive: `hermes` (then ask for a career-ops task). Web read-only workers: `hermes chat -q "prompt" --oneshot -Q --no-restore-cwd`. Batch ranking: unsupported. |
| Oh My Pi | `.omp/AGENTS.md` | Interactive: `omp` (then `/skill:career-ops`). Headless/Batch: `omp -p "prompt"` (no evaluation, research, cover letter or CV PDF workers: see `modes/_headless.md`) |
| DeepSeek Harness (`dsh`) | `AGENTS.md` | Interactive: `npx @deepseek-ai/dsh web`. Headless: `npx @deepseek-ai/dsh --profile headless "prompt"`. Batch: unsupported. See [`docs/deepseek.md`](deepseek.md) and [DeepSeek Harness (`dsh`)](#deepseek-harness-dsh) |

## Antigravity CLI and batch

`agy -p` works for one-off headless runs, but `batch/batch-runner.sh --cli antigravity` is not supported yet (the runner stops with "Unknown --cli"). A batch worker has to run `node` scripts, and headless `agy` denies shell commands unless a rule allows them. That leaves two options, and neither fits the rule in `AGENTS.md` ([#2876](https://github.com/career-ops-hq/career-ops/issues/2876)), which says a headless worker never gets a blanket auto-approve flag and that a CLI with no way to express the restriction stays out:

- `--dangerously-skip-permissions` is a blanket approve flag, so it is ruled out.
- A per-run `--settings` file with `command(regex:node .*)` runs the `node` commands, but it is only a guard against accidents. Tested on Windows, `node -v; Get-Date -Format yyyy` ran both parts, and a stricter pattern that excludes `;` did not block it either, so the check seems to read only the first command on the line. `node -e` can also run any code, and the batch prompt uses it.

Two more things the next attempt will meet: a denied action still exits 0 (the result JSON lists it under `denied_actions`), so the runner has to treat a missing report or TSV as a failure, and on Windows the system prompt plus the job is too long for one `-p` argument ("Argument list too long"), so the task has to go through a file like the one Grok uses.

If `agy` later gets a permission check that covers the whole command line, [#7527](https://github.com/career-ops-hq/career-ops/issues/7527) is the place to pick this up again.

## Kimi Code CLI

The web UI runs Kimi Code CLI through its one-shot mode, `kimi -p "prompt"`, and adds `--output-format stream-json` when it parses the run's events. That mode never asks before a tool call: file writes and shell commands are approved automatically, and only the `deny` rules in your own Kimi `config.toml` still apply. career-ops has no verified way to pass a per-worker restriction to Kimi, so the web refuses it for any worker whose capability record has `writes: true`, and for the `pdf` worker, which must never regain Bash (#2172). It runs the other kinds with a notice that Kimi cannot be permission-restricted.

The workers Kimi is allowed to run are not filesystem-sandboxed. "Read-only" describes what career-ops asks the worker to do, not something it enforces: Kimi runs with your user account's access, in the career-ops data folder, and can still write files or run shell commands if the model decides to. Before each Kimi launch, complete the **Kimi workers** checklist in `modes/_headless.md` against the configuration that run will load: Kimi 2.6.0 or later; `Bash`, `Write` and `Edit` blocked, through `[tools] disabled` or `deny` rules in `[[permission.rules]]`; every MCP tool unable to run, with stdio servers set to `"enabled": false`; and no hook configured, since any `[[hooks]]` entry fails the check. The web UI does not run this check for you. If you cannot complete it, or any part fails, run that worker from the web UI with Claude Code, or in an interactive `kimi` session you are watching.

The official installer puts the binary in `~/.kimi-code/bin` (`%USERPROFILE%\.kimi-code\bin` on Windows); career-ops looks there as well as on `PATH`. `batch/batch-runner.sh` does not support Kimi.

## Hermes Agent

Trust the checkout once with `hermes skills trust` before interactive use. The web UI uses Hermes's one-shot mode for evaluation, research, CV drafting, and cover-letter drafting. The web backend saves evaluation reports. Workers inherit the tools and approvals configured in Hermes because career-ops has no verified per-worker permission adapter. The web UI rejects Hermes for portal repair, and batch ranking does not support it. See [the Hermes guide](HERMES.md#headless-workers) for invocation and project-context details.

## Pi

Pi needs no wrapper file: it reads `AGENTS.md` from the working directory as project context, and it discovers the shared skill at `.agents/skills/career-ops/SKILL.md` on its own. In interactive mode the router is available as `/skill:career-ops`; `--skill <path>` loads it explicitly, and `-p` runs one headless prompt.

```bash
cd career-ops
pi                                          # interactive
pi -p --no-approve --no-skills --skill .agents/skills/career-ops "/skill:career-ops tracker"
```

### Project trust

Pi 0.79.0 added a per-folder trust decision. Until you trust a folder, Pi skips its project resources: `.pi/` settings, extensions, skills, prompts and themes, and the skills in `.agents/skills/`. In interactive mode, run `/trust` once inside the repo and restart `pi` so the project skill loads (`/trust` applies to future Pi processes).

A headless worker needs only the router and `AGENTS.md`. `--skill .agents/skills/career-ops` registers the router whether or not the folder is trusted, and Pi 0.79.1 and later load `AGENTS.md` in an untrusted folder too. A registered skill reaches the model as a name and a description, and the model reads the rest only if it chooses to. Start the prompt with `/skill:career-ops` and Pi puts the whole `SKILL.md` in the prompt, print mode included. `--no-skills` drops your global skills from the run: when two skills share a name, Pi keeps the first it finds and lists global skills before a `--skill` path, so a global `career-ops` skill would otherwise replace this checkout's router. `--no-approve` treats the folder as untrusted for the run, even when you trusted it before or set `defaultProjectTrust` to `always`, so the checkout's extensions never run inside a worker.

`-a` (`--approve`) does the opposite and trusts the folder for one run. Pi then loads every project resource, installs missing project packages, and executes the project's extensions in its own process, with your permissions, without asking. Keep it for an interactive session in a checkout whose `.pi/` and `.agents/skills/` you have reviewed, and never give it to a worker.

Run headless workers on Pi 0.79.1 or later. Pi 0.79.0 does not load `AGENTS.md` in an untrusted folder, so a worker there misses the Data Contract and the untrusted-content rules. Pi 0.54.0 to 0.78.x have no trust step: they load the checkout's `.pi/` extensions at startup, and they reject `--no-approve` as an unknown option. A Pi older than 0.54.0 does not look in `.agents/skills` at all. The Nix dev shell (`flake.nix`) pins a newer Pi.

### Workers headless Pi must not run

Pi never asks before a tool call: a headless run calls any tool it has, and the default set includes bash, edit and write. The web runs the `evaluate`, `research` and `cover` workers without write tools, and `pdf` without write tools or Bash (#2172); the web writes their reports and renders the PDF itself. Run by hand, those workers need what the web withholds: an evaluation writes its report and tracker row, and a CV PDF needs Bash for `node generate-pdf.mjs`. A `--tools read,grep,find,ls` run cannot do that work, and the default set can change any file, so no Pi tool set matches the web's grant.

So don't run evaluations (`oferta`, `auto-pipeline`, which also renders the CV PDF, and batch), research, cover letters (`cover`) or CV PDFs (`pdf`) as headless Pi workers. Run them from the web UI with Claude Code, whose per-tool deny lists match each worker's grant, or in an interactive `pi` session you are watching. The web can run Pi too, but without those deny lists; each run's fencing notice says how much of the grant applied.

## Oh My Pi (omp)

Oh My Pi discovers `.agents/skills/career-ops/SKILL.md` automatically via its `agents` discovery provider, exposing `/skill:career-ops`. `.omp/AGENTS.md` imports `AGENTS.md` (`@../AGENTS.md`), ensuring OMP's `native` project-context provider (priority 100) wins over `.github/copilot-instructions.md` (priority 30) so the career-ops contract is loaded and respected.

```bash
cd career-ops
omp                                          # interactive
omp -p "Summarize my career-ops tracker"
```

## DeepSeek Harness (`dsh`)

[DeepSeek Harness (`dsh`)](https://github.com/deepseek-ai/deepseek-harness) ([documentation](https://deepseek-harness.github.io/deepseek-harness/)) needs no wrapper file or `.deepseek/` folder: it loads `AGENTS.md` from the project root and discovers `.agents/skills/career-ops/SKILL.md` natively.

```bash
cd career-ops
npx @deepseek-ai/dsh web                     # Web UI (http://127.0.0.1:3080)
npx @deepseek-ai/dsh --profile headless "Summarize my career-ops tracker"
```

`batch/batch-runner.sh` does not support `dsh`. See [the DeepSeek Harness guide](deepseek.md) for workspace selection and model setup.
