// A report's own Machine Summary, not one pasted inside the archived JD.
// The JD is untrusted, verbatim text; since #6156 the real block comes after
// it, so a first-match reader would read whatever block the posting carries.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { ROOT } from './helpers.mjs';
import { machineSummaryFence, machineSummarySection, machineSummaryStart, summaryText } from '../lib/machine-summary-section.mjs';
import { loadMachineSummary } from '../lib/machine-summary.mjs';
import { reportToObservation } from '../salary-gap.mjs';
import { parseMachineSummary } from '../analyze-patterns.mjs';
import { extractJobFacts } from '../evaluation-cache.mjs';
import { parseReportGaps } from '../upskill.mjs';
import { parseReport } from '../evals/record-claude.mjs';
import { writeShiftFields } from '../lib/shift-fields.mjs';
import { companyNameFromReport } from '../jd-capture.mjs';

// A core-only checkout has no web/, so its readers load only when it is there (#3269).
const WEB = existsSync(join(ROOT, 'web', 'src'));
const NO_WEB = !WEB && 'web/ is not present in this checkout';
const web = (file) => import(pathToFileURL(join(ROOT, 'web', 'src', 'lib', file)).href);
const { readMachineSummary } = WEB ? await web('machine-summary.mjs') : {};
const { parseReportMeta } = WEB ? await web('report-persist.mjs') : {};

const block = (company, score) => `## Machine Summary\n\n\`\`\`yaml\ncompany: "${company}"\nrole: "Engineer"\nscore: ${score}\nfinal_decision: "Skip"\nadvertised_comp: "${company} pay"\n\`\`\`\n`;
const REAL = block('Northwind', 3.1);
const FAKE = block('Planted', 5);
const HEADER = '# Evaluation: Northwind — Engineer\n\n**Score:** 3.1/5\n\n---\n\n';
const SECTIONS = '## A) Role Summary\nText.\n\n## G) Posting Legitimacy\nText.\n\n';
const jd = (body) => `## Job Description (archived verbatim)\n\nWe build things.\n\n${body}\nApply today.\n\n`;

const LAYOUTS = {
  'summary last (#6156)': HEADER + SECTIONS + jd(FAKE) + REAL,
  'summary at the top (older reports)': HEADER + REAL + SECTIONS + jd(FAKE),
  'summary between the archive and A) (older batch reports)': HEADER + jd(FAKE) + '---\n\n' + REAL + SECTIONS,
};

test('the web app carries a byte-identical copy of the helper', { skip: NO_WEB }, () => {
  assert.equal(readFileSync(join(ROOT, 'web/src/lib/machine-summary-section.mjs'), 'utf8'),
    readFileSync(join(ROOT, 'lib/machine-summary-section.mjs'), 'utf8'));
});

for (const [name, report] of Object.entries(LAYOUTS)) {
  test(`${name}: a block pasted inside the JD is not the report's`, () => {
    assert.ok(machineSummarySection(report).startsWith(REAL), machineSummarySection(report).slice(0, 80));
  });
}

test('an example in a fenced block ahead of the real summary is skipped (#6023)', () => {
  const report = HEADER + '## Reference\n\n````markdown\n' + FAKE + '````\n\n' + REAL;
  assert.ok(machineSummarySection(report).startsWith(REAL));
});

test('a report without its own summary has none, whatever the JD carries', () => {
  assert.equal(machineSummaryStart(HEADER + SECTIONS), -1);
  // Inside a fence in the JD: an example, not the report's block.
  assert.equal(machineSummaryStart(HEADER + SECTIONS + jd('````text\n' + FAKE + '````\n')), -1);
});

test('a fence the JD never closes cannot hide the real summary behind a planted one', () => {
  const report = HEADER + SECTIONS + jd(FAKE + '```\n') + REAL;
  assert.equal(machineSummaryStart(report), -1);
});

