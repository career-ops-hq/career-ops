import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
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
  const { stdout, stderr, status } = spawnSync(process.execPath, [join(ROOT, 'dedup-tracker.mjs'), ...args], {
    cwd: root, encoding: 'utf8',
    env: {
      ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_TRACKER: tracker,
      CAREER_OPS_FOLLOWUPS: join(root, 'follow-ups.md'),
    },
  });
  assert.equal(status, 0, stderr);
  return { stdout, stderr, contents: readFileSync(tracker, 'utf8') };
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

  test(`${layout} header without Notes keeps both reports`, t => {
    const input = [
      heading.replace('| Notes |', '|').replace('\tNotes|', '|'), '|---|---|---|---|---|---|---|---|',
      backend.replace('— | first', '[41](reports/041-first.md)'),
      repost.replace('— | repost', '[43](reports/043-repost.md)'), '',
    ].join('\n');
    for (const args of [['--dry-run'], []]) {
      const { contents, stdout, stderr } = dedup(t, input, ...args);
      assert.equal(contents, input);
      assert.doesNotMatch(stdout, /Remove #|notes merged/);
      assert.match(stderr, /no Notes column/i);
    }
  });
}

test('without Notes, rows with the same report or no extra report still merge', t => {
  const top = [header.replace('| Notes |', '|'), '|---|---|---|---|---|---|---|---|'];
  const report = '[41](reports/041-first.md)';
  const kept = repost.replace('— | repost', report);
  for (const donor of [report, '—']) {
    const input = [...top, backend.replace('— | first', donor), kept, ''].join('\n');
    assert.equal(dedup(t, input).contents, [...top, kept, ''].join('\n'));
  }
});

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

// Discarded loses to Evaluated, so the higher-scored row takes the other row's
// status and is rewritten. These check that only its Status cell changes.
test('a status promotion keeps the notes of a row with no closing pipe', t => {
  const top = ['| # | Date | Company | Role | Score | Status | PDF | Report | Notes |', separator];
  const input = [...top,
    '| 50 | 2026-02-01 | Globex | Widget Engineer | 4.5/5 | Discarded | ❌ | — | keep me',
    '| 51 | 2026-02-02 | Globex | Widget Engineer | 3.0/5 | Evaluated | ❌ | — | — |', ''].join('\n');
  const [, , kept, ...rest] = dedup(t, input).contents.split('\n');
  assert.match(kept, /^\| 50 \| 2026-02-01 \| Globex \| Widget Engineer \| 4\.5\/5 \| Evaluated \| ❌ \| — \| keep me/);
  assert.deepEqual(rest, ['']);
});

test('a status promotion finds the Status cell past a Location column', t => {
  const top = ['| # | Date | Company | Role | Location | Score | Status | PDF | Report | Notes |', '|---|---|---|---|---|---|---|---|---|---|'];
  const input = [...top,
    '| 60 | 2026-02-01 | Globex | Widget Engineer | Berlin | 4.5/5 | Discarded | ❌ | — | keep me |',
    '| 61 | 2026-02-02 | Globex | Widget Engineer | Berlin | 3.0/5 | Evaluated | ❌ | — | — |', ''].join('\n');
  const [, , kept, ...rest] = dedup(t, input).contents.split('\n');
  assert.match(kept, /^\| 60 \| 2026-02-01 \| Globex \| Widget Engineer \| Berlin \| 4\.5\/5 \| Evaluated \| ❌ \| — \| keep me/);
  assert.deepEqual(rest, ['']);
});
