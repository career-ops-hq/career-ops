// kit-cv-payload.mjs reads an application kit's tailored CV (Markdown in
// cv.md's shape) into the build-cv-html.mjs payload (#8918). It copies text
// as written, and refuses (with the reason) Markdown it cannot read whole.
//
// Run:  node --test tests/lib/kit-cv-payload.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { kitMarkdownToPayload } from "../../src/lib/kit-cv-payload.mjs";
import * as cvMarkdown from "../../../lib/cv-markdown.mjs";
import { aliasSectionKey } from "../../../lib/cv-section-aliases.mjs";

const read = (md) => kitMarkdownToPayload(md, cvMarkdown, aliasSectionKey);
function payloadOf(md) {
  const r = read(md);
  assert.equal(r.ok, true, r.reason);
  return r.payload;
}
function reasonOf(md) {
  const r = read(md);
  assert.equal(r.ok, false, "expected the read to fail");
  return r.reason;
}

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
  const p = payloadOf(EXAMPLE_SHAPE);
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
  const p = payloadOf(PIPE_SHAPE);
  assert.equal(p.candidate.name, "Jane Doe, PhD");
  assert.equal(p.candidate.location, "Example City, EX");
  assert.equal(p.candidate.phone, "+1 555 010 0100");
  assert.equal(p.candidate.email, "jane@example.com");
  assert.deepEqual(p.candidate.linkedin, { url: "https://linkedin.com/in/janedoe", display: "LinkedIn" });
  assert.deepEqual(p.experience, [
    { company: "Globex", role: "Data Scientist", location: "Remote, USA", dates: "Aug 2023 - Present", bullets: ["Built the forecasting model"] },
  ]);
  assert.deepEqual(p.projects, [
    { name: "Founder, Example App (Example City, EX, 2025 - 2026)", url: "https://example.app", bullets: ["Built the app", "Ran the beta"] },
  ]);
  assert.equal(p.sections.projects, "Entrepreneurial Experience");
  assert.deepEqual(p.education, [
    { title: "PhD, Statistics", org: "Example University", location: "Example City, EX" },
    { title: "Graduate Certificate in Data Analytics", org: "Example University", location: "Example City, EX" },
  ]);
  assert.deepEqual(p.skills, [{ category: "Machine Learning", items: "XGBoost, PyTorch" }]);
  assert.ok(!JSON.stringify(p).includes("note to the author"));
});

test("reads translated section titles through the core's aliases", () => {
  const p = payloadOf(`# Juana Pérez

## Resumen profesional

Analista de datos.

## Experiencia laboral

### Globex -- Remoto

**Analista**
2020 - 2024

- Publicó el informe semanal

## Educación

- MS Estadística, Universidad Ejemplo (2016)

## Habilidades

- **Lenguajes:** Python, SQL
`);
  assert.equal(p.summary, "Analista de datos.");
  assert.deepEqual(p.education, [{ title: "MS Estadística", org: "Universidad Ejemplo", year: "2016" }]);
  assert.deepEqual(p.skills, [{ category: "Lenguajes", items: "Python, SQL" }]);
  assert.deepEqual(p.sections, { experience: "Experiencia laboral", summary: "Resumen profesional", education: "Educación", skills: "Habilidades" });
});

test("keeps content in the other layouts a CV uses instead of dropping it", () => {
  const p = payloadOf(`# Jane Doe

## Summary

- Analyst who ships reports

## Experience

### Globex -- Remote

**Analyst**
2020 - 2024

- Shipped the weekly report

## Projects

### Report Kit

A small reporting library.

- Used by three teams

## Education

### MS Statistics

Example University, Example City
2016

## Certifications

- Example Cloud Practitioner | Example Cloud | 2023
`);
  assert.equal(p.summary, "Analyst who ships reports");
  // The builder renders a project's description OR its bullets, so the
  // paragraph goes in as the first bullet.
  assert.deepEqual(p.projects, [{ name: "Report Kit", bullets: ["A small reporting library.", "Used by three teams"] }]);
  assert.deepEqual(p.education, [{ title: "MS Statistics", org: "Example University", location: "Example City", year: "2016" }]);
  assert.deepEqual(p.certifications, [{ title: "Example Cloud Practitioner", org: "Example Cloud", year: "2023" }]);
});

