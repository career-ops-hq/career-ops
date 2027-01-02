import { readFileSync } from 'fs';
import { join } from 'path';
import { fileURLToPath } from 'url';
import { pass, fail } from './helpers.mjs';

// The wording of Signal 16 is in tests/prompt-rules-contract.test.mjs.
const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const apply = readFileSync(join(ROOT, 'modes', 'apply.md'), 'utf8');
const batch = readFileSync(join(ROOT, 'batch', 'batch-prompt.md'), 'utf8');

console.log('\nFixed-term contract disclosure (#4534)');

function check(label, condition, detail) {
  if (condition) pass(label);
  else fail(`${label}: ${detail}`);
}

const applyStep = apply.match(/## Step 5e — Fixed-term contract disclosure[\s\S]*?(?=\n\*\*Applying to several roles)/)?.[0] ?? '';
check('apply has a fixed-term preflight step', Boolean(applyStep), 'missing Step 5e');
check(
  'apply reads only the JD on an unsaved draft',
  /On the \*\*Draft without saving\*\* path \(Step 5\), read only the visible JD text/.test(applyStep),
  'Step 5e reads the set-aside report\'s Block G on the Draft without saving path'
);
check(
  'apply warns before drafting and then continues',
  /Before drafting answers/i.test(applyStep)
    && /Warn once and continue immediately/i.test(applyStep)
    && /never require acknowledgment/i.test(applyStep),
  'warn-before-answer or continuation behavior is missing',
);
check(
  'apply never fills, blocks, or invents terms',
  /Never auto-answer or alter a form field/i.test(applyStep)
    && /never block or discourage/i.test(applyStep)
    && /Never invent a duration, percentage premium, market rate, entitlement/i.test(applyStep),
  'apply safety boundary is incomplete',
);

check(
  'both batch templates expose the fixed-term result',
  batch.match(/\| Fixed-term contract \|/g)?.length === 2
    && batch.match(/fixed_term: "\{detected \| not_detected \| not_evaluated\}"/g)?.length === 2,
  'human or machine summary field is missing',
);
