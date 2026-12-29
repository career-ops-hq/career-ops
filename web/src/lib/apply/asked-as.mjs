import { isResumeLabel } from "./resume-label.mjs";

/** Whether this label shows the name of the file that a fill put there. */
const saysFile = (was, now) => !!was.file && now.label.includes(was.file);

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
  const showsFile = (a, b) => saysFile(a, b) && same({ ...a, label: b.label }, b);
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

/** How many first characters two labels share. */
const alike = (a, b) => {
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return i;
};
const plain = (label) => label.replace(/\s+/g, " ").replace(/\s*\*\s*$/, "").trim();

/**
 * Whether these can be the words of the same question, on a control that was just filled
 * or is about to be. An answer can change its own label: the required star goes, a
 * counter moves by the length of the answer or by its words, an error text comes or goes.
 * Text added or gone also makes other questions ("City", "City of birth"), so that counts
 * only when the control is known by a name (`named`). wordsMoved tells what this can't.
 *
 * @param {string} was
 * @param {string} now
 * @param {{ named?: boolean, answer?: string }} [about]
 */
export function sameWords(was, now, { named = false, answer = "" } = {}) {
  const [a, b] = [was, now].map(plain);
  if (a === b) return true;
  const typed = answer.trim();
  const [before, after] = [a, b].map((label) => label.replace(/(\d)[,.\s](?=\d{3}\b)/g, "$1"));
  const [from, to] = [before, after].map((label) => label.match(/\d+/g) ?? []);
  const moved = from.flatMap((n, i) => (n === to[i] ? [] : [Math.abs(Number(to[i]) - Number(n))]));
  const words = typed.split(/\s+/).length;
  // One word is no sign of a counter: "Reference 1" and "Reference 2" differ as much.
  const counts = (n) => moved.length > 0 && moved.every((m) => m === n);
  if ((counts(typed.length) || (words > 1 && counts(words))) && before.replace(/\d+/g, "0") === after.replace(/\d+/g, "0")) return true;
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  return named && !!short && (long.startsWith(short) || long.endsWith(short));
}

/**
 * Whether the words of a control went from one question to another: it says now what
 * another one said before, or another one says now what it said before. `before` and
 * `after` hold what each control said and says.
 */
function wordsMoved({ was, q }, before, after) {
  const [old, words] = [plain(was.label), plain(q.label)];
  if (old === words) return false;
  const said = (list, what) => list.filter((c) => c.of !== was.id && plain(c.label) === what);
  return (!!words && said(before, words).length > 0)
    || said(after, old).some((a) => !said(before, old).some((b) => b.of === a.of));
}

/**
 * The fields among `known` whose box asks something else than when it was read, by what
 * the form asks `now`. One box that clearly does, or words that moved, mean that the page
 * drew its questions again: then every box with other words counts. A box that is not
 * among those (gone, or hidden) is not judged.
 *
 * @param {import("./extract").Asked[]} known
 * @param {import("./extract").Question[]} now
 * @param {Record<string, string>} [answers]
 * @returns {Set<string>}
 */
export function askingElse(known, now, answers = {}) {
  const boxes = known.flatMap((was) => now.filter((q) => q.tag === was.id).map((q) => ({ was, q })));
  const sameControl = ({ was, q }) => was.site === q.site && was.type === q.type && was.name === q.name;
  const changed = boxes.filter((box) => !sameControl(box) || plain(box.was.label) !== plain(box.q.label));
  // A reader that finds no words for a control says so with none, or with its name: a
  // follow-up question in the same block has that effect.
  // What a list shows inside its label comes after the question's words. Those have to
  // stay, and not be more like another question's.
  const sameList = ({ was, q }) => q.listInLabel && alike(was.label, q.label) >= 2
    && known.every((k) => alike(k.label, q.label) <= alike(was.label, q.label));
  const canBeSame = ({ was, q }) => !q.label || q.label === q.name || sameList({ was, q })
    || (!!was.file && (saysFile(was, q) || isResumeLabel(q.label)))
    || sameWords(was.label, q.label, { named: !!was.name && known.filter((k) => k.name === was.name).length === 1, answer: answers[was.id] });
  const before = known.map((k) => ({ of: k.id, label: k.label }));
  const after = now.map((q) => ({ of: q.tag, label: q.label }));
  const drawnAgain = changed.some((box) => !sameControl(box) || !canBeSame(box) || wordsMoved(box, before, after));
  return new Set(drawnAgain ? changed.map(({ was }) => was.id) : []);
}
