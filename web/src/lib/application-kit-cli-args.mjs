// @ts-check
/**
 * application-kit-cli-args.mjs — the argv /api/application-kit starts its
 * worker with. Plain .mjs so tests/lib/application-kit-fencing.test.mjs can
 * import it directly (same pattern as claude-invocation.mjs).
 */

import { claudeScopeFlags, TOOL_SCOPES } from "./claude-invocation.mjs";
import { headlessCommand } from "./core/headless-launch.mjs";

/**
 * The argv for the kit worker, which runs as CAPS.localReadOnly.
 *
 * The argv is the CLI's `text` launch from core/headless-launch.mjs. Claude carries its permissions in the flags the caller passes, so
 * it gets --strict-mcp-config and the localReadOnly allow and deny lists, or
 * verifyClaudeArgs refuses the run (#8917). Read stays allowed so Claude can
 * open a prompt that spillOversizedPrompt moved to a file. The route parses
 * stdout as plain text, so there is no --output-format. Every other CLI keeps
 * its own argv: spawnHeadlessCli fences it for that runtime.
 *
 * @param {{id: string, args: (prompt: string) => string[]}} spec - The CLI's entry in clis.ts KNOWN.
 * @param {string} prompt
 * @returns {string[]}
 */
export function kitCliArgs(spec, prompt) {
  if (spec.id !== "claude") return spec.args(prompt);
  return [...headlessCommand({ worker: "text", cli: "claude", prompt }).args, ...claudeScopeFlags(TOOL_SCOPES.localReadOnly)];
}
