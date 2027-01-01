// The exact text rememberFact() stores. The remember confirm card shows this
// same string, so the user approves what is saved.
export const MEMORY_FACT_MAX = 300;

export function normalizeMemoryFact(fact) {
  const text = String(fact).trim().replace(/\s+/g, " ");
  const cut = text.slice(0, MEMORY_FACT_MAX);
  // Do not end on half of a surrogate pair: it would be saved as U+FFFD.
  return /[\ud800-\udbff]$/.test(cut) && text.length > cut.length ? cut.slice(0, -1) : cut;
}
