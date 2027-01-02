/** Keep a late Skip failure from replacing feedback for a requested Undo.
 * Each notice owns its actions. Awaiting skip() also awaits failure handling.
 * @param {(done: boolean) => Promise<void>} persistSkip
 * @param {(error: unknown) => void} onSkipFailure
 */
export function createInboxSkipActions(persistSkip, onSkipFailure) {
  let undoRequested = false;
  return {
    skip: async () => {
      try {
        await persistSkip(true);
      } catch (error) {
        if (!undoRequested) onSkipFailure(error);
      }
    },
    undo: () => {
      undoRequested = true;
      return persistSkip(false);
    },
  };
}

/** Tell the caller as soon as one skip fails. The returned promise waits for the whole batch.
 * @param {Promise<unknown>[]} tasks
 * @param {(index: number) => void} onReject
 * @returns {Promise<void>}
 */
export function reportSkipRejections(tasks, onReject) {
  return Promise.allSettled(tasks.map((task, index) => Promise.resolve(task).catch(() => {
    onReject(index);
  }))).then(() => {});
}

/** Unhide each restored URL as soon as that request succeeds.
 * A later failure still rejects, after the successes have been reported.
 * @param {string[]} urls
 * @param {(url: string) => Promise<void>} persist
 * @param {(url: string) => void} onRestored
 * @returns {Promise<void>}
 */
export function restoreSkippedUrls(urls, persist, onRestored) {
  const failures = [];
  return Promise.all(urls.map((url) => Promise.resolve()
    .then(() => persist(url))
    .then(() => { onRestored(url); })
    .catch((error) => { failures.push(error); }),
  )).then(() => {
    if (failures.length === 0) return;
    const error = failures[0];
    if (error instanceof Error) throw error;
    throw new Error("Could not undo every skip. Please try again.");
  });
}

/** Serialize writes for one posting while still reporting failures to the UI.
 * A failed request must not poison the chain: the next Undo/retry still runs.
 * @param {Map<string, Promise<void>>} chains
 * @param {string} url
 * @param {boolean} done
 * @param {typeof fetch} [request]
 * @param {{ row?: string, at?: number, of?: number }} [options] row: the pipeline
 *   line to flip (an Explore undo names the row its Skip closed; the inbox
 *   toggle flips every matching row); at: which of identical rows it is
 *   (0-based); of: how many identical rows there were when the handle was
 *   written
 * @returns {Promise<string | undefined>} the writer's durability warning when
 *   the row changed in the file but the write could not be synced to disk
 *   (the change is committed — the caller's state moves on and the warning is
 *   kept, not turned into a failure that would hide it); undefined otherwise.
 */
export function queueInboxSkip(chains, url, done, request = fetch, options = {}) {
  const row = typeof options.row === "string" && options.row !== "" ? options.row : undefined;
  const at = Number.isInteger(options.at) && options.at >= 0 ? options.at : undefined;
  const of = Number.isInteger(options.of) && options.of >= 1 ? options.of : undefined;
  const next = (chains.get(url) ?? Promise.resolve()).then(async () => {
    const response = await request("/api/inbox/skip", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url, done,
        ...(row === undefined ? {} : { row }),
        ...(at === undefined ? {} : { at }),
        ...(of === undefined ? {} : { of }),
      }),
    });
    const result = await response.json().catch(() => null);
    if (!response.ok) {
      throw new Error(typeof result?.error === "string" ? result.error : "Could not save the inbox change. Please try again.");
    }
    if (result?.ok !== true || result.done !== done) {
      throw new Error("Could not confirm the inbox change. Please try again.");
    }
    // The row changed but the file could not be synced to disk: the change is
    // committed (ok, done as asked), so it is not an error — the warning
    // travels with the result instead of hiding the change.
    return typeof result.durabilityError === "string" && result.durabilityError !== ""
      ? result.durabilityError
      : undefined;
  });
  // Only the queue tail absorbs rejection; callers receive the original result.
  const settled = next.catch(() => {});
  chains.set(url, settled);
  void settled.then(() => { if (chains.get(url) === settled) chains.delete(url); });
  return next;
}

/**
 * The sentence shown beside a change that committed but could not be synced to
 * disk (queueInboxSkip's durability warning). The row did change in the file,
 * so callers apply the change and show this with it — never as a failure that
 * would hide what already landed.
 * @param {string | undefined} warning the writer's durabilityError
 * @returns {string} the sentence, or "" when there is no warning
 */
export function durabilityNotice(warning) {
  const detail = typeof warning === "string" ? warning.trim() : "";
  return detail ? `The row changed, but the pipeline file could not be synced to disk: ${detail}` : "";
}

/**
 * Hold one posting's write chain for a whole operation.
 *
 * undoSkip of an Explore Skip can send several row requests and then update
 * the view. Queueing each request on the chain is not enough: a Skip clicked
 * between two of them would run in the gap, and the remaining request would
 * then reopen a row the Skip had just closed. Holding the chain makes every
 * later Skip or Inbox toggle for the posting wait for the entire operation;
 * the requests the operation sends itself must not queue on the held chain
 * (they would wait for the hold). Call the returned release() once at the end.
 *
 * The hold only blocks what comes after it, so the queue the posting already
 * had is returned with it: a Skip sent before the hold still has to finish, or
 * its close can land after the undo reopened the row. Await `ready` before the
 * operation's first request.
 *
 * @param {Map<string, Promise<void>>} chains
 * @param {string} key the posting's chain key (its notice URL)
 * @returns {{ release: () => void, ready: Promise<void> }} release the hold;
 *   ready: the chain as it stood when the hold was taken
 */
export function holdSkipChain(chains, key) {
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const previous = chains.get(key) ?? Promise.resolve();
  const tail = previous.then(() => held);
  chains.set(key, tail);
  void tail.then(() => { if (chains.get(key) === tail) chains.delete(key); });
  return { release: () => release(), ready: previous };
}

/**
 * The restored Skip markers the pipeline still holds closed.
 *
 * Explore hides a card by its Skip marker, and a marker means one thing: the
 * posting's pipeline row is closed. A row reopened outside Explore (the Inbox
 * toggle, another tab, an edit of pipeline.md) is not skipped anymore, so a
 * marker restored from sessionStorage would keep that card hidden and
 * skipOffer would refuse the posting for the rest of the tab session. Restore
 * keeps only the markers the pipeline read still answers closed.
 *
 * `closed` is what POST /api/explore/skipped answered: the ask's own URLs the
 * pipeline still holds closed. The comparison is not made here — the core's
 * Skip matches a row by posting identity (canonicalJobKey, a cached-JD
 * `local:jds/…` row resolved through its frontmatter) and counts a struck
 * through row as closed, so the server answers which postings are closed and
 * this only keeps the markers it named. A read that gave no list keeps nothing
 * hidden: an unverifiable marker must not hide a posting indefinitely.
 *
 * @param {unknown} urls the restored markers (offer URLs)
 * @param {unknown} closed the still-closed URLs from /api/explore/skipped
 * @returns {Set<string>} the markers to keep
 */
export function reconcileSkipped(urls, closed) {
  const still = new Set();
  for (const url of Array.isArray(closed) ? closed : []) {
    if (typeof url === "string" && url !== "") still.add(url);
  }
  const keep = new Set();
  for (const url of Array.isArray(urls) ? urls : []) {
    if (typeof url === "string" && still.has(url)) keep.add(url);
  }
  return keep;
}
