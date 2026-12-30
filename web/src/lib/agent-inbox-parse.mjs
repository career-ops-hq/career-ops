/**
 * @typedef {Object} InboxItem
 * @property {number} id
 * @property {boolean} done
 * @property {string} timestamp
 * @property {string} request
 * @property {string | undefined} [result]
 * @property {string} raw
 */

/**
 * Parse raw agent-inbox checklist text (excluding `→ result:` and timestamp
 * prefix on resolved items) into its displayed request text.
 * @param {string} fullText
 * @param {boolean} done
 * @returns {{ timestamp: string, request: string, result: string | undefined }}
 */
export function parseInboxItemBody(fullText, done) {
  let timestamp = "";
  let request = fullText;
  /** @type {string | undefined} */
  let result = undefined;

  // Only parse result annotations on completed entries so literal
  // "→ result:" text in pending requests is preserved verbatim. A completed
  // request may contain that text too: the last one starts the result. This has
  // to end the request exactly where agent-inbox.mjs does (`resultMarks`), since
  // the page sends it back as `--expect-exact`.
  if (done) {
    const mark = [...fullText.matchAll(/\s*→\s*result:/gi)].at(-1);
    if (mark) {
      request = fullText.slice(0, mark.index);
      result = fullText.slice(mark.index + mark[0].length).trim();
    }
  }

  const stampMatch = /^(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2})\s*—\s*([^\r]*)$/.exec(request);
  if (stampMatch) {
    timestamp = stampMatch[1];
    request = stampMatch[2];
  }

  return { timestamp, request, result };
}

/**
 * Parse `agent-inbox.md` content into structured items using the same 1-based
 * file-order numbering contract as `agent-inbox.mjs`. The text is
 * `[^\r]*`, not `.*`: a dot also stops at U+2028 and U+2029.
 * @param {string} content
 * @returns {InboxItem[]}
 */
export function parseInbox(content) {
  const lines = content.split("\n");
  /** @type {InboxItem[]} */
  const items = [];

  let idx = 1;
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    const match = /^- \[([ xX])\]\s*([^\r]*)$/.exec(trimmed);
    if (!match) continue;

    const done = match[1].toLowerCase() === "x";
    const { timestamp, request, result } = parseInboxItemBody(match[2], done);

    items.push({
      id: idx++,
      done,
      timestamp,
      request,
      result,
      raw: lines[i],
    });
  }

  return items;
}

/**
 * Compute stable UI identity keys for parsed inbox items across deletions,
 * `clear-resolved`, and done-state transitions.
 * Pending (`o`) and resolved (`x`) counts are tracked separately so removing a
 * resolved duplicate via `clear-resolved` preserves a surviving pending item's key.
 * @param {Array<Pick<InboxItem, "done" | "timestamp" | "request">>} items
 * @returns {string[]}
 */
export function assignInboxItemKeys(items) {
  const seen = new Map();
  return items.map((item) => {
    const base = `${item.done ? "x" : "o"}\0${item.timestamp}\0${item.request}`;
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return `${base}\0${count}`;
  });
}
