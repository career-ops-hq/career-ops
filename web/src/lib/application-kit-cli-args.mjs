// @ts-check
/**
 * application-kit-cli-args.mjs — the argv /api/application-kit starts its
 * worker with. Plain .mjs so tests/lib/application-kit-fencing.test.mjs can
 * import it directly (same pattern as claude-invocation.mjs).
 */

import { TOOL_SCOPES } from "./claude-invocation.mjs";

/**
 * The argv for the kit worker, which runs as CAPS.localReadOnly.
 *
 * Claude carries its permissions in the flags the caller passes, so it needs
 * --strict-mcp-config and the localReadOnly allow and deny lists, or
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
  const scope = TOOL_SCOPES.localReadOnly;
  return [
    "-p", prompt,
    "--permission-mode", "acceptEdits",
    "--strict-mcp-config",
    "--allowedTools", scope.allowed,
    "--disallowedTools", scope.disallowed,
  ];
}
