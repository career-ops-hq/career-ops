// The suggestion line tells the user where to copy a do-not-apply row, and the
// gate reads CAREER_OPS_BLOCKLIST before CAREER_OPS_BLACKLIST
// (lib/blocklist-path.mjs). Without that stated, a user with both set copies
// the row into the file the gate ignores and nothing filters.
//
// Run: node --test tests/rejection-latency-override-wording.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = (path) => readFileSync(new URL(path, import.meta.url), 'utf-8');

test('the printed suggestion heading states which override wins', () => {
  assert.match(
    source('../rejection-latency.mjs'),
    /CAREER_OPS_BLOCKLIST when it is set \(it wins when both are set\), otherwise CAREER_OPS_BLACKLIST when that is set/,
  );
});

test('both mode instructions carry the same precedence', () => {
  for (const path of ['../modes/followup.md', '../modes/interview-redflag.md']) {
    assert.match(
      source(path),
      /`CAREER_OPS_BLOCKLIST` when it is set, which wins over `CAREER_OPS_BLACKLIST` when both are set/,
      path,
    );
  }
});
