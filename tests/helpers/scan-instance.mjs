// tests/helpers/scan-instance.mjs — a copy of scan.mjs bound to a test's own
// data root, without a child process.
//
// scan.mjs resolves its data paths once, when it is imported, and test-all runs
// the discovered suites in one process, so a plain import may already hold the
// paths of another root. A query string gives this caller its own evaluation of
// the module. Every CAREER_OPS_* variable is cleared while it loads: a path
// override (CAREER_OPS_SCAN_HISTORY and its siblings) outranks CAREER_OPS_ROOT
// and would send fixture rows to the developer's real file.
import { realpathSync } from 'node:fs';
import { isAbsolute, relative } from 'node:path';

let instances = 0;

const overrides = () => Object.keys(process.env).filter((key) => key.toUpperCase().startsWith('CAREER_OPS_'));

// The tracker path comes back through realpath, and a temp folder can sit behind
// a symlink (/var on macOS), so both spellings of the root count.
const isInside = (root, file) => [root, realpathSync(root)].some((base) => {
  const rel = relative(base, file);
  return !rel.startsWith('..') && !isAbsolute(rel);
});

/** @param {string} root - The data root this copy reads and writes. */
export async function importScanAt(root) {
  const saved = Object.fromEntries(overrides().map((key) => [key, process.env[key]]));
  for (const key of Object.keys(saved)) delete process.env[key];
  process.env.CAREER_OPS_ROOT = root;
  try {
    const scan = await import(`../../scan.mjs?data-root=${++instances}`);
    for (const name of ['DATA_ROOT', 'PORTALS_PATH', 'SCAN_HISTORY_PATH', 'PIPELINE_PATH', 'APPLICATIONS_PATH']) {
      if (!isInside(root, scan[name])) throw new Error(`scan.mjs ${name} is outside the test root: ${scan[name]}`);
    }
    return scan;
  } finally {
    for (const key of overrides()) delete process.env[key];
    Object.assign(process.env, saved);
  }
}
