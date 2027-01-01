// tests/helpers/pdf-instance.mjs: generate-pdf.mjs loaded for one workspace.
//
// generate-pdf.mjs resolves its workspace root and tracker path when it loads,
// so a test that imports it once cannot point it at another folder. Loading it
// under a query string gives each workspace its own copy of the module, with no
// child process.
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT } from '../helpers.mjs';

let copies = 0;

/**
 * Run `fn` with a copy of generate-pdf.mjs whose workspace is `root`.
 *
 * The path variables stay set until `fn` settles, because the module reads some
 * of them again on each call. They are process-wide: do not run two at once.
 *
 * @template T
 * @param {string} root - Workspace folder, holding config/ and data/.
 * @param {(pdf: typeof import('../../generate-pdf.mjs')) => T | Promise<T>} fn
 * @param {string} [script] - generate-pdf.mjs to load, for a suite with its own copy.
 * @returns {Promise<T>}
 */
export async function withPdfWorkspace(root, fn, script = join(ROOT, 'generate-pdf.mjs')) {
  const pinned = {
    CAREER_OPS_ROOT: root,
    CAREER_OPS_DATA_DIR: '',
    CAREER_OPS_TRACKER: join(root, 'data', 'applications.md'),
    CAREER_OPS_PROFILE: '',
    CAREER_OPS_PDF_INDEX: '',
    CAREER_OPS_PDF_SHARED: '',
  };
  const saved = Object.fromEntries(Object.keys(pinned).map((key) => [key, process.env[key]]));
  Object.assign(process.env, pinned);
  try {
    const url = `${pathToFileURL(script).href}?workspace=${++copies}`;
    return await fn(await import(url));
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
}
