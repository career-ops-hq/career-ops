// tests/remember-cli-crlf.test.mjs: remember-cli.mjs on a CRLF .env must write
// the new line with CRLF, not a bare LF after CRLF lines.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rememberCli } from '../remember-cli.mjs';

function envAfter(t, before) {
  const dir = mkdtempSync(join(tmpdir(), 'co-remember-crlf-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10 }));
  writeFileSync(join(dir, '.env'), before);
  rememberCli(dir, 'claude');
  return readFileSync(join(dir, '.env'), 'utf8');
}

test('a CRLF .env keeps CRLF and replaces the old CLI line', (t) => {
  const out = envAfter(t, 'FOO=1\r\nCAREER_OPS_CLI=old\r\nBAR=2\r\n');
  assert.equal(out, 'FOO=1\r\nBAR=2\r\nCAREER_OPS_CLI=claude\r\n');
});

test('an LF .env stays LF', (t) => {
  assert.equal(envAfter(t, 'FOO=1\nCAREER_OPS_CLI=old\n'), 'FOO=1\nCAREER_OPS_CLI=claude\n');
});
