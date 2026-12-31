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
    assert.throws(() => check(ul('Harbor Scanner'), { allowAsk: ['harbor-scanner'] }), /--allow-ask=harbor-scanner names a hidden entry/);
    // Approving the ask-first entry leaves the hidden one blocked.
    const result = check(ul('Harbor Scanner'), { allowAsk: ['pantry-jar'] });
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

test('an --allow-ask id that names nothing, a hidden entry, or two entries stops the check with an error', () => {
  withSources((check) => {
    const target = ul('Built a weather dashboard in React used by 1,200 people');
    assert.throws(() => check(target, { allowAsk: ['pantry-jr'] }), /--allow-ask=pantry-jr names no ask-first entry/);
    assert.throws(() => check(target, { allowAsk: ['harbor-scanner'] }), /names a hidden entry/);
    // One bad id stops the run even next to a good one, and every bad id is named.
    assert.throws(() => check(target, { allowAsk: ['pantry-jar', 'pantry-jr', 'harbr'] }), (err) => /pantry-jr/.test(err.message) && /harbr/.test(err.message) && !/=pantry-jar /.test(err.message));
    assert.equal(check(target, { allowAsk: ['pantry-jar'] }).verdict, 'pass');
  });
  const twice = [{ id: 'jar', visibility: 'ask' }, { id: 'jar', visibility: 'ask' }];
  assert.throws(() => approvedAskIds(['jar'], twice), /names 2 ask-first entries/);
  assert.deepEqual(approvedAskIds(['jar'], [{ id: 'jar', visibility: 'ask' }]), ['jar']);
  assert.deepEqual(approvedAskIds([], []), []);
});

test('a fence inside an HTML comment does not hide the headings after it', () => {
  const md = '<!-- old notes ``` -->\n### Harbor Scanner\n<!-- visibility: hidden -->\n- x\n<!--\n```\n-->\n### Pantry Jar\n<!-- visibility: ask -->\n';
  assert.deepEqual(withheldEntries(md).map((e) => e.id), ['harbor-scanner', 'pantry-jar']);
  // A heading inside a comment is not an entry.
  assert.deepEqual(withheldEntries('<!--\n### Ghost\n-->\n<!-- visibility: hidden -->\n'), []);
});

test('names match after the PDF punctuation fold, and an employer heading matches by its employer', () => {
  const entries = withheldEntries('## Experience\n### Harbor\u2013Scanner\n<!-- visibility: hidden -->\n### TechFin Corp -- Austin, TX\n<!-- visibility: hidden -->\n### Python - Data tool\n<!-- visibility: hidden -->\n');
  const kindsOf = (text) => withheldEntryClaims(ul(text), entries).map((c) => c.id);
  assert.deepEqual(kindsOf('Built Harbor-Scanner'), ['harbor-scanner']);
  assert.deepEqual(kindsOf('Engineer at TechFin Corp'), ['techfin-corp-austin-tx']);
  // A single hyphen is not a separator: "Python" alone does not name "Python - Data tool".
  assert.deepEqual(kindsOf('Five years of Python'), []);
});

test('only an employment entry matches by its employer; a project matches by its whole title', () => {
  const md = [
    '## Experiência Profissional',
    '### TechFin Corp -- Austin, TX',
    '<!-- visibility: hidden -->',
    '- Built the ledger',
    '## Projects',
    '### Python -- Data tool',
    '<!-- visibility: hidden -->',
    '- Built a data tool',
    '### Gamma \u2014 Side project',
    '<!-- visibility: ask -->',
    '## Skills',
    '- Python',
    '',
  ].join('\n');
  const entries = withheldEntries(md);
  assert.deepEqual(entries.map((e) => [e.id, e.employment]), [['techfin-corp-austin-tx', true], ['python-data-tool', false], ['gamma-side-project', false]]);
  const idsOf = (text) => withheldEntryClaims(ul(text), entries).map((c) => c.id);
  assert.deepEqual(idsOf('Engineer at TechFin Corp'), ['techfin-corp-austin-tx']);
  assert.deepEqual(idsOf('Python'), []);
  assert.deepEqual(idsOf('Built Python -- Data tool'), ['python-data-tool']);
  assert.deepEqual(idsOf('Gamma'), []);
  // End to end: the Skills section lists Python, so a CV that lists it passes.
  withSources((check, dir) => {
    writeFileSync(join(dir, 'cv.md'), md);
    assert.equal(check(ul('Python')).verdict, 'pass');
    assert.ok(kinds(check(ul('Engineer at TechFin Corp'))).includes('hidden:TechFin Corp -- Austin, TX'));
  });
});

