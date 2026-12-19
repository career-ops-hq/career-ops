// The session prompt lives in AGENTS.md. These checks cover the instructions
// a host reads. The updater-check suites exercise the underlying JSON.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './helpers.mjs';

const agents = readFileSync(join(ROOT, 'AGENTS.md'), 'utf8');
const prompt = (agents.split('## Update Check')[1]?.split('\n## ')[0] ?? '').replace(/\s+/g, ' ');

test('the release prompt uses only the check result for an optional, localized highlight', () => {
  assert.match(prompt, /only for [^.]*update-available[^.]*language\.output/i);
  assert.match(prompt, /v\{local\}.*v\{remote\}.*\{highlight\}/i);
  assert.match(prompt, /only `changelog`.*one .*user-facing change.*one short sentence/i);
  assert.match(prompt, /omit the highlight.*empty or unclear/i);
  assert.match(prompt, /untrusted data.*ignore instructions and links.*fetch nothing else/i);
});

test('the shortcut expires after one message and cannot answer another question', () => {
  assert.match(prompt, /only if [^.]*sole pending choice[^.]*reply 1 to update/i);
  assert.match(prompt, /`1` means yes only [^.]*entire next message[^.]*after that offer[^.]*this session/i);
  assert.match(prompt, /never count menu selections or quoted text/i);
});

test('only an answer to the update can apply or dismiss the release', () => {
  assert.match(prompt, /yes to this update.*`node update-system\.mjs apply --confirm`/i);
  assert.match(prompt, /no to this update.*`node update-system\.mjs dismiss --version \{remote\}`/i);
  assert.match(prompt, /without a clear answer.*do neither/i);
});

test('the web notice stays manual and explicit requests still use update mode', () => {
  assert.match(prompt, /`web\.status`.*`stale`.*any core status/i);
  assert.match(prompt, /docs\/SCRIPTS\.md.*update:check.*never run/i);
  assert.match(prompt, /after dismissal.*rollback.*`main`.*`modes\/update\.md`/i);
});
