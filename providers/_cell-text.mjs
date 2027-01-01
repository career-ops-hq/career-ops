// @ts-check

import { decodeEntities } from './_html-entities.mjs';
import { HTML_TAG_RE } from './_html-to-text.mjs';

/**
 * Turn a fragment of HTML (a table cell, a span) into one line of plain text:
 * tags become spaces, entities are decoded, and runs of whitespace collapse
 * into a single space.
 *
 * Shared by the applicantstack, careerplug and hiringthing providers, which
 * each used to carry their own copy of this line.
 *
 * @param {string} html
 * @returns {string}
 */
export function cellText(html) {
  return decodeEntities(html.replace(HTML_TAG_RE, ' ')).replace(/\s+/g, ' ').trim();
}
