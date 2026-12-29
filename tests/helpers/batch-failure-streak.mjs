// The fixture that tests/batch-runner-failure-streak.test.mjs and
// tests/batch-runner-failure-streak-merge.test.mjs share: the real runner, with
// a stand-in worker CLI that fails, declines, pauses or finishes as told. The
// two live in separate files because each batch run costs seconds, and
// test-all.mjs gives every suite its own time budget.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { getBash, rmSync } from '../helpers.mjs';
import { SRC as source } from './batch-runner-fixture.mjs';

// Fills `dir` and returns the function that runs the runner there.
function runnerIn(dir) {
  const invoke = (script) => {
    writeFileSync(join(dir, 'run.sh'), `set -euo pipefail\n${script}\n`);
    try {
      return execFileSync(getBash(), ['run.sh'], {
        cwd: dir, encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'],
      }).trim();
    } catch (err) {
      // A run that ends with a hard failure exits non-zero by design, and the
      // summary it printed is still what the test reads. Anything that did not
      // even start has no output, and that error is real.
      if (err.stdout === undefined || err.stdout === null) throw err;
      return String(err.stdout).trim();
    }
  };
  mkdirSync(join(dir, 'batch'));
  writeFileSync(join(dir, 'batch/batch-runner.sh'), source);
  writeFileSync(join(dir, 'batch/batch-prompt.md'), 'Fixture prompt');
  writeFileSync(join(dir, 'reserve-report-num.mjs'), [
    'import { readFileSync, writeFileSync } from "node:fs";',
    'if (!process.argv.includes("--release")) {',
    '  let n = 0; try { n = Number(readFileSync("report-counter", "utf8")); } catch {}',
    '  writeFileSync("report-counter", String(n + 1));',
    '  console.log(String(n + 1).padStart(3, "0"));',
    '}',
  ].join('\n'));
  for (const script of ['merge-tracker', 'reconcile-pipeline', 'verify-pipeline']) {
    writeFileSync(join(dir, `${script}.mjs`), '// No external integrations in this fixture.\n');
  }
  // The merge says what it found, so a test can tell what was moved before it.
  writeFileSync(join(dir, 'merge-tracker.mjs'), [
    'import { existsSync, readdirSync } from "node:fs";',
    'const additions = "batch/tracker-additions";',
    'console.log(`merge sees: ${existsSync(additions) ? readdirSync(additions).join(" ") : ""}`);',
  ].join('\n'));
  const stateFile = join(dir, 'batch/batch-state.tsv');
  const run = ({ offers, ids = Array.from({ length: offers }, (_, i) => i + 1), acts, args = '', setup = '', state = [] }) => {
    writeFileSync(join(dir, 'batch/batch-input.tsv'), 'id\turl\tsource\tnotes\n'
      + ids.map(id => `${id}\thttps://example.com/job/${id}\ttest\tfixture\n`).join(''));
    rmSync(stateFile, { force: true });
    if (state.length) writeFileSync(stateFile, ['id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\tscore\terror\tretries', ...state, ''].join('\n'));
    rmSync(join(dir, 'report-counter'), { force: true });
    writeFileSync(join(dir, 'acts'), acts.join('\n') + '\n');
    const output = invoke(`
      : > calls.log
      claude() {
        local n act
        n=$(( $(wc -l < calls.log) + 1 ))
        echo called >> calls.log
        act=$(sed -n "\${n}p" acts)
        # A parallel run starts its workers in no fixed order, so this one goes by offer.
        [[ -z "\${DECLINED:-}" || "$*" != *"Batch ID: $DECLINED"* ]] || act=\${DECLINED_ACT:-decline}
        case "$act" in
          decline) printf '%s\\n' '\`\`\`json' '{"status":"failed","error":"could not read the posting"}' '\`\`\`'; return 0 ;;
          pause)
            for _ in {1..600}; do [[ ! -f all-started ]] || break; command sleep 0.05; done
            echo "You've hit your session limit"; return 1 ;;
          row) echo row > batch/tracker-additions/1.tsv; echo 'Login expired'; return 1 ;;
          finish)
            echo report > "reports/$(printf '%03d' "$(cat report-counter)")-role.md"
            echo finished > batch/tracker-additions/1.tsv
            printf '%s\\n' '\`\`\`json' '{"status":"completed","score":4.2,"error":null}' '\`\`\`'; return 0 ;;
          *) echo 'Login expired · Run /login to sign in again, or re-authenticate your Anthropic profile'; return 1 ;;
        esac
      }
      curl() { return 1; }
      # sleep is stubbed, so the worker-timeout watchdog would count its
      # seconds in no time; --worker-timeout 0 turns it off.
      sleep() { :; }
      ${setup}
      source batch/batch-runner.sh --model fixture --worker-timeout 0 ${args}`);
    const calls = readFileSync(join(dir, 'calls.log'), 'utf8').trim().split('\n').filter(Boolean).length;
    const rows = readFileSync(stateFile, 'utf8').trim().split('\n').slice(1).map(l => l.split('\t'));
    return { output, calls, rows };
  };
  return run;
}

/**
 * Call `body` with a temp tree and a function that runs the runner in it.
 *
 * @param {(ctx: {dir: string, run: Function}) => void} body - `run` takes the
 *   offers (a count, or their ids), what the CLI does on each call (`acts`),
 *   runner arguments, extra shell setup and earlier state rows. It returns the
 *   runner's output, how often the CLI was called and the state rows left.
 */
export function withFailureStreakRunner(body) {
  const dir = mkdtempSync(join(tmpdir(), 'batch-failure-streak-'));
  try {
    body({ dir, run: runnerIn(dir) });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
