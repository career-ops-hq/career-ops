import { readFileSync } from 'fs';
import { join } from 'path';
import { SYSTEM_PATHS } from '../lib/update-manifest.mjs';
import { extractArrayFromSource } from '../update-system.mjs';
import { pass, fail, ROOT } from './helpers.mjs';

console.log('\nupdater — existing web installs are updated or notified');

const webPackage = 'web/package.json';
const source = readFileSync(join(ROOT, 'update-system.mjs'), 'utf8');
const deliveryPaths = [...SYSTEM_PATHS, ...extractArrayFromSource(source, 'BOOTSTRAP_PATHS')];
const included = deliveryPaths.some((entry) => (
  entry.endsWith('/') ? webPackage.startsWith(entry) : entry === webPackage
));
const applyStart = source.indexOf('async function apply()');
const apply = applyStart < 0 ? '' : source.slice(applyStart);
const notice = /console\.(?:log|warn|error)\s*\([^;]*web\/[^;]*(?:not updated|not included|unchanged|stale|manual|omitted)/is.test(apply);

if (included || notice) {
  pass('existing web installs are covered by the updater or an explicit notice');
} else {
  fail('apply() neither includes web/package.json in SYSTEM_PATHS nor warns that web/ will remain unchanged');
}
