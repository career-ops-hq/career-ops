// @ts-check
// Shared JSON-LD helpers for providers that read structured job details.
// Extracted from Eploy, Sitemap and ApplicantPro to keep node traversal
// and JobPosting detection from drifting across providers (#8107).

/**
 * Check for JobPosting in a scalar or array `@type`.
 * @param {any} value
 */
export function isJobPosting(value) {
  const type = value?.['@type'];
  return type === 'JobPosting' || (Array.isArray(type) && type.includes('JobPosting'));
}

/**
 * Flatten JSON-LD arrays and nested `@graph` nodes in parent-first order.
 * @param {any} value
 * @returns {any[]}
 */
export function flattenJsonLd(value) {
  if (Array.isArray(value)) return value.flatMap(flattenJsonLd);
  if (!value || typeof value !== 'object') return [];
  return [value, ...flattenJsonLd(value['@graph'])];
}
