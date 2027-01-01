import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import "../helpers/web-ts-alias-loader.mjs";

const { readLanguageConfig } = await import("../../src/lib/career-ops.ts");
const { resolveEvalModeFiles } = await import("../../src/lib/core/eval-mode-files.mjs");

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

// A market directory is one that ships its own _shared.md (modes/de, modes/sg,
// ...); modes/interview, modes/pdf and the like hold sub-modes, not markets.
const MARKETS = readdirSync(join(REPO_ROOT, "modes"), { withFileTypes: true })
  .filter((d) => d.isDirectory() && existsSync(join(REPO_ROOT, "modes", d.name, "_shared.md")))
  .map((d) => d.name)
  .sort();

function withMarket(market, fn) {
  return withProfile(`language:\n  modes_dir: modes/${market}\n`, fn);
}

function withProfile(profileYaml, fn) {
  const root = mkdtempSync(join(tmpdir(), "lang-eval-mode-"));
  mkdirSync(join(root, "config"));
  writeFileSync(join(root, "config", "profile.yml"), profileYaml);
  // A split layout: the profile is the user's (data root) and the market's modes
  // are system files, read from the checkout. The data root deliberately has no modes/.
  const prev = { root: process.env.CAREER_OPS_ROOT, code: process.env.CAREER_OPS_CODE_ROOT, profile: process.env.CAREER_OPS_PROFILE };
  process.env.CAREER_OPS_ROOT = root;
  process.env.CAREER_OPS_CODE_ROOT = REPO_ROOT;
  delete process.env.CAREER_OPS_PROFILE;
  try {
    return fn();
  } finally {
    if (prev.root === undefined) delete process.env.CAREER_OPS_ROOT;
    else process.env.CAREER_OPS_ROOT = prev.root;
    if (prev.code === undefined) delete process.env.CAREER_OPS_CODE_ROOT;
    else process.env.CAREER_OPS_CODE_ROOT = prev.code;
    if (prev.profile !== undefined) process.env.CAREER_OPS_PROFILE = prev.profile;
    rmSync(root, { recursive: true, force: true });
  }
}

test("the repo ships market directories to check", () => {
  assert.ok(MARKETS.length >= 10, `found only ${MARKETS.length}: ${MARKETS.join(", ")}`);
});

for (const market of MARKETS) {
  test(`modes_dir: modes/${market} resolves to that market's evaluation mode, not the English default`, () => {
    withMarket(market, () => {
      const lang = readLanguageConfig();
      assert.equal(lang.modesDir, `modes/${market}`);
      assert.match(lang.evalModeFile, new RegExp(`^modes/${market}/[^/]+\\.md$`));
    });
  });
}

// Their evaluation modes title themselves "A-H", which the A-F/A-G title match
// used to miss, so both fell back to modes/oferta.md.
test("modes/sg and modes/vi resolve to their A-H evaluation modes", () => {
  withMarket("sg", () => assert.equal(readLanguageConfig().evalModeFile, "modes/sg/offer.md"));
  withMarket("vi", () => assert.equal(readLanguageConfig().evalModeFile, "modes/vi/tuyen-dung.md"));
});

// The CLI engines resolve modes_dir through lib/eval-mode-files.mjs;
// tests/eval-mode-files.test.mjs checks they agree and that the core copy
// matches. This checks the web reports what that resolver returns.
test("readLanguageConfig reports the shared resolver's markets and evaluation mode", () => {
  const profiles = [
    ["language:\n  output: en\n", undefined],
    ["language:\n  modes_dir: modes/it\n", "modes/it"],
    ["language:\n  modes_dir: modes/sg\n", "modes/sg"],
    ["language:\n  modes_dir:\n    - modes/de\n    - modes/zh\n", ["modes/de", "modes/zh"]],
    ["language:\n  modes_dir:\n    - modes/does-not-exist\n    - modes/de\n", ["modes/does-not-exist", "modes/de"]],
  ];
  for (const [profileYaml, modesDir] of profiles) {
    const expected = resolveEvalModeFiles(REPO_ROOT, modesDir);
    withProfile(profileYaml, () => {
      const lang = readLanguageConfig();
      assert.deepEqual(lang.modesDirs, expected.markets, profileYaml);
      assert.equal(lang.modesDir, expected.markets[0], profileYaml);
      assert.equal(lang.evalModeFile, expected.evalModeFile, profileYaml);
    });
  }
});

test("readLanguageConfig logs why it skipped a modes_dir entry", (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  withProfile("language:\n  modes_dir: modes/does-not-exist\n", () => {
    assert.equal(readLanguageConfig().evalModeFile, "modes/oferta.md");
  });
  assert.equal(warn.mock.callCount(), 1);
  assert.match(warn.mock.calls[0].arguments[0], /language\.modes_dir "modes\/does-not-exist" not found/);
});
