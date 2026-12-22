# Adding a provider

A provider is a module `providers/{name}.mjs` that maps one public, no-auth
job source (an ATS API, an RSS/JSON feed, or a server-rendered HTML page) to
the scanner's normalized `Job` shape. `scan.mjs` and `verify-portals.mjs`
load every such module through `providers/_registry.mjs` — no manual
registration, dropping the file in `providers/` is enough.

This file is the checklist and the set of requirements. The authoritative
type catalog is [`_types.js`](_types.js); the architectural role of the layer
is in [`../ARCHITECTURE.md`](../ARCHITECTURE.md) ("Discovery — `scan.mjs` +
`providers/`"). Mirror an existing module of the same shape — see the table
in section 4.

## Before the code: is the source eligible?

A working provider is not enough — the source it reads has to clear the
[Source Indexing Policy](../CONTRIBUTING.md#source-indexing-policy) first, and
that gate is decided on the source's data, not on how the client is written.

**A single-company ATS adapter** (a new Greenhouse/Workday/Ashby-class
vendor, or a company on its own careers API) clears this by construction: the
postings are the employer's own, and the adapter reads exactly one source.
Nothing to do here: go to section 1.

**A job board, aggregator, or talent network** is where the policy bites.
In short:

- **Real, employer-attributed listings, free for the candidate.** A source
  whose postings resolve to identifiable employers and that a candidate can
  read and apply to without paying or registering. A paywall on listings or
  applications disqualifies it.
- **One source per provider (rule 5).** A provider reads its own source.
  A meta-aggregator that republishes other boards' postings is not a source
  career-ops indexes — cross-source aggregation lives in core.
- **Complete inventory, no paid placement (rule 3).** The provider must
  traverse the source's full inventory, not a promoted or default-filtered
  view.
- **Read what is public, and say who is reading (rule 6).** A provider reads only what any visitor
  sees without signing in, with a bounded number of requests per host,
  honouring a `Crawl-delay` the source states. A login, a user account or a
  CAPTCHA in the way is a stop, and so is a source whose operator has asked
  career-ops not to read it. `robots.txt` is not a gate: it is written for
  crawlers, and a provider reads for one person who may apply there.

If such a source is operator-run, or its eligibility is not obvious, open a
[source proposal](../.github/ISSUE_TEMPLATE/source-proposal.yml) before
writing code — a routing decision made on a design doc is cheaper than one
made on a finished PR. The [Source Indexing Log](../docs/SOURCE_INDEXING_LOG.md)
records how the rules were applied to sources that went through that process.

## 1. The contract

A `providers/{name}.mjs` file (not starting with `_` — those are shared
helpers and `_registry.mjs` skips them) has a `default` export:

```js
// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

/** @type {Provider} */
export default {
  id: 'unique-id',                 // required, unique across all providers
  detect(entry) { ... },           // optional: claim a portals.yml entry
  async fetch(entry, ctx) { ... }, // required: return Job[]
};
```

- `id` — required, unique. On a duplicate the first-loaded provider wins and
  the later file is skipped with a warning.
- `detect(entry)` — optional; returns `{ url }` or `null`. `_registry.mjs`
  resolves an entry in order: (1) an explicit `provider: {id}` field, which
  bypasses `detect()` entirely; (2) the `local-parser` provider, when the
  entry sets `parser.command` + a script; (3) each provider's `detect()` in
  alphabetical file order, first hit wins. Three valid `detect()` shapes:
  1. **URL-pattern** — match `entry.careers_url` / `entry.api` against a
     known host pattern (`greenhouse.mjs`, `lever.mjs`, `remotli.mjs`).
  2. **Explicit-only** — `return entry?.provider === '{id}' ? { url: FEED_URL } : null`
     for a board-wide feed with no per-entry URL (`larajobs.mjs`).
  3. **Omit `detect()`** — the provider is then reachable only by an explicit
     `provider: {id}` in `portals.yml` (`yourator.mjs`).
  A branded/unrecognizable domain must **not** be matched by a URL-pattern
  `detect()` — use shape 2 or 3 instead, so the provider never claims an
  entry the user did not point at it.
  For a host the pattern *does* match, claim the URL a real entry point
  hands the user — a link off the company careers page, an aggregator, a
  search hit — which is usually the ATS landing/root URL. Where a source
  serves its listing at more than one path, accept the shallowest;
  requiring a deeper canonical path the user would have to construct by
  hand defeats the point of a URL-pattern `detect()`, and the entry
  silently lands in `verify-portals` `skipped`.
- `fetch(entry, ctx)` — required. Use `ctx.fetchJson` / `ctx.fetchText`
  (never bare `fetch`); `ctx.fetchResponse` returns the raw `Response` when
  you need headers. Optional `ctx.maxPages`, `ctx.sleep(ms)` and
  `ctx.dedupIncludeLanguage` (whether the scan keeps a posting's language
  versions apart — fetch extra versions only when it is `true`) and
  `ctx.preferredLanguageRank(code)` (present when `portals.yml` sets
  `preferred_languages`: a provider that returns language versions
  selectively also returns the ranked ones, after each posting's default
  version, so the scan can keep the preferred one; references
  `providers/personio.mjs` and `providers/recruitee.mjs`) and
  `ctx.idCache` (`get` / `set` / `delete` on this provider's slice of
  `provider-id-cache.mjs`: a value resolved on one scan, such as a board id
  only a careers page shows, kept for the next ones; absent in
  `verify-portals` and tests, so the provider must work without it; go
  through `cachedLookup` in `providers/_cached-lookup.mjs`, as
  `providers/join.mjs` and `providers/getro.mjs` do; a value read from a page
  the provider loads on every fetch anyway gains nothing from the cache, so
  `providers/consider.mjs` does not use it). A provider never reads or writes
  files itself. Returns a normalized `Job[]`.
- `incremental: true` — optional, for a provider whose API lists postings
  newest-first and that has a stable `dedupKey`. When an earlier scan read the
  board whole under the settings still in force, scan.mjs passes
  `ctx.isKnownPosting(job)` (that read covered the posting); otherwise it
  passes nothing and the board is read in full. Stop paging at the first
  non-empty page whose postings are all known, and do not mark that stop as
  truncated. Set `jobs.boardRead` to `'known-stop'` for such a read, to
  `'whole'` for one that reached the board's end or the `ctx.sinceMs` bound,
  and leave it unset when anything went unread: it is the proof the next
  scan's stop rests on. Reference:
  `providers/workday.mjs`, contract in `lib/incremental-read.mjs`.
- `Job` — `title`, `url` (required, absolute — this is the dedup key),
  `company`, `location`; optional `postedAt` (epoch ms) and `description`.
  When the source lists distinct places before joining, set `locations`
  (string[], places without appended "Remote" or work models; omit when empty).
  When the source has a dedicated country code field (Lever), set `country`
  (trimmed, as given; omit when absent or null).
  We Work Remotely has no code field: it reads the ISO code from the flag in
  `<country>` and sets none when the flags name more than one country.
  When the payload has a dedicated field for them, also set `requisitionId`
  (the employer's requisition id — never the posting id, which changes on
  every re-release; `coerceId` from `_ids.mjs`) and `language` (the posting
  text's language as the source names it, preferring a code such as `de` or
  `en-GB` over a display name when both are offered): the scanner's
  company+role dedup reads both. Omit either key when the source has no such
  field. A source that serves every language version of a posting at one URL
  with a `language` / `lang` / `locale` param returns one Job per version,
  each with `language` set, the posting's own default language first — the
  URL dedup relies on that order, and never reads a candidate's language from
  its URL (`_types.js`, `language`; reference `providers/personio.mjs`).
  When the payload has a dedicated employment-type field, spread
  `...employmentTypeField(raw)` from `_employment-type.mjs` into the Job: it
  sets `employmentType` to `full_time`, `part_time`, `contract`, `temporary`
  or `internship`, and leaves the key off for anything else (reference
  `providers/ashby.mjs`). Never derive it from the title or description.
  When the payload carries a stable per-posting id, also return
  `listingIdentity: { ats_provider, board_slug, posting_id }`: the provider
  id, the board namespace the provider already resolved (company slug,
  account slug, tenant subdomain), and the payload's own posting id, never
  parsed out of a URL and never a requisition id. All three are strings,
  never trimmed or case-folded (an integer id in its decimal form, a string
  id never coerced from a number); omit the key when any part is missing, empty, padded or
  carries a control character, so the row falls back to URL dedup. scan.mjs
  dedups on it next to the URL, so one posting reached at two URLs is one
  row (`_types.js`, `listingIdentity`; references `providers/lever.mjs`,
  `providers/join.mjs`; schema in `docs/listing-fingerprint.md`). See
  `_types.js` for the full list of optional fields.
  Populate `description` **only** when the list payload carries it for free
  (no extra per-job request — the scanner is zero-token). The one exception
  is opt-in enrichment: `fetchDetails: true` (plus an optional `detailLimit`
  cap) under the provider's own config key on the entry —
  `eploy: { fetchDetails: true, detailLimit: 25 }`, not top-level keys —
  makes the provider fetch per-posting detail to fill `description`, bounded
  by `detailLimit` and skipped entirely while a health probe runs
  (reference: `eploy.mjs`; find the rest with
  `grep -l fetchDetails providers/*.mjs`). That enrichment is
  opt-in *only*: gate the whole detail loop on the entry config asking for
  it **and** on not being in a probe — `eploy.mjs`
  (`if (!fetchDetails || probing) return jobs;`), `peoplesoft.mjs`
  (`if (fetchDetails && !probing)`). A provider that fetches
  per-posting detail on every scan, with no config switch, defeats the
  opt-in and puts the per-posting request fan-out back on the default path;
  `detailLimit` is the cap on that loop, never the thing that turns it on.
- Keep the `description` whole: do not cut it to a fixed length. The
  description filters read the end of a JD too, where visa and location
  wording usually sits. A cut saves no memory: the response is already
  downloaded and parsed, and the HTTP body cap (`DEFAULT_MAX_BODY_BYTES` in
  `providers/_http.mjs`) is what bounds its size.
- A teaser, summary or excerpt is not a `description`: `content_filter`
  reads any description as the full JD, so a short blurb that lacks a
  required keyword drops the posting. When such a blurb states where the
  job can be done ("can be done remotely anywhere in the United States"),
  put only that statement in `eligibilityText`, which
  `country_eligibility_filter` reads and no other filter does. Reference:
  `teaserLocationClause` in `providers/cryptocurrencyjobs.mjs`. The same
  statement can also fill `location` when the payload has no location
  field (`locationFromClause` in the same file); leave `location` empty
  rather than guessing "Remote" when the blurb says nothing. When the
  blurb can mention visa sponsorship, put it in `visaText`, which only
  `visa_filter` reads. The whole blurb may go there, since `visa_filter`
  matches nothing but its sponsorship keywords. Reference:
  `providers/startup-jobs.mjs`.
- When the payload exposes **more than one** candidate URL for a posting —
  typically an aggregator carrying the employer's upstream ATS/application
  link alongside its own posting page — `Job.url` is the employer's link, per
  Source Indexing Policy rule 2 ("the shortest verifiable path to the
  employer"); the source's own page is the fallback, used only when the
  upstream link is missing or not `https:`. Reference: `resolveYouratorUrl`
  in `providers/yourator.mjs` and the equivalent in `providers/remotli.mjs`.
  A single-company ATS adapter has one natural posting URL and nothing to
  choose — that URL is the canonical one.

### `tracked_companies:` vs `job_boards:`

`portals.yml` keeps entries in two lists and the provider layer is shared
between them: `tracked_companies:` is one entry per employer, `job_boards:`
is one entry per aggregator/feed (many employers). Both use the **same entry
contract** (`name` / `careers_url` / `api` / `provider` / `parser`), the same
`detect()`, and the same registry. `detect(entry)` gets the same `entry`
shape from either list. A single-company provider is documented and tested
against `tracked_companies:`, an aggregator/feed against `job_boards:`. The
file's header comment must name the target list — reference
`providers/ibm.mjs` and `providers/dassault.mjs` for a single-company
`tracked_companies:` adapter, `providers/remotli.mjs` and
`providers/yourator.mjs` for a `job_boards:` aggregator/feed.

### The `enrichDate` hook (optional, rarely needed)

An optional `async enrichDate(job, ctx)` fetches one posting's detail page
to fill `postedAt` (and opportunistically `location`) for a source whose
list page carries no date (`icims`). It is **not** in the core contract,
and `_registry.mjs` never calls it. Its only caller is `scan-ats-full.mjs`,
the reverse-ATS sweep, and only for a job that passed the title/location
filters but came back undated — so the undated-drop policy has a date to
judge.

`scan-ats-full.mjs` reaches a provider in one of two ways, and both call
`enrichDate`:

- **The dataset sweep.** A **fixed** `SOURCES` table of 8 directly imported
  modules (`greenhouse`, `lever`, `ashby`, `workday`, `icims`, `bamboohr`,
  `paylocity`, `join`), each paired with a public company directory (a
  dataset, or for `join` the ATS's own sitemap). No registry lookup;
  joining it means adding an import and a `SOURCES` entry. A ninth entry,
  `workable`, has no directory: it reads Workable's XML job feed, which
  already carries every posting, so no provider module's `fetch()` or
  `enrichDate` runs for it.
- **The `--history-seeds` pass.** Boards derived from the user's tracker and
  scan history (`history-ats-seeds.mjs`). This one does load the registry,
  but it only reaches a provider whose `id` equals a vendor label from
  `ATS_HOST_PATTERNS` in `ats-vendor.mjs` and whose `detect()` accepts the
  derived board URL.

A provider reached by neither can define `enrichDate` and nothing will ever
call it. The hook also overlaps the `fetchDetails` opt-in above, which
already fetches the detail page on the normal `scan.mjs` path. Pick one:
`fetchDetails` for a provider reached through `portals.yml`; `enrichDate`
only when `scan-ats-full.mjs` reaches the provider (or is being changed to).
Don't ship both. If you add it, test it, and if the provider is not reached
yet, say in the header comment that the hook is inert until it is.

## 2. Mandatory guards

### SSRF hardening

- `fetchJson` / `fetchText` / `fetchResponse` refuse redirects by default
  (`redirect: 'error'`): a server-side redirect could point the request at an
  internal address after the IP guard already passed the original host. Never
  pass `redirect: 'follow'` in a provider; if a portal genuinely moved, fix
  the URL instead.
- If the final URL is built from `portals.yml` data (`entry.api`,
  `entry.careers_url`), check the hostname against an allowlist **before**
  any network call. Reference: `assertGreenhouseUrl` in
  `providers/greenhouse.mjs` — parse the URL (throws if malformed), reject a
  non-`https:` protocol, reject a hostname not in `ALLOWED_GREENHOUSE_HOSTS`.
  A test must prove the guard runs before `ctx.fetchJson` / `ctx.fetchText`
  (see section 3).
- A **wildcard-tenant** ATS (`<tenant>.<vendor-domain>`, e.g.
  `*.myworkdayjobs.com`) can't enumerate a `Set` — match the hostname with an
  anchored full-host test instead. Two idioms in the tree: an anchored regex
  over the whole hostname (`/^[a-z0-9-]+\.vendordomain\.com$/` —
  `providers/bamboohr.mjs`, `providers/breezy.mjs`), or
  `hostname.endsWith('.vendordomain.com')` (`providers/workday.mjs`,
  `providers/icims.mjs`). Get the anchoring right or the guard is a no-op:
  keep the trailing `$` (without it `tenant.vendordomain.com.evil.example`
  passes), escape the dots (`\.`, or `.` also matches `vendordomainXcom`), and
  keep the leading dot on a suffix test (`endsWith('vendordomain.com')` also
  accepts `evilvendordomain.com`).

  Once the host is anchored, resolve **only the hostname**
  from `entry.api` / `entry.careers_url` and rebuild `https://${hostname}`
  yourself, then append the provider's own canonical path — never parse or
  validate the shape of whatever path (or port) the input happened to
  carry. Reference: `resolveOrigin`-shaped helpers in `providers/bamboohr.mjs`
  / `providers/breezy.mjs`, each of which appends its own fixed suffix
  (`/careers/list`, `/json`) to a hardcoded `https://${hostname}` —
  the input path is discarded, not inspected, and a port has nowhere to
  survive to since it was never part of what got reconstructed. Don't use
  `new URL(raw).origin` for this: unlike a manually rebuilt origin, it
  carries the input's own port through unchanged, which quietly reopens
  the exact thing rebuilding the origin was meant to close (`providers/icims.mjs`
  does use `.origin`, inconsistently with the other two — treat the
  hardcoded-scheme form as the one to copy). The alternative — accepting
  or rejecting specific path shapes
  (bare host vs. a trailing-slash path vs. a deeper permalink, and so on) —
  is a rabbit hole with no natural end: every shape the check doesn't
  special-case becomes its own edge case to patch (a config-derived posting
  permalink mistaken for the board root, a query string collapsing a path
  onto the root once parsed, a stray double slash), each needing its own
  regex fix discovered one at a time. None of that surfaces if the input
  path is never inspected for shape in the first place — only the host is a
  trust boundary here; the path is not, so treat it as opaque and unowned.
- If the whole URL is assembled by the provider from a fixed literal host, no
  allowlist is needed, but `redirect: 'error'` still is.
- Some providers are the inverse of a fixed vendor domain: the scanning
  target is an arbitrary **customer-branded** host taken straight from
  `entry.api` / `entry.careers_url`, with no vendor-domain pattern to
  allowlist against and no `detect()` auto-claim — the provider is wired
  explicitly per `portals.yml` entry instead. Reference: `providers/phenom.mjs`.
  For this shape a per-provider host allowlist isn't constructible (there is
  no stable vendor string to match — every tenant's hostname is different and
  unrelated to the others), and the real SSRF protection is the central
  DNS/IP-layer guard (`_ip-guard.mjs`, #3096), already wrapped around every
  `ctx.fetchJson` / `ctx.fetchText` call regardless of provider. Don't add an
  allowlist just because a reviewer expects the Greenhouse-style pattern —
  a config-derived URL with no vendor host to check against is a valid,
  working state for this provider shape, not a gap. `redirect: 'error'` is
  still mandatory here, same as everywhere else.
- **Redirects are never followed automatically** — `redirect: 'error'` is the
  default and stays it even when the source's own bootstrap issues a
  legitimate same-origin 3xx. A provider that needs to *inspect* a redirect without
  following it (e.g. to tell an empty-board redirect from a dead-tenant one)
  passes `redirect: 'manual'`: `ctx.fetch*` then throws a structured error
  carrying `.status` and `.location` (see `_http.mjs`; `providers/jobvite.mjs`
  and `providers/telegram-channel.mjs` use it — a 302 to a login page then
  reads as a named failure rather than a generic one). Actually following a
  hop is out — if a source only serves content
  past a bootstrap 3xx, target the settled URL directly
  (`providers/deutschebahn.mjs` — a portal that 302s into its own results
  endpoint) or rewrite a known static 3xx up front (`providers/builtin.mjs` —
  bare hosts that 301 to `www`). The one case that needs an actual follow is
  a session-establishing bootstrap 3xx whose target is not knowable ahead of
  time — a portal that bounces through a session or theme-negotiation hop
  carrying a per-session token in the `Location`, so neither "target the
  settled URL" nor "rewrite a static redirect" applies. Follow it manually:
  re-validate **every** hop's `Location` against the tenant origin (the same
  allowlist check that guards the first request) before following it, bail
  the instant a hop points off-origin, and bound the chain with a small hop
  cap. That is stricter than a single up-front check — it also catches a
  later hop in the chain redirecting away — not a relaxation of the guard.
  A second, narrower exception exists, and it is deliberately cross-host:
  `providers/icims.mjs` follows a **moved tenant** — one hop, first page only,
  and only to an https `*.icims.com` host at `/jobs`. Every other redirect is
  refused. On the first page, a redirect that is not that hop (another host or
  path, a login page) is reported as a 404 so dead-board retirement applies.
  A further move past the one-hop cap is an error with no status, and a
  redirect on a later page stays `redirect: 'error'`; neither counts toward
  retiring the board. Copy that shape, not a looser one, and do not cite it
  for a provider whose target is not a vendor host you can pin.

### Defensive parsing

A `fetch()` that throws loses the **entire target for that run**, not just
the bad item — and the throw surfaces as a run error, and as `missing` in
`verify-portals` / `doctor --strict` ("board 404s, will silently drop"): a
false alarm instead of an honest "empty". So a malformed item is a
`continue` / `null` + `.filter`, never an exception out of `fetch()`.

The line between "empty" and "broken" is where a silent API change has to
surface instead of reading as `0` jobs forever. Three outcomes:

- **`[]` — endpoint alive, nothing matched.** The documented array container
  is *present and empty*: `[]`, `{jobs: []}`, `{hits: {hits: []}}`. Nothing
  else — a blank 200 and a genuinely empty board both arrive in that shape.
- **Descriptive `throw` — the envelope is not the documented shape.** The
  container is absent (`{}`, `{jobs: null}`, `{results: […]}` under a
  different key), present but wrong-typed (`{jobs: {}}`, `{jobs: "…"}`), or
  the body is a bare non-object (`""`, a number, `true`) where an object is
  documented. One guard covers all of these — a truthy-array test with a
  single fall-through `throw`, before any row loop — and that is what
  `parseIbmResponse` in `providers/ibm.mjs` is built around:

  ```js
  const rows = json && Array.isArray(json.jobs) ? json.jobs : null;
  if (!rows) {
    const got = json && typeof json === 'object' ? Object.keys(json).join(', ') : typeof json;
    throw new Error(`acme: unexpected response — expected jobs[], got: [${got}]`);
  }
  ```

  Name the keys (or the type) you did get. Returning `[]` here instead is a
  defensible "a partial/empty board beats a run error" call — but make it
  deliberately, not through an enumeration gap. `scan.mjs` separately throws
  on a non-array *return value* out of `fetch()`; `verify-portals` catches
  that.
- **`continue` / `.filter` — one row is malformed.** Never an exception out
  of `fetch()` (see the paragraph above this list). A row missing `title` /
  `url`, or one whose `id` won't encode, is dropped and the rest of the
  board stands.
- Same call for an **HTML / SSR-JSON scraper**: the card selector or the
  embedded blob (`__NEXT_DATA__`, a JSON-LD script) matching *nothing at
  all* is a markup change → `throw`. An empty list inside an otherwise
  well-formed payload is the empty-board case → `[]`. Reference:
  `parseEmbedAppData` in `providers/ashby.mjs` — a missing
  `window.__appData` or a non-array `jobPostings` throws, an empty
  `jobPostings` is an empty board. A **regex scraper** has no array
  container to type-check, so it keys the same split off a listing signal
  that only a populated board carries: posting-shaped links (an `href` to a
  detail-page path) present in the HTML but zero cards parsed ⇒ a markup
  change → `throw`; neither the links nor the cards present ⇒ a genuinely
  empty board → `[]`. Reference: `providers/avature.mjs`
  (`assertParsedSomething` — `JobDetail` hrefs matched by shape but no row
  built ⇒ throw), called on the first page only. `icims.mjs` does not draw
  this line at all (zero cards on a page is read as "past the last page");
  don't carry that into a new scraper.
- Paginating provider whose loop-termination reads the raw page shape
  (`json.hits.hits.length < PAGE_SIZE`): returning `[]` from the parser is
  not enough — guard that bound or `throw` deliberately (the "fail loud vs
  hand back a partial board" call from *Pacing and retry* below).
- The short-page stop compares the row count the **source** returned for that
  page — never a count the provider already narrowed, whether by dropping
  malformed rows or by de-duping against postings an earlier page or an
  earlier query/category pass already yielded. The filtered-count version
  ends the walk one row short the moment a full page carries one bad row. The
  post-dedup version is worse for a provider that fans out over several
  query/category passes against one board behind a single shared `seen` set:
  an earlier pass can cover a later pass's *first* page while that pass's
  deeper pages still hold unique postings, so a "nothing new on this page"
  stop ends the pass one or more pages early. Keep the shared set for output
  de-dup, but key each pass's stop off the source's own page shape (an empty
  page, or a count `< PAGE_SIZE`). Reference: `providers/oraclecloud.mjs`
  (`item.requisitionList.length`), `providers/jobbankca.mjs` (`rawEntryCount`).
- Dates: a date *string* through `Date.parse` can return `NaN`. Don't write
  `Date.parse(s) || undefined` (it also nulls a valid epoch `0` — a
  `1970-01-01` timestamp) — use a NaN-safe helper. Its `!value` guard is for
  the absent/empty field, before parsing:

  ```js
  function toEpochMs(value) {
    if (!value) return undefined;
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? undefined : parsed;
  }
  ```

- Rows missing a required field (`title`, `url`) — filter them out, don't
  throw.

### URL-encoding a host-controlled `id` / `slug`

When `job.url` is built from a response field (`id`, `slug`, `refnr`) inside
a `.map()` / `for` loop, encode that segment with `safeEncodeURIComponent`
from [`_safe-url.mjs`](_safe-url.mjs), not bare `encodeURIComponent`:

```js
import { safeEncodeURIComponent } from './_safe-url.mjs';
// ...
const seg = safeEncodeURIComponent(job.id);
if (seg === null) continue;          // or .filter(Boolean) on the .map() output
const url = `https://example.com/jobs/${seg}`;
```

`encodeURIComponent` throws `URIError` on a lone UTF-16 surrogate, and a
`"\uD800"` escape survives `JSON.parse` — the throw leaves the loop and
`scan.mjs`'s per-company `catch` then loses every posting already parsed on
that page. The helper returns `null` instead, so you drop exactly the one bad
posting — the same as a posting with no `id`. It returns `null` rather than a
`U+FFFD` substitute on purpose: a degraded value flows on into
`data/scan-history.tsv`, the tracker, and generated documents as ill-formed
UTF-8, and where the encoded value is also the dedup key (`arbeitsagentur`,
`vdab`) it would collide distinct bad postings onto one key. Reference: the
wired providers in `tests/providers/url-encoding-surrogate.test.mjs`
(`alibaba`, `bamboohr`, `phenom`, …).

Scope is exactly this case — a **host-controlled** API field becoming a URL
path segment in a loop. A **config-derived** segment (a company slug from
`portals.yml`, a locale) is handled the other way: not through
`safeEncodeURIComponent` + drop — dropping real postings over a typo in
config is the wrong trade — but still `encodeURIComponent`'d, and computed
**once outside the row loop**. A structural `/`, `?` or `#` then stays
escaped so the URL is well-formed, and a genuinely broken value (a lone
surrogate) throws there, as the loud config error it is, instead of
silently once per posting. `garena.mjs` splits the two explicitly —
`urlSegment()` throws for the config `office`, `idUrlSegment()` drops for
the response `id`; `tkms.mjs`'s `parseQuery` hoists its locale
`encodeURIComponent` out of the loop for the same reason. A value a regex
has already restricted to safe characters (`4dayweek.mjs`'s slug `SLUG_RE`,
which rejects a surrogate before this line) or encoded inside its own
try/catch needs nothing further.

The mirror case on decode: `decodeURIComponent` on a scraped href segment
also throws `URIError` on a malformed percent-escape (`%ZZ`) — wrap it in
try/catch with a fallback to the raw segment (reference: `workday.mjs`,
`successfactors.mjs`, `rheinmetall.mjs`).

### HTML entities — use the shared decoder

If the provider parses HTML/XML (not a JSON API), decode entities
(`&amp;`, `&#252;`) through `providers/_html-entities.mjs`:

```js
import { decodeEntities } from './_html-entities.mjs';
```

Never write a local copy. The project has a history of bugs from exactly
that (#1555, #1639 — a combined `decimal|hex` regex silently misparses one
form as the other), and a source-level test fails on a re-introduced private
decoder (#2902).

### Paginate with `providers/_paginate.mjs` (MUST)

A paginating provider walks its board with `paginate()` from
`providers/_paginate.mjs`, never with its own page or job count. A count
cannot know how big a board is: a `MAX_PAGES = 40` loop silently cut every
board past 40 pages (SuccessFactors stopped one board at 884 of 1,116
postings), and raising it per entry only moved the cliff.

The boards listed in `NON_ENGLISH_OUT_OF_SCOPE`
(`tests/pagination-caps-guard.test.mjs`) keep their own older loops. Do not
copy one of those as a reference.

```js
import { paginate, reportWalks } from './_paginate.mjs';

const walk = await paginate(ctx, entry, {
  start: 0,
  fetchPage: async (offset) => {
    const json = await ctx.fetchJson(`${api}?offset=${offset}&limit=${PAGE_SIZE}`);
    // `rows` is the source's own row list, as returned. Never default it to []:
    // a response without it is a malformed page, and paginate() reports it so.
    const rows = Array.isArray(json?.jobs) ? json.jobs : null;
    return { rows, items: (rows ?? []).map(toJob).filter(Boolean), next: rows && rows.length === PAGE_SIZE ? offset + rows.length : null, total: json?.total };
  },
  rowId: (row) => row?.id,   // the raw row's id: progress is judged on source rows
  idOf: (job) => job.id,     // a kept posting's id: dedup of the output
  delayMs: PAGE_DELAY_MS,    // optional: this source's pause; default ctx.pageDelayMs
});
return reportWalks(walk.items, 'myprovider', entry.name, [walk.truncated]);
```

The walk ends only on proof the board is done: an empty page, a page of only
already-seen ids (an offset the server ignores, or a board that wraps; a
repeated page with any row that carries no id proves nothing and is partial), or no
next page (`next: null`: no next token, or a short page). `end: '<reason>'`
ends it for a documented, deliberate early stop (`--since`). A reported
`total` is not an end (see below); it only sizes `parallel` prefetch.

Everything else that stops a walk is a partial read that `reportWalks()`
marks on the result: the `SAFETY_CEILING_PAGES` (10,000 requests) guard
against an endless source — a provider bug to fix, never a number to raise —,
an entry's own `max_pages` / `max_jobs` (an explicit, reported sample), a
later page that fails or comes back without its row list (`fetch-error`,
`malformed-page`; what was read is kept), and the board running out of time
(`deadline`: no page is waited for past the point where the board must hand
back what it read). That limit covers the whole read, not only the walk: past
it the shared `sleep()`, `withRetry()` and every request through `ctx` end or
are refused (`walkReason: 'deadline'`), so use those for your own pauses and
detail requests, and keep what you have when one fails. A walk throws when its
board is cancelled. A provider that catches it need not check: the scan takes every
answer through `readBoard()` and drops a cancelled board's. A first-page failure, a failure with nothing read, and any
failure under a health probe are rethrown unchanged. The helper also paces
every page after the first (`delayMs`, else `ctx.pageDelayMs`) and retries a
transient transport failure (not again if your `fetchPage` already used
`fetchJsonWithRetry`), so a provider needs neither its own `sleep` between
pages nor its own partial-on-error handling. It reads `ctx.maxPages` (the
health probe) and `entry.max_pages` itself, so a provider never does; a legacy
alias goes through `aliasLimits(entry, { pages: entry.old_alias })`.

A page that answered but cannot be read (changed markup, a missing envelope)
is thrown with `malformedPage(message)`, or by wrapping your parser in
`parsePage(() => parse(body))`: page one fails the board, a later page is a
`malformed-page` partial read. Never rethrow `walk.error`: it discards the
pages already read. For a source that answers an empty board with no content at
all (`{}`, a blank body), return `contentlessPage(index)`: an empty board as the
first page, a failed page after rows. If posting links are present but no card
parses, that is a malformed page on every page, not an empty one. An XML feed
checks `isWholeElement(xml, 'channel', 'item')` before it counts rows: a body cut
off part-way holds fewer rows and would read as a short last page, and a row that
never closes swallows the next one.

An empty page that still hands out a next cursor returns `continues: true`, so
the walk follows and counts it; never loop inside `fetchPage`. A source whose
progress is its pager position, not its postings, checks each page with
`pageRepeats()`, or a server that loops over pages is walked forever. Rows
identified by more than one field use `fieldId(row, 'id', 'slug')`: bare
fallbacks (`row.id ?? row.slug`) share one key space and can collide.

Progress is judged on `rows`, never on the postings you keep: a page of rows
your parser drops is still a page with rows, and `rowId` keys each one (a row
with no usable id is keyed by a stable fingerprint, so a re-served page reads
as already seen). Return null from `rowId` for a row with no id, never its text:
only ids prove that a page of repeats is the board's end. That is why `rows` and `rowId` are required: a walk cannot
end on a page of malformed rows, or run forever on rows keyed by position.
`tests/pagination-caps-guard.test.mjs` fails a provider that names a page or
job cap; `tests/providers/{name}.test.mjs` must read a fake board bigger than
any count you might have been tempted to pick.

Pass every cause you know of to `reportWalks()`, your own checks included, most
serious first; a search whose first page failed goes in as `failedWalk(err, kept)`.
Never call `markTruncated()` after it: the printed line would name another cause.

Also say it in the return value, so `scan.mjs` can act on it: set
`jobs.truncated = { reason, fetched?, total? }` on the returned array
(`markTruncated()` in `lib/board-truncation.mjs` does this), with a short
machine-readable `reason` such as `'source-window'` or `'rate-limited'`. A board
marked this way is logged `partial` in `data/portal-health.tsv` instead of
`reachable` and listed in the run summary and the `--json` receipt (Google
AIP-217: a partly successful read must say what it did not reach). It does
not count toward the persistent-failure streak, because the board answered;
consecutive partial reads get their own repeat warning instead. The older per-provider tags
(`workdayTruncated`, `eightfoldTruncated`, ...) are still recognized.

`max_pages` and `ctx.maxPages` count **pages of results**. A one-shot
bootstrap that carries no listings — a token/cookie primer, a board-id
lookup — is free and sits outside the count (`providers/csod.mjs`: a
home-page GET for the anonymous token, then a `for page = 1..maxPages`
search loop). But a first request that *does* return the first batch of
postings is page one: when it is issued before the pagination loop, the
loop bound is `maxPages - 1` (floored at 0), and `ctx.maxPages: 1` then
means that first request and nothing else — the "exactly one list request"
probe assertion in section 3 depends on it.

A source-reported `total` can also be plain wrong, not just absent — some
backends silently clamp it, so a `total`-bounded walk is not proof of
completeness. Reference: `providers/workday.mjs`'s facet split (#3310).

The reverse direction happens too, and independently of the clamp case above:
a source-reported **results count** can just as easily *overstate* what its
own pagination will ever actually serve — observed live, on the same query,
across every transport a source exposed. A source's **page count**, by
contrast, is a different number computed a different way, and held up as
reliable in the same live checks — it tracked the walk's own natural end (an
empty or short final page) even on the tenant whose results count was wrong.
So bound the walk by the page count when a source gives you one, same as
before, but never treat either number — pages or results — as *proof* the
walk is complete. Only the walk's own natural end is that proof, independent
of what any source-reported count claims in either direction.

### `ctx.maxPages` and the health probe

When `ctx.maxPages` is set, `verify-portals` is running a liveness probe
(`maxPages: 1`), not a scan. Two things follow.

**Cap the walk (SHOULD).** Stop after `ctx.maxPages` pages, and skip any
per-posting `fetchDetails` / detail enrichment (`eploy`, `peoplesoft`) —
the probe has no use for it. A walk through `paginate()` gets the first half
for free: the helper reads `ctx.maxPages` and stops there silently. The
provider only checks it to skip its extras (`providers/workday.mjs`):

```js
const probe = Number.isInteger(ctx?.maxPages) && ctx.maxPages > 0;
```

A provider that ignores the hint is not *incorrect* — the probe wraps
`ctx.fetchJson` / `ctx.fetchText` with a hard `PROBE_REQUEST_BUDGET`
(4 requests) and the next call throws `ProbePageBudgetReached`, so every
provider is bounded whether it cooperates or not. But ignoring it makes the
probe slow and costs the source real requests, and the per-provider test
asserts exactly one list request under `maxPages: 1`.

**Don't wrap or swallow a `ctx.fetch*` rejection while probing (MUST, if you
have a per-page `catch`).** `verify-portals` identifies the budget cut-off by
`err instanceof ProbePageBudgetReached` and reads it as "endpoint live, count
unknown", not a broken board. If a per-page / per-keyword `catch` swallows it
into `[]` or rethrows it as a `new Error(...)`, the probe misreads a healthy
board as `missing`. So when `ctx.maxPages` is set, propagate a `ctx.fetch*`
rejection **unwrapped**. In a real scan (no `ctx.maxPages`) the recall-first
"swallow and keep the pages so far" behavior is still fine — `vdab.mjs` shows
both branches.

`paginate()` treats a `ctx.maxPages` stop as a silent probe bound, never as
a partial read; a probe-budget cut-off is not one either.

### Pacing and retry (paginating providers)

A full walk of a large board is 100+ sequential requests (`workday`,
`radancy`), and several sources sit behind a WAF that rate-limits in bursts.
Two mechanisms, both expected once a provider paginates — or fans out
per-posting detail fetches:

- **Inter-page delay.** A module constant applied only to pages past the
  first: `if (page > 0) await sleep(INTER_PAGE_DELAY_MS, ctx)`. Import
  `sleep` from [`_http.mjs`](_http.mjs) (it honours a ctx-supplied test
  clock) — don't hand-roll a local copy, and don't call `ctx.sleep(ms)`
  directly either: `ctx.sleep` is `Optional` in the §1 contract, so a ctx
  that carries no clock turns a bare `ctx.sleep(...)` into a `TypeError` out
  of `fetch()` — the whole target lost. The imported `sleep(ms, ctx)` uses
  the ctx clock when there is one and a real timer otherwise. 150–250 ms is
  the norm; raise it
  only where throttling was actually observed or a published rate limit
  dictates it (`agentic-jobs` at 2100 ms
  for 30 req/60 s). Don't gold-plate a feed that never complained. A
  `robots.txt` `Crawl-delay` (rule 6), when the source states one, is a
  reasonable floor for `INTER_PAGE_DELAY_MS` directly, no need to observe
  throttling first. It governs spacing *between* requests, not a mandatory
  pause before the first one — `Crawl-delay` isn't even part of RFC 9309,
  the base robots.txt spec (`jobbankca.mjs` delays before page 1 too, but
  that's a per-provider choice, not something rule 6 requires).
- **Bounded retry.** Wrap every page fetch — and the one-shot
  config-resolving fetch before pagination, if any — in `fetchJsonWithRetry`
  / `fetchTextWithRetry` (`_http.mjs`). They retry 429, any 5xx, and
  transport errors (timeout / abort / DNS) with exponential backoff + jitter;
  they never retry a non-429 4xx or a refused redirect. A `Retry-After`
  header is honoured but clamped, so a hostile `Retry-After: 86400` can't
  stall the sweep. Default policy is
  `{ retries: 2, baseDelayMs: 500, maxDelayMs: 8_000 }`; pass a `policy` 4th
  argument for a different cadence (`workday.mjs`, `oraclecloud.mjs` use
  `{ retries: 3 }` because their API is WAF-fronted).
- **A `fetchDetails` loop counts too.** A provider that does not paginate
  but issues up to `detailLimit` sequential detail fetches under
  `fetchDetails: true` is the same burst against the same WAF — pace it
  with the same inter-request `sleep`, and wrap each detail fetch in
  `fetchTextWithRetry` / `fetchJsonWithRetry`. Detail enrichment is
  best-effort: a detail fetch that exhausts retry is caught, the listing row
  kept as-is, and the sweep moves on — it never fails the run
  (`eploy.mjs` — small parallel batches, `fetchTextWithRetry`, `sleep`
  between batches; `peoplesoft.mjs` — sequential, paced per request).

**Exhaustion is your call, not the helper's.** `withRetry` rethrows; the
error carries `.attempts` (the real request count). Decide per provider: keep
the pages already collected and `warn` (`workday.mjs`), or fail loud rather
than hand back a silent partial board (`a16z-speedrun-talent.mjs`). Either
way, a fetch-error stop is reported as `fetch-error` (`paginate()` does this
for every later page), never as a ceiling.

The same distinction carries to any incomplete marker a provider puts on the
returned array: track *why* the walk stopped — ceiling, fetch error,
unrecognised page — as one value, and drive both the warning and the marker's
`reason` from it, so a consumer can tell "truncated a healthy board" from
"the board broke". Reference: `workday.mjs`'s `stopReason`
(`complete` / `entry-limit` / `source-window` / `fetch-error` / …), read off
the `paginate()` walk's `end`; `reportWalks()` is the compact version. Keep
that reason independent of whether the source ever reported a `total`: a
walk that stops on an entry sample or breaks on a fetch error with no
`total` in hand still has to carry the stop reason and still warn. Deriving
the incomplete marker and the warning only from a `total`-based "did we
reach the count" check drops the signal on exactly the tenants that omit
the count.

A short final page is the board's own end. Decide "short" on the rows the
**source** returned for that page (the raw count, before malformed rows are
dropped), and return `next: null` for it; `paginate()` then ends the walk
as `last-page`, unmarked, even when an entry `max_pages` would have stopped
it on the next request. Because `rows` carries the raw rows, a page whose
rows all parse away is not read as a page of nothing new.

A paginating JSON API can also hit a hard, source-side result-window
ceiling that looks nothing like a short page: every page up to some round
number (frequently a multiple of the page size — 100 pages of 100 is a
signature worth recognizing) comes back full, and every page past it
answers with a clean, well-formed, structurally EMPTY response instead of
an error or a partial page. That shape is the default max-result-window on
an Elasticsearch/Solr-style backend, not a bug in the walk, and — unlike
the clamped-`total` case above, which a facet-style query split can
sometimes recover — a hard result-window ceiling generally has no
client-side workaround unless the source exposes a documented alternate
access path. When the source documents or announces the window (an in-band
refusal, a known offset limit, a page that re-serves earlier rows while the
total says more), throw from `fetchPage` with `walkReason: 'source-window'`
so the walk is reported partial with that reason and the user is told to
narrow the entry (`amazon.mjs`, `instahyre.mjs`). An empty page past a window the provider cannot recognise
still ends the walk as the board's end. Either way, don't let `max_pages` /
`max_jobs` take the blame for a ceiling that was never local.

### Health-check coverage (`verify-portals`)

`npm run verify:portals` and `node validate-portals.mjs` (and `doctor.mjs
--strict`, which delegates to the former) sweep **both** `tracked_companies`
and `job_boards` — the two lists share one entry schema and one enabled-name
namespace (a board and a company with the same name is flagged).
`verify-portals` probes reachability in two tiers:

1. **tier 1** — a direct Greenhouse/Ashby/Lever slug probe, when a
   `tracked_companies` `careers_url` / `api` carries a recognizable ATS slug.
   Only these three ATS get a `suggested` fix, so `fix-slugs.mjs` rewrites
   slugs only for them — a `job_boards` aggregator is a provider-layer entry
   and never carries a `suggested` alternate.
2. **tier 2** — every other entry (Workday, SmartRecruiters, branded careers
   pages, any `job_boards` feed) handed to the scanner's provider layer with
   `ctx.maxPages: 1`, so the check really calls `fetch(entry, ctx)`.

An entry that no provider claims (no `provider:`, no `detect()` match) lands
in `skipped` — a coverage hole, not "ok"; `--strict` reddens only `missing`
(a live probe that 404'd), never `skipped`. So the `portals.example.yml`
entry for your provider (see the checklist in section 5) must be claimed by
your `detect()` or carry an explicit `provider:`, whichever list it sits in.

### Timeouts and User-Agent

Use `providers/_http.mjs` (`fetchJson` / `fetchText` / `makeHttpCtx`) — it
already has the `AbortController` timeout (10s default, raise it for a slow
feed by passing `timeoutMs` in the per-call options) and the shared
User-Agent; a non-2xx response throws an `Error` carrying `.status`, `.body`,
and `.retryAfter`. If the source blocks the default UA through a WAF/CDN, use
`BROWSER_LIKE_USER_AGENT` from the same module — do not add your own
constant.

### Public, no-auth sources only

A provider reads only open APIs/feeds with no login. Sending the user's data
(CV, pipeline) to an external service is out of core (see
[`../CONTRIBUTING.md`](../CONTRIBUTING.md), "What we do NOT accept").

### Browser-based scanners (standalone scripts only)

Some sources have no reachable API and render their listings in the browser (`scan-interamt.mjs` is the precedent; Dayforce career sites are the same shape). A scanner that drives a real browser (Playwright) is accepted as its own top-level script, never as a `providers/*.mjs` module, and under three conditions:

1. **Standalone.** It ships as `scan-<source>.mjs` with its own npm script, tests, `SUPPORTED_JOB_BOARDS.md` row, `portals.example.yml` stanza and `SYSTEM_PATHS` entry. `providers/` stays fetch-only.
2. **Public pages only.** It reads what any visitor sees: no login, no session or cookies of a real user, no authenticated area.
3. **No bypass.** It never solves or relays a CAPTCHA, and never spoofs another client's cookies, tokens or headers. If a source puts an interactive challenge in front of its public listings, the scanner reports that as a named error and stops; it does not work around it.

A browser scanner is slower and more fragile than a provider (markup changes break it), so say in the PR what was measured live: which pages, how many listings, and what the source answers to a bare `fetch`, so the reviewer can see why a provider was not enough.

## 3. Tests

One file: `tests/providers/{name}.test.mjs`. Auto-discovered
(`tests/**/*.test.mjs`) — nothing to register in `test-all.mjs`. RSS/HTML
providers should export their pure parser function for direct unit testing.

Don't re-prove the shared helpers (`_safe-url`, `_html-entities`) — their own
tests cover that. A provider test checks only that *this provider's* output
went through them. Must cover:

- The provider `id`.
- `detect()` — for a URL-pattern `detect()`: positive cases; untrusted host,
  non-HTTPS, malformed URL, `null` / non-string / missing `careers_url` all
  → `null` (no throw). For an explicit-only `detect()`: an `entry.provider`
  match returns `{ url }` with no `careers_url` / `api` present; anything
  else → `null`.
- `fetch()`: normalization of the source's real response shape; rows missing
  a required field are filtered; **`redirect: 'error'` is passed on every
  request the provider issues** — list, pagination, and detail-enrichment
  fetches alike — assert `opts.redirect === 'error'`, not just that the call
  happened; the sole exception is a deliberate redirect-*inspection* request
  (`redirect: 'manual'`, to read `.location` off the thrown 3xx without
  following it — `jobvite.mjs`), and `redirect: 'follow'` is never used. For
  a config-derived URL, the allowlist guard throws **before** `fetchJson` /
  `fetchText` is called — a stub that only throws does not prove this (it
  passes whether the guard fired or a fetch was wrongly attempted), so assert
  the fetch stub was never entered (call count `0`, or a stub that fails the
  test on entry); a fixed-literal-host provider has no allowlist and skips
  this assertion.
- The empty-vs-broken split from §2: a *present-and-empty* documented
  container → `[]`; a bare non-object, a contentless body, or one missing the
  documented envelope → a descriptive throw. Assert both branches — for a
  scraper that means a fixture whose card selector / embedded blob matches
  nothing throws, while a well-formed page carrying an empty list still
  returns `[]` (`ashby.mjs`'s embed source). For a regex scraper with no
  container to type-check, the throwing fixture must carry the listing
  signal (a detail-page href in the HTML) with zero rows parsed, and the
  `[]` fixture must carry neither (`avature.mjs`).
- `listingIdentity` (if the provider sets it): `fetch()` returns the exact
  triple from the fixture's payload id (as `tests/providers/lever.test.mjs`
  asserts it), a row whose id is missing or unusable carries no
  `listingIdentity` key, and the same posting at a second URL is already
  seen (`markOfferSeen` on one row, `isOfferSeen` on the other, from
  `scan.mjs`). Pick a second URL that URL dedup alone would treat as new;
  a variation it already normalizes away proves nothing about the identity
  (`tests/providers/join.test.mjs`).
- Pagination (if any): a fake board bigger than any plausible cap (thousands
  of postings over many pages) is read whole and unmarked; `ctx.maxPages`
  stops it silently; an entry `max_pages` gives a reported `entry-limit`. For a
  provider that fans out over several query/category passes behind one shared
  `seen` set: a pass whose first page fully overlaps an earlier pass still
  walks its deeper pages and returns their unique postings — a
  "nothing new, stop" shortcut would drop them.
- Pagination + transient failure (if any): a 429 / 5xx on page 2 that retry
  can't clear either keeps pages 1..N and warns, or fails loud — whichever
  your provider chose — and that stop is reported as `fetch-error`.
- `fetchDetails` + a failed detail fetch (if any): a detail fetch that
  exhausts retry is caught, the listing row comes back intact, and the sweep
  finishes — enrichment failure is never fatal to the target
  (reference: `eploy.test.mjs`, which also retries a transient error first).
- `detailLimit` (if `fetchDetails`): a test caps the detail-fetch count at
  `detailLimit` however many postings match — `smartrecruiters.test.mjs`
  runs 40 postings at `detailLimit: 10` and asserts exactly 10 detail calls.
- Probe cooperation (if paginating *or* fetching details): with
  `ctx.maxPages: 1`, exactly one list request and no `fetchDetails` /
  enrichment calls — a non-paginating provider that skips the detail loop
  under the probe still owes this assertion; and a `ctx.fetch*` rejection
  *while `ctx.maxPages` is set* propagates unwrapped — not swallowed to
  `[]`, not rewrapped (reference: `vdab.test.mjs`).
- HTML parsing (if any): a fixture title with an entity comes out decoded
  *before* the keyword match runs (an encoded `&amp;` must not drop the job —
  #2923), not just that `decodeEntities` was called.

If `job.url` is built from a host-controlled `id` / `slug` in a loop, add one
behavioural case to the shared `tests/providers/url-encoding-surrogate.test.mjs`
(a batch with one lone-surrogate value alongside a clean one → no throw, clean
posting kept, bad one dropped). That file also carries the cross-provider
source guard (no bare `encodeURIComponent` on a `url:` line, helper imported
where used) — nothing to add in your own `{name}.test.mjs` for this.

Fixture values that actually reach the call (`name` / `careers_url` / `api`)
are fictional (`Acme`, `ExampleCo`, `BigCo`) — never real companies. A
comment citing real observed data (e.g. why a page-limit constant was
chosen) is welcome — it documents that the number is not arbitrary.

Dev loop: `node test-all.mjs --only providers/{name}`. Before a PR: the full
`node test-all.mjs` (`--only` is not a merge gate).

### Reporting offers a provider drops (`providerStats`)

Most providers return everything the source gave them and leave filtering to
`scan.mjs`. A provider that drops offers itself (for example because of an
entry setting such as `workplace`) may say so, so the drops show up in the
per-source table at the end of the scan. Attach a non-enumerable
`providerStats` property to the list `fetch()` returns:

```js
providerStats = { dropped: { reason: count } }
```

`scan.mjs` reads `jobs.providerStats?.dropped`. It adds the counts to the
`source` column, adds them to that row's `fetched`, and lists them per reason
under "Dropped at the source". The property is optional; a provider without it
is shown with `source` 0. Make it non-enumerable so it is not a field of the
job list:

```js
const stats = { dropped: {} };
// ...in the page loop, the filter counts what it drops:
//   if (!keep && stats) stats.dropped.workplace = (stats.dropped.workplace || 0) + 1;
for (const job of parseResponse(json, filters, stats)) {
  if (seen.has(job.url)) continue;
  seen.add(job.url);
  jobs.push(job);
}
// Read by scan.mjs for the per-source summary; not part of the job list.
Object.defineProperty(jobs, 'providerStats', { value: stats, enumerable: false });
return jobs;
```

Notes:

- Count only offers the provider itself discards. Do not count offers `scan.mjs`
  will filter later (title, location, age and so on); it counts those itself.
- Use one short, stable key per reason, ideally the name of the setting that
  caused the drop (`workplace`, say). When several filters can drop the same offer, count it
  under the first one it fails, so the columns still add up.
- `Total jobs found` and the `--json` receipt's `found` count the returned list,
  so they exclude these drops, while the table's `fetched` includes them. See
  [Per-source table](../docs/SCAN_SUMMARY_TABLE.md).

## 4. Reference modules

| What you need | Example |
|---|---|
| Simple JSON API, no pagination | `providers/greenhouse.mjs` + `tests/providers/greenhouse.test.mjs` |
| Pagination honoring `ctx.maxPages` | `providers/workday.mjs` |
| HTML scraping with the shared `decodeEntities` | `providers/icims.mjs` |
| SSR JSON inside HTML (`__NEXT_DATA__`) | `providers/joinup.mjs` |
| Board id read from the careers page, jobs from the API that page uses | `providers/join.mjs`, `providers/getro.mjs` |
| Rate-limit error in a 200 body, retried through the shared helper | `providers/join.mjs` (`rateLimitAware`) |
| Empty board vs a broken selector, told apart | `providers/ashby.mjs` (array shape), `providers/avature.mjs` (regex scraper) |
| Wildcard-tenant host allowlisting (anchored, not a `Set`) | `providers/bamboohr.mjs`, `providers/workday.mjs` |
| RSS parsed in-process | `providers/larajobs.mjs` |
| `job.url` from a host-controlled `id` / `slug` via `safeEncodeURIComponent` | `providers/phenom.mjs`, `providers/bamboohr.mjs` |
| Retry/backoff via the shared helper, default policy | `providers/a16z-speedrun-talent.mjs`, `providers/getro.mjs` |
| Retry/backoff via the shared helper, policy override | `providers/workday.mjs`, `providers/oraclecloud.mjs` |
| Detecting a clamped `total`, recovering it via query fan-out + dedup | `providers/workday.mjs` (facet split) |
| Employer careers-site sitemap, robots.txt checked before every fetch, detail enrichment only for `ctx.titleWanted` survivors | `providers/sitemap.mjs` |

`fetchJsonWithRetry` / `fetchTextWithRetry` (`providers/_http.mjs`) take an
optional 4th argument `policy: { retries, baseDelayMs, maxDelayMs }` for a
provider whose tuning needs differ from the shared default
(`{ retries: 2, baseDelayMs: 500, maxDelayMs: 8_000 }`).

## 5. Pre-PR checklist

- [ ] **Board / aggregator / talent network only:** the source clears the
      [Source Indexing Policy](../CONTRIBUTING.md#source-indexing-policy) —
      real employer-attributed listings, free for the candidate, one source
      per provider (not a meta-aggregator of other boards); operator-run or
      borderline → a [source proposal](../.github/ISSUE_TEMPLATE/source-proposal.yml)
      was opened first. A single-company ATS adapter skips this line.
- [ ] If a posting's payload carries both an upstream employer URL and the
      source's own page, `job.url` is the employer's one (rule 2), the
      source page the fallback. (A single-source ATS has only the one URL.)
- [ ] `id` unique; file does not start with `_`.
- [ ] `detect()` never throws on junk input; returns `null` instead of
      failing. It claims the landing URL a user actually has (careers-page
      link, aggregator, search hit), not only a hand-built canonical path.
- [ ] Every network call passes `redirect: 'error'` — the sole exception is a
      deliberate `redirect: 'manual'` inspection request, or a
      session-bootstrap follow that re-validates every hop's `Location`
      against the same allowlist, bails on the first off-origin hop, and caps
      the hop count. A config-derived URL is checked against an allowlist
      before the request.
- [ ] `fetch()` returns `[]` only when the documented array container is
      present and empty (`[]` / `{jobs: []}`); it throws — naming the keys
      or type it got — on a real API error, a bare non-object, or an
      envelope that isn't the documented shape (`{}`, `{jobs: null}`, a
      different container key), and for a scraper a selector or embedded
      blob that matches nothing at all. A single bad row is skipped
      (`continue` / `null` + `.filter`), not fatal to the target.
- [ ] Dates are NaN-safe (`toEpochMs` pattern).
- [ ] HTML/XML entities go through `providers/_html-entities.mjs`, not a
      local copy.
- [ ] `job.url` from a per-posting `id` / `slug` goes through
      `safeEncodeURIComponent` (`_safe-url.mjs`), `null` → drop the posting;
      no bare `encodeURIComponent` on a `url:` line. A scraped href segment
      passed to `decodeURIComponent` is wrapped in try/catch with a
      raw-segment fallback.
- [ ] A config-derived URL segment (`locale`, `office`) is
      `encodeURIComponent`'d once outside the row loop — escaped, and loud
      (throws) on a broken value — not `safeEncodeURIComponent` + drop.
- [ ] If the payload carries a stable posting id, each row returns
      `listingIdentity` (provider id, resolved board namespace, payload
      posting id, all strings, never trimmed or case-folded), and omits it when any part is
      missing or unusable — never parsed out of a URL, never a requisition id.
- [ ] Pagination goes through `paginate()` (`providers/_paginate.mjs`): no
      page or job count of its own, and no end on a source `total`.
- [ ] Pagination honors `ctx.maxPages` when present, skips `fetchDetails`
      enrichment while it is set, and a per-page `catch` propagates a
      `ctx.fetch*` rejection **unwrapped** during a probe (so
      `ProbePageBudgetReached` identity survives).
- [ ] Paginating: an inter-page delay via the shared `sleep` (pages past the
      first only); page fetches wrapped in `fetchJsonWithRetry` /
      `fetchTextWithRetry`; a stated exhaustion policy (keep-partial + warn,
      or fail loud) reported as `fetch-error`, never as a ceiling.
- [ ] A `fetchDetails` detail-fetch loop is paced and retry-wrapped the
      same way, even when the provider does not paginate.
- [ ] No `enrichDate` unless `scan-ats-full.mjs` reaches the provider
      (or is being changed to); not shipped alongside the `fetchDetails`
      opt-in.
- [ ] `tests/providers/{name}.test.mjs` covers everything in section 3.
- [ ] `node test-all.mjs` — the full suite is green (not just `--only`).
- [ ] A row is added to
      [`../docs/SUPPORTED_JOB_BOARDS.md`](../docs/SUPPORTED_JOB_BOARDS.md), in
      case-insensitive alphabetical position by board name (the table is
      sorted — a lowercase name like `softgarden` sorts among the `S…` rows,
      not after `Z`).
- [ ] `templates/portals.example.yml` is updated: (1) if `detect()` matches
      a host, a URL-pattern line under "Provider auto-detection"; otherwise
      an explicit `provider:` in the stanza; (2) in the "Built-in provider
      examples" block, a commented `Example {Name} Co` stanza (every field
      at its default) in the group whose header matches — copy a neighbouring
      group's `(→ tracked_companies: …)` / `(→ job_boards: …)` header format
      verbatim — a provider with **no** `detect()` is covered by the
      `provider:` line in that stanza, which is what the "Provider
      auto-detection" section points at (there is no separate name list to
      append to); (3) one **live, uncommented** real entry, in
      the matching region/topic section, **only when it carries more than the
      stanza in (2)** — a real `careers_url` / `api`, a resolvable slug or
      board id, or provider-specific keys (every company ATS, and any
      slug/URL-bearing board such as Getro). "Live" here means uncommented
      and carrying real config (a resolvable `careers_url` / slug), not
      necessarily `enabled: true` — a company-ATS entry can ship
      `enabled: false` and still satisfy this. Skip (3) for a bare
      `provider: {id}` feed with no per-entry URL or config (a regional
      board, an RSS feed) — there a live entry is byte-identical to (2).
- [ ] **Editing an existing provider, not adding one?** The
      `SUPPORTED_JOB_BOARDS.md` and `portals.example.yml` items above are
      also "keep in sync on change". If the fix changes observable behavior
      (pagination, defaults, URL format, what counts as an error or an empty
      board), `grep` the repo for every prose description of that behavior —
      by the provider name and by the substance of the change, not just a
      function name — and fix them in the same PR.
