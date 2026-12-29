// tests/jd-capture.test.mjs — Unit tests for jd-capture.mjs report-keyed capture lookup (#134).
import { pass, fail, ROOT } from './helpers.mjs';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, utimesSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { pathToFileURL } from 'url';

const { captureSlug, findCaptureForReport, reportPrefix, companyNameFromReport } = await import(pathToFileURL(join(ROOT, 'jd-capture.mjs')).href);

console.log('\njd-capture.mjs — report-keyed capture lookup');

function check(desc, condition, details = '') {
  if (condition) pass(desc);
  else fail(`${desc}${details ? ` (${details})` : ''}`);
}

const testDir = mkdtempSync(join(tmpdir(), 'cops-jdcapture-'));
const jds = join(testDir, 'jds');
mkdirSync(jds, { recursive: true });

// Ages a file so mtime ordering is deterministic rather than dependent on write speed.
function writeCapture(name, body = 'JD body', ageSeconds = 0) {
  const p = join(jds, name);
  writeFileSync(p, body);
  if (ageSeconds) {
    const t = Date.now() / 1000 - ageSeconds;
    utimesSync(p, t, t);
  }
  return p;
}

try {
  // ── reportPrefix ───────────────────────────────────────────────────────────
  check('reportPrefix pads to three digits', reportPrefix(64) === '064');
  check('reportPrefix leaves 3-digit numbers alone', reportPrefix(563) === '563');
  check('captureSlug matches archive-posting punctuation semantics', captureSlug('Foo&Bar Inc.') === 'foobar-inc');
  check('reportPrefix does not truncate 4-digit numbers', reportPrefix(1024) === '1024');
  check('reportPrefix accepts a numeric string', reportPrefix('64') === '064');

  // ── padded / unpadded matching ─────────────────────────────────────────────
  writeCapture('064-acme.txt');
  const padded = findCaptureForReport(jds, 64);
  check('finds a zero-padded capture', padded?.filename === '064-acme.txt');
  check('reports the resolved extension', padded?.ext === '.txt');

  writeCapture('01-beta-systems.txt');
  check('finds a two-digit unpadded legacy capture', findCaptureForReport(jds, 1)?.filename === '01-beta-systems.txt');

  writeCapture('7-gamma.txt');
  check('finds a one-digit unpadded legacy capture', findCaptureForReport(jds, 7)?.filename === '7-gamma.txt');

  writeCapture('563-delta-head-of-growth.md');
  const asMd = findCaptureForReport(jds, 563);
  check('finds an .md capture', asMd?.filename === '563-delta-head-of-growth.md');
  check('reports .md extension', asMd?.ext === '.md');

  // ── negative cases: this is where a naive prefix glob goes wrong ───────────
  writeCapture('640-epsilon.txt');
  check('does not confuse report 64 with report 640', findCaptureForReport(jds, 64)?.filename === '064-acme.txt');
  check('resolves report 640 to its own capture', findCaptureForReport(jds, 640)?.filename === '640-epsilon.txt');

  writeCapture('li-0640-zeta-cmo.txt');
  check('ignores a report number embedded mid-filename', findCaptureForReport(jds, 640)?.filename === '640-epsilon.txt');

  check('returns null when no capture matches', findCaptureForReport(jds, 999) === null);

  writeCapture('theta-vp-marketing.md');
  check('ignores captures with no numeric prefix', findCaptureForReport(jds, 0) === null);

  // A company slug that begins with digits is genuinely ambiguous with a report
  // number. Documented limitation: the companySlug hint below is the escape hatch.
  writeCapture('360-learning-cmo.txt');
  check('digit-leading company slug is matched (known ambiguity)', findCaptureForReport(jds, 360)?.filename === '360-learning-cmo.txt');

  // ── multiple candidates ────────────────────────────────────────────────────
  writeCapture('070-iota-old.txt', 'older', 600);
  writeCapture('070-iota-new.pdf', 'newer', 0);
  const multi = findCaptureForReport(jds, 70);
  check('surfaces every candidate for the report', multi?.candidates?.length === 2);
  check('defaults to the most recent capture', multi?.filename === '070-iota-new.pdf');

  const hinted = findCaptureForReport(jds, 70, { companySlug: 'iota-old' });
  check('companySlug hint overrides the recency default', hinted?.filename === '070-iota-old.txt');

  // A hint that matches nothing is not a preference the lookup may quietly drop:
  // it means no candidate is this company's posting. Falling back to the most
  // recent one returned a different company's JD, indistinguishable to the caller
  // from a real hit (see the cross-company collision case below).
  const hintMiss = findCaptureForReport(jds, 70, { companySlug: 'nomatch' });
  check('unmatched companySlug reports no capture rather than guessing', hintMiss === null);

  // ── cross-company prefix collision ─────────────────────────────────────────
  // `04-mission-preborn-vp-marketing.txt` parses to report 4. When report 4 is a
  // different company, no candidate is that company's posting, and returning the
  // mismatch is worse than returning nothing: outcome.mjs copies the result to
  // the outcome dir as the permanent posting record, and treats the lookup as a
  // success, so it never archives the real posting.
  writeCapture('04-mission-preborn-vp-marketing.txt');
  check('companySlug matching no candidate returns null rather than another company\'s capture',
    findCaptureForReport(jds, 4, { companySlug: 'weave' }) === null);

  // ── the slug must identify the company, not merely occur in the name ───────
  // Both grammars this repo writes put the company first, after the report
  // prefix and an optional capture date:
  //   {NNN}-{YYYY-MM-DD}_{company}_{role}_{sha256(url)[0:16]}[-2, -3, ...].pdf   (archive-posting.mjs)
  //   {NNN}-{company}-{role}.{ext}              (hand-named / plugin captures)
  // Substring matching let a role word stand in for a company, which is the
  // same mistake as matching on the number alone.
  writeCapture('004-2026-08-11_weave_chief-marketing-officer.pdf');
  check('company field matches in the dated underscore grammar',
    findCaptureForReport(jds, 4, { companySlug: 'weave' })?.filename === '004-2026-08-11_weave_chief-marketing-officer.pdf');
  check('company field matches in the hand-named hyphen grammar',
    findCaptureForReport(jds, 4, { companySlug: 'mission-preborn' })?.filename === '04-mission-preborn-vp-marketing.txt');
  check('a role word does not stand in for the company',
    findCaptureForReport(jds, 4, { companySlug: 'marketing' }) === null);
  check('a role abbreviation does not stand in for the company',
    findCaptureForReport(jds, 4, { companySlug: 'vp' }) === null);
  check('a mid-name role word does not stand in for the company',
    findCaptureForReport(jds, 4, { companySlug: 'chief' }) === null);

  // An empty slug is a supplied-but-unusable company, not an absent hint. A
  // caller that could not determine the company must not silently receive the
  // most recent capture as though it had been attributed.
  check('empty companySlug is treated as supplied and matches nothing',
    findCaptureForReport(jds, 4, { companySlug: '' }) === null);

  // ── one employer, two spellings ─────────────────────────────────────────────
  // Report file names fold through asciiFold, which reaches the letters NFKD
  // leaves whole (Ørsted -> orsted); captureSlug() deletes them, so the capture
  // that report archives is named `rsted`. The frontmatter carries the name both
  // spellings were made from, and only the name can say which letters were
  // dropped, so the lookup takes the name as well as the report's slug.
  writeCapture('088-2026-12-09_rsted_growth-lead_0123456789abcdef.pdf');
  check('the report name resolves the spelling the capture grammar wrote',
    findCaptureForReport(jds, 88, { companySlug: 'orsted', companyName: 'Ørsted' })?.filename === '088-2026-12-09_rsted_growth-lead_0123456789abcdef.pdf');
  check('the name alone resolves it, without the folded slug',
    findCaptureForReport(jds, 88, { companyName: 'Ørsted' })?.filename === '088-2026-12-09_rsted_growth-lead_0123456789abcdef.pdf');
  check('the capture grammar slug still resolves on its own',
    findCaptureForReport(jds, 88, { companySlug: 'rsted' })?.filename === '088-2026-12-09_rsted_growth-lead_0123456789abcdef.pdf');
  writeCapture('088-2026-12-09_nordisk_growth-lead_0123456789abcdef.pdf');
  check('the name does not reach across to another company under the same number',
    findCaptureForReport(jds, 88, { companySlug: 'orsted', companyName: 'Ørsted' })?.filename === '088-2026-12-09_rsted_growth-lead_0123456789abcdef.pdf');
  check('an unrelated company resolves neither capture',
    findCaptureForReport(jds, 88, { companyName: 'Vestas' }) === null);
  // A letter that the capture grammar deleted must not stand in for a letter the
  // name never had: Tesla yields one spelling, so a capture named for Tesa is
  // another company's posting, not a spelling of this one.
  writeCapture('089-2026-12-09_tesa_growth-lead_0123456789abcdef.pdf');
  check('a deleted letter does not stand in for a missing one',
    findCaptureForReport(jds, 89, { companySlug: 'tesla', companyName: 'Tesla' }) === null);
  check('the same report resolves its own spelling',
    findCaptureForReport(jds, 89, { companyName: 'Tesa' })?.filename === '089-2026-12-09_tesa_growth-lead_0123456789abcdef.pdf');

  // Café: the two grammars disagree inside the word, not at its edge. The name
  // yields both spellings ("caf" from captureSlug, "cafe" from asciiFold), so a
  // report slug of `cafe` finds the capture named `caf`.
  writeCapture('090-2026-12-09_caf_growth-lead_0123456789abcdef.pdf');
  check('an accented letter inside the name resolves to the capture grammar spelling',
    findCaptureForReport(jds, 90, { companySlug: 'cafe', companyName: 'Café' })?.filename === '090-2026-12-09_caf_growth-lead_0123456789abcdef.pdf');
  writeCapture('091-2026-12-09_cafe_growth-lead_0123456789abcdef.pdf');
  check('the same name resolves a capture named with the folded spelling',
    findCaptureForReport(jds, 91, { companySlug: 'cafe', companyName: 'Café' })?.filename === '091-2026-12-09_cafe_growth-lead_0123456789abcdef.pdf');
  // The other direction is not symmetric: a name that never had the accent has one
  // spelling only, so it cannot claim the accented company's capture.
  check('an unaccented name does not claim the accented spelling',
    findCaptureForReport(jds, 90, { companySlug: 'cafe', companyName: 'Cafe' }) === null);

  // ── the name comes from the report format, not from frontmatter ─────────────
  // A report has no YAML frontmatter: it opens with `# Evaluation: {Company} —
  // {Role}` and ends with the Machine Summary fence, whose `company:` key is the
  // schema's own copy of the name (batch/batch-prompt.md). Reading a frontmatter
  // field would find nothing in a real report and quietly leave every accented
  // employer on slug-only matching.
  const report = (title, summary) => [
    title,
    '',
    '**Date:** 2026-12-09',
    '**Score:** 4.0/5',
    '',
    '## Job Description (archived verbatim)',
    'We are hiring.',
    '',
    ...(summary ? ['## Machine Summary', '', '```yaml', ...summary, '```', ''] : []),
  ].join('\n');
  const canonical = report('# Evaluation: Café — Barista', ['company: "Café"', 'role: "Barista"']);
  check('the Machine Summary names the company', companyNameFromReport(canonical) === 'Café');
  check('a report with no Machine Summary falls back to the Evaluation title',
    companyNameFromReport(report('# Evaluation: Zoë Café — Barista', null)) === 'Zoë Café');
  check('a report with neither yields no name',
    companyNameFromReport('no title and no summary here\n') === null);
  check('an unfilled template does not yield a name',
    companyNameFromReport(report('# Evaluation: {Company} — {Role}', ['company: "{company}"'])) === null);
  // CodeRabbit on #8903: a YAML comment is not part of the name. Keeping it made a
  // folded "orsted" report miss its own Ørsted capture and report a missing archive.
  check('a comment after the company is not part of the name',
    companyNameFromReport(report('# Evaluation: Backend — Ørsted', ['company: Ørsted # EU entity'])) === 'Ørsted');
  check('a quoted company keeps its comment character',
    companyNameFromReport(report('# Evaluation: Backend — Acme', ['company: "Acme #1 Corp"'])) === 'Acme #1 Corp');
  // The archived JD is pasted verbatim, so a posting can bring its own
  // "## Machine Summary" heading and YAML fence. The report's own block is the
  // last section; reading the first one returned the example's employer (#8903).
  {
    const archived = [
      '# Evaluation: Café — Barista',
      '',
      '**Date:** 2026-12-09',
      '',
      '## Job Description (archived verbatim)',
      'How to write a report:',
      '',
      '## Machine Summary',
      '',
      '```yaml',
      'company: "Acme"',
      'role: "Example"',
      '```',
      '',
      '## Machine Summary',
      '',
      '```yaml',
      'company: "Café"',
      'role: "Barista"',
      '```',
      '',
    ].join('\n');
    check('a Machine Summary the archived JD pasted in is not the report\'s',
      companyNameFromReport(archived) === 'Café', String(companyNameFromReport(archived)));
  }
  // The whole point of reading the name: the capture grammar wrote `caf` for
  // Café, and the report slug says `cafe`.
  writeCapture('092-2026-12-09_caf_barista_0123456789abcdef.pdf');
  const caféReport = canonical;
  check('a canonical report resolves the capture its own name was written from',
    findCaptureForReport(jds, 92, { companySlug: 'cafe', companyName: companyNameFromReport(caféReport) })?.filename === '092-2026-12-09_caf_barista_0123456789abcdef.pdf');
  check('with no name recorded, only the exact slug matches',
    findCaptureForReport(jds, 92, { companySlug: 'cafe', companyName: companyNameFromReport('no title and no summary here\n') }) === null);

  // archive-posting.mjs without --report writes `YYYY-MM-DD_company_...`. Its
  // year must not read as a report number, or report 2026 would resolve to
  // whatever company was captured that year.
  writeCapture('2026-11-27_kappa_head-of-growth_0123456789abcdef.pdf');
  check('a date-only capture is not report 2026', findCaptureForReport(jds, 2026) === null);
  writeCapture('2026-kappa-cmo.txt');
  check('a real 4-digit report prefix still matches beside a date-only capture',
    findCaptureForReport(jds, 2026)?.filename === '2026-kappa-cmo.txt');

  // ── robustness ─────────────────────────────────────────────────────────────
  check('missing jds dir returns null instead of throwing', findCaptureForReport(join(testDir, 'nope'), 64) === null);
  check('non-numeric report returns null', findCaptureForReport(jds, 'abc') === null);
} finally {
  rmSync(testDir, { recursive: true, force: true });
}

// CodeRabbit on #8903: the hand parser stopped at the second quote of an escaped
// pair, so `company: 'Café d''Or'` came back as `Café d` and the report missed
// the capture filed under the whole name. The value is read with the YAML parser
// the rest of the repo uses, so escapes, comments and quoting behave as written.
{
  const reportText = (title, summary) => [
    title,
    '',
    '**Date:** 2026-12-09',
    '**Score:** 4.0/5',
    '',
    '## Job Description (archived verbatim)',
    'We are hiring.',
    '',
    ...(summary ? ['## Machine Summary', '', '```yaml', ...summary, '```', ''] : []),
  ].join('\n');
  check('a YAML-escaped quote inside a company name survives',
    companyNameFromReport(reportText('# Evaluation: Barista — Café d’Or', ["company: 'Café d''Or'"])) === "Café d'Or");
  check('a doubled-quote escape inside a double-quoted name survives',
    companyNameFromReport(reportText('# Evaluation: Barista — Acme', ['company: "Acme \\"Labs\\" Inc"'])) === 'Acme "Labs" Inc');
}
