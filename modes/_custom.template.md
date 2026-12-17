# Custom Instructions -- career-ops

<!-- ============================================================
     THIS FILE IS YOURS. It will NEVER be auto-updated.

     Put your own house rules, custom workflows, and automations
     here -- anything you want the agent to ALWAYS do (or never do).

     This is for PROCEDURAL rules ("HOW I want things done").
     For WHO you are (archetypes, narrative, comp, negotiation),
     use modes/_profile.md instead. Keeping the two separate keeps
     each one readable.

     The agent reads this file alongside the system instructions;
     your rules here take precedence over the defaults, as long as
     they don't break the Data Contract (your files are never
     touched, and we never auto-submit an application for you).

     Because this is a user-layer file, anything you write here
     survives `node update-system.mjs`. Put customizations HERE,
     not in CLAUDE.md / modes/_shared.md / other system files --
     those get overwritten on update.
     ============================================================ -->

## House Rules

<!-- Rules the agent should always follow. Examples:
     - Always write evaluation summaries in British English.
     - Never include a photo in my CV (US / ATS-first market).
     - Cap each batch run at 20 listings unless I say otherwise.
     - If a report scores below 4.0/5, skip the cover letter. -->

(none yet -- add yours above)

## Custom Workflows

<!-- Multi-step routines you run often, given a short name. Examples:
     - "weekly review": scan my saved portals, evaluate the new roles,
       then give me a one-paragraph summary of the top 3.
     - "prep <company>": pull the JD, generate STAR stories from
       article-digest.md, and draft 5 likely interview questions. -->

(none yet -- add yours above)

## Output Preferences

<!-- How you like results formatted. Examples:
     - Reports: lead with the score and the one-line verdict.
     - Show the per-step token breakdown after a batch run.
     - Save PDFs date-first: YYYY-MM-DD-company.pdf
     - Terminal job-list cards (avoids wide-table wrapping in 80-120 col terminals):
       Use a color-striped CAREER-OPS ASCII-art banner + `▌` card layout in a
       `diff` block with 4-color match tiers (`+ 🟢` STRONG, `! 🟡` GOOD,
       `@@ 🔵` EXPLORE, `- 🔴` LOW) and `▰▰▰▰▱` meters. Only show numeric scores
       when an A-F evaluation exists, and omit both the match tier and meter when
       a listing has insufficient evaluation evidence (such as a URL-only pending
       listing).

       Sample `diff` layout (copy/adapt above `(none yet ...)` when enabling):

```diff
@@ ╔══════════════════════════════════════════════════════════════════════════╗ @@
+  ║    ______ ___    ____  ______ ______ ____        ____   ____   _____     ║
!  ║   / ____//   |  / __ \/ ____// ____// __ \      / __ \ / __ \ / ___/     ║
@@ ║  / /    / /| | / /_/ / __/  / __/  / /_/ /____ / / / // /_/ / \__ \      ║ @@
-  ║ / /___ / ___ |/ _, _/ /___ / /___ / _, _/____// /_/ // ____/ ___/ /      ║
+  ║ \____//_/  |_/_/ |_/_____//_____//_/ |_|      \____//_/     /____/       ║
@@ ╠══════════════════════════════════════════════════════════════════════════╣ @@
!  ║   🟢 1 Strong  ·  🟡 1 Good  ·  🔵 1 Explore  ·  🔴 1 Low  ·  ⚪ 1 Unrated ║
@@ ╚══════════════════════════════════════════════════════════════════════════╝ @@

+ 🟢 ACME CORP ▸ Systems Engineer Intern                   ▰▰▰▰▰ STRONG 4.6/5
▌    Remote (US)  ·  Summer 2027  ·  Ashby
▌    Why  Systems programming in C/Rust; matches core VM/profiling work
▌    Go   https://jobs.ashbyhq.com/acme/example-1

! 🟡 BETA LABS ▸ ML Engineer Intern                        ▰▰▰▱▱   GOOD 4.1/5
▌    New York, NY  ·  Summer 2027  ·  Greenhouse
▌    Why  Applied NLP & retrieval pipelines
▌    Go   https://boards.greenhouse.io/betalabs/jobs/example-2

@@ 🔵 GAMMA AI ▸ Software Engineer Intern                    ▰▰▰▱▱ EXPLORE @@
▌    San Francisco, CA  ·  Summer 2027  ·  YC
▌    Why  Adjacent domain; worth checking stack details
▌    Go   https://www.ycombinator.com/companies/gamma/jobs/example-3

- 🔴 DELTA CO ▸ Frontend Intern                            ▰▰▱▱▱    LOW 2.5/5
▌    On-site  ·  Summer 2027  ·  Lever
▌    Why  UI-only scope; low overlap with target systems/ML roles
▌    Go   https://jobs.lever.co/deltaco/example-4

  ⚪ PENDING ▸ https://example.com/jobs/unassessed-url
▌    Pending URL-only entry (no evaluation yet; tier and meter omitted)
```
-->

(none yet -- add yours above)

## AI-use disclosure (optional)

<!-- Enable this in config/profile.yml with ai_disclosure.enabled: true.
     Leave ai_disclosure.wording blank for the standard wording, or put your
     own wording there. Use the note only if these statements are true for you:

     I use AI to search for and evaluate postings and to tailor applications.
     I ground the material in my actual experience, review every application
     before submitting it, and stand behind what I send. I apply selectively
     to roles that match my experience and interests.

     If you link career-ops, describe it as the open-source tool you use. -->

## Off-Limits

<!-- Things the agent must never do for you. Examples:
     - Never auto-fill or submit an application without showing me first.
     - Never edit a system file to customize my setup -- put it here. -->

(none yet -- add yours above)
