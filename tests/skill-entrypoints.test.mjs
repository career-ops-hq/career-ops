// tests/skill-entrypoints.test.mjs: every CLI reaches the one career-ops skill.
//
// .agents/skills/career-ops/SKILL.md is the canonical file and each CLI's own
// SKILL.md is a symlink to it. A checkout without symlink support (Windows,
// mostly) writes the link's target as text instead, and the CLI then loads the
// literal string "../../../.agents/skills/career-ops/SKILL.md" as its skill
// (#1051). scaffolder/bin/skill-entrypoints.mjs replaces that text with the
// skill, for `npx init` and for the updater.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CANONICAL_SKILL_PATH, SKILL_ENTRYPOINTS, ensureSkillEntrypoints, materializeSkillEntrypoints } from '../scaffolder/bin/skill-entrypoints.mjs';
import { prepareMaterializedSkillEntrypointsForStage } from '../update-system.mjs';
import { sealProcessGitEnv } from './helpers.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
// An exported GIT_DIR would send the fixtures' git commands, and the updater's
// own, to the repository it names.
sealProcessGitEnv();
const SKILL = '---\nname: career-ops\n---\n\n# canonical skill\n';
const [CLAUDE, OPENCODE] = ['.claude/skills/career-ops/SKILL.md', '.opencode/skills/career-ops/SKILL.md'];
const ALL = SKILL_ENTRYPOINTS.map((entry) => entry.path).sort();
const pointerOf = (path) => SKILL_ENTRYPOINTS.find((entry) => entry.path === path).pointer;

