// tests/agent-docs-contradictions.test.mjs — rules that several agent documents
// state, pinned so the copies cannot disagree again.
//
// An agent reads AGENTS.md, the router, the mode it runs and sometimes a
// script's hint text in one session. When two of them disagree, the agent
// follows whichever it read last. The 2026-10-11 audit found these rules
// stated one way in one file and the opposite way in another:
//
//   1. Report numbers. `reserve-report-num.mjs` hands them out; "max + 1"
//      appears only as the thing never to do.
//   2. Slash commands. `/career-ops-scan` was removed in #572; a hyphenated
//      command named in an agent document has a command file, and
//      `/career-ops <mode>` names a mode that exists.
//   3. Batch CLIs. `batch/batch-runner.sh --cli` accepts the CLIs its own
//      dispatch handles, its help and `modes/batch.md` list exactly those, and
//      the wider headless-worker table in `modes/_headless.md` says it is not
//      that list.
//   4. The user layer. `.github/copilot-instructions.md` tells a coding agent
//      which files it must not touch, so it names every user-layer path
//      AGENTS.md names.
//
// The output-language and set-status selector rules are fixed wording, so they are
// rows in tests/prompt-rules-contract.test.mjs.
//
// Run:  node --test tests/agent-docs-contradictions.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { listTree } from '../lib/walk-tree.mjs';

const ROOT = join(import.meta.dirname, '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');
const rel = (path) => relative(ROOT, path).split(sep).join('/');

// The documents an agent loads or is sent to, outside modes/.
const ROOT_DOCS = [
  'AGENTS.md', 'CLAUDE.md', 'CODEX.md', 'OPENCODE.md', 'GEMINI.md', 'KIMI.md',
  'DATA_CONTRACT.md',
  '.agents/skills/career-ops/SKILL.md',
  '.github/copilot-instructions.md',
  'batch/batch-prompt.md',
  ...readdirSync(join(ROOT, '.opencode', 'commands')).filter((f) => f.endsWith('.md')).map((f) => `.opencode/commands/${f}`),
].filter((f) => existsSync(join(ROOT, f)));

// The user's own files hold their house rules, not system documentation.
const USER_MODES = new Set(['modes/_profile.md', 'modes/_custom.md', 'modes/_brief.md']);
const ALL_MODES = listTree(join(ROOT, 'modes'), { match: /\.md$/ }).map(rel).filter((f) => !USER_MODES.has(f));
// English modes only: rule 1 reads a negation word, and translations use their own.
const ENGLISH_MODES = ALL_MODES.filter((f) => /^modes\/(?:_[\w-]+|[\w-]+|interview\/[\w-]+|pdf\/[\w-]+)\.md$/.test(f));
const ALL_DOCS = [...ROOT_DOCS, ...ALL_MODES];
const ENGLISH_DOCS = [...ROOT_DOCS, ...ENGLISH_MODES];

/** `file:line: text` for every line of `files` that matches `pattern`. */
function linesMatching(files, pattern, keep = () => true) {
  const hits = [];
  for (const file of files) {
    read(file).split('\n').forEach((line, i) => {
      if (pattern.test(line) && keep(line)) hits.push(`${file}:${i + 1}: ${line.trim().slice(0, 160)}`);
    });
  }
  return hits;
}

// ── 1. report numbers ───────────────────────────────────────────────────────

