#!/usr/bin/env node
/**
 * token-proxy.mjs — Local Headroom Proxy + Caveman Token Optimizer CLI for career-ops
 *
 * Manages a local Headroom context-optimization proxy (127.0.0.1:8787), previews
 * deterministic Caveman prompt compression across career-ops mode files, inspects
 * token savings, and wraps any AI coding CLI (`claude`, `codex`, `opencode`,
 * `gemini`, `grok`, `kimi`, `copilot`, ...) with local Headroom + Caveman env vars.
 *
 * Usage:
 *   node token-proxy.mjs status [--json]
 *   node token-proxy.mjs start [--port 8787] [--mode cache|token] [--lossless] [--openrouter]
 *   node token-proxy.mjs stop
 *   node token-proxy.mjs preview [--ultra] [--json]
 *   node token-proxy.mjs savings
 *   node token-proxy.mjs wrap [--ultra] [--caveman-layer] [--no-headroom] <cmd> [args...]
 */

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { getCareerOpsRoot } from './path-resolver.mjs';
import { isMainModule } from './lib/is-main-module.mjs';
import { resolveCliLaunch } from './lib/agent-launch.mjs';
import { buildBudgetedPrompt, estimateTokens } from './lib/context-budget.mjs';
import {
  DEFAULT_HEADROOM_HOST,
  DEFAULT_HEADROOM_PORT,
  buildAgentProxyEnv,
  cavemanCompressMarkdown,
  detectInstalledTool,
  ensureHeadroomProxy,
  probeHeadroomProxy,
  readHeadroomState,
  resolveCavemanMode,
  stopHeadroomProxy,
} from './lib/token-optimizer.mjs';

const CODE_ROOT = dirname(fileURLToPath(import.meta.url));
const DATA_ROOT = getCareerOpsRoot();

const USAGE = `Usage: node token-proxy.mjs <command> [options]

Commands:
  status [--json]            Show local Headroom proxy and Caveman optimization status
  start [options]            Start background Headroom optimization proxy (default 127.0.0.1:8787)
  stop                       Stop managed Headroom proxy daemon
  preview [--ultra] [--json] Measure Caveman + context-budget token reduction on career-ops prompts
  savings                    Display Headroom durable savings + Caveman stats
  wrap [options] <cmd> ...   Run an AI CLI or script through local Headroom proxy + Caveman mode

Start options:
  --port <N>                 Port to bind Headroom proxy (default: 8787)
  --mode <cache|token>       Headroom mode: cache (KV-cache friendly, default) or token (max compression)
  --lossless                 Enable lossless marker-free Headroom compression
  --openrouter               Point Headroom's /v1 OpenAI passthrough at OpenRouter

Wrap options:
  --ultra                    Use ultracave mode instead of standard caveman
  --caveman-layer            Also wrap execution inside \`caveman run --workflow career-ops --\`
  --no-headroom              Skip starting/routing through local Headroom proxy
  --help, -h                 Show this help message
`;

async function loadDotenv() {
  try {
    const { config } = await import('dotenv');
    config({ path: [join(DATA_ROOT, '.env'), join(process.cwd(), '.env')], quiet: true });
  } catch {
    // dotenv optional
  }
}

/**
 * Measure token savings across career-ops mode files without mutating disk.
 * @param {'caveman' | 'ultracave'} [mode='caveman']
 */
