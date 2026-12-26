/**
 * Give each question of a read its id. An id belongs to a question, not to a
 * place on the page: a question in `known`, from earlier reads, keeps its id
 * only while the same site asks it, and its name and every word are the same. The
 * one exception is an upload that is still there and whose label now shows the name
 * of the file that a fill put there. Any other question gets an id that was never
 * given out, also by a read that runs at the same time. Only a first read, without
 * `known`, counts from 0. The answer to a question that is not found again is
 * reported as not filled.
 *
 * @param {import("./extract").Question[]} questions
 * @param {import("./extract").Asked[] | undefined} known
 * @param {string} prefix
 * @returns {{ ids: string[], asked: import("./extract").Asked[] }}
 */
export function askedAs(questions, known, prefix) {
  const same = (a, b) => a.type === b.type && a.name === b.name && a.label === b.label && a.site === b.site;
  const showsFile = (a, b) => !!a.file && b.label.includes(a.file) && same({ ...a, label: b.label }, b);
  const others = questions.filter((q) => !known?.some((k) => k.id === q.tag));
  const gone = (known ?? []).filter((k) => !questions.some((q) => q.tag === k.id && same(k, q)));
  const ids = new Map();
  const asked = (known ?? []).map((was) => {
    if (was.lost) return was;
    const tagged = questions.filter((q) => q.tag === was.id);
    const found = tagged.length ? tagged : others.filter((q) => same(was, q));
    if (!found.length) return was;
    // Two questions had these words and neither has its box now: this could be either's.
    const either = !tagged.length && gone.filter((k) => same(k, was)).length > 1;
    if (found.length > 1 || either || !(same(was, found[0]) || showsFile(was, found[0]))) return { ...was, lost: true };
    ids.set(found[0], was.id);
    return was;
  });
  for (const q of questions) {
    if (ids.has(q)) continue;
    if (known) globalThis.__coFieldIds = (globalThis.__coFieldIds ?? 0) + 1;
    ids.set(q, `${prefix}${known ? `-${globalThis.__coFieldIds}` : asked.length}`);
    asked.push({ ...q, id: ids.get(q) });
  }
  return { ids: questions.map((q) => ids.get(q)), asked };
}
