// tests/interview-plan-assignment-checklist.test.mjs: pins the take-home brief
// checklist step in modes/interview/plan.md (issue #5745).
//
// The step reads a pasted brief into a quoted requirement checklist, checks an
// optional draft against it, drafts (never sends) employer questions, and stops
// at the checklist: it never writes the deliverable, and under the no-ai
// constraint that invite-match.mjs reports it gives no drafting help at all.
import { readFileSync } from 'fs';
import { join } from 'path';
import { pass, fail, ROOT } from './helpers.mjs';

console.log('\ninterview/plan: assignment checklist step');

function check(label, ok, detail) {
  if (ok) pass(label);
  else fail(`${label}: ${detail}`);
}

const mode = readFileSync(join(ROOT, 'modes', 'interview', 'plan.md'), 'utf8');
const a = mode.indexOf('## Step 6');
const b = a >= 0 ? mode.indexOf('\n## Rules', a) : -1;
const step = a >= 0 && b > a ? mode.slice(a, b) : '';

check('Step 6 exists before Rules and is gated on the brief input',
  step !== '' && /Assignment Checklist/.test(step) && /Input 11/.test(step), 'section missing');
check('Input 11 (the brief) is declared in Inputs',
  /11\. \*\*Take-home or demo brief\*\*/.test(mode.slice(0, a)), 'input missing');
check('requirements are quoted with exact numbers, never rounded or invented',
  /Quote the brief's own words/.test(step) && /every number, unit, limit and format exactly as written/.test(step)
    && /never add a requirement the brief does not state/.test(step), 'quoting rule missing');
check('each requirement is marked required / preferred / unclear',
  /\*\*required\*\*/.test(step) && /\*\*preferred\*\*/.test(step) && /\*\*unclear\*\*/.test(step), 'status set missing');
check('a draft gets met / not met / can\'t tell from what was given',
  /\*\*met\*\*/.test(step) && /\*\*not met\*\*/.test(step) && /can't tell from what was given/.test(step), 'draft statuses missing');
check('the can\'t-tell rule names what a text outline cannot show',
  /running time/.test(step) && /visible face/.test(step), 'examples missing');
check('employer questions are drafted and never sent',
  /Never send it/.test(step) && /draft email/.test(step), 'draft-not-sent rule missing');
check('the step never writes the deliverable',
  /never writes the lesson, the slides, the script, the code or the case answer/.test(step), 'deliverable hard stop missing');
check('no-ai gating is wired to the [constraint:no-ai] tag from invite-match.mjs',
  /\[constraint:no-ai\]/.test(step) && /node invite-match\.mjs/.test(step) && /only\*\* the checklist/.test(step)
    && /No drafting help of any kind/.test(step), 'no-ai gate missing');
check('nothing is stored and the assessment row is untouched',
  /Nothing from this step is saved/.test(step) && /leaves the assessment row untouched/.test(step), 'storage rule missing');
check('the Rules section repeats the stop',
  /\*\*Assignment briefs stop at the checklist\.\*\*/.test(mode.slice(b)), 'rule missing');
