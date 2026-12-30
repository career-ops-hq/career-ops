/** @param {{ key?: string, shiftKey?: boolean, metaKey?: boolean, ctrlKey?: boolean, altKey?: boolean, typing?: boolean, composing?: boolean, selected?: number, repeat?: boolean }} input */
export function inboxCommand(input) {
  if (!input || input.typing || input.composing || input.metaKey || input.ctrlKey || input.altKey) return null;
  const key = input.key;
  // Arrow keys stay with the browser so the page still scrolls.
  // Holding j or k may repeat. Holding s or x must not skip or save every row that slides into place.
  if (key === "j") return "next";
  if (key === "k") return "prev";
  if (input.repeat) return null;
  if (key === "s" || key === "S") return "save";
  if ((key === "x" || key === "X") && input.shiftKey && (input.selected ?? 0) > 0) return "skip-selected";
  if (key === "x" || key === "X") return "skip";
  return null;
}

const NOT_TYPING_INPUTS = new Set(["checkbox", "radio", "button", "submit", "reset"]);

/**
 * What keeps the keys pressed inside it: a dialog, or a panel that stays open
 * over the page and marks itself with data-own-keys. The assistant is such a
 * panel. It is a region, not a dialog, and a key pressed on one of its
 * buttons or on a reply is not for the list behind it.
 */
export const OWN_KEYS_SELECTOR = "dialog, [role='dialog'], [data-own-keys]";

/**
 * A text field, a select, or anything inside OWN_KEYS_SELECTOR (closestDialog)
 * takes the keys. A row checkbox does not: it keeps focus after a click, and
 * Shift+X or a tracker status key comes next.
 * @param {{ tagName?: string, type?: string, isContentEditable?: boolean, closestDialog?: boolean } | null | undefined} target
 */
export function typingFromTarget(target) {
  if (!target) return false;
  if (target.closestDialog) return true;
  const tag = String(target.tagName || "").toUpperCase();
  if (tag === "INPUT") return !NOT_TYPING_INPUTS.has(String(target.type || "text").toLowerCase());
  return tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable === true;
}

export function moveCursor(index, count, delta) {
  if (count <= 0) return -1;
  const start = index < 0 ? (delta < 0 ? count - 1 : 0) : index + delta;
  return Math.max(0, Math.min(count - 1, start));
}

/** Drop one posting from the checks. Other checks stay. An absent URL keeps the same set. */
export function selectionWithout(selected, url) {
  if (!(selected instanceof Set) || !selected.has(url)) return selected;
  const next = new Set(selected);
  next.delete(url);
  return next;
}

/** The removed row left the list. An earlier removal shifts the cursor up. The focused removal stays put, on the row that slid into that slot. */
export function cursorAfterRemoval(index, removedIndex) {
  if (removedIndex < index) return index - 1;
  return index;
}
