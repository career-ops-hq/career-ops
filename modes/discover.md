# Mode: discover -- Resolve companies to scannable ATS boards

## Purpose

Take a list of companies and resolve each to a scannable ATS board by probing
the public JSON APIs career-ops already supports — Greenhouse, Ashby, Lever, and
Workday — via the existing `providers/` layer. Zero LLM tokens, zero auth. A
company "resolves" when a vendor's board exists AND currently lists ≥1 job.
Confirmed entries are appended to `portals.yml` `tracked_companies` (deduped,
idempotent, comment-preserving). Companies that don't resolve — JS-rendered
portals or non-standard slugs — are flagged for manual follow-up instead of
being silently dropped.

**Greenhouse / Ashby / Lever** resolve from just a company name (or an explicit
slug). **Workday** is different: its board lives at
`<tenant>.<instance>.myworkdayjobs.com/<site>`, and the site name is not
derivable from a name (e.g. `NVIDIAExternalCareerSite` vs `External_Career_Site`).
So Workday resolves from an **exact name match in the employer registry**
(`employers/boards`, confirmed live like any other registry board) or from a
**hint** the user supplies — a full careers URL, or `{tenant, site}` coordinates
— which discover-ats then confirms live and adds. If only the instance (`wd5`,
`wd12`, …) is missing, it is auto-probed from a small common-instance list. A
site name is never guessed from the company name.

This generalizes a one-off "which of these companies can I scan?" probe into a
reusable tool that feeds the scanner.

## Employer registry first

Before guessing a board address from the company name, `discover-ats.mjs` probes
a live explicit Workday hint or explicit `slug` first, then looks for an exact
name match (legal suffixes aside) in the employer registry (`employers/boards`),
the same registry `employers-pick.mjs` reads. A matching board is confirmed live
and used as-is (`source: "registry"`, `guessed: false`).
When several registry boards match the name, they are listed in
`registryBoards` instead of choosing one. A board found by slug probing is
marked `guessed: true` (`source: "guess"`), and when the registry had no match
the unresolved reason says so. To add a board the registry already lists without
probing at all, use `node employers-pick.mjs <name> --write`.

## Inputs

- A YAML file `companies: [{name, slug?, website?, workday?}]` passed via
  `--in`, and/or bare company names as positional CLI args. The `workday` field
  is either a full careers URL string or a `{tenant, site, instance?}` object:

  ```yaml
  companies:
    - name: Adyen                       # slug vendors, name only
    - name: Monzo
      slug: monzo-bank                  # explicit slug (camelCase Ashby boards)
    - name: Nvidia
      workday: https://nvidia.wd5.myworkdayjobs.com/NVIDIAExternalCareerSite
    - name: Salesforce
      workday: { tenant: salesforce, site: External_Career_Site }  # instance auto-probed
  ```

- `portals.yml` — dedupe target and write destination (user layer). Honors the
  `CAREER_OPS_PORTALS` env override for scratch/testing.

### Generating the input list from scan history

You don't have to hand-write `companies.yml`. The scanners already log every
company they touch in `data/scan-history.tsv`, including employers not yet in
`portals.yml`. `discover-new-companies.mjs` reads that log, subtracts everything
already tracked, and emits the remainder in exactly the `companies: [{name}]`
shape this mode consumes:

```bash
node discover-new-companies.mjs --out /tmp/new.yml   # candidate list, writes nothing else
node discover-ats.mjs --in /tmp/new.yml --summary     # preview boards, writes nothing
node discover-ats.mjs --in /tmp/new.yml --write       # only after you review
```

Companies on `data/blacklist.md` (by name, or a domain-scope host on any of
their history rows) are subtracted too, and counted as `blacklistedSkipped`.
It writes only the candidate list; `portals.yml` stays touched exclusively by
`discover-ats.mjs --write`. Companies are deduped on their canonical name (via
`buildCompanyCanonicalizer`), so alias drift doesn't resurface a configured
board. Useful flags: `--since <days>`, `--min-rows <n>`, `--added-only`,
`--limit <n>`, `--summary`, `--json`.

## Step 1 — Run the script

Preview (the default — writes nothing, prints the entries it would add):

```bash
node discover-ats.mjs --in companies.yml
```

Write — the user must explicitly opt in with `--write` to modify `portals.yml`
(a user-layer file; it is never auto-touched). This updates the file on disk;
it does not create a Git commit:

```bash
node discover-ats.mjs --in companies.yml --write
```

Other forms:

```bash
node discover-ats.mjs Stripe Ramp Mollie          # names as positional args
node discover-ats.mjs --in companies.yml --summary # human-readable table
node discover-ats.mjs --in companies.yml --vendors gh,ashby  # restrict probes
node discover-ats.mjs --in companies.yml --vendors workday   # Workday only
node discover-ats.mjs --in companies.yml --small-threshold 10 # what counts as a small board
```

A resolved board that lists few postings (5 or fewer by default, the same
threshold `audit-portals.mjs` uses; `--small-threshold 0` turns it off) is still
resolved, but it is flagged: `smallBoard: true` in the JSON, a
`[small board — verify ownership]` marker in `--summary`, and a `# verify:`
comment on the entry `--write` appends. It is a prompt to check the board is the
company's main one, not an error, and exit codes do not change.

Vendor keywords for `--vendors`: `gh`, `ashby`, `lever`, `workable`,
`smartrecruiters`, `recruitee`, `bamboohr`, `breezy`, `pinpoint`, `rippling`,
`join` (all slug-resolvable) and `workday` (resolves from a live exact
registry-name match or a hint). Default is all of them; `gh`, `ashby` and `lever`
are probed first and the first match wins, so a company on one of them is
resolved within at most three probes (one on `gh`, two on `ashby`, three on
`lever`) before any long-tail vendor is tried. Only a company none of the three
can resolve pays for the rest.

