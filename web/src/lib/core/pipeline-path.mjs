import fs from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";
import { resolveCodeRoot } from "./code-root.mjs";

/**
 * The pipeline inbox, resolved the way the core resolves it.
 *
 * The core rule is path-resolver.mjs `resolvePipelinePath(rootDir)`:
 * CAREER_OPS_PIPELINE when set, else defaultPipelinePath(rootDir) —
 * <dataRoot>/data/pipeline.md, or a legacy <dataRoot>/pipeline.md when only
 * that one exists. Two things the web process cannot take from its own
 * environment, and that this mirror adds because core children do see them:
 *
 *  - A lane chosen only in <dataRoot>/.env. scan.mjs loads that file with
 *    dotenv (they run with the data root's config), so the Skip child writes
 *    the lane file — a reader resolving process.env alone reads the default
 *    one. dotenv never overrides a variable that is already in the
 *    environment, so a variable PRESENT in the shell (even empty) wins.
 *  - A relative lane. Core children run with cwd = the code checkout (the Skip
 *    child does: web/src/lib/core/pipeline.ts spawns with cwd codeRoot), where
 *    path-resolver takes the value as given, so it resolves against that
 *    checkout. The web server runs from web/, so an absolute path is built
 *    here the way the child's relative open would resolve it.
 *
 * Pure and dependency-injected (root, env, cwd) so `node --test` can compare
 * it with the core resolver — see web/tests/lib/pipeline-path.test.mjs.
 *
 * @param {string} root Absolute data root (careerOpsRoot()).
 * @param {{ env?: Record<string, string | undefined>, cwd?: string }} [options]
 * @returns {string} absolute path to the pipeline inbox
 */
export function resolvePipelinePath(root, { env = process.env, cwd = process.cwd() } = {}) {
  const lane = laneOverride(root, env);
  if (lane) return path.resolve(resolveCodeRoot(cwd, env), lane);
  return defaultPipelinePath(root);
}

/**
 * The default pipeline inbox, whatever lane is set: <root>/data/pipeline.md,
 * or a legacy <root>/pipeline.md when only that one exists. Mirrors the core's
 * defaultPipelinePath in path-resolver.mjs.
 *
 * @param {string} root Absolute data root (careerOpsRoot()).
 * @returns {string} absolute path to the default pipeline inbox
 */
export function defaultPipelinePath(root) {
  const current = path.join(root, "data", "pipeline.md");
  const legacy = path.join(root, "pipeline.md");
  return !fs.existsSync(current) && fs.existsSync(legacy) ? legacy : current;
}

/** The CAREER_OPS_PIPELINE value the core child would see: the shell's, or —
 *  when the shell has none — the data-root .env's, as dotenv would set it. */
function laneOverride(root, env) {
  if (Object.prototype.hasOwnProperty.call(env, "CAREER_OPS_PIPELINE")) {
    return env.CAREER_OPS_PIPELINE?.trim() || "";
  }
  const fromFile = readEnvFile(root)["CAREER_OPS_PIPELINE"];
  return typeof fromFile === "string" ? fromFile.trim() : "";
}

// Parsed like scan.mjs: dotenv's own reader (util.parseEnv), with a final line
// break so a last assignment without one keeps its value on every supported
// Node release. Only a missing .env is an empty set of settings: a .env that
// is there but unreadable (EACCES, EISDIR) throws, because silently reading the
// default inbox would skip the lane the file names.
function readEnvFile(root) {
  let contents;
  try {
    contents = fs.readFileSync(path.join(root, ".env"), "utf8");
  } catch (err) {
    if (err && err.code === "ENOENT") return {};
    throw err;
  }
  return parseEnv(contents.endsWith("\n") ? contents : `${contents}\n`);
}