export function measureRepoPromptSavings(mode = 'caveman') {
  const targets = [
    'modes/_shared.md',
    'modes/oferta.md',
    'modes/_writing.md',
    'modes/pdf.md',
    'batch/batch-prompt.md',
  ];
  const files = [];
  let totalBefore = 0;
  let totalAfter = 0;

  for (const rel of targets) {
    const abs = join(CODE_ROOT, rel);
    if (!existsSync(abs)) continue;
    const raw = readFileSync(abs, 'utf-8');
    const res = cavemanCompressMarkdown(raw, { mode });
    totalBefore += res.beforeTokens;
    totalAfter += res.afterTokens;
    files.push({
      file: rel,
      beforeTokens: res.beforeTokens,
      afterTokens: res.afterTokens,
      savedTokens: res.savedTokens,
      savedPct: res.savedPct,
    });
  }

  const sharedRaw = existsSync(join(CODE_ROOT, 'modes/_shared.md'))
    ? readFileSync(join(CODE_ROOT, 'modes/_shared.md'), 'utf-8')
    : '';
  const ofertaRaw = existsSync(join(CODE_ROOT, 'modes/oferta.md'))
    ? readFileSync(join(CODE_ROOT, 'modes/oferta.md'), 'utf-8')
    : '';
  const baselineEval = buildBudgetedPrompt({
    sharedContent: sharedRaw,
    ofertaContent: ofertaRaw,
    cvContent: '',
    jdText: '',
    jdInContext: false,
    noCompress: true,
  });
  const optimizedEval = buildBudgetedPrompt({
    sharedContent: sharedRaw,
    ofertaContent: ofertaRaw,
    cvContent: '',
    jdText: '',
    jdInContext: false,
    cavemanMode: mode,
    pruneGenerationSections: true,
    headlessToolless: true,
  });

  const evalBefore = estimateTokens(baselineEval.contextBody);
  const evalAfter = estimateTokens(optimizedEval.contextBody);
  const evalSaved = Math.max(0, evalBefore - evalAfter);
  const evalSavedPct = evalBefore > 0 ? Number(((evalSaved / evalBefore) * 100).toFixed(1)) : 0;

  return {
    mode,
    files,
    totals: {
      beforeTokens: totalBefore,
      afterTokens: totalAfter,
      savedTokens: Math.max(0, totalBefore - totalAfter),
      savedPct: totalBefore > 0 ? Number((((totalBefore - totalAfter) / totalBefore) * 100).toFixed(1)) : 0,
    },
    evalPrompt: {
      beforeTokens: evalBefore,
      afterTokens: evalAfter,
      savedTokens: evalSaved,
      savedPct: evalSavedPct,
      prunedSections: optimizedEval.budgetReport.removed,
    },
  };
}

async function cmdStatus(args) {
  const jsonOut = args.includes('--json');
  const headroomTool = detectInstalledTool('headroom');
  const cavemanTool = detectInstalledTool('caveman');

  const host = process.env.HEADROOM_HOST || DEFAULT_HEADROOM_HOST;
  const port = Number(process.env.HEADROOM_PORT || DEFAULT_HEADROOM_PORT);
  const headroomState = readHeadroomState(DATA_ROOT);
  const headroomUrl = (
    process.env.HEADROOM_PROXY_URL ||
    headroomState?.baseUrl ||
    `http://${host}:${port}`
  ).replace(/\/$/, '');
  const headroomLive = await probeHeadroomProxy(headroomUrl, 450);

  const cavemanMode = resolveCavemanMode();
  const preview = measureRepoPromptSavings(cavemanMode === 'off' ? 'caveman' : cavemanMode);

  const status = {
    caveman: {
      mode: cavemanMode,
      cliInstalled: cavemanTool.installed,
    },
    headroom: {
      cliInstalled: headroomTool.installed,
      proxyLive: headroomLive,
      proxyUrl: headroomUrl,
      managedPid: headroomState?.pid ?? null,
      openaiUpstream: headroomState?.openaiUpstream ?? null,
    },
    promptOptimization: preview.evalPrompt,
  };

  if (jsonOut) {
    console.log(JSON.stringify(status, null, 2));
    return;
  }

  console.log('\ncareer-ops Token Optimizer Status');
  console.log('=================================');
  console.log(`Caveman mode:      ${cavemanMode} (CLI: ${cavemanTool.installed ? 'installed' : 'not found'})`);
  console.log(`Headroom proxy:    ${headroomLive ? `LIVE at ${headroomUrl}` : `not running (${headroomUrl})`} (CLI: ${headroomTool.installed ? 'installed' : 'not found'})`);
  console.log(
    `Eval prompt diet:  ${preview.evalPrompt.beforeTokens} -> ${preview.evalPrompt.afterTokens} tokens ` +
    `(-${preview.evalPrompt.savedTokens} tokens / -${preview.evalPrompt.savedPct}% per evaluation before proxy compression)`
  );
  if (cavemanMode === 'off') {
    console.log('\nTip: Enable opt-in Caveman compression with CAREER_OPS_CAVEMAN=caveman (or ultracave).');
  }
  if (!headroomLive && headroomTool.installed) {
    console.log('Tip: Start local Headroom proxy with: node token-proxy.mjs start');
  }
  console.log('');
}

