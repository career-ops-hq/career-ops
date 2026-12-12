// AGENTS.md stays under Claude Code's 40,000-character project-context limit (#6693).
//
// CLAUDE.md is `@AGENTS.md`, so every session loads AGENTS.md whole before it
// reads its first mode file. Claude Code warns at startup once the file passes
// 40,000 characters, and the file had grown to 104,000 with no test to stop it.
// Reference that one workflow needs (the script table, the onboarding steps,
// the tracker TSV format, the market sets, the community asks, headless
// workers) now lives in `modes/_*.md` files that AGENTS.md points to.
//
// The moved sections keep their headings in AGENTS.md as pointers, because
// translated mode files and script comments cite them by name.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, relative, sep } from 'node:path';
import { SYSTEM_PATHS } from '../lib/update-manifest.mjs';
import { trackedFiles } from '../lib/mjs-files.mjs';
import { listTree } from '../lib/walk-tree.mjs';

const ROOT = join(import.meta.dirname, '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');

const LIMIT = 40_000;
const agents = read('AGENTS.md');

// heading kept in AGENTS.md → the file its content moved to
const MOVED = [
  ['### Main Files', 'modes/_files.md'],
  ['### First Run — Onboarding', 'modes/_onboarding.md'],
  ['### TSV Format for Tracker Additions', 'modes/_tracker-tsv.md'],
  ['### Output Language vs Market Modes', 'modes/_markets.md'],
  ['## Offer Verification -- MANDATORY', 'modes/_offer-verification.md'],
  ['### LinkedIn JD loading guard (#4121)', 'modes/_offer-verification.md'],
  ['### Aggregator Listings -- Confirm at the Employer', 'modes/_offer-verification.md'],
  ['## Community asks', 'modes/_community-asks.md'],
  ['### Celebrating a hire (the Hired Wall)', 'modes/_community-asks.md'],
  ['## Headless / Batch Mode', 'modes/_headless.md'],
];

/** The text from `heading` to the next heading of any level. */
function section(heading) {
  const start = agents.indexOf(`${heading}`);
  assert.ok(start >= 0, `AGENTS.md has no "${heading}" heading`);
  const next = agents.slice(start + heading.length).search(/\n#{1,4} /);
  return next < 0 ? agents.slice(start) : agents.slice(start, start + heading.length + next);
}

test(`AGENTS.md is at most ${LIMIT.toLocaleString('en-US')} characters`, () => {
  assert.ok(agents.length <= LIMIT,
    `AGENTS.md is ${agents.length} characters, over the ${LIMIT} that Claude Code loads without a warning. `
    + 'Move reference that only one workflow needs into a modes/_*.md file and leave a one-line pointer (see "Where rules live").');
});

test('every shipped AGENTS.md chain fits the default Codex budget (#8482)', () => {
  const budget = 32 * 1024;
  const files = trackedFiles(ROOT, (file) => basename(file) === 'AGENTS.md');
  assert.ok(files.includes(join(ROOT, 'AGENTS.md')));
  for (const file of files) {
    const directory = dirname(file);
    const chain = files.filter((candidate) => directory === dirname(candidate)
      || directory.startsWith(dirname(candidate) + sep));
    const bytes = chain.reduce((sum, path) => sum + statSync(path).size, 0);
    assert.ok(bytes <= budget,
      `${relative(ROOT, file)} loads ${bytes} bytes across ${chain.map(p => relative(ROOT, p)).join(' + ')}; limit ${budget}`);
  }
});

test('each moved section keeps its heading and points at the file that holds it', () => {
  for (const [heading, file] of MOVED) {
    assert.ok(section(heading).includes(`\`${file}\``), `AGENTS.md "${heading}" does not point at ${file}`);
  }
});

test('every modes/_*.md file AGENTS.md points to exists and ships with updates', () => {
  const pointed = [...new Set([...agents.matchAll(/`(modes\/_[a-z-]+\.md)`/g)].map((m) => m[1]))]
    // User-layer files: created per install, never shipped.
    .filter((f) => !['modes/_profile.md', 'modes/_custom.md', 'modes/_brief.md'].includes(f));
  for (const [, file] of MOVED) assert.ok(pointed.includes(file), `AGENTS.md never names ${file}`);
  for (const file of pointed) {
    assert.ok(existsSync(join(ROOT, file)), `AGENTS.md points at ${file}, which does not exist`);
    assert.ok(SYSTEM_PATHS.includes(file), `${file} is missing from SYSTEM_PATHS in lib/update-manifest.mjs, so updates would not ship it`);
  }
});

// A headless Pi worker given a plain prompt may never open modes/_headless.md,
// so this ban has to stay in the file every session loads.
test('AGENTS.md itself bans evaluations and other restricted workers headless under Pi', () => {
  assert.match(section('## Headless / Batch Mode'), /never run evaluations[^\n]*research, cover letters or CV PDFs headless under Pi/);
});

test('the router sends a first run to the onboarding steps', () => {
  const router = read('.agents/skills/career-ops/SKILL.md');
  assert.match(router, /onboardingNeeded[^\n]*`modes\/_onboarding\.md`/);
});

test('the router stops on dataRootError before it reads the onboarding steps', () => {
  const router = read('.agents/skills/career-ops/SKILL.md');
  assert.match(router, /reports `dataRootError`, stop[^\n]*`modes\/_onboarding\.md`/);
});

test('every quoted AGENTS.md section a mode file cites is an AGENTS.md heading', () => {
  // Citations drop heading suffixes such as "(IMPORTANT)" or "-- MANDATORY", so a
  // name matches a heading it equals or starts, up to a word boundary.
  const headings = [...agents.matchAll(/^#{1,6} (.+)$/gm)].map(([, title]) => title.trim());
  const isHeading = (name) => headings.some((h) => h === name || h.startsWith(`${name} `));
  const dangling = [];
  for (const file of listTree(join(ROOT, 'modes'), { match: /\.md$/ }).map((path) => relative(ROOT, path))) {
    const text = read(file);
    // AGENTS.md → "X", AGENTS.md, section "X", and "X" in AGENTS.md (up to three connector words, any language)
    const cited = [
      ...text.matchAll(/AGENTS\.md`?\s*(?:→|§|,)?\s*(?:\p{L}+\s+)?"([^"\n]{3,80})"/gu),
      ...text.matchAll(/"([^"\n]{3,80})"(?:\s+\p{L}+){1,3}\s+`?AGENTS\.md/gu),
    ];
    for (const [, name] of cited) {
      if (!isHeading(name)) dangling.push(`${file}: "${name}"`);
    }
  }
  assert.deepEqual(dangling, [], 'these mode files cite AGENTS.md headings it does not have (moved sections live in modes/_*.md)');
});
