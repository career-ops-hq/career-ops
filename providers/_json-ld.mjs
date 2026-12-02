// @ts-check
// Shared schema.org JSON-LD helpers for providers that read a JobPosting out
// of a page's <script type="application/ld+json"> blocks. eploy, sitemap and
// applicantpro each carried an identical private copy; this is the extracted
// form so a fix for a new `@type` shape or a nested `@graph` edge case reaches
// every caller at once — same rationale that produced _html-to-text (#5991).

/**
 * True when a JSON-LD node is a schema.org JobPosting. `@type` may be a
 * single string or an array of types.
 * @param {any} value
 * @returns {boolean}
 */
export function isJobPosting(value) {
  const type = value?.['@type'];
  return type === 'JobPosting' || (Array.isArray(type) && type.includes('JobPosting'));
}

/**
 * Flatten parsed JSON-LD into a list of nodes: arrays are walked, each object
 * is kept and its `@graph` is expanded after it. Anything that is not an
 * object or array (null, strings, numbers) gives `[]`.
 * @param {any} value
 * @returns {any[]}
 */
export function flattenJsonLd(value) {
  if (Array.isArray(value)) return value.flatMap(flattenJsonLd);
  if (!value || typeof value !== 'object') return [];
  return [value, ...flattenJsonLd(value['@graph'])];
}
