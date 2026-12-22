// tests/crlf-append-writers.test.mjs: agent-inbox.mjs, assessment-log.mjs and
// learn.mjs add or edit lines in files a user may keep with CRLF line endings.
// Each must write CRLF lines, not a bare LF among them, and agent-inbox resolve
// must put the result before the line's CR.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const noBareLf = (text) => !/[^\r]\n/.test(text);

function withRoot(files, fn) {
  const dir = mkdtempSync(join(tmpdir(), 'crlf-append-'));
  try {
    for (const [rel, body] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, rel)), { recursive: true });
      writeFileSync(join(dir, rel), body);
    }
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

function run(dir, script, args) {
  const env = { ...process.env, CAREER_OPS_ROOT: dir, CAREER_OPS_DATA_DIR: '' };
  delete env.CAREER_OPS_HEADLESS;
  delete env.CAREER_OPS_BATCH_STATE;
  delete env.CAREER_OPS_INBOX;
  const r = spawnSync(process.execPath, [join(ROOT, script), ...args], { cwd: dir, env, encoding: 'utf-8', timeout: 60_000 });
  assert.equal(r.status, 0, describeSpawn(r, `${script} ${args.join(' ')} exited ${r.status}\n\n`));
  return r;
}

const INBOX = ['# Agent Inbox', '', '- [ ] 2026-01-01 — first', '- [ ] 2026-01-02 — second', ''].join('\r\n');

test('agent-inbox add keeps a CRLF inbox CRLF', () => {
  withRoot({ 'data/agent-inbox.md': INBOX }, (dir) => {
    run(dir, 'agent-inbox.mjs', ['add', 'third']);
    const out = readFileSync(join(dir, 'data/agent-inbox.md'), 'utf-8');
    assert.match(out, /third\r\n$/);
    assert.ok(noBareLf(out), 'every line must still end in CRLF');
  });
});

test('agent-inbox resolve puts the result before the CR and keeps CRLF', () => {
  withRoot({ 'data/agent-inbox.md': INBOX }, (dir) => {
    run(dir, 'agent-inbox.mjs', ['resolve', '1', '--result', 'done it']);
    const out = readFileSync(join(dir, 'data/agent-inbox.md'), 'utf-8');
    assert.match(out, /- \[x\] 2026-01-01 — first → result: done it\r\n/);
    assert.ok(noBareLf(out));
  });
});

test('agent-inbox add leaves an LF inbox LF', () => {
  withRoot({ 'data/agent-inbox.md': INBOX.replace(/\r\n/g, '\n') }, (dir) => {
    run(dir, 'agent-inbox.mjs', ['add', 'third']);
    assert.ok(!readFileSync(join(dir, 'data/agent-inbox.md'), 'utf-8').includes('\r'));
  });
});

test('assessment-log add keeps a CRLF log CRLF', () => {
  withRoot({ 'data/assessments.tsv': '2026-07-01\tFakeCo\t-\teSkill\tExcel\t70\t90\t\r\n' }, (dir) => {
    run(dir, 'assessment-log.mjs', ['add', '--company', 'ExampleCorp', '--platform', 'portal', '--subject', 'Demo']);
    const out = readFileSync(join(dir, 'data/assessments.tsv'), 'utf-8');
    assert.match(out, /ExampleCorp/);
    assert.ok(noBareLf(out), 'every row must still end in CRLF');
  });
});

test('learn adds an accepted rule to a CRLF rule file as CRLF', () => {
  const custom = ['# Custom Instructions -- career-ops', '', '## House Rules', '', '- Write dates as YYYY-MM-DD.', '', '## Output Preferences', '', '- Keep the verdict first.', ''].join('\r\n');
  withRoot({
    'modes/_custom.md': custom,
    'modes/_profile.md': '# Profile customization\n',
    'cv.md': '# Example Person\n',
    'article-digest.md': '# Digest\n',
    'config/profile.yml': 'candidate:\n  full_name: Example Person\n',
  }, (dir) => {
    const candidates = join(dir, 'candidates.json');
    writeFileSync(candidates, JSON.stringify({ candidates: [{
      kind: 'house-rule',
      change: { op: 'add', text: 'Write the PDF summary in first person.' },
      evidence: { source: 'user-message', quote: 'please stop writing my summary in third person' },
    }] }));
    const checked = JSON.parse(run(dir, 'learn.mjs', ['check', candidates]).stdout);
    run(dir, 'learn.mjs', ['apply', checked.pending, '--accept', '1', '--reply', 'accept 1']);
    const out = readFileSync(join(dir, 'modes/_custom.md'), 'utf-8');
    assert.match(out, /first person\./);
    assert.ok(noBareLf(out), 'every line must still end in CRLF');
  });
});
