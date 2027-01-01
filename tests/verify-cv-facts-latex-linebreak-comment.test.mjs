// A `%` right after a LaTeX line break (`\\%`) starts a comment: the two
// backslashes are one token, so the `%` is not escaped. The fact gate read it
// as an escaped percent sign and kept the comment, so a figure in a trailing
// comment was checked as printed text in the generated .tex and counted as
// evidence in a source .tex.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { latexBody } from '../verify-cv-facts.mjs';
import { describeSpawn, exitedNonZero } from './helpers/describe-spawn.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = join(ROOT, 'verify-cv-facts.mjs');

const tex = (item) => [
  '\\documentclass{article}',
  '\\begin{document}',
  '\\begin{itemize}',
  item,
  '\\end{itemize}',
  '\\end{document}',
  '',
].join('\n');

function check(files, args) {
  const dir = mkdtempSync(join(tmpdir(), 'tex-linebreak-comment-'));
  try {
    for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body);
    return spawnSync(process.execPath, [SCRIPT, ...args.map((a) => (a in files ? join(dir, a) : a))], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, CAREER_OPS_ROOT: dir },
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('latexBody drops a comment that follows a line break', () => {
  const body = latexBody(tex('\\item Cut latency by 30\\%.\\\\% old: by 45\\%'));
  assert.match(body, /30\\%/);
  assert.doesNotMatch(body, /45/);
});

test('latexBody keeps an escaped percent sign, also after a line break', () => {
  assert.match(latexBody(tex('\\item Cut latency by 30\\%.')), /30\\%\./);
  assert.match(latexBody(tex('\\item Line\\\\\\% 30 kept')), /30 kept/);
});

test('a figure in a comment after \\\\ does not block the generated .tex', () => {
  const result = check({
    'cv.md': '# Jane Doe\n\n- Cut p99 latency by 30% on the payments API.\n',
    'gen.tex': tex('\\item Cut p99 latency by 30\\% on the payments API.\\\\% draft: by 45\\% on the payments API'),
  }, ['gen.tex', '--source', 'cv.md']);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.doesNotMatch(result.stdout + result.stderr, /45%/);
});

test('a figure in a comment after \\\\ in a source .tex is not evidence', () => {
  const result = check({
    'source.tex': tex('\\item Cut p99 latency by 30\\% on the payments API.\\\\% goal: 45\\% on the payments API'),
    'gen.md': '# Jane Doe\n\n- Cut p99 latency by 45% on the payments API.\n',
  }, ['gen.md', '--source', 'source.tex']);
  assert.ok(exitedNonZero(result), describeSpawn(result, 'verify-cv-facts on a .tex with a draft after a line break'));
  assert.match(result.stdout + result.stderr, /45%/);
});

test('--json cites the source .tex line of a claim next to \\item and \\%', () => {
  const result = check({
    'source.tex': tex('\\item Cut p99 latency by 30\\% on the payments API.'),
    'gen.md': '# Jane Doe\n\n- Cut p99 latency by 30% on the payments API.\n',
  }, ['gen.md', '--source', 'source.tex', '--json']);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const metric = JSON.parse(result.stdout).evidence.find((e) => e.kind === 'metric' && /30/.test(e.value));
  assert.ok(metric, result.stdout);
  assert.match(metric.source ?? '', /source\.tex$/);
  assert.equal(metric.line, 4);
  assert.match(metric.text, /^\\item Cut p99 latency by 30\\% on the payments API\.$/);
});
