import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadYaml } from '../lib/yaml-document.mjs';
import { describeSpawn, exitedNonZero } from './helpers/describe-spawn.mjs';

const SCRIPT = fileURLToPath(new URL('../debrief-sync.mjs', import.meta.url));
const SENTENCE = 'On-site relocation is not possible';
const SUMMARY = '## Machine Summary\n\n```yaml\ncompany: "Northwind"\nrole: "Platform Engineer"\nscore: 4.2\nfinal_decision: "Apply"\nhard_stops: []\n```\n';

function fixture(report) {
  const root = mkdtempSync(join(tmpdir(), 'debrief-fenced-summary-'));
  mkdirSync(join(root, 'data'));
  mkdirSync(join(root, 'reports'));
  const tracker = join(root, 'data/applications.md');
  const reportPath = join(root, 'reports/007-northwind.md');
  writeFileSync(tracker, [
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
    '|---|---|---|---|---|---|---|---|---|',
    '| 7 | 2026-01-05 | Northwind | Platform Engineer | 4.2/5 | Interview | — | [7](reports/007-northwind.md) | screen done |',
    '',
  ].join('\n'));
  writeFileSync(reportPath, report);
  return { root, tracker, reportPath };
}

function run(root) {
  return spawnSync(process.execPath, [SCRIPT, '--app', '7', '--dealbreaker', SENTENCE], {
    encoding: 'utf8',
    env: {
      ...process.env,
      CAREER_OPS_ROOT: root,
      CAREER_OPS_DATA_DIR: '',
      CAREER_OPS_TRACKER: '',
      CAREER_OPS_FOLLOWUPS: '',
      CAREER_OPS_PROFILE: '',
    },
  });
}

for (const outer of ['````', '~~~']) {
  const example = `${outer}markdown\n${SUMMARY}${outer}\n\n`;
  test(`dealbreaker updates the real summary after a ${outer} example`, () => {
    const prefix = '# Evaluation: Northwind\n\n## Reference example\n\n' + example;
    const f = fixture(prefix + SUMMARY);
    try {
      const result = run(f.root);
      assert.equal(result.status, 0, result.stderr);
      const actual = readFileSync(f.reportPath, 'utf8');
      assert.equal(actual.slice(0, prefix.length), prefix, 'example must remain byte-for-byte unchanged');
      const body = actual.slice(prefix.length).match(/```yaml\n([\s\S]*?)\n```/)[1];
      const summary = loadYaml(body);
      assert.equal(summary.final_decision, 'Skip');
      assert.deepEqual(summary.hard_stops, [SENTENCE]);
      assert.equal(summary.score, 4.2);
      assert.match(readFileSync(f.tracker, 'utf8'), /Dealbreaker: On-site relocation is not possible/);
      assert.equal(run(f.root).status, 0);
      assert.equal(readFileSync(f.reportPath, 'utf8'), actual, 'repeat must be idempotent');
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });

  for (const heading of ['', '## Machine Summary\n\n']) {
    test(`an example inside ${outer} is not a report summary (section: ${Boolean(heading)})`, () => {
      const original = '# Evaluation: Northwind\n\n' + heading + example;
      const f = fixture(original);
      try {
        const tracker = readFileSync(f.tracker, 'utf8');
        const result = run(f.root);
        assert.ok(exitedNonZero(result), describeSpawn(result, 'missing real summary must fail'));
        assert.match(result.stderr, /no Machine Summary YAML/);
        assert.equal(readFileSync(f.reportPath, 'utf8'), original);
        assert.equal(readFileSync(f.tracker, 'utf8'), tracker);
      } finally {
        rmSync(f.root, { recursive: true, force: true });
      }
    });
  }
}

test('dealbreaker rewrites a CRLF summary and keeps CRLF', () => {
  const original = ('# Evaluation: Northwind\n\n' + SUMMARY).replace(/\n/g, '\r\n');
  const f = fixture(original);
  try {
    const result = run(f.root);
    assert.equal(result.status, 0, result.stderr);
    const actual = readFileSync(f.reportPath, 'utf8');
    assert.doesNotMatch(actual, /[^\r]\n/, 'every line keeps its CR');
    const summary = loadYaml(actual.match(/```yaml\r\n([\s\S]*?)\r\n```/)[1]);
    assert.equal(summary.final_decision, 'Skip');
    assert.deepEqual(summary.hard_stops, [SENTENCE]);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

// The replacement inode has to keep the report's mode, or an owner-only report
// becomes readable by other local users.
test('the rewritten report keeps its owner-only mode', { skip: process.platform === 'win32' ? 'POSIX mode bits are not meaningful on Windows' : false }, () => {
  const f = fixture('# Evaluation: Northwind\n\n' + SUMMARY);
  try {
    chmodSync(f.reportPath, 0o600);
    const result = run(f.root);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(statSync(f.reportPath).mode & 0o777, 0o600, 'the report must stay owner-only');
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

// The refusal names the conflict between the two writers, not any edit.
test('the writer conflict is a dealbreaker or closure change, not any edit', async () => {
  const { summaryState } = await import('../debrief-sync.mjs');
  const base = '# R\n\n## Machine Summary\n\n```yaml\nfinal_decision: "Apply"\nhard_stops: []\n```\n';
  const prose = base + '\nA paragraph a person added.\n';
  const dealbreaker = base.replace('hard_stops: []', 'hard_stops:\n  - "On-site relocation is not possible"');
  assert.equal(summaryState(prose), summaryState(base), 'an unrelated edit is not a conflict');
  assert.notEqual(summaryState(dealbreaker), summaryState(base), 'a recorded dealbreaker is a conflict');
});

// A yaml-fenced summary that holds a JSON object is rewritten as JSON, and the
// body keeps the \r its last line ended with.
test('a JSON body keeps its trailing CR before the closing fence', () => {
  const crlf = '# Evaluation: Northwind\r\n\r\n## Machine Summary\r\n\r\n```yaml\r\n{"company":"Northwind","role":"Platform Engineer","score":4.2,"final_decision":"Apply","hard_stops":[]}\r\n```\r\n';
  const f = fixture(crlf);
  try {
    const result = run(f.root);
    assert.equal(result.status, 0, result.stderr);
    const actual = readFileSync(f.reportPath, 'utf8');
    assert.ok(actual.includes('}\r\n```'), 'the closing fence follows a CRLF, not a bare LF');
    assert.ok(!/(^|[^\r])\n/.test(actual), 'no bare LF anywhere in a CRLF report');
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});
