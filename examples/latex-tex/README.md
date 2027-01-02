# LaTeX-in examples (latex-tex mode)

Fictional `.tex` fixtures for `extract-latex-content.mjs` / `patch-latex-content.mjs` tests.
Do not use real names, emails, or employers from your own CV here.

| File | Family |
|------|--------|
| `resume-subheading.tex` | `resumeSubheading` — `\resumeItem` bullets + `\textbf{Category}{: items}` skills |
| `resume-subheading-withouttitle.tex` | `resumeSubheading` — `\resumeItemWithoutTitle{}{…}` bullets + `\resumeSubItem{Category}{items}` skills; regression guards for preamble macro definitions and commented-out calls |
| `tabularx-itemize.tex` | `tabularx-itemize` — `tabularx` header rows + `itemize` bullets |
| `custom-layout.tex` | none (unsupported) — custom `\cventry` macros; fixture for the `generate-latex.mjs --layout-base` fallback check |

```bash
node extract-latex-content.mjs examples/latex-tex/resume-subheading.tex
```
