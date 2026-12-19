/**
 * lib/eval-context.mjs — the context every direct-API evaluator sends with a posting.
 *
 * gemini-eval, batch-evaluate-gemini, ollama-eval, openai-eval and
 * openrouter-runner have no file tools, so the rules an agent CLI reads for
 * itself have to be in the prompt. Each engine used to assemble them on its
 * own, and the copies drifted: openrouter never sent modes/_custom.md or the
 * pay rule, and batch-evaluate-gemini sent no pay rule and told the model to
 * write in English whatever language.output said. This module owns that
 * context, so every engine sends the same rules for the same profile:
 *
 *   - the mode files language.modes_dir selects (lib/eval-mode-files.mjs),
 *   - the user's modes/_custom.md house rules, read from the data root,
 *   - the language.output instruction,
 *   - the operating rules for an evaluation without tools: the no-invented-pay
 *     rule, Block G from the posting text alone, and the SCORE_SUMMARY block
 *     the engines parse with parseScoreSummary().
 *
 * Each engine still decides how to read a mode file (a placeholder for a
 * missing file, or openrouter's tool-section strip) and how to lay the pieces
 * out around its own budget and redaction. Tracker rows go through
 * trackerTsvLine() in lib/tracker-addition.mjs.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CUSTOM_RULES_LABEL } from './context-budget.mjs';
import { NO_INVENTED_PAY_RULE } from './eval-evidence.mjs';
import { assembleEvalModeText, describeEvalModeFiles, resolveEvalModeFiles } from './eval-mode-files.mjs';
import { outputLanguageInstruction, parseModesDir, parseOutputLanguage } from '../profile-language.mjs';

const RULE = '═══════════════════════════════════════════════════════';

/** The block every engine asks for at the end of a report and reads back with parseScoreSummary(). */
export const SCORE_SUMMARY_FORMAT = `---SCORE_SUMMARY---
COMPANY: <company name or "Unknown">
ROLE: <role title>
SCORE: <global score as decimal, e.g. 3.8>
ARCHETYPE: <detected archetype>
LEGITIMACY: <High Confidence | Proceed with Caution | Suspicious>
---END_SUMMARY---`;

/**
 * The user's modes/_custom.md, or '' when there is none. An absent file is a
 * valid end state (AGENTS.md), so it is not warned about.
 *
 * @param {string} dataRoot
 * @returns {string}
 */
export function readCustomRules(dataRoot) {
  const path = join(dataRoot, 'modes', '_custom.md');
  if (!existsSync(path)) return '';
  return readFileSync(path, 'utf-8').replace(/^﻿/, '').trim();
}

/**
 * _custom.md under its label, for an engine that lays out its own prompt.
 *
 * @param {string} customContent
 * @returns {string} The labelled section, or '' when there are no house rules.
 */
export function customRulesSection(customContent) {
  return customContent ? `${RULE}\n${CUSTOM_RULES_LABEL}\n${RULE}\n${customContent}` : '';
}

/**
 * Resolve and read the shared evaluation context for one profile, and log the
 * mode files on the one `Mode files:` line the parity test reads.
 *
 * @param {object} opts
 * @param {string} opts.codeRoot - The checkout holding modes/.
 * @param {string} opts.dataRoot - The data root holding modes/_custom.md.
 * @param {string} opts.profileYml - Raw config/profile.yml text ('' when absent).
 * @param {(rel: string) => string} opts.readModeFile - Reads one mode file by its path under codeRoot.
 * @returns {{modeFiles: object, sharedContent: string, evaluationContent: string, customContent: string, languageInstruction: string}}
 */
export function loadEvalContext({ codeRoot, dataRoot, profileYml, readModeFile }) {
  const modeFiles = resolveEvalModeFiles(codeRoot, parseModesDir(profileYml));
  for (const warning of modeFiles.warnings) console.warn(`⚠️  ${warning}`);
  const { sharedContent, evaluationContent } = assembleEvalModeText(modeFiles, readModeFile);
  console.log(`🧭  Mode files: ${describeEvalModeFiles(modeFiles)}`);
  return {
    modeFiles,
    sharedContent,
    evaluationContent,
    customContent: readCustomRules(dataRoot),
    languageInstruction: outputLanguageInstruction(parseOutputLanguage(profileYml)),
  };
}

/**
 * The operating rules an evaluation without tools ends its system prompt with.
 *
 * @param {string} languageInstruction - From loadEvalContext().
 * @returns {string}
 */
export function evaluationRules(languageInstruction) {
  return `${RULE}
IMPORTANT OPERATING RULES FOR THIS SESSION
${RULE}
1. You do NOT have access to WebSearch, Playwright, or file writing tools.
   - ${NO_INVENTED_PAY_RULE}
   - Block G (Legitimacy): analyze the JD text only; skip URL/page freshness checks.
   - Post-evaluation file saving is handled by the script, not by you.
2. ${languageInstruction}
3. Generate Blocks A through G in full.
4. At the very end, output this exact machine-readable block:

${SCORE_SUMMARY_FORMAT}
`;
}