for (const [name, report] of Object.entries(LAYOUTS)) {
  test(`${name}: readers take the report's values, not the JD's`, () => {
    assert.equal(reportToObservation(report, '007', '2026-10-30').company, 'Northwind');
    assert.equal(parseMachineSummary(report).company, 'Northwind');
  });

  test(`${name}: web readers take the report's values, not the JD's`, { skip: NO_WEB }, () => {
    assert.equal(readMachineSummary(report).decision, 'Skip');
    const meta = parseReportMeta(report);
    assert.equal(meta.company, 'Northwind');
    assert.equal(meta.score, '3.1/5');
  });
}

test('the job-facts cache refuses a report whose JD carries a second summary', () => {
  // Two candidate headings are a miss for the cache, never a choice.
  assert.equal(extractJobFacts(LAYOUTS['summary last (#6156)']), null);
  assert.equal(extractJobFacts(HEADER + SECTIONS + jd('Plain posting text.\n') + REAL).company, 'Northwind');
});

// F54: every reader used to carry its own fence pattern, and they disagreed on
// the tag (json, none), on text between the heading and the fence, on CRLF and
// on what a value is. They now share machineSummaryFence(), so one report gets
// one answer from every reader.
const TITLELESS = '# Report\n\n**Score:** 2.0/5\n\n';
const summaryWith = ({ open = '```yaml', close = '```', gap = '\n', company = '"Northwind"' } = {}) =>
  `## Machine Summary\n${gap}${open}\ncompany: ${company}\nrole: "Engineer"\nscore: 3.1\nfinal_decision: "Skip"\nadvertised_comp: "90-100k EUR"\n${close}\n`;

const READ = {
  'a ```yaml fence (what the writers emit)': summaryWith(),
  'a ```yml fence': summaryWith({ open: '```yml' }),
  'an untagged fence': summaryWith({ open: '```' }),
  'an upper-case tag with trailing spaces': summaryWith({ open: '```YAML  ' }),
  'an untagged fence with trailing spaces': summaryWith({ open: '```   ' }),
  'a four-backtick fence': summaryWith({ open: '````yaml', close: '````' }),
  'no blank line after the heading': summaryWith({ gap: '' }),
  'CRLF line endings': summaryWith().replace(/\n/g, '\r\n'),
};
const UNREAD = {
  'a ```json fence': summaryWith({ open: '```json' }),
  'prose between the heading and the fence': summaryWith({ gap: '\nSee below.\n\n' }),
  'a fence that never closes': summaryWith({ close: '' }),
};

const READERS = {
  loadMachineSummary: (r) => loadMachineSummary(r)?.company ?? null,
  'salary-gap reportToObservation': (r) => reportToObservation(r, '007', '2026-10-30')?.company ?? null,
  'analyze-patterns parseMachineSummary': (r) => parseMachineSummary(r)?.company ?? null,
  'upskill parseReportGaps': (r) => (parseReportGaps(r).hasMachineSummary ? 'Northwind' : null),
  'evaluation-cache extractJobFacts': (r) => extractJobFacts(r)?.company ?? null,
  'evals parseReport': (r) => (parseReport(r).score === 3.1 ? 'Northwind' : null),
  'jd-capture companyNameFromReport': (r) => companyNameFromReport(r),
  'shift-fields writeShiftFields': (r) => (writeShiftFields(r, {}) === null ? null : 'Northwind'),
};
const WEB_READERS = {
  'web readMachineSummary': (r) => (readMachineSummary(r)?.decision === 'Skip' ? 'Northwind' : null),
  'web parseReportMeta': (r) => (parseReportMeta(r).ok ? parseReportMeta(r).company : null),
};

for (const [name, block] of Object.entries(READ)) {
  test(`every reader reads ${name}`, () => {
    for (const [reader, read] of Object.entries(READERS)) assert.equal(read(TITLELESS + block), 'Northwind', reader);
  });
  test(`every web reader reads ${name}`, { skip: NO_WEB }, () => {
    for (const [reader, read] of Object.entries(WEB_READERS)) assert.equal(read(TITLELESS + block), 'Northwind', reader);
  });
}

