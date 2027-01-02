import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolvePipelinePath as coreResolve } from "../../../path-resolver.mjs";
import { resolvePipelinePath, defaultPipelinePath } from "../../src/lib/core/pipeline-path.mjs";

// The web mirror answers with the file the core's own children write: the
// shell's CAREER_OPS_PIPELINE, else the one <dataRoot>/.env sets (scan.mjs
// loads it with dotenv, which never overrides a variable already in the
// environment), with a relative value resolved against the checkout the child
// runs from. The core resolver is called directly so the two cannot drift.
test("the web inbox path follows the core resolver for unset and absolute overrides", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pipeline-path-"));
  const prior = process.env.CAREER_OPS_PIPELINE;
  const priorCodeRoot = process.env.CAREER_OPS_CODE_ROOT;
  const codeRoot = path.resolve(import.meta.dirname, "../../..");
  try {
    process.env.CAREER_OPS_CODE_ROOT = codeRoot;
    delete process.env.CAREER_OPS_PIPELINE;
    const web = (env = process.env) => resolvePipelinePath(root, { env, cwd: path.join(codeRoot, "web") });

    assert.equal(web(), coreResolve(root));
    assert.equal(web(), path.join(root, "data", "pipeline.md"));

    const lane = path.join(root, "lanes", "lane.md");
    process.env.CAREER_OPS_PIPELINE = lane;
    assert.equal(web(), coreResolve(root));
    assert.equal(web(), lane);

    // A relative value is the child's: it runs with cwd = the checkout, so
    // the core resolver is called with that cwd (npm test runs from web/).
    process.env.CAREER_OPS_PIPELINE = "lanes/rel.md";
    const priorCwd = process.cwd();
    try {
      process.chdir(codeRoot);
      assert.equal(path.resolve(codeRoot, coreResolve(root)), web());
    } finally {
      process.chdir(priorCwd);
    }
    assert.equal(web(), path.join(codeRoot, "lanes", "rel.md"));
  } finally {
    if (prior === undefined) delete process.env.CAREER_OPS_PIPELINE;
    else process.env.CAREER_OPS_PIPELINE = prior;
    if (priorCodeRoot === undefined) delete process.env.CAREER_OPS_CODE_ROOT;
    else process.env.CAREER_OPS_CODE_ROOT = priorCodeRoot;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a lane set only in the data-root .env is read, and a shell value still wins", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pipeline-path-env-"));
  const priorCodeRoot = process.env.CAREER_OPS_CODE_ROOT;
  const codeRoot = path.resolve(import.meta.dirname, "../../..");
  try {
    process.env.CAREER_OPS_CODE_ROOT = codeRoot;
    const cwd = path.join(codeRoot, "web");
    assert.equal(resolvePipelinePath(root, { env: {}, cwd }), path.join(root, "data", "pipeline.md"));

    fs.writeFileSync(path.join(root, ".env"), "CAREER_OPS_PIPELINE=lanes/from-env.md");
    assert.equal(resolvePipelinePath(root, { env: {}, cwd }), path.join(codeRoot, "lanes", "from-env.md"));

    // dotenv leaves a variable that is already in the environment alone, empty
    // included: an exported empty value switches the lane off, as in the child.
    assert.equal(resolvePipelinePath(root, { env: { CAREER_OPS_PIPELINE: "" }, cwd }), path.join(root, "data", "pipeline.md"));
    assert.equal(resolvePipelinePath(root, { env: { CAREER_OPS_PIPELINE: "lanes/shell.md" }, cwd }), path.join(codeRoot, "lanes/shell.md"));

    // A .env with no trailing newline keeps its last value too.
    fs.writeFileSync(path.join(root, ".env"), "OTHER=1\nCAREER_OPS_PIPELINE=lanes/no-newline.md");
    assert.equal(resolvePipelinePath(root, { env: {}, cwd }), path.join(codeRoot, "lanes", "no-newline.md"));

    // Only a missing .env is "no settings": a .env that is there but cannot be
    // read (a directory here) throws instead of silently picking the default.
    fs.rmSync(path.join(root, ".env"));
    fs.mkdirSync(path.join(root, ".env"));
    assert.throws(() => resolvePipelinePath(root, { env: {}, cwd }), (err) => err && err.code === "EISDIR");
    fs.rmSync(path.join(root, ".env"), { recursive: true, force: true });
    assert.equal(resolvePipelinePath(root, { env: {}, cwd }), path.join(root, "data", "pipeline.md"));
  } finally {
    if (priorCodeRoot === undefined) delete process.env.CAREER_OPS_CODE_ROOT;
    else process.env.CAREER_OPS_CODE_ROOT = priorCodeRoot;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("the web default inbox mirrors the core for a legacy root/pipeline.md layout", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pipeline-path-legacy-"));
  const prior = process.env.CAREER_OPS_PIPELINE;
  try {
    delete process.env.CAREER_OPS_PIPELINE;
    const dataPath = path.join(root, "data", "pipeline.md");
    const legacyPath = path.join(root, "pipeline.md");
    assert.equal(defaultPipelinePath(root), coreResolve(root), "nothing on disk: the default inbox");
    assert.equal(defaultPipelinePath(root), dataPath);

    fs.writeFileSync(legacyPath, "- [ ] https://example.com/1 | Acme | Engineer\n");
    assert.equal(defaultPipelinePath(root), legacyPath, "only the legacy root/pipeline.md exists");
    assert.equal(coreResolve(root), legacyPath, "the core reads the same legacy inbox");
    assert.equal(resolvePipelinePath(root, { env: {}, cwd: root }), legacyPath);

    fs.mkdirSync(path.join(root, "data"));
    fs.writeFileSync(dataPath, "- [ ] https://example.com/2 | Acme | Engineer\n");
    assert.equal(defaultPipelinePath(root), dataPath, "data/pipeline.md wins once it exists, as in the core");
    assert.equal(coreResolve(root), dataPath);
    assert.equal(resolvePipelinePath(root, { env: {}, cwd: root }), dataPath);
  } finally {
    if (prior === undefined) delete process.env.CAREER_OPS_PIPELINE;
    else process.env.CAREER_OPS_PIPELINE = prior;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
