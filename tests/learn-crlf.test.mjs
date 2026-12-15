// learn.mjs apply on a CRLF modes/_custom.md must add the accepted rule with
// CRLF, not a bare LF after CRLF lines.

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fail, NODE, pass, rmSync, ROOT } from './helpers.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';

console.log('\nlearn.mjs apply on CRLF rule files');

function test(name, fn) {
  try {
    fn();
    pass(name);
  } catch (error) {
    fail(`${name}: ${error.message}`);
    process.exitCode = 1;
  }
}

function assert(ok, message) {
  if (!ok) throw new Error(message);
}

const CUSTOM_LINES = [
  '# Custom Instructions -- career-ops',
  '',
  '## House Rules',
  '',
  '- Write dates as YYYY-MM-DD.',
  '',
  '## Output Preferences',
  '',
  '- Keep the verdict first.',
  '',
];

function scratchRoot(eol) {
  const root = mkdtempSync(join(tmpdir(), 'learn-crlf-'));
  const files = {
    'modes/_custom.md': CUSTOM_LINES.join(eol),
    'modes/_profile.md': ['# Profile customization', '', '## Your Location Policy', '', '- Hybrid scores 3.0.', ''].join(eol),
    'cv.md': '# Example Person\n',
    'article-digest.md': '# Digest\n',
    'config/profile.yml': 'candidate:\n  full_name: Example Person\n',
  };
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(join(root, rel, '..'), { recursive: true });
    writeFileSync(join(root, rel), body);
  }
  return root;
}

function run(root, args) {
  const env = { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_DATA_DIR: '' };
  for (const key of ['CAREER_OPS_HEADLESS', 'CAREER_OPS_BATCH_STATE']) delete env[key];
  return spawnSync(NODE, [join(ROOT, 'learn.mjs'), ...args], { cwd: root, env, encoding: 'utf8', timeout: 60_000 });
}

function accept(root, change) {
  const file = join(root, 'candidates.json');
  writeFileSync(file, JSON.stringify({ candidates: [{
    kind: 'house-rule',
    change,
    evidence: { source: 'user-message', quote: 'please stop writing my summary in third person' },
  }] }));
  const checked = run(root, ['check', file]);
  assert(checked.status === 0, describeSpawn(checked, 'check should succeed'));
  const { pending } = JSON.parse(checked.stdout);
  const applied = run(root, ['apply', pending, '--accept', '1', '--reply', 'accept 1']);
  assert(applied.status === 0, describeSpawn(applied, 'apply should succeed'));
  return readFileSync(join(root, 'modes/_custom.md'), 'utf8');
}

test('an added rule in a CRLF _custom.md lands with CRLF', () => {
  const root = scratchRoot('\r\n');
  try {
    const out = accept(root, { op: 'add', text: 'Write the PDF summary in first person.' });
    const want = [...CUSTOM_LINES.slice(0, 5), '- Write the PDF summary in first person.', ...CUSTOM_LINES.slice(5)].join('\r\n');
    assert(out === want, `got ${JSON.stringify(out)}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('an added rule in an LF _custom.md stays LF', () => {
  const root = scratchRoot('\n');
  try {
    const out = accept(root, { op: 'add', text: 'Write the PDF summary in first person.' });
    assert(!out.includes('\r'), 'a CR appeared in an LF file');
    assert(out.includes('- Write the PDF summary in first person.\n\n## Output Preferences'), 'the rule is misplaced');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
