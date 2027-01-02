import test from "node:test";
import assert from "node:assert/strict";
import { parseCvTextToMarkdown } from "../../src/lib/cv/pdf-parser.mjs";

test("parseCvTextToMarkdown handles empty and whitespace-only text without inventing facts", () => {
  const empty = parseCvTextToMarkdown("");
  assert.equal(empty.markdown, "");
  assert.deepEqual(empty.candidate, {});
  assert.deepEqual(empty.skills, []);

  const ws = parseCvTextToMarkdown("   \n\n  \t ");
  assert.equal(ws.markdown, "");
});

test("parseCvTextToMarkdown omits fabricated placeholder name when sparse text has no person name", () => {
  const parsed = parseCvTextToMarkdown("EXPERIENCE:\nBuilt services in TypeScript.");
  assert.ok(parsed.markdown.startsWith("# CV\n"));
  assert.doesNotMatch(parsed.markdown, /# CV -- Candidate/);
});

test("parseCvTextToMarkdown retains unknown sections and unheaded content", () => {
  const input = `
Jane Doe
jane.doe@example.com | (555) 123-4567 | San Francisco, CA
linkedin.com/in/janedoe | github.com/janedoe | janedoe.dev

Senior ML Engineer with extensive experience in production LLM architectures and distributed systems.

WORK EXPERIENCE
Staff AI Engineer at Acme AI (2022 - Present)
- Designed and built retrieval-augmented generation pipelines using LangChain and PyTorch.
- Reduced inference latency by 45%.

PROJECTS
OpenSource LLM Bench
- Developed an open-source evaluation suite with 1,200+ stars.

AWARDS & HONORS
- Best Paper Award at NeurIPS Workshop 2023.

EDUCATION
Master of Science in Computer Science, Stanford University
Bachelor of Science in Mathematics, UC Berkeley
`;

  const parsed = parseCvTextToMarkdown(input);

  assert.equal(parsed.candidate.fullName, "Jane Doe");
  assert.equal(parsed.candidate.email, "jane.doe@example.com");
  assert.equal(parsed.candidate.phone, "(555) 123-4567");
  assert.equal(parsed.candidate.location, "San Francisco, CA");
  assert.equal(parsed.candidate.linkedin, "linkedin.com/in/janedoe");
  assert.equal(parsed.candidate.github, "github.com/janedoe");
  assert.equal(parsed.candidate.portfolio, "janedoe.dev");

  assert.ok(parsed.markdown.includes("# CV -- Jane Doe"));
  assert.ok(parsed.markdown.includes("**Email:** jane.doe@example.com"));
  assert.ok(parsed.markdown.includes("**Location:** San Francisco, CA"));
  assert.ok(parsed.markdown.includes("Senior ML Engineer with extensive experience"));
  assert.ok(parsed.markdown.includes("## Work Experience"));
  assert.ok(parsed.markdown.includes("Staff AI Engineer at Acme AI"));
  assert.ok(parsed.markdown.includes("Reduced inference latency by 45%"));
  assert.ok(parsed.markdown.includes("## Projects"));
  assert.ok(parsed.markdown.includes("OpenSource LLM Bench"));
  assert.ok(parsed.markdown.includes("## Awards & Honors"));
  assert.ok(parsed.markdown.includes("Best Paper Award at NeurIPS Workshop 2023"));
  assert.ok(parsed.markdown.includes("## Education"));
  assert.ok(parsed.markdown.includes("Master of Science in Computer Science, Stanford University"));
});

test("parseCvTextToMarkdown preserves existing markdown headings and content", () => {
  const input = `# Jane Doe
**Email:** jane@example.com

## Professional Summary
Experienced engineer.

## Publications
1. Doe, J. (2024). Scalable Transformers. Journal of ML.

## Certifications
- AWS Certified Machine Learning - Specialty
`;

  const parsed = parseCvTextToMarkdown(input);
  assert.ok(parsed.markdown.includes("# CV -- Jane Doe"));
  assert.ok(parsed.markdown.includes("## Professional Summary"));
  assert.ok(parsed.markdown.includes("Experienced engineer."));
  assert.ok(parsed.markdown.includes("## Publications"));
  assert.ok(parsed.markdown.includes("Scalable Transformers"));
  assert.ok(parsed.markdown.includes("## Certifications"));
  assert.ok(parsed.markdown.includes("AWS Certified Machine Learning - Specialty"));
});

test("parseCvTextToMarkdown extracts uppercase names, ignores role/heading names, and bounds location scanning", () => {
  const upper = parseCvTextToMarkdown("JANE DOE\njane@doe.dev\nMadrid, Spain\n\nEXPERIENCE\n- Built APIs");
  assert.equal(upper.candidate.fullName, "JANE DOE");
  assert.equal(upper.candidate.location, "Madrid, Spain");
  assert.doesNotMatch(upper.markdown, /## Jane Doe/);

  const dublin = parseCvTextToMarkdown("Jane Doe\njane@doe.dev | Dublin, Ireland");
  assert.equal(dublin.candidate.location, "Dublin, Ireland");

  const h1NameWithLoc = parseCvTextToMarkdown("# Jane Doe\nMadrid, Spain\n\n## Experience\n- Built APIs");
  assert.equal(h1NameWithLoc.candidate.fullName, "Jane Doe");
  assert.equal(h1NameWithLoc.candidate.location, "Madrid, Spain");

  const rio = parseCvTextToMarkdown("Jane Doe\nRio de Janeiro, Brazil\njane@doe.dev");
  assert.equal(rio.candidate.location, "Rio de Janeiro, Brazil");

  const santiago = parseCvTextToMarkdown("Jane Doe\nSantiago de los Caballeros, Dominican Republic");
  assert.equal(santiago.candidate.location, "Santiago de los Caballeros, Dominican Republic");

  const headingFirst = parseCvTextToMarkdown("# Summary\nExperienced distributed systems engineer.");
  assert.equal(headingFirst.candidate.fullName, undefined);
  assert.ok(headingFirst.markdown.startsWith("# CV\n"));

  const roleOnly = parseCvTextToMarkdown("Software Engineer\njane@doe.dev");
  assert.equal(roleOnly.candidate.fullName, undefined);
  assert.equal(roleOnly.candidate.title, "Software Engineer");
  assert.ok(roleOnly.markdown.startsWith("# CV\n"));

  const start = performance.now();
  const largeNoComma = parseCvTextToMarkdown("A" + "x ".repeat(240_000));
  const elapsedMs = performance.now() - start;
  assert.equal(largeNoComma.candidate.location, undefined);
  assert.ok(elapsedMs < 500, `expected linear location matching, took ${elapsedMs}ms`);
});

test("parseCvTextToMarkdown matches C++ and literal Node.js cleanly while avoiding Go false positives", () => {
  const prose = parseCvTextToMarkdown("Jane Doe\nI help teams go to market using C++, Rust, and NodeXjs.");
  assert.ok(prose.skills.includes("C++"));
  assert.ok(prose.skills.includes("Rust"));
  assert.ok(!prose.skills.includes("Node.js"));
  assert.ok(!prose.skills.includes("Go"));

  const explicit = parseCvTextToMarkdown("Jane Doe\nSkills: Go, Python, Node.js");
  assert.ok(explicit.skills.includes("Go"));
  assert.ok(explicit.skills.includes("Python"));
  assert.ok(explicit.skills.includes("Node.js"));

  const emphasized = parseCvTextToMarkdown("Jane Doe\n**Skills:** Go, Python");
  assert.ok(emphasized.skills.includes("Go"));
  assert.ok(emphasized.skills.includes("Python"));
  assert.equal(emphasized.candidate.location, undefined);
});

test("parseCvTextToMarkdown skips uppercase headings like CORE COMPETENCIES and stays linear on pathological input", () => {
  const coreComp = parseCvTextToMarkdown("CORE COMPETENCIES\nPython, SQL");
  assert.equal(coreComp.candidate.fullName, undefined);
  assert.ok(coreComp.markdown.startsWith("# CV\n"));
  assert.match(coreComp.markdown, /## Skills/);
  assert.match(coreComp.markdown, /Python, SQL/);

  const t0 = performance.now();
  const spaces = parseCvTextToMarkdown("Jane Doe\n" + " ".repeat(64_000) + "\nend");
  const hyphens = parseCvTextToMarkdown("Jane Doe\n" + "a-".repeat(32_000));
  const dt = performance.now() - t0;
  assert.equal(spaces.candidate.fullName, "Jane Doe");
  assert.equal(hyphens.candidate.email, undefined);
  assert.equal(hyphens.candidate.portfolio, undefined);
  assert.ok(dt < 300, `expected linear regex scans, took ${dt}ms`);

  const spacedRole = parseCvTextToMarkdown("Software    Engineer\njane@example.com");
  assert.equal(spacedRole.candidate.fullName, undefined);
  assert.equal(spacedRole.candidate.title, "Software Engineer");

  const longDomainEmail = `jane@${"a".repeat(60)}.${"b".repeat(60)}.${"c".repeat(55)}.abc-def.com`;
  const longParsed = parseCvTextToMarkdown(`Jane Doe\n${longDomainEmail}`);
  assert.equal(longParsed.candidate.email, longDomainEmail);

  const deepDomainEmail = "jane@a.b.c.d.e.f.example.com";
  const deepParsed = parseCvTextToMarkdown(`Jane Doe\n${deepDomainEmail}`);
  assert.equal(deepParsed.candidate.email, deepDomainEmail);

  const overLimitEmail = `jane@${"a.".repeat(130)}example.com`;
  const overParsed = parseCvTextToMarkdown(`Jane Doe\n${overLimitEmail}`);
  assert.equal(overParsed.candidate.email, undefined);
});

test("parseCvTextToMarkdown rejects phone and prose headers while keeping names with lowercase particles", () => {
  const phoneHeader = parseCvTextToMarkdown("+1 555 123 4567\njane@example.com\n\nEXPERIENCE\n- Built APIs");
  assert.equal(phoneHeader.candidate.fullName, undefined);
  assert.equal(phoneHeader.candidate.phone, "+1 555 123 4567");
  assert.ok(phoneHeader.markdown.startsWith("# CV\n"));

  const proseHeader = parseCvTextToMarkdown("Looking for work\nExperienced in TypeScript and Go.\n\nEXPERIENCE\n- Built APIs");
  assert.equal(proseHeader.candidate.fullName, undefined);
  assert.ok(proseHeader.markdown.startsWith("# CV\n"));
  assert.ok(proseHeader.markdown.includes("Looking for work"));

  const particleName = parseCvTextToMarkdown("Maria de la Cruz\nmaria@example.com\nMadrid, Spain");
  assert.equal(particleName.candidate.fullName, "Maria de la Cruz");
  assert.ok(particleName.markdown.includes("# CV -- Maria de la Cruz"));

  const titleCasedProse = parseCvTextToMarkdown("Looking For Work\nExperienced engineer.\n\nEXPERIENCE\n- Built APIs");
  assert.equal(titleCasedProse.candidate.fullName, undefined);
  assert.ok(titleCasedProse.markdown.startsWith("# CV\n"));

  const openToOpps = parseCvTextToMarkdown("Open To Opportunities\nBackend developer.\n\nEXPERIENCE\n- Built APIs");
  assert.equal(openToOpps.candidate.fullName, undefined);
  assert.ok(openToOpps.markdown.startsWith("# CV\n"));

  const uncasedName = parseCvTextToMarkdown("王小明\nwang@example.com\n\nEXPERIENCE\n- Built APIs");
  assert.equal(uncasedName.candidate.fullName, "王小明");
  assert.ok(uncasedName.markdown.includes("# CV -- 王小明"));

  const decomposedName = parseCvTextToMarkdown("Jose\u0301 Doe\njose@example.com\n\nEXPERIENCE\n- Built APIs");
  assert.equal(decomposedName.candidate.fullName, "Jose\u0301 Doe");
  assert.ok(decomposedName.markdown.includes("# CV -- Jose\u0301 Doe"));
});
