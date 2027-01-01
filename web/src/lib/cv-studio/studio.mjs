/**
 * The CV Studio's domain: one tailored CV, the base CV it came from, and the
 * user's edits on top.
 *
 * StudioDoc is derived and never stored. It is rebuilt from the tailored HTML,
 * cv.md, and the report's keywords on every load. StudioEdits is the only thing
 * the Studio persists, and it is bound to the tailored HTML it was made
 * against through sourceHash, so a regenerated CV never inherits edits that
 * point at bullets it no longer has.
 *
 * Pure and dependency-free so the page, the API routes, and node --test all
 * share one implementation.
 *
 * @typedef {import("./html-blocks.mjs").BlockTree} BlockTree
 * @typedef {import("./base-cv.mjs").BaseCv} BaseCv
 *
 * @typedef {"same"|"edited"|"new"} Change
 * @typedef {{id: string, tailored: string, base: string|null, change: Change, similarity: number,
 *            keywords: {tailored: string[], base: string[]}, drivenBy: string[]}} StudioBullet
 * @typedef {{text: string, keywords: string[]}} Restorable
 * @typedef {{id: string, kind: "entry"|"tag"|"text", label: string, ownKeywords: string[],
 *            bullets: StudioBullet[], restorable: Restorable[]}} StudioItem
 * @typedef {{id: string, title: string, kind: string, items: StudioItem[]}} StudioSection
 * @typedef {{sourceHash: string, keywords: string[], fixedKeywords: string[], sections: StudioSection[]}} StudioDoc
 *
 * @typedef {{kind: "tailored"}|{kind: "base"}|{kind: "custom", text: string, keywords: string[]}} BulletUse
 * @typedef {{length: "full"|"one-page", tone: "tailored"|"conservative"}} Preset
 * @typedef {{t: "section", title: string, kind: string, ambiguous?: boolean}
 *   | {t: "item", section: {title: string, kind: string}, kind: string, label: string, ambiguous?: boolean}
 *   | {t: "bullet", section: {title: string, kind: string}, item: {kind: string, label: string}, tailored: string, base: string|null, ambiguous?: boolean}
 *   | {t: "restored", item: {section: {title: string, kind: string}, kind: string, label: string}, text: string, ambiguous?: boolean}
 *   | {t: "root", ambiguous?: boolean}} EditAnchor
 * @typedef {{v: 1, sourceHash: string, preset: Preset, use: Record<string, BulletUse>,
 *            hidden: string[], shown: string[], order: Record<string, string[]>, restored: Record<string, number[]>,
 *            anchors: Record<string, EditAnchor>}} StudioEdits
 */

export const DEFAULT_PRESET = Object.freeze({ length: "full", tone: "tailored" });
const MATCH_FLOOR = 0.3;
const HEAVY_EDIT = 0.6;
const ONE_PAGE = { firstEntryBullets: 3, otherEntryBullets: 2, projects: 2 };