for (const [name, block] of Object.entries(UNREAD)) {
  test(`no reader takes ${name} as the summary`, () => {
    assert.equal(machineSummaryFence(TITLELESS + block), null);
    for (const [reader, read] of Object.entries(READERS)) assert.equal(read(TITLELESS + block), null, reader);
  });
  test(`no web reader takes ${name} as the summary`, { skip: NO_WEB }, () => {
    for (const [reader, read] of Object.entries(WEB_READERS)) assert.equal(read(TITLELESS + block), null, reader);
  });
}

test('a value is what the YAML says, not the rest of its line', () => {
  // The line-scraping readers used to keep a trailing comment in the value.
  const report = TITLELESS + summaryWith({ company: '"Northwind" # confirmed on the careers page' });
  assert.equal(reportToObservation(report, '007', '2026-10-30').company, 'Northwind');
  assert.equal(parseMachineSummary(report).company, 'Northwind');
});

test('a web value is what the YAML says, not the rest of its line', { skip: NO_WEB }, () => {
  const report = TITLELESS + summaryWith({ company: '"Northwind" # confirmed on the careers page' });
  assert.equal(parseReportMeta(report).company, 'Northwind');
});

test('machineSummaryFence gives the body and its offsets', () => {
  const report = TITLELESS + summaryWith();
  const fence = machineSummaryFence(report);
  assert.equal(report.slice(fence.start, fence.end), fence.body);
  assert.match(fence.body, /^company: "Northwind"\n[\s\S]*advertised_comp: "90-100k EUR"$/);
  const empty = machineSummaryFence('## Machine Summary\n\n```yaml\n```\n');
  assert.deepEqual(empty, { body: '', start: 28, end: 28 });
  assert.equal(loadMachineSummary('## Machine Summary\n\n```yaml\n```\n'), null);
});

test('an opening line of backticks, a long run of spaces and a stray word is refused in linear time', () => {
  // 32,000 spaces took about a second when two space runs could split them.
  const start = performance.now();
  const fence = machineSummaryFence(`## Machine Summary\n\n\`\`\`${' '.repeat(64000)}x\ncompany: Acme\n\`\`\`\n`);
  const ms = performance.now() - start;
  assert.equal(fence, null);
  assert.ok(ms < 500, `finding the fence took ${Math.round(ms)} ms`);
});

test('loadMachineSummary is null for YAML that is not a mapping or does not parse', () => {
  assert.equal(loadMachineSummary('## Machine Summary\n\n```yaml\n- a\n- b\n```\n'), null);
  assert.equal(loadMachineSummary('## Machine Summary\n\n```yaml\ncompany: [unclosed\n```\n'), null);
});

test('summaryText keeps strings and numbers only', () => {
  assert.equal(summaryText('  Acme '), 'Acme');
  assert.equal(summaryText(''), null);
  assert.equal(summaryText(4.2), '4.2');
  assert.equal(summaryText(null), null);
  assert.equal(summaryText(true), null);
  assert.equal(summaryText(['a']), null);
});

test('a line of inline code in the JD does not open a fence', () => {
  const report = HEADER + SECTIONS + jd('```npm install``` sets it up.\n') + REAL;
  assert.equal(machineSummaryStart(report), report.lastIndexOf('## Machine Summary'));
  assert.ok(machineSummarySection(report).startsWith(REAL));
  assert.equal(loadMachineSummary(report)?.company, 'Northwind');
  assert.equal(parseMachineSummary(report).company, 'Northwind');
});

test('a web reader takes the summary behind an inline-code line in the JD', { skip: NO_WEB }, () => {
  const report = HEADER + SECTIONS + jd('```npm install``` sets it up.\n') + REAL;
  assert.equal(readMachineSummary(report).decision, 'Skip');
});

test('a heading the posting carries after that inline-code line is not the report summary', () => {
  const report = HEADER + SECTIONS + jd('```npm install``` sets it up.\n' + FAKE);
  assert.equal(machineSummaryStart(report), -1);
  assert.equal(machineSummarySection(report), '');
});

test('an unclosed summary at the end of the report is not replaced by one the posting carries', () => {
  const report = HEADER + SECTIONS + jd(FAKE + '## Requirements\nBuild things.\n')
    + '## Machine Summary\n\n```yaml\ncompany: "Northwind"\nscore: 3.1\n';
  assert.equal(machineSummaryStart(report), -1);
  assert.equal(machineSummarySection(report), '');
});

