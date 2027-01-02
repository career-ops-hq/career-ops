# Supported CLIs

Career-ops is AI-agnostic and runs on several command-line agent tools. The core logic is shared via `AGENTS.md`, while CLI-specific nuances are handled through entry wrappers in the repository root.

| CLI | Entry File | How to Invoke |
| --- | --- | --- |
| Claude Code | `CLAUDE.md` | Interactive: `claude` (then `/career-ops`). Headless/Batch: `claude -p "prompt"`. From any folder: install the plugin ([CLAUDE_PLUGIN.md](CLAUDE_PLUGIN.md)) |
| Cursor | `AGENTS.md` | Interactive: open the project in Cursor and ask for `career-ops` (auto-discovered from `.agents/skills/career-ops/SKILL.md`) |
| Codex | `CODEX.md` (see [`docs/CODEX.md`](CODEX.md)) | Interactive: `codex` (then use plain text). Headless/Batch: `codex exec --sandbox workspace-write "prompt"`, plus `-c sandbox_workspace_write.network_access=true` for modes that fetch ([flags per mode](CODEX.md#one-shot-workers)) |
| OpenCode | `OPENCODE.md` | Interactive: `opencode` (then `/career-ops`). Headless/Batch: `opencode run "prompt"` |
| Pi | `AGENTS.md` | Interactive: `pi` (then `/skill:career-ops`). Headless/Batch: `pi -p --no-approve --no-skills --skill .agents/skills/career-ops "/skill:career-ops <request>"` (Pi 0.79.1+) |
| Antigravity CLI | `AGENTS.md` | Interactive: `agy` (then `/career-ops`). Headless: `agy -p "prompt"`. Batch: not supported by `batch/batch-runner.sh` yet, see [Antigravity CLI and batch](#antigravity-cli-and-batch) |
| Grok Build CLI | `AGENTS.md` | Interactive: `grok` (then `/career-ops`). Headless/Batch: `grok -p "prompt"` |
| Qwen | `AGENTS.md` | Interactive: `qwen`. Headless/Batch: `qwen -p "prompt"` |
| Kimi Code CLI | `KIMI.md` | Interactive: `kimi`. Web read-only workers: `kimi -p "prompt"`. Batch: unsupported. See [Kimi Code CLI](#kimi-code-cli) |
| GitHub Copilot CLI | `AGENTS.md` | Headless/Batch: `copilot -p "prompt"` |
| Gemini CLI | `GEMINI.md` (tells the agent to read `AGENTS.md`) | Interactive: `gemini`. Headless/Batch: `gemini -p "prompt"`. Needs a paid API key or a Gemini Code Assist Standard or Enterprise license: Google [moved free, AI Pro and Ultra accounts to Antigravity CLI](https://developers.googleblog.com/an-important-update-transitioning-gemini-cli-to-antigravity-cli/) on 2026-06-18 |
| Hermes Agent | `AGENTS.md` | Interactive: `hermes` (then ask for a career-ops task). Web read-only workers: `hermes chat -q "prompt" --oneshot -Q --no-restore-cwd`. Batch ranking: unsupported. |
| Oh My Pi | `.omp/AGENTS.md` | Interactive: `omp` (then `/skill:career-ops`). Headless/Batch: `omp -p "prompt"` (no evaluation, research, cover letter or CV PDF workers: see `modes/_headless.md`) |
| DeepSeek Harness (`dsh`) | `AGENTS.md` | Interactive: `npx @deepseek-ai/dsh web`. Headless: `npx @deepseek-ai/dsh --profile headless "prompt"`. Batch: unsupported. See [`docs/deepseek.md`](deepseek.md) and [DeepSeek Harness (`dsh`)](#deepseek-harness-dsh) |
| MiniMax Code (`mcode`) | `AGENTS.md` | Interactive: `mcode` (then `/career-ops`). Headless: `mcode exec --permission full "prompt"`. Batch: unsupported. See [MiniMax Code](#minimax-code-mcode) |
| AtomCode | `AGENTS.md` | Interactive: `atomcode` (then `/career-ops`). Batch and web UI workers: unsupported. |

Not a CLI, but it works the same way: assistants with their own computer in the cloud (dots, Grok Bot, Muse). See [CLOUD_ASSISTANTS.md](CLOUD_ASSISTANTS.md).

## Antigravity CLI and batch

`agy -p` works for one-off headless runs, but `batch/batch-runner.sh --cli antigravity` is not supported yet (the runner stops with "Unknown --cli"). A batch worker has to run `node` scripts, and headless `agy` denies shell commands unless a rule allows them. That leaves two options, and neither fits the rule in `AGENTS.md` ([#2876](https://github.com/career-ops-hq/career-ops/issues/2876)), which says a headless worker never gets a blanket auto-approve flag and that a CLI with no way to express the restriction stays out:

- `--dangerously-skip-permissions` is a blanket approve flag, so it is ruled out.
- A per-run `--settings` file with `command(regex:node .*)` runs the `node` commands, but it is only a guard against accidents. Tested on Windows, `node -v; Get-Date -Format yyyy` ran both parts, and a stricter pattern that excludes `;` did not block it either, so the check seems to read only the first command on the line. `node -e` can also run any code, and the batch prompt uses it.

Two more things the next attempt will meet: a denied action still exits 0 (the result JSON lists it under `denied_actions`), so the runner has to treat a missing report or TSV as a failure, and on Windows the system prompt plus the job is too long for one `-p` argument ("Argument list too long"), so the task has to go through a file like the one Grok uses.

If `agy` later gets a permission check that covers the whole command line, [#7527](https://github.com/career-ops-hq/career-ops/issues/7527) is the place to pick this up again.

## Gemini CLI in the web UI

The web UI runs Gemini CLI 0.35.0 or later as `gemini -p "prompt"` under a policy file it writes for each worker and removes when the run ends. The policy is passed with `--policy` and `--admin-policy`, so it replaces your own `~/.gemini/policies` for that run and outranks `tools.allowed`, trusted MCP servers, workspace policies and `adminPolicyPaths` in settings.json. A worker that does not write gets only Gemini's read tools, plus `google_web_search` when it searches and `web_fetch` when it is handed a url. No shell, no write tools, no MCP tools, no subagents. A writing worker also gets `write_file`, `replace` and `run_shell_command`, the same grant Claude Code gets. Every worker also runs with `--allowed-mcp-server-names` naming no real server and `--extensions none`, so your MCP servers and extensions do not start for it, as `--strict-mcp-config` does for Claude Code. This is a restriction on the tools the model is given, like Claude Code's, not an operating-system sandbox: a worker that can fetch urls can also read the files it is allowed to read.

The web refuses to start a Gemini worker when it can see that Gemini would not apply that policy, or would run something outside it:

- Gemini CLI is older than 0.35.0, or its version cannot be read.
- The machine has system policies (`/Library/Application Support/GeminiCli/policies`, `/etc/gemini-cli/policies` or `C:\ProgramData\gemini-cli\policies`). Gemini ranks those above the per-run policy and ignores `--admin-policy` while they exist.
- Hooks are configured in any Gemini settings file (yours, the folder's `.gemini/settings.json`, system settings or system defaults) and are not turned off. A hook is a command Gemini runs on events such as a tool call, outside the policy, and Gemini has no flag to turn hooks off for one run. Add `"hooksConfig": { "enabled": false }` to the career-ops folder's `.gemini/settings.json` to run workers anyway; a `false` in system settings is not relied on, because Gemini 0.73 ignores a system file it does not consider secure.
- A settings file sets `tools.discoveryCommand`. Gemini runs that command at every start, outside the policy.
- A settings file the web needs to read for these checks exists but cannot be read or parsed, or the home folder Gemini would use cannot be determined (`HOME` is empty).
- A sandbox other than none or macOS Seatbelt (`sandbox-exec`) is chosen, by `GEMINI_SANDBOX`, a `.env` file Gemini would load, or `tools.sandbox` in settings. Inside a Docker, Podman, gVisor or LXC container the web cannot stop a worker whose policy failed to load (and LXC cannot see the policy at all); Gemini's Windows sandbox has not been checked. Seatbelt is accepted only with one of Gemini's built-in profiles, and not with `GEMINI_SANDBOX_PROXY_COMMAND` set, because Gemini starts that command beside the worker, outside the policy.
- The temp folder's path contains a comma. Gemini splits policy paths on commas and would not find the file. Set `TMPDIR` (`TEMP` on Windows) to a folder without one.

The web passes the worker the sandbox it decided, the home folder and system settings paths it checked, and empty `GEMINI_SANDBOX_PROXY_COMMAND` and `DEBUG`. Gemini never lets a `.env` file override a variable that is already set, so a `.env` file cannot change what was checked. Other variables in a `.env` file Gemini loads reach it as they would from your shell.

Gemini does not stop when a policy file it finds cannot be read or parsed; it prints `Policy file error` and runs without it. With the checks above, that should not happen: the web writes the file itself, in a folder only your account can enter, and every supported sandbox can read it. As a backstop the web watches for that message and kills the worker when it appears: its process group on macOS and Linux, and on Windows the single process Gemini runs in once its self-relaunch is turned off. Gemini prints the message before its first model request, so the kill has a model round trip to win, but it is a race rather than a guarantee.

Headless Gemini also stops in a folder it does not trust (exit code 55); trust the career-ops folder in an interactive `gemini` session first. Trusting a folder lets its `.gemini` settings load, which is why the hooks check reads them.

## OpenCode in the web UI

The web UI runs OpenCode 1.4.0 or later, up to but not including 2.0.0, as `opencode run --pure --agent <name> -- "prompt"`. The agent is created for that one run, under a random name, in the `OPENCODE_CONFIG_CONTENT` variable of the worker's environment. No file is written, so nothing is left behind when a run ends, fails or is stopped. Its `permission` block denies everything, then allows what the worker's capability record needs. A worker that does not write gets `read` (but not `.env` files or MCP resources) and `glob`, plus `websearch` when it searches and `webfetch` when it is handed a url. No `grep`: OpenCode's grep searches hidden files and never checks `read`'s file rules, so it would return lines from `.env`. No shell, no write tools, no subagents (`task`), no skills, no MCP tools. A writing worker also gets `edit` (which covers OpenCode's write, edit and patch tools) and `bash`, the same grant Claude Code gets. `external_directory` is denied, so the file tools stay inside the project: the worker's folder and, when that folder is inside a git repository, that whole repository. That includes OpenCode's own `tool-output` folder in `~/.local/share/opencode`, which holds truncated tool output from every OpenCode session on the machine; OpenCode allows it to every agent unless the agent denies it by its exact path, so the fence does. OpenCode compares paths as text: a symlink inside the project that points outside it is still followed by `read` (not by `glob`), so do not keep such links in the career-ops folder. OpenCode checks an agent's own rules after the `permission` blocks in your config files and after any agent override there, so a config file cannot widen this. The same variable turns off every MCP server your config files define, language servers (`lsp`), formatters and session sharing for the run. If you copied `opencode.example.json` to `opencode.json`, its Playwright server does not start for web workers. This is a restriction on the tools the model is given, like Claude Code's, not an operating-system sandbox: a writing worker's `bash` is not confined to the folder.

OpenCode takes its project folder from `PWD`, so the web sets `PWD` to the worker's folder. Otherwise OpenCode would load the config of the folder the web server was started from.

The web refuses to start an OpenCode worker when it can see that OpenCode would load something that could override the agent, or that runs code outside its rules:

- OpenCode is older than 1.4.0 or is 2.0.0 or newer (not checked yet), or its version cannot be read.
- `OPENCODE_CONFIG_CONTENT` is already set. The web would replace it, and your inline config would be dropped without a word. Put that config in a file instead.
- `OPENCODE_AUTO_SHARE` is set (OpenCode 1.4.0 uploads every session to opencode.ai with it), or an experimental feature is turned on with `OPENCODE_EXPERIMENTAL` or an `OPENCODE_EXPERIMENTAL_*` variable. `OPENCODE_EXPERIMENTAL_EXA`, `OPENCODE_EXPERIMENTAL_OUTPUT_TOKEN_MAX` and `OPENCODE_EXPERIMENTAL_BASH_DEFAULT_TIMEOUT_MS` are allowed.
- An administrator has set managed config: `opencode.json` or `opencode.jsonc` in `/Library/Application Support/opencode`, `/etc/opencode` or `%ProgramData%\opencode`, or a macOS configuration profile for `ai.opencode.managed`. OpenCode applies it after the agent.
- OpenCode is logged in to a provider that serves remote config (`opencode auth login <url>`), or to an organization in `opencode console`. OpenCode fetches that config at startup, and the organization's config is applied after the agent.
- A config file lists `plugin` entries, or a config folder has `.js` or `.ts` files in `plugin`, `plugins`, `tool` or `tools`. The config folders are `~/.config/opencode`, every `.opencode` folder from the career-ops folder up to its git root, `~/.opencode` and `OPENCODE_CONFIG_DIR`. OpenCode runs that code in its own process at startup. `--pure` does not stop it: custom tools load with `--pure` on 1.4.0 and 1.19.6, and plugin files do on 1.19.6. The `commands` and `skills` folders that career-ops ships in `.opencode` are fine.
- A config file the web needs to read for these checks exists but cannot be read or parsed, a legacy TOML `~/.config/opencode/config` file exists, or the home folder OpenCode would use cannot be determined (`HOME` is empty).

When OpenCode cannot find the agent named by `--agent`, it prints `Falling back to default agent` and switches to its default agent. The fence names its own agent as `default_agent` too, so if OpenCode reads the fence's config but not its agent, there is no default to switch to and OpenCode refuses the prompt before any model request. If OpenCode ignored the variable altogether, it would run as `build`, which can do everything. As a backstop for that case, the web watches for the message and kills the worker, along with its process group on macOS and Linux. OpenCode prints it before its first model request, so the kill has a model round trip to win, but it is a race rather than a guarantee.

OpenCode itself, outside the worker's tools, still does what it does when you run it yourself. It keeps its sessions and logs in `~/.local/share/opencode`, writes a `.gitignore` into each config folder it can write, and installs its `@opencode-ai/plugin` package there from the npm registry.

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

## MiniMax Code (`mcode`)

[MiniMax Code](https://github.com/MiniMax-AI/minimax-code) needs no wrapper file or `.minimax/` folder: it loads `AGENTS.md` from the project root and discovers `.agents/skills/career-ops/SKILL.md`, which it also exposes as the `/career-ops` slash command.

```bash
cd career-ops
mcode                                                    # interactive
mcode exec --permission full "Run the career-ops tracker mode"
```

Headless `mcode exec` defaults to the `smart` permission policy, which cannot ask for approval, so `node` scripts such as `tracker.mjs` are refused. `--permission full` lets them run. `batch/batch-runner.sh` does not support `mcode`.
