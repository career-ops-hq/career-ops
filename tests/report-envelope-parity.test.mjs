// tests/report-envelope-parity.test.mjs — lib/report-envelope.mjs is a copy of
// the contract half of web/src/lib/report-envelope.mjs, and
// lib/evaluation-gate.mjs of web/src/lib/evaluation-gate.mjs (core cannot
// import web/, #3269). Each pair must tell the worker the same thing and read
// its output the same way.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './helpers.mjs';
import * as core from '../lib/report-envelope.mjs';
import * as coreGate from '../lib/evaluation-gate.mjs';

const REPORT = '# Evaluation: Acme — Engineer\n\n## Machine Summary\n\n```yaml\nscore: 4.1\n```';
const OUTPUTS = [
  undefined,
  '',
  'no envelope here',
  `<<report-md>>\n${REPORT}\n<</report-md>>\n`,
  `chatter\r\n<<report-md>>\r\n${REPORT.replace(/\n/g, '\r\n')}\r\n<</report-md>>\r\nVERDICT: 4.1/5`,
  `<<report-md>>\n${REPORT}\n`,
  `<<report-md>>\n${REPORT}\n<</report-md>>\n<<report-md>>\n${REPORT}\n<</report-md>>\n`,
  `<<report-md>>\n${REPORT}\n<</report-md>>\n<</report-md>>\n`,
  '<<report-md>>\n\n<</report-md>>\n',
  '<<report-md>>\nno title\n## Machine Summary\n<</report-md>>\n',
  '<<report-md>>\n# Title only\n<</report-md>>\n',
  `mid-line \`<<report-md>>\` is not a marker\n<<report-md>>  \n${REPORT}\n<</report-md>>\t\n`,
];

test('the core report envelope matches the web copy', async (t) => {
  // web/ is excluded from core-only installs (#3269). Skip rather than crash.
  if (!existsSync(join(ROOT, 'web', 'src', 'lib', 'report-envelope.mjs'))) {
    t.skip('web/ not present');
    return;
  }
  const web = await import('../web/src/lib/report-envelope.mjs');
  assert.equal(core.OPEN_MARK, web.OPEN_MARK);
  assert.equal(core.CLOSE_MARK, web.CLOSE_MARK);
  assert.equal(core.REPORT_ENVELOPE_INSTRUCTION, web.REPORT_ENVELOPE_INSTRUCTION);
  for (const output of OUTPUTS) {
    assert.deepEqual(core.parseReportEnvelope(output), web.parseReportEnvelope(output), JSON.stringify(output));
  }
});

const gateBlock = (data) => `<<evaluation-gate>>\n${JSON.stringify(data)}\n<</evaluation-gate>>`;
const STOP = { status: 'needs_confirmation', reason: 'dealbreaker', message: 'Pay is below your minimum.' };
const VERDICT = 'VERDICT: N/A/5 — stopped';
const LEGACY = 'Stopped at the dealbreaker gate.\n\nneeds_confirmation: dealbreaker "no relocation" - rerun with "evaluate anyway" to evaluate\n\nVERDICT: N/A/5 — office role';
const ENVELOPE = `<<report-md>>\n${REPORT}\n<</report-md>>`;
const GATE_OUTPUTS = [
  ...OUTPUTS,
  `${gateBlock(STOP)}\n${VERDICT}`,
  `chatter\r\n${gateBlock({ ...STOP, reason: 'agency_confirmation' }).replace(/\n/g, '\r\n')}\r\n${VERDICT}\r\n`,
  gateBlock(STOP),
  `${gateBlock(STOP)}\nVERDICT: 4.1/5 — fits`,
  `${gateBlock({ ...STOP, reason: 'other' })}\n${VERDICT}`,
  `${gateBlock({ ...STOP, extra: 1 })}\n${VERDICT}`,
  `${gateBlock(STOP)}\n${gateBlock(STOP)}\n${VERDICT}`,
  `\`\`\`\n${gateBlock(STOP)}\n\`\`\`\n${VERDICT}`,
  LEGACY,
  `Stopped before Block A.\n\n\`\`\`yaml\nstatus: needs_confirmation\nreason: agency\nquestion: "Confirm the agency."\n\`\`\`\n\n${VERDICT}`,
  `${ENVELOPE}\n${gateBlock(STOP)}\n${VERDICT}`,
  `${ENVELOPE}\n${LEGACY}`,
  `${ENVELOPE}\nVERDICT: 4.1/5 — fits`,
];

test('the core evaluation gate matches the web copy', async (t) => {
  if (!existsSync(join(ROOT, 'web', 'src', 'lib', 'evaluation-gate.mjs'))) {
    t.skip('web/ not present');
    return;
  }
  const web = await import('../web/src/lib/evaluation-gate.mjs');
  assert.equal(coreGate.EVALUATION_GATE_OPEN, web.EVALUATION_GATE_OPEN);
  assert.equal(coreGate.EVALUATION_GATE_CLOSE, web.EVALUATION_GATE_CLOSE);
  assert.deepEqual(coreGate.EVALUATION_GATE_REASONS, web.EVALUATION_GATE_REASONS);
  assert.equal(coreGate.EVALUATION_GATE_INSTRUCTION, web.EVALUATION_GATE_INSTRUCTION);
  for (const output of GATE_OUTPUTS) {
    assert.deepEqual(coreGate.classifyEvaluationGate(output), web.classifyEvaluationGate(output), JSON.stringify(output));
    assert.equal(coreGate.evaluationGateConflictsWithReport(output), web.evaluationGateConflictsWithReport(output), JSON.stringify(output));
  }
});