test("refuses Markdown it cannot read whole, and says why", () => {
  assert.match(reasonOf(EXAMPLE_SHAPE.replace("# CV -- Jane Doe\n", "")), /no `# Name` heading/);
  assert.match(reasonOf("# Jane Doe\n\n## Summary\n\nAnalyst.\n"), /no Experience section/);
  assert.match(reasonOf("# Jane Doe\n\n## Experience\n\n- Did things\n"), /text before its first `###` entry/);
  assert.match(reasonOf("# Jane Doe\n\n## Experience\n\n"), /no `###` entries/);
  assert.match(reasonOf("# Jane Doe\n\n## Experience\n\n### Globex -- Remote\n\n2020 - 2024\n\n- Did things\n"), /no company or no role/);
  // A section the template has no place for is refused, not silently dropped.
  assert.match(
    reasonOf(EXAMPLE_SHAPE.replace("## Skills", "## Volunteering\n\n- Ran the food bank\n\n## Skills")),
    /"Volunteering" has no place in the CV template/,
  );
  // An empty one is fine.
  assert.equal(read(EXAMPLE_SHAPE.replace("## Skills", "## Volunteering\n\n## Skills")).ok, true);
  assert.equal(read("").ok, false);
  assert.equal(read(undefined).ok, false);
});

const BASE = `# Jane Doe

## Experience

### Globex -- Remote

**Analyst**
2020 - 2024

- Shipped the weekly report
`;

test("keeps an Education date range whole", () => {
  const p = payloadOf(`${BASE}
## Education

### PhD, Statistics

Example University
2023 - Present
`);
  assert.deepEqual(p.education, [{ title: "PhD, Statistics", org: "Example University", year: "2023 - Present" }]);
  assert.equal(payloadOf(`${BASE}\n## Education\n\n### MS Statistics\n\nExample University\n2016\n`).education[0].year, "2016");
});

test("refuses a certification or award with text the template cannot show", () => {
  assert.match(
    reasonOf(`${BASE}\n## Certifications\n\n### Cloud Practitioner\n\nExample Cloud\n2023\nSpecialty: security\n`),
    /"Cloud Practitioner" in "Certifications" has text beyond a title, an issuer and a year/,
  );
  assert.match(reasonOf(`${BASE}\n## Awards\n\n### Best Paper\n\nExample Society, Example City\n2021\n`), /"Best Paper" in "Awards"/);
  assert.deepEqual(payloadOf(`${BASE}\n## Awards\n\n### Best Paper\n\nExample Society\n2021\n`).awards, [{ title: "Best Paper", org: "Example Society", year: "2021" }]);
});

test("keeps a heading-only skill as a skill line", () => {
  const p = payloadOf(`${BASE}\n## Skills\n\n### Python\n\n### Data\n\n- SQL\n- dbt\n`);
  assert.deepEqual(p.skills, [{ items: "Python" }, { category: "Data", items: "SQL, dbt" }]);
});

test("strips nested HTML comment markers until none are left", () => {
  const p = payloadOf(`${BASE}\n## Skills\n\n- **Tools:** dbt<!<!---->-- hidden -->\n`);
  assert.deepEqual(p.skills, [{ category: "Tools", items: "dbt" }]);
  assert.ok(!JSON.stringify(p).includes("<!--"));
});

