// tests/agent-inbox-line-separator.test.mjs — text pasted from a web page or a
// document can hold the invisible line breaks U+2028 and U+2029. An item with
// one was saved, then left out of `list`, and later items moved up a number.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { ROOT, NODE } from './helpers.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const BREAKS = ['\u2028', '\u2029'];

function withQueue(fn, content) {
  const dir = mkdtempSync(join(tmpdir(), 'agent-inbox-separator-'));
  const inbox = join(dir, 'agent-inbox.md');
  if (content !== undefined) writeFileSync(inbox, content);
  const ok = (...args) => {
    const r = spawnSync(NODE, [join(ROOT, 'agent-inbox.mjs'), ...args], {
      cwd: dir, encoding: 'utf-8', timeout: 30000,
      env: { ...process.env, CAREER_OPS_INBOX: inbox },
    });
    assert.equal(r.status, 0, describeSpawn(r));
    return r.stdout;
  };
  try {
    fn({ ok, read: () => readFileSync(inbox, 'utf-8') });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('add and resolve save an invisible line break as a space', () => {
  for (const br of BREAKS) {
    withQueue(({ ok, read }) => {
      ok('add', `ask about Globex${br}before Friday`);
      ok('add', 'prepare Initech');
      assert.match(ok('list'), / 1\. \[ \] .* — ask about Globex before Friday\n 2\. \[ \] .* — prepare Initech\n/);
      ok('resolve', '1', '--expect', 'Globex', `--result=sent ${br} today`);
      assert.match(ok('list', '--all'), / 1\. \[x\] .* — ask about Globex before Friday → result: sent today\n/);
      assert.doesNotMatch(read(), /[\u2028\u2029]/);
    });
  }
});

test('an item already saved with an invisible line break is listed and can be handled', () => {
  for (const br of BREAKS) {
    const pending = `ask about Globex${br}before Friday`;
    const saved = [
      `- [x] 2026-12-05 06:00 — evaluate Acme → result: scored 4.2${br}applied`,
      `- [ ] 2026-12-05 06:01 — ${pending}`,
      '- [ ] 2026-12-05 06:02 — prepare Initech',
      '',
    ].join('\n');
    withQueue(({ ok, read }) => {
      assert.equal(ok('list', '--all').match(/^ \d\. \[[ x]\]/gm).length, 3);
      assert.equal(read(), saved, 'listing leaves the file alone');

      // The web page sends the request and stamp it read back as the guards.
      const guards = [`--expect-exact=${pending}`, '--expect-stamp=2026-12-05 06:01'];
      ok('resolve', '2', ...guards, '--result=sent');
      assert.equal(read(), saved.replace(`- [ ] 2026-12-05 06:01 — ${pending}`, `- [x] 2026-12-05 06:01 — ${pending} → result: sent`));
      ok('reopen', '2', ...guards);
      assert.equal(read(), saved);
      ok('delete', '2', ...guards);
      ok('reopen', '1', '--expect-exact=evaluate Acme');
      assert.equal(read(), '- [ ] 2026-12-05 06:00 — evaluate Acme\n- [ ] 2026-12-05 06:02 — prepare Initech\n');
    }, saved);
  }
});
