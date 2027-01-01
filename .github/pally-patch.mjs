import { readFileSync, writeFileSync } from 'node:fs';

function patch(path, replacements) {
  let text = readFileSync(path, 'utf8');
  for (const [from, to] of replacements) {
    const parts = text.split(from);
    if (parts.length !== 2) throw new Error(`${path}: expected 1 match, got ${parts.length - 1} for:\n${from}`);
    text = parts.join(to);
  }
  writeFileSync(path, text);
}

patch('lib/jd-page-fetch.mjs', [
  [
    "import { flattenJsonLd, isJobPosting } from '../providers/_json-ld.mjs';",
    "import { isJobPosting } from '../providers/_json-ld.mjs';",
  ],
  [
    "    for (const node of flattenJsonLd(parsed)) {\n      if (isJobPosting(node)) found.push(node);\n    }",
    "    // Iterative walk over arrays and @graph (the same nodes flattenJsonLd yields), so deeply\n    // nested JSON-LD cannot overflow the call stack.\n    const stack = [parsed];\n    while (stack.length) {\n      const node = stack.pop();\n      if (Array.isArray(node)) {\n        for (let i = node.length - 1; i >= 0; i -= 1) stack.push(node[i]);\n        continue;\n      }\n      if (!node || typeof node !== 'object') continue;\n      if (isJobPosting(node)) found.push(node);\n      if (node['@graph']) stack.push(node['@graph']);\n    }",
  ],
]);

patch('tests/jd-page-fetch-jsonld-type.test.mjs', [
  [
    "import { jdFromPageHtml, inspectPage } from '../lib/jd-page-fetch.mjs';",
    "import { jdFromPageHtml, inspectPage, pageClosureEvidence } from '../lib/jd-page-fetch.mjs';",
  ],
  [
    "test('literal JobPosting control still reports the posting closed', () => {\n  assert.equal(jdFromPageHtml(page(posting({ validThrough: '2026-10-01T00:00:00Z' })), NOW)?.closed, true);\n});\n",
    "test('literal JobPosting control still reports the posting closed', () => {\n  assert.equal(jdFromPageHtml(page(posting({ validThrough: '2026-10-01T00:00:00Z' })), NOW)?.closed, true);\n});\n\ntest('a JobPosting inside 3,000 nested arrays still returns closure evidence without overflowing', () => {\n  const depth = 3000;\n  const body = JSON.stringify(posting({ validThrough: '2026-10-01T00:00:00Z' }));\n  const html = `<html><head><script type=\"application/ld+json\">${'['.repeat(depth)}${body}${']'.repeat(depth)}</script></head><body></body></html>`;\n  const out = jdFromPageHtml(html, NOW);\n  assert.equal(out?.closed, true);\n  assert.match(out.evidence, /validThrough 2026-10-01/);\n  const res = inspectPage(html, NOW);\n  assert.equal(res.ambiguous, false);\n  assert.equal(res.found?.closed, true);\n  assert.match(pageClosureEvidence(html, 'https://careers.example.com/job/1') ?? '', /validThrough 2026-10-01/);\n});\n",
  ],
]);
console.log('patch applied');