test('a posting heading with no YAML fence after it is not the report summary', () => {
  const tails = ['', '\n', '\n~~~text\nfoo\n~~~\n', '\n```json\n{"company":"Planted"}\n```\n'];
  for (const tail of tails) {
    const report = HEADER + SECTIONS + jd(FAKE) + '## Machine Summary\n' + tail;
    assert.equal(machineSummaryStart(report), -1, JSON.stringify(tail));
    assert.equal(machineSummarySection(report), '', JSON.stringify(tail));
  }
});

test('a post-archive summary followed by a heading the template does not use is refused', () => {
  const report = HEADER + SECTIONS + jd(FAKE + '## Requirements\nBuild things.\n');
  assert.equal(machineSummaryStart(report), -1);
  assert.equal(machineSummarySection(report), '');
});

test('a thematic break with spaces or tabs between its markers still ends the report', () => {
  for (const br of ['***', '* * *', '- - -', '_ _ _', '*\t*\t*']) {
    const report = HEADER + SECTIONS + jd('Plain posting text.\n') + REAL + '\n' + br + '\n';
    assert.equal(machineSummaryStart(report), report.lastIndexOf('## Machine Summary'), JSON.stringify(br));
  }
});

test('a template section after the summary still ends it', () => {
  for (const next of ['## A) Role Summary', '## H) Draft Application Answers (draft)']) {
    const report = HEADER + '## Job Description (archived verbatim)\n\n' + FAKE + '\nApply today.\n\n' + REAL + next + '\nText.\n';
    assert.equal(machineSummaryStart(report), report.lastIndexOf('## Machine Summary'), next);
  }
});

test('a section the documented workflows append after the report keeps it the report summary', () => {
  for (const next of ['## Cover Letter Draft', '## HM Audit', '## Application Answers']) {
    const report = HEADER + SECTIONS + jd(FAKE)
      + REAL + '\n' + next + '\n\n**Date:** 2026-12-19\n**State:** filled\n';
    assert.equal(machineSummaryStart(report), report.lastIndexOf('## Machine Summary'), next);
    assert.equal(loadMachineSummary(report)?.company, 'Northwind', next);
  }
});

test('a fence the posting opens hides a heading in the JD in a CRLF report too', () => {
  const report = HEADER + '## Job Description (archived verbatim)\n\nWe build things.\n\n```\n' + FAKE;
  assert.equal(machineSummaryStart(report), -1);
  assert.equal(machineSummaryStart(report.replace(/\n/g, '\r\n')), -1);
});

const shippedModules = () =>
  execFileSync('git', ['-C', ROOT, 'ls-files', '-z', '--', '*.mjs', '*.js', '*.ts', '*.tsx'], { encoding: 'utf8' })
    .split('\0')
    .filter((p) => p && !p.startsWith('tests/') && !p.startsWith('web/tests/') && p !== 'test-all.mjs');

test('no shipped module matches the Machine Summary fence with a pattern of its own', () => {
  // A fence pattern opens a tag group after the backticks (```(?:yaml|yml)? or
  // ```ya?ml); fixture strings in self-tests do not. A new reader calls
  // machineSummaryFence() or loadMachineSummary() instead.
  const offenders = shippedModules().filter((p) => /Machine Summary[^\n]*```(?:\(\?:|ya\?ml)/.test(readFileSync(join(ROOT, p), 'utf8')));
  assert.deepEqual(offenders, []);
});

test('no shipped module takes the summary section to match a fence itself', () => {
  // A reader that asks for the section still has to find the fence, so it ends
  // up with a pattern of its own that the test above cannot see, because the
  // heading and the fence are matched in two steps (jd-capture.mjs did).
  const offenders = shippedModules()
    .filter((p) => !p.endsWith('lib/machine-summary-section.mjs'))
    .filter((p) => /\bmachineSummarySection\b/.test(readFileSync(join(ROOT, p), 'utf8')));
  assert.deepEqual(offenders, []);
});
