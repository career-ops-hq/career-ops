# Token Optimization (Opt-In Local Caveman Compression)

Running multi-offer `career-ops` evaluations, CV tailoring, and batch runs repeatedly consumes substantial input and output tokens. `career-ops` provides an **opt-in, strictly local, zero-API-call** prompt and output compression layer (`lib/token-optimizer.mjs`) with zero new dependencies:

1. **Caveman Markdown Compression** — Deterministic compaction for system instructions (`modes/_shared.md`, `modes/oferta.md`, `modes/_writing.md`, `modes/pdf.md`) that strips ceremonial prose, filler adverbs, verbose phrasing, and heavy divider banners.
2. **Headless Tool-Only Section Pruning** — Strips browser/shell/filesystem-only sections from `modes/oferta.md` for headless tool-less evaluators while keeping all safety gates and report rules intact.
3. **Caveman Output Discipline** — Optional compact prompt directive (`caveman` or `ultracave`) that trims completion prose filler while preserving required headings, YAML, `SCORE_SUMMARY`, metrics, and verbatim quotes.

Default behavior is unchanged (`CAREER_OPS_CAVEMAN=off`). All processing happens locally inside Node — no request routing or third-party proxy is involved.

---

## Quick Start

Enable deterministic Caveman prompt and output compression for direct evaluators (`openai-eval.mjs`, `gemini-eval.mjs`, `batch-evaluate-gemini.mjs`, `ollama-eval.mjs`, `openrouter-runner.mjs`). Tailoring (`openai-tailor.mjs`) applies input instruction compression only and does not add the evaluation output rule, preserving its raw HTML output requirement:

```ini
# .env
# off (default) | caveman | ultracave
CAREER_OPS_CAVEMAN=caveman
```

To use the more aggressive telegraphic narrative mode:

```ini
# .env
CAREER_OPS_CAVEMAN=ultracave
```

When `CAREER_OPS_CAVEMAN` is unset, it falls back to `CAVEMAN_DEFAULT_MODE`. An empty, `0`, `false`, `off`, `none`, `disabled`, `no`, `manual`, or unrecognized value turns compression off.

Passing `--no-compress` to `openai-eval.mjs` or `gemini-eval.mjs` skips Caveman compression and pruning for that run even if `CAREER_OPS_CAVEMAN` is set.

---

## Safety Guarantees

- **Candidate data is never rewritten by Caveman.** `cv.md`, `config/profile.yml`, `modes/_profile.md`, `modes/_custom.md`, and raw job descriptions are never passed through `cavemanCompressMarkdown()`. (Existing runner transforms still apply as usual: e.g. `openai-tailor.mjs`'s `readFile` trims leading/trailing whitespace, and `redactIfEnabled` may redact `cv.md`/`config/profile.yml` when privacy redaction is enabled.)
- **Technical payloads survive verbatim.** `cavemanCompressMarkdown()` preserves YAML frontmatter, fenced code blocks (column-0 and indented, LF and CRLF line endings, matching delimiter family and minimum length), HTML comments, `---SCORE_SUMMARY---` envelopes, inline code, URLs, double-quoted literals, Markdown headings, table separators, and negation words (`not`, `never`, `no`, `only`).
- **Evaluation gates stay intact.** `pruneHeadlessOfertaSections()` removes only browser/shell/filesystem-only sections (`Local public facts reuse`, `GitHub evidence freshness`, `Bounded Research Budget`, the browser/CLI steps of `Liveness gate`, and post-evaluation CLI shell steps). It preserves the Integrity gate, Dealbreaker gate, Blacklist gate, Agency confirmation gate, the `---DEAD_POSTING---` closure handoff, market-layer content after `MARKET_CONTEXT_MARK`, Step 0, Blocks A–H, Verdict, Risk Summary, Score Evidence, and Machine Summary rules.
- **Proactive pruning uses an explicit allowlist.** `pruneGenerationSections` in `lib/context-budget.mjs` only drops known generation-only sections (`Voice DNA`, `Writing Style Calibration`, `Writing Style`, `Professional Writing & ATS Compatibility`) outside matched fenced blocks, preserving unknown regional/custom sections such as `Indian market rules (IMPORTANT)`.
