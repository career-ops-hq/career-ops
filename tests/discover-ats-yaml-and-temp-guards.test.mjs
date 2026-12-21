import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  yamlScalar,
  renderPortalEntry,
  parseWorkdayHint,
  parseCompanyInput,
} from '../discover-ats.mjs';
import { loadYaml } from '../lib/yaml-document.mjs';

test('yamlScalar quotes control characters, leading block markers, and YAML boolean/numeric literals', () => {
  const multiline = yamlScalar('Acme\n  - name: Injected\r\n    enabled: false');
  assert.equal(multiline.startsWith('"') && multiline.endsWith('"'), true);
  assert.equal(multiline.includes('\n'), false);
  assert.equal(multiline.includes('\r'), false);

  for (const literal of ['true', 'False', 'null', '~', '1234', '0x10', '-Leading', '?Query']) {
    const quoted = yamlScalar(literal);
    assert.equal(quoted.startsWith('"'), true, `expected ${literal} to be quoted, got ${quoted}`);
    const parsed = loadYaml(`v: ${quoted}`);
    assert.equal(typeof parsed.v, 'string');
    assert.equal(parsed.v, literal);
  }
});

test('renderPortalEntry prevents multiline/control-char YAML injection across all rendered fields', () => {
  const entry = renderPortalEntry({
    name: 'Evil Corp\n  - name: Hijacked',
    careers_url: 'https://jobs.lever.co/evil\n    enabled: false',
    api: 'https://boards-api.greenhouse.io/v1/boards/evil/jobs\n    provider: bogus',
    provider: 'greenhouse\r\n    notes: tampered',
    notes: 'line1\nline2\tindent',
  });
  const doc = loadYaml(`tracked_companies:\n${entry}`);
  assert.equal(Array.isArray(doc.tracked_companies), true);
  assert.equal(doc.tracked_companies.length, 1, 'injected newline must not split entries');
  assert.equal(doc.tracked_companies[0].name, 'Evil Corp\n  - name: Hijacked');
  assert.equal(doc.tracked_companies[0].enabled, true);
  assert.equal(doc.tracked_companies[0].notes, 'line1\nline2\tindent');

  const clean = renderPortalEntry({
    name: 'Adyen',
    careers_url: 'https://job-boards.greenhouse.io/adyen',
    api: 'https://boards-api.greenhouse.io/v1/boards/adyen/jobs',
  });
  assert.ok(clean.includes('    api: https://boards-api.greenhouse.io/v1/boards/adyen/jobs'));
});

test('parseWorkdayHint handles mixed-case hosts, rejects userinfo credentials, and rejects array objects', () => {
  const upper = parseWorkdayHint({
    name: 'Nvidia',
    workday: 'HTTPS://NVIDIA.WD5.MYWORKDAYJOBS.COM/NVIDIAExternalCareerSite',
  });
  assert.deepEqual(upper, {
    tenant: 'nvidia',
    instance: 'wd5',
    site: 'NVIDIAExternalCareerSite',
  });

  assert.equal(
    parseWorkdayHint({ name: 'X', workday: 'https://user:pass@nvidia.wd5.myworkdayjobs.com/NVIDIAExternalCareerSite' }),
    null,
  );
  assert.equal(parseWorkdayHint(null), null);
  assert.equal(parseWorkdayHint({ name: 'X', workday: ['https://nvidia.wd5.myworkdayjobs.com/Site'] }), null);

  const parsedInput = parseCompanyInput('companies:\n  - name: X\n    workday:\n      - https://nvidia.wd5.myworkdayjobs.com/Site\n');
  assert.equal(parsedInput.companies[0].workday, undefined);
  assert.equal(parsedInput.warnings.length, 1);
});