async function cmdStart(args) {
  let port = Number(process.env.HEADROOM_PORT || DEFAULT_HEADROOM_PORT);
  let mode = process.env.HEADROOM_MODE === 'token' ? 'token' : 'cache';
  let lossless = false;
  let openrouter = undefined;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--port' && args[i + 1]) {
      port = Number(args[++i]);
    } else if (args[i].startsWith('--port=')) {
      port = Number(args[i].slice('--port='.length));
    } else if (args[i] === '--mode' && args[i + 1]) {
      const m = args[++i];
      if (m !== 'cache' && m !== 'token') {
        console.error(`Error: --mode must be 'cache' or 'token', got "${m}"`);
        process.exit(1);
      }
      mode = m;
    } else if (args[i].startsWith('--mode=')) {
      const m = args[i].slice('--mode='.length);
      if (m !== 'cache' && m !== 'token') {
        console.error(`Error: --mode must be 'cache' or 'token', got "${m}"`);
        process.exit(1);
      }
      mode = m;
    } else if (args[i] === '--lossless') {
      lossless = true;
    } else if (args[i] === '--openrouter') {
      openrouter = true;
    }
  }

  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error('Error: --port must be an integer between 1 and 65535.');
    process.exit(1);
  }

  const res = await ensureHeadroomProxy({
    port,
    mode,
    lossless,
    openrouter,
    dataRoot: DATA_ROOT,
  });

  if (!res.running) {
    console.error(`✗ Could not start Headroom proxy: ${res.reason}`);
    process.exit(1);
  }

  console.log(
    res.started
      ? `✓ Started Headroom proxy at ${res.baseUrl} (PID ${res.pid}, mode=${mode}, /v1 -> ${res.openaiUpstream})`
      : `✓ Headroom proxy already running at ${res.baseUrl} (/v1 -> ${res.openaiUpstream})`
  );
  console.log(`  Claude / Anthropic: ANTHROPIC_BASE_URL=${res.baseUrl}`);
  console.log(`  OpenAI / Codex:     OPENAI_BASE_URL=${res.baseUrl}/v1`);
}

async function cmdStop() {
  const res = await stopHeadroomProxy(DATA_ROOT);
  console.log(res.stopped ? `✓ ${res.detail}` : `ℹ ${res.detail}`);
}

function cmdPreview(args) {
  const mode = args.includes('--ultra') ? 'ultracave' : 'caveman';
  const jsonOut = args.includes('--json');
  const report = measureRepoPromptSavings(mode);
  if (jsonOut) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  console.log(`\nCaveman Prompt Compression Preview (mode: ${mode})`);
  console.log('====================================================');
  for (const f of report.files) {
    console.log(
      `  ${f.file.padEnd(24)} ${String(f.beforeTokens).padStart(6)} -> ${String(f.afterTokens).padStart(6)} tokens  (-${f.savedTokens} / -${f.savedPct}%)`
    );
  }
  console.log('----------------------------------------------------');
  console.log(
    `  ${'Mode files total'.padEnd(24)} ${String(report.totals.beforeTokens).padStart(6)} -> ${String(report.totals.afterTokens).padStart(6)} tokens  (-${report.totals.savedTokens} / -${report.totals.savedPct}%)`
  );
  console.log(
    `  ${'Eval system prompt'.padEnd(24)} ${String(report.evalPrompt.beforeTokens).padStart(6)} -> ${String(report.evalPrompt.afterTokens).padStart(6)} tokens  (-${report.evalPrompt.savedTokens} / -${report.evalPrompt.savedPct}%)`
  );
  if (report.evalPrompt.prunedSections.length > 0) {
    console.log(`  Pruned non-eval sections: ${report.evalPrompt.prunedSections.join(', ')}`);
  }
  console.log('');
}

