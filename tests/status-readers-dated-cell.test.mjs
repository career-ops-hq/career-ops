// A legacy Status cell can carry a date next to its state (`Applied 2026-08-03`,
// `Rejected, 2026-09-01`, `2026-10-01 Rejected`). The Notion export and the
// SQLite index must read it as the state it names, like the shared reader in
// tracker-utils.mjs does (#9264).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canonicalStatus } from '../plugins/notion/_notion.mjs';

test('the Notion export reads a dated status cell as its state', () => {
  assert.equal(canonicalStatus('Interview'), 'Interview');
  assert.equal(canonicalStatus('**Interview**'), 'Interview');
  assert.equal(canonicalStatus('Interview 2026-09-05'), 'Interview');
  assert.equal(canonicalStatus('Rejected (2026-10-01)'), 'Rejected');
  assert.equal(canonicalStatus('2026-10-01 Rejected'), 'Rejected');
  assert.equal(canonicalStatus('**Applied** - 2026-08-03'), 'Applied');
});

test('the Notion export still sends no status for a cell that names no state', () => {
  assert.equal(canonicalStatus('Maybe 2026-08-03'), null);
  assert.equal(canonicalStatus(''), null);
  assert.equal(canonicalStatus(undefined), null);
});
