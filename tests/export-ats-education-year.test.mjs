import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadYaml } from '../lib/yaml-document.mjs';
import { formatAtsText } from '../scripts/export-ats-text.mjs';

test('ATS education keeps quoted and unquoted YAML years and supports a missing year', () => {
  const profile = loadYaml(`
education:
  - { degree: BSc, institution: Example University, year: 2020 }
  - { degree: MSc, year: "2022" }
  - { degree: Certificate }
  - { degree: Diploma, year: "2017–2019" }
`);
  assert.equal(formatAtsText(profile, { section: 'education' }), [
    '--- EDUCATION ---',
    'BSc - Example University (2020)',
    'MSc (2022)',
    'Certificate',
    'Diploma (2017-2019)',
  ].join('\n'));
});
