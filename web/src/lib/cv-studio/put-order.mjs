/**
 * Autosave PUTs can reach the server out of order. When the page is leaving,
 * the Studio sends its latest edits at once with keepalive instead of waiting
 * behind an autosave that is still in flight, so the two requests race. Each
 * tab numbers its PUTs, and a write older than one already applied from the
 * same tab is dropped.
 *
 * Every save carries all the edits, so a tab that loaded before another tab
 * saved would replace that tab's edits. Each save therefore names the revision
 * it started from, and is refused when another tab has written since.
 */

const MAX_TABS = 500;

/**
 * Whether this payload should be sent.
 *
 * A payload the server already has is not sent again, except on the way out
 * of the page while another save is still in flight, or when an earlier
 * response may have been lost after writing. The browser can cancel the open
 * request as the page closes, so the exit flush sends that payload again.
 *
 * @param {string} saved - JSON already stored.
 * @param {string} current - JSON on screen.
 * @param {string | null} inflight - JSON of the save that has not finished.
 * @param {boolean} keepalive - True for the page-exit flush.
 * @param {boolean} [uncertain] - A previous response may have been lost after writing.
 */
export function shouldSendEdits(saved, current, inflight, keepalive, uncertain = false) {
  if (current === saved) {
    if (uncertain) return typeof inflight !== "string" || keepalive === true;
    return keepalive === true && typeof inflight === "string" && inflight !== current;
  }
  if (current === inflight && keepalive !== true) return false;
  return true;
}

/**
 * The in-flight payload a page-exit flush can still lose a race to.
 * One that differs from the screen wins, so an undo is sent instead of
 * the autosave or Save for apply that is already on the wire.
 *
 * @param {string | null} saving - Autosave JSON that has not finished.
 * @param {string | null} posting - Save-for-apply JSON that has not finished.
 * @param {string} current - JSON on screen.
 * @returns {string | null}
 */
export function inflightEdits(saving, posting, current) {
  if (typeof posting === "string" && posting !== current) return posting;
  if (typeof saving === "string" && saving !== current) return saving;
  if (typeof saving === "string") return saving;
  if (typeof posting === "string") return posting;
  return null;
}

/**
 * True when Save for apply stored the edits before it answered.
 * A PDF render failure is 422 after that write, so it still counts.
 * unreadable-layout is the same status and returns before the write.
 * A superseded response, or a stale, changed or busy 409, means it did not.
 *
 * @param {number} status
 * @param {boolean} superseded
 * @param {string} [error]
 */
export function postWroteEdits(status, superseded, error) {
  if (superseded === true) return false;
  if (status === 200) return true;
  if (status !== 422) return false;
  return error !== "unreadable-layout";
}

/**
 * Whether to PUT the screen after Save for apply answers.
 * A stored payload that still matches the screen needs nothing. A response
 * that stored nothing still needs the screen, because the autosave timer
 * already elapsed while that request was open.
 *
 * @param {boolean} wrote
 * @param {string} sent
 * @param {string} current
 */
export function shouldPutAfterPost(wrote, sent, current) {
  if (wrote === true) return current !== sent;
  return true;
}

/**
 * @param {string} saved
 * @param {string} current
 * @param {string | null} saving
 * @param {string | null} posting
 * @param {boolean} [uncertain] - A previous response may have been lost after writing.
 * @param {boolean} [rejected] - Save for apply stored this draft, then the PDF render failed.
 * @returns {"Saving" | "Unsaved" | "Saved" | "Not in the PDF"}
 */
export function editSaveStatus(saved, current, saving, posting, uncertain = false, rejected = false) {
  const inflight = inflightEdits(saving, posting, current);
  if (inflight === current || (current === saved && inflight !== null)) return "Saving";
  if (current !== saved || uncertain) return "Unsaved";
  if (rejected) return "Not in the PDF";
  return "Saved";
}

/**
 * Save for apply and Reset both finish after they start. Each start takes the
 * next number. Only that number may change the notice. An earlier save still
 * records the edits it wrote.
 *
 * @param {number} epoch - The number this action took when it started.
 * @param {number} current - The number held by the action that started last.
 */
export function ownsStatus(epoch, current) {
  return epoch === current;
}

/**
 * The studio file is the edits plus an optional failed-export flag.
 * `next` undefined keeps a stored failure (autosave). null clears it after
 * a PDF is written. An object records the render error.
 *
 * @param {object} edits
 * @param {{ ok: false, error: string } | null} stored
 * @param {{ ok: false, error: string } | null | undefined} next
 */
export function withPdfExport(edits, stored, next) {
  const flag = next === undefined ? stored : next;
  if (flag && flag.ok === false && typeof flag.error === "string" && flag.error.length > 0) {
    return { ...edits, pdfExport: { ok: false, error: flag.error } };
  }
  if (edits && Object.hasOwn(edits, "pdfExport")) {
    const { pdfExport: _dropped, ...rest } = edits;
    return rest;
  }
  return edits;
}

export function createPutOrder() {
  /** @type {Map<string, number>} */
  const last = new Map();
  /** @type {Map<string, { tab: string, revision: string }>} */
  const writers = new Map();
  return {
    /**
     * Remember which tab wrote the stored edits, so its next save is not
     * taken for a conflict while the reply to this one is still on its way.
     *
     * @param {string} key - The report the edits belong to.
     * @param {unknown} tab - The sending tab's id.
     * @param {string} revision - The revision this write stored.
     */
    wrote(key, tab, revision) {
      writers.delete(key);
      if (typeof tab === "string" && tab.length > 0 && tab.length <= 64) writers.set(key, { tab, revision });
      if (writers.size > MAX_TABS) writers.delete(writers.keys().next().value);
    },
    /**
     * Whether another tab changed the stored edits since this one read them.
     *
     * @param {string} key - The report the edits belong to.
     * @param {unknown} tab - The sending tab's id.
     * @param {unknown} seen - The revision the tab last read or wrote. Without one the write is applied.
     * @param {string} stored - The revision on disk now.
     */
    changedElsewhere(key, tab, seen, stored) {
      if (typeof seen !== "string" || seen === stored) return false;
      const writer = writers.get(key);
      return !(writer && writer.tab === tab && writer.revision === stored);
    },
    /**
     * Call right before the write, with no await in between.
     *
     * @param {string} key - The report the edits belong to.
     * @param {unknown} tab - The sending tab's id. Without one the write is applied.
     * @param {unknown} rev - The tab's PUT number.
     * @returns {boolean} False when this tab already applied a newer PUT.
     */
    accept(key, tab, rev) {
      if (typeof tab !== "string" || tab.length === 0 || tab.length > 64 || !Number.isSafeInteger(rev)) return true;
      const id = `${key}\n${tab}`;
      const prev = last.get(id);
      if (prev !== undefined && /** @type {number} */ (rev) <= prev) return false;
      last.delete(id);
      last.set(id, /** @type {number} */ (rev));
      if (last.size > MAX_TABS) last.delete(last.keys().next().value);
      return true;
    },
  };
}
