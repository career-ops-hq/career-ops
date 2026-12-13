// tests/codex-exec-sandbox-docs.test.mjs — every documented `codex exec`
// command carries the sandbox flags its mode needs.
//
// `codex exec` runs in Codex's read-only sandbox by default, so the documented
// one-liners could write nothing. That includes the tracker summary, since
// `node tracker.mjs query` rebuilds data/applications.db after a change.
// `--sandbox workspace-write` allows writes in the folder Codex starts in; that
// sandbox still blocks the network, which a mode that fetches postings or job
// boards needs `-c sandbox_workspace_write.network_access=true` for. The web UI
// fences Codex the same way (web/src/lib/cli-fencing.mjs). No doc may run `pdf`
// headless: the web runs that kind read-only, and modes/_headless.md forbids a
// headless worker more write power than the web grants the same kind.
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

/** Prompts for a mode that must not run headless at all. */
const NEVER_HEADLESS = /\bpdf mode\b/;
/** Prompts whose mode fetches postings or job boards. */
const FETCHES = /\bauto-pipeline\b|\bscan mode\b|\bpipeline mode\b|\bbatch mode\b/;

/** Every `codex exec <flags> "<prompt>"` in a file, as {flags, prompt, line}. */
function invocations(file) {
  const text = readFileSync(join(ROOT, file), 'utf-8');
  return [...text.matchAll(/codex exec([^"`\n]*)"([^"\n]*)"/g)].map((m) => ({
    flags: m[1],
    prompt: m[2],
    line: text.slice(0, m.index).split('\n').length,
  }));
}

test('the Codex guide documents one-shot commands', () => {
  assert.ok(invocations('docs/CODEX.md').length >= 5, 'docs/CODEX.md lost its codex exec examples');
});

for (const file of DOCS) {
  test(`codex exec commands in ${file} carry the sandbox flags their mode needs`, () => {
    for (const { flags, prompt, line } of invocations(file)) {
      const where = `${file}:${line} codex exec${flags}"${prompt}"`;
      assert.doesNotMatch(flags, BYPASS, `${where}: never bypass the sandbox`);
      assert.doesNotMatch(prompt, NEVER_HEADLESS, `${where}: the web runs pdf read-only, so it never runs headless`);
      // The bare placeholder names no mode, so it has no flags to check: the
      // modes/_headless.md row shows it read-only and adds the flags by kind.
      if (prompt === 'prompt') continue;
      assert.ok(flags.includes(WRITE), `${where}: needs ${WRITE}, the default sandbox is read-only`);
      if (FETCHES.test(prompt)) assert.ok(flags.includes(NETWORK), `${where}: needs ${NETWORK} to fetch`);
    }
  });
}