const WORD = /[\p{L}\p{N}][\p{L}\p{N}+#.%$/-]*/gu;

/** @param {string} text */
function words(text) {
  return (text.toLowerCase().match(WORD) ?? []).map((w) => w.replace(/[.]+$/, ""));
}

/** Jaccard overlap of two texts' word sets, 0 to 1. */
export function similarity(a, b) {
  const A = new Set(words(a));
  const B = new Set(words(b));
  if (!A.size || !B.size) return 0;
  let both = 0;
  for (const w of A) if (B.has(w)) both++;
  return both / (A.size + B.size - both);
}

function sameCompany(a, b) {
  const x = a.toLowerCase().trim();
  const y = b.toLowerCase().trim();
  return Boolean(x && y) && (x === y || x.includes(y) || y.includes(x));
}

/**
 * Pair each tailored bullet with the base bullet it was most likely rewritten
 * from. Greedy on the best remaining pair, so two tailored bullets never claim
 * the same original.
 *
 * @param {string[]} tailored
 * @param {string[]} base
 * @returns {{pairs: (number|null)[], scores: number[], unused: number[]}}
 */
export function alignBullets(tailored, base) {
  const cells = [];
  tailored.forEach((t, i) => base.forEach((b, j) => cells.push({ i, j, s: similarity(t, b) })));
  cells.sort((x, y) => y.s - x.s);
  const pairs = tailored.map(() => null);
  const scores = tailored.map(() => 0);
  const taken = new Set();
  for (const { i, j, s } of cells) {
    if (s < MATCH_FLOOR) break;
    if (pairs[i] !== null || taken.has(j)) continue;
    pairs[i] = j;
    scores[i] = s;
    taken.add(j);
  }
  return { pairs, scores, unused: base.map((_, j) => j).filter((j) => !taken.has(j)) };
}

/**
 * @param {{tree: BlockTree, base: BaseCv, keywords: string[], sourceHash: string,
 *          keywordsIn: (text: string) => string[], itemText: (itemId: string) => string, fixedText: string}} input
 * @returns {StudioDoc}
 */
export function buildStudioDoc({ tree, base, keywords, sourceHash, keywordsIn, itemText, fixedText }) {
  const bullet = (b, original, score) => {
    const kt = keywordsIn(b.text);
    const kb = original === null ? [] : keywordsIn(original);
    const change = original === null ? "new" : original.trim() === b.text.trim() ? "same" : "edited";
    return { id: b.id, tailored: b.text, base: original, change, similarity: original === null ? 0 : score, keywords: { tailored: kt, base: kb }, drivenBy: kt.filter((k) => !kb.includes(k)) };
  };
  const sections = tree.sections.map((s) => ({
    id: s.id,
    title: s.title,
    kind: s.kind,
    items: s.items.map((item) => {
      const ownKeywords = item.kind === "text" ? [] : keywordsIn(itemText(item.id));
      if (s.kind === "summary") {
        const b = item.bullets[0];
        const original = base.summary;
        return { id: item.id, kind: item.kind, label: item.label, ownKeywords, bullets: [bullet(b, original, original ? similarity(b.text, original) : 0)], restorable: [] };
      }
      const entry = item.kind === "entry" && s.kind === "experience" ? base.entries.find((e) => sameCompany(e.company, item.label)) : undefined;
      const originals = entry?.bullets ?? [];
      const { pairs, scores, unused } = alignBullets(item.bullets.map((b) => b.text), originals);
      return {
        id: item.id,
        kind: item.kind,
        label: item.label,
        ownKeywords,
        bullets: item.bullets.map((b, k) => bullet(b, pairs[k] === null ? null : originals[pairs[k]], scores[k])),
        restorable: item.bullets.length ? unused.map((j) => ({ text: originals[j], keywords: keywordsIn(originals[j]) })) : [],
      };
    }),
  }));
  return { sourceHash, keywords, fixedKeywords: keywordsIn(fixedText), sections };
}

/**
 * The id an added-back bullet answers to in `order`, so it moves among the
 * tailored bullets like any other. Tailored bullets are `{item}b{n}`; the `r`
 * keeps the two from ever colliding.
 *
 * @param {string} itemId
 * @param {number} index into the item's `restorable`
 */
export function restoredId(itemId, index) {
  return `${itemId}r${index}`;
}

/** @param {string} sourceHash @returns {StudioEdits} */
export function emptyEdits(sourceHash) {
  return { v: 1, sourceHash, preset: { ...DEFAULT_PRESET }, use: {}, hidden: [], shown: [], order: {}, restored: {}, anchors: {} };
}

/** True when Reset would change nothing. A fresh object here would still count as a new undo step. */
function isUntouched(edits) {
  return edits.preset.length === DEFAULT_PRESET.length
    && edits.preset.tone === DEFAULT_PRESET.tone
    && edits.hidden.length === 0
    && edits.shown.length === 0
    && Object.keys(edits.use).length === 0
    && Object.keys(edits.order).length === 0
    && Object.keys(edits.restored).length === 0;
}

const blockKey = (kind, text) => `${kind}\u0000${text}`;
const oneMatch = (list) => (Array.isArray(list) && list.length === 1 ? list[0] : null);

function pushTo(map, key, value) {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

function anchorOfSection(s) {
  return { t: "section", title: s.title, kind: s.kind };
}

function anchorOfItem(s, it) {
  return { t: "item", section: { title: s.title, kind: s.kind }, kind: it.kind, label: it.label };
}

function anchorOfBullet(s, it, b) {
  return { t: "bullet", section: { title: s.title, kind: s.kind }, item: { kind: it.kind, label: it.label }, tailored: b.tailored, base: b.base };
}

function anchorOfRestored(itemAnchor, text) {
  return { t: "restored", item: { section: itemAnchor.section, kind: itemAnchor.kind, label: itemAnchor.label }, text };
}

/** Every block id in `doc` mapped to what it is, so a later CV can find it again. */
function anchorIndex(doc) {
  const map = new Map();
  // Section reorder edits are stored under "root" (see section-card.tsx).
  map.set("root", { t: "root" });
  for (const s of doc.sections) {
    map.set(s.id, anchorOfSection(s));
    for (const it of s.items) {
      const itemAnchor = anchorOfItem(s, it);
      map.set(it.id, itemAnchor);
      for (const b of it.bullets) map.set(b.id, anchorOfBullet(s, it, b));
      (it.restorable ?? []).forEach((r, i) => map.set(restoredId(it.id, i), anchorOfRestored(itemAnchor, r.text)));
    }
  }
  return map;
}

/**
 * Record what every edit points at in `doc`. Kept on the edits object so a
 * regenerated CV can match edits by content instead of by position.
 *
 * @param {StudioEdits} edits
 * @param {StudioDoc} doc
 * @returns {StudioEdits}
 */
export function anchorEdits(edits, doc) {
  const index = anchorIndex(doc);
  const maps = matchMaps(doc);
  const anchors = {};
  const add = (id) => {
    const anchor = index.get(id);
    if (!anchor) return;
    // An anchor that does not name this exact block in the saved doc (two roles
    // at one company, duplicate bullets) cannot tell blocks apart later.
    const resolved = resolveAnchor(anchor, maps);
    anchors[id] = resolved && resolved.id === id ? anchor : { ...anchor, ambiguous: true };
  };
  edits.hidden.forEach(add);
  edits.shown.forEach(add);
  for (const [parent, list] of Object.entries(edits.order)) {
    add(parent);
    list.forEach(add);
  }
  for (const id of Object.keys(edits.use)) add(id);
  for (const [itemId, list] of Object.entries(edits.restored)) {
    add(itemId);
    list.forEach((i) => add(restoredId(itemId, i)));
  }
  return { ...edits, anchors };
}

/** Edits without their anchors, for hashing: anchors are not edits. */
export function withoutAnchors(edits) {
  const { anchors: _anchors, ...rest } = edits;
  return rest;
}

function readAnchor(a) {
  if (!a || typeof a !== "object" || Array.isArray(a)) return null;
  const str = (x) => typeof x === "string";
  const flagged = (anchor) => (a.ambiguous === true ? { ...anchor, ambiguous: true } : anchor);
  const section = (v) => (v && typeof v === "object" && str(v.title) && str(v.kind) ? { title: v.title, kind: v.kind } : null);
  const itemRef = (v) => (v && typeof v === "object" && str(v.kind) && str(v.label) ? { kind: v.kind, label: v.label } : null);
  if (a.t === "root") return flagged({ t: "root" });
  if (a.t === "section" && str(a.title) && str(a.kind)) return flagged({ t: "section", title: a.title, kind: a.kind });
  if (a.t === "item") {
    const sec = section(a.section);
    if (sec && str(a.kind) && str(a.label)) return flagged({ t: "item", section: sec, kind: a.kind, label: a.label });
  }
  if (a.t === "bullet") {
    const sec = section(a.section);
    const item = itemRef(a.item);
    if (sec && item && str(a.tailored) && (a.base === null || str(a.base))) {
      return flagged({ t: "bullet", section: sec, item, tailored: a.tailored, base: a.base ?? null });
    }
  }
  if (a.t === "restored" && str(a.text)) {
    const sec = a.item ? section(a.item.section) : null;
    const item = itemRef(a.item);
    if (sec && item) return flagged({ t: "restored", item: { section: sec, kind: item.kind, label: item.label }, text: a.text });
  }
  return null;
}

/** The saved anchors, or null when the edits were stored before anchors existed. */
function readAnchors(v) {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const out = {};
  for (const [id, a] of Object.entries(v)) {
    const anchor = readAnchor(a);
    if (anchor) out[id] = anchor;
  }
  return out;
}

/** Sections, items and bullets of `doc` grouped by what they are, to match anchors against. */
function matchMaps(doc) {
  const sections = new Map();
  const items = new Map();
  const bullets = new Map();
  for (const s of doc.sections) {
    pushTo(sections, blockKey(s.kind, s.title), s);
    const itemMap = new Map();
    for (const it of s.items) {
      pushTo(itemMap, blockKey(it.kind, it.label), it);
      const tailored = new Map();
      const base = new Map();
      const restorable = new Map();
      for (const b of it.bullets) {
        pushTo(tailored, b.tailored, b.id);
        if (b.base !== null) pushTo(base, b.base, b.id);
      }
      (it.restorable ?? []).forEach((r, i) => pushTo(restorable, r.text, i));
      bullets.set(it.id, { tailored, base, restorable });
    }
    items.set(s.id, itemMap);
  }
  return { sections, items, bullets };
}

/**
 * Find the block `anchor` names in the regenerated doc. A match that is not
 * unique is no match: a wrong edit is worse than a lost one.
 *
 * @returns {{id: string, present?: boolean} | null}
 */
function resolveAnchor(anchor, maps) {
  if (!anchor || anchor.ambiguous) return null;
  if (anchor.t === "root") return { id: "root" };
  if (anchor.t === "section") {
    const s = oneMatch(maps.sections.get(blockKey(anchor.kind, anchor.title)));
    return s ? { id: s.id } : null;
  }
  const sec = anchor.t === "restored" ? anchor.item.section : anchor.section;
  const ref = anchor.t === "item" ? anchor : anchor.item;
  const s = oneMatch(maps.sections.get(blockKey(sec.kind, sec.title)));
  if (!s) return null;
  const it = oneMatch(maps.items.get(s.id).get(blockKey(ref.kind, ref.label)));
  if (!it) return null;
  if (anchor.t === "item") return { id: it.id };
  const look = maps.bullets.get(it.id);
  if (anchor.t === "bullet") {
    const exact = look.tailored.get(anchor.tailored);
    // Several bullets share this wording: no match, and never settle it with
    // the base lookup, which would pick whichever one happens to own that original.
    if (exact && exact.length > 1) return null;
    if (exact && exact.length === 1) return { id: exact[0] };
    if (anchor.base !== null && anchor.base !== undefined) {
      const byBase = oneMatch(look.base.get(anchor.base));
      if (byBase) return { id: byBase };
    }
    return null;
  }
  const index = oneMatch(look.restorable.get(anchor.text));
  if (index !== null) return { id: restoredId(it.id, index), restored: true };
  // The new CV may now carry this original as a regular bullet. Only its
  // displayed text counts: a bullet whose base matches the original but whose
  // tailored wording differs is not the original wording being present.
  const sole = oneMatch(look.tailored.get(anchor.text));
  return sole ? { id: sole, present: true } : null;
}

/** "Use original" needs the cv.md bullet itself to match, not just the tailored text. */
function resolveBaseAnchor(anchor, maps) {
  if (!anchor || anchor.ambiguous || anchor.t !== "bullet" || typeof anchor.base !== "string") return null;
  const s = oneMatch(maps.sections.get(blockKey(anchor.section.kind, anchor.section.title)));
  if (!s) return null;
  const it = oneMatch(maps.items.get(s.id).get(blockKey(anchor.item.kind, anchor.item.label)));
  if (!it) return null;
  const id = oneMatch(maps.bullets.get(it.id).base.get(anchor.base));
  return id ? { id } : null;
}

function clipText(text, max = 60) {
  const t = String(text ?? "").replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

function describeAnchor(anchor, id) {
  if (!anchor) return `edit on ${id}`;
  if (anchor.t === "section") return `section "${anchor.title}"`;
  if (anchor.t === "item") return `"${anchor.label}" in ${anchor.section.title}`;
  if (anchor.t === "bullet") return `"${clipText(anchor.tailored)}" in ${anchor.item.label} (${anchor.section.title})`;
  const it = anchor.item;
  return `original "${clipText(anchor.text)}" in ${it.label} (${it.section.title})`;
}

function naturalChildren(doc, parentId, restored) {
  if (parentId === "root") return doc.sections.map((s) => s.id);
  const section = doc.sections.find((s) => s.id === parentId);
  if (section) return section.items.map((i) => i.id);
  for (const s of doc.sections) {
    for (const it of s.items) {
      if (it.id !== parentId) continue;
      return [...it.bullets.map((b) => b.id), ...(restored[it.id] ?? []).map((i) => restoredId(it.id, i))];
    }
  }
  return [];
}

/**
 * Match edits saved against an older tailored CV onto `doc`: preset always,
 * hide/show/reorder and added-back originals where their anchors still match
 * uniquely. Whatever cannot be matched is listed in `unmatched`.
 *
 * @param {StudioEdits} edits
 * @param {StudioDoc} doc
 * @returns {{edits: StudioEdits, unmatched: string[]}}
 */
export function carryEdits(edits, doc) {
  const anchors = edits.anchors ?? {};
  const maps = matchMaps(doc);
  const unmatched = [];
  const resolve = (id) => (anchors[id] ? resolveAnchor(anchors[id], maps) : null);
  const carried = { ...emptyEdits(edits.sourceHash), preset: { ...edits.preset } };

  for (const [itemId, list] of Object.entries(edits.restored)) {
    for (const oldIndex of list) {
      const rid = restoredId(itemId, oldIndex);
      const r = resolve(rid);
      if (r?.present) continue;
      const m = r && r.restored ? r.id.match(/r(\d+)$/) : null;
      if (!m) {
        unmatched.push(`restore ${describeAnchor(anchors[rid], rid)}`);
        continue;
      }
      const target = r.id.slice(0, r.id.length - m[0].length);
      const kept = (carried.restored[target] ??= []);
      const index = Number(m[1]);
      if (!kept.includes(index)) kept.push(index);
    }
  }

  // Every hide, show and wording choice that matched a block of the new CV,
  // grouped by the block it lands on. Two saved blocks can resolve to one
  // block; when they disagree on what it should be, neither edit is applied
  // and both are reported rather than one silently replacing the other.
  const landed = new Map();
  const land = (target, source, value, apply, message) => {
    const entry = { source, value, apply, message };
    const list = landed.get(target);
    if (list) list.push(entry);
    else landed.set(target, [entry]);
  };

  for (const id of edits.hidden) {
    const r = resolve(id);
    const message = `hide ${describeAnchor(anchors[id], id)}`;
    if (!r) {
      unmatched.push(message);
      continue;
    }
    land(r.id, id, "hidden", () => { if (!carried.hidden.includes(r.id)) carried.hidden.push(r.id); }, message);
  }
  for (const id of edits.shown) {
    const r = resolve(id);
    const message = `show ${describeAnchor(anchors[id], id)}`;
    if (!r) {
      unmatched.push(message);
      continue;
    }
    land(r.id, id, "shown", () => { if (!carried.shown.includes(r.id)) carried.shown.push(r.id); }, message);
  }

  for (const [id, choice] of Object.entries(edits.use)) {
    const anchor = anchors[id];
    if (choice.kind === "tailored") {
      const r = resolve(id);
      const message = `use the tailored wording for ${describeAnchor(anchor, id)}`;
      if (!r) {
        unmatched.push(message);
        continue;
      }
      land(r.id, id, "use:tailored", () => { carried.use[r.id] = { kind: "tailored" }; }, message);
      continue;
    }
    if (choice.kind === "base") {
      const r = resolveBaseAnchor(anchor, maps);
      const message = `use the original wording for ${describeAnchor(anchor, id)}`;
      if (!r) {
        unmatched.push(message);
        continue;
      }
      land(r.id, id, "use:base", () => { carried.use[r.id] = { kind: "base" }; }, message);
      continue;
    }
    unmatched.push(`custom wording "${clipText(choice.text, Infinity)}" for ${describeAnchor(anchor, id)}`);
  }

  // Visibility (`hidden`/`shown`) and wording (`use:*`) are separate choices on
  // one block: hiding a bullet and choosing its wording can both carry. Only
  // entries from different saved blocks that disagree within the same kind of
  // choice conflict.
  const conflicts = (list) => {
    const within = (visibility) => {
      const entries = list.filter((e) => (visibility ? e.value === "hidden" || e.value === "shown" : e.value.startsWith("use:")));
      return new Set(entries.map((e) => e.source)).size > 1 && new Set(entries.map((e) => e.value)).size > 1;
    };
    return within(true) || within(false);
  };
  for (const list of landed.values()) {
    if (conflicts(list)) {
      for (const e of list) unmatched.push(e.message);
      continue;
    }
    for (const e of list) e.apply();
  }

  for (const [parentId, list] of Object.entries(edits.order)) {
    const parent = resolve(parentId);
    if (!parent) {
      unmatched.push(`reorder ${describeAnchor(anchors[parentId], parentId)}`);
      continue;
    }
    const children = naturalChildren(doc, parent.id, carried.restored);
    const mapped = [];
    for (const id of list) {
      const r = resolve(id);
      if (!r || !children.includes(r.id)) {
        unmatched.push(`move ${describeAnchor(anchors[id], id)}`);
        continue;
      }
      if (!mapped.includes(r.id)) mapped.push(r.id);
    }
    // Check every saved move before deciding whether enough children remain
    // to store an order, so a missing child is still reported for short lists.
    if (children.length < 2) continue;
    for (const child of children) if (!mapped.includes(child)) mapped.push(child);
    if (mapped.length >= 2 && mapped.some((id, k) => id !== children[k])) carried.order[parent.id] = mapped;
  }

  return { edits: carried, unmatched };
}

function normalizeEdits(r, sourceHash, anchors) {
  const strings = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === "string") : []);
  const record = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
  const use = Object.fromEntries(
    Object.entries(record(r.use))
      .filter(([, u]) => u && (u.kind === "base" || u.kind === "tailored" || (u.kind === "custom" && typeof u.text === "string")))
      .map(([k, u]) => [k, u.kind === "custom" ? { kind: "custom", text: u.text, keywords: strings(u.keywords) } : { kind: u.kind }]),
  );
  return {
    v: 1,
    sourceHash,
    preset: {
      length: r.preset?.length === "one-page" ? "one-page" : "full",
      tone: r.preset?.tone === "conservative" ? "conservative" : "tailored",
    },
    use,
    hidden: strings(r.hidden),
    shown: strings(r.shown),
    order: Object.fromEntries(Object.entries(record(r.order)).map(([k, v]) => [k, strings(v)])),
    restored: Object.fromEntries(Object.entries(record(r.restored)).map(([k, v]) => [k, Array.isArray(v) ? v.filter(Number.isInteger) : []])),
    anchors,
  };
}

/**
 * Edits saved against another version of the tailored CV. With the new `doc`
 * they are matched on their anchors and carried over where they still fit;
 * without it they are dropped. Null when `raw` is not a v1 edits object.
 *
 * @param {unknown} raw
 * @param {string} sourceHash
 * @param {StudioDoc} [doc]
 * @returns {{edits: StudioEdits, stale: boolean, unmatched?: string[]} | null}
 */
export function parseEdits(raw, sourceHash, doc) {
  const r = /** @type {any} */ (raw);
  if (!r || r.v !== 1 || typeof r.sourceHash !== "string") return null;
  const anchors = readAnchors(r.anchors);
  const edits = normalizeEdits(r, sourceHash, anchors ?? {});
  if (r.sourceHash === sourceHash) return { edits, stale: false };
  if (!doc || anchors === null) return { edits: emptyEdits(sourceHash), stale: true };
  const { edits: carried, unmatched } = carryEdits(edits, doc);
  return { edits: { ...carried, sourceHash, anchors: {} }, stale: true, unmatched };
}

/**
 * @typedef {{type: "use", id: string, use: BulletUse}
 *   | {type: "toggle", id: string}
 *   | {type: "move", parent: string, id: string, by: -1|1, siblings: string[]}
 *   | {type: "restore", item: string, index: number}
 *   | {type: "unrestore", item: string, index: number}
 *   | {type: "preset", preset: Partial<Preset>}
 *   | {type: "reset"}
 *   | {type: "replace", edits: StudioEdits}} StudioAction
 */

/** @param {BulletUse} a @param {BulletUse} b */
function sameBulletUse(a, b) {
  if (a.kind !== b.kind) return false;
  if (a.kind !== "custom") return true;
  if (a.text !== b.text) return false;
  const left = a.keywords;
  const right = b.keywords;
  return left.length === right.length && left.every((word, i) => word === right[i]);
}

/**
 * @param {StudioEdits} edits
 * @param {StudioAction} action
 * @param {StudioDoc} doc
 * @returns {StudioEdits}
 */
export function studioReducer(edits, action, doc) {
  switch (action.type) {
    case "use": {
      const chosen = edits.use[action.id];
      if (chosen && sameBulletUse(chosen, action.use)) return edits;
      return { ...edits, use: { ...edits.use, [action.id]: action.use } };
    }
    case "toggle": {
      const isHidden = hiddenSet(doc, edits).has(action.id);
      const presetHides = presetHidden(doc, edits.preset).has(action.id);
      const without = (list) => list.filter((x) => x !== action.id);
      if (isHidden) return { ...edits, hidden: without(edits.hidden), shown: presetHides ? [...without(edits.shown), action.id] : without(edits.shown) };
      return { ...edits, hidden: presetHides ? edits.hidden : [...without(edits.hidden), action.id], shown: without(edits.shown) };
    }
    case "move": {
      // Drop ids that are no longer siblings (an added-back bullet that was
      // removed again), or a click would swap with something not on screen.
      const order = (edits.order[action.parent] ?? action.siblings).filter((id) => action.siblings.includes(id));
      for (const id of action.siblings) if (!order.includes(id)) order.push(id);
      const from = order.indexOf(action.id);
      const to = from + action.by;
      if (from < 0 || to < 0 || to >= order.length) return edits;
      [order[from], order[to]] = [order[to], order[from]];
      return { ...edits, order: { ...edits.order, [action.parent]: order } };
    }
    case "restore": {
      const list = edits.restored[action.item] ?? [];
      return list.includes(action.index) ? edits : { ...edits, restored: { ...edits.restored, [action.item]: [...list, action.index] } };
    }
    case "unrestore": {
      const id = restoredId(action.item, action.index);
      const order = edits.order[action.item];
      return {
        ...edits,
        restored: { ...edits.restored, [action.item]: (edits.restored[action.item] ?? []).filter((i) => i !== action.index) },
        order: order?.includes(id) ? { ...edits.order, [action.item]: order.filter((x) => x !== id) } : edits.order,
      };
    }
    case "preset": {
      const preset = { ...edits.preset, ...action.preset };
      if (preset.length === edits.preset.length && preset.tone === edits.preset.tone) return edits;
      return { ...edits, preset };
    }
    case "reset":
      return isUntouched(edits) ? edits : emptyEdits(edits.sourceHash);
    case "replace":
      return action.edits;
  }
}

/**
 * The ids a length preset hides. Derived on every read instead of written into
 * `hidden`, so switching back to full length restores exactly what the preset
 * took away and nothing the user hid by hand.
 *
 * @param {StudioDoc} doc
 * @param {Preset} preset
 */
export function presetHidden(doc, preset) {
  const out = new Set();
  if (preset.length !== "one-page") return out;
  for (const s of doc.sections) {
    if (s.kind === "experience") {
      s.items.forEach((item, k) => {
        const keep = k === 0 ? ONE_PAGE.firstEntryBullets : ONE_PAGE.otherEntryBullets;
        item.bullets.slice(keep).forEach((b) => out.add(b.id));
      });
    }
    if (s.kind === "projects") s.items.slice(ONE_PAGE.projects).forEach((i) => out.add(i.id));
  }
  return out;
}

/** @param {StudioDoc} doc @param {StudioEdits} edits */
export function hiddenSet(doc, edits) {
  const out = presetHidden(doc, edits.preset);
  for (const id of edits.shown) out.delete(id);
  for (const id of edits.hidden) out.add(id);
  return out;
}

/**
 * Which wording a bullet shows. An explicit choice wins. Without one, the
 * conservative tone keeps the original wherever the tailor rewrote heavily.
 *
 * @param {StudioBullet} b
 * @param {StudioEdits} edits
 * @returns {{source: "tailored"|"base"|"custom", text: string, keywords: string[]}}
 */
export function bulletShown(b, edits) {
  const use = edits.use[b.id];
  if (use?.kind === "custom") return { source: "custom", text: use.text, keywords: use.keywords };
  const wantBase = use ? use.kind === "base" : edits.preset.tone === "conservative" && b.change === "edited" && b.similarity < HEAVY_EDIT;
  if (wantBase && b.base !== null) return { source: "base", text: b.base, keywords: b.keywords.base };
  return { source: "tailored", text: b.tailored, keywords: b.keywords.tailored };
}

/**
 * Everything the preview and the coverage meter need, from one walk.
 *
 * @param {StudioDoc} doc
 * @param {StudioEdits} edits
 * @returns {{view: import("./html-blocks.mjs").BlockView, added: Record<string, import("./html-blocks.mjs").AddedBullet[]>,
 *            coverage: {present: string[], missing: string[], pct: number|null}}}
 */
export function resolveStudio(doc, edits) {
  const hidden = hiddenSet(doc, edits);
  const text = {};
  const added = {};
  const found = new Set(doc.fixedKeywords);
  for (const s of doc.sections) {
    const visibleItems = s.items.filter((i) => !hidden.has(i.id));
    if (!hidden.has(s.id)) {
      for (const item of visibleItems) {
        item.ownKeywords.forEach((k) => found.add(k));
        for (const b of item.bullets) {
          const shown = bulletShown(b, edits);
          if (shown.source !== "tailored") text[b.id] = shown.text;
          if (!hidden.has(b.id)) shown.keywords.forEach((k) => found.add(k));
        }
        const restored = (edits.restored[item.id] ?? []).filter((i) => item.restorable[i]);
        if (restored.length) {
          added[item.id] = restored.map((i) => ({ id: restoredId(item.id, i), text: item.restorable[i].text }));
          restored.forEach((i) => item.restorable[i].keywords.forEach((k) => found.add(k)));
        }
      }
    }
  }
  const present = doc.keywords.filter((k) => found.has(k));
  const missing = doc.keywords.filter((k) => !found.has(k));
  return {
    view: { hidden, order: edits.order, text },
    added,
    coverage: { present, missing, pct: doc.keywords.length ? Math.round((present.length / doc.keywords.length) * 100) : null },
  };
}

/**
 * Word-level diff for the inline before and after view.
 *
 * @param {string} before
 * @param {string} after
 * @returns {{op: "same"|"del"|"ins", text: string}[]}
 */
export function wordDiff(before, after) {
  const tokens = (t) => t.match(/\s+|[,;:](?=\s|$)|[^\s,;:]+|[,;:]/g) ?? [];
  const a = tokens(before);
  const b = tokens(after);
  const dp = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out = [];
  const push = (op, text) => {
    const last = out[out.length - 1];
    if (last?.op === op) last.text += text;
    else out.push({ op, text });
  };
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      push("same", a[i]);
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) push("del", a[i++]);
    else push("ins", b[j++]);
  }
  while (i < a.length) push("del", a[i++]);
  while (j < b.length) push("ins", b[j++]);
  return readableRuns(out);
}

