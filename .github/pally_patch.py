import pathlib

LIB = pathlib.Path('lib/jd-page-fetch.mjs')
TEST = pathlib.Path('tests/jd-page-fetch-jsonld-type.test.mjs')

lib = LIB.read_text(encoding='utf-8')

old_canon = '''/** Stable form of a JSON value: object keys sorted at every depth, strings whitespace-collapsed. */
function canon(v) {
  if (Array.isArray(v)) return v.map(canon);
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])]));
  return collapseWs(v);
}'''
new_canon = '''// Deeper than any real posting nests (a JobPosting is about four levels); the cap keeps canon()
// and JSON.stringify() off the stack limit when a page carries a hostile 3,000-deep object.
const MAX_CANON_DEPTH = 32;

/** Stable form of a JSON value: object keys sorted at every depth, strings whitespace-collapsed. */
function canon(v, depth = 0) {
  if (depth > MAX_CANON_DEPTH) return null;
  if (Array.isArray(v)) return v.map((item) => canon(item, depth + 1));
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k], depth + 1)]));
  return collapseWs(v);
}'''

assert lib.count(old_canon) == 1, 'canon block not found once'
lib = lib.replace(old_canon, new_canon)

old_distinct = '''  const distinctLd = new Set(postings.map((node) => JSON.stringify(canon([node.title ?? '', node.description ?? '', node.url ?? '', node['@id'] ?? '', node.identifier ?? '', node.hiringOrganization ?? '', node.jobLocation ?? ''])))).size;
  if (distinctLd > 1) return { found: null, ambiguous: true };'''
new_distinct = '''  // A field that cannot be canonicalized or serialized leaves the postings indistinguishable: the
  // page proves nothing (no JD, no closure), never an exception escaping to the caller.
  let distinctLd;
  try {
    distinctLd = new Set(postings.map((node) => JSON.stringify(canon([node.title ?? '', node.description ?? '', node.url ?? '', node['@id'] ?? '', node.identifier ?? '', node.hiringOrganization ?? '', node.jobLocation ?? ''])))).size;
  } catch {
    return { found: null, ambiguous: true };
  }
  if (distinctLd > 1) return { found: null, ambiguous: true };'''

assert lib.count(old_distinct) == 1, 'distinct block not found once'
lib = lib.replace(old_distinct, new_distinct)
LIB.write_text(lib, encoding='utf-8')

test = TEST.read_text(encoding='utf-8')
assert '3,000 nested arrays still returns closure evidence without overflowing' in test, 'test anchor missing'

new_test = '''

test('a JobPosting whose hiringOrganization nests 3,000 parentOrganization objects inside an @graph does not throw', () => {
  const depth = 3000;
  const nested = `${'{"parentOrganization":'.repeat(depth)}{"name":"Acme"}${'}'.repeat(depth)}`;
  const node = `{"@context":"https://schema.org","@type":"JobPosting","title":"Staff Engineer","description":${JSON.stringify(`<p>${BODY}</p>`)},`
    + `"hiringOrganization":${nested},"validThrough":"2026-10-01T00:00:00Z"}`;
  const html = `<html><head><script type="application/ld+json">{"@graph":${node}}</script></head><body><main>Staff Engineer Remote Apply now</main></body></html>`;
  let out;
  assert.doesNotThrow(() => { out = jdFromPageHtml(html, NOW); });
  assert.equal(out?.closed, true);
  assert.match(out.evidence, /validThrough 2026-10-01/);
  const res = inspectPage(html, NOW);
  assert.equal(res.ambiguous, false);
  assert.equal(res.found?.closed, true);
  assert.doesNotThrow(() => pageClosureEvidence(html, 'https://careers.example.com/job/1'));
  assert.match(pageClosureEvidence(html, 'https://careers.example.com/job/1') ?? '', /validThrough 2026-10-01/);
});
'''

if '3,000 parentOrganization' not in test:
    TEST.write_text(test.rstrip('\n') + new_test, encoding='utf-8')

print('patched ok')
