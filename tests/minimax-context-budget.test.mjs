import { pass, fail } from './helpers.mjs';
import { buildBudgetedPrompt, DEFAULT_MAX_TOKENS, DEFAULT_SAFETY_MARGIN } from '../lib/context-budget.mjs';

const cases = [["MiniMax-M4", 1000000], ["MiniMax-M3.1-Flash", 1000000], ["MiniMax-M3", 1000000], ["MiniMax-M2.7", 204800]];
for (const [modelName, contextWindow] of cases) {
  const jdText = 'x'.repeat((DEFAULT_MAX_TOKENS + 1000) * 4);
  const result = buildBudgetedPrompt({ modelName, jdText });
  if (result.budgetReport.budget === contextWindow - DEFAULT_SAFETY_MARGIN
      && !result.budgetReport.overBudget) {
    pass(modelName + ' accepts a prompt above the fallback context budget');
  } else {
    fail(modelName + ' did not use its context window');
  }
  const oversized = buildBudgetedPrompt({ modelName, jdText: 'x'.repeat(contextWindow * 4) });
  if (oversized.budgetReport.overBudget) pass(modelName + ' reserves output space');
  else fail(modelName + ' did not reserve output space');
  const override = buildBudgetedPrompt({ modelName, maxTokens: 16000 });
  if (override.budgetReport.budget === 16000 - DEFAULT_SAFETY_MARGIN) pass(modelName + ' honors an explicit budget');
  else fail(modelName + ' ignored an explicit budget');
}
// Reserve the output cap and evaluator framing, then allow for the section estimator's 12% error.
for (const [outputCap, inputLimit] of [[4096, 869186], [32768, 843955], [262144, 642104]]) {
  const input = 'x'.repeat(inputLimit * 4);
  const opts = { modelName: 'MiniMax-M4', outputTokens: outputCap };
  const atLimit = buildBudgetedPrompt({ ...opts, jdText: input });
  const aboveLimit = buildBudgetedPrompt({ ...opts, jdText: input + 'xxxx' });
  const withOptionalSection = buildBudgetedPrompt({ ...opts, jdText: input, sharedContent: '## Voice DNA\nOptional writing guidance.' });
  if (!atLimit.budgetReport.overBudget && aboveLimit.budgetReport.overBudget
      && withOptionalSection.budgetReport.removed.includes('Voice DNA') && !withOptionalSection.budgetReport.overBudget) {
    pass(`M4 leaves framing and estimation headroom with an output cap of ${outputCap}`);
  } else {
    fail(`M4 input budget boundary was incorrect for output cap ${outputCap}`);
  }
}
for (const modelName of [undefined, 'unknown-model', 'constructor']) {
  const result = buildBudgetedPrompt({ modelName });
  if (result.budgetReport.budget === DEFAULT_MAX_TOKENS - DEFAULT_SAFETY_MARGIN) pass('Unknown models retain the default context budget');
  else fail('Unknown model changed the default context budget');
}
