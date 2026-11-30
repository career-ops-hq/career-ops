// Window events that let the mobile drawer reach the lazily loaded bug reporter
// (components/beta/beta-banner.tsx). Below md the floating "Report a bug" pill is
// hidden so it never covers page content; the drawer shows the item instead.

/** Dispatch to open the bug-report dialog. */
export const BUG_REPORT_EVENT = "co-bug-report";
/** Fired by the reporter once it knows this is a pre-release build. */
export const BETA_META_EVENT = "co-beta-meta";

export type BetaMeta = { version: string; channel: string };

/** The pre-release version the reporter published, or null on a stable build. */
export function readBetaMeta(): BetaMeta | null {
  if (typeof window === "undefined") return null;
  return (window as Window & { __coBetaMeta?: BetaMeta }).__coBetaMeta ?? null;
}
