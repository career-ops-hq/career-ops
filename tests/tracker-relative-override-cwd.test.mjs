// tests/tracker-relative-override-cwd.test.mjs: a relative CAREER_OPS_TRACKER
// names one file, whatever directory the process starts in.
//
// DATA_CONTRACT.md → "Tracker Path & Writes": a relative override resolves
// against the repository root in the CLI scripts, the web UI and the Go
// dashboard. Before that held, the CLI resolved it against cwd and the
// web against <checkout>/web, so the web UI read one tracker while set-status
// wrote another, with no error.
//
// Node and web are checked here from several working directories. The web leg
// runs the way the web UI runs: web/server.mjs pins cwd to web/ wherever it is
// launched from, and a deployment outside the checkout names it with
// CAREER_OPS_CODE_ROOT. The Go leg is
// dashboard/internal/data/repo_root_test.go
// (TestRelativeTrackerOverrideResolvesAgainstTheCheckoutFromAnyDepth).
import { pass, fail, ROOT, NODE } from './helpers.mjs';
import { execFileSync } from 'child_process';
import { mkdtempSync, rmSync } from 'fs';
import { isAbsolute, join } from 'path';
import { tmpdir } from 'os';
import { pathToFileURL } from 'url';
import { canonicalizeTrackerPath } from '../path-resolver.mjs';

console.log('\nRelative CAREER_OPS_TRACKER resolves against the checkout from any cwd');

const RELATIVE = 'data/applications.md';
// Canonical on both sides: the web resolver realpaths, the CLI's rawTrackerPath
// does not, and a symlinked data/ or checkout ancestor names one file two ways.
const want = canonicalizeTrackerPath(join(ROOT, RELATIVE));
const elsewhere = mkdtempSync(join(tmpdir(), 'career-ops-tracker-cwd-'));
const dataRoot = mkdtempSync(join(tmpdir(), 'career-ops-tracker-data-'));

function resolveFrom(cwd, modulePath, extraEnv = {}) {
  const url = pathToFileURL(join(ROOT, modulePath)).href;
  return execFileSync(NODE, ['-e',
    `import(${JSON.stringify(url)}).then(m => console.log(m.rawTrackerPath ? m.rawTrackerPath(${JSON.stringify(dataRoot)}) : m.resolveTrackerPath(${JSON.stringify(dataRoot)})))`,
  ], {
    cwd,
    encoding: 'utf-8',
    timeout: 30000,
    env: { ...process.env, CAREER_OPS_TRACKER: RELATIVE, CAREER_OPS_CODE_ROOT: '', ...extraEnv },
  }).trim();
}

try {
  const cases = [
    ...[elsewhere, ROOT, join(ROOT, 'web'), join(ROOT, 'dashboard')].map((cwd) => ({
      label: `CLI (path-resolver.mjs) from ${cwd === elsewhere ? 'outside the checkout' : `<checkout>${cwd.slice(ROOT.length)}`}`,
      got: resolveFrom(cwd, 'path-resolver.mjs'),
    })),
    { label: 'web UI (cwd pinned to web/ by server.mjs)', got: resolveFrom(join(ROOT, 'web'), 'web/src/lib/core/tracker-files.mjs') },
    {
      label: 'web UI outside the checkout with CAREER_OPS_CODE_ROOT',
      got: resolveFrom(elsewhere, 'web/src/lib/core/tracker-files.mjs', { CAREER_OPS_CODE_ROOT: ROOT }),
    },
  ];
  for (const { label, got } of cases) {
    // A relative answer would canonicalize against this process's cwd and could
    // match by accident, so it fails before any comparison.
    isAbsolute(got) && canonicalizeTrackerPath(got) === want
      ? pass(`${label}: ${RELATIVE} → <checkout>/${RELATIVE}`)
      : fail(`${label}: ${RELATIVE} resolved to ${got}, expected ${want}`);
  }
} finally {
  rmSync(elsewhere, { recursive: true, force: true });
  rmSync(dataRoot, { recursive: true, force: true });
}
