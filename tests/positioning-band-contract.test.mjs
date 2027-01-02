// positioning_band is an optional evaluation contract (RFC #4720): a label that
// sits beside the 1-5 score and never changes it. Prompt prose is the behavior
// under test: tests/prompt-rules-contract.test.mjs pins the clauses, and this
// suite checks counts, order and that the Machine Summary parser keeps the fields.
import { readFileSync } from 'fs';
import { join } from 'path';
import { parseMachineSummary } from '../analyze-patterns.mjs';
import { pass, fail, ROOT } from './helpers.mjs';

console.log('\npositioning band - report and Machine Summary contract (#4720)');

const batch = readFileSync(join(ROOT, 'batch/batch-prompt.md'), 'utf8').replace(/\r\n/g, '\n');
const check = (ok, message) => (ok ? pass(message) : fail(message));

check(
  (batch.match(/^positioning_band: "\{challenge \| target \| safety_net \| out_of_scope \| unknown\}"$/gm) ?? []).length === 2,
  'positioning_band appears with the full enum in both batch Machine Summary examples',
);

for (const field of ['positioning_band_reason', 'positioning_band_evidence']) {
  check(
    (batch.match(new RegExp(`^${field}:`, 'gm')) ?? []).length === 2,
    `${field} appears in both batch Machine Summary examples`,
  );
}

check(
  ['role_family', 'seniority', 'required_experience', 'scope'].every((k) =>
    batch.split('\n').filter((l) => l === `  ${k}: "{supported | partial | unknown}"`).length === 2),
  'the four evidence inputs appear with supported / partial / unknown in both examples',
);

const rule = batch.split('\n').find((l) => l.startsWith('- `positioning_band` is an optional positioning label')) ?? '';
const order = ['(1) target archetype', '(2) required experience', '(3) responsibilities'];
check(
  order.every((s, i) => rule.includes(s) && (i === 0 || rule.indexOf(s) > rule.indexOf(order[i - 1]))),
  'the evidence inputs are listed in the agreed order',
);
check(
  batch.includes('- `## Score Evidence`, followed by one line `**Positioning band:**')
    && batch.indexOf('`**Positioning band:**') < batch.indexOf('- `## Extracted Keywords`'),
  'the batch saved-report list places the Positioning band line after Score Evidence',
);

const summary = parseMachineSummary([
  '## Machine Summary',
  '```yaml',
  'score: 3.8',
  'confidence: Medium',
  'positioning_band: challenge',
  'positioning_band_reason: "Aligned family, one scope band above the current level, with a stated experience floor gap."',
  'positioning_band_evidence:',
  '  role_family: supported',
  '  seniority: partial',
  '  required_experience: partial',
  '  scope: unknown',
  '```',
].join('\n'));

check(
  summary?.score === 3.8 && summary?.positioning_band === 'challenge'
    && summary?.positioning_band_reason?.startsWith('Aligned family')
    && summary?.positioning_band_evidence?.role_family === 'supported'
    && summary?.positioning_band_evidence?.seniority === 'partial'
    && summary?.positioning_band_evidence?.scope === 'unknown',
  'the downstream parser keeps the band, its reason and its four evidence states without touching the score',
);
