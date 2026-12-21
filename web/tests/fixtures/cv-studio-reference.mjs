// Disposable data root for the CV Studio reference panel browser test (#7409).
// Every name in it is fictional. Prints the root path and nothing else.
//
//   021  archived JD in the report (long, with HTML-shaped text that must stay text); a two-page CV
//   022  evaluation only; the JD is a jds/ text capture
//   023  evaluation only; no JD anywhere
//   024  a tailored CV with no bullets: the unsupported-layout screen
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-cv-studio-reference-"));
for (const dir of ["reports", "output", "jds"]) fs.mkdirSync(path.join(root, dir));
fs.writeFileSync(path.join(root, "cv.md"), "# Fictional browser fixture\n\nNot a real candidate.\n");

const cv = (company, bullets) => `<html><body><div class="page">
  <div class="header"><h1>Not a real candidate</h1></div>
  <div class="section">
    <div class="section-title">Work Experience</div>
    <div class="job">
      <div class="job-header"><span class="job-company">${company}</span><span class="job-period">2024-2026</span></div>
      <ul>${bullets.map((b) => `<li>${b}</li>`).join("")}</ul>
    </div>
  </div>
</div></body></html>
`;

const responsibilities = Array.from({ length: 60 }, (_, i) => `- Fictional responsibility ${i + 1}: keep the placeholder queue moving for the review board.`).join("\n");
const evaluation = (company, extra = "") => `# Evaluation: ${company} -- Coordinator

**Date:** 2026-10-28
**URL:** https://jobs.example.com/${company.toLowerCase().replace(/\s+/g, "-")}
**Score:** 4.2/5
**Legitimacy:** High Confidence

## A) Role Summary

A fictional coordinator role used only by the browser test. Source: [fixture notes](https://example.com/fixture-notes).

## B) CV Match

| Requirement | Evidence | Fit |
| --- | --- | --- |
| Review cadence | Kept the Tuesday review | Strong |

${Array.from({ length: 30 }, (_, i) => `Evaluation paragraph ${i + 1} explains a fictional strength of the candidate in plain words.`).join("\n\n")}
${extra}
## Machine Summary

\`\`\`yaml
score: 4.2
\`\`\`
`;

fs.writeFileSync(
  path.join(root, "reports", "021-fixture-delta-2026-10-28.md"),
  evaluation(
    "Fixture Delta",
    `
## Job Description (archived verbatim)

Fixture Delta is hiring a coordinator for a fictional review board.
<script>window.__jdInjected = true</script><img src=x onerror="window.__jdInjected = true">

What you will do
${responsibilities}

Requirements
- Fictional requirement: run the Tuesday review without help.
- Fictional requirement: ${"keepthequeuemovingwithoutbreakinglines".repeat(8)}
`,
  ),
);
// Long enough for a second preview page, so hiding the section changes the estimate.
const deltaBullets = ["Kept the Tuesday review.", ...Array.from({ length: 70 }, (_, i) => `Fictional bullet ${i + 1} kept the placeholder queue moving for the review board.`)];
fs.writeFileSync(path.join(root, "output", "cv-fixture-delta-2026-10-28.html"), cv("Fixture Delta", deltaBullets));

fs.writeFileSync(path.join(root, "reports", "022-fixture-echo-2026-10-28.md"), evaluation("Fixture Echo"));
fs.writeFileSync(path.join(root, "output", "cv-fixture-echo-2026-10-28.html"), cv("Fixture Echo", ["Kept the Tuesday review."]));
fs.writeFileSync(path.join(root, "jds", "022-fixture-echo-coordinator.md"), "Fixture Echo coordinator posting, captured as text.\n\nRequirements\n- Fictional requirement from the capture.\n");

fs.writeFileSync(path.join(root, "reports", "023-fixture-foxtrot-2026-10-28.md"), evaluation("Fixture Foxtrot"));
fs.writeFileSync(path.join(root, "output", "cv-fixture-foxtrot-2026-10-28.html"), cv("Fixture Foxtrot", ["Kept the Tuesday review."]));

fs.writeFileSync(path.join(root, "reports", "024-fixture-golf-2026-10-28.md"), evaluation("Fixture Golf"));
fs.writeFileSync(path.join(root, "output", "cv-fixture-golf-2026-10-28.html"), "<html><body><div class=\"page\"><p>A free-form CV with no bullet list.</p></div></body></html>\n");

console.log(root);