const MAX_PLUS_ONE = /max(?:imum)?(?: existing)?\W{0,2}\s*\+\s*1/i;
const NEGATION = /\b(?:never|not|don't)\b/i;

/** True when every clause that names "max + 1" negates it before naming it. */
function maxPlusOneNegated(line) {
  return line.split(/[.;:—]/).every((clause) => {
    const at = clause.search(MAX_PLUS_ONE);
    return at < 0 || NEGATION.test(clause.slice(0, at));
  });
}

test('1. the negation check reads the clause that names max + 1', () => {
  assert.equal(maxPlusOneNegated('Never allocate max + 1.'), true);
  assert.equal(maxPlusOneNegated('never compute max existing + 1 yourself'), true);
  assert.equal(maxPlusOneNegated('Do not reuse a report number; allocate max + 1.'), false);
  assert.equal(maxPlusOneNegated('Take max + 1, not a reserved number.'), false);
});

test('1. "max + 1" appears only as the thing never to do', () => {
  assert.deepEqual(linesMatching(ENGLISH_DOCS, MAX_PLUS_ONE, (line) => !maxPlusOneNegated(line)), []);
});

// ── 2. slash commands ───────────────────────────────────────────────────────

test('2. a hyphenated /career-ops-<name> command in an agent document has a command file', () => {
  const missing = [];
  for (const file of ALL_DOCS) {
    for (const [, name] of read(file).matchAll(/`\/(career-ops-[a-z-]+)[^`]*`/g)) {
      if (!existsSync(join(ROOT, '.opencode', 'commands', `${name}.md`))) missing.push(`${file}: /${name}`);
    }
  }
  assert.deepEqual(missing, []);
});

test('2. `/career-ops <mode>` in an agent document names a mode that exists', () => {
  const missing = [];
  for (const file of ALL_DOCS) {
    for (const [, mode] of read(file).matchAll(/`\/career-ops ([a-z][a-z-]*)/g)) {
      if (!existsSync(join(ROOT, 'modes', `${mode}.md`)) && !existsSync(join(ROOT, 'modes', mode))) {
        missing.push(`${file}: /career-ops ${mode}`);
      }
    }
  }
  assert.deepEqual(missing, []);
});

// ── 3. batch CLIs ───────────────────────────────────────────────────────────

const csv = (text) => text.split(/,\s*|\s+or\s+/).map((s) => s.replace(/[`\s]|\(default\)/g, '')).filter(Boolean).sort();

test('3. batch-runner.sh, its help and modes/batch.md list the same --cli values', () => {
  const runner = read('batch/batch-runner.sh');
  const binaryCase = runner.match(/local cli_cmd\n\s*case "\$CLI" in\n([\s\S]*?)\n\s*esac/)?.[1];
  assert.ok(binaryCase, 'could not find the cli_cmd case in batch/batch-runner.sh');
  const dispatched = [...binaryCase.matchAll(/^\s*([a-z]+)\)/gm)].map((m) => m[1]).sort();
  const supported = csv(runner.match(/Unknown --cli '\$CLI'\. Supported: ([^"]+)"/)?.[1] ?? '');
  const help = csv(runner.match(/--cli NAME\s+Agent CLI to use: ([^\n]+)/)?.[1] ?? '');
  const documented = csv(read('modes/batch.md').match(/`--cli NAME` — worker CLI: ([^.]+)\./)?.[1] ?? '');
  assert.ok(dispatched.length >= 2, `parsed ${dispatched.length} CLIs from the cli_cmd case`);
  assert.deepEqual(supported, dispatched, 'the "Unknown --cli" error message');
  assert.deepEqual(help, dispatched, 'the --cli line in batch-runner.sh --help');
  assert.deepEqual(documented, dispatched, 'the --cli line in modes/batch.md');
});

test('3. the headless-worker table says it is not the batch-runner list', () => {
  assert.match(read('modes/_headless.md'), /`batch\/batch-runner\.sh --cli` accepts fewer CLIs: `modes\/batch\.md` lists them/);
});

// ── 4. user layer ───────────────────────────────────────────────────────────

test('4. copilot-instructions names every user-layer path AGENTS.md names', () => {
  const line = read('AGENTS.md').split('\n').find((l) => l.startsWith('- **User Layer'));
  assert.ok(line, 'AGENTS.md has no User Layer line');
  const paths = [...line.matchAll(/`([^`]+)`/g)].map((m) => m[1].replace(/\/\*$/, '/'));
  assert.ok(paths.length >= 10, `parsed ${paths.length} user-layer paths`);
  const copilot = read('.github/copilot-instructions.md').split('\n').find((l) => l.includes('**user layer**'));
  assert.ok(copilot, 'copilot-instructions has no user layer line');
  assert.deepEqual(paths.filter((p) => !copilot.includes(`\`${p}\``)), []);
});
