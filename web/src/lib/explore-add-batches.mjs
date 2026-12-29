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

/**
 * Send the batches in order and stop at the first one that fails.
 *
 * Returns what landed before that, plus why it stopped, and never throws: a
 * batch that already succeeded has been written by the server, so the caller has
 * to be able to finalise the run (apply the count, refresh the pipeline, tell
 * the user how far it got) on every path, including a fetch that rejects.
 * @template T
 * @param {object} opts
 * @param {T[][]} opts.batches
 * @param {(offers: T[]) => Promise<{ok: boolean, added?: number, status?: number, error?: string}>} opts.post
 * @param {(offers: T[]) => void} [opts.onAdded] called once per batch the route accepted, whether or not it wrote a row
 * @returns {Promise<{added: number, failure: null | {kind: "connection"} | {kind: "route", status?: number, error?: string}}>}
 */
export async function addInBatches({ batches, post, onAdded }) {
  let added = 0;
  for (const batch of batches) {
    let outcome;
    try {
      outcome = await post(batch);
    } catch {
      // The request never got an answer. What earlier batches added still stands.
      return { added, failure: { kind: "connection" } };
    }
    if (!outcome?.ok) {
      return { added, failure: { kind: "route", status: outcome?.status, error: outcome?.error } };
    }
    const n = outcome.added ?? 0;
    added += n;
    // Every offer in a batch that went through is marked, not only the ones the
    // route wrote: a posting the core's dedup skipped is already in the pipeline,
    // so its card is marked too, as main does. The count still says how many rows
    // were really written, and the caller refreshes on that.
    onAdded?.(batch);
  }
  return { added, failure: null };
}

/**
 * Turn one add response into the outcome addInBatches reads.
 *
 * A successful response has to carry a JSON body. A 200 whose body cannot be
 * read is a batch that did not go through, not one that added nothing: parsed
 * with a fallback it becomes `{}`, which reads as `ok: true, added: 0`, so the
 * run reports success, clears the error and sends the later batches as if this
 * one had landed. The rejection is left to addInBatches, which stops the run and
 * keeps what the earlier batches added. Non-OK responses keep the fallback: the
 * status has already failed them, and the body only carries the reason, which is
 * not JSON at all when a gateway answers.
 *
 * @param {Response} response
 * `historyError` rides along untouched: the scan-history write is separate from
 * the pipeline rows, so a failed one is reported to the user without turning a
 * successful add into a failure.
 *
 * @returns {Promise<{ok: boolean, added: number, status: number, error?: string, historyError?: string}>}
 * @throws when a successful response's body cannot be read as JSON
 */
export async function readAddOutcome(response) {
  const body = response.ok
    ? await response.json()
    : await response.json().catch(() => ({}));
  return {
    ok: response.ok && !body?.error,
    added: body?.added ?? 0,
    status: response.status,
    error: body?.error,
    historyError: body?.historyError,
  };
}
