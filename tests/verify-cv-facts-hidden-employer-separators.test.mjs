// tests/verify-cv-facts-hidden-employer-separators.test.mjs — a hidden
// employment entry is matched by its employer whichever separator its heading
// uses: "--", Pandoc's "---", an en dash or an em dash.
//
// withheldNames() split the heading on "--" and an em dash only. Under
// "### TechFin Corp – Austin, TX" or "### **TechFin Corp** --- Austin, TX" the
// employer was never a name of its own, so a CV whose summary said
// "previously at TechFin Corp" passed the fact gate although cv.md marks the
// entry hidden. The same entry under an em dash blocked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { verifyFacts, withheldEntries, withheldEntryClaims } from '../verify-cv-facts.mjs';

const ul = (...items) => `<ul>${items.map((i) => `<li>${i}</li>`).join('')}</ul>`;

const SEPARATED = [
  '### TechFin Corp -- Austin, TX',
  '### TechFin Corp — Austin, TX',
  '### TechFin Corp – Austin, TX',
  '### **TechFin Corp** --- Austin, TX',
];

test('a hidden employment entry is matched by its employer under every separator', () => {
  for (const heading of SEPARATED) {
    const entries = withheldEntries(`## Experience\n${heading}\n<!-- visibility: hidden -->\n- Built the ledger\n`);
    assert.equal(entries.length, 1, heading);
    assert.deepEqual(withheldEntryClaims(ul('Engineer at TechFin Corp'), entries).map((c) => c.id), [entries[0].id], heading);
  }
});

test('a CV that names a hidden employer is blocked under every separator', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cv-hidden-employer-'));
  try {
    writeFileSync(join(dir, 'cv-facts.json'), JSON.stringify({ allow_metrics: [], allow_facts: [], forbidden_phrases: [] }));
    const html = '<div class="summary-text">Platform engineer; previously at TechFin Corp.</div>';
    for (const heading of SEPARATED) {
      writeFileSync(join(dir, 'cv.md'), `# Jane Doe\n\n## Experience\n\n${heading}\n<!-- visibility: hidden -->\n\n**Senior Engineer**\n2020 - 2024\n\n- Built the ledger\n`);
      const result = verifyFacts(html, { sourcePaths: [join(dir, 'cv.md')], configPath: join(dir, 'cv-facts.json') });
      assert.equal(result.verdict, 'block', heading);
      assert.ok(result.unsupportedFacts.some((fact) => fact.kind === 'hidden'), `${heading}: ${JSON.stringify(result.unsupportedFacts)}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('control: a single hyphen and an unspaced dash still do not split a name', () => {
  const entries = withheldEntries('## Experience\n### Python - Data tool\n<!-- visibility: hidden -->\n### Harbor–Scanner Labs\n<!-- visibility: hidden -->\n');
  const idsOf = (text) => withheldEntryClaims(ul(text), entries).map((c) => c.id);
  assert.deepEqual(idsOf('Five years of Python'), []);
  assert.deepEqual(idsOf('Worked with Harbor'), []);
  assert.deepEqual(idsOf('Built Harbor-Scanner Labs'), [entries[1].id]);
});