test('a fence whose info string holds <!-- neither hides nor reveals the entries around it', () => {
  // The info string is text: it opens no comment that outlives the code block.
  const reveal = '```html <!--\nexample\n```\n### Harbor Scanner\n<!-- visibility: hidden -->\n- Cut audit time by 40%\n';
  assert.deepEqual(withheldEntries(reveal).map((e) => e.id), ['harbor-scanner']);
  withSources((check, dir) => {
    writeFileSync(join(dir, 'cv.md'), reveal);
    assert.equal(check(ul('Cut audit time by 40%')).verdict, 'block');
  });
  const hide = '### Pantry Jar\n<!-- visibility: ask -->\n~~~ <!-- sketch\nx\n~~~\n- A jar\n### Weather Dashboard\n- Built a weather dashboard\n';
  const [jar] = withheldEntries(hide);
  assert.equal(jar.id, 'pantry-jar');
  assert.equal(jar.end, hide.indexOf('### Weather Dashboard'));
  // A fence inside a real comment is still ignored.
  const inComment = '<!--\n```html <!--\n-->\n### Ghost Fence\n<!-- visibility: hidden -->\n';
  assert.deepEqual(withheldEntries(inComment).map((e) => e.id), ['ghost-fence']);
});

test('a <!-- inside an inline code span opens no comment', () => {
  const md = 'Write `<!--` to start a note.\n\n### Harbor Scanner\n<!-- visibility: hidden -->\n- Cut audit time by 40%\n';
  assert.deepEqual(withheldEntries(md).map((e) => e.id), ['harbor-scanner']);
  // A span that runs over a line break, and one with a double-backtick fence.
  const multi = 'A span `<!--\nstill code` ends here.\n\n### Pantry Jar\n<!-- visibility: ask -->\n';
  assert.deepEqual(withheldEntries(multi).map((e) => e.id), ['pantry-jar']);
  const double = 'Use ``a `<!--` b`` here.\n### Pantry Jar\n<!-- visibility: ask -->\n';
  assert.deepEqual(withheldEntries(double).map((e) => e.id), ['pantry-jar']);
  withSources((check, dir) => {
    writeFileSync(join(dir, 'cv.md'), md);
    assert.equal(check(ul('Cut audit time by 40%')).verdict, 'block');
  });
  // An unmatched backtick owns nothing: the comment it precedes is still a comment.
  assert.deepEqual(withheldEntries('A lone ` then <!--\n### Ghost\n-->\n<!-- visibility: hidden -->\n'), []);
});

test('a heading written as a link, or with an attribute block, is matched by what a document shows', () => {
  const md = '### [Harbor Scanner](https://example.invalid/harbor)\n<!-- visibility: hidden -->\n### Pantry Jar {#jar .project}\n<!-- visibility: hidden -->\n## Experience\n### [TechFin Corp](https://example.invalid) -- Austin, TX\n<!-- visibility: hidden -->\n';
  const entries = withheldEntries(md);
  const idsOf = (text) => withheldEntryClaims(ul(text), entries).map((c) => c.id);
  assert.deepEqual(idsOf('Built Harbor Scanner'), [entries[0].id]);
  assert.deepEqual(idsOf('Built the Pantry Jar'), [entries[1].id]);
  assert.deepEqual(idsOf('Engineer at TechFin Corp'), [entries[2].id]);
  assert.deepEqual(idsOf('Read example.invalid'), []);
  // The raw title and the approval id are unchanged.
  assert.equal(entries[0].title, '[Harbor Scanner](https://example.invalid/harbor)');
  assert.equal(entries[1].id, visibilityId('Pantry Jar {#jar .project}'));
  withSources((check, dir) => {
    writeFileSync(join(dir, 'cv.md'), md);
    assert.ok(kinds(check(ul('Built Harbor Scanner'))).includes('hidden:[Harbor Scanner](https://example.invalid/harbor)'));
  });
});

