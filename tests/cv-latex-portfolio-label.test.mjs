// tests/cv-latex-portfolio-label.test.mjs — the header's portfolio link.
//
// The portfolio is one {{PORTFOLIO_BLOCK}} slot (email, LinkedIn and GitHub
// each have a URL placeholder and a display placeholder of their own), so the
// builder assembly is the only place the link's label is decided.
//
// When the payload has no display text the label falls back to the URL. That
// fallback used to be the SANITIZED URL run through escapeLatex() a second
// time: sanitizeUrl() has already turned `&` into `\&` for the link target, so
// `https://example.com/?a=1&b=2` rendered a label reading
// `...\textbackslash{}\&b=2` — a stray backslash on the page. One escaping per
// value: the sanitized URL in the target, the raw URL text-escaped once for
// the label.
//
// End-to-end through the real builder and the shipped template, because
// build-cv-latex.mjs exports nothing.
import { pass, fail, ROOT, NODE, run, lastRunFailure } from './helpers.mjs';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

console.log('\nbuild-cv-latex — the portfolio link label');

const URL_WITH_QUERY = 'https://example.com/?a=1&b=2';

function payload(portfolio) {
  return {
    page_format: 'letter',
    name: 'Portfolio Label',
    contact_line: 'Berlin, Germany',
    summary: 'Summary.',
    portfolio,
    experience: [{
      company: 'Corp',
      role: 'Engineer',
      location: 'Remote',
      dates: '2024 - Present',
      bullets: ['Shipped things.'],
    }],
    projects: [{
      name: 'Proj',
      context: 'Python',
      dates: '2024',
      bullets: ['Built it.'],
    }],
    education: [{ institution: 'Uni', degree: 'BSc', dates: '2019' }],
    skills: [{ category: 'Core', items: 'Python' }],
  };
}

function build(dir, name, data) {
  const input = join(dir, `${name}.json`);
  const output = join(dir, `${name}.tex`);
  writeFileSync(input, JSON.stringify(data));
  const status = run(NODE, [join(ROOT, 'build-cv-latex.mjs'), input, output]);
  if (status === null || !existsSync(output)) {
    const f = lastRunFailure();
    fail(`build-cv-latex.mjs produced no .tex for ${name} (exit ${f?.status}) - ${(f?.stderr || '').trim().split('\n').pop()}`);
    return null;
  }
  return readFileSync(output, 'utf-8');
}

// The label sits in the \underline{...} that follows the globe icon of the
// portfolio block, so a match cannot come from the email/linkedin/github
// contact rows above it.
function portfolioLabel(tex) {
  const at = tex.indexOf('\\faGlobe');
  if (at === -1) return null;
  const m = tex.slice(at).match(/\\underline\{([^}]*)\}/);
  return m ? m[1] : null;
}

const dir = mkdtempSync(join(tmpdir(), 'cv-latex-portfolio-'));
try {
  const urlOnly = build(dir, 'url-only', payload({ url: URL_WITH_QUERY }));
  if (urlOnly === null) {
    // build() already reported the failure.
  } else {
    const label = portfolioLabel(urlOnly);
    const expectedLabel = 'https://example.com/?a=1\\&b=2';
    label === expectedLabel
      ? pass('a URL used as the label is text-escaped exactly once')
      : fail(`the portfolio label was ${JSON.stringify(label)}, expected ${JSON.stringify(expectedLabel)}`);
    !String(label).includes('textbackslash')
      ? pass('the label carries no re-escaped backslash')
      : fail(`the label re-escaped the sanitized URL: ${JSON.stringify(label)}`);
    urlOnly.includes(`\\href{${expectedLabel}}`)
      ? pass('the link target is the sanitized URL, escaped once')
      : fail('the portfolio link target is not the sanitized URL');
  }

  const withDisplay = build(dir, 'display', payload({ url: URL_WITH_QUERY, display: 'example.com & notes' }));
  if (withDisplay === null) {
    // build() already reported the failure.
  } else {
    const label = portfolioLabel(withDisplay);
    label === 'example.com \\& notes'
      ? pass('an explicit display text wins over the URL fallback and is escaped once')
      : fail(`the portfolio label was ${JSON.stringify(label)}, expected "example.com \\\\& notes"`);
  }

  const noPortfolio = build(dir, 'none', payload(undefined));
  if (noPortfolio === null) {
    // build() already reported the failure.
  } else {
    !noPortfolio.includes('\\faGlobe')
      ? pass('a payload without a portfolio renders no portfolio block')
      : fail('a payload without a portfolio still renders the portfolio block');
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