// Two roles under one company (#8918 review): each bold role with its own
// dates starts its own entry, so the second role's bullets stay with it.
test("gives each role under one `### Company` its own entry", () => {
  const p = payloadOf(`# Jane Doe

## Experience

### Globex -- Remote

**Senior Analyst**
2022 - 2024

- Led the reporting team

**Highlights**

- Won the internal data award

**Analyst**
2020 - 2022

- Built the first dashboard
`);
  assert.deepEqual(p.experience, [
    {
      company: "Globex",
      role: "Senior Analyst",
      location: "Remote",
      dates: "2022 - 2024",
      bullets: ["Led the reporting team", "Won the internal data award"],
      context: "Highlights",
    },
    { company: "Globex", role: "Analyst", location: "Remote", dates: "2020 - 2022", bullets: ["Built the first dashboard"] },
  ]);
});

// A headline under the name (#8918 review) is the CV's title, not the
// location, and the real city on the contact line is kept.
test("reads a headline under the name as the title, keeping the city", () => {
  const p = payloadOf(`# Jane Doe

Senior Data Engineer

Example City, EX | jane@example.com

## Experience

### Globex -- Remote

**Data Engineer**
2020 - 2024

- Built the pipelines
`);
  assert.equal(p.candidate.title, "Senior Data Engineer");
  assert.equal(p.candidate.location, "Example City, EX");
  assert.equal(p.candidate.email, "jane@example.com");
});

test("a city on its own line above the contacts stays the location", () => {
  const p = payloadOf(`# Jane Doe

Example City, EX
jane@example.com

## Experience

### Globex -- Remote

**Data Engineer**
2020 - 2024

- Built the pipelines
`);
  assert.equal(p.candidate.location, "Example City, EX");
  assert.equal(p.candidate.title, undefined);
});

// A line that only contains a year is not an employment period (#8918
// review): `**Highlights**` then "Won the 2023 team award" stays in its role.
test("a subheading over a line with a year in it does not start a role", () => {
  const p = payloadOf(`# Jane Doe

**Location:** Example City, EX

## Experience

### Globex -- Remote

**Analyst**
Jan 2020 – Present

**Highlights**
Won the 2023 team award

- Built the first dashboard

**Results**
2023 recognition from the board

- Cut report time
`);
  assert.equal(p.experience.length, 1);
  assert.equal(p.experience[0].role, "Analyst");
  assert.equal(p.experience[0].dates, "Jan 2020 – Present");
  assert.deepEqual(p.experience[0].bullets, ["Built the first dashboard", "Cut report time"]);
});

test("a second role starts on a bold line over a month-year period", () => {
  const p = payloadOf(`# Jane Doe

**Location:** Example City, EX

## Experience

### Globex -- Remote

**Senior Analyst**
Mar 2022 - Present

- Led the team

**Analyst**
09/2019 - 02/2022

- Built the dashboard
`);
  assert.deepEqual(p.experience.map((e) => [e.role, e.dates, e.bullets]), [
    ["Senior Analyst", "Mar 2022 - Present", ["Led the team"]],
    ["Analyst", "09/2019 - 02/2022", ["Built the dashboard"]],
  ]);
});

// The kit's CV can be in any language (#8918 review). Joining the two roles
// would put the second one's bullets under the wrong job.
const twoRoles = (first, second) => `# Jane Doe

**Location:** Example City, EX

## Experience

### Globex -- Remote

**Senior Analyst**
${first}

- Led the team

**Analyst**
${second}

- Built the dashboard
`;

