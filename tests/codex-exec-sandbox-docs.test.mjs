// tests/codex-exec-sandbox-docs.test.mjs — every documented `codex exec`
// command carries the sandbox flags its mode needs.
//
// `codex exec` runs in Codex's read-only sandbox by default, so the documented
// one-liners could write nothing. That includes the tracker summary, since
// `node tracker.mjs query` rebuilds data/applications.db after a change.
// `--sandbox workspace-write` allows writes in the folder Codex starts in; that
// sandbox still blocks the network, which a mode that fetches postings or job
// boards needs `-c sandbox_workspace_write.network_access=true` for. The web UI
// fences Codex the same way (web/src/lib/cli-fencing.mjs). No doc may run a
// mode that renders a CV PDF headless: pdf itself, auto-pipeline and pipeline
// (auto-pipeline Step 3 runs modes/pdf.md), and batch. The web runs pdf
// read-only, and modes/_headless.md forbids a headless worker more write power
// than the web grants the same kind.
//
// Run:  node --test tests/codex-exec-sandbox-docs.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

const DOCS = [
  'docs/CODEX.md',
  'docs/SETUP.md',
  'docs/SUPPORTED_CLIS.md',
  'modes/_headless.md',
  ...readdirSync(ROOT).filter((f) => /^README(\..+)?\.md$/.test(f)).sort(),
];

const WRITE = '--sandbox workspace-write';
const NETWORK = '-c sandbox_workspace_write.network_access=true';
const BYPASS = /--dangerously-bypass-approvals-and-sandbox|--yolo|--full-auto/;

/** Prompts for a mode that renders a CV PDF, so it never runs headless. The
 * mode name matches with or without a trailing "mode"; `pipeline.md` is a
 * file, not the mode. */
const NEVER_HEADLESS = /\bpdf\b|\bpipeline\b(?!\.md)|\bbatch\b|\bevaluate\b/i;
/** Prompts whose mode fetches job boards. */
const FETCHES = /\bscan\b/i;

/** Codex options that take the next argument as their value. */
const VALUE_OPTION = /^(?:-c|--config|-s|--sandbox|--add-dir|-C|--cd|-m|--model|-p|--profile)$/;

/** Every `codex exec` with a quoted argument in a text, as {flags, prompt,
 * line}. The prompt is the one quoted argument that is not an option's value;
 * it is null when there is none or more than one. */
function parse(text) {
  const found = [];
  for (const m of text.matchAll(/codex exec((?:(?:[ \t]|\\\n)+(?:"[^"\n]*"|'[^'\n]*'|[^\s"'`\\])+)+)/g)) {
    const args = m[1].match(/(?:"[^"\n]*"|'[^'\n]*'|[^\s"'`\\])+/g);
    if (!args.some((a) => /["']/.test(a))) continue; // prose, not a command
    const prompts = args.filter((a, i) => /^["']/.test(a) && !VALUE_OPTION.test(args[i - 1] ?? ''));
    const unquote = (a) => a.replace(/["']/g, '');
    found.push({
      flags: args.filter((a) => !prompts.includes(a)).map(unquote).join(' '),
      prompt: prompts.length === 1 ? prompts[0].slice(1, -1) : null,
      line: text.slice(0, m.index).split('\n').length,
    });
  }
  return found;
}

function invocations(file) {
  return parse(readFileSync(join(ROOT, file), 'utf-8'));
}

/** What is wrong with one documented command; empty when nothing is. */
function problems({ flags, prompt }) {
  if (prompt === null) return ['cannot tell which quoted argument is the prompt'];
  const found = [];
  if (BYPASS.test(flags)) found.push('never bypass the sandbox');
  if (NEVER_HEADLESS.test(prompt)) found.push('this mode renders a CV PDF, which the web runs read-only, so it never runs headless');
  // The bare placeholder names no mode, so it has no flags to check: the
  // modes/_headless.md row shows it read-only and adds the flags by kind.
  if (prompt === 'prompt') return found;
  if (!flags.includes(WRITE)) found.push(`needs ${WRITE}, the default sandbox is read-only`);
  if (FETCHES.test(prompt) && !flags.includes(NETWORK)) found.push(`needs ${NETWORK} to fetch`);
  return found;
}

test('the Codex guide documents one-shot commands', () => {
  assert.ok(invocations('docs/CODEX.md').length >= 3, 'docs/CODEX.md lost its codex exec examples');
});

test('pipeline counts as a PDF mode with or without "mode" after it', () => {
  for (const prompt of ['Run career-ops pipeline mode for data/pipeline.md.', 'Run career-ops pipeline for data/pipeline.md.']) {
    assert.ok(problems({ flags: ` ${WRITE} ${NETWORK} `, prompt }).length > 0, prompt);
  }
  assert.deepEqual(problems({ flags: ` ${WRITE} `, prompt: 'Run career-ops tracker mode and list data/pipeline.md.' }), []);
});

test('single-quoted commands are checked like double-quoted ones', () => {
  for (const text of [`codex exec 'Run career-ops scan mode in this repo.'`, `codex exec "Run career-ops scan mode in this repo."`]) {
    const parsed = parse(text);
    assert.equal(parsed.length, 1, text);
    assert.equal(problems(parsed[0]).length, 2, text);
  }
});

test('a quoted option value is not taken for the prompt', () => {
  const [cmd] = parse(`codex exec ${WRITE} -c 'sandbox_workspace_write.network_access=true' "Run career-ops pipeline mode."`);
  assert.equal(cmd.prompt, 'Run career-ops pipeline mode.');
  assert.match(problems(cmd).join(), /renders a CV PDF/);
  const [scan] = parse(`codex exec ${WRITE} -c "sandbox_workspace_write.network_access=true" 'Run career-ops scan mode.'`);
  assert.deepEqual(problems(scan), []);
  const [unknown] = parse(`codex exec ${WRITE} --unknown 'x' "Run career-ops tracker mode."`);
  assert.match(problems(unknown).join(), /cannot tell/);
});

for (const file of DOCS) {
  test(`codex exec commands in ${file} carry the sandbox flags their mode needs`, () => {
    for (const inv of invocations(file)) {
      const where = `${file}:${inv.line} codex exec ${inv.flags} "${inv.prompt}"`;
      assert.deepEqual(problems(inv), [], where);
    }
  });
}
