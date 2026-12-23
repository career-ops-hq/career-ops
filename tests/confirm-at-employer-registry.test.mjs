// tests/confirm-at-employer-registry.test.mjs — confirm-at-employer.mjs reads
// the employer registry (employers/boards) along with the guessed boards.
// No network and no shipped registry: a temp registry and injected listers.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registryBoards } from '../confirm-at-employer.mjs';

const boardsDir = mkdtempSync(join(tmpdir(), 'confirm-registry-'));
process.on('exit', () => rmSync(boardsDir, { recursive: true, force: true }));
const row = (ats, name, careers_url, extra = {}) => JSON.stringify({ ats, name, careers_url, ...extra });
function shard(ats, letter, lines) {
  mkdirSync(join(boardsDir, ats), { recursive: true });
  writeFileSync(join(boardsDir, ats, `${letter}.ndjson`), `${lines.join('\n')}\n`);
}
shard('breezy', 'a', [
  row('breezy', 'Acme Labs, Inc.', 'https://acme-hq.breezy.hr'),
  row('breezy', 'Acme Labs', 'https://old-acme.breezy.hr', { retired: true }),
  '{not json',
  row('breezy', '???', 'https://noname.breezy.hr'),
]);
shard('rippling', 'a', [row('rippling', 'Acme Labs', 'https://ats.rippling.com/acme-labs')]);
shard('greenhouse', 't', [row('greenhouse', 'themill', 'https://job-boards.greenhouse.io/themill')]);

test('registry: whole-name match; retired, excluded and corrupt rows skipped', () => {
  assert.deepEqual(registryBoards('Acme Labs', { boardsDir }), ['https://acme-hq.breezy.hr']);
});

test('registry: never a substring match', () => {
  assert.deepEqual(registryBoards('The MIL Corporation', { boardsDir }), []);
});

test('registry: a name that normalizes to nothing matches nothing', () => {
  assert.deepEqual(registryBoards('!!!', { boardsDir }), []);
});

test('registry: an unreadable registry gives no hint, not an error', () => {
  assert.deepEqual(registryBoards('Acme Labs', { boardsDir: join(boardsDir, 'absent') }), []);
});