/** A checkout holding `files` (path -> text, or null for a directory). */
function checkout(t, files) {
  const root = mkdtempSync(join(tmpdir(), 'career-ops-skills-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10 }));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(text === null ? join(root, path) : dirname(join(root, path)), { recursive: true });
    if (text !== null) writeFileSync(join(root, path), text);
  }
  return { root, read: (path) => readFileSync(join(root, path), 'utf-8') };
}

// A tracked entrypoint missing from SKILL_ENTRYPOINTS stays a line of text on
// Windows. Kimi shipped that way, after the list was written.
test('the tracked entrypoints are the registered ones', () => {
  // The seal hides a safe.directory entry a checkout owned by someone else needs.
  const tracked = execFileSync('git', ['-c', `safe.directory=${ROOT}`, 'ls-files'], { cwd: ROOT, encoding: 'utf-8', maxBuffer: 1 << 26 })
    .split('\n')
    .filter((path) => /^\.[^/]+\/skills\/career-ops\/SKILL\.md$/.test(path) && path !== CANONICAL_SKILL_PATH);
  assert.deepEqual(tracked.sort(), ALL);
});

test('every entrypoint in this checkout leads to the canonical skill', () => {
  const canonical = readFileSync(join(ROOT, CANONICAL_SKILL_PATH), 'utf-8');
  for (const { path, pointer } of SKILL_ENTRYPOINTS) {
    assert.equal(join(dirname(path), pointer), join(CANONICAL_SKILL_PATH), `${path}: the pointer`);
    const text = readFileSync(join(ROOT, path), 'utf-8');
    assert.ok(text === canonical || text.trim() === pointer, `${path} is neither the canonical skill nor a pointer to it`);
  }
});

test('materialize replaces the pointer files that exist and adds none', (t) => {
  const { root, read } = checkout(t, {
    [CANONICAL_SKILL_PATH]: SKILL, [CLAUDE]: pointerOf(CLAUDE), [OPENCODE]: `${pointerOf(OPENCODE)}\n`,
  });
  assert.deepEqual(materializeSkillEntrypoints(root).sort(), [CLAUDE, OPENCODE]);
  for (const path of ALL) {
    if (path === CLAUDE || path === OPENCODE) assert.equal(read(path), SKILL, path);
    else assert.equal(existsSync(join(root, path)), false, `${path} was created`);
  }
});

test('ensure also creates the entrypoints an older release lacks', (t) => {
  const { root, read } = checkout(t, { [CANONICAL_SKILL_PATH]: SKILL, [CLAUDE]: pointerOf(CLAUDE) });
  assert.deepEqual(ensureSkillEntrypoints(root).sort(), ALL);
  for (const path of ALL) assert.equal(read(path), SKILL, path);
  assert.deepEqual(ensureSkillEntrypoints(root), [], 'a second run has nothing to do');
});

for (const [name, fill] of [['materialize', materializeSkillEntrypoints], ['ensure', ensureSkillEntrypoints]]) {
  test(`${name} changes nothing when the canonical skill cannot be read`, (t) => {
    const { root, read } = checkout(t, { [CANONICAL_SKILL_PATH]: null, [CLAUDE]: pointerOf(CLAUDE) });
    assert.deepEqual(fill(root), []);
    assert.equal(read(CLAUDE), pointerOf(CLAUDE));
    assert.equal(existsSync(join(root, OPENCODE)), false);
  });

  test(`${name} skips a directory and a file of the user's own`, (t) => {
    const own = '# my own skill\n';
    const qwen = '.qwen/skills/career-ops/SKILL.md';
    const { root, read } = checkout(t, {
      [CANONICAL_SKILL_PATH]: SKILL, [CLAUDE]: null, [qwen]: own, [OPENCODE]: pointerOf(OPENCODE),
    });
    const changed = fill(root);
    assert.ok(changed.includes(OPENCODE));
    assert.ok(!changed.includes(CLAUDE) && !changed.includes(qwen), JSON.stringify(changed));
    assert.equal(read(OPENCODE), SKILL);
    assert.equal(read(qwen), own);
    assert.ok(lstatSync(join(root, CLAUDE)).isDirectory());
  });

  test(`${name} leaves a symlink a symlink`, { skip: process.platform === 'win32' && 'needs symlinks' }, (t) => {
    const { root } = checkout(t, { [CANONICAL_SKILL_PATH]: SKILL });
    mkdirSync(dirname(join(root, CLAUDE)), { recursive: true });
    symlinkSync(pointerOf(CLAUDE), join(root, CLAUDE));
    assert.ok(!fill(root).includes(CLAUDE));
    assert.ok(lstatSync(join(root, CLAUDE)).isSymbolicLink());
  });
}

// With core.symlinks=false, git keeps the mode the index already has. Staging
// the new text over a 120000 entry would commit a symlink whose target is the
// whole skill, so the updater drops the entry from the index first.
test('a materialized entrypoint is staged as a regular file', (t) => {
  const { root } = checkout(t, {
    [CANONICAL_SKILL_PATH]: SKILL, [CLAUDE]: pointerOf(CLAUDE), [OPENCODE]: pointerOf(OPENCODE),
  });
  const excludes = join(checkout(t, { excludes: '' }).root, 'excludes');
  // The fixture stages .agents/, .claude/ and .opencode/, which many users
  // ignore machine-wide (#2269): keep those rules out.
  const git = (args, opts = {}) => execFileSync('git', args, {
    cwd: root, encoding: 'utf-8', timeout: 30_000, ...opts,
  });
  git(['init', '-q', '--template=']);
  git(['config', 'core.symlinks', 'false']);
  git(['config', 'core.excludesFile', excludes]);
  git(['add', '--', CANONICAL_SKILL_PATH]);
  const blob = git(['hash-object', '-w', '--stdin'], { input: pointerOf(CLAUDE) }).trim();
  for (const path of [CLAUDE, OPENCODE]) git(['update-index', '--add', '--cacheinfo', `120000,${blob},${path}`]);
  const mode = (path) => git(['ls-files', '-s', '--', path]).split(' ')[0];

  const materialized = materializeSkillEntrypoints(root);
  git(['add', '--', CLAUDE]);
  assert.equal(mode(CLAUDE), '120000', 'control: without the updater step the symlink mode sticks');

  prepareMaterializedSkillEntrypointsForStage(materialized, root);
  git(['add', '--', '.claude/skills/', '.opencode/skills/']);
  for (const path of [CLAUDE, OPENCODE]) {
    assert.equal(mode(path), '100644', path);
    assert.equal(git(['show', `:${path}`]), SKILL, path);
  }
});
