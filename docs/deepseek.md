# Running career-ops with DeepSeek Harness (`dsh`)

This guide covers using `career-ops` with [DeepSeek Harness (`dsh`)](https://github.com/deepseek-ai/deepseek-harness) ([documentation](https://deepseek-harness.github.io/deepseek-harness/)).

`dsh` needs no wrapper file or `.deepseek/` folder: it loads `AGENTS.md` from the project root via `@deepseek-ai/dsh-agent-instructions` and discovers `.agents/skills/career-ops/SKILL.md` natively via `@deepseek-ai/dsh-skill-filesystem`.

## What you need

- Node.js installed
- A [DeepSeek API key](https://platform.deepseek.com/)
- This repository cloned locally (`npm install` completed)
- Browser tools (Playwright, per `modes/scan.md`) if you run the agent scan workflow — not documented in the `dsh` docs; `npm run scan` works without them

## Step 1 — Start `dsh` in the repository root

```bash
cd career-ops
npx @deepseek-ai/dsh web
```

This starts the Web UI at `http://127.0.0.1:3080` by default and opens it in your browser (pass `--no-open` to skip opening the browser).

## Step 2 — Configure a model and select the workspace

1. Open **Settings → Models**, enter your DeepSeek API key, and save it.
2. Click **Choose workspace**, add the `career-ops` directory where you started `dsh`, and select it.

## Step 3 — Ask for what you want

Once the workspace is selected, ask in plain language — `dsh` discovers the `career-ops` skill from `.agents/skills` (`.agents/skills/career-ops/SKILL.md`):

| You say | What happens |
| --- | --- |
| `"evaluate this posting: <link>"` | A–G evaluation (plus Block H draft application answers when score >= 4.5) against `cv.md`, written to `reports/`, plus a row in `data/applications.md` |
| `"run career-ops scan mode"` | Runs the agent scan workflow using local parsers, ATS APIs, Playwright, and WebSearch against `portals.yml` (use `npm run scan` for the zero-token scanner) |
| `"run career-ops pdf mode for the latest evaluated role"` | Tailors a CV and generates a PDF in `output/` |
| `"run career-ops tracker mode"` | Summarizes current application statuses |

## Headless one-shot runs

The `headless` profile ignores keys saved in the Web UI and reads `DEEPSEEK_API_KEY` from the launch environment (falling back to `.env` in the working directory or `$DSH_HOME/.env`):

```bash
cd career-ops
export DEEPSEEK_API_KEY="your-key"
npx @deepseek-ai/dsh --profile headless "Run the career-ops tracker mode and summarize current statuses."
```

## Notes

- **Approvals:** In the Web UI, `dsh` asks before operations that require approval under the active permission policy.
- **Batch runner:** `batch/batch-runner.sh` does not support `dsh`.
