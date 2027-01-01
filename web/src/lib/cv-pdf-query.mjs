/**
 * @param {{ get(name: string): string | null }} searchParams
 * @returns {{ n: string, company: string, application: string, kind: "cv" | "cover" }}
 */
export function cvPdfSelectors(searchParams) {
  return {
    n: (searchParams.get("n") ?? "").trim(),
    company: (searchParams.get("company") ?? "").trim(),
    application: (searchParams.get("application") ?? "").trim(),
    kind: searchParams.get("kind") === "cover" ? "cover" : "cv",
  };
}

/**
 * The link to a report's tailored CV. It takes the report number, not the
 * tracker row number: /api/cv-pdf looks n up in data/pdf-index.tsv, which is
 * keyed by report, and a re-evaluated role keeps its row but gets a new report.
 * The row number could open an outdated CV or another role's (#10265), the
 * mix-up #6340 fixed in CV Studio. With no report number, the route looks the
 * CV up by company name.
 *
 * @param {number | null} reportNum
 * @param {string} company
 * @returns {string}
 */
export function pdfViewHref(reportNum, company) {
  const n = reportNum == null ? "" : `n=${reportNum}&`;
  return `/api/cv-pdf?${n}company=${encodeURIComponent(company)}`;
}

export function pdfDownloadHref(viewHref) {
  return `${viewHref}${viewHref.includes("?") ? "&" : "?"}download=1`;
}

export function pdfRevealHref(viewHref) {
  const q = viewHref.indexOf("?");
  const pathname = q === -1 ? viewHref : viewHref.slice(0, q);
  const query = q === -1 ? "" : viewHref.slice(q);
  return `${pathname.replace(/\/api\/cv-pdf$/, "/api/cv-reveal")}${query}`;
}
