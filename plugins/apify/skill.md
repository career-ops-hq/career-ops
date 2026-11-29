---
name: career-ops-plugin-apify
description: How to scan a job source through an Apify actor as a keyed provider.
license: MIT
---

# apify plugin

A keyed provider: runs an Apify actor and maps its dataset items into the
scanner. It fires ONLY on a `portals.yml` entry that sets `provider: apify` —
never via auto-detection. Put `APIFY_TOKEN` in `.env`.

## portals.yml entry

```yaml
tracked_companies:
  - name: "Indeed — VP Engineering (Chicago)"
    provider: apify
    actor: misceres/indeed-scraper
    input: { position: "VP of Engineering", location: "Chicago, IL", maxItems: 25 }
    field_map:
      title:     [positionName, title]    # array = first non-empty wins
      url:       url
      company:   [company, companyName]
      location:  [location, formattedLocation]
      posted_at: [pubDate, datePosted]    # optional; see "Posting dates"
```

## Posting dates

`field_map.posted_at` names the actor's date field (a string or an ordered list
of fallbacks). It feeds `job.postedAt`, which is what `max_posting_age_days`,
`--since N` and `--posted-after` / `--posted-before` read. Without it, the
provider tries the common actor keys `postedAt`, `posted_at`, `pubDate`,
`datePosted`, `publishedAt`, `published_at`, `createdAt`.

Accepted values: epoch milliseconds (the Indeed actor's `pubDate`, e.g.
`1795672800000`), epoch seconds, numeric strings, and ISO/RFC date strings.
Anything else — a relative "3 days ago", an empty cell, a placeholder — leaves
the job undated, which the scanner treats as "no date to judge" and never
filters out. A date is never invented. An actor that carries no date therefore
behaves exactly as it did before this mapping existed.

## Then

`node scan.mjs` runs the provider for that entry and writes the results to the
pipeline like any other source. An optional `field_map.description` caches the
JD locally under `jds/`.
