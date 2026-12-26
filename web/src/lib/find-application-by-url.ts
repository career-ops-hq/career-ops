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
// Kept in its own module (CodeRabbit's note on #6151) so the matching rule is a
// small unit next to the shared key it builds on, and node --test can load it
// through the @/ loader without a second copy of the URL normalizer.
import { readApplications, type Application } from "@/lib/career-ops";
import { firstMarkdownLinkTarget } from "@/lib/posting-url.mjs";
import { canonicalJobKey } from "@/lib/core/url-key.mjs";

export function findApplicationByUrl(rawUrl: string): Application | null {
  const target = canonicalJobKey(rawUrl);
  if (!target) return null;

  for (const app of readApplications()) {
    // URL and Apply Link are compared independently: a row whose URL differs
    // from its apply form still matches either one.
    const candidates = [
      firstMarkdownLinkTarget(app.url),
      app.url,
      firstMarkdownLinkTarget(app.applyLink),
      app.applyLink,
    ];
    if (candidates.some((c) => typeof c === "string" && canonicalJobKey(c) === target)) return app;
  }
  return null;
}
