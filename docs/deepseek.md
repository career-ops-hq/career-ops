# Running career-ops with DeepSeek Harness (`dsh`)

This guide covers using `career-ops` with [DeepSeek Harness (`dsh`)](https://github.com/deepseek-ai/deepseek-harness) ([documentation](https://deepseek-harness.github.io/deepseek-harness/)).

`dsh` needs no wrapper file or `.deepseek/` folder: it loads `AGENTS.md` from the project root via `@deepseek-ai/dsh-agent-instructions` and discovers `.agents/skills/career-ops/SKILL.md` natively via `@deepseek-ai/dsh-skill-filesystem`.

## What you need

- Node.js installed
- A [DeepSeek API key](https://platform.deepseek.com/)
- This repository cloned locally (`npm install` completed)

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
| `"evaluate this posting: <link>"` | Full A–H evaluation against `cv.md`, written to `reports/`, plus a row in `data/applications.md` |
| `"run career-ops scan mode"` | Runs the zero-token portal scanner (needs `portals.yml` to exist) |
| `"run career-ops pdf mode for the latest evaluated role"` | Tailors a CV and generates a PDF in `output/` |
| `"run career-ops tracker mode"` | Summarizes current application statuses |

## Headless one-shot runs

For a single non-interactive session that prints the final answer and exits:

```bash
cd career-ops
npx @deepseek-ai/dsh --profile headless "Run the career-ops tracker mode and summarize current statuses."
```

## Notes

- **Approvals:** In the Web UI, `dsh` asks before operations that require approval under the active permission policy.
- **Batch runner:** `batch/batch-runner.sh` does not support `dsh`.
