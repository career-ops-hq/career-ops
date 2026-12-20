// Domains the /api/logo localhost proxy may fetch favicons for.
//
// The route resolves the favicon through Google's tokenless service on
// behalf of the browser, with the domain as a parameter, so it only ever
// connects to Google. This list limits which domains are sent to that
// service for an explicitly supplied `?domain=`: the curated company-domain
// map (lib/company.ts) is the source of truth for known brands, and this
// file holds the same domains plus a small, explicitly-reviewed allowlist.
// It is not a guard against private/metadata addresses — nothing here is
// fetched directly — and company-derived candidates are not filtered by it.
//
// Keep this list short and reviewed. Adding a brand means adding its domain
// here AND (when the logo route should resolve it by name) to the curated
// map in lib/company.ts.

const ALLOWED_LOGO_DOMAINS = new Set([
  // Curated brand domains (lib/company.ts) — keep these two lists in sync.
  "anthropic.com",
  "openai.com",
  "google.com",
  "deepmind.google",
  "meta.com",
  "facebook.com",
  "microsoft.com",
  "apple.com",
  "amazon.com",
  "aws.amazon.com",
  "netflix.com",
  "nvidia.com",
  "x.com",
  "twitter.com",
  "x.ai",
  "stripe.com",
  "shopify.com",
  "airbnb.com",
  "uber.com",
  "lyft.com",
  "spotify.com",
  "linkedin.com",
  "github.com",
  "gitlab.com",
  "notion.so",
  "figma.com",
  "canva.com",
  "databricks.com",
  "snowflake.com",
  "datadoghq.com",
  "cloudflare.com",
  "vercel.com",
  "netlify.com",
  "huggingface.co",
  "cohere.com",
  "mistral.ai",
  "perplexity.ai",
  "scale.com",
  "replit.com",
  "ramp.com",
  "brex.com",
  "plaid.com",
  "coinbase.com",
  "robinhood.com",
  "doordash.com",
  "instacart.com",
  "pinterest.com",
  "reddit.com",
  "discord.com",
  "slack.com",
  "atlassian.com",
  "salesforce.com",
  "oracle.com",
  "ibm.com",
  "intel.com",
  "amd.com",
  "tesla.com",
  "spacex.com",
  "palantir.com",
  "twilio.com",
  "zoom.us",
  "dropbox.com",
  "asana.com",
  "airtable.com",
  "att.com",
  "segment.com",
  "elastic.co",
  "mongodb.com",
  "hashicorp.com",
  "booking.com",
  "revolut.com",
  "wise.com",
  "klarna.com",
  "adyen.com",
  "glovoapp.com",
  "cabify.com",
  "typeform.com",
  "factorialhr.com",
  "n26.com",
  "vdab.be",
  "redhat.com",
]);

/** True when the domain is explicitly allowed for logo fetches. */
export function isAllowedLogoDomain(domain) {
  return ALLOWED_LOGO_DOMAINS.has(String(domain ?? "").toLowerCase());
}
