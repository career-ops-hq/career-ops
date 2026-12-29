// tests/providers/_json-ld.test.mjs — shared JSON-LD helpers.
// _json-ld.mjs is the extracted form of the isJobPosting / flattenJsonLd
// copies eploy, sitemap and applicantpro each carried, so a fix to one
// reaches all of them.
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nShared — _json-ld');

try {
  const { isJobPosting, flattenJsonLd } = await import(pathToFileURL(join(ROOT, 'providers/_json-ld.mjs')).href);

  if (isJobPosting({ '@type': 'JobPosting' })) pass('isJobPosting() accepts @type as a string');
  else fail('isJobPosting() should accept @type "JobPosting"');

  if (isJobPosting({ '@type': ['Thing', 'JobPosting'] })) pass('isJobPosting() accepts @type as an array');
  else fail('isJobPosting() should accept an @type array that includes "JobPosting"');

  if (!isJobPosting({ '@type': 'Organization' }) && !isJobPosting({ '@type': ['Organization'] })
    && !isJobPosting({}) && !isJobPosting(null) && !isJobPosting(undefined)) {
    pass('isJobPosting() rejects other types and missing input');
  } else {
    fail('isJobPosting() should reject non-posting types, {} and null/undefined');
  }

  const posting = { '@type': 'JobPosting', title: 'Engineer' };
  const org = { '@type': 'Organization', name: 'Acme' };
  const graph = { '@context': 'https://schema.org', '@graph': [org, posting] };
  const flatGraph = flattenJsonLd(graph);
  if (flatGraph.length === 3 && flatGraph[0] === graph && flatGraph[1] === org && flatGraph[2] === posting) {
    pass('flattenJsonLd() keeps the object and expands its @graph after it');
  } else {
    fail(`flattenJsonLd(graph) = ${JSON.stringify(flatGraph)}`);
  }

  const nested = { '@graph': [{ '@graph': [posting] }] };
  if (flattenJsonLd(nested).includes(posting)) pass('flattenJsonLd() reaches a posting in a nested @graph');
  else fail('flattenJsonLd() should expand nested @graph blocks');

  const docs = flattenJsonLd([org, [posting]]);
  if (docs.length === 2 && docs[0] === org && docs[1] === posting) pass('flattenJsonLd() walks an array of documents');
  else fail(`flattenJsonLd([org, [posting]]) = ${JSON.stringify(docs)}`);

  if (flattenJsonLd(flattenJsonLd(graph)).find(isJobPosting) === posting) {
    pass('flattenJsonLd() + isJobPosting() find the posting the way providers use them');
  } else {
    fail('flattenJsonLd(...).find(isJobPosting) should return the posting');
  }

  const empties = [null, undefined, 'JobPosting', 42, true, []].map((v) => flattenJsonLd(v));
  if (empties.every((r) => Array.isArray(r) && r.length === 0)) pass('flattenJsonLd() returns [] for null, strings, numbers and []');
  else fail(`flattenJsonLd() on non-objects = ${JSON.stringify(empties)}`);
} catch (e) {
  fail(`_json-ld tests crashed: ${e.message}`);
}
