// URL-based application lookup: find the tracker row whose posting URL (or
// separate Apply Link) names the same job as the URL being opened.
//
// Both sides go through canonicalJobKey() from core/url-key.mjs — the posting
// key the scanner already dedups on — so one posting written as its description
// URL or its application form (Ashby /application, Lever /apply, Workable
// /j/{id}/apply, Greenhouse gh_jid/gh_src, tracking params, trailing slash, path
// case) resolves to one key, and the lookup matches whichever spelling the
// tracker row stored.
//
// The URL and the Apply Link are read with postingHref() (posting-url.mjs), the
// same reader the tracker table uses, so a cell holding a markdown link, a bare
// URL, or a dash is read exactly as the table reads it.
//
// Kept in its own module (CodeRabbit's note on #6151) so the matching rule is a
// small unit next to the shared key it builds on, and node --test can load it
// through the @/ loader without a second copy of the URL normalizer.
import { readApplications, type Application } from "@/lib/career-ops";
import { postingHref } from "@/lib/posting-url.mjs";
import { canonicalJobKey } from "@/lib/core/url-key.mjs";

export function findApplicationByUrl(rawUrl: string): Application | null {
  const target = canonicalJobKey(rawUrl);
  if (!target) return null;

  for (const app of readApplications()) {
    // URL and Apply Link are compared independently: a row whose URL differs
    // from its apply form still matches either one.
    const hrefs = [postingHref(app.url), postingHref(app.applyLink)];
    if (hrefs.some((href) => href && canonicalJobKey(href) === target)) return app;
  }
  return null;
}
