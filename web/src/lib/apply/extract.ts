import type { Page, Frame } from "playwright-core";

export type ApplyField = {
  id: string; // our stable handle, also set as data-co-field on the live element
  type: "text" | "email" | "tel" | "url" | "number" | "date" | "textarea" | "select" | "checkbox" | "radio" | "file" | "password";
  label: string;
  required: boolean;
  options?: string[];
  maxLength?: number;
  value?: string;
  combobox?: boolean; // react-select-style widget → fill via click+type+Enter, not selectOption
  nativeId?: string; // the live element's id/name — used to match ATS API schemas (Greenhouse)
  nativeName?: string;
};

export type ExtractedForm = {
  title: string;
  url: string;
  fields: ApplyField[];
  asked?: Asked[]; // the questions of this read and the ones before it, with their ids
};

/** A question on the page. `name` is its control's name, `own` that or its id,
 *  and `tag` the field id the control still has from an earlier read. `linked`
 *  says that the label is the control's own. `around` is text that has to be the
 *  same as well once the page drew the control again. */
export type Question = { type: string; label: string; linked: boolean; around?: string; name: string; own: string; tag: string };
/** `lost`: it could be either of two controls, so its answer goes in neither. */
export type Asked = Question & { id: string; turn: string; lost?: boolean };

/** Give each question of a read its id. An id belongs to a question, not to a
 *  place on the page: a question in `known`, from earlier reads, keeps its id,
 *  and any other gets one that was never given out. The answer to a question that
 *  is not found again is reported as not filled. */
export function askedAs(questions: Question[], known: Asked[], prefix: string): { ids: string[]; asked: Asked[] } {
  // The first number of a counter ("0/500") moves while the question stays the same.
  // "12/01/2027" is no counter.
  const still = (text = "") => text.replace(/(?<![\d/])\d+ ?(\/ ?\d+)(?!\d| ?\/)/g, "$1").trim();
  const now = questions.map((q) => ({ ...q, label: still(q.label), around: still(q.around) }));
  const turns = now.map((q, i) => {
    const same = now.flatMap((other, at) => (other.type === q.type && other.label === q.label && other.around === q.around ? [at] : []));
    return `${same.indexOf(i) + 1} of ${same.length}`;
  });
  const names = new Set(now.map((q) => q.name));
  const left = new Set(known.filter((k) => !k.lost));
  const lost = new Set<Asked>();
  const ids: string[] = [];
  const match = (same: (was: Asked, q: Question, turn: string) => boolean) =>
    now.forEach((q, i) => {
      const was = ids[i] ? undefined : [...left].find((k) => (k.type === q.type || k.id === q.tag) && same(k, q, turns[i]));
      if (was) left.delete(was);
      if (was) ids[i] = was.id;
    });
  const sameControl = (was: Asked, q: Question) => !!q.own && was.own === q.own;
  const grew = (a: string, b: string) => !!a && !!b && (a.startsWith(b) || b.startsWith(a));
  // An error message joins the label, and an upload can show its file there.
  const goesOn = (was: Asked, q: Question) => was.own === q.own && (q.type === "file" || was.label === q.label || grew(was.label, q.label));
  const words = (q: Question) => `${q.label} ${q.around}`.trim();
  const sameWords = (was: Asked, q: Question) => was.label === q.label && was.around === q.around;
  // Its control is still there and says something else, while a new one has the old
  // words (the page may have copied it, tag and all, and renamed either). It could
  // be either, so it is neither from now on. Not when the control only moved on to
  // another question we know.
  for (const was of left) {
    const its = now.find((q) => q.tag === was.id);
    if (!its || goesOn(was, its) || known.some((k) => sameWords(k, its) && !now.some((q) => q.tag === k.id && goesOn(k, q)))) continue;
    if (now.some((q) => (q.tag === was.id && goesOn(was, q)) || ((!q.tag || q.tag === was.id) && sameWords(was, q)))) lost.add(was);
  }
  lost.forEach((was) => left.delete(was));
  // The control still has its tag, so its label may have gained words. For one the
  // page drew again, or that was renamed, more words can be another question.
  match((was, q) => q.tag === was.id && goesOn(was, q));
  match((was, q) => sameControl(was, q) && sameWords(was, q));
  // Its own control says more or less now, and a new control has the old words:
  // it could be either, so it is neither.
  const isNew = (q: Question) => !q.own || !known.some((k) => k.own === q.own);
  for (const was of [...left]) {
    const same = now.filter((q) => q.type === was.type);
    if (same.some((q) => sameControl(was, q) && (q.type === "file" || grew(words(was), words(q)))) && same.some((q) => sameWords(was, q) && isNew(q))) lost.add(was);
  }
  lost.forEach((was) => left.delete(was));
  // Names can be numbered by place, so one that moved to another question says
  // nothing. One that is gone took its question with it.
  match((was, q, turn) => sameWords(was, q) && was.turn === turn && (!was.name || !q.name || was.name === q.name || names.has(was.name)));
  // Last, once no other control has the words: only a number in its label changed,
  // or an error message became its label.
  const numberless = <Q extends Question>(q: Q): Q => ({ ...q, label: q.label.replace(/\d+/g, "") });
  match((was, q) => q.tag === was.id && was.own === q.own && (was.linked !== q.linked || goesOn(numberless(was), numberless(q))));
  const asked: Asked[] = known.map((was) => (lost.has(was) ? { ...was, lost: true } : was));
  now.forEach((q, i) => {
    if (!ids[i]) asked.push({ ...q, turn: turns[i], id: (ids[i] = `${prefix}${asked.length}`) });
  });
  return { ids, asked };
}