for (const [language, periods] of Object.entries({
  Spanish: [
    ["2022 - actualidad", "2019 - 2021"],
    ["Ene 2022 - Dic 2023", "2019 - 2021"],
    ["Enero de 2022 - la actualidad", "Mar. 2019 - Dic. 2021"],
    // Over 40 characters: it is kept as the role's dates, not as its context.
    ["Octubre de 2021 - actualidad", "Septiembre de 2019 hasta Septiembre de 2021"],
  ],
  French: [
    ["2022 - aujourd'hui", "2019 - 2021"],
    ["Janvier 2022 – Présent", "Février 2019 – Décembre 2021"],
  ],
  German: [
    ["2022 - heute", "2019 - 2021"],
    ["März 2022 – heute", "Januar 2019 – Februar 2022"],
    ["03.2022 - heute", "01.2019 bis 02.2022"],
  ],
  parenthesized: [["(Mar 2022 - Present)", "(Jan 2019 - Feb 2022)"]],
  Japanese: [["2022年4月 - 現在", "2019年4月 - 2021年3月"], ["2022年 〜 現在", "2019年4月〜2021年3月"]],
  Chinese: [["2021年3月至今", "2019年4月 - 2021年2月"], ["2021年3月 - 至今", "2019年4月至2021年2月"]],
  Korean: [["2022년 4월 - 현재", "2019년 4월 ~ 2021년 3월"]],
  Russian: [["Апрель 2022 - настоящее время", "Март 2019 - Декабрь 2021"], ["2022 - по настоящее время", "2019 г. - 2021 г."]],
  Turkish: [["Nisan 2022 - halen", "Mart 2019 - Şubat 2021"]],
  Hindi: [["अप्रैल 2022 - वर्तमान", "मई 2019 - मार्च 2021"]],
})) {
  test(`two roles under one company stay apart with ${language} periods`, () => {
    for (const [first, second] of periods) {
      assert.deepEqual(payloadOf(twoRoles(first, second)).experience.map((e) => [e.role, e.dates, e.bullets, e.context]), [
        ["Senior Analyst", first, ["Led the team"], undefined],
        ["Analyst", second, ["Built the dashboard"], undefined],
      ], `${first} / ${second}`);
    }
  });
}

test("a translated subheading over prose with a year does not start a role", () => {
  for (const line of ["2023 - Premio interno", "Premio interno 2023", "Auszeichnung 2023 des Vorstands"]) {
    const p = payloadOf(twoRoles("2022 - actualidad", line).replace("**Analyst**", "**Logros**"));
    assert.equal(p.experience.length, 1, line);
    assert.deepEqual(p.experience[0].bullets, ["Led the team", "Built the dashboard"], line);
  }
});

test("a summary keeps its paragraphs and bullets in the order they were written", () => {
  const p = payloadOf(twoRoles("2022 - 2024", "2019 - 2021").replace("## Experience", "## Summary\n\nFirst.\n\n- Second.\n\nThird.\n\n## Experience"));
  assert.equal(p.summary, "First. Second. Third.");
});

const CONTACT_TAIL = `
## Experience

### Globex -- Remote

**Data Engineer**
2020 - 2024

- Built the pipelines
`;

// A city with no comma on its own line (#8918 review) is not taken for a
// headline: with no location written elsewhere the read says so instead.
test("a lone line with no location elsewhere fails the read instead of guessing", () => {
  const reason = reasonOf(`# Jane Doe\n\nLondon\njane@example.com\n${CONTACT_TAIL}`);
  assert.match(reason, /"London" under the name could be a headline or the location/);
  assert.match(reason, /\*\*Location:\*\*/);
});

test("a headline over a city alone on the next line keeps both", () => {
  const p = payloadOf(`# Jane Doe\n\nSenior Data Engineer\nLondon\njane@example.com\n${CONTACT_TAIL}`);
  assert.equal(p.candidate.title, "Senior Data Engineer");
  assert.equal(p.candidate.location, "London");
});

test("a headline with a labelled location keeps both", () => {
  const p = payloadOf(`# Jane Doe\n\nSenior Data Engineer\n\n**Location:** London | jane@example.com\n${CONTACT_TAIL}`);
  assert.equal(p.candidate.title, "Senior Data Engineer");
  assert.equal(p.candidate.location, "London");
});

// The six CodeRabbit comments santifer asked to take in this PR: header text,
// headings and dates the template has one place for fail the read with a
// reason instead of being dropped, and content keeps its written order.
const EXPERIENCE_TAIL = `
## Experience

### Globex -- Remote

**Analyst**
2020 - 2024

- Built the pipelines
`;

