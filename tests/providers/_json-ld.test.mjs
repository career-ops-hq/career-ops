// tests/providers/_json-ld.test.mjs — shared JSON-LD helpers.
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nShared — _json-ld');

try {
  const { isJobPosting, flattenJsonLd } = await import(pathToFileURL(join(ROOT, 'providers/_json-ld.mjs')).href);

  if (isJobPosting({ '@type': 'JobPosting' })) pass('isJobPosting() matches a scalar JobPosting type');
  else fail('isJobPosting() missed a scalar JobPosting type');

  if (isJobPosting({ '@type': ['Thing', 'JobPosting'] })) pass('isJobPosting() matches JobPosting in a type array');
  else fail('isJobPosting() missed JobPosting in a type array');

  if (!isJobPosting({ '@type': 'Organization' }) && !isJobPosting({ '@type': ['Thing', 'Organization'] })) {
    pass('isJobPosting() rejects non-posting types');
  } else {
    fail('isJobPosting() matched a non-posting type');
  }

  const leaf = { '@type': 'JobPosting' };
  const child = { '@graph': [leaf] };
  const sibling = { '@type': 'Organization' };
  const parent = { '@graph': [child, sibling] };
  const graph = flattenJsonLd(parent);
  const expectedGraph = [parent, child, leaf, sibling];
  if (graph.length === expectedGraph.length && expectedGraph.every((node, index) => graph[index] === node)) {
    pass('flattenJsonLd() visits nested @graph nodes in parent-first order');
  } else {
    fail('flattenJsonLd() returned the wrong nodes or order for a nested @graph');
  }

  const documents = flattenJsonLd([sibling, child]);
  if (documents.length === 3 && documents[0] === sibling && documents[1] === child && documents[2] === leaf) {
    pass('flattenJsonLd() flattens an array of documents in order');
  } else {
    fail('flattenJsonLd() returned the wrong nodes or order for an array of documents');
  }

  const emptyValues = [flattenJsonLd(null), flattenJsonLd('JobPosting')];
  if (emptyValues.every((result) => Array.isArray(result) && result.length === 0)) {
    pass('flattenJsonLd() returns [] for null and string input');
  } else {
    fail('flattenJsonLd() should return [] for null and string input');
  }
} catch (e) {
  fail(`_json-ld tests crashed: ${e.message}`);
}
