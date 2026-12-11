// kit-cv-payload.mjs reads an application kit's tailored CV (Markdown in
// cv.md's shape) into the build-cv-html.mjs payload (#8918). It copies text
// as written and returns null for Markdown it cannot read.
//
// Run:  node --test tests/lib/kit-cv-payload.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { kitMarkdownToPayload } from "../../src/lib/kit-cv-payload.mjs";
import * as cvMarkdown from "../../../lib/cv-markdown.mjs";

// The shape of examples/cv-example.md: `### Company -- Location`, then the
// role in bold and the dates on their own lines.
const EXAMPLE_SHAPE = `# CV -- Jane Doe

**Location:** Example City, EX
**Email:** jane@example.com
**LinkedIn:** linkedin.com/in/janedoe
**GitHub:** github.com/janedoe

## Professional Summary

Analyst with six years shipping weekly reports.
Second line of the same paragraph.

## Work Experience

### Globex -- Remote

**Senior Analyst**
2020 - 2024

- Shipped the **weekly** report to [the board](https://example.com/board)
- Cut report time
  from two days to four hours

### Initech -- Example City, EX

**Analyst**
2016 - 2019

- Filed the numbers

## Projects

- **Report Kit** (Open Source) -- A small reporting library

## Education

- MS Statistics, Example University (2016)

## Skills

- **Languages:** Python, SQL
- **Tools:** dbt, Airflow
`;

// The other shape cv.md uses: one `###` line with role, company, location
// and dates separated by pipes, and project entries with their own headings.
const PIPE_SHAPE = `# Jane Doe, PhD

Example City, EX | +1 555 010 0100 | jane@example.com | [LinkedIn](https://linkedin.com/in/janedoe) | [GitHub](https://github.com/janedoe)

<!-- A note to the author, over
     two lines, that is not CV text. -->

## Summary

Data scientist who ships models.

## Selected Skills

- **Machine Learning:** XGBoost, PyTorch

## Work Experience

### Data Scientist | Globex | Remote, USA | Aug 2023 - Present

- Built the forecasting model

## Entrepreneurial Experience

### Founder, Example App | Example City, EX | 2025 - 2026 | [example.app](https://example.app)

- Built the app
- Ran the beta

## Education

PhD, Statistics | Graduate Certificate in Data Analytics | Example University, Example City, EX
`;

test("reads the examples/cv-example.md shape into the payload, text unchanged", () => {
  const p = kitMarkdownToPayload(EXAMPLE_SHAPE, cvMarkdown);
  assert.ok(p);
  assert.equal(p.candidate.name, "Jane Doe");
  assert.equal(p.candidate.email, "jane@example.com");
  assert.equal(p.candidate.location, "Example City, EX");
  assert.deepEqual(p.candidate.linkedin, { url: "https://linkedin.com/in/janedoe", display: "linkedin.com/in/janedoe" });
  assert.equal(p.candidate.github.url, "https://github.com/janedoe");
  assert.equal(p.summary, "Analyst with six years shipping weekly reports. Second line of the same paragraph.");
  assert.deepEqual(p.experience, [
    {
      company: "Globex",
      role: "Senior Analyst",
      location: "Remote",
      dates: "2020 - 2024",
      bullets: ["Shipped the **weekly** report to the board", "Cut report time from two days to four hours"],
    },
    { company: "Initech", role: "Analyst", location: "Example City, EX", dates: "2016 - 2019", bullets: ["Filed the numbers"] },
  ]);
  assert.deepEqual(p.projects, [{ name: "Report Kit", badge: "Open Source", description: "A small reporting library" }]);
  assert.deepEqual(p.education, [{ title: "MS Statistics", org: "Example University", year: "2016" }]);
  assert.deepEqual(p.skills, [
    { category: "Languages", items: "Python, SQL" },
    { category: "Tools", items: "dbt, Airflow" },
  ]);
  // Section titles are the CV's own headings, so a translated CV keeps them.
  assert.deepEqual(p.sections, {
    experience: "Work Experience",
    summary: "Professional Summary",
    projects: "Projects",
    education: "Education",
    skills: "Skills",
  });
});

test("reads the `### Role | Company | Location | Dates` shape and drops HTML comments", () => {
  const p = kitMarkdownToPayload(PIPE_SHAPE, cvMarkdown);
  assert.ok(p);
  assert.equal(p.candidate.name, "Jane Doe, PhD");
  assert.equal(p.candidate.location, "Example City, EX");
  assert.equal(p.candidate.phone, "+1 555 010 0100");
  assert.equal(p.candidate.email, "jane@example.com");
  assert.deepEqual(p.candidate.linkedin, { url: "https://linkedin.com/in/janedoe", display: "LinkedIn" });
  assert.deepEqual(p.experience, [
    { company: "Globex", role: "Data Scientist", location: "Remote, USA", dates: "Aug 2023 - Present", bullets: ["Built the forecasting model"] },
  ]);
  assert.deepEqual(p.projects, [
    { name: "Founder, Example App (2025 - 2026)", url: "https://example.app", bullets: ["Built the app", "Ran the beta"] },
  ]);
  assert.equal(p.sections.projects, "Entrepreneurial Experience");
  assert.deepEqual(p.education, [
    { title: "PhD, Statistics", org: "Example University", location: "Example City, EX" },
    { title: "Graduate Certificate in Data Analytics", org: "Example University", location: "Example City, EX" },
  ]);
  assert.deepEqual(p.skills, [{ category: "Machine Learning", items: "XGBoost, PyTorch" }]);
  assert.ok(!JSON.stringify(p).includes("note to the author"));
});

test("returns null for Markdown it cannot read, rather than guessing", () => {
  // No `# Name`.
  assert.equal(kitMarkdownToPayload(EXAMPLE_SHAPE.replace("# CV -- Jane Doe\n", ""), cvMarkdown), null);
  // No Experience section.
  assert.equal(kitMarkdownToPayload("# Jane Doe\n\n## Summary\n\nAnalyst.\n", cvMarkdown), null);
  // An Experience section with no `###` entries.
  assert.equal(kitMarkdownToPayload("# Jane Doe\n\n## Experience\n\n- Did things\n", cvMarkdown), null);
  // An entry with a company but no role.
  assert.equal(kitMarkdownToPayload("# Jane Doe\n\n## Experience\n\n### Globex -- Remote\n\n2020 - 2024\n\n- Did things\n", cvMarkdown), null);
  // Not Markdown at all.
  assert.equal(kitMarkdownToPayload("", cvMarkdown), null);
  assert.equal(kitMarkdownToPayload(undefined, cvMarkdown), null);
});
