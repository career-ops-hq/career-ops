import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mirrorWarnings } from '../cv-sync-check.mjs';

test('only explicitly mirrored values follow their named source', t => {
  const root = mkdtempSync(join(tmpdir(), 'career-mirrors-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'modes'));
  writeFileSync(join(root, 'cv.md'), 'Delivered 12 releases');
  writeFileSync(join(root, 'modes/_profile.md'), '`Delivered 10 releases` <!-- mirror: cv.md -->');
  writeFileSync(join(root, 'modes/_brief.md'), [
    'Remote `USD 100k` <!-- mirror: compensation.target_range -->',
    'Local contract: USD 90k',
  ].join('\n'));
  const warnings = mirrorWarnings(root, { compensation: { target_range: 'USD 110k' } });
  assert.equal(warnings.length, 2);
  assert.match(warnings[0], /_brief.md:1.*USD 100k.*USD 110k/);
  assert.match(warnings[1], /_profile.md:1.*cv.md/);
  writeFileSync(join(root, 'cv.md'), 'Delivered 10 releases');
  assert.deepEqual(mirrorWarnings(root, { compensation: { target_range: 'USD 100k' } }), []);
});
