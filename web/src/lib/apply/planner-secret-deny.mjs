/**
 * planner-secret-deny.mjs - the Claude deny rules that keep the apply planner
 * away from secret files.
 *
 * Plain .mjs with only node:path, so `node --test` imports it with no build step
 * and no `@/` alias loader (web/AGENTS.md "Testing"). planner.ts is the one
 * caller and re-exports SECRET_READ_DENY.
 */
import path from "node:path";

/**
 * Secrets the planner must never open. The planner reads a live application
 * form, so a hostile label can ask it to read a file and type the contents into
 * the page. The prompts fence the form text as untrusted data; this deny list
 * is the second layer, on the one runtime that can express it. Claude applies
 * Read rules to Glob and Grep as well, and the patterns are relative to the
 * planner's cwd, the data root, where `.env` holds the API keys (and where
 * docs/BACKUP_STRATEGIES.md suggests `.career-ops.env`). No other CLI can
 * express it, which is why the prompt fencing stays the primary fix.
 */
export const SECRET_READ_DENY = "Read(**/.env),Read(**/.env.*),Read(**/*.env)";

/**
 * The Claude deny list for the planner's secrets, and the extra directory it may
 * be granted with `--add-dir` (#8433).
 *
 * SECRET_READ_DENY is relative to the cwd, and Claude Code's permissions docs
 * describe such a rule as covering the cwd. On a split-root install the planner
 * is also granted the code root, which can hold a `.env` of its own (the
 * checkout's, or web/'s), so the same three patterns are repeated there as
 * absolute rules (`//abs/path/...`, Claude's spelling for a path from the
 * filesystem root; Windows paths are written in the POSIX form it normalizes
 * them to, `C:\x` → `//c/x`). In a real Claude Code 2.1.337 run the relative
 * rule also denied the added directory's `.env`, so on that version the
 * absolute rules are redundant; they stay because the docs promise only the cwd.
 *
 * A directory whose path cannot be written as a literal rule is NOT granted:
 * a comma would split the comma-joined deny list, a glob character (`* ? [ ] { }`)
 * or `!` would change what the pattern matches, and a UNC path has no drive form.
 * The planner then runs as it always has, with no `--add-dir`, rather than
 * reading a directory its secret deny does not cover. With no `addDir` the
 * result is SECRET_READ_DENY alone, so a single-root argv is unchanged.
 *
 * @param {string | undefined} addDir the directory codeRootAddDir() returned, if any
 * @param {NodeJS.Platform} [platform] whose path rules apply; a parameter so tests can cover Windows anywhere
 * @returns {{ deny: string, addDir?: string }}
 */
export function plannerSecretDeny(addDir, platform = process.platform) {
  if (!addDir) return { deny: SECRET_READ_DENY };
  const lib = platform === "win32" ? path.win32 : path.posix;
  let abs = lib.resolve(addDir);
  if (platform === "win32") {
    const drive = /^([A-Za-z]):[\\/]?(.*)$/.exec(abs);
    if (!drive) return { deny: SECRET_READ_DENY };
    abs = `/${drive[1].toLowerCase()}/${drive[2].replace(/\\/g, "/")}`;
  }
  if (/[,*?[\]{}!\\]/.test(abs)) return { deny: SECRET_READ_DENY };
  const base = `/${abs.replace(/\/+$/, "")}`;
  const rules = ["**/.env", "**/.env.*", "**/*.env"].map((glob) => `Read(${base}/${glob})`);
  return { deny: `${SECRET_READ_DENY},${rules.join(",")}`, addDir };
}
