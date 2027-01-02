// tests/required-tools-declared.test.mjs — every suite that launches a real
// Chromium declares it, so some CI job fails when the browser is missing (#5758).
//
// The tool-suites CI job runs the browser suites with the browser required, so a
// missing Chromium fails there instead of skipping. It finds them by the
// declaration in tests/required-tools.mjs, not by a list. A new suite that
// launches Chromium and skips its own way (a bare warn(), a node:test `skip`)
// would never be selected, and its check would again run on no CI job; this
// suite fails instead, naming it.
//
// web/'s suites run in Web CI instead, which also requires the browser (#9834).
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { spawnSync } from 'child_process';
import { pass, fail, ROOT, NODE, stripJsComments, codeMask, isCodeRange } from './helpers.mjs';
import { listTree } from '../lib/walk-tree.mjs';
import { REQUIRED_TOOL_ENV, declaresTool } from './required-tools.mjs';

console.log('\nrequired tools — browser suites declare the browser (#5758)');

const TESTS_DIR = join(ROOT, 'tests');

// Suites that launch Chromium on purpose where none can start: the launch is
// the thing under test, so there is nothing to require.
const EXEMPT = new Map([
  ['doctor-chromium-launch-error.test.mjs', 'launches against an empty PLAYWRIGHT_BROWSERS_PATH to read the error doctor reports'],
]);

