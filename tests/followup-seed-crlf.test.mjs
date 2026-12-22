// tests/followup-seed-crlf.test.mjs: followup-seed.mjs on a CRLF follow-ups.md
// must write its pin lines with CRLF, not a bare LF after CRLF lines.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { replaceNextPin, clearNextPin } from '../followup-seed.mjs';

const HEAD = ['# Follow-up History', '', '| # | Date | Company | Role | Channel | Contact | Notes |', '|---|------|---------|------|---------|---------|-------|'];

function sandbox(t, eol, extra = []) {
  const dir = mkdtempSync(join(tmpdir(), 'co-seed-crlf-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10 }));
  const path = join(dir, 'follow-ups.md');
  writeFileSync(path, [...HEAD, ...extra, ''].join(eol));
  return { dir, path };
}

const opts = (sb, date) => ({ followupsPath: sb.path, lockDir: join(sb.dir, 'lock'), date });

test('a pin added to a CRLF follow-ups.md ends in CRLF', async (t) => {
  const sb = sandbox(t, '\r\n');
  await replaceNextPin(3, opts(sb, '2030-01-15'));
  const out = readFileSync(sb.path, 'utf8');
  assert.ok(out.endsWith('\r\n'));
  assert.equal(out.replace(/\r\n/g, '').includes('\n'), false, 'no bare LF left');
});

test('replacing a pin in a CRLF follow-ups.md keeps every line CRLF', async (t) => {
  const sb = sandbox(t, '\r\n');
  await replaceNextPin(3, opts(sb, '2030-01-15'));
  await replaceNextPin(3, opts(sb, '2030-02-01'));
  const out = readFileSync(sb.path, 'utf8');
  assert.equal(out.replace(/\r\n/g, '').includes('\n'), false, 'no bare LF left');
  assert.equal((out.match(/- next #3 /g) || []).length, 1);
  await clearNextPin(3, opts(sb, '2030-02-01'));
  assert.equal(readFileSync(sb.path, 'utf8'), [...HEAD, ''].join('\r\n'));
});

test('an LF follow-ups.md stays LF', async (t) => {
  const sb = sandbox(t, '\n');
  await replaceNextPin(3, opts(sb, '2030-01-15'));
  assert.equal(readFileSync(sb.path, 'utf8').includes('\r'), false);
});
