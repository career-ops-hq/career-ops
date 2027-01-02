# Contributing to Career-Ops

Thanks for your interest in contributing! Career-Ops is built with Claude Code, and you can use it for development too.

## Why contribute here

career-ops is a great place to make your **first open-source contribution** — and a great line on your résumé.

- **You already get it.** This is a job-search tool. If you're job-hunting, you understand the problem better than most — which makes you a better contributor.
- **A real merged PR, on something people use.** 55K+ stars, shipping most weeks. Your name in the history of a real project, not a toy repo.
- **We answer fast.** Open an issue or PR and you'll hear back, usually within a day or two. No black holes.
- **Tiny on-ramps.** Browse [`good first issue`](https://github.com/career-ops-hq/career-ops/contribute) — each is scoped small, with a time estimate, the pattern to copy, and a clear "done", so your first PR is a win, not a maze.
- **Your human work gets a real review.** We read every PR. We don't drown contributors in bot noise, and we don't merge AI-slop — put thought in, get thought back.
- **A path forward.** Consistent, high-quality contributors get credited publicly and invited into bigger roles (see the [ladder](GOVERNANCE.md#contributor-ladder)).

New to all this? That's the point. Claim a good-first-issue by commenting `/assign` on it, ask anything in [Discord](https://discord.gg/8pRpHETxa4), and we'll help you land it.

## Before Submitting a PR

**For a new feature, a new mode or command, or an architecture change, please open an issue first.** It saves you from investing time in something we'd have to redirect, and lets us align on direction before you write code.

**Going straight to a PR is welcome — no issue needed — for:** bug fixes, new zero-auth scanner providers, docs, and translations. Don't let process slow these down; these are the contributions we most want. The one exception is a change to an [owner-reviewed path](#owner-reviewed-paths): open an issue first there, even for a bug fix or a docs change. A typo fix there needs no issue.

A large *feature* PR that skipped this step may be asked to start with an issue if it doesn't fit the architecture or roadmap — that's a scope conversation, never a judgment on your work.

The review process you'll experience here is documented end-to-end in [Agentic maintenance: how this repo is run](https://santifer.io/ai-agent-fleet): why a first-timer's CI waits for human approval, why review comments arrive with test evidence, and what happens between your push and the merge.

### What makes a good PR
- Fixes a bug listed in Issues
- Addresses a feature request that was discussed and approved
- Includes a clear description of what changed and why
- Has a title that starts with `chore`, `ci`, `docs`, `feat`, `fix`, `i18n`, `perf`, `refactor` or `test`, then a colon and a space: `fix: …`. Add a scope when the change is confined to one area: `fix(scan): …`. Release Please reads the prefix, so keep `feat` for changes a user notices
- Follows the existing code style and project philosophy (simple, minimal, quality over quantity)

### Owner-reviewed paths

[`.github/CODEOWNERS`](.github/CODEOWNERS) sends a change to any of these paths to a maintainer for review. A bad change here usually passes CI, so that review is the real check.

- Repo docs and governance: `README*.md`, `CONTRIBUTING.md`, `GOVERNANCE.md`, `MAINTAINERS.md`, `ARCHITECTURE.md`, `.github/CODEOWNERS`
- Coding-agent configuration: `.github/copilot-instructions.md`, `.github/agents/`
- Agent instructions and the skill router: `CLAUDE.md`, `AGENTS.md`, `CODEX.md`, `OPENCODE.md`, `GEMINI.md`, `KIMI.md`, `.agents/skills/career-ops/SKILL.md`, `modes/_community-asks.md`, `modes/_files.md`, `modes/_headless.md`, `modes/_markets.md`, `modes/_offer-verification.md`, `modes/_onboarding.md`, `modes/_tracker-tsv.md`
- Scoring and the data contract: `modes/_shared.md`, `DATA_CONTRACT.md`
- The self-updater: `update-system.mjs`, `lib/update-manifest.mjs`, `updater-migration-tests.mjs`
- Plugin governance: `plugins-registry/`, `validate-plugin-registry.mjs`, `plugin-install.mjs`, `plugin-audit.mjs`, `plugins/_engine.mjs`, `plugins/_lock.mjs`, `plugins/_net.mjs`, `plugins/_registry.mjs`, `.github/workflows/`, `.github/scripts/`, `docs/PLUGIN_REVIEW.md`
- Template governance: `templates-registry/`, `validate-template-registry.mjs`, `lib/templates-registry.mjs`, `validate-template-pack.mjs`, `templates.mjs`, `lib/templates-install.mjs`
- The employer registry: `employers/`, `seeds/employers-validate.mjs`, `lib/ats-board-url.mjs`
- The web UI: `web/`

What that means depends on who makes the change:

- **A contributor**, working by hand or with a coding agent they are directing: open an issue first and link it from the PR, then expect a closer review. A typo fix needs no issue and goes straight to a PR. These paths are not off limits; several plugin-engine fixes landed this way.
- **An unattended coding agent**, a session no person is watching (the Copilot cloud agent, for one): leave these paths alone. Stop and explain in the report why the task needs them, so a person can open the issue.

The area owners at the bottom of `CODEOWNERS` (`tests/`, `dashboard/`, `providers/`) are not on this list: those entries route review to the area's maintainer and need no issue first. `tests/contributing-owner-paths.test.mjs` fails when this list and `CODEOWNERS` disagree.

## Quick Start

1. For a new feature, a new mode or command, or an architecture change, open an issue to discuss your idea (see [Before Submitting a PR](#before-submitting-a-pr))
2. Fork the repo
3. Create a branch (`git checkout -b feature/my-feature`)
4. Make your changes
5. Test with a fresh clone (see [docs/SETUP.md](docs/SETUP.md))
6. Commit and push
7. Open a Pull Request, referencing the issue if you opened one

## What to Contribute

**Good first contributions:**
- Add companies to `templates/portals.example.yml`
- Translate modes to other languages
- Improve documentation
- Add example CVs for different roles (in `examples/`)
- Report bugs via [Issues](https://github.com/career-ops-hq/career-ops/issues)

**Bigger contributions:**
- New evaluation dimensions or scoring logic
- Dashboard TUI features (in `dashboard/`)
- New skill modes (in `modes/`)
- Script improvements (`.mjs` utilities)

### Claiming a good first issue

Comment `/assign` on any [`good first issue`](https://github.com/career-ops-hq/career-ops/contribute) and it's yours: no waiting for a maintainer. How it stays fair:

- **Claims free up on their own.** After 7 quiet days (with a friendly ping at day 3) the issue goes back to the window, so nothing stays stuck. `/extend` restarts the clock, no questions asked; `/unassign` lets go cleanly. An open PR always pauses the clock.
- **Reserved for newcomers.** Good-first-issues are for contributors with fewer than 3 merged PRs here (`first-timers-only` means exactly that: your very first), one at a time, so a first-time contributor always has a way in. Past that stage? [`help wanted`](https://github.com/career-ops-hq/career-ops/issues?q=is%3Aissue+is%3Aopen+label%3A%22help+wanted%22) is your board.
- **No claim needed to contribute.** A PR straight onto any unassigned issue is always welcome.

## The contribution ladder

There's a clear path here, written down in one place: [GOVERNANCE.md](GOVERNANCE.md#contributor-ladder). We credit contributors publicly, and the [`help wanted`](https://github.com/career-ops-hq/career-ops/issues?q=is%3Aissue+is%3Aopen+label%3A%22help+wanted%22) board is open to everyone.

## Adopting an abandoned PR

Life happens: a PR gets a review, the author moves on, and useful work strands at 80% done. We don't let a bot bury it, and we don't let it rot. Instead you get one clear date:

1. **Two weeks of silence** after we asked for changes (a month for a draft), and a maintainer posts a single note on the PR with a date: two weeks from that note, or three weeks if you have fewer than three merged PRs here. The PR gets the `adoption/notice` label.
2. **Any comment or push from you before that date** stops the clock. Nothing else is needed: the label comes off within a day, and the count starts again, from zero, only if the PR goes quiet again.
3. **Only after the date**, a maintainer (never a bot) looks at your PR on its own and decides whether to close it. A close always comes with thanks, and it is about time, not about the quality of your work. If the work is close to done, they open a companion issue labeled **`adoptable`**, pointing at the branch and listing what's left to do. A closed PR can be reopened: comment on it, or open a new PR from the same branch.

PRs already in the earlier two-step ladder (`adoption/track`, `adoption/pinged`, `adoption/warned`) finish on that ladder. Nothing that waits on us counts as silence: a review we owe, a promise we made in the thread, or CI that is broken for everyone.

**Adopting one** is one of the highest-value first contributions you can make: the diff is mostly done, the review is already written, and the remaining work is scoped. Open a *new* PR that carries the original commits (git preserves the author's credit), or add a `Co-authored-by:` trailer for them. Both of you end up credited: the original author for the work, you for landing it.

**If you're the original author coming back**: the work stays yours to reclaim at any point before someone else finishes it. Just say so on the issue. Any comment or push from you at any step stops the clock.

## Someone else's open PR stays theirs

The ladder above is for work that has been **abandoned**. An open PR with an author still around is a different thing, and the line matters.

**Please don't open a PR that re-resolves someone else's conflict.** Pointing out on the thread that a PR has gone into conflict is genuinely useful. Rebasing it onto a branch of your own and opening a replacement is not, however cleanly the merge is done: landing that replacement closes the original, and the author is left with a `closed` PR where their `merged` should have been. That badge is most of what a contributor takes away from a project, and it isn't ours to reassign.

If the conflict came from something **we** merged and resolving it is mechanical, the fix is ours: we rebase the author's own branch (that is what "Allow edits by maintainers" is for), run the suite, and leave their PR and their authorship untouched. If the two changes really collide, only the author can say how theirs should fit, so we ask them to rebase and help on the diff if they want it. Conflicts from anywhere else, the author rebases whenever they're ready. Nobody is on a clock for any of this.

This applies to automation as well. A bot opening replacement PRs on other people's branches is doing the same thing at higher volume, and automated triage posted into someone else's thread ("don't merge both", "treat #X as the primary") reads as a project decision to the person who has been waiting on one. Merge calls are the maintainers' to make. The `depends-on` check stays inside that line: it reports an order the PR author declared in their own body, and whether that dependency is still open. The ordering stays the author's, and the merge call stays the maintainers'. Automated agents may comment only on pull requests their operator authored; automated comments on other people's PRs are minimized as off-topic. Reviews you write yourself, under your own name, are welcome on any PR.

**The project's own automation is the exception, and it is narrow.** Everything it writes in a thread comes from a bot account, so you can always tell it from a person, and it never decides anything about your PR. It may:

- post one acknowledgment on each PR: it is in the queue and a maintainer will read it by hand;
- add and remove the labels that show where a PR stands;
- approve the CI run of a first-time contributor when the change touches no workflows and no dependencies;
- run the policy check that holds a PR until a maintainer decides on it;
- mark a PR as stale after 30 days of silence, without ever closing it.

It never merges, closes, requests changes, picks between two PRs or says which one goes first. Those calls are the maintainers', one PR at a time or in a batch a maintainer reviews. Anything posted under a maintainer's own name was approved by that maintainer before it went out, even when a tool drafted it.

Improvements that go *beyond* resolving the conflict are welcome, just not stapled onto another person's PR: raise them in the thread and let the author decide, or open your own PR once theirs has landed.

## Scope: the core vs. the shared layer

career-ops core is **local-first and human-in-the-loop** by design — it runs on your machine and drafts applications for *you* to review and submit. Centralized infrastructure — hosted job aggregation, a shared matching service, proxies or Workers run by the project or by a licensed operator on its behalf — is **not part of the core**: it's heavier than a free local tool should carry, and it's where the project is headed as a *separate, opt-in service*. See the direction here: **[Where career-ops is going](https://github.com/career-ops-hq/career-ops/discussions/904)**.

Rule of thumb before you build: **provider modules, languages, CLI support (and running in an assistant that has its own computer), modes on the core path, dashboard, docs and fixes → the core.** Bigger centralized or automation ideas (a hosted layer, auto-apply, scraping infrastructure) → **start in that discussion**, so we can route them together instead of a large PR that can't merge.

### First-party and official surfaces

Two words in this document mean different things.

**First-party** means the project designs it and its code lives in this repository under MIT. How listings are indexed and ranked, and the rights in MANIFESTO.md, are set here in the open and changed here in the open.

**Official** means a surface someone operates for you. Running infrastructure costs money this project does not have, so an operating entity may be licensed under TRADEMARK.md to run an official surface and pay for it. A licensed operator is bound by the nine rights in MANIFESTO.md, may not paywall or degrade what the open core already does, holds a licence that reverts on change of control, and is disclosed by name wherever it operates.

The opt-in shared listings layer is first-party and free: nobody pays to appear in it and nobody can buy position. A hosted web experience is first-party code that an official operator runs for people who would rather not run it themselves.

**Parity.** Anyone can self-host this code with their own AI provider. A hosted service may offer less than the open core does, and often will: a local install can run plugins, reach your own files, and use the model you choose. What a hosted service may not do is offer **more**. Nothing reaches a hosted user that a self-hosting user cannot reach. Convenience is not a feature: paying for inference so you do not have to is a service, not a capability. If an outside contract would ever force an exception, it is stated here before it ships, not after.

### What belongs in core (the parallel-feature test)

career-ops says yes to a lot: providers, languages, CLI support, fixes. Where we are deliberately picky is **parallel features**: things adjacent to the job-search path that would each be useful on their own. Every merged feature is a promise to maintain it forever (docs, tests, agent context, upgrade paths), so "is it well built?" is not the bar. Before proposing one, run it through the four questions we use ourselves:

1. **Is it on the core path?** The core path is: discover postings, evaluate, tailor, apply, track, close the loop. Infrastructure that strengthens that path is core even when invisible (dedup, atomic writes, the transition ledger). A feature that lives *next to* the path (contact management, calendaring, note-taking) starts as a plugin.
2. **Who pays the maintenance?** A feature that solves one workflow brilliantly but adds surface for everyone (a new data file, a new script, a new mode) needs either demonstrated demand (issues from several people, not one) or a plugin home.
3. **Plugin-first, with graduation.** Adjacent features start as plugins (see [docs/PLUGINS.md](docs/PLUGINS.md)): you own the release cycle, we list it in the registry. If a plugin earns real adoption, we will consider graduating it into core. Evidence-based promotion, not gatekeeping: it is how WordPress runs feature-projects.
4. **Does it match the project's shape?** A mode or API that breaks established patterns creates cognitive load for every future user and contributor, even when it works. Expect us to ask for the spelling that matches the codebase before the merge.

Failing one of these is a routing, not a rejection. Open the issue first and we will tell you which door fits: core, plugin, or separate project. The plugin registry gives real distribution, and an idea that is wrong for core today can still be the most useful thing you ship.

## Source Indexing Policy

career-ops reads job listings from public sources: ATSes, job boards, company career pages, talent networks. This policy is the single bar every source meets, whoever proposes it — including operators submitting their own board. We don't judge a source's business model; we judge its data. These rules are the [CareerOps Manifesto](MANIFESTO.md) applied to sources.

1. **What gets indexed.** Any source whose listings are real, attributed to an identifiable employer, and free for candidates to read and apply to. Manifesto right 4 — *"You never pay"* — applies to sources too: a source that paywalls listings or applications for candidates doesn't get indexed, whatever else it does.

2. **Canonical URL.** Each listing carries the shortest verifiable path to the employer the source exposes (the ATS or direct application URL when available). The source's own page may travel as secondary attribution.

3. **Paid placement doesn't reach the candidate.** Promoted content cannot buy position in career-ops. In the local core, ranking happens on each user's machine. When a user opts into the shared listings layer, scoring happens on the server, because scoring one CV against millions of listings is not work a laptop can do: the client sends a vector derived from the user's CV, never the CV itself, and the server returns listings with their scores. What is sent is stated at the moment of the opt-in. The scoring function is published and deterministic, so anyone can recompute a score and check it. Providers traverse their source's complete inventory, and the maintainer audits sources for response bias (API totals vs site totals, page distribution). career-ops itself carries no sponsored placements of any kind. This is manifesto right 8, "Your agent works for you. Not for a platform, not for an employer," enforced at the data layer.

4. **Indexing is not endorsement, and distribution is not owed.** Presence in the registry places listings in front of the installed base (as of August 2026, a single network's launch post drove 15,626 unique machines to clone the repo in a day). Real, measurable, channel-dependent, and no source is owed placement, traffic, or permanence. Sources are listed with their operator declared. The operator is whoever decides that the listings are in the registry and benefits from their being there, not the software that hosts them: a company whose job board runs on an applicant tracking system is the operator of that board, and the system is not; a job board or a talent network is the operator of everything it lists. No single operator may exceed 40% of the registry. The cap exists so that no one who benefits from being listed can fill the registry. The share of each hosting system is published as well: it says how much the registry depends on one system, and it carries no cap while the registry is being filled. Both figures are published, with their date, on the status page of the shared listings layer from the day that layer is running. Sponsoring the project changes neither count. If this definition changes, the change is published here with its date and the reason. The project's own aggregation layer is not a source and does not count toward this cap (see rule 5).

5. **The aggregation layer belongs to the project.** A provider reads its own source. Cross-source aggregation, ranking, matching and the registry are the project's own and are never delegated to a source. They are first-party wherever they run: on your machine in the local core, or in the opt-in shared layer the project governs (see "First-party and official surfaces").

6. **Read what is public, and say who is reading.** career-ops reads postings in two places, and they are not the same thing.

   *On your machine.* A provider reads a posting on the job seeker's own machine so that person can understand it and, if it fits, apply on the employer's own page (rule 2). It builds no index and republishes nothing: what it reads is kept only in the user's own files.

   *In the shared listings layer.* The project's aggregation layer (rule 5) does build an index: it reads the public job pages of employers and serves, to any agent that asks, a card for each posting: its title, the employer, where the job is and whether it is remote, hybrid or on site, the salary when the posting states one, the date it was posted, and the link to the employer's own page. It does not serve or republish the text of the posting; to read it, a person goes to the employer. It keeps a private working copy of that text while the posting is published and for 90 days after, and uses it only to derive the fields of the card and other closed facts about the posting, such as its level, its work mode or its salary. To derive them, it may send the text, without email addresses, phone numbers or links, to an outside AI model provider that processes it for the project under a data processing agreement and does not train on it. When an employer asks not to be read, the copy of its postings is deleted; the facts already derived from them are kept, with the employer's name, to study the job market. The layer is not a visitor and does not claim to be one. It does not treat a source's `robots.txt` as a gate; this is what it does instead. It reads only public job pages, and nothing behind a login. Every request says who it is, with a user agent that links to this policy, which says what it is and how to ask not to be read. It makes one request at a time to a host, at least a second apart, and keeps to a `Crawl-delay` or a `Retry-After` the host states. Every listing it serves links straight to the employer's own page (rule 2), and the layer adds no tracking of its own. An employer that asks not to be read is removed and stays removed, also when its postings would reach the layer through a job board.

   Three things stay a stop in both places: content behind a login or a user account (LinkedIn and the like); anything that needs a CAPTCHA solved; and a source whose operator asks career-ops not to read it, which is removed ([open an issue](https://github.com/career-ops-hq/career-ops/issues/new) to ask). Until 2026-11-08 a `Disallow` covering the listing paths was a stop; the [Source Indexing Log](docs/SOURCE_INDEXING_LOG.md#rule-6-changed-2026-11-08) records why that changed, and [what changed on 2026-11-12](docs/SOURCE_INDEXING_LOG.md#rules-4-and-6-changed-2026-11-12).

To see how the rules have actually been applied, read the [Source Indexing Log](docs/SOURCE_INDEXING_LOG.md): one entry per listed source, with what was checked and how.

To propose a source (yours or anyone's): [open a source proposal](https://github.com/career-ops-hq/career-ops/issues/new?template=source-proposal.yml) walking through these six rules. A direct PR with the provider is welcome too: the same six rules apply before merge. Operator declarations are verified out-of-band before listing — a contact reachable at the source's own domain, or equivalent proof of domain control. Operators proposing their own board are welcome — that's what rule-based gates are for.

## Guidelines

- Keep modes language-agnostic when possible (Claude handles both EN and ES)
- Scripts should handle missing files gracefully (check `existsSync` before `readFileSync`)
- Dashboard changes require a build (`npm run build:dashboard`) — test with real data before submitting
- Changes to `dashboard/` or `templates/states.yml` need `go test ./...` run from `dashboard/`: CI runs it on every pull request, and it is the only check that the dashboard accepts every state in `templates/states.yml`; `node test-all.mjs` does not run it
- Don't commit personal data (cv.md, profile.yml, applications.md, reports/)
- An English doc change and its mechanical updates to the languages that already have that file go in the same PR, not one PR per language. A new language or market mode stays its own PR, since it usually brings prompts and core changes of its own.

### Hosted model endpoints in the budget guide

`openai-eval.mjs` already works with any OpenAI-compatible endpoint, so an entry in `docs/RUNNING_ON_A_BUDGET.md` is documentation, not a recommendation. Listing is free, every entry has the same format, and position cannot be bought: new entries go at the end of the list, in the order they are merged. Sponsorship is separate and always labeled. It never appears in that guide and never changes an entry.

An entry needs all of these:

1. **Someone answers for it.** The service names the company or person that runs it, and has public terms and a privacy policy. Link both.
2. **The access is explained.** A public page says where the models come from: its own hardware, a named hosting provider, or the model provider's official API under terms that allow reselling it. Shared or pooled accounts and resold personal subscriptions do not qualify.
3. **The user knows where the CV goes.** The entry says that the CV and the job description leave the machine, and who receives them.
4. **No referral links or codes.** If you work for the service, say so in the PR.

Entries already in the guide have 30 days to meet this list. One that does not is removed, with the reason in the PR.

## What we do NOT accept

- **PRs that read behind a login or solve CAPTCHAs** (LinkedIn and other signed-in platforms). A provider reads what any visitor sees without signing in, so one person can decide whether to apply there (Source Indexing Policy, rule 6).
- **PRs that enable auto-submitting applications** without human review. career-ops is a decision-support tool, not a spam bot.
- **PRs that add external API dependencies** without prior discussion in an issue.
- **Feature PRs against bundled plugins** (`plugins/apify`, `plugins/gmail`, `plugins/notion`). Bundled plugins are stable *reference seeds* — to extend one, publish your own `career-ops-plugin-<id>` and we'll register it as the maintained successor that takes precedence once installed (see [docs/PLUGINS.md](docs/PLUGINS.md)). Bundled plugins only take security/compat fixes.
- **PRs that add centralized or hosted infrastructure to the core** (proxies, aggregation services, shared Workers). That's the separate opt-in service, not the open-core — bring it to the [direction discussion](https://github.com/career-ops-hq/career-ops/discussions/904) first.
- **Universal aggregation indexes as a dependency** — integrating a single third-party service that unifies listings across many sources into one pipe career-ops reads from. Reading individual boards where employers post is exactly what `providers/` is for and stays welcome; the *unified offers-aggregation layer itself* is first-party, the same boundary that keeps the web experience first-party ([#904](https://github.com/career-ops-hq/career-ops/discussions/904) / [#156](https://github.com/career-ops-hq/career-ops/discussions/156)). This boundary applies to the plugin registry as well as core.
- **Integrations that send your data to a third-party service** — providers or sync features that require a third-party account or push your CV, pipeline, or notes out to an external service. career-ops is local-first and zero-keys: your job-search data stays on your machine unless you opt into a first-party shared surface, and what leaves is stated at that opt-in. Reading *public* job-listing APIs locally is welcome (that's how the built-in providers work); routing your personal data through someone else's service is not. A user who chooses to run career-ops in a cloud assistant keeps their files on that provider's computer; the guide says so before the install step.
- **Integrations whose primary consumer is a third-party product or service** — a module, contract or adapter whose main caller is someone else's product (a bot, a SaaS, an external orchestrator) belongs in a plugin or a separate project, never in core, even when the code itself is generic. Making career-ops run inside an assistant that has its own computer and terminal (dots, Grok Bot, Muse: [docs/CLOUD_ASSISTANTS.md](docs/CLOUD_ASSISTANTS.md)) is not this case: it is support for one more place to run, like a CLI, so guides and compatibility fixes that keep the same `AGENTS.md`, modes and scripts belong in core. A module, skill package or adapter made for one of those products is still a plugin. The project's own first-party surfaces are the exception: the official web experience and the opt-in shared service described in [#904](https://github.com/career-ops-hq/career-ops/discussions/904) and [#156](https://github.com/career-ops-hq/career-ops/discussions/156) are designed and governed by the project, are always opt-in, and are run either by the project or by an operator licensed under TRADEMARK.md and disclosed by name. The client code that talks to them lands here as a first-party change; the infrastructure they run on does not (see Scope). See "First-party and official surfaces" above.
- **PRs that add third-party hosted entry-points or service badges to the README** — links or embeds that route users' resumes or job data through a service that is not one of the project's own. The README stays to surfaces the project governs. The official online experience is first-party and stays so; who runs it is disclosed under TRADEMARK.md (see [The Vision](https://github.com/career-ops-hq/career-ops/discussions/156)). Projects built on career-ops are welcome — share them in the [Discord](https://discord.gg/8pRpHETxa4) or Discussions, just not on the front page.
- **PRs containing personal data** (real CVs, emails, phone numbers). Use `examples/` with fictional data instead.

## Development

```bash
# Scripts
npm run doctor                # Setup validation
node verify-pipeline.mjs     # Health check
node cv-sync-check.mjs        # Config check

# Dashboard
npm run build:dashboard       # go build with platform-correct binary name
npm run serve:dashboard       # launch the TUI against the repo root
(cd dashboard && go test ./...)  # Go tests; CI runs them next to test-all

# Tests
node test-all.mjs             # Full suite — run before pushing/opening a PR
node test-all.mjs --quick     # Full suite, skipping the dashboard build
node test-all.mjs --only providers/themuse   # Run just one provider's test(s)
node test-all.mjs --quick --jobs 4           # Run at most 4 test files at a time
```

**The test files under `tests/` run in parallel**, one process each, as many at
a time as the machine has CPUs, and the inline sections of `test-all.mjs` run
alongside them in one of those slots. `--jobs N` changes that for one run and
`CAREER_OPS_TEST_JOBS=N` for a machine; `1` runs everything one after another
in a single process. The log comes out in the same order either way. If a test
passes alone and fails in a full run (or the reverse), rerun with `--jobs 1`
and see "Parallel runs" in [`tests/README.md`](tests/README.md) for what a
suite may not rely on.

**Any new test belongs in its own file** under `tests/`, not as a numbered
section inside `test-all.mjs`. Anything matching `tests/**/*.test.mjs` is
auto-discovered, so there is nothing to register and no section number to pick.
A new file also collides with nobody: several contributors adding sections to
`test-all.mjs` at the same time all edit its final lines, and each merge forces
a rebase on the rest. A bug class that already has a contract suite is the
exception: add a row to that suite's table instead. "Adding a test" in
[`tests/README.md`](tests/README.md#adding-a-test) lists them.

**Adding a scanner provider?** See
[`providers/ADDING_A_PROVIDER.md`](providers/ADDING_A_PROVIDER.md) — the full
contract, the mandatory guards, and what `tests/providers/{name}.test.mjs`
must cover.

**Adding a test for the web app:** web suites live under `web/tests/`. A suite
that covers one module mirrors that module's path below `web/src/` and takes its
name (`src/lib/clean-chips.mjs` → `tests/lib/clean-chips.test.mjs`); a suite that
pins a behaviour across modules is named for the behaviour instead, which is what
roughly half of `web/tests/` does. `web/`'s own `npm test` glob-discovers them
either way, so no registration is needed there either — but keep them out of
`web/src/` (Next.js scans that tree) and write them as `.mjs`, since there is no
TypeScript loader for `node --test`. `web/README.md` has the detail;
`tests/web-test-layout.test.mjs` enforces the *discovery* half on every PR — that
the glob reaches every suite on disk and that `web/`'s engines floor can run it.
The naming is a convention, not a checked contract.

**`--only` is a dev convenience, not a PR gate:** it runs *only* the discovered
`tests/` files matching the given substring and skips every inline core
section (syntax, scripts, dashboard, data contract, personal data, paths,
etc.). A green `--only` run is **not** a green suite — always run the full
`node test-all.mjs` before pushing.

**A test that needs a real Chromium or a TeX engine** skips (or warns) where
the tool is missing, and the `test` CI job installs neither. Declare the tool so
that CI still runs it: call `toolRequired('browser')` in a node:test `skip`
condition (from `tests/required-tools.mjs`), or `toolUnavailable('browser', …)`
in place of `warn()` (from `tests/helpers.mjs`); `'latex'` for a TeX engine. The
`tool-suites` CI job runs `node test-all.mjs --needs browser,latex` in the
cv-visual Docker image, where a missing tool fails the run instead of skipping
it.
`tests/required-tools-declared.test.mjs` fails a suite that launches Chromium
without declaring it.

### Optional pre-commit hook

`npm run hooks:install` points this clone's `core.hooksPath` at `.githooks/`.
If `core.hooksPath` already names another directory, the install stops rather
than switch those hooks off; `npm run hooks:install -- --force` replaces it and
prints the command that restores the old value. An install that fails leaves
the clone's `core.hooksPath` as it was. After a successful install, every
`git commit` runs a few checks that take about two seconds in total:

| Check | What fails it |
|---|---|
| `paths` | A staged user-layer file (the list `no-user-data.yml` blocks), a CV or resume at the repo root, or a `.env` file |
| `secrets` | A common credential format (GitHub, AWS, Anthropic, OpenAI, OpenRouter, Google, Slack, Stripe or npm token, or a private key) on an added line |
| `whitespace` | `git diff --cached --check`, skipping Markdown, where two trailing spaces are a line break |
| `gofmt` | An unformatted staged `dashboard/*.go` file. Skipped when `gofmt` is not on `PATH` |
| `coverage` | `validate-system-paths-coverage.mjs` |
| `lint` | `npm run lint`, when a `.mjs` file is staged. The hook names the failing files; run `npm run lint` for the errors. It reads the working tree, so an unstaged fix can hide a syntax error in the staged copy |

If `node` is not on `PATH`, the hook prints a warning and lets the commit
through with no checks run. A Git GUI can have a different `PATH` from your
shell.

The hook is opt-in, and `npm install` never enables it. CI runs `lint`,
`coverage`, `gofmt` (through the dashboard's Go tests) and the user-layer part
of `paths` (`no-user-data.yml`, which includes a root `.env`) on every PR. CI
does not scan for secrets, whitespace errors, a root-level CV, or an
environment file under any other name (`.env.local`, `config/.env`). Only the
hook catches those, so a commit made with `--no-verify` reaches the PR
unchecked for them.
`CAREER_OPS_HOOK_SKIP=lint,coverage
git commit …` skips the named checks for one commit, and `git commit
--no-verify` skips all of them. For a test that has to hold a fake key, end the
line with `pragma: allowlist secret`.

To turn the hook off again, run `git config --unset core.hooksPath`. If the
hook still runs, `git config --show-scope --get core.hooksPath` shows where
the setting comes from. For `global`, either unset it there with
`git config --global --unset core.hooksPath`, or keep it and switch it off in
this clone with `git config core.hooksPath /dev/null`, which points git at a
directory with no hooks in it. `git config --unset core.hooksPath` undoes that
override. For `worktree`, run `git config --worktree --unset core.hooksPath`
in that worktree, then check again: the clone's own value, if any, applies next.

### Recommended git settings

None of these is required. Each one saves time on a repository that merges
as often as this one:

```bash
git config rerere.enabled true          # replay a conflict resolution you already made
git config merge.conflictStyle zdiff3   # show the common ancestor in conflict markers (git 2.35+)
git config fetch.prune true             # drop remote branches deleted upstream
git config core.longpaths true          # Windows only: allow paths over 260 characters
```

Add `--global` to apply a setting to every repository on your machine.

### Checking translated mode structure

Run `node i18n-drift.mjs --lang tr` (repeat `--lang` for several languages),
or omit `--lang` to check every locale. `--json` emits machine-readable results;
`--summary` prints language totals. The checker runs offline with Node alone and
reports drift without failing; `--fail-under N` is the opt-in exception, exiting
1 when any selected locale's coverage is below N%, for a CI gate you configure.
It checks existing mode files, including nested interview modes, and files
promised in each locale's README. Languages shipping only the core subset are
not penalized for modes they have not translated.

Coverage compares Markdown heading levels and order, not translated words or
prose. Fenced examples and comments are excluded. Missing structural slots are
listed with canonical names and line numbers; when several alignments are
possible, the report lists candidate locations instead of claiming which title
is absent. **100% is structural coverage, not proof of translation completeness**:
an unrelated section with the same shape can hide an omission. Translation
review and the separate evaluation-template parity checks still apply.

## Brand and Trademark

Contributions to the codebase are governed by the MIT [LICENSE](LICENSE).
Data contributed to `employers/` is licensed under CC BY 4.0, and you also allow the maintainer to distribute it under ODbL 1.0 or CC0. See [employers/README.md](employers/README.md) for the format and the contribution manifest.
The "career-ops" name itself is governed by [TRADEMARK.md](TRADEMARK.md).
If you fork the project for commercial use, you're welcome to do so
under MIT — please give it your own product name and follow the
trademark policy regarding commercial naming and endorsement claims.

## Need Help?

- [Join the Discord](https://discord.gg/8pRpHETxa4) — fastest way to get answers and connect with other contributors
- [Open an issue](https://github.com/career-ops-hq/career-ops/issues)
- [Read the architecture docs](docs/ARCHITECTURE.md)
