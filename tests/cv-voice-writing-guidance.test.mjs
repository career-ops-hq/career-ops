// #10550: the writing guidance in modes/_writing.md must list every entry of
// cv-voice.mjs's BANNED_PHRASES, so the prompt tells the model about the same
// phrases the render-time gate rejects.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BANNED_PHRASES } from '../cv-voice.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const writing = readFileSync(join(ROOT, 'modes', '_writing.md'), 'utf8');

function clicheSection() {
  const start = writing.indexOf('### Avoid cliché phrases');
  assert.notEqual(start, -1, 'modes/_writing.md has an "Avoid cliché phrases" section');
  const rest = writing.slice(start + 3);
  const next = rest.search(/^#{2,3}\s/m);
  return next === -1 ? rest : rest.slice(0, next);
}

test('modes/_writing.md lists every BANNED_PHRASES entry', () => {
  const section = clicheSection();
  const missing = BANNED_PHRASES.filter((phrase) => !section.includes(`"${phrase}"`));
  assert.deepEqual(
    missing,
    [],
    `missing from modes/_writing.md §Avoid cliché phrases: ${missing.join(', ')}`,
  );
});
