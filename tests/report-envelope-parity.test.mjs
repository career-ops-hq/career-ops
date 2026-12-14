// tests/report-envelope-parity.test.mjs — lib/report-envelope.mjs is a copy of
// the contract half of web/src/lib/report-envelope.mjs (core cannot import
// web/, #3269). The two must tell the worker the same thing and read its
// output the same way.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './helpers.mjs';
import * as core from '../lib/report-envelope.mjs';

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