// Extract the application form's STRUCTURE (not pixels) and TAG each control with
// a stable `data-co-field` id on the LIVE page (which the session keeps open), so
// the later fill phase can locate each field deterministically. Generic DOM/a11y
// introspection — clean ATS (Ashby/Lever/Greenhouse) work well; Workday best-effort.
//
// `known` holds the questions of earlier reads (askedAs). `tag: false` only
// looks, and leaves the page alone.
export async function extractForm(ctx: Page | Frame, { tag = true, known = [] }: { tag?: boolean; known?: Asked[] } = {}): Promise<ExtractedForm> {
  const data = await ctx.evaluate((tagging) => {
    const normalize = (s: string | null | undefined) => (s || "").replace(/\s+/g, " ").trim();
    // The shown label stays short. A trailing star is read on the full text,
    // before this cut, so a star past 160 characters is not lost and a star
    // that merely lands on the cut is not treated as the required mark.
    const clean = (s: string | null | undefined) => normalize(s).slice(0, 160);
    const isUuid = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s.trim());
    // generic placeholders that masquerade as labels (Ashby/react-select)
    const isGenericPh = (s: string) => /^(start typing|select\b|choose|search\b|type\b|--|please select|e\.?g\.?)/i.test(s.trim());
    // a usable label: not empty, not a UUID, not a generic placeholder
    const ok = (s: string | null | undefined) => {
      const t = (s || "").trim();
      return t && !isUuid(t) && !isGenericPh(t) ? t : "";
    };
    // Pure label text: a wrapping <label>Gender<select>…</select></label> would
    // otherwise swallow all option text (Lever). Strip controls/options first.
    const pure = (node: Element | null): string => {
      if (!node) return "";
      const c = node.cloneNode(true) as Element;
      c.querySelectorAll?.("input, select, textarea, option, button, [role=option], [class*='menu' i]").forEach((n) => n.remove());
      return normalize(c.textContent);
    };
    // A heading that also wraps the radios keeps its own text. Drop each option
    // label, including a sibling label[for], so a star after the question stays
    // at the end.
    const textWithoutRadios = (node: Element): string => {
      const copy = node.cloneNode(true) as Element;
      copy.querySelectorAll("input[type=radio]").forEach((radio) => {
        const id = (radio as HTMLInputElement).id;
        const wrapped = radio.closest("label");
        if (wrapped && wrapped !== copy && copy.contains(wrapped)) wrapped.remove();
        else radio.remove();
        if (!id) return;
        copy.querySelectorAll("label").forEach((label) => {
          if (label !== copy && label.getAttribute("for") === id) label.remove();
        });
      });
      return normalize(copy.textContent);
    };

    // The field WRAPPER (Ashby `ashby-application-form-field-entry`, Greenhouse
    // `select__container`/`field`, generic `form-group`/`fieldset`) — deliberately
    // NOT a bare `div` (that matches the immediate parent and misses the real label
    // which lives one wrapper up).
    function fieldGroup(el: Element): Element | null {
      return el.closest(
        '[class*="field-entry" i], [class*="fieldEntry" i], [class*="form-group" i], [class*="question" i], [class*="field__" i], [class*="__field" i], fieldset, [class*="field" i]',
      );
    }

    // Same skips as the extract loop. A hidden honeypot or an autofill helper
    // is not a second question, so it must not knock out the wrapper title.
    function isEligibleControl(node: Element): boolean {
      const tag = node.tagName.toLowerCase();
      const type = ((node as HTMLInputElement).type || "").toLowerCase();
      if (tag === "input" && ["hidden", "submit", "button", "image", "reset"].includes(type)) return false;
      // A visibility:hidden panel keeps its layout box, so offsetParent alone
      // would keep its controls. visibility is inherited, so the control's own
      // computed style says whether any ancestor hid it.
      if ((node as HTMLElement).offsetParent === null || getComputedStyle(node).visibility === "hidden") {
        // Styled radios/checkboxes often hide their own <input> and show a
        // label instead, so a hidden one still counts while its label or
        // wrapper renders. A control inside a hidden container (a Recruitee
        // "Apply" tab panel) does not: keeping it would pass a few hidden
        // radios off as the form and skip opening the real one.
        // Its labels count wherever they sit (a wrapping label or a
        // label[for] outside a hidden wrapper). A box alone is not proof:
        // a visibility:hidden panel keeps its boxes.
        if (type !== "radio" && type !== "checkbox") return false;
        const rendered = (proxy: Element | null) =>
          !!proxy && proxy.getClientRects().length > 0 && getComputedStyle(proxy).visibility !== "hidden";
        const labels = Array.from((node as HTMLInputElement).labels ?? []);
        if (!labels.some(rendered) && !rendered(node.parentElement)) return false;
      }
      if (node.closest('[class*="autofill" i]')) return false;
      return true;
    }

    // A shared box whose class contains "field" is not one question. Another
    // control in that box means its first label belongs to someone else.
    function hasOtherControl(container: Element, el: Element): boolean {
      const ownName = (el as HTMLInputElement).name;
      for (const node of Array.from(container.querySelectorAll("input, textarea, select"))) {
        if (node === el || !isEligibleControl(node)) continue;
        const type = ((node as HTMLInputElement).type || "").toLowerCase();
        if (type === "radio" && ownName && (node as HTMLInputElement).name === ownName) continue;
        const dummy = node.closest('[class*="select__"], .select-shell') && node.getAttribute("role") !== "combobox";
        if (dummy && el.getAttribute("role") === "combobox") continue;
        return true;
      }
      return false;
    }

    // A display:none honeypot has no box. display:contents also has no box,
    // but its text stays on screen, so walk up until an ancestor has one.
    function isVisibleNode(node: Element): boolean {
      // A visibility:hidden label keeps its layout box, so the walk below would
      // accept it. Computed visibility already includes a hidden ancestor.
      if (getComputedStyle(node).visibility === "hidden") return false;
      let current: HTMLElement | null = node as HTMLElement;
      while (current && current !== document.body) {
        if (current.offsetParent !== null) return true;
        if (getComputedStyle(current).display !== "contents") return false;
        current = current.parentElement;
      }
      return current === document.body;
    }

    function labelFor(el: Element): string {
      const aria = el.getAttribute("aria-label");
      if (ok(aria)) return aria!;
      const labelledby = el.getAttribute("aria-labelledby");
      if (labelledby) {
        const t = labelledby.split(/\s+/).map((id) => document.getElementById(id)?.textContent || "").join(" ");
        if (ok(t)) return t;
      }
      const id = (el as HTMLElement).id;
      if (id) {
        const l = document.querySelector(`label[for="${CSS.escape(id)}"]`);
        if (l && ok(pure(l))) return pure(l);
      }
      const parentLabel = el.closest("label");
      if (parentLabel && ok(pure(parentLabel))) return pure(parentLabel);
      // the question title inside the field wrapper (handles Ashby's
      // `ashby-application-form-question-title`, Greenhouse `select__label`, etc.)
      const grp = fieldGroup(el);
      if (grp && !hasOtherControl(grp, el)) {
        const lab = Array.from(grp.querySelectorAll(
          'label, legend, [class*="question-title" i], [class*="heading" i], [class*="label" i], [class*="title" i]',
        )).find((node) => isVisibleNode(node));
        if (lab && ok(pure(lab))) return pure(lab);
      }
      let c: Element | null = el.parentElement;
      for (let i = 0; i < 4 && c; i++, c = c.parentElement) {
        if (hasOtherControl(c, el)) break;
        const lab = Array.from(c.querySelectorAll('label, legend, [class*="label" i], [class*="title" i], h3, h4, h5'))
          .find((node) => isVisibleNode(node));
        if (lab && ok(pure(lab))) return pure(lab);
      }
      const ph = (el as HTMLInputElement).placeholder;
      if (ok(ph)) return ph;
      const name = (el as HTMLInputElement).name;
      return ok(name); // never a UUID/placeholder; "" → caller shows "Untitled"
    }

    // The QUESTION of a radio group — NOT the first option's label. Look for a
    // radiogroup/fieldset aria-label/legend, else the first label/heading in the
    // group's container that isn't one of the options.
    function groupLabel(firstRadio: Element, options: string[]): string {
      const rg = firstRadio.closest("[role=radiogroup], fieldset");
      if (rg) {
        const al = rg.getAttribute("aria-label");
        if (al) return al;
        const lb = rg.getAttribute("aria-labelledby");
        if (lb) {
          const t = lb.split(/\s+/).map((id) => document.getElementById(id)?.textContent || "").join(" ");
          if (t.trim()) return t;
        }
        const legend = rg.querySelector("legend");
        if (legend?.textContent?.trim()) return legend.textContent;
      }
      const optSet = new Set(options.map((o) => o.toLowerCase()));
      const container = fieldGroup(firstRadio) || firstRadio.parentElement?.parentElement || firstRadio.parentElement;
      if (container && !hasOtherControl(container, firstRadio)) {
        const cands = container.querySelectorAll(
          'label, legend, h1, h2, h3, h4, h5, h6, [class*="question-title" i], [class*="heading" i], [class*="label" i], [class*="title" i], [class*="question" i]',
        );
        for (const c of Array.from(cands)) {
          if (!isVisibleNode(c)) continue;
          const t = c.querySelectorAll("input[type=radio]").length > 1 ? textWithoutRadios(c) : pure(c);
          // Keep a long title. clean() shortens what is shown, and the trailing
          // star is read from this full text. Options are matched on their full
          // text too. The 160-character cut would hide a real question that only
          // shares that prefix with an option, and it would let a long option
          // through as the question.
          if (t && t.length > 2 && !optSet.has(t.toLowerCase()) && !isUuid(t) && !isGenericPh(t)) return t;
        }
      }
      return "";
    }

    // Collected here: the tags are written once each question has its id.
    const tags: Array<{ el: Element; fid: string; option?: string; consent?: boolean }> = [];

    // Radios and checkboxes group by name within one form only, so a
    // newsletter form's "consent" box is not an option of the application's.
    const sameForm = (a: Element, b: Element) => (a as HTMLInputElement).form === (b as HTMLInputElement).form;
    const fields: Array<Record<string, unknown>> = [];
    const seenRadio = new Set<Element>();
    const seenCheckbox = new Set<Element>();
    const els = Array.from(document.querySelectorAll("input, textarea, select"));
    let n = 0;

    for (const el of els) {
      const tag = el.tagName.toLowerCase();
      const itype = ((el as HTMLInputElement).type || "").toLowerCase();
      if (!isEligibleControl(el)) continue;

      // react-select widgets render an extra internal/autosize <input> next to the
      // real role=combobox input. Keep ONLY the combobox; drop the dummy (it's the
      // "Untitled field" noise). The combobox carries the question's aria label.
      const inReactSelect = (el as Element).closest('[class*="select__"], .select-shell');
      const isCombobox = el.getAttribute("role") === "combobox";
      if (inReactSelect && tag === "input" && !isCombobox) continue;

      const domRequired = (el as HTMLInputElement).required || el.getAttribute("aria-required") === "true";
      // A trailing star is the board's required mark. A star inside the sentence is not.
      // The argument is the full label, before clean() cuts it to 160 characters.
      const requiredFor = (label: string) => domRequired || /\*\s*$/.test(normalize(label));
      const nativeId = (el as HTMLElement).id || undefined;
      const nativeName = (el as HTMLInputElement).name || undefined;
      const fid = `co${n++}`;

      if (isCombobox) {
        tags.push({ el, fid });
        const labelRaw = labelFor(el);
        const label = clean(labelRaw);
        fields.push({ id: fid, type: "select", combobox: true, label, required: requiredFor(labelRaw), options: [], nativeId, nativeName });
        continue;
      }

      if (itype === "radio") {
        const name = (el as HTMLInputElement).name;
        if (seenRadio.has(el)) {
          n--;
          continue;
        }
        const allRadios = Array.from(document.querySelectorAll(`input[type=radio][name="${CSS.escape(name)}"]`)).filter((r) => sameForm(r, el));
        if (name) allRadios.forEach((r) => seenRadio.add(r));
        const allLabels = allRadios.map((r) => normalize(labelFor(r)));
        // Only the options the person can see: a hidden choice gets no handle.
        const group = allRadios.filter(isEligibleControl);
        const fullLabels = group.map((r) => allLabels[allRadios.indexOf(r)]);
        // The same text on every radio is the question or the input name, not a
        // choice. Use each input's value so Yes and No stay distinct. Judged on
        // the visible radios when there are several, so a hidden one with its
        // own text does not hide a shared label; on the whole group otherwise.
        const judged = fullLabels.length > 1 ? fullLabels : allLabels;
        const shared = judged.length > 1 && judged.every((text) => text && text === judged[0]);
        const options = group.map((r, i) => {
          const value = clean((r as HTMLInputElement).value);
          const full = fullLabels[i];
          const text = clean(full);
          const rawName = (r as HTMLInputElement).name || "";
          if (!full || full === rawName || (shared && value)) return value || text;
          return text || value;
        }).filter(Boolean);
        // Match the question against the full choice text. clean() is only what
        // we show. When every radio repeats one label, match the values instead,
        // so that repeated label can still be the question.
        const matchTexts = shared
          ? options
          : fullLabels.map((full, i) => full || normalize((group[i] as HTMLInputElement).value)).filter(Boolean);
        group.forEach((r, i) => tags.push({ el: r, fid, option: options[i] ?? String(i) }));
        const radioRaw = groupLabel(el, matchTexts);
        const radioLabel = clean(radioRaw) || name;
        fields.push({ id: fid, type: "radio", label: radioLabel, required: requiredFor(clean(radioRaw) ? radioRaw : (name || "")), options });
        continue;
      }

      if (itype === "checkbox") {
        const boxName = (el as HTMLInputElement).name;
        // Whether this is a group is decided on every same-name box, so a group
        // with one option hidden keeps its question.
        const allBoxes = boxName
          ? Array.from(document.querySelectorAll(`input[type=checkbox][name="${CSS.escape(boxName)}"]`)).filter((box) => sameForm(box, el))
          : [el];
        if (allBoxes.length > 1) {
          if (seenCheckbox.has(el)) {
            n--;
            continue;
          }
          allBoxes.forEach((box) => seenCheckbox.add(box));
          const allLabels = allBoxes.map((box) => normalize(labelFor(box)));
          // Only the options the person can see: a hidden choice gets no handle.
          const boxes = allBoxes.filter(isEligibleControl);
          const fullLabels = boxes.map((box) => allLabels[allBoxes.indexOf(box)]);
          // The same text on every box is the question or the input name, not a
          // choice. Use each input's value so health and dental stay distinct.
          // Judged on the visible boxes when there are several, so a hidden one
          // with its own text does not hide a shared label; on the whole group
          // otherwise.
          const judged = fullLabels.length > 1 ? fullLabels : allLabels;
          const shared = judged.length > 1 && judged.every((text) => text && text === judged[0]);
          const optionText = (box: Element, i: number) => {
            const value = clean((box as HTMLInputElement).value);
            const full = fullLabels[i] || "";
            const text = clean(full);
            const rawName = (box as HTMLInputElement).name || "";
            if (!full || full === rawName || (shared && value)) return value || text;
            return text || value;
          };
          const options = boxes.map((box, i) => optionText(box, i)).filter(Boolean);
          // Same words the fill step treats as consent. Kept here because this
          // callback runs in the page and cannot import the Node helper.
          const consentLabel = (text: string) => /\b(i (have )?read|i agree|i consent|i accept|consent to|privacy notice|terms|gdpr|data protection)\b/i.test(text);
          boxes.forEach((box, i) => {
            const shown = optionText(box, i) || String(i);
            // A shared consent sentence is stored as the control value above.
            // Mark the box from the original words so fill leaves it alone.
            tags.push({ el: box, fid, option: shown, consent: consentLabel(fullLabels[i] || "") || consentLabel(shown) });
          });
          const matchTexts = shared
            ? options
            : fullLabels.map((full, i) => full || normalize((boxes[i] as HTMLInputElement).value)).filter(Boolean);
          const boxRaw = groupLabel(el, matchTexts.length ? matchTexts : options);
          const boxLabel = clean(boxRaw) || boxName;
          fields.push({ id: fid, type: "checkbox", label: boxLabel, required: requiredFor(clean(boxRaw) ? boxRaw : (boxName || "")), options });
          continue;
        }
      }

      tags.push({ el, fid });

      if (tag === "select") {
        const options = Array.from((el as HTMLSelectElement).options).map((o) => clean(o.textContent)).filter((o) => o && !/^(select|choose|--)/i.test(o));
        const selectRaw = labelFor(el);
        const selectLabel = clean(selectRaw);
        fields.push({ id: fid, type: "select", label: selectLabel, required: requiredFor(selectRaw), options, nativeId, nativeName });
        continue;
      }
      const type = tag === "textarea" ? "textarea" : ["email", "tel", "url", "number", "date", "checkbox", "file", "password"].includes(itype) ? itype : "text";
      const ml = (el as HTMLInputElement).maxLength;
      const labelRaw = labelFor(el);
      const label = clean(labelRaw);
      fields.push({
        id: fid,
        type,
        label,
        required: requiredFor(labelRaw),
        maxLength: ml && ml > 0 ? ml : undefined,
        value: (el as HTMLInputElement).value || undefined,
        nativeId,
        nativeName,
      });
    }
    // Written below, once each question has its id.
    if (tagging) {
      for (const stale of Array.from(document.querySelectorAll("[data-co-read]"))) stale.removeAttribute("data-co-read");
      tags.forEach(({ el }, i) => el.setAttribute("data-co-read", String(i)));
    }
    const questions = fields.map((f) => {
      // A radio without a name attribute has no group, so no control either.
      const el = tags.find((t) => t.fid === f.id)?.el as HTMLInputElement | undefined;
      const linked = !!el && (!!el.labels?.length || el.hasAttribute("aria-label") || el.hasAttribute("aria-labelledby"));
      return { type: String(f.type), label: String(f.label), linked, name: el?.name || "", own: el?.name || el?.id || "", tag: el?.getAttribute("data-co-field") || "" };
    });
    return { title: document.title, fields, questions, tags: tags.map(({ fid, option, consent }) => ({ fid, option, consent })) };
  }, tag);

  const { ids, asked } = askedAs(data.questions ?? [], known, "co");
  const idOf = new Map(ids.map((id, i) => [data.fields[i].id as string, id]));
  const fields = (data.fields as ApplyField[]).map((f) => ({ ...f, id: idOf.get(f.id) ?? f.id }));
  if (tag && data.tags) {
    await ctx.evaluate((tags) => {
      // Tags from an earlier pass would point at controls this pass no longer
      // offers, or at one that asks another question now.
      for (const stale of Array.from(document.querySelectorAll("[data-co-field], [data-co-option], [data-co-consent]"))) {
        stale.removeAttribute("data-co-field");
        stale.removeAttribute("data-co-option");
        stale.removeAttribute("data-co-consent");
      }
      tags.forEach(({ id, option, consent }, i) => {
        const el = document.querySelector(`[data-co-read="${i}"]`);
        el?.setAttribute("data-co-field", id);
        if (option !== undefined) el?.setAttribute("data-co-option", option);
        if (consent) el?.setAttribute("data-co-consent", "1");
      });
    }, data.tags.map(({ fid, option, consent }) => ({ id: idOf.get(fid) ?? fid, option, consent })));
  }
  return { title: data.title, url: ctx.url(), fields, asked };
}