const LAUNCHES_CHROMIUM = /\bchromium\.(?:launch|executablePath)\s*\(/;

const rel = (f) => f.slice(TESTS_DIR.length + 1).replace(/\\/g, '/');
const suites = listTree(TESTS_DIR, { match: /\.test\.mjs$/ })
  // The Playwright visual suite runs in its own job, which always has a browser.
  .filter((f) => !rel(f).startsWith('cv-visual/'));

let selected = 0;
for (const f of suites) {
  const name = rel(f);
  const src = stripJsComments(readFileSync(f, 'utf-8'));
  if (!LAUNCHES_CHROMIUM.test(src) || EXEMPT.has(name)) continue;
  if (declaresTool(src, 'browser')) {
    selected++;
    pass(`${name} launches Chromium and declares the browser`);
  } else fail(`${name} launches Chromium but never calls toolRequired('browser') or toolUnavailable('browser', …), so the tool-suites job's --needs browser run skips it and its check runs on no CI job — see tests/required-tools.mjs`);
}
for (const [name] of EXEMPT) {
  if (suites.some((f) => rel(f) === name)) continue;
  fail(`EXEMPT lists ${name}, which no longer exists — drop the entry`);
}
if (selected >= 8) pass(`--needs browser selects ${selected} Chromium suites`);
else fail(`--needs browser selects only ${selected} Chromium suites; the 8 from #5758 should all declare the browser`);

// web/'s suites. liveServerSkip() counts only where web/tests/browser-suites.mjs
// looks, <name>.browser.test.mjs directly in web/tests/lib: anywhere else the
// suite skips on every CI job. toolUnavailable() never counts, because nothing
// reads its counter under plain `node --test`.
const WEB_TESTS_DIR = join(ROOT, 'web', 'tests');
const RUN_WITH_SERVER = /^lib\/[^/]+\.browser\.test\.mjs$/;

// codeMask, not stripJsComments: a route glob such as "**/api/**" holds a
// comment opener, and stripping from there drops the launches after it.
function callsInCode(src, re) {
  const calls = [...src.matchAll(new RegExp(re.source, 'g'))];
  if (calls.length === 0) return false;
  const mask = codeMask(src);
  return calls.some((m) => isCodeRange(mask, m.index, m.index + m[0].indexOf('(')));
}

/** 'none' when the suite launches no browser, else 'declared' or 'undeclared'. */
function webBrowserUse(name, src) {
  if (!callsInCode(src, LAUNCHES_CHROMIUM)) return 'none';
  if (callsInCode(src, /\bliveServerSkip\(/)) return RUN_WITH_SERVER.test(name) ? 'declared' : 'undeclared';
  return callsInCode(src, /\btoolRequired\(\s*['"]browser['"]/) ? 'declared' : 'undeclared';
}

if (!existsSync(join(ROOT, 'web', 'package.json'))) {
  pass('no web/ in this checkout, so no web suites to check');
} else if (!existsSync(WEB_TESTS_DIR)) {
  fail('web/ has no tests/ folder, so its browser suites cannot be checked');
} else {
  let launching = 0;
  const undeclared = [];
  for (const f of listTree(WEB_TESTS_DIR, { match: /\.test\.mjs$/ })) {
    const name = f.slice(WEB_TESTS_DIR.length + 1).replace(/\\/g, '/');
    const use = webBrowserUse(name, readFileSync(f, 'utf-8'));
    if (use !== 'none') launching++;
    if (use === 'undeclared') undeclared.push(name);
  }
  for (const name of undeclared) {
    fail(`web/tests/${name} launches Chromium without declaring it. Call toolRequired('browser') where the launch fails. If the suite needs a running web server, name it web/tests/lib/<name>.browser.test.mjs and call liveServerSkip(...) instead: see tests/required-tools.mjs and web/tests/helpers/live-server.mjs`);
  }
  if (undeclared.length === 0) pass(`all ${launching} web suites that launch Chromium declare the browser`);
  // Suites moved to a launcher this pattern misses would leave nothing to check.
  if (launching >= 10) pass(`found ${launching} web suites that launch Chromium`);
  else fail(`found only ${launching} web suites that launch Chromium; there were 65 when this check was added`);
}

// Joined, so the first pass does not read this file as a suite that launches.
const LAUNCH = ['await chromium', 'launch({ channel: "chrome" });'].join('.');
for (const [label, name, src, expected] of [
  ['toolRequired', 'lib/a.test.mjs', `${LAUNCH} if (toolRequired("browser")) throw err;`, 'declared'],
  ['liveServerSkip in a suite the runner starts', 'lib/a.browser.test.mjs', `liveServerSkip("A_URL"); ${LAUNCH}`, 'declared'],
  ['liveServerSkip in any other suite', 'lib/a.test.mjs', `liveServerSkip("A_URL"); ${LAUNCH}`, 'undeclared'],
  ['liveServerSkip in a folder the runner does not read', 'lib/sub/a.browser.test.mjs', `liveServerSkip("A_URL"); ${LAUNCH}`, 'undeclared'],
  ['liveServerSkip in a lib folder below another', 'sub/lib/a.browser.test.mjs', `liveServerSkip("A_URL"); ${LAUNCH}`, 'undeclared'],
  ['both calls where no server is started', 'lib/a.test.mjs', `liveServerSkip("A_URL"); ${LAUNCH} toolRequired("browser");`, 'undeclared'],
  ['toolRequired for another tool', 'lib/a.test.mjs', `${LAUNCH} toolRequired("latex");`, 'undeclared'],
  ['toolUnavailable', 'lib/a.test.mjs', `${LAUNCH} toolUnavailable("browser", "x");`, 'undeclared'],
  ['a declaration in a comment', 'lib/a.test.mjs', `${LAUNCH} // toolRequired("browser")`, 'undeclared'],
  ['liveServerSkip in a comment', 'lib/a.browser.test.mjs', `${LAUNCH} // liveServerSkip("A_URL")`, 'undeclared'],
  ['no declaration', 'lib/a.test.mjs', LAUNCH, 'undeclared'],
  ['a launch after a route glob', 'lib/a.test.mjs', `page.route("**/api/**"); ${LAUNCH} page.route("**/*");`, 'undeclared'],
  ['a launch in a comment and a real one', 'lib/a.test.mjs', `// ${LAUNCH}\n${LAUNCH}`, 'undeclared'],
  ['a launch only in a comment', 'lib/a.test.mjs', `// ${LAUNCH}`, 'none'],
]) {
  const use = webBrowserUse(name, src);
  if (use === expected) pass(`web suite with ${label}: ${expected}`);
  else fail(`web suite with ${label}: expected ${expected}, got ${use}`);
}

// The selector reads code, not comments.
if (!declaresTool(stripJsComments("// toolUnavailable('browser', 'x')\n"), 'browser')
  && declaresTool("toolUnavailable('browser', `x`)", 'browser')
  && declaresTool("skip: !toolRequired('latex') && 'no engine'", 'latex')
  && !declaresTool("toolRequired('latex')", 'browser')) {
  pass('declaresTool matches a call for that tool only, and not one in a comment');
} else {
  fail('declaresTool matched a comment, or a call for another tool');
}

// A call that names a tool the registry lacks throws, and it throws on the
// branch meant to report the skip. The suite then fails on every machine that
// lacks the tool instead of warning, and passes wherever the tool is present,
// CI included. cv-header-title-pdf-text.test.mjs shipped that way with
// toolUnavailable('pdftotext', …).
const TOOL_CALL = /\btool(?:Required|Unavailable)\(\s*['"`]([^'"`]+)['"`]/g;
const unknownCalls = [];
for (const f of listTree(TESTS_DIR, { match: /\.mjs$/ })) {
  for (const [, tool] of stripJsComments(readFileSync(f, 'utf-8')).matchAll(TOOL_CALL)) {
    if (!Object.hasOwn(REQUIRED_TOOL_ENV, tool)) unknownCalls.push(`${rel(f)} names "${tool}"`);
  }
}
if (unknownCalls.length === 0) pass(`every toolRequired/toolUnavailable call names a registered tool (${Object.keys(REQUIRED_TOOL_ENV).join(', ')})`);
else for (const c of unknownCalls) fail(`${c}, which tests/required-tools.mjs does not register, so that call throws instead of skipping`);

// Every tool has a declaration pattern, and only a listed tool is one: the name
// reaches these helpers from `--needs` on the command line.
const missingPattern = Object.keys(REQUIRED_TOOL_ENV).filter((tool) => {
  try { declaresTool('', tool); return false; } catch { return true; }
});
if (missingPattern.length === 0) pass('every tool in REQUIRED_TOOL_ENV has a declaration pattern');
else fail(`no declaration pattern for: ${missingPattern.join(', ')} — add it to DECLARATION_RE in tests/required-tools.mjs`);
const notTools = ['constructor', '__proto__', 'toString', 'browser.*'].filter((name) => {
  try { declaresTool('', name); return true; } catch { return false; }
});
if (notTools.length === 0) pass('declaresTool refuses names that are not listed tools');
else fail(`declaresTool accepted: ${notTools.join(', ')}`);

// toolUnavailable: a warning normally, a failure when the tool is required.
function countsUnder(env) {
  const r = spawnSync(NODE, ['--input-type=module', '-e', `
    const { toolUnavailable, results } = await import(${JSON.stringify(new URL('./helpers.mjs', import.meta.url).href)});
    toolUnavailable('browser', 'probe');
    process.stdout.write('COUNTS' + JSON.stringify(results()));
  `], { cwd: ROOT, encoding: 'utf-8', env: { ...process.env, [REQUIRED_TOOL_ENV.browser]: env } });
  const m = (r.stdout || '').match(/COUNTS(\{.*\})/);
  return m ? JSON.parse(m[1]) : { error: r.stderr || r.stdout };
}
const relaxed = countsUnder('');
const strict = countsUnder('1');
if (relaxed.warnings === 1 && relaxed.failed === 0) pass('toolUnavailable warns where the browser is optional');
else fail(`toolUnavailable without ${REQUIRED_TOOL_ENV.browser}: ${JSON.stringify(relaxed)}`);
if (strict.failed === 1 && strict.warnings === 0) pass(`toolUnavailable fails under ${REQUIRED_TOOL_ENV.browser}=1`);
else fail(`toolUnavailable with ${REQUIRED_TOOL_ENV.browser}=1: ${JSON.stringify(strict)}`);

// An unknown tool is a usage error, never a run of nothing that reads as green.
const bad = spawnSync(NODE, [join(ROOT, 'test-all.mjs'), '--needs', 'chromium'], { cwd: ROOT, encoding: 'utf-8', timeout: 60_000 });
if (bad.status === 1 && /--needs takes a comma-separated list of: browser, latex/.test(bad.stdout)) pass('test-all --needs refuses an unknown tool');
else fail(`test-all --needs chromium: exit ${bad.status}, ${JSON.stringify((bad.stdout || '').slice(-300))}`);
