/**
 * lib/latex-bundle.mjs — what the LaTeX setup step prepares, and how it reports
 * a failure (#8904).
 *
 * Tectonic fetches its TeX bundle on the first compile, and that download is
 * the only network-dependent part of the LaTeX checks. When it shared a step
 * with the template checks, a slow fetch looked like a broken template: the
 * engine's per-compile budget ran out while it was still downloading, and the
 * job failed with a timeout that named neither cause (#8884, #8823).
 *
 * So the fetch gets its own step (`warm-latex-cache.mjs`) and this module holds
 * the parts of it a test can pin without an engine: which templates to warm,
 * how much time setup gets, the smallest payload that still loads every package
 * the template declares, and how to read a failure.
 */

/** Setup budget. Ten minutes is a slow network, not a slow template. */
export const DEFAULT_SETUP_TIMEOUT_MS = 10 * 60_000;

/**
 * The setup budget, overridable so a constrained runner can shrink it.
 *
 * The value must be a whole number of milliseconds: Node rejects a fractional
 * child-process timeout with ERR_OUT_OF_RANGE before the engine starts, which
 * would report a broken setup for an otherwise valid document. An unusable
 * value falls back to the default rather than throwing.
 */
export function setupTimeoutMs(env = process.env) {
  const raw = Number(env.LATEX_SETUP_TIMEOUT_MS);
  return Number.isInteger(raw) && raw > 0 ? raw : DEFAULT_SETUP_TIMEOUT_MS;
}

/**
 * The template variants to warm, by engine. The CJK template needs a XeTeX
 * engine, so pdflatex warms the standard one only and the CJK check reports its
 * own skip. No engine means nothing to warm: the caller reports the install
 * hint instead.
 */
export function setupVariants(engine) {
  if (engine === 'tectonic') return ['standard', 'cjk'];
  if (engine === 'pdflatex') return ['standard'];
  return [];
}

/**
 * The payload the warm-up builds with. Deliberately the smallest one that
 * still renders every section the template can carry, because the point is to
 * load the packages the preamble declares, not to exercise a template's
 * wording: a template bug must fail the check that reads the PDF, not the step
 * that prepares the engine.
 */
export function probePayload() {
  return {
    name: 'Setup Probe',
    contact_line: 'Toronto, ON | +1 416 555 0100',
    email: { url: 'probe@example.com', display: 'probe@example.com' },
    linkedin: { url: 'https://www.linkedin.com/in/probe', display: 'linkedin.com/in/probe' },
    github: { url: 'https://github.com/probe', display: 'github.com/probe' },
    education: [{
      institution: 'Setup University',
      location: 'Toronto, ON',
      degree: 'BSc Computer Science',
      dates: '2014 - 2018',
      coursework: ['Algorithms'],
    }],
    experience: [{
      company: 'Setup Co',
      role: 'Engineer',
      location: 'Remote',
      dates: '2019 - Present',
      bullets: ['Prepared the TeX bundle for the template checks'],
    }],
    projects: [{
      name: 'Setup Tools',
      context: 'Go, Postgres',
      dates: '2023',
      url: 'https://example.com/probe',
      bullets: ['Built the setup probe'],
    }],
    awards: [{ title: 'Setup Prize', org: 'ACME', year: '2022' }],
    skills: [{ category: 'Languages', items: 'C, Go, SQL' }],
  };
}

// What the engine says when the network, rather than the template, is the
// problem. Tectonic prints "error: failed to download ..." for a bundle fetch
// and "! ..." for a TeX error, so the TeX markers are checked first: a document
// that does not parse is a template problem whatever else the log holds.
// The `m` flag matters: execFileSync prefixes the engine's stderr with
// "Command failed: <command>", so `! LaTeX Error` is never at the start of the
// whole string. Without it a missing package fell through to `unknown`, whose
// advice points away from the template.
const TEX_ERROR_RE = /^!\s|^!\s*LaTeX Error|Undefined control sequence|Missing \\begin\{document\}|Emergency stop|Fatal error occurred/im;
const NETWORK_ERROR_RE = /failed to download|error:\s*.*download|could not resolve|couldn't resolve|ENOTFOUND|EAI_AGAIN|getaddrinfo|ECONNREFUSED|ECONNRESET|EHOSTUNREACH|network is unreachable|connection (?:refused|reset|timed out)|TLS|SSL|certificate|HTTP (?:4|5)\d\d|too many requests|temporarily unavailable/i;
const TIMEOUT_ERROR_RE = /ETIMEDOUT|ESOCKETTIMEDOUT|timed out|timeout|killed|SIGTERM/i;

/**
 * Classify an engine failure from its output: 'tex' when the document itself
 * did not compile, 'network' when the bundle could not be fetched, 'timeout'
 * when the engine was stopped without saying why, 'unknown' otherwise.
 */
export function classifySetupFailure(output) {
  const text = String(output ?? '');
  if (TEX_ERROR_RE.test(text)) return 'tex';
  if (NETWORK_ERROR_RE.test(text)) return 'network';
  if (TIMEOUT_ERROR_RE.test(text)) return 'timeout';
  return 'unknown';
}

/** One line a maintainer can act on, for a classified setup failure. */
export function setupFailureAdvice(kind, { timeoutMs = DEFAULT_SETUP_TIMEOUT_MS } = {}) {
  const minutes = Math.round(timeoutMs / 60_000);
  if (kind === 'network') {
    return `The TeX bundle could not be downloaded. This is the network, not the template: retry the job, or check that the engine can reach its bundle server (the download has ${minutes} minutes).`;
  }
  if (kind === 'tex') {
    return 'The template preamble does not compile. This is a template problem, not the network: the check that reads the PDF reports the same error with the template name.';
  }
  if (kind === 'timeout') {
    return `The engine was stopped after ${minutes} minutes without a TeX error. Check the output above: a stalled download needs a retry, a huge document needs LATEX_SETUP_TIMEOUT_MS raised.`;
  }
  return 'The engine failed without a TeX error or a download error. The output above is the whole record.';
}
