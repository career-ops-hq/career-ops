# Token Optimization (Opt-In Local Caveman Compression + Headroom Proxy)

Running multi-offer `career-ops` evaluations, CV tailoring, and batch runs repeatedly consumes substantial input and output tokens. `career-ops` provides two **strictly local-first, opt-in** optimization layers with zero new dependencies:

1. **Caveman Compression (`lib/token-optimizer.mjs`)** — Deterministic, zero-API-call Markdown prompt compaction, headless tool-only section pruning, and optional terse narrative output discipline.
2. **Local Headroom Proxy (`token-proxy.mjs`)** — Opt-in routing through a user-run local Headroom proxy (`127.0.0.1:8787`) for JSON/context compaction and KV-cache prefix alignment.

Default behavior is unchanged (`CAREER_OPS_CAVEMAN=off`, direct provider endpoints). Nothing is sent to any third-party cloud gateway.

---

## Quick Start

Inspect installed tools and measure prompt token savings without modifying any files:

```bash
node token-proxy.mjs status
node token-proxy.mjs preview
```

Enable deterministic Caveman prompt and output compression for direct evaluators (`openai-eval.mjs`, `openai-tailor.mjs`, `gemini-eval.mjs`, `batch-evaluate-gemini.mjs`, `ollama-eval.mjs`, `openrouter-runner.mjs`):

```ini
# .env
CAREER_OPS_CAVEMAN=caveman   # off (default) | caveman | ultracave
```

Start a local Headroom optimization proxy daemon (`http://127.0.0.1:8787`):

```bash
node token-proxy.mjs start
# For OpenRouter-backed evaluations:
node token-proxy.mjs start --openrouter
```

Launch any AI coding CLI (`claude`, `codex`, `opencode`, `gemini`, `grok`, `kimi`, `copilot`) with both local Headroom proxy routing and Caveman mode:

```bash
node token-proxy.mjs wrap claude
# Ultra-terse mode:
node token-proxy.mjs wrap --ultra claude
```

Stop the managed daemon:

```bash
node token-proxy.mjs stop
```

---

## Safety Guarantees

- **Candidate data is never rewritten.** `cv.md`, `config/profile.yml`, `modes/_profile.md`, `modes/_custom.md`, and raw job descriptions are passed byte-for-byte intact.
- **Technical payloads survive verbatim.** `cavemanCompressMarkdown()` preserves YAML frontmatter, fenced code blocks, HTML comments, `---SCORE_SUMMARY---` envelopes, inline code, URLs, double-quoted literals, Markdown headings, table separators, and negation words (`not`, `never`, `no`, `only`).
- **Evaluation gates stay intact.** `pruneHeadlessOfertaSections()` removes only browser/shell/filesystem-only sections (`Liveness gate`, `Local public facts reuse`, `Blacklist gate`, `GitHub evidence freshness`, `Bounded Research Budget`, and post-evaluation CLI shell steps). It preserves the Integrity gate, Dealbreaker gate, Agency confirmation gate, Step 0, Blocks A–H, Verdict, Risk Summary, Score Evidence, and Machine Summary rules.
- **PrivacyGuard stays active.** Port `8787` is listed in `LOCAL_LLM_PORTS` in `lib/llm-outbound.mjs`, so outbound requests routed through a local Headroom proxy receive the same PII inspection as direct provider calls.
- **Explicit `--url` overrides win.** Passing `--url` to any evaluator bypasses proxy resolution and connects directly to the specified endpoint.
