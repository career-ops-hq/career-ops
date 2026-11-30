// tests/verify-cv-facts-visibility.test.mjs — cv.md entries marked
// `<!-- visibility: hidden -->` or `<!-- visibility: ask -->` are no evidence,
// and a document that names one is blocked; an ask-first entry is allowed once
// the run names it.
//
// Run:  node --test tests/verify-cv-facts-visibility.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { approvedAskIds, verifyFacts, withheldEntries, withheldEntryClaims, visibilityId } from '../verify-cv-facts.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

const CV = `# Jane Doe

## Projects

### Weather Dashboard

- Built a weather dashboard in React used by 1,200 people

### Harbor Scanner
<!-- visibility: hidden -->

- Built a port scanner in Rust that cut audit time by 40%

### Pantry Jar

<!-- visibility: ask -->
- Built an IoT pantry jar on an ESP32 that tracks 3 sensors

## Skills

- React
`;

function withSources(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'cv-visibility-'));
  try {
    writeFileSync(join(dir, 'cv.md'), CV);
    writeFileSync(join(dir, 'cv-facts.json'), JSON.stringify({ allow_metrics: [], allow_facts: [], forbidden_phrases: [] }));
    return fn((target, extra = {}) => verifyFacts(target, {
      sourcePaths: [join(dir, 'cv.md')], configPath: join(dir, 'cv-facts.json'), ...extra,
    }), dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const ul = (...items) => `<ul>${items.map((i) => `<li>${i}</li>`).join('')}</ul>`;
const kinds = (result) => result.unsupportedFacts.map(({ kind, value }) => `${kind}:${value}`);

test('withheldEntries finds marked entries, from the heading to the next one of the same level', () => {
  const entries = withheldEntries(CV);
  assert.deepEqual(entries.map(({ id, visibility }) => [id, visibility]), [['harbor-scanner', 'hidden'], ['pantry-jar', 'ask']]);
  const jar = entries.find((e) => e.id === 'pantry-jar');
  assert.ok(CV.slice(jar.start, jar.end).startsWith('### Pantry Jar'));
  assert.ok(!CV.slice(jar.start, jar.end).includes('## Skills'));
});

test('a marker that is not the first line under the heading does not count', () => {
  const md = '### Note\n\n- A line\n<!-- visibility: hidden -->\n';
  assert.deepEqual(withheldEntries(md), []);
});

test('a visible entry passes as before', () => {
  withSources((check) => {
    const result = check(ul('Built a weather dashboard in React used by 1,200 people'));
    assert.equal(result.verdict, 'pass', JSON.stringify(result));
    assert.deepEqual(result.withheld.map(({ id, approved }) => [id, approved]), [['harbor-scanner', false], ['pantry-jar', false]]);
  });
});

test('a hidden entry is no evidence, and naming it blocks', () => {
  withSources((check) => {
    const named = check(ul('Harbor Scanner: a security tool'));
    assert.equal(named.verdict, 'block');
    assert.ok(kinds(named).includes('hidden:Harbor Scanner'));
    const metric = check(ul('Cut audit time by 40%'));
    assert.equal(metric.verdict, 'block');
    assert.ok(metric.invented.includes('40%'));
  });
});

test('an ask-first entry blocks until the run names it', () => {
  withSources((check) => {
    const target = ul('Pantry Jar: built an IoT pantry jar on an ESP32 that tracks 3 sensors');
    const blocked = check(target);
    assert.equal(blocked.verdict, 'block');
    assert.ok(kinds(blocked).includes('ask-first:Pantry Jar'));
    const approved = check(target, { allowAsk: ['pantry-jar'] });
    assert.equal(approved.unsupportedFacts.some(({ kind }) => kind === 'ask-first'), false, JSON.stringify(approved.unsupportedFacts));
    assert.equal(approved.invented.length, 0, JSON.stringify(approved.invented));
    assert.equal(approved.withheld.find((e) => e.id === 'pantry-jar').approved, true);
  });
});

test('approving an ask-first entry never approves a hidden one', () => {
  withSources((check) => {
    const result = check(ul('Harbor Scanner'), { allowAsk: ['harbor-scanner'] });
    assert.ok(kinds(result).includes('hidden:Harbor Scanner'));
  });
});

test('a name inside a longer word is not a match', () => {
  withSources((check) => {
    const result = check(ul('Built a weather dashboard in React used by 1,200 people for Harbor Scanners Inc'));
    assert.equal(result.unsupportedFacts.some(({ kind }) => kind === 'hidden'), false);
  });
});

test('the marker may sit directly under the heading or after blank lines', () => {
  assert.deepEqual(withheldEntries('### A\n<!-- visibility: hidden -->\n- x\n').map((e) => e.id), ['a']);
  assert.deepEqual(withheldEntries('### A\n\n\n<!-- visibility: ask -->\n- x\n').map((e) => e.id), ['a']);
});

test('a closing # run needs a space before it, so "C#" keeps its name', () => {
  assert.deepEqual(withheldEntries('### C#\n<!-- visibility: hidden -->\n').map((e) => [e.id, e.title]), [['c', 'C#']]);
  assert.deepEqual(withheldEntries('### Closed heading ##\n<!-- visibility: hidden -->\n').map((e) => e.title), ['Closed heading']);
  withSources((check) => {
    // A withheld "C#" must not block every CV that says "C".
    const md = '### C#\n<!-- visibility: hidden -->\n- A C# tool\n';
    assert.equal(withheldEntryClaims(ul('Wrote C code daily'), withheldEntries(md)).length, 0);
    assert.equal(withheldEntryClaims(ul('Built it in C#'), withheldEntries(md)).length, 1);
    assert.ok(check);
  });
});

test('a # line inside a fenced code block is not a heading', () => {
  const md = '### Notes\n\n```sh\n# setup\n<!-- visibility: hidden -->\n```\n- Visible text\n';
  assert.deepEqual(withheldEntries(md), []);
  const tilde = '~~~\n## Fake\n~~~\n## Real\n<!-- visibility: ask -->\n';
  assert.deepEqual(withheldEntries(tilde).map((e) => e.id), ['real']);
});

test('an --allow-ask id that names nothing, a hidden entry, or two entries approves nothing and warns', () => {
  withSources((check) => {
    const typo = check(ul('Built a weather dashboard in React used by 1,200 people'), { allowAsk: ['pantry-jr'] });
    assert.equal(typo.verdict, 'warn');
    assert.match(typo.visibilityWarnings.join('\n'), /--allow-ask=pantry-jr names no ask-first entry/);
    const hidden = check(ul('Built a weather dashboard in React used by 1,200 people'), { allowAsk: ['harbor-scanner'] });
    assert.match(hidden.visibilityWarnings.join('\n'), /names a hidden entry/);
  });
  const twice = [{ id: 'jar', visibility: 'ask' }, { id: 'jar', visibility: 'ask' }];
  const warnings = [];
  assert.deepEqual(approvedAskIds(['jar'], twice, warnings), []);
  assert.match(warnings[0], /names 2 ask-first entries/);
  assert.deepEqual(approvedAskIds(['jar'], [{ id: 'jar', visibility: 'ask' }], []), ['jar']);
});

test('a fence inside an HTML comment does not hide the headings after it', () => {
  const md = '<!-- old notes ``` -->\n### Harbor Scanner\n<!-- visibility: hidden -->\n- x\n<!--\n```\n-->\n### Pantry Jar\n<!-- visibility: ask -->\n';
  assert.deepEqual(withheldEntries(md).map((e) => e.id), ['harbor-scanner', 'pantry-jar']);
  // A heading inside a comment is not an entry.
  assert.deepEqual(withheldEntries('<!--\n### Ghost\n-->\n<!-- visibility: hidden -->\n'), []);
});

test('names match after the PDF punctuation fold, and an employer heading matches by its employer', () => {
  const entries = withheldEntries('### Harbor\u2013Scanner\n<!-- visibility: hidden -->\n### TechFin Corp -- Austin, TX\n<!-- visibility: hidden -->\n### Python - Data tool\n<!-- visibility: hidden -->\n');
  const kindsOf = (text) => withheldEntryClaims(ul(text), entries).map((c) => c.id);
  assert.deepEqual(kindsOf('Built Harbor-Scanner'), ['harbor-scanner']);
  assert.deepEqual(kindsOf('Engineer at TechFin Corp'), ['techfin-corp-austin-tx']);
  // A single hyphen is not a separator: "Python" alone does not name "Python - Data tool".
  assert.deepEqual(kindsOf('Five years of Python'), []);
});

test('non-Latin and symbol-only headings get a usable id', () => {
  assert.equal(visibilityId('项目'), '项目');
  assert.equal(visibilityId('Café Ölund'), 'cafe-olund');
  assert.match(visibilityId('★★★'), /^entry-[0-9a-f]{8}$/);
  assert.equal(visibilityId('★★★'), visibilityId('★★★'));
  withSources((check, dir) => {
    writeFileSync(join(dir, 'cv.md'), '### 项目\n<!-- visibility: ask -->\n- 一个项目\n');
    const result = check(ul('项目'), { allowAsk: ['项目'] });
    assert.equal(result.withheld[0].approved, true, JSON.stringify(result.withheld));
  });
});

test('visibilityId slugs a heading', () => {
  assert.equal(visibilityId('The Self-Aware Jar'), 'the-self-aware-jar');
  assert.equal(visibilityId('Café Ölund'), 'cafe-olund');
});

test('the CLI takes --allow-ask', () => {
  withSources((_, dir) => {
    const target = join(dir, 'cv.html');
    writeFileSync(target, ul('Pantry Jar: built an IoT pantry jar on an ESP32 that tracks 3 sensors'));
    const args = [join(ROOT, 'verify-cv-facts.mjs'), target, '--source', join(dir, 'cv.md'), '--config', join(dir, 'cv-facts.json')];
    const blocked = spawnSync(process.execPath, args, { encoding: 'utf-8' });
    assert.equal(blocked.status, 1);
    assert.match(blocked.stderr, /--allow-ask=pantry-jar/);
    const allowed = spawnSync(process.execPath, [...args, '--allow-ask=pantry-jar'], { encoding: 'utf-8' });
    assert.equal(allowed.status, 0, allowed.stderr);
  });
});
