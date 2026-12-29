/**
 * batch/aggregate-tokens.mjs — Aggregate and display token usage for batch runs
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { estimateCost, formatK } from '../utils/token-tracker.mjs';
import { isReservedReportName } from '../lib/output-names.mjs';
import { isMainModule } from '../lib/is-main-module.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const STATE_FILE = path.join(ROOT, 'batch', 'batch-state.tsv');
const LOGS_DIR = path.join(ROOT, 'batch', 'logs');
const REPORTS_DIR = path.join(ROOT, 'reports');

export function parseTokenVal(str) {
  if (!str) return 0;
  str = str.toLowerCase().replace(/,/g, '').trim();
  // A cell that is only a suffix ("k") parses to NaN, and NaN tokens print as
  // "NaNk" and poison the total, so anything that is not a number is 0.
  const n = str.endsWith('k') ? parseFloat(str.slice(0, -1)) * 1000 : parseInt(str, 10);
  return Number.isFinite(n) ? Math.round(n) : 0;
}


// The steps the report starts with; a log naming one of them in another case
// belongs in that row.
const KNOWN_STEPS = ['scan', 'evaluation', 'pdf payload'];

function main() {
  if (!fs.existsSync(STATE_FILE)) {
    console.log('No state file found.');
    return;
  }

  const lines = fs.readFileSync(STATE_FILE, 'utf-8').split('\n');
  const workers = [];

  for (const line of lines) {
    const parts = line.split('\t');
    if (parts.length < 6) continue;
    // Skip the header row by what it says, not by its position: a state file
    // that lost its header row (an older file, one a tool rewrote) used to lose
    // its first offer here, and with it that offer's share of the run's tokens.
    if (parts[0]?.trim() === 'id') continue;
    const id = parts[0]?.trim();
    const status = parts[2]?.trim();
    const report_num = parts[5]?.trim();
    
    if (!id || !report_num || report_num === '-' || report_num === 'report_num') continue;

    // Sanitize to prevent path traversal
    const safeId = /^[\w-]+$/.test(id) ? id : null;
    const safeReportNum = /^[\w-]+$/.test(report_num) ? report_num : null;
    if (!safeId || !safeReportNum) continue;

    const logFile = path.join(LOGS_DIR, `${safeReportNum}-${safeId}.log`);
    const resolvedLogFile = path.resolve(logFile);
    if (!resolvedLogFile.startsWith(path.resolve(LOGS_DIR) + path.sep)) continue;

    if (fs.existsSync(resolvedLogFile)) {
      workers.push({ id: safeId, report_num: safeReportNum, status, logFile: resolvedLogFile });
    }
  }

  if (workers.length === 0) {
    console.log('No worker logs found.');
    return;
  }

  const reportFiles = fs.existsSync(REPORTS_DIR) ? fs.readdirSync(REPORTS_DIR) : [];
  
  const aggregated = {
    scan: { prompt: 0, completion: 0, cached: 0, isZero: true },
    evaluation: { prompt: 0, completion: 0, cached: 0, isZero: true },
    'pdf payload': { prompt: 0, completion: 0, cached: 0, isZero: true },
  };

  console.log('\n=== Per-Worker Token Breakdown ===');
  let grandCost = 0;

  for (const w of workers) {
    const logContent = fs.readFileSync(w.logFile, 'utf-8');
    const steps = {
      scan: { prompt: 0, completion: 0, cached: 0, isZero: true },
      evaluation: { prompt: 0, completion: 0, cached: 0, isZero: true },
      'pdf payload': { prompt: 0, completion: 0, cached: 0, isZero: true },
    };

    // Try parsing printed Token breakdown block first
    const breakdownMatch = logContent.match(/Token breakdown:([\s\S]*?)(?:\n\n|\n[^\s]|$)/);
    let parsedFromBlock = false;

    if (breakdownMatch) {
      const blockContent = breakdownMatch[1];
      const stepLines = blockContent.split('\n');
      for (const line of stepLines) {
        const m = line.match(/^\s*([\w\s]+):\s*(.*)/);
        if (m) {
          // A log that capitalises a step the report already has ("Evaluation:")
          // must land in that step's row, not beside it as a second one with no
          // tokens. Only those three names are folded: a worker's own step names
          // stay as written, so two of them that differ only by case stay apart.
          const written = m[1].trim();
          const stepName = KNOWN_STEPS.includes(written.toLowerCase()) ? written.toLowerCase() : written;
          const val = m[2].trim();
          if (stepName === 'total') continue;

          if (!steps[stepName]) {
            steps[stepName] = { prompt: 0, completion: 0, cached: 0, isZero: true };
          }

          if (val.includes('(zero-token by design)')) {
            steps[stepName].isZero = true;
          } else {
            steps[stepName].isZero = false;
            const promptMatch = val.match(/([\d.,]+k?)\s*prompt/i);
            const compMatch = val.match(/([\d.,]+k?)\s*completion/i);
            const cachedMatch = val.match(/cached:\s*([\d.,]+k?)/i);

            if (promptMatch) steps[stepName].prompt = parseTokenVal(promptMatch[1]);
            if (compMatch) steps[stepName].completion = parseTokenVal(compMatch[1]);
            if (cachedMatch) steps[stepName].cached = parseTokenVal(cachedMatch[1]);
          }
        }
      }
      parsedFromBlock = true;
    }

    // Fallback: parse raw Claude CLI token output from log
    if (!parsedFromBlock) {
      const inputRegex = /(\d[\d,.]*k?)\s*(?:input|prompt)/i;
      const outputRegex = /(\d[\d,.]*k?)\s*(?:output|completion|candidate)/i;
      
      const lines = logContent.split('\n');
      let promptTokens = 0;
      let completionTokens = 0;
      
      for (const line of lines) {
        if (line.toLowerCase().includes('token') || line.toLowerCase().includes('usage:')) {
          const inM = line.match(inputRegex);
          const outM = line.match(outputRegex);
          if (inM) promptTokens = parseTokenVal(inM[1]);
          if (outM) completionTokens = parseTokenVal(outM[1]);
        }
      }

      if (promptTokens || completionTokens) {
        steps.evaluation = {
          prompt: promptTokens,
          completion: completionTokens,
          cached: 0,
          isZero: false
        };
      }
    }

    // Extract model and provider from metadata line if present
    const metaMatch = logContent.match(/\(metadata:\s*model=([^,\s)]+),\s*provider=([^)\s]+)\)/);
    let model = null;
    let provider = 'unknown';
    if (metaMatch) {
      model = metaMatch[1];
      provider = metaMatch[2];
    }

    // Print per-worker breakdown
    const reportFile = reportFiles.find(f => f.startsWith(`${w.report_num}-`) && !isReservedReportName(f));
    let label = `Worker #${w.id} (report ${w.report_num})`;
    if (reportFile) {
      const parts = reportFile.replace(/\.md$/, '').split('-');
      if (parts.length >= 2) {
        const companyName = parts[1].replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
        label = `Worker #${w.id} (${companyName}, report ${w.report_num})`;
      }
    }

    console.log(`\n${label}:`);
    let workerTotalTokens = 0;

    for (const [stepName, stepData] of Object.entries(steps)) {
      const padLabel = (stepName + ':').padEnd(15);
      if (stepData.isZero) {
        console.log(`  ${padLabel}(zero-token by design)`);
      } else {
        const pK = formatK(stepData.prompt);
        const cK = formatK(stepData.completion);
        let line = `  ${padLabel}${pK} prompt / ${cK} completion`;
        if (stepData.cached > 0) {
          line += ` (cached: ${formatK(stepData.cached)})`;
        }
        console.log(line);

        if (!aggregated[stepName]) {
          aggregated[stepName] = { prompt: 0, completion: 0, cached: 0, isZero: true };
        }
        aggregated[stepName].prompt += stepData.prompt;
        aggregated[stepName].completion += stepData.completion;
        aggregated[stepName].cached += stepData.cached;
        aggregated[stepName].isZero = false;

        workerTotalTokens += stepData.prompt + stepData.completion;
      }
    }

    const padTotal = 'total:'.padEnd(15);
    if (model !== null) {
      const workerUsage = Object.values(steps).reduce((acc, s) => {
        if (!s.isZero) {
          acc.prompt_tokens += s.prompt;
          acc.completion_tokens += s.completion;
          acc.cached_tokens += s.cached;
        }
        return acc;
      }, { prompt_tokens: 0, completion_tokens: 0, cached_tokens: 0 });
      const workerCost = estimateCost(model, workerUsage, provider, { roundedTotal: true });
      if (workerCost !== null) {
        if (grandCost !== null) grandCost += workerCost;
        console.log(`  ${padTotal}${formatK(workerTotalTokens)} tokens ($${workerCost.toFixed(4)})`);
      } else {
        grandCost = null;
        console.log(`  ${padTotal}${formatK(workerTotalTokens)} tokens (est. cost n/a)`);
      }
    } else {
      grandCost = null;
      console.log(`  ${padTotal}${formatK(workerTotalTokens)} tokens (est. cost n/a — no model metadata found)`);
    }
  }

  // Print Aggregated Summary
  console.log('\n=== Aggregated Token Breakdown ===');
  let grandTotalTokens = 0;

  for (const [stepName, stepData] of Object.entries(aggregated)) {
    const padLabel = (stepName + ':').padEnd(15);
    if (stepData.isZero) {
      console.log(`  ${padLabel}(zero-token by design)`);
    } else {
      const pK = formatK(stepData.prompt);
      const cK = formatK(stepData.completion);
      let line = `  ${padLabel}${pK} prompt / ${cK} completion`;
      if (stepData.cached > 0) {
        line += ` (cached: ${formatK(stepData.cached)})`;
      }
      console.log(line);

      grandTotalTokens += stepData.prompt + stepData.completion;
    }
  }

  const padTotal = 'total:'.padEnd(15);
  const cost = grandCost === null ? 'est. cost n/a' : `$${grandCost.toFixed(4)}`;
  console.log(`  ${padTotal}${formatK(grandTotalTokens)} tokens (${cost})\n`);
}

const USAGE = `Usage: node batch/aggregate-tokens.mjs

Prints the token usage and estimated cost of the last batch run, per worker
and in total, from batch/batch-state.tsv, the worker logs in batch/logs/ and
the report names in reports/. batch-runner.sh runs it at the end of a batch.
It writes nothing.`;

if (isMainModule(import.meta.url)) {
  // --help used to fall through and print the last batch's breakdown instead.
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    process.stdout.write(`${USAGE}\n`);
  } else {
    main();
  }
}
