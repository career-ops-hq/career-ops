import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SYSTEM_PATHS } from '../lib/update-manifest.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const updaterSource = readFileSync(join(ROOT, 'update-system.mjs'), 'utf8');
const applyStart = updaterSource.indexOf('async function apply() {');
const applyEnd = updaterSource.indexOf('\nfunction rollback(', applyStart);
const applyBody = updaterSource.slice(applyStart, applyEnd);
const managesWeb = SYSTEM_PATHS.some((path) => path === 'web/' || path.startsWith('web/'));
const warnsAboutWeb = /console\.(?:log|warn|error)\s*\([^)]*\bweb\//is.test(applyBody);

test('apply updates or warns about an existing web directory', () => {
  if (!existsSync(join(ROOT, 'web'))) return;
  assert.ok(
    managesWeb || warnsAboutWeb,
    'apply leaves an existing web/ directory pinned to its old version without warning',
  );
});
