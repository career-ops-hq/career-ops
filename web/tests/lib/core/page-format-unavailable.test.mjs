// web/tests/lib/core/page-format-unavailable.test.mjs — a core that cannot be
// loaded must not read as "the profile states nothing".
//
// `readPageFormatSetting` answers `{ setting: null }` both when the profile
// states no page format and when the core module could not be loaded, and the
// run route turns a null stance into "the agent's pick wins". So a user whose
// profile says `auto` on an install with an unreadable core silently got the
// agent's sheet with no warning at all. The reader now reports the failure and
// the resolver says it, which is what these cases pin.
//
// Run:  node --test tests/lib/core/page-format-unavailable.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readPageFormatSetting, resolveRenderPageFormat } from '../../../src/lib/core/page-format.mjs';

const CORE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const MISSING_CORE = path.join(CORE, '.no-such-core-checkout');

// The last case drives the REAL core module, which imports js-yaml through
// lib/yaml-document.mjs. A web-only install (web-ci.yml runs `npm ci` in web/
// alone) has the file and not its dependency, so probe importability rather than
// existence, as page-format-core.test.mjs does.
let coreUsable = true;
try {
  await import(path.join(CORE, 'lib', 'page-format.mjs'));
} catch {
  coreUsable = false;
}
const needsCore = { skip: coreUsable ? false : "the core's lib/page-format.mjs cannot be loaded here" };

test('an unloadable core is reported by the reader, not swallowed', async () => {
  const result = await readPageFormatSetting(MISSING_CORE, path.join(MISSING_CORE, 'profile.yml'));
  assert.equal(result.setting, null, 'no stance could be read');
  assert.equal(result.coreUnavailable, true, 'and the reader says why');
});

test('the render says the profile was never read, and which sheet it used', async () => {
  const declared = await resolveRenderPageFormat(MISSING_CORE, {
    setting: null,
    declared: 'a4',
    coreUnavailable: true,
  });
  assert.equal(declared.format, 'a4');
  assert.equal(declared.warnings.length, 1);
  assert.match(declared.warnings[0], /page_format in your profile was not read/);
  assert.match(declared.warnings[0], /the a4 the agent declared/);
  // The path the reader tried is named, so a broken install is locatable.
  assert.ok(declared.warnings[0].includes(MISSING_CORE), 'the warning names the core path it tried');

  const fallback = await resolveRenderPageFormat(MISSING_CORE, {
    setting: null,
    declared: null,
    coreUnavailable: true,
  });
  assert.equal(fallback.format, 'letter');
  assert.match(fallback.warnings.join(' '), /the letter default/);
});

test('the auto warning names the core it could not load', async () => {
  const auto = await resolveRenderPageFormat(MISSING_CORE, { setting: 'auto', declared: null, country: 'DE' });
  assert.equal(auto.format, 'letter');
  assert.match(auto.warnings[0], /the core module could not be loaded from/);
  assert.ok(auto.warnings[0].includes(MISSING_CORE), 'the warning names the core path it tried');
});

test('a readable core that states nothing keeps its quiet path', needsCore, async () => {
  const result = await resolveRenderPageFormat(CORE, { setting: null, declared: 'a4', coreUnavailable: false });
  assert.equal(result.format, 'a4');
  assert.deepEqual(result.warnings, [], 'no core failure, no warning about one');
});
