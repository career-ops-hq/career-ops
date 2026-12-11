// tests/web-page-format-core-unavailable.test.mjs — a core that cannot be
// loaded must not read as "the profile states nothing".
//
// `readPageFormatSetting` answers `{ setting: null }` both when the profile
// states no page format and when the core module could not be loaded, and the
// run route turns a null stance into "the agent's pick wins". So a user whose
// profile says `auto` on an install with an unreadable core silently got the
// agent's sheet with no warning at all. The reader now reports the failure and
// the resolver says it, which is what these cases pin.
//
// Run: node test-all.mjs --only web-page-format-core-unavailable.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT } from './helpers.mjs';

const CORE = join(ROOT, 'web', 'src', 'lib', 'core', 'page-format.mjs');
const hasWeb = existsSync(CORE);
const skip = hasWeb ? false : 'web/ is not in this checkout';
const load = async () => (hasWeb ? import(pathToFileURL(CORE).href) : {});
const MISSING_CORE = join(ROOT, '.no-such-core-checkout');

test('an unloadable core is reported by the reader, not swallowed', { skip }, async () => {
  const { readPageFormatSetting } = await load();
  const result = await readPageFormatSetting(MISSING_CORE, join(MISSING_CORE, 'profile.yml'));
  assert.equal(result.setting, null, 'no stance could be read');
  assert.equal(result.coreUnavailable, true, 'and the reader says why');
});

test('the render says the profile was never read, and which sheet it used', { skip }, async () => {
  const { resolveRenderPageFormat } = await load();
  const declared = await resolveRenderPageFormat(MISSING_CORE, {
    setting: null,
    declared: 'a4',
    coreUnavailable: true,
  });
  assert.equal(declared.format, 'a4');
  assert.equal(declared.warnings.length, 1);
  assert.match(declared.warnings[0], /page_format in your profile was not read/);
  assert.match(declared.warnings[0], /the a4 the agent declared/);

  const fallback = await resolveRenderPageFormat(MISSING_CORE, {
    setting: null,
    declared: null,
    coreUnavailable: true,
  });
  assert.equal(fallback.format, 'letter');
  assert.match(fallback.warnings.join(' '), /the letter default/);
});

test('a readable core that states nothing keeps its quiet path', { skip }, async () => {
  const { resolveRenderPageFormat } = await load();
  const result = await resolveRenderPageFormat(ROOT, { setting: null, declared: 'a4', coreUnavailable: false });
  assert.equal(result.format, 'a4');
  assert.deepEqual(result.warnings, [], 'no core failure, no warning about one');
});