function cmdSavings() {
  const cavemanMode = resolveCavemanMode();
  const preview = measureRepoPromptSavings(cavemanMode === 'off' ? 'caveman' : cavemanMode);
  console.log(
    `\n1. Opt-in Caveman Eval Prompt Diet: -${preview.evalPrompt.savedTokens} tokens (-${preview.evalPrompt.savedPct}%) per evaluation`
  );

  const headroomTool = detectInstalledTool('headroom');
  if (headroomTool.installed) {
    console.log('\n2. Headroom Durable Proxy Savings:');
    const launch = resolveCliLaunch('headroom', ['savings']);
    spawnSync(launch.command, launch.args, { stdio: 'inherit', windowsHide: false });
  } else {
    console.log('\n2. Headroom CLI not installed (pip install "headroom-ai[all]").');
  }

  const cavemanTool = detectInstalledTool('caveman');
  if (cavemanTool.installed) {
    console.log('\n3. Caveman Layer Stats:');
    const launch = resolveCliLaunch('caveman', ['stats']);
    spawnSync(launch.command, launch.args, { stdio: 'inherit', windowsHide: false });
  } else {
    console.log('\n3. Caveman CLI not installed.');
  }
}

async function cmdWrap(args) {
  let mode = 'caveman';
  let useCavemanLayer = false;
  let useHeadroom = true;
  let cmdIdx = -1;

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') {
      cmdIdx = i + 1;
      break;
    }
    if (a === '--ultra') {
      mode = 'ultracave';
    } else if (a === '--caveman-layer') {
      useCavemanLayer = true;
    } else if (a === '--no-headroom') {
      useHeadroom = false;
    } else if (!a.startsWith('--')) {
      cmdIdx = i;
      break;
    }
  }

  if (cmdIdx === -1 || cmdIdx >= args.length) {
    console.error('Usage: node token-proxy.mjs wrap [--ultra] [--caveman-layer] [--no-headroom] <cmd> [args...]');
    process.exit(1);
  }

  const targetBin = args[cmdIdx];
  const targetArgs = args.slice(cmdIdx + 1);
  const baseEnv = { ...process.env, CAREER_OPS_CAVEMAN: mode, CAVEMAN_DEFAULT_MODE: mode };

  if (useHeadroom) {
    const ensured = await ensureHeadroomProxy({ dataRoot: DATA_ROOT, env: baseEnv });
    if (ensured.running) {
      baseEnv.HEADROOM_PROXY_URL = ensured.baseUrl;
    }
  } else {
    delete baseEnv.HEADROOM_PROXY_URL;
    delete baseEnv.HEADROOM_OPENROUTER_URL;
    delete baseEnv.HEADROOM_GEMINI_URL;
    baseEnv.CAREER_OPS_HEADROOM = 'off';
  }

  const childEnv = buildAgentProxyEnv(baseEnv, useHeadroom ? { dataRoot: DATA_ROOT } : {});

  if (useCavemanLayer && detectInstalledTool('caveman', childEnv).installed) {
    const caveLaunch = resolveCliLaunch(
      'caveman',
      ['run', '--workflow', 'career-ops', '--', targetBin, ...targetArgs],
      { env: childEnv }
    );
    const res = spawnSync(caveLaunch.command, caveLaunch.args, {
      stdio: 'inherit',
      env: childEnv,
    });
    process.exitCode = res.status ?? 1;
    return;
  }

  const launch = resolveCliLaunch(targetBin, targetArgs, { env: childEnv });
  const res = spawnSync(launch.command, launch.args, {
    stdio: 'inherit',
    env: childEnv,
  });
  process.exitCode = res.status ?? 1;
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') {
    console.log(USAGE);
    return;
  }
  await loadDotenv();
  switch (cmd) {
    case 'status':
      return cmdStatus(rest);
    case 'start':
      return cmdStart(rest);
    case 'stop':
      return cmdStop();
    case 'preview':
      return cmdPreview(rest);
    case 'savings':
      return cmdSavings();
    case 'wrap':
    case 'run':
      return cmdWrap(rest);
    default:
      console.error(`Unknown command "${cmd}".\n\n${USAGE}`);
      process.exit(1);
  }
}

if (isMainModule(import.meta.url)) {
  main().catch((err) => {
    console.error(`token-proxy error: ${err?.message || err}`);
    process.exitCode = 1;
  });
}