test('a heading written as a reference link is matched by its text', () => {
  const md = '### [Harbor Scanner][hs]\n<!-- visibility: hidden -->\n\n- Built a port scanner\n\n[hs]: https://example.invalid/harbor\n';
  const entries = withheldEntries(md);
  assert.deepEqual(withheldEntryClaims(ul('Built Harbor Scanner'), entries).map((c) => c.id), [entries[0].id]);
  withSources((check, dir) => {
    writeFileSync(join(dir, 'cv.md'), md);
    assert.equal(check(ul('Built Harbor Scanner')).verdict, 'block');
  });
});

test('a backtick line with a backtick in its info string is not a fence', () => {
  const md = '```example`text\n### Harbor Scanner\n<!-- visibility: hidden -->\n- Cut audit time by 40%\n';
  assert.deepEqual(withheldEntries(md).map((e) => e.id), ['harbor-scanner']);
  withSources((check, dir) => {
    writeFileSync(join(dir, 'cv.md'), md);
    assert.equal(check(ul('Cut audit time by 40%')).verdict, 'block');
  });
  // A tilde fence may hold a backtick in its info string, and still hides a # line.
  assert.deepEqual(withheldEntries('~~~ a`b\n### Ghost\n<!-- visibility: hidden -->\n~~~\n'), []);
  assert.deepEqual(withheldEntries('```js\n### Ghost\n<!-- visibility: hidden -->\n```\n'), []);
});

test('a heading written as a code span is matched by its contents', () => {
  const md = '### `Harbor Scanner`\n<!-- visibility: hidden -->\n### ``Pantry `Jar` ``\n<!-- visibility: ask -->\n### A ` lone tick\n<!-- visibility: hidden -->\n';
  const entries = withheldEntries(md);
  const idsOf = (text, allowAsk = []) => withheldEntryClaims(ul(text), entries, allowAsk).map((c) => c.id);
  assert.deepEqual(idsOf('Built Harbor Scanner'), [entries[0].id]);
  assert.deepEqual(idsOf('Built Pantry `Jar`'), [entries[1].id]);
  assert.deepEqual(idsOf('Built Pantry `Jar`', [entries[1].id]), []);
  // An unmatched backtick stays part of the name.
  assert.deepEqual(idsOf('A ` lone tick'), [entries[2].id]);
  assert.deepEqual(idsOf('Built Harbor'), []);
  assert.equal(entries[0].title, '`Harbor Scanner`');
});

test('a code span keeps a space on one side only, as CommonMark shows it', () => {
  // "\x60Harbor \x60Scanner" shows "Harbor Scanner"; trimming would give "HarborScanner".
  const md = '### `Harbor `Scanner\n<!-- visibility: hidden -->\n### `` Pantry Jar ``\n<!-- visibility: hidden -->\n';
  const entries = withheldEntries(md);
  const idsOf = (text) => withheldEntryClaims(ul(text), entries, []).map((c) => c.id);
  assert.deepEqual(idsOf('Built Harbor Scanner'), [entries[0].id]);
  assert.deepEqual(idsOf('Built HarborScanner'), []);
  assert.deepEqual(idsOf('Built Pantry Jar'), [entries[1].id]);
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
    // A typo is an error, not a warning: exit 1, with the id named.
    const typo = spawnSync(process.execPath, [...args, '--allow-ask=pantry-jr'], { encoding: 'utf-8' });
    assert.equal(typo.status, 1);
    assert.match(typo.stderr, /ERROR: --allow-ask=pantry-jr names no ask-first entry/);
    const typoJson = spawnSync(process.execPath, [...args, '--allow-ask=pantry-jr', '--json'], { encoding: 'utf-8' });
    assert.equal(typoJson.status, 1);
    const parsed = JSON.parse(typoJson.stdout);
    assert.equal(parsed.verdict, 'block');
    assert.match(parsed.errors.join('\n'), /--allow-ask=pantry-jr/);
  });
});
