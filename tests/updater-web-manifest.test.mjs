/**
 * updater-web-manifest.test.mjs — reproduction for issue 3269.
 *
 * The web UI is a tracked release component, but apply's system manifest
 * does not contain web/. This test captures the missing manifest entry.
 * It is intentionally non-fixing: it should fail until a maintainer decides
 * that web/ belongs in the updater or that exclusion remains documented.
 */

import { SYSTEM_PATHS } from '../lib/update-manifest.mjs';
import { pass, fail } from './helpers.mjs';

console.log('\n🧪 Reproducing issue 3269: web/ in the updater manifest...');

const webEntries = SYSTEM_PATHS.filter((entry) => entry === 'web/' || entry.startsWith('web/'));
if (webEntries.length > 0) {
  pass(`SYSTEM_PATHS contains web/ coverage: ${JSON.stringify(webEntries)}`);
} else {
  fail('SYSTEM_PATHS contains no web/ entry, so apply never checks web/ out');
}
