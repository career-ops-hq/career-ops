import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ROOT } from './helpers.mjs';

// Only the header uses a legacy layout. The writable rows are ordinary pipe
// rows, with Score before Role. Falling back to fixed positions swaps them.
const header = '| # | Date | Company | Score | Role | Status | PDF | Report | Notes |';
const separator = '|---|---|---|---|---|---|---|---|---|';
const backend = '| 1 | 2026-10-01 | Acme | 4.2/5 | Backend Engineer | Evaluated | ❌ | — | first |';
const data = '| 2 | 2026-10-02 | Acme | 4.2/5 | Data Engineer | Evaluated | ❌ | — | second |';
const repost = '| 3 | 2026-10-03 | Acme | 4.7/5 | Backend Engineer | Evaluated | ✅ | — | repost |';

function dedup(t, input, ...args) {
  const root = mkdtempSync(join(tmpdir(), 'dedup-header-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const tracker = join(root, 'applications.md');
  writeFileSync(tracker, input);
  const stdout = execFileSync(process.execPath, [join(ROOT, 'dedup-tracker.mjs'), ...args], {
    cwd: root, encoding: 'utf8',
    env: { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_TRACKER: tracker },
  });
  return { stdout, contents: readFileSync(tracker, 'utf8') };
}

for (const [layout, heading] of [
  ['plain', header],
  ['indented', `  ${header}`],
  ['tab-separated', '|#\tDate\tCompany\tScore\tRole\tStatus\tPDF\tReport\tNotes|'],
]) {
  test(`${layout} header keeps different roles with equal scores`, t => {
    const input = [heading, separator, backend, data, ''].join('\n');
    assert.equal(dedup(t, input).contents, input);
  });

  test(`${layout} header merges the same role into its higher-scored row`, t => {
    const input = [heading, separator, backend, repost, ''].join('\r\n');
    const kept = '| 3 | 2026-10-03 | Acme | 4.7/5 | Backend Engineer | Evaluated | ✅ | — | repost; first |';
    assert.equal(dedup(t, input).contents, [heading, separator, kept, ''].join('\r\n'));
  });
}

test('dry-run selects the real duplicate without writing the tracker', t => {
  const input = [`  ${header}`, separator, backend, data, repost, ''].join('\n');
  const { contents, stdout } = dedup(t, input, '--dry-run');
  assert.equal(contents, input);
  assert.match(stdout, /Remove #1 .*kept #3/);
  assert.doesNotMatch(stdout, /Remove #2/);
});

test('an indented example above a plain tracker does not change its column order', t => {
  const example = '    | # | Date | Company | Role | Score | Status | PDF | Report | Notes |';
  const input = [example, '', header, separator, backend, data, ''].join('\n');
  assert.equal(dedup(t, input).contents, input);
});

const headerless = [
  '| 1 | 2026-10-01 | Acme | Backend Engineer | 4.2/5 | Evaluated | ❌ | — | first |',
  '| 2 | 2026-10-02 | Acme | Data Engineer | 4.2/5 | Evaluated | ❌ | — | second |',
];
for (const [where, lines] of [
  ['after', [...headerless, '', `    ${header}`, separator]],
  ['before', [`    ${header}`, ...headerless]],
]) {
  test(`an example ${where} a headerless tracker cannot swap its columns`, t => {
    const input = [...lines, ''].join('\n');
    assert.equal(dedup(t, input).contents, input);
  });
}
