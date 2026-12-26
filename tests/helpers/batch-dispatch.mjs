// The worker dispatch block of batch/batch-runner.sh, for the suites that run
// it on its own (batch-runner-cli-dispatch, -arg-cap, -grok-prompt,
// -grok-timeout). The block opens the retry loop (`while true; do`) and ends
// at the worker launch; a caller closes the loop after one attempt.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from '../helpers.mjs';

const SRC = readFileSync(join(ROOT, 'batch/batch-runner.sh'), 'utf8').replace(/\r\n/g, '\n');

/** From the task-file setup to the worker launch, or null when the runner changed shape. */
export const dispatchBlock = SRC.match(
  /  local task_file=""\n  local -a model_args=\(\)\n[\s\S]*?\n      run_worker "\$\{worker_argv\[@\]\}"[^\n]*\n    fi\n/,
)?.[0] ?? null;

/**
 * Shell lines that set what process_offer() and check_prerequisites() would
 * have set before the block runs. WORKER_PROMPT_DELIVERY comes from
 * lib/headless-launch.mjs exactly as check_prerequisites reads it.
 *
 * @param {{cli: string, model?: string, batchDir: string, prompt?: string, resolvedPrompt: string, logFile: string}} opts
 * @returns {string[]}
 */
export function dispatchPrelude({ cli, model = '', batchDir, prompt = 'JOB PROMPT', resolvedPrompt, logFile }) {
  return [
    `CLI=${shq(cli)}`,
    `RESOLVED_MODEL=${shq(model)}`,
    `PROJECT_DIR=${shq(ROOT.replace(/\\/g, '/'))}`,
    'IFS=$\'\\t\' read -r _ WORKER_PROMPT_DELIVERY <<< "$(node "$PROJECT_DIR/lib/headless-launch.mjs" info --worker batch --cli "$CLI")"',
    'id=7',
    `BATCH_DIR=${shq(batchDir)}`,
    `prompt=${shq(prompt)}`,
    `resolved_prompt=${shq(resolvedPrompt)}`,
    `log_file=${shq(logFile)}`,
  ];
}

/** Single-quote for bash, so `$` and backticks in a checkout path stay literal. */
function shq(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}
