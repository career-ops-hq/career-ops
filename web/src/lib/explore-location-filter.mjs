/** `location.explore_filter` in config/profile.yml: "flexible" (default) or "strict". */
export function exploreFilterFromProfile(profile) {
  const value = profile && typeof profile === "object" ? profile.location?.explore_filter : undefined;
  return typeof value === "string" && value.trim().toLowerCase() === "strict" ? "strict" : "flexible";
}

/** Prompt text appended after the output contract; empty for "flexible" so the default prompt is unchanged. */
export function exploreLocationClause(filter, profilePath = "config/profile.yml") {
  if (filter !== "strict") return "";
  return `- LOCATION IS A HARD PRE-FILTER for this user: read compensation.location_flexibility
  and the location section in ${JSON.stringify(profilePath)}; do not hardcode a copy.
  This overrides the generous-finder rule for location only. DISCARD any posting whose location
  is clearly outside that policy; do not include it with a caveat. Still INCLUDE + flag in "why"
  when the location is genuinely ambiguous from the shallow signal (for example "Remote" with no
  country stated, or a multi-site posting that might have a qualifying site).
`;
}
