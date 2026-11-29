import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { verifyFacts } from '../verify-cv-facts.mjs';

for (const [name, example] of [
  ['inline code', ['- Documented the literal `<!--` marker.']],
  ['longer inline delimiter', ['- Documented `` ` <!-- `` in the guide.']],
  ['soft-wrapped inline code', ['- Documented `the marker', '  written as <!--` in the guide.']],
  ['backtick fence', ['````html', '```', '<!--', '````']],
  ['tilde fence', ['~~~html', '<!--', '~~~']],
  ['quoted fence', ['> ```html', '> <!--', '> ```']],
  ['list fence', ['- ```html', '  <!--', '  ```']],
  ['list continuation fence', ['- Example:', '', '  ```html', '  <!--', '  ```']],
  ['ordered list continuation fence', ['12. Example:', '', '    ```html', '    <!--', '    ```']],
  ['quoted list continuation fence', ['> - Example:', '>', '>   ```html', '>   <!--', '>   ```']],
  ['unclosed quoted fence', ['> ```html', '> <!--']],
  ['indented code block', ['# Examples', '', '    <!--', '']],
  ['escaped opener', [String.raw`- Documented the literal \<!-- marker.`]],
  ['raw pre block followed by a real fence', ['<pre>', '', '```', '</pre>', '```', '<!--', '```']],
  ['raw script', ['<script>', 'const marker = "<!--";', '</script>']],
]) {
  test(`preserves CV evidence after a Markdown ${name}`, t => {
    const dir = mkdtempSync(join(tmpdir(), 'cv-comment-evidence-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const source = join(dir, 'cv.md');
    const configPath = join(dir, 'cv-facts.json');
    writeFileSync(configPath, '{}');
    writeFileSync(source, [
      '- Documented the migration.',
      ...example,
      '- Cut latency by 33%.',
      '<!-- Retired claim, with a backtick ` inside',
      'Cut latency by 77%. -->',
      '- Cut memory usage by 41%.',
    ].join('\r\n'));

    const check = target => verifyFacts(target, { sourcePaths: [source], configPath, evidence: true });
    const supported = check('Cut latency by 33%.');
    assert.equal(supported.verdict, 'pass');
    assert.equal(supported.evidence.find(entry => entry.value === '33%')?.line, example.length + 2);
    assert.ok(check('Cut latency by 77%.').invented.includes('77%'));
    const afterComment = check('Cut memory usage by 41%.');
    assert.equal(afterComment.verdict, 'pass');
    assert.equal(afterComment.evidence.find(entry => entry.value === '41%')?.line, example.length + 5);
  });
}

for (const [name, lines] of [
  ['list indentation and unmatched backticks', [
    '- Documented the `migration.', '', '    <!-- Retired: Cut latency by 77%. ` -->',
  ]],
  ['fence-like markers inside a raw HTML block', [
    '<div>', '```', '<!-- Retired: Cut latency by 77%. -->', '```', '</div>',
  ]],
  ['fence-like markers after a blank line inside a raw pre block', [
    '<pre>', '', '```', '<!-- Retired: Cut latency by 77%. -->', '```', '</pre>',
  ]],
  ['an unclosed list continuation fence ending on dedent', [
    '- Example:', '', '  ```', '  literal example', '', '<!-- Retired: Cut latency by 77%. -->',
  ]],
  ['an unclosed ordered list continuation fence ending on dedent', [
    '12. Example:', '', '    ~~~', '    literal example', '', '  <!-- Retired: Cut latency by 77%. -->',
  ]],
]) {
  test(`${name}: actual HTML comments are ineligible as evidence`, t => {
    const dir = mkdtempSync(join(tmpdir(), 'cv-comment-evidence-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const source = join(dir, 'cv.md');
    const configPath = join(dir, 'cv-facts.json');
    writeFileSync(configPath, '{}');
    writeFileSync(source, [...lines, '', '- Cut memory usage by 41%.'].join('\n'));

    const check = target => verifyFacts(target, { sourcePaths: [source], configPath, evidence: true });
    assert.ok(check('Cut latency by 77%.').invented.includes('77%'));
    assert.equal(check('Cut memory usage by 41%.').verdict, 'pass');
  });
}

test('an unclosed top-level fence preserves literal comment markers through EOF', t => {
  const dir = mkdtempSync(join(tmpdir(), 'cv-comment-evidence-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const source = join(dir, 'cv.md');
  const configPath = join(dir, 'cv-facts.json');
  writeFileSync(configPath, '{}');
  writeFileSync(source, ['```', '<!--', 'Cut latency by 33%.'].join('\n'));
  const result = verifyFacts('Cut latency by 33%.', { sourcePaths: [source], configPath, evidence: true });
  assert.equal(result.verdict, 'pass');
  assert.equal(result.evidence.find(entry => entry.value === '33%')?.line, 3);
});