const SHORT_SAME = 2;

/**
 * A raw word diff of a rewrite interleaves small matches ("the", ",") between
 * changes and reads as noise. Short unchanged stretches between two changes
 * are folded into the change, and each change prints as all removed words,
 * then all inserted words.
 *
 * @param {{op: "same"|"del"|"ins", text: string}[]} parts
 */
function readableRuns(parts) {
  const isShort = (t) => t.trim().split(/\s+/).filter(Boolean).length <= SHORT_SAME;
  const out = [];
  let del = "";
  let ins = "";
  const flush = () => {
    if (del) out.push({ op: "del", text: del });
    // A removed word and the words that replace it are printed as two runs.
    // Without a space at that boundary the runs glue: "thewrites", "read.messy".
    if (del && ins && /\S$/.test(del) && /^\S/.test(ins)) out.push({ op: "same", text: " " });
    if (ins) out.push({ op: "ins", text: ins });
    del = "";
    ins = "";
  };
  parts.forEach((p, k) => {
    if (p.op === "del") del += p.text;
    else if (p.op === "ins") ins += p.text;
    else if (
      (del || ins) &&
      k < parts.length - 1 &&
      isShort(p.text) &&
      ((parts[k - 1]?.op === "del" && parts[k + 1]?.op === "ins") ||
        (parts[k - 1]?.op === "ins" && parts[k + 1]?.op === "del"))
    ) {
      del += p.text;
      ins += p.text;
    } else {
      flush();
      out.push(p);
    }
  });
  flush();
  return out;
}

