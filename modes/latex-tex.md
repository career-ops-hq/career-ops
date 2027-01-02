# Mode: latex-tex — Tailor a user-owned LaTeX CV in place

Opt-in mode for candidates who already maintain a hand-tuned `.tex` CV. **Does not change the global source of truth** — `cv.md` remains the default for evaluations, apply mode, and auto-pipeline. Invoke explicitly via `/career-ops latex-tex`.

## When to use

- User has `resume.tex` (or `config/profile.yml → latex.source`) in a supported layout
- User wants JD-tailored bullets/skills while keeping their preamble, macros, colors, and spacing

## Supported layouts (v1)

| Family | Detection | Editable prose |
|--------|-----------|----------------|
| `resumeSubheading` | `\resumeSubheading` + `\resumeItem`/`\resumeItemWithoutTitle`/`\resumeSubItem` | `\resumeItem{...}` and `\resumeItemWithoutTitle{}{...}` bullets; `\textbf{Category}{: items}` and `\resumeSubItem{Category}{items}` skill values |
| `tabularx-itemize` | `tabularx` + `itemize`, no resume macros | `\item` body text in the document body |

Extraction only reads the document body (preamble macro definitions are skipped) and ignores commented-out macro calls — old bullets kept as `%` comments never become editable slots.

Any other layout → show the script error and offer two choices: the [layout fallback](#layout-fallback-unsupported-layouts) below, which keeps their design, or `/career-ops latex` (cv.md → career-ops template).

## Source file resolution

1. `config/profile.yml → latex.source` if set
2. Else `resume.tex` in project root
3. Else `cv.tex` in project root

If none exist, stop and ask the user to add their `.tex` file or set `latex.source`.

```yaml
# config/profile.yml (optional, user layer)
latex:
  source: resume.tex
```

## Pipeline

**Locked Sections:** If `cv.locked_sections` is defined in `profile.yml`, NEVER remove, shorten, or paraphrase those sections during CV generation or tailoring. They must appear verbatim. (Note: Programmatic validation of locked sections is enforced in the HTML/PDF pipeline; it is not yet covered in the LaTeX pipeline.)

1. Resolve source `.tex` path (see above)
2. Run: `node extract-latex-content.mjs <source.tex> --out /tmp/cv-slots-{company}.json`
3. If `supported: false` → show `error` + `hint`; do not proceed
4. Read JD (from context, report, or ask user)
5. Tailor **only** the `slots[].text` values for JD fit (same ethics as `modes/latex.md` / `pdf`):
   - Extract 15–20 JD keywords
   - Reorder bullets by relevance (reorder patch list order if needed; patch ids stay stable)
   - Inject keywords into existing achievements — **NEVER invent skills**
   - If `cv.md` exists, cross-check claims against it; omit anything not backed by in-scope sources
6. Write patches file:

```json
{
  "slots": [ "... copy from extract manifest ..." ],
  "patches": [
    { "id": "bullet-0", "text": "Tailored plain-text bullet (no LaTeX escaping — the script escapes)" }
  ]
}
```

7. Run: `node patch-latex-content.mjs <source.tex> /tmp/cv-patches-{company}.json output/cv-{candidate}-{company}-{YYYY-MM-DD}.tex`
8. Run: `node generate-latex.mjs output/cv-{candidate}-{company}-{YYYY-MM-DD}.tex output/cv-{candidate}-{company}-{YYYY-MM-DD}.pdf --compile-only --source <source.tex>`
   - This runs the CV fact gate on the patched `.tex` before compiling, when `cv.md` exists. `--source <source.tex>` counts the user's own hand-tuned `.tex` as evidence alongside `cv.md` and `article-digest.md`, since it is user-authored. A blocked document is not compiled; the JSON report carries `factCheck.verdict: "block"` and the unsupported claims. Fix the patch text and re-run steps 7–8. Never pass `--skip-fact-check` unless the user explicitly asks for it.
9. Report: family, slot count, patched count, `.tex` path, `.pdf` path (or compile error)

## Layout fallback (unsupported layouts)

Opt-in, only when step 3 reports `supported: false` and the user chooses to keep their own layout (AltaCV, moderncv, Awesome-CV, a custom class). There are no slots, so the agent edits a copy directly:

1. Read the JD as in step 4 (from context, the report, or ask the user).
2. Copy the source byte for byte with a shell command (do not retype it): `cp <source.tex> output/cv-{candidate}-{company}-{YYYY-MM-DD}.tex`. If that file already exists (a same-day rerun), ask before replacing it: a refused run would leave the earlier PDF without its `.tex`.
3. Tailor with targeted edits to that copy, same ethics as step 5. Change only text after `\begin{document}`: reword the text inside existing bullets, duplicate an existing bullet line to add one, delete lines to remove one. Reuse the source's own macros; add no packages, colors, font sizes or spacing. Escape what you write (`\%`, `\&`, `\#`, `\_`, `\$`).
4. Run: `node generate-latex.mjs output/cv-{candidate}-{company}-{YYYY-MM-DD}.tex output/cv-{candidate}-{company}-{YYYY-MM-DD}.pdf --compile-only --layout-base <source.tex>`
   - `--layout-base` blocks before compiling when the preamble differs from the source or an unescaped `%` follows a number (LaTeX drops the rest of that line). It warns on a `%` stuck to a word (`half% of`), commands or environments the source body never uses, stray `& # _` and added or removed sections; fix those too. It refuses a layout that step 3 supports.
   - The engine also searches the source's folder, so a `.cls`, `.sty`, `\input` file or image next to the source is found as it is when the user builds their own file. Nothing is written there; the PDF goes to `output/`.
   - The CV fact gate then runs on the edited file, with the source counted as evidence, exactly as in step 8. Same rules: fix and re-run, never `--skip-fact-check` unless the user asks.
5. Report as step 9, with family `fallback` and the warnings that remain.

**Requires:** `tectonic` or `pdflatex` (same as `latex` mode). If step 8's report carries `installHint`, follow the "No engine installed?" step in `modes/latex.md` — ask first, then `node install-latex-engine.mjs` and retry.

## Ethical rules (mandatory)

Same as `modes/latex.md` and `modes/pdf.md`:

- Keywords get **reformulated, never fabricated**
- Never add tools, skills, or metrics the candidate does not already have in the source `.tex` or `cv.md`
- Preserve inline LaTeX markup inside bullets when possible; when rewriting, output **plain text** in patch JSON (the patch script escapes special characters)
- Do **not** rewrite preamble, macro definitions, section titles, dates, company names, or job titles unless the user explicitly asks

## What this mode does NOT do

- Does not replace `cv.md` as the system source of truth
- Does not parse arbitrary LaTeX templates
- Does not auto-run during auto-pipeline or evaluation
- Does not submit applications

## Relationship to `latex` mode

| Mode | Input | Output |
|------|-------|--------|
| `latex` | `cv.md` | career-ops `templates/cv-template.tex` → `.tex` + PDF |
| `latex-tex` | user's `resume.tex` | same template shape, tailored prose only → `.tex` + PDF |
