import { readFileSync, writeFileSync } from 'node:fs';

function patch(file, from, to) {
  const text = readFileSync(file, 'utf8');
  if (text.includes(to)) { console.log('already patched:', file); return; }
  if (!text.includes(from)) throw new Error('pattern not found in ' + file);
  writeFileSync(file, text.replace(from, to));
}

patch('lib/jd-page-fetch.mjs',
  `/** Stable form of a JSON value: object keys sorted at every depth, strings whitespace-collapsed. */
function canon(v, depth = 0) {
  if (depth > MAX_CANON_DEPTH) return null;
  if (Array.isArray(v)) return v.map((item) => canon(item, depth + 1));
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k], depth + 1)]));
  return collapseWs(v);
}`,
  `/** Stable form of a JSON value: object keys sorted at every depth, strings whitespace-collapsed.
 * Sets state.truncated when the depth cap cut a value. */
function canon(v, depth = 0, state = { truncated: false }) {
  if (depth > MAX_CANON_DEPTH) { state.truncated = true; return null; }
  if (Array.isArray(v)) return v.map((item) => canon(item, depth + 1, state));
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k], depth + 1, state)]));
  return collapseWs(v);
}`);

patch('lib/jd-page-fetch.mjs',
  `  let distinctLd;
  try {
    distinctLd = new Set(postings.map((node) => JSON.stringify(canon([node.title ?? '', node.description ?? '', node.url ?? '', node['@id'] ?? '', node.identifier ?? '', node.hiringOrganization ?? '', node.jobLocation ?? ''])))).size;
  } catch {
    return { found: null, ambiguous: true };
  }`,
  `  let distinctLd;
  try {
    const keys = postings.map((node) => {
      const state = { truncated: false };
      const key = JSON.stringify(canon([node.title ?? '', node.description ?? '', node.url ?? '', node['@id'] ?? '', node.identifier ?? '', node.hiringOrganization ?? '', node.jobLocation ?? ''], 0, state));
      return { key, truncated: state.truncated };
    });
    // Several postings whose fields were cut at the depth cap cannot be compared: a difference
    // below the cap is invisible, so the page proves nothing.
    if (keys.length > 1 && keys.some((entry) => entry.truncated)) return { found: null, ambiguous: true };
    distinctLd = new Set(keys.map((entry) => entry.key)).size;
  } catch {
    return { found: null, ambiguous: true };
  }`);

const TEST = 'tests/jd-page-fetch-jsonld-type.test.mjs';
const testText = readFileSync(TEST, 'utf8');
if (!testText.includes('differ only below the canonicalization depth cap')) {
  const append = String.raw`

test('two postings that differ only below the canonicalization depth cap are ambiguous, not closed', () => {
  const nest = (name) => {
    let org = { name };
    for (let i = 0; i < 34; i += 1) org = { parentOrganization: org };
    return org;
  };
  const live = posting({ hiringOrganization: nest('Acme'), validThrough: '2099-01-01T00:00:00Z' });
  const expired = posting({ hiringOrganization: nest('Other Co'), validThrough: '2020-01-01T00:00:00Z' });
  const html = page(live, [expired]);
  const res = inspectPage(html, NOW, 'https://careers.example.com/job/1');
  assert.equal(res.ambiguous, true);
  assert.equal(res.found, null);
  assert.equal(jdFromPageHtml(html, NOW), null);
  assert.equal(pageClosureEvidence(html, 'https://careers.example.com/job/1'), null);
});
`;
  writeFileSync(TEST, testText + append);
}
