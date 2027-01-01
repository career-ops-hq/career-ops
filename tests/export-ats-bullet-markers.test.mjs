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

  const unspaced = formatAtsText({
    name: 'Jane Doe',
    experience: [{ role: 'Engineer', company: 'Acme', bullets: ['•Led migration', '-5% churn'] }],
  });
  assert.ok(unspaced.includes('- Led migration\n- -5% churn'), unspaced);

  const contentDash = formatAtsText({
    name: 'Jane Doe',
    experience: [{ role: 'Engineer', company: 'Acme', bullets: ['• - 5% churn'] }],
    projects: [{ name: 'Tool', bullets: ['• - 5% churn'] }],
  });
  assert.ok(contentDash.includes('Engineer at Acme\n- - 5% churn'), contentDash);
  assert.ok(contentDash.includes('Tool\n- - 5% churn'), contentDash);
});

test('sanitizeAtsText keeps a joiner outside emoji and strips emoji ZWJ sequences', () => {
  assert.equal(sanitizeAtsText('\u0D28\u0D4D\u200D'), '\u0D28\u0D4D\u200D');
  assert.equal(sanitizeAtsText('a\u200Db'), 'a\u200Db');
  assert.equal(sanitizeAtsText('👨‍👩‍👧'), '');
  assert.equal(sanitizeAtsText('👩🏽‍💻'), '');
  assert.equal(sanitizeAtsText('❤️‍🔥'), '');
  assert.equal(sanitizeAtsText('Ready ⛹️🏽‍♀️'), 'Ready');
  assert.equal(sanitizeAtsText('Ready 🏽'), 'Ready');
});

test('sanitizeAtsText strips emoji outside the old 1F300-1F9FF block, keeping text', () => {
  assert.equal(sanitizeAtsText('Ready 🪄'), 'Ready');
  assert.equal(sanitizeAtsText('⭐ Top pick'), 'Top pick');
  assert.equal(sanitizeAtsText('🇮🇳 India'), 'India');
  assert.equal(sanitizeAtsText('A ⬌ B'), 'A ⬌ B');
});

test('sanitizeAtsText keeps bare text-presentation symbols and removes emoji presentation', () => {
  const text = formatAtsText({ name: 'Jane Doe', summary: 'Copyright © 2026 Acme® ™' });
  assert.ok(text.includes('Copyright © 2026 Acme® ™'), text);
  assert.equal(sanitizeAtsText('A ↔ B'), 'A ↔ B');
  assert.equal(sanitizeAtsText('Copyright ©️ 2026'), 'Copyright  2026');
  assert.equal(sanitizeAtsText('★ ✔'), '');
});
