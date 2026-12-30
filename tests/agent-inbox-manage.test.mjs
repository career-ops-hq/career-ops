// tests/agent-inbox-manage.test.mjs — reopen, delete, and clear-resolved
// subcommands on agent-inbox.mjs (locked, atomic, --expect-guarded).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { ROOT, NODE } from './helpers.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';

function withQueue(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'agent-inbox-manage-'));
  const inbox = join(dir, 'agent-inbox.md');
  const run = (...args) => spawnSync(NODE, [join(ROOT, 'agent-inbox.mjs'), ...args], {
    cwd: dir, encoding: 'utf-8', timeout: 30000,
    env: { ...process.env, CAREER_OPS_INBOX: inbox },
  });
  try {
    fn({ run, inbox, readLines: () => readFileSync(inbox, 'utf-8').split('\n').filter((l) => l.startsWith('- [')) });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('reopen reverts a resolved item back to pending and strips its result', () => {
  withQueue(({ run, readLines }) => {
    assert.equal(run('add', 'evaluate https://acme.example/jobs/1').status, 0);
    assert.equal(run('resolve', '1', '--result', 'scored 4.2').status, 0);
    assert.match(readLines()[0], /^- \[x\] .* → result: scored 4\.2$/);

    const r = run('reopen', '1', '--expect', 'Acme');
    assert.equal(r.status, 0, describeSpawn(r));
    assert.match(readLines()[0], /^- \[ \] .*evaluate https:\/\/acme\.example\/jobs\/1$/);
    assert.doesNotMatch(readLines()[0], /→ result:/);
  });
});

test('reopen fails if item is already pending or --expect mismatches', () => {
  withQueue(({ run, readLines }) => {
    assert.equal(run('add', 'evaluate https://acme.example/jobs/1').status, 0);
    const pendingRes = run('reopen', '1');
    assert.equal(pendingRes.status, 1);
    assert.match(pendingRes.stderr, /already pending/);

    assert.equal(run('resolve', '1').status, 0);
    const before = readLines();
    const mismatchRes = run('reopen', '1', '--expect', 'OtherCo');
    assert.equal(mismatchRes.status, 1);
    assert.match(mismatchRes.stderr, /does not contain --expect/);
    assert.deepEqual(readLines(), before);
  });
});

test('delete removes the targeted item and respects --expect', () => {
  withQueue(({ run, readLines }) => {
    assert.equal(run('add', 'task one').status, 0);
    assert.equal(run('add', 'task two').status, 0);

    const bad = run('delete', '1', '--expect', 'two');
    assert.equal(bad.status, 1);
    assert.equal(readLines().length, 2);

    const ok = run('delete', '1', '--expect', 'one');
    assert.equal(ok.status, 0, describeSpawn(ok));
    assert.equal(readLines().length, 1);
    assert.match(readLines()[0], /task two$/);

    const subFail = run('delete', '1', '--expect-exact', 'two');
    assert.equal(subFail.status, 1);
    assert.match(subFail.stderr, /does not match --expect-exact/);
    assert.equal(readLines().length, 1);

    const caseFail = run('delete', '1', '--expect-exact', 'Task two');
    assert.equal(caseFail.status, 1);
    assert.equal(readLines().length, 1);

    const exactOk = run('delete', '1', '--expect-exact', 'task two');
    assert.equal(exactOk.status, 0, describeSpawn(exactOk));
    assert.equal(readLines().length, 0);
  });
});

test('clear-resolved removes only resolved items and handles missing inbox', () => {
  withQueue(({ run, readLines }) => {
    const empty = run('clear-resolved');
    assert.equal(empty.status, 0, describeSpawn(empty));

    assert.equal(run('add', 'pending task').status, 0);
    assert.equal(run('add', 'done task').status, 0);
    assert.equal(run('resolve', '2', '--result', 'ok').status, 0);

    const res = run('clear-resolved');
    assert.equal(res.status, 0, describeSpawn(res));
    const lines = readLines();
    assert.equal(lines.length, 1);
    assert.match(lines[0], /pending task$/);
  });
});

test('reopen, delete, and clear-resolved reject unknown flags', () => {
  withQueue(({ run }) => {
    assert.equal(run('add', 'task one').status, 0);
    assert.equal(run('reopen', '1', '--bogus').status, 1);
    assert.equal(run('delete', '1', '--bogus').status, 1);
    assert.equal(run('clear-resolved', '--bogus').status, 1);
  });
});

test('add preserves internal tabs with --supersede and --expect-stamp guards identical requests by timestamp', () => {
  withQueue(({ run, inbox, readLines }) => {
    assert.equal(run('add', 'digest:\t5 overdue', '--supersede', 'digest:\t').status, 0);
    assert.equal(run('add', 'digest:\t3 overdue', '--supersede', 'digest:\t').status, 0);
    const lines = readLines();
    assert.equal(lines.length, 2);
    assert.match(lines[0], /^- \[x\] .*digest:\t5 overdue → result: superseded/);
    assert.match(lines[1], /^- \[ \] .*digest:\t3 overdue$/);

    writeFileSync(inbox, [
      '# Agent Inbox',
      '',
      '- [ ] 2026-12-05 06:00 — duplicate task',
      '- [ ] 2026-12-05 06:05 — duplicate task',
      '- [ ] unstamped task',
    ].join('\n') + '\n');

    const firstDelete = run('delete', '1', '--expect-exact', 'duplicate task', '--expect-stamp', '2026-12-05 06:00');
    assert.equal(firstDelete.status, 0, describeSpawn(firstDelete));

    const staleSecondDelete = run('delete', '1', '--expect-exact', 'duplicate task', '--expect-stamp', '2026-12-05 06:00');
    assert.equal(staleSecondDelete.status, 1);
    assert.match(staleSecondDelete.stderr, /does not match --expect-stamp/);
    assert.equal(readLines().length, 2);

    const unstampedDelete = run('delete', '2', '--expect-exact', 'unstamped task', '--expect-stamp', 'none');
    assert.equal(unstampedDelete.status, 0, describeSpawn(unstampedDelete));
    assert.equal(readLines().length, 1);
  });
});

// A request may itself contain "→ result:", for example one copied from an old
// inbox line. Only the last one on a resolved line is the result.
const MARKED = 'investigate → result: missing data in the Acme report';
const request = (line) => line.replace(/^- \[[ x]\] \d{4}-\d{2}-\d{2} \d{2}:\d{2} — /, '');

test('a request containing "→ result:" keeps its text and its result through resolve and reopen', () => {
  withQueue(({ run, readLines }) => {
    assert.equal(run('add', MARKED).status, 0);
    const pending = readLines()[0];

    assert.equal(run('resolve', '1', '--result', 'fixed the report').status, 0);
    assert.equal(request(readLines()[0]), `${MARKED} → result: fixed the report`);

    const r = run('reopen', '1');
    assert.equal(r.status, 0, describeSpawn(r));
    assert.equal(readLines()[0], pending);
  });
});

test('a request containing "→ result:" survives a resolve that gives no result', () => {
  for (const text of [MARKED, 'compare →Result: with last week']) {
    withQueue(({ run, readLines }) => {
      assert.equal(run('add', text).status, 0);
      const pending = readLines()[0];
      assert.equal(run('resolve', '1').status, 0);
      assert.equal(request(readLines()[0]), `${text} → result: done`);
      assert.equal(run('reopen', '1').status, 0);
      assert.equal(readLines()[0], pending);
    });
  }
  withQueue(({ run, readLines }) => {
    assert.equal(run('add', 'run a scan').status, 0);
    assert.equal(run('resolve', '1').status, 0);
    assert.equal(request(readLines()[0]), 'run a scan', 'an ordinary request gets nothing added');
  });
});

test('add --supersede says so on a request containing "→ result:"', () => {
  withQueue(({ run, readLines }) => {
    assert.equal(run('add', 'digest: → result: 3 open').status, 0);
    assert.equal(run('add', 'digest: 4 open', '--supersede', 'digest:').status, 0);
    assert.equal(request(readLines()[0]), 'digest: → result: 3 open → result: superseded by a newer item');
  });
});

test('a result containing "→ result:" is not read as part of the request', () => {
  withQueue(({ run, readLines }) => {
    assert.equal(run('add', 'run a scan').status, 0);
    const pending = readLines()[0];
    assert.equal(run('resolve', '1', '--result', '→ result: 3 new → Result: 1 kept').status, 0);
    assert.equal(request(readLines()[0]), 'run a scan → result: -> result: 3 new -> Result: 1 kept');
    assert.equal(run('reopen', '1').status, 0);
    assert.equal(readLines()[0], pending);
  });
});

test('--expect-exact on a resolved item takes the request up to its first or its last "→ result:"', () => {
  // An older web inbox page reads a resolved line up to the first one and sends that.
  for (const expected of ['investigate', MARKED]) {
    withQueue(({ run, readLines }) => {
      assert.equal(run('add', MARKED).status, 0);
      const pending = readLines()[0];
      assert.equal(run('resolve', '1', '--expect-exact', MARKED, '--result', 'fixed').status, 0);

      const wrong = run('reopen', '1', '--expect-exact', `${MARKED} → result: fixed`);
      assert.equal(wrong.status, 1);
      assert.match(wrong.stderr, /does not match --expect-exact/);

      const r = run('reopen', '1', '--expect-exact', expected);
      assert.equal(r.status, 0, describeSpawn(r));
      assert.equal(readLines()[0], pending);
      // Pending again, the whole text is the request.
      assert.equal(run('delete', '1', '--expect-exact', 'investigate').status, 1);
    });
  }
});

test('a line resolved by hand or by an earlier version still reopens to its request', () => {
  withQueue(({ run, inbox, readLines }) => {
    writeFileSync(inbox, [
      '- [x] 2026-12-05 06:00 — draft follow-up → result: sent',
      '- [X] no stamp →result:done',
      '- [x] 2026-12-05 06:10 — no result',
      '- [x] 2026-12-05 06:15 — a CRLF line → result: sent\r',
    ].join('\n') + '\n');
    for (const n of ['1', '2', '3', '4']) assert.equal(run('reopen', n).status, 0);
    assert.deepEqual(readLines(), [
      '- [ ] 2026-12-05 06:00 — draft follow-up',
      '- [ ] no stamp',
      '- [ ] 2026-12-05 06:10 — no result',
      '- [ ] 2026-12-05 06:15 — a CRLF line\r',
    ]);
  });
});
