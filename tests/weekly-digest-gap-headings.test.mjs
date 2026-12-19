// extractGapsByCompany ties each 🔴 line of question-bank.md to the company
// whose section it is in. A sub-heading inside that section used to end it, and
// a company name matched inside a longer word.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { extractGapsByCompany } from '../weekly-digest.mjs';

const gaps = (lines, companies) => Object.fromEntries(extractGapsByCompany(lines.join('\n'), companies));

test('a sub-heading keeps its company', () => {
  assert.deepEqual(
    gaps([
      '## Acme Corp',
      '- 🔴 Why us',
      '### Behavioral',
      '- 🔴 Conflict story',
      '#### Follow-ups',
      '- 🔴 What changed after',
      '### System design',
      '- 🔴 Rate limiter',
    ], ['Acme Corp']),
    { 'Acme Corp': ['🔴 Why us', '🔴 Conflict story', '🔴 What changed after', '🔴 Rate limiter'] },
  );
});

test('a heading at the same or a higher level ends the section', () => {
  assert.deepEqual(
    gaps(['## Acme Corp', '### Technical', '- 🔴 in', '## Globex', '- 🔴 out', '### Technical', '- 🔴 out'], ['Acme Corp']),
    { 'Acme Corp': ['🔴 in'] },
  );
  assert.deepEqual(
    gaps(['### Acme Corp', '- 🔴 in', '## General', '- 🔴 out'], ['Acme Corp']),
    { 'Acme Corp': ['🔴 in'] },
  );
});

test('a company under a topic heading does not leak into its sibling', () => {
  assert.deepEqual(
    gaps(['## Technical', '- 🔴 out', '### Acme Corp', '- 🔴 in', '### Globex', '- 🔴 out'], ['Acme Corp']),
    { 'Acme Corp': ['🔴 in'] },
  );
});

test('a company name is matched whole', () => {
  assert.deepEqual(gaps(['## Metabase', '- 🔴 SQL'], ['Meta']), {});
  assert.deepEqual(gaps(['## Canada Post', '- 🔴 SQL'], ['Ada']), {});
  for (const heading of ['## Meta', '## META: onsite', '## Questions (Meta)', "## Meta's loop", '## Meta株式会社']) {
    assert.deepEqual(gaps([heading, '- 🔴 SQL'], ['Meta']), { Meta: ['🔴 SQL'] }, heading);
  }
});

test('the longest company name in a heading wins', () => {
  assert.deepEqual(gaps(['## Acme Labs', '- 🔴 SQL'], ['Acme', 'Acme Labs']), { 'Acme Labs': ['🔴 SQL'] });
});

test('punctuation and non-Latin letters in a name are literal', () => {
  for (const name of ['Yahoo!', 'C3.ai', 'AT&T', 'A&&B (EU) [x]-y/z', 'E*TRADE', '--^^ Co', 'Société Générale', 'ソニー', '삼성']) {
    assert.deepEqual(gaps([`## ${name} | Engineer`, '- 🔴 SQL'], [name]), { [name]: ['🔴 SQL'] }, name);
  }
});

test('a Katakana name is matched as a whole run', () => {
  assert.deepEqual(gaps(['## パナソニー', '- 🔴 SQL'], ['ソニー']), {});
  assert.deepEqual(gaps(['## ソニーズ', '- 🔴 SQL'], ['ソニー']), {});
  for (const heading of ['## ソニー株式会社', '## ソニーの面接', '## 株式会社ソニー']) {
    assert.deepEqual(gaps([heading, '- 🔴 SQL'], ['ソニー']), { 'ソニー': ['🔴 SQL'] }, heading);
  }
});

test('case is ignored for a dotted capital I', () => {
  for (const heading of ['## İşbank', '## i\u0307şbank']) {
    assert.deepEqual(gaps([heading, '- 🔴 SQL'], ['İşbank']), { 'İşbank': ['🔴 SQL'] }, heading);
  }
});

test('a # line in a fenced code block is not a heading', () => {
  for (const [open, close] of [['```sh', '```'], ['~~~', '~~~~'], ['````md', '````']]) {
    assert.deepEqual(
      gaps(['## Acme', open, '## install', '```js', close, '- 🔴 after', '## Globex', '- 🔴 out'], ['Acme']),
      { Acme: ['🔴 after'] },
      open,
    );
  }
  assert.deepEqual(
    gaps(['## Acme', '```npm ci``` first', '## Globex', '- 🔴 out'], ['Acme']),
    {},
  );
});

test('a fence marker is indented at most 3 columns in its container', () => {
  const inside = [
    ['```md', '    ```', '## x', '```'],
    [' ```md', '    ```', '## x', '```'],
    ['```md', '\t```', '## x', '```'],
    ['- item', '  ```sh', '  ## x', '  \t```'],
    ['- item', '', '    ```sh', '    ## x', '    ```'],
    ['1. item', '   - nested', '     ```sh', '     ## x', '     ```'],
    ['- ```sh', '  ## x', '  ```'],
    ['- 🔴 skip', '    ```sh', '    ## x', '    ```'],
    ['-\titem', '    ```sh', '    ## x', '    ```'],
    ['-', '  ```sh', '  ## x', '    ```'],
    ['- * * *', '    ```sh', '  ## x', '  ```'],
  ];
  for (const block of inside) {
    const found = gaps(['## Acme', ...block, '- 🔴 after', '## Globex', '- 🔴 out'], ['Acme']).Acme;
    assert.equal(found?.at(-1), '🔴 after', JSON.stringify(block));
  }
  // Not a fence, or a fence that ended with its list item: the next heading counts.
  for (const block of [['    ~~~'], ['\t```'], ['* * *', '    ~~~'], ['-', '  ```sh', '    ```'], ['- item', '  ```sh', '  code']]) {
    assert.deepEqual(gaps(['## Acme', ...block, '## Globex', '- 🔴 out'], ['Acme']), {}, JSON.stringify(block));
  }
});

test('a red line inside a code fence is not a gap', () => {
  assert.deepEqual(gaps(['## Acme', '```md', '- 🔴 example', '```', '- 🔴 real'], ['Acme']), { Acme: ['🔴 real'] });
  assert.deepEqual(gaps(['## Acme', '```md', '## Globex', '- 🔴 out'], ['Acme']), {});
});

test('a heading without text closes the section like any other', () => {
  assert.deepEqual(gaps(['## Acme', '- 🔴 SQL', '##', '- 🔴 out'], ['Acme']), { Acme: ['🔴 SQL'] });
  assert.deepEqual(gaps(['## Acme', '###', '- 🔴 SQL'], ['Acme']), { Acme: ['🔴 SQL'] });
  assert.deepEqual(gaps(['## Acme', '#sql', '- 🔴 SQL'], ['Acme']), { Acme: ['🔴 SQL'] });
});
