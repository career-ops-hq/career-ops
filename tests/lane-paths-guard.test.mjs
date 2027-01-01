// tests/lane-paths-guard.test.mjs — no consumer builds the pipeline inbox,
// scan-history, follow-ups or contacts path itself (#9088).
//
// path-resolver.mjs owns these four paths (resolvePipelinePath, scanHistoryPath,
// followupsPath, contactsPath), the web mirrors them in
// web/src/lib/core/lane-paths.mjs and the dashboard in
// dashboard/internal/data/lane_paths.go. Each consumer used to join the
// filename onto a root of its own choosing, so with CAREER_OPS_PIPELINE,
// CAREER_OPS_SCAN_HISTORY, CAREER_OPS_FOLLOWUPS or CAREER_OPS_TRACKER set, a
// writer and a reader named different files. A new site that does it again is
// the next one to split a lane.
//
// Lexical, like the profile-path guard in web-profile-path-parity.test.mjs:
// comment lines are skipped, and a filename inside prose (a log line, a usage
// text, a prompt) is not a path. What counts:
//   - the bare filename as an argument of join()/resolve()/filepath.Join(),
//     across lines;
//   - a whole-string `data/<filename>` literal anywhere;
//   - `$VAR/<filename>` or `$VAR/data/<filename>` in a shell script;
//   - a direct read of a lane variable, which is resolving it by hand.

import { pass, fail, ROOT } from './helpers.mjs';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const NAMES = ['pipeline.md', 'scan-history.tsv', 'follow-ups.md', 'contacts.tsv'];
const NAME = NAMES.map((n) => n.replace('.', '\\.')).join('|');
const LANE_VARS = 'CAREER_OPS_PIPELINE|CAREER_OPS_SCAN_HISTORY|CAREER_OPS_FOLLOWUPS';

const RULES = [
  // join(root, 'data', 'pipeline.md'), path.join(dir(x), "follow-ups.md"),
  // filepath.Join(root, "data", "scan-history.tsv"): one level of nested call
  // allowed between the parentheses, newlines included.
  ['joins the filename onto a root', new RegExp(`\\b(?:join|resolve|Join)\\s*\\((?:[^()]|\\([^()]*\\))*?(['"\`])(?:${NAME})\\1`, 'g')],
  ['names a data/ path literal', new RegExp(`(['"\`])(?:\\./)?data/(?:${NAME})\\1`, 'g')],
  ['joins the filename onto a shell variable', new RegExp(`\\$\\{?\\w+\\}?/(?:data/)?(?:${NAME})\\b`, 'g')],
  ['reads a lane variable directly', new RegExp(`(?:\\benv(?:\\.|\\[['"])|Getenv\\(")(?:${LANE_VARS})(?![A-Z_])`, 'g')],
];

// The resolvers themselves.
const RESOLVERS = new Set([
  'path-resolver.mjs',
  'web/src/lib/core/lane-paths.mjs',
  'dashboard/internal/data/lane_paths.go',
]);

// Each entry still has to match, so one cannot outlive its reason.
const ALLOWED = new Map([
  ['backup.mjs', 'CONTACT_FILES lists files inside the data root that --include-contacts copies; it resolves no ledger'],
  ['.github/scripts/architecture-diagrams.mjs', 'the diagram labels the default inbox data/pipeline.md'],
]);

/** Blank comment lines, keeping line numbers. */
function code(text) {
  return text.split('\n').map((line) => (/^\s*(?:\/\/|\/\*|\*|#)/.test(line) ? '' : line)).join('\n');
}

/** Every hand-built lane path in `text`: [{ line, rule, snippet }]. */
export function handBuilt(text) {
  const src = code(text);
  const hits = [];
  for (const [rule, re] of RULES) {
    for (const m of src.matchAll(re)) {
      const line = src.slice(0, m.index).split('\n').length;
      hits.push({ line, rule, snippet: m[0].replace(/\s+/g, ' ').slice(0, 120) });
    }
  }
  return hits;
}

console.log('\nlane paths — the detector');

const BAD = [
  ["path.join(careerOpsRoot(), 'data', 'pipeline.md')", 'join with a nested call'],
  ['join(\n  dirname(trackerPath),\n  "follow-ups.md",\n)', 'a join across lines'],
  ['filepath.Join(careerOpsPath, "scan-history.tsv")', 'a Go join'],
  ["const CONTACTS = 'data/contacts.tsv';", 'a data/ literal'],
  ['cat "$ROOT/data/follow-ups.md"', 'a shell path'],
  ['const f = process.env.CAREER_OPS_SCAN_HISTORY || x;', 'a direct env read'],
  ["const f = env['CAREER_OPS_FOLLOWUPS'];", 'a bracketed env read'],
  ['os.Getenv("CAREER_OPS_PIPELINE")', 'a Go env read'],
];
for (const [snippet, label] of BAD) {
  if (handBuilt(snippet).length > 0) pass(`flags ${label}`);
  else fail(`missed ${label}: ${JSON.stringify(snippet)}`);
}

const GOOD = [
  ["console.log('No pipeline.md found — nothing to sync.');", 'a log line'],
  ["add('pipeline.md', read(resolvePipelinePath(root)));", 'a source label'],
  ['// reads data/follow-ups.md beside the tracker', 'a comment'],
  ["join(root, 'data', 'active-interviews.md')", 'another file'],
  ["'modes/pipeline.md'", 'a mode file'],
  ['process.env.CAREER_OPS_PIPELINE_LOCK', 'a longer variable name'],
];
for (const [snippet, label] of GOOD) {
  const hits = handBuilt(snippet);
  if (hits.length === 0) pass(`leaves ${label} alone`);
  else fail(`flagged ${label}: ${JSON.stringify(hits)}`);
}

console.log('\nlane paths — no consumer builds one itself');

const files = execFileSync(
  'git',
  ['ls-files', '--cached', '--others', '--exclude-standard', '--', '*.mjs', '*.js', '*.cjs', '*.ts', '*.tsx', '*.go', '*.sh'],
  { cwd: ROOT, encoding: 'utf8' },
).split('\n').filter(Boolean)
  .filter((f) => !/^(?:tests|web\/tests)\/|\.test\.|_test\.go$|^test-all\.mjs$/.test(f))
  .filter((f) => !RESOLVERS.has(f))
  .filter((f) => existsSync(join(ROOT, f)));

const offenders = [];
const allowedHit = new Set();
for (const file of files) {
  const hits = handBuilt(readFileSync(join(ROOT, file), 'utf8'));
  if (hits.length === 0) continue;
  if (ALLOWED.has(file)) { allowedHit.add(file); continue; }
  for (const hit of hits) offenders.push(`${file}:${hit.line} ${hit.rule}: ${hit.snippet}`);
}

if (files.length > 100) pass(`scanned ${files.length} source files`);
else fail(`scanned only ${files.length} source files; the file list is wrong`);

if (offenders.length === 0) pass('no consumer joins a lane filename onto a root or reads a lane variable itself');
else fail(`build these through path-resolver.mjs (web: lane-paths.mjs, dashboard: lane_paths.go):\n    ${offenders.join('\n    ')}`);

for (const [file, reason] of ALLOWED) {
  if (allowedHit.has(file)) pass(`allowed: ${file} (${reason})`);
  else fail(`${file} no longer builds a lane path; remove it from ALLOWED`);
}
