import { asciiFold } from "./core/ascii-fold.mjs";

/**
 * Derive the key used to find a company's tailored CV in output/, where the pdf
 * mode names files `cv-{candidate}-{company}-{date}.pdf`.
 *
 * Returns null when the company yields no key. Callers must treat that as "this
 * company cannot be identified" and find nothing, never as "match anything": the
 * slug is built from ASCII alphanumerics only (accents folded), so a company that contributes
 * none of them collapses to the empty string, and an empty needle is contained
 * in every filename. The result is attached to a real application, so the only
 * safe answer is no answer.
 *
 * Token-extract instead of replace-then-trim: same slug, and no `-+$`-style
 * pattern that backtracks polynomially on adversarial input (CodeQL).
 *
 * @param {string | undefined | null} company
 * `keys` lists every slug a file could carry for this company: the `slug` that
 * lib/output-names.mjs writes, the same spelling the web pdf run takes from the
 * report file name (both fold through asciiFold, so "Ørsted" is "orsted" in
 * either layout), and, for an accented name, the `legacy` slug that drops the
 * accented letters ("zo-caf"), which covers written without --report and older
 * CVs still carry. Resolvers match them through matchesCompanyKeys()
 * (cv-match.mjs), which applies every key after the first to non-standard names
 * only.
 *
 * @returns {{ slug: string, first: string, legacy: string, keys: string[] } | null}
 */

export function companySlug(company) {
  const c = (company ?? "").trim();
  if (!c) return null;
  // Fold through the web mirror of lib/ascii-fold.mjs, which is what kebab() in
  // lib/output-names.mjs uses to name the standard files (#6667): accents fold
  // ("Zoë Café" -> "zoe-cafe") and so do the letters NFKD leaves whole
  // (ø, ß, ł ...). One fold, so the key and the filename cannot disagree.
  const slug = asciiFold(c).replace(/ /g, "-");
  if (!slug) return null;
  // The web pdf run names output/cv-{candidate}-{report}-{company}-{date}.pdf
  // with the company segment of the report file name, which folds through the
  // same asciiFold, so it lands on `slug` and needs no key of its own.
  const legacy = (c.toLowerCase().match(/[a-z0-9]+/g) ?? []).join("-");
  // A key after the first that is a kind word ("CVé" -> "cv", "Cøver" -> "cover")
  // would match every cv-*.pdf / *-cover.pdf, whatever the company, so it is
  // dropped: only the standard layout's own spelling may be that short.
  const isKindWord = (key) => key === "cv" || key === "cover";
  const usable = legacy && legacy !== slug && !isKindWord(legacy);
  const keys = [slug];
  if (usable && !keys.includes(legacy)) keys.push(legacy);
  return { slug, first: slug.split("-")[0], legacy: legacy || slug, keys };
}