Parse the JSON envelope:

| Key | Contents |
|-----|----------|
| `metadata` | Counts (`resolved`, `unresolved`, `duplicatesSkipped`, `blacklistedSkipped`, `fresh`, `freshWritten`), `written` flag, `previewOnly`, `portalsPath`, `warnings` |
| `resolved` | Per company: `name`, `vendor`, `slug`, `careers_url`, `api` (Greenhouse guessed boards only), `provider` (Workday or an own-domain system), `jobCount`, `source` (`registry`, `guess` or `hint`), `guessed` (`true` for a board guessed from the name), `registryChecked` (`false` when an explicit hint or slug resolved first), `registryBoard` (on a guess: the registry board that matched the name but could not be confirmed), and `smallBoard: true` on a board at or under the small-board threshold |
| `unresolved` | Per company: `name`, `triedVendors`, `reason`, `registryChecked`, and (when present) `registryBoards` (each registry board matching the name, with `status`: `live`, `empty` or `error`, and `jobCount` or `error`), `emptyBoards`, `errors`, `skippedUnsafeSlug`, `unsupportedSlugShape`, `website` |
| `blacklisted` | Per company skipped for `data/blacklist.md`: `name`, `entry` (the matching blacklist company), `reason` |
| `pendingEntries` | The rendered YAML block — present whenever nothing was written (i.e. on a preview run, the default) so the user can paste it manually |

**Default is preview.** Always show the user the `pendingEntries` / resolved
table first, then let them decide; only re-run with `--write` once they confirm.

## Step 2 — Review resolved vs unresolved

Show the user a table of resolved boards (company · vendor · jobCount ·
careers_url) and the unresolved list with reasons. Call out:

- **Empty-but-live boards** (`emptyBoards`): the board exists but lists 0 jobs
  right now. Not written by default (the goal is boards with open roles). Offer
  to re-run later, or force-add if they want it tracked regardless.
- **Workday**: if a company you know uses Workday came back unresolved with the
  "add a hint" reason, grab its careers URL (one click from the company's jobs
  page → the `<tenant>.wd<N>.myworkdayjobs.com/<site>` address bar) and add it as
  a `workday:` hint, then re-run. discover-ats confirms it live and adds it — no
  manual portals.yml editing. If you have the tenant + site but not the instance,
  give `workday: {tenant, site}` and the instance is auto-probed.
- **Several registry boards** (`registryBoards` with more than one entry): the
  name matches more than one board in `employers/boards`, so none was chosen.
  Pick one with `employers-pick.mjs` or add it to `portals.yml` by hand.
- **Guessed boards** (`guessed: true` in JSON, `[guess ...]` in `--summary`):
  the board came from slug probing, not the registry. Check the company owns it
  before relying on it.
- **Unsupported slug shape** (`unsupportedSlugShape`): the slug is safe but the
  listed vendors' own contracts can't represent it, so they were never probed.
  Most often a dotted slug (`foo.bar`): the subdomain vendors (recruitee,
  bamboohr, breezy, pinpoint) put the slug in the hostname and accept exactly one
  tenant label. Fix the `slug:` field rather than re-running unchanged.
- **camelCase Ashby slugs** (e.g. `DeepL`, `AlephAlpha`): if a company you know
  is on Ashby came back unresolved, its slug is likely mixed-case — re-run with
  an explicit `slug:` in the input file (derived slugs are lowercased).
- **Blacklisted** (`blacklisted`): companies on `data/blacklist.md` — matched
  by name or Workday-hint/`website` host before probing, and by `careers_url`
  host after — are never probed further or written. Report them as skipped; to
  track one anyway, the user removes it from the blacklist first.
- **Genuinely unknown**: for a JS-only portal with no ATS API, paste a specific
  JD into `data/pipeline.md` and run `/career-ops pipeline`.

## Step 3 — Handoff

After writing, tell the user to run `/career-ops scan` to pull matching roles from the newly tracked boards.

## Share a company with the registry

When the user wants other career-ops users to find a company too
(`employers/README.md`, "Share a company you know"):

1. Find the boards: `node employers-gap.mjs --out <file>` for the boards in
   their own files that the registry lacks, or the job-page link they give you.
2. Ask for their GitHub username, then write the lines:
   `node seeds/employers-import.mjs <file> --login <username>` and
   `node seeds/employers-validate.mjs`. Check the names it made from board ids.
3. Before they share, tell them: it needs a GitHub account (no git); only the
   board's address and the company's name are shared; the pull request is
   public, so anyone can see their username next to the companies they added,
   and the commit carries the name and email their account uses for web
   commits; the data is licensed CC BY 4.0.
4. Walk them through the browser steps in that README section. Never open the
   pull request yourself unless they say so.

## Rules

- **Zero-token:** all probing goes through the `providers/` HTTP/JSON layer.
  Never spawn LLM workers to resolve a company.
- **Registry before guesses:** check `employers/boards` for an exact name match
  and confirm the board live before probing slug vendors; list several matches
  instead of picking one, and mark guessed boards `guessed: true`.
- **Workday needs a hint or a registry entry, never a guess:** resolve Workday
  from an exact name match in `employers/boards` (confirmed live) or from a
  user-supplied URL or `{tenant, site}` — never brute-force site names. The
  instance (and only the instance) may be auto-probed from a bounded list, and
  only when a hint leaves it out.
- **portals.yml is user-layer — never auto-written:** the run is preview-only by
  default and touches nothing; only an explicit `--write` appends entries (via a
  comment-preserving, atomic text splice). Show the user the preview and let them
  confirm before you ever pass `--write`.
- **Idempotent:** re-running with the same input adds nothing (dedupe by name +
  careers_url/api).
