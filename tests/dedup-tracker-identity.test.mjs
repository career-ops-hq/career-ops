// dedup-tracker.mjs: which rows are one application. It deletes the rows it
// merges, so the cases that must stay apart matter most (#947).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const SCRIPT = join(dirname(dirname(fileURLToPath(import.meta.url))), 'dedup-tracker.mjs');

/** Dedups rows given as [num, company, role, score, status, report, via]; returns a lookup of what is left. */
function dedup(t, rows) {
  const root = mkdtempSync(join(tmpdir(), 'dedup-identity-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const tracker = join(root, 'applications.md');
  writeFileSync(tracker, [
    '# Applications Tracker', '',
    '| # | Date | Company | Via | Role | Score | Status | PDF | Report | Notes |',
    '|---|------|---------|-----|------|-------|--------|-----|--------|-------|',
    ...rows.map(([num, company, role, score, status = 'Evaluated', report = num, via = '—']) =>
      `| ${num} | 2026-03-01 | ${company} | ${via} | ${role} | ${score}/5 | ${status} | ❌ | [${report}](../reports/${report}-x.md) | — |`),
    '',
  ].join('\n'));
  const result = spawnSync(process.execPath, [SCRIPT], {
    cwd: root, encoding: 'utf8', timeout: 30000,
    env: { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_DATA_DIR: '', CAREER_OPS_TRACKER: tracker, CAREER_OPS_FOLLOWUPS: '' },
  });
  assert.equal(result.status, 0, describeSpawn(result));
  const left = readFileSync(tracker, 'utf8').split('\n').filter((line) => /^\| \d/.test(line)).map((line) => line.split('|').map((cell) => cell.trim()));
  return (company, role) => left
    .filter((cells) => cells[3].startsWith(company) && cells[5] === role)
    .map((cells) => `#${cells[1]} ${cells[3]}${cells[4] === '—' ? '' : ` via ${cells[4]}`} ${cells[6]} ${cells[7]}`);
}

test('rows merge on an exact title only, and never over an application in progress', (t) => {
  const left = dedup(t, [
    [21, 'Acme', 'Full Stack Engineer, Foundation', '3.9', 'Applied'],
    [22, 'Acme', 'Full Stack Engineer, Guarded Releases', '4.3'],
    [23, 'Acme', 'Staff Software Engineer, API', '4.0'],
    [24, 'Acme', 'Staff Software Engineer, SDK', '4.2'],
    [25, 'Acme', 'Product Engineer, Growth', '3.8'],
    [26, 'Acme', 'Product Engineer, Growth', '4.0'],
    [27, 'Acme', 'Solutions Engineer, Revenue', '3.0', 'Applied'],
    [28, 'Acme', 'Solutions Engineer, Revenue', '4.6'],
    // One number and one title is the same application, whatever its status.
    [29, 'Acme', 'Data Engineer, Search', '3.1', 'Applied'],
    [29, 'Acme', 'Data Engineer, Search', '4.1', 'Evaluated', 30],
    // The fuzzy matcher scored these two titles 0.6 and one was deleted.
    [31, 'Cohere', 'Software Engineer, Data Infrastructure', '3.4'],
    [32, 'Cohere', 'Senior Software Engineer, Agent Infrastructure', '4.0'],
    [33, 'Cohere', 'Senior Software Engineer, Agent Infrastructure', '3.7'],
    [34, 'HiredCo', 'Platform Engineer', '3.8', 'Hired'],
    [35, 'HiredCo', 'Platform Engineer', '4.2'],
    // An old merge bug gave two applications one number. The number is not proof.
    [36, 'NumCo', 'Data Engineer', '3.9', 'Applied'],
    [36, 'NumCo', 'ML Engineer', '4.5', 'Evaluated', 37],
  ]);
  assert.deepEqual(left('Acme', 'Full Stack Engineer, Foundation'), ['#21 Acme 3.9/5 Applied']);
  assert.deepEqual(left('Acme', 'Full Stack Engineer, Guarded Releases'), ['#22 Acme 4.3/5 Evaluated']);
  assert.deepEqual(left('Acme', 'Staff Software Engineer, API'), ['#23 Acme 4.0/5 Evaluated']);
  assert.deepEqual(left('Acme', 'Staff Software Engineer, SDK'), ['#24 Acme 4.2/5 Evaluated']);
  assert.deepEqual(left('Acme', 'Product Engineer, Growth'), ['#26 Acme 4.0/5 Evaluated']);
  assert.deepEqual(left('Acme', 'Solutions Engineer, Revenue'), ['#27 Acme 3.0/5 Applied', '#28 Acme 4.6/5 Evaluated']);
  assert.deepEqual(left('Acme', 'Data Engineer, Search'), ['#29 Acme 4.1/5 Applied']);
  assert.deepEqual(left('Cohere', 'Software Engineer, Data Infrastructure'), ['#31 Cohere 3.4/5 Evaluated']);
  assert.deepEqual(left('Cohere', 'Senior Software Engineer, Agent Infrastructure'), ['#32 Cohere 4.0/5 Evaluated']);
  assert.deepEqual(left('HiredCo', 'Platform Engineer'), ['#34 HiredCo 3.8/5 Hired', '#35 HiredCo 4.2/5 Evaluated']);
  assert.deepEqual(left('NumCo', 'Data Engineer'), ['#36 NumCo 3.9/5 Applied']);
  assert.deepEqual(left('NumCo', 'ML Engineer'), ['#36 NumCo 4.5/5 Evaluated']);
});

test('companies and agencies keep their identity in any script', (t) => {
  // An [a-z0-9] key is empty for a Japanese name, so two employers, or two
  // agencies for an unnamed one, were merged and a row was deleted (#2393, #2429).
  const left = dedup(t, [
    [61, '?', 'Backend Engineer, Payments', '4.0', 'Evaluated', 61, 'リクルート'],
    [62, '?', 'Backend Engineer, Payments', '4.1', 'Evaluated', 62, 'パーソル'],
    [63, '?', 'Frontend Engineer, Checkout', '3.8'],
    [64, '?', 'Frontend Engineer, Checkout', '4.2', 'Evaluated', 64, 'リクルート'],
    [65, '?', 'Data Engineer, Warehouse', '3.5', 'Evaluated', 65, 'リクルート'],
    [66, '?', 'Data Engineer, Warehouse', '4.4', 'Evaluated', 66, 'リクルート'],
    [71, 'アクメ株式会社', 'Backend Engineer', '4.2'],
    [72, 'グロベックス合同会社', 'Backend Engineer', '3.0'],
    [73, 'Acme (Inc.)', 'Data Engineer', '3.1'],
    [74, 'Acme Inc', 'Data Engineer', '4.5'],
    [75, 'Globex', 'Platform Engineer', '3.9'],
    [76, 'Globant', 'Platform Engineer', '4.0'],
  ]);
  assert.deepEqual(left('?', 'Backend Engineer, Payments'), ['#61 ? via リクルート 4.0/5 Evaluated', '#62 ? via パーソル 4.1/5 Evaluated'], 'two agencies');
  assert.deepEqual(left('?', 'Frontend Engineer, Checkout'), ['#63 ? 3.8/5 Evaluated', '#64 ? via リクルート 4.2/5 Evaluated'], 'no agency and an agency');
  assert.deepEqual(left('?', 'Data Engineer, Warehouse'), ['#66 ? via リクルート 4.4/5 Evaluated'], 'one agency twice');
  assert.deepEqual(left('', 'Backend Engineer'), ['#71 アクメ株式会社 4.2/5 Evaluated', '#72 グロベックス合同会社 3.0/5 Evaluated'], 'two Japanese companies');
  assert.deepEqual(left('Acme', 'Data Engineer'), ['#74 Acme Inc 4.5/5 Evaluated'], 'one company, punctuated differently');
  assert.deepEqual(left('', 'Platform Engineer'), ['#75 Globex 3.9/5 Evaluated', '#76 Globant 4.0/5 Evaluated'], 'two companies that start alike');
});
