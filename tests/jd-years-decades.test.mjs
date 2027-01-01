// tests/jd-years-decades.test.mjs — decades as a unit, "Exp." as an
// abbreviation, and a line that holds only "a year" (#8817).
//
// jd-years reads "N years", so "a decade of experience" and "two decades" were
// no requirement at all: the JD's real bar was invisible and the posting was
// kept unlabelled. "Exp. 3-5 years" was lost the same way, because the sentence
// splitter treated the abbreviation's period as the end of a sentence and the
// figure that followed no longer had experience named in its own sentence. A
// short line holding only "a year" was read as a section heading, so its figure
// never reached the parser.
import { pass, fail, ROOT } from './helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\njd-years.mjs — decades, the Exp. abbreviation, and a bare "a year" line');

try {
  const { parseYearsRequirement } = await import(pathToFileURL(join(ROOT, 'jd-years.mjs')).href);

  const check = (jd, floor, ceiling = null) => {
    const req = parseYearsRequirement(jd);
    const got = req.mentions.map((m) => [m.floor, m.ceiling]);
    if (got.length === 1 && got[0][0] === floor && got[0][1] === ceiling) {
      pass(`${JSON.stringify(jd)} → ${floor}${ceiling === null ? '+' : `-${ceiling}`}`);
    } else {
      fail(`${JSON.stringify(jd)} → ${JSON.stringify(got)}, expected one mention ${floor}/${ceiling}`);
    }
  };

  const under = (body) => `## Requirements\n\n${body}\n`;

  // ── Decades ─────────────────────────────────────────────────────────────
  check(under('You will need a decade of experience building web services.'), 10);
  check(under('You will need two decades of backend experience.'), 20);
  check(under('You will need decades of experience with distributed systems.'), 20);
  check(under('You bring a full decade of experience.'), 10);
  check(under('At least half a decade of experience is required.'), 5);
  check(under('You need half of a decade of experience.'), 5);
  check(under('You need one and a half decades of experience.'), 15);
  check(under('You need 1.5 decades of experience.'), 15);
  // A ceiling covers the fractional expression too: the span has to start at
  // "one and a half", not at "decades", or the guard never sees "No more than"
  // and a 12-year candidate is dropped (#8922).
  for (const text of ['No more than one and a half decades of experience required.', 'No more than half a decade of experience required.']) {
    const req = parseYearsRequirement(under(text));
    if (req.mentions.length === 0) pass(`${JSON.stringify(text)} is a ceiling, not a bar`);
    else fail(`${JSON.stringify(text)} -> ${JSON.stringify(req.mentions.map((m) => m.floor))}`);
  }
  check(under('You have been building web services for a decade of professional experience.'), 10);
  check(under('You bring two decades of experience deploying services in production.'), 20);

  // ── A decade range keeps both bounds ─────────────────────────────────────
  check(under('1–2 decades of experience required.'), 10, 20);
  // "between … and …" states the same range in words.
  check(under('Between one and two decades of experience required.'), 10, 20);

  // A modifier before the unit belongs to the span the ceiling check reads.
  for (const text of ['No more than a full decade of experience required.', 'Up to a full decade of experience required.']) {
    const req = parseYearsRequirement(under(text));
    if (req.mentions.length === 0) pass(`${JSON.stringify(text)} is a ceiling, not a bar`);
    else fail(`${JSON.stringify(text)} -> ${JSON.stringify(req.mentions.map((m) => m.floor))}`);
  }
  check(under('A full decade of experience required.'), 10);

  // An unrelated "you" does not turn a platform's age into the candidate's bar.
  {
    const req = parseYearsRequirement(under('You will join a team whose platform has run for two decades in production.'));
    if (req.mentions.length === 0) pass('an unrelated "you" does not make a platform age a bar');
    else fail(`unrelated you -> ${JSON.stringify(req.mentions.map((m) => m.floor))}`);
  }
  // A counted "full decades" keeps both its count and its modifier span.
  check(under('Two full decades of experience required.'), 20);
  {
    const req = parseYearsRequirement(under('No more than two full decades of experience required.'));
    if (req.mentions.length === 0) pass('"No more than two full decades" is a ceiling, not a bar');
    else fail(`two full decades ceiling -> ${JSON.stringify(req.mentions.map((m) => m.floor))}`);
  }

  // Mentions are read in the order the text states them: a decade written
  // before the years alternative must not turn the later figure into the bar.
  {
    const req = parseYearsRequirement(under("A decade of experience with a degree, or 5 years of experience with a master's degree."));
    if (req.mentions.length === 2 && req.mentions.every((m) => m.degreeAlt) && req.min === 5) pass('a decade written first keeps the same degree alternatives as 10 years first');
    else fail(`decade-then-years -> ${JSON.stringify(req.mentions.map((m) => [m.floor, m.scope]))} (min ${req.min})`);
  }

  // ── A trailing abbreviation still ends a sentence ────────────────────────
  {
    const req = parseYearsRequirement(under('Minimum 5 years exp. Experience with SQL is preferred.'));
    const m = req.mentions[0];
    if (req.mentions.length === 1 && m.floor === 5 && m.kind === 'required') pass('a trailing "exp." does not merge the next sentence');
    else fail(`trailing exp. -> ${JSON.stringify(req.mentions.map((x) => [x.floor, x.kind]))}`);
  }

  // ── A pay phrase and a platform's age are not bars ───────────────────────
  for (const text of ['Experience-based salary: $100K a year', 'The platform has run for two decades in production.', 'The platform has run for two decades.']) {
    const req = parseYearsRequirement(under(text));
    if (req.mentions.length === 0) pass(`${JSON.stringify(text)} is not a bar`);
    else fail(`${JSON.stringify(text)} -> ${JSON.stringify(req.mentions)}`);
  }

  // ── "Exp." is an abbreviation, not the end of a sentence ─────────────────
  check(under('Exp. 3-5 years'), 3, 5);

  // ── A line that holds only "a year" is a bar, not a heading ──────────────
  check(under('Requirements:\n\na year\n\nWe move fast.'), 1);
  check(under('You have a year of experience.'), 1);
  check(under('Requirements:\n\na year.'), 1);
  check(under('A full year.'), 1);

  // ── Unchanged: the figures that already worked ───────────────────────────
  check(under('5+ years of experience required.'), 5);
  check(under('You have 3 years of experience.'), 3);
  check(under('Minimum 5 years of experience with Node.js.'), 5);

  // ── Still not a bar: a hyphenated plan, and a company's own history ──────
  const plan = parseYearsRequirement(under('A 3-year plan for the team.'));
  if (plan.mentions.length === 0) pass('a 3-year plan is not a bar');
  else fail(`a 3-year plan → ${JSON.stringify(plan.mentions)}`);
  const history = parseYearsRequirement(under('Founded in 1998, our team has 50 years of combined experience.'));
  if (history.mentions.length === 0) pass('a company history is not a bar');
  else fail(`company history → ${JSON.stringify(history.mentions)}`);
} catch (err) {
  fail(`jd-years decades suite threw: ${err && err.stack ? err.stack : err}`);
}
