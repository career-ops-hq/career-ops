# Setup Guide

## Prerequisites

- An AI coding CLI — [Claude Code](https://claude.ai/code), Codex, Qwen Code, OpenCode, Pi, Oh My Pi, GitHub Copilot CLI, Antigravity CLI, Grok Build CLI, or Hermes Agent (see [Supported CLIs](SUPPORTED_CLIS.md))
- [Node.js](https://nodejs.org) 22.19+ (23.4+ on the 23.x line) and `git`. 22.19 is the first release that undici, the scanner's HTTP client, supports; on 23.x, `node:sqlite`, used by the tracker index (see [tracker](SCRIPTS.md#tracker)), needs no flag only from 23.4. The installer stops when `git` is missing, but it does not check your Node version, and on an older Node `npm install` only warns (`EBADENGINE`). Check with `node --version` before installing; `node doctor.mjs` fails on a Node below the floor
- (Optional) Go 1.26+ (for the dashboard TUI)
- (Optional, recommended) Poppler's `pdfinfo`, `pdffonts` and `pdftotext`, so each generated PDF is checked before it is indexed. Without them, PDFs are published unverified (see [Checking generated PDFs](#checking-generated-pdfs))

## Quick Start

### Browser-only — Claude Code on the web

[Claude Code on the web](https://code.claude.com/docs/en/web-quickstart) can run
career-ops without a local checkout. It is currently a research preview for
eligible Claude plans. A web session clones a GitHub repository into an
isolated cloud VM; it does not have your machine's files or local configuration.

1. Put career-ops in a **private GitHub repository** that your account can
   access. You can use [GitHub Importer](https://docs.github.com/en/migrations/importing-source-code/using-github-importer/importing-a-repository-with-github-importer)
   with `https://github.com/career-ops-hq/career-ops.git` as the source. A normal
   fork of this public repository is public, so do not use one for personal
   career data.
2. Open [claude.ai/code](https://claude.ai/code), connect GitHub, and select the
   private repository and branch. The Default cloud environment is enough for
   the first run; Anthropic's quick start explains plan-specific onboarding.
3. Submit this first task:

   ```text
   Set up career-ops in this checkout. Run npm install, then start the first-run
   onboarding. Keep cv.md, data/, and reports/ out of Git.
   ```

career-ops still uses ordinary workspace files in the cloud checkout, not
browser storage:

| Path (from the repository root) | What it holds |
|---|---|
| `cv.md` | Your master CV |
| `data/` | Tracker and other private workflow state |
| `reports/` | Job evaluations and generated reports |

`cv.md`, runtime content under `data/`, and Markdown files directly under
`reports/` are intentionally git-ignored because they contain personal data.
That also means a normal web-session branch push does **not** persist them to
GitHub: a new cloud session starts from the repository again, without the
ignored files from the previous VM. Keep a personal workflow in one session
and move any output you need to secure storage before its environment expires
([backup patterns](BACKUP_STRATEGIES.md)). Never force-add these paths. For a durable workspace shared across many
sessions, use the local quick start below.

### In a cloud assistant — dots, Grok Bot, Muse

Assistants that come with their own computer in the cloud can install and run
career-ops from the chat. Your files then live on the provider's computer, not
on yours. Read [Running career-ops in a cloud assistant](CLOUD_ASSISTANTS.md)
before you install: it says where your data goes, and what was tested in each one.

### Recommended — one command

```bash
npx @santifer/career-ops init
```

`npx` ships with Node.js — it runs the installer once without installing anything globally. This clones the latest release into `./career-ops` and installs dependencies. Then move into the workspace and open your AI CLI:

```bash
cd career-ops
claude   # or codex / qwen / opencode / agy / grok
```

**On first launch, career-ops walks you through setup by chatting** — it asks for your CV, your details (name, target roles, salary), and sets up the job scanner with pre-configured companies. Nothing to edit by hand: just answer its questions. Then paste a job offer URL or description and it evaluates it, writes a report, generates a tailored PDF, and tracks it.

If you are using Codex, start the interactive session with `codex`. Slash commands are not guaranteed in Codex, so use the same mode names in a prompt if `/career-ops` is unavailable:

```text
Evaluate this JD with career-ops auto-pipeline: https://company.com/jobs/123
Run the career-ops scan mode.
Run the career-ops pipeline mode.
Run the career-ops pdf mode.
Run the career-ops email mode for the latest evaluated role. Draft only; never sends, submits, or clicks.
Run the career-ops tracker mode.
```

For one-shot workers in Codex, use `codex exec`. Its default sandbox is read-only, so a mode that writes files needs `--sandbox workspace-write`, and one that reads job boards also needs `-c sandbox_workspace_write.network_access=true`:

```bash
codex exec --sandbox workspace-write "Run career-ops tracker mode and summarize the current statuses."
```

[docs/CODEX.md](CODEX.md#one-shot-workers) has the command for each mode, and the modes that never run under `codex exec` because they render a CV PDF.

### Advanced — clone manually

<details>
<summary>Prefer to clone the repo yourself?</summary>

```bash
git clone https://github.com/career-ops-hq/career-ops.git
cd career-ops
npm install
```

Then open your AI CLI in the folder — the same first-run onboarding applies. Use this path if you want to track a specific branch, contribute, or audit the code before installing dependencies.

</details>

### Contributing for the first time

If you want to contribute to career-ops, start with a small, focused change. Bug fixes, documentation, translations, and new zero-auth scanner providers can go straight to a pull request; new features, modes, commands, or architecture changes should start with an issue first.

The basic workflow is:

1. Fork the repository and create a branch from `main`.
2. Make one focused change and keep personal data such as `cv.md`, `profile.yml`, applications, and reports out of the commit.
3. Run the relevant checks; for a broad validation, use `node test-all.mjs --quick`.
4. Commit and push your branch to your fork.
5. Open a pull request against `career-ops-hq/career-ops` and explain what changed and why.

See [CONTRIBUTING.md](../CONTRIBUTING.md) for the full contribution guidelines and examples of good first contributions.

### PDF rendering (one-time)

PDFs are rendered with a headless Chromium. Install it once per machine:

```bash
npx playwright install chromium
```

On NixOS, skip this step: the browsers it downloads can't run there. Use the flake dev shell instead, as described in [NIXOS.md](NIXOS.md).

On macOS releases where Playwright fails to install or launch bundled Chromium (e.g. macOS 12 Monterey), point Playwright to your system Google Chrome installation:

```bash
export PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
```

The same setting applies to every command that launches a browser (scan, liveness checks, `doctor` and the PDF step), and it can go in your shell or in the `.env` of your data root. To let career-ops find an installed browser instead of naming one, set `CAREER_OPS_BROWSER_AUTODETECT=true`: it uses the first browser it finds at its standard install location, in this order: Brave, Chrome, Edge, Chromium on macOS; Brave, Chrome, Chromium, Edge on Linux; Brave, Chrome, Edge on Windows (it does not look for Chromium there, so name it with `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`). Auto-detect is off by default, so a machine where the bundled Chromium works keeps using it, and `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` wins when both are set.

On a machine with several displays, set `CAREER_OPS_BROWSER_WINDOW_POSITION` to an `x,y` point on a display you are not using (in your shell or the data-root `.env`), so the windows that apply and liveness checks open land there instead of on your main screen. Coordinates are in points from the top-left corner of the main display, so a display to its left has a negative `x`: `CAREER_OPS_BROWSER_WINDOW_POSITION=-3840,-143`, for example. macOS moves a window placed where no display exists back onto the main display.

### Checking generated PDFs

When Poppler is installed, `generate-pdf.mjs` reads every PDF back before it records it in `data/pdf-index.tsv`: the file must parse, not be encrypted, embed its fonts with Unicode maps, and carry selectable text. A PDF that fails is not written and not indexed, and the previous PDF at that path stays. Install Poppler once:

```bash
brew install poppler                 # macOS
sudo apt install poppler-utils       # Debian / Ubuntu
sudo dnf install poppler-utils       # Fedora
winget install oschwartz10612.Poppler   # Windows (or: scoop install poppler)
```

On Windows, open a new terminal afterwards and check that `pdfinfo -v` runs. Xpdf's tools of the same names also work. The flake dev shell ([NIXOS.md](NIXOS.md)) already includes Poppler.

Without Poppler, PDFs still render and are published unverified: that is the default (`auto`). Each one is written and indexed with a warning that it was not verified, `data/pdf-index.tsv` does not record which PDFs were checked, and `doctor` reports the missing tools. `CAREER_OPS_PDF_VERIFY` changes that, in your shell or the data-root `.env`; set it to `require` if an unverified PDF should never be published:

| Value | Without Poppler | With Poppler |
|---|---|---|
| `auto` (default) | render, index, warn "not verified" | verify; a failure blocks the PDF |
| `require` | refuse every PDF | verify; a failure blocks the PDF |
| `off` | render and index without checking, with a warning | same: nothing is checked |

A file's byte structure (header, `%%EOF`, cross-reference pointer) is checked in every mode except `off`, Poppler or not.

If you point `CAREER_OPS_PDF_SOCKET` at a directory other accounts can open, the shared PDF browser looks for Poppler on its own PATH, not on yours. When it finds none, `auto` publishes the PDF unverified with a warning that says so, and `require` renders the PDF again in your own process, with your PATH. It also treats the `CAREER_OPS_PDF_VERIFY` it was started with (or the one in the data-root `.env`) as a minimum: a request can ask for a stricter check, not a looser one, and that also holds when `require` sends the PDF back to your own process. To have it use your PATH and your setting, make the directory private (`chmod 700`).

Pages career-ops does not control (job boards, ATS pages, application forms) open in your installed Google Chrome when no browser is configured, because Google patches it faster than Playwright ships Chromium builds, and always with Chromium's sandbox on where it can start. On Linux the sandbox needs either the setuid `chrome-sandbox` helper that Google's Chrome package installs, or unprivileged user namespaces, and it never runs as root; where neither is available, career-ops launches without it and `doctor` warns. If a launch fails with "No usable sandbox", set `CAREER_OPS_BROWSER_SANDBOX=off` in your shell or the data-root `.env` to launch without it, as Playwright does by default; `doctor` warns while it is set.

### Scanning through an outbound proxy

Node's ordinary `fetch()` may ignore `HTTP_PROXY`, `HTTPS_PROXY` and `NO_PROXY` in a proxy-only sandbox. Provider requests can use those variables with `CAREER_OPS_TRUST_PROXY_EGRESS=1 node scan.mjs`. This uses a request-scoped proxy dispatcher; unrelated requests are unaffected, and `NO_PROXY` destinations still use the local private-address guard.

Set this flag **only when the configured proxy itself blocks connections to private, loopback and metadata addresses**. When a proxy resolves the destination remotely, career-ops cannot verify that final address locally; the proxy must enforce that part of the SSRF boundary. Without this explicit trust setting, provider requests keep their normal direct transport and a DNS failure names the proxy setup needed. Proxy URLs containing credentials must use HTTPS, except a loopback proxy (`localhost`, `127.*` or `::1`), where the credentials never leave the machine; credential-free HTTP proxies remain supported. Existing installations keep direct transport after a system update; proxy environment variables alone do not enable it. Before enabling the flag, run `npm install` in the career-ops directory to install the added `undici` dependency. It is loaded only for an opted-in request with a configured proxy, so direct scanning continues to work even before that dependency is installed.

The browser that the scanners, liveness checks and the dashboard's apply session start is different: all of its traffic goes through a local egress filter that refuses private, loopback and cloud-metadata addresses on every connection, redirects and DNS answers included. When `HTTPS_PROXY`, `HTTP_PROXY` or `ALL_PROXY` is set, the filter opens the browser's connections through that proxy, with or without `CAREER_OPS_TRUST_PROXY_EGRESS`, as Chromium does with those variables on Linux. A literal private address is still refused. A name is still checked when it resolves locally; a name that only the proxy can resolve is left to it. `NO_PROXY` destinations connect directly and are fully checked. The filter only chains through `http://` and `https://` proxies, not SOCKS, and the same credentials rule applies.

## Available Commands

| Action | How |
|--------|-----|
| Evaluate an offer | Paste a URL or JD text |
| Search for offers | `/career-ops scan` or ask the agent to run `scan` |
| Process pending URLs | `/career-ops pipeline` or ask the agent to run `pipeline` |
| Generate a PDF | `/career-ops pdf` or ask the agent to run `pdf` |
| Draft application email | `/career-ops email` or ask the agent to run `email`; draft-only, never sends, submits, or clicks |
| Batch evaluate | `/career-ops batch` or ask the agent to run `batch` |
| Check tracker status | `/career-ops tracker` or ask the agent to run `tracker` |
| Fill application form | `/career-ops apply` or ask the agent to run `apply` |

## Verify Setup

```bash
node cv-sync-check.mjs      # Check configuration
node verify-pipeline.mjs     # Check pipeline integrity
```

## Build Dashboard (Optional)

```bash
npm run serve:dashboard     # Opens TUI pipeline viewer
npm run build:dashboard     # Optional: build the standalone binary
```
