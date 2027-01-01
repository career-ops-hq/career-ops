// tests/verify-cv-facts-number-at-stop.test.mjs — a number before a full stop, or
// a year before a comma, does not count the noun that follows.
//
// All names and figures are synthetic.
import { pass, fail, rmSync } from './helpers.mjs';
import assert from 'node:assert';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { metricClaims, verifyFacts } from '../verify-cv-facts.mjs';

const ok = (name, fn) => { try { fn(); pass(name); } catch (e) { fail(`${name} — ${e.message}`); } };

const work = mkdtempSync(join(tmpdir(), 'cv-facts-number-at-stop-'));
const src = join(work, 'cv.md');
const cfg = join(work, 'cfg.json');
writeFileSync(src, `# Ana Example

## Experience

### Example Co
- Rebuilt the billing service, shipped in 2026.
- Workflows that ran by hand now run nightly.
`);
writeFileSync(cfg, '{}');
const check = (text, sourcePath = src) => verifyFacts(`<html><body><p>${text}</p></body></html>`, { sourcePaths: [sourcePath], configPath: cfg });
const sourceWith = (name, bullet) => {
  const path = join(work, name);
  writeFileSync(path, `# Ana Example\n\n## Experience\n\n### Example Co\n- ${bullet}\n`);
  return path;
};

try {
  console.log('\nverify-cv-facts — a number before a full stop, or a year before a comma, does not count the next word');

  ok('a sentence ending in a year passes when the next one opens with a count noun', () => {
    const result = check('Rebuilt the billing service, shipped in 2026. Workflows that ran by hand now run nightly.');
    assert.deepStrictEqual(result.invented, []);
    assert.strictEqual(result.verdict, 'pass');
  });

  ok('no count claim crosses a full stop, or a comma after a year', () => {
    for (const text of [
      'Shipped in 2026. Workflows run nightly.',
      'Shipped in 2026.\nWorkflows run nightly.',
      'In 2026, workflows moved to a queue.',
      'Traffic peaked at 1,200. Users stayed.',
      '2026. 프로젝트를 이끌었다',
      '2026, 프로젝트를 이끌었다',
    ]) {
      assert.deepStrictEqual([...metricClaims(text)], [], text);
    }
  });

  ok('real counts, decimals and thousands separators are still read', () => {
    for (const [text, claim] of [
      ['Managed 7 workflows.', '7 workflows'],
      ['Supported 1,200 users.', '1200 users'],
      ['Supported 1.200 users.', '1200 users'],
      ['Reached 2.5 million users.', '2.5m users'],
      ['Reached 2.5M users.', '2.5m users'],
      ['Saved 2.5 hours a day.', '2.5 hours'],
      ['Made builds 3.5x faster.', '3.5x'],
      ['1,200개 프로젝트', '1200 projects'],
      ['45, 프로젝트를 이끌었다', '45 projects'],
    ]) {
      assert.ok(metricClaims(text).has(claim), `${text} -> ${JSON.stringify([...metricClaims(text)])}`);
    }
  });

  ok('an unbacked count before a comma still blocks', () => {
    const result = check('Led a team of 45, mostly senior engineers.', sourceWith('twenty.md', 'Led 20 engineers.'));
    assert.deepStrictEqual(result.invented, ['45 engineers']);
    assert.strictEqual(result.verdict, 'block');
  });

  ok('a source count before a comma backs the same count written directly', () => {
    const result = check('Led 45 engineers.', sourceWith('forty-five.md', 'Led a team of 45, mostly senior engineers.'));
    assert.deepStrictEqual(result.invented, []);
    assert.strictEqual(result.verdict, 'pass');
  });

  ok('an unbacked count beside a year still blocks', () => {
    const result = check('Ran 45 workflows in 2026. Workflows now run nightly.');
    assert.deepStrictEqual(result.invented, ['45 workflows']);
    assert.strictEqual(result.verdict, 'block');
  });
} finally {
  rmSync(work, { recursive: true, force: true });
}