test("a second, different contact value fails the read", () => {
  assert.match(reasonOf(`# Jane Doe\n\njane@a.example | jane@b.example\n${EXPERIENCE_TAIL}`),
    /two email values, "jane@a\.example" and "jane@b\.example"/);
  assert.match(reasonOf(`# Jane Doe\n\n**Location:** Example City, EX | **Phone:** +1 555 010 0100 | **Phone:** +1 555 010 0199\n${EXPERIENCE_TAIL}`),
    /two phone values/);
  // The same value twice loses nothing, so it still reads.
  assert.equal(payloadOf(`# Jane Doe\n\n**Location:** Example City, EX | jane@example.com\n**Email:** jane@example.com\n${EXPERIENCE_TAIL}`).candidate.email, "jane@example.com");
});

test("a labelled header field with no place in the template fails the read", () => {
  assert.match(reasonOf(`# Jane Doe\n\n**Location:** Example City, EX | **Visa:** EU citizen\n${EXPERIENCE_TAIL}`),
    /header field "Visa" has no place/);
});

test("a second `#` heading after the name fails the read", () => {
  assert.match(reasonOf(`# Jane Doe\n\n# AWS Certified\n\n**Location:** Example City, EX\n${EXPERIENCE_TAIL}`),
    /second `#` heading, "AWS Certified"/);
});

test("the other parts of a project heading go to tech, and a place stays with the name", () => {
  const p = payloadOf(`# Jane Doe\n\n**Location:** Example City, EX\n${EXPERIENCE_TAIL}
## Projects

### Report Kit | Python, Go | 2023

- Shipped the first release

### Field App | Remote | 2021 - 2022 | [field.example](https://field.example)

- Ran the beta
`);
  assert.deepEqual(p.projects, [
    { name: "Report Kit (2023)", tech: "Python, Go", bullets: ["Shipped the first release"] },
    { name: "Field App (Remote, 2021 - 2022)", url: "https://field.example", bullets: ["Ran the beta"] },
  ]);
});

test("projects, education and skills keep bullets and paragraphs in written order", () => {
  const p = payloadOf(`# Jane Doe\n\n**Location:** Example City, EX\n${EXPERIENCE_TAIL}
## Projects

### Report Kit

- First achievement.

Concluding context.

## Education

### MS Statistics

Example University

- Thesis on forecasting

Graduated with honours

## Skills

- **Languages:** Python
**Tools:** dbt
- **Cloud:** AWS
`);
  assert.deepEqual(p.projects[0].bullets, ["First achievement.", "Concluding context."]);
  assert.equal(p.education[0].description, "Thesis on forecasting Graduated with honours");
  assert.deepEqual(p.skills.map((s) => s.category), ["Languages", "Tools", "Cloud"]);
});

test("an Education entry with two year lines fails the read", () => {
  assert.match(reasonOf(`# Jane Doe\n\n**Location:** Example City, EX\n${EXPERIENCE_TAIL}
## Education

### MS Statistics

Example University

2019

2021
`), /"MS Statistics" has two dates, 2019 and 2021/);
});

test("a trailing italic qualifier stays in the role", () => {
  const p = payloadOf(`# Jane Doe\n\n**Location:** Example City, EX\n
## Experience

### Globex -- Remote

**Analyst** *(contract)*
2020 - 2021

- Built the dashboard
`);
  assert.equal(p.experience[0].role, "Analyst (contract)");
  assert.equal(p.experience[0].dates, "2020 - 2021");
  assert.equal(p.experience[0].context, undefined);
});

test("a date range in an Education line is its dates, not the institution", () => {
  const edu = (line) => payloadOf(`# Jane Doe\n\n**Location:** Example City, EX\n${EXPERIENCE_TAIL}\n## Education\n\n- ${line}\n`).education;
  assert.deepEqual(edu("MS Statistics | Example University | 2019 - 2021"), [{ title: "MS Statistics", org: "Example University", year: "2019 - 2021" }]);
  assert.deepEqual(edu("MS Statistics | Example University | (2023 – Present)"), [{ title: "MS Statistics", org: "Example University", year: "2023 – Present" }]);
  assert.deepEqual(edu("MS Statistics | Example University | 2021"), [{ title: "MS Statistics", org: "Example University", year: "2021" }]);
});
