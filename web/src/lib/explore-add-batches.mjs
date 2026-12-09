// "Add all" sends every addable row on screen in one request, and a scan puts no
// ceiling on how many rows it accumulates: nine ATS sources, up to 500 companies
// each, any number of matching postings per company. The add route caps its body,
// so one request carrying the whole list would be refused and nothing would be
// added at all. The list is sent in bounded batches instead: each batch is
// accepted on its own, and what landed stays landed if a later one fails.

/** Bytes of UTF-8 in `text`. TextEncoder is the same in the browser and in node. */
export function utf8Bytes(text) {
  return new TextEncoder().encode(text).length;
}

/**
 * The most one add request carries. Well under the add route's own cap, so a batch
 * never trips it: the route measures the same JSON the browser sends, and this
 * leaves room for the envelope and for any escaping the body picks up.
 */
export const MAX_ADD_BATCH_BYTES = 512 * 1024;

const ENVELOPE_BYTES = utf8Bytes('{"offers":[]}');

/**
 * Split offers into request bodies, in order, each one no larger than `maxBytes`.
 * An offer that is larger than the whole budget on its own still gets a batch to
 * itself, so one oversized row cannot hold back the rest of the list: the route
 * answers for that batch and the ones before it keep what they added.
 * @template T
 * @param {T[]} offers
 * @param {number} [maxBytes]
 * @returns {T[][]}
 */
export function batchOffersForAdd(offers, maxBytes = MAX_ADD_BATCH_BYTES) {
  /** @type {T[][]} */
  const batches = [];
  /** @type {T[]} */
  let current = [];
  let size = ENVELOPE_BYTES;
  for (const offer of offers) {
    const bytes = utf8Bytes(JSON.stringify(offer)) + 1; // the comma that follows it
    if (current.length > 0 && size + bytes > maxBytes) {
      batches.push(current);
      current = [];
      size = ENVELOPE_BYTES;
    }
    current.push(offer);
    size += bytes;
  }
  if (current.length > 0) batches.push(current);
  return batches;
}