/** How many earlier edit states Undo can step back through. */
export const UNDO_LIMIT = 30;

/**
 * The undo history after recording `state`: oldest first, so Undo pops the
 * most recent. Past the limit the oldest state is dropped.
 *
 * @param {StudioEdits[]} history
 * @param {StudioEdits} state - The edits from before the change being recorded.
 * @param {number} [limit]
 * @returns {StudioEdits[]}
 */
export function pushUndo(history, state, limit = UNDO_LIMIT) {
  return [...history, state].slice(-limit);
}

/**
 * Cmd+Z or Ctrl+Z steps back. Shift stays out so Cmd+Shift+Z and Ctrl+Shift+Z
 * remain redo. Caps Lock reports Z with shift off, so the letter is folded.
 *
 * @param {{ key?: string, shiftKey?: boolean, metaKey?: boolean, ctrlKey?: boolean }} event
 * @returns {boolean}
 */
export function isStudioUndoKey(event) {
  const key = typeof event?.key === "string" ? event.key.toLowerCase() : "";
  return key === "z" && event.shiftKey !== true && Boolean(event.metaKey || event.ctrlKey);
}

/**
 * Record one edit against the edits on screen now.
 *
 * A wording save can call this after an await. The edits argument has to be
 * the current ones, not the snapshot from when that request started, or Undo
 * drops a hide that happened in between.
 *
 * @param {StudioEdits} current
 * @param {StudioAction} action
 * @param {StudioDoc} doc
 * @param {StudioEdits[]} history
 */
export function applyRecordedEdit(current, action, doc, history) {
  const next = studioReducer(current, action, doc);
  if (next === current) return { edits: current, history, recorded: false };
  return { edits: next, history: pushUndo(history, current), recorded: true };
}
