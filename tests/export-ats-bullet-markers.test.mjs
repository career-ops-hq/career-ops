import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatAtsText, sanitizeAtsText } from '../scripts/export-ats-text.mjs';

test('bullets that already carry a bullet glyph are not double-marked', () => {
  const text = formatAtsText({
    name: 'Jane Doe',
    experience: [{ role: 'Engineer', company: 'Acme', bullets: ['• Led migration', '– Cut latency'] }],
    projects: [{ name: 'Tool', bullets: ['• Built parser'] }],
  });
  assert.ok(text.includes('Engineer at Acme\n- Led migration\n- Cut latency'), text);
  assert.ok(text.includes('Tool\n- Built parser'), text);
  assert.ok(!text.includes('- - '), text);
});

test('sanitizeAtsText strips emoji outside the old 1F300-1F9FF block, keeping text', () => {
  assert.equal(sanitizeAtsText('Ready 🪄'), 'Ready');
  assert.equal(sanitizeAtsText('⭐ Top pick'), 'Top pick');
  assert.equal(sanitizeAtsText('🇮🇳 India'), 'India');
});
