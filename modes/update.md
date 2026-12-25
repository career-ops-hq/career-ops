# Mode: update — Interactive System Update

When the user runs `/career-ops update`, execute this interactive update flow.

## Step 1 — Check for Updates

Resolve `UPDATE_CHANNEL` once using the updater's channel precedence: an explicit `--channel VALUE` or `--channel=VALUE` wins over `CAREER_OPS_UPDATE_CHANNEL`; if neither is set, use `release`. Accept only `release` or `main`. If an explicit channel has no value, or the selected value is invalid, stop and ask the user to correct it before check, fetch, or apply. Do not silently substitute `release`. Keep this same validated value for check, preview, and apply.

Run `node update-system.mjs check --force --channel "$UPDATE_CHANNEL"` and parse the JSON output. `--force` because the user asked: a release they said no to earlier is shown too.

**When the user asks for the latest `main` instead of the release** (checkout only; a plugin install refuses), run `node update-system.mjs check --force --channel main` instead, so an up-to-date release cannot end the flow, and follow Steps 2 to 4 with `main` as the target: Step 2 fetches `main` instead of the release tag, and Step 4 runs `node update-system.mjs apply --channel main --confirm` after the user confirms. The `check` without `--channel main` reports releases only, never commits merged to `main` between them. Following `main` is a one-off: the choice is not saved, and the session-start check still looks only at releases, so staying on `main` means running this flow again.

- If `up-to-date`: Tell the user "career-ops is up to date (v{version})." and stop. When `web.status` is `stale`, say instead: "The core is up to date (v{version}), but the web UI (`web/`) is at v{web.local} and {web.ref} ships v{web.remote}. A plain update doesn't change `web/`." Then ask: "Update the web UI too? It replaces `web/` as one unit, reinstalls and rebuilds it, and restarts the dashboard service if it is running." Only on an explicit yes to that question, follow **Web UI update** below; otherwise stop.
- If `offline`: Tell the user "Cannot reach GitHub to check for updates. Try again later." and stop. If the JSON carries a `detail` field, show it verbatim after that sentence: it is a fixed-English diagnostic naming what failed (for example `ENOENT` when curl is not installed, or a proxy or TLS error), and that is what the user needs to fix it.
- If `no-remote-version`: Tell the user "Couldn't determine the latest career-ops release right now. Try again later." and stop.
- If `managed-by-plugin`: career-ops runs as a Claude Code plugin, and `apply` and `rollback` refuse. Tell the user that Claude updates the plugin: from the career-ops entry under `/plugin` → **Installed** (**Update now**), or, for a plugin added in Claude desktop, with **Check for updates** under **Customize → Plugins**. Stop.
- If `worktree-without-main`: Tell the user:
  > "This is a linked git worktree on branch '{worktree_branch}', and no checkout has 'main' checked out, so there is no main checkout to update. Check out main in your main checkout and re-run, or set CAREER_OPS_UPDATE_IN_WORKTREE=1 to update this worktree's branch instead."
  (If the JSON carries a `detail` field, show it verbatim). Stop the workflow here — do not proceed with preview, baseline, or apply against this worktree.
- If `update-available`: Continue to Step 2. When `web.status` is `stale`, tell the user that a plain update leaves `web/` at v{web.local}, behind the v{web.remote} that {web.ref} ships, and that Step 4 asks whether to update it too.

### Target Checkout Resolution

From a linked git worktree (an agent session's default layout), `update-system.mjs` redirects `check`, `apply`, and `rollback` to the checkout with `main`. The interactive preview (Step 2), baseline (Step 4.1), and validation checks (Step 4.6) must run in that same target checkout (`TARGET_DIR`), rather than against the calling worktree:

1. If `CAREER_OPS_UPDATE_IN_WORKTREE=1`, `TARGET_DIR=.` (the update stays in this worktree).
2. Otherwise, check whether the current directory is a linked git worktree (e.g. `git rev-parse --git-dir` and `git rev-parse --git-common-dir` resolve to different directories):
   - If not a linked worktree (or if this worktree itself has `main` checked out), `TARGET_DIR=.`.
   - If in a linked worktree, find the worktree path that has `branch refs/heads/main` from `git worktree list --porcelain`. That path is `TARGET_DIR`.
   - If no checkout has `main` checked out (or the target checkout does not exist), stop the workflow with the message from Step 1 (`worktree-without-main`) and do not run preview, baseline, or validation against the wrong worktree.

After an update applied that way, suggest `git merge main` in the worktree.

## Step 2 — Show What Changed

Show the user what will change: the release `apply` installs, `career-ops-v{remote}` (or `main` when updating with `--channel main`). Run all fetch and preview commands in the target checkout (`TARGET_DIR`):

```bash
git -C "$TARGET_DIR" fetch https://github.com/career-ops-hq/career-ops.git {target_ref} || {
  echo "Failed to fetch latest changes. Cannot generate an accurate diff preview."
  exit 1
}
```

where `{target_ref}` is `main` when `UPDATE_CHANNEL=main`, or `career-ops-v{remote}` when `UPDATE_CHANNEL=release`.

If the fetch fails, stop Step 2 and tell the user you couldn't preview the changes — don't proceed with a stale `FETCH_HEAD`.

Record the commit this preview shows, so Step 4 can tell whether the target moved before it installs anything:

```bash
PREVIEW_SHA=$(git -C "$TARGET_DIR" rev-parse "FETCH_HEAD^{commit}")
```

Then, only if the fetch succeeded, for each System Layer file category show a summary against the target checkout's HEAD:

```bash
git -C "$TARGET_DIR" diff HEAD..FETCH_HEAD --stat -- modes/ CLAUDE.md AGENTS.md '*.mjs' batch/ dashboard/ templates/ docs/ VERSION DATA_CONTRACT.md
```

Present to the user as a clear summary:

> **Update available: v{local} → v{remote}**
>
> **Changes summary:**
> - Modes: {N} files changed (list which ones)
> - Scripts: {N} files changed
> - Dashboard: {N} files changed
> - Templates: {N} files changed
> - Other: {N} files changed
>
> **Changelog:**
> [Render in {language.output}: {changelog from update-system.mjs check output}]
>
> Your personal files (CV, profile, tracker, reports) will NOT be touched.

`changelog` can come back empty, either because the release carries no notes or because the check resolved the version without reading the releases API. Do not render the **Changelog:** line when that happens — a lone `> **Changelog:**` with nothing under it reads as a failure, and nothing failed. Use this in place of those two lines:

> **Changelog:** not available for v{remote}. The release notes are at https://github.com/career-ops-hq/career-ops/releases

If the user wants details on specific files, show the actual diff for those files using `git -C "$TARGET_DIR" diff HEAD..FETCH_HEAD -- {path}`.

## Step 3 — Compatibility Check

Before applying, check if the update might affect the user's customizations:

1. **Read `modes/_profile.md`** (if it exists)
2. **Diff `modes/_shared.md`**: Run `git -C "$TARGET_DIR" diff HEAD..FETCH_HEAD -- modes/_shared.md`
3. **Check for archetype changes**: If `_shared.md` has changes in the "Archetype Detection" section, and `_profile.md` references archetype names, warn the user:
   > "⚠️ The scoring system or archetypes were updated. Your customizations in `_profile.md` may reference outdated archetype names. I'll review them after the update."
4. **Check for scoring changes**: If the "Scoring System" section changed, note it:
   > "ℹ️ The scoring system was updated. Scores in future evaluations may differ slightly from previous ones."
5. **Check for new mode files**: If new modes were added (files in `modes/` in FETCH_HEAD that don't exist in `TARGET_DIR`), mention them:
   > "✨ New modes available: {list}. Run `/career-ops` to see all commands."

## Step 4 — Confirm and Apply

Ask the user for confirmation:
> "Ready to update. Apply changes? (This can be rolled back with `/career-ops update rollback`)"

If yes, and `web.status` was `stale`, ask a second, separate question: "Also update the web UI (`web/`) to v{web.remote}? It replaces `web/` as one unit (local changes under `web/` make it wait), reinstalls and rebuilds it, and restarts the dashboard service if it is running." Add `--include-web` to the command in step 3 only on an explicit yes to this question, and only after the user confirms that no dashboard they started by hand is running (**Web UI update** → step 2). A yes to the core update is not a yes for `web/`.

Then:
0. **Pin the install to the previewed commit.** `apply` fetches the target again, so without a pin it could install a newer commit than Step 2 showed. Pass the commit from Step 2 as `--expect-sha`. `apply` pins its own fetch once and refuses, before changing any file, when that commit differs.
1. Capture the target checkout's current commit as a run-specific pre-update baseline before apply runs:
   ```bash
   PRE_UPDATE_REF=$(git -C "$TARGET_DIR" rev-parse HEAD)
   ```
   Don't rely on `backup-pre-update-{local}` alone — `update-system.mjs apply` reuses that branch if it already exists, so it may point at an older snapshot. In a linked worktree, capturing `HEAD` in the calling worktree records the feature branch rather than the `main` checkout that `apply` updates.
2. **Save local CLAUDE.md additions.** CLAUDE.md is a system file. When this install has changed it, `apply` keeps the local version by default: it lists CLAUDE.md under "Keeping your versions" and writes `CLAUDE.md.bak`. It replaces CLAUDE.md with the two-line template (`@AGENTS.md` + the local-additions comment) only with `--force`, or when it does not see the change as a local edit. Before applying, read the current CLAUDE.md in `TARGET_DIR` and save everything after that two-line header, so step 4 can put it back if apply replaced the file. If CLAUDE.md has nothing beyond the two-line header, note that there is nothing to restore.
3. Run `node update-system.mjs apply --confirm --channel "$UPDATE_CHANNEL" --expect-sha "$PREVIEW_SHA"`, capturing its exit code without stopping on failure yet — the restore in step 4 must run either way. The `--confirm` flag is required so scheduled checks can never install files silently. (From a linked worktree, `update-system.mjs apply` automatically redirects execution to `TARGET_DIR`).
4. **Restore local CLAUDE.md additions if apply removed them**, whether step 3 succeeded or failed. Re-read CLAUDE.md in `TARGET_DIR`. If the content saved in step 2 is still in it, which is the default because `apply` kept your version, leave the file as it is: appending the content again would duplicate it, and every later update would add another copy. Only if the saved content is missing, append it after the two-line header.
5. Now check the exit code captured in step 3:
   - Whatever the exit code, if `--include-web` was given and the output says `The updater that started this run predates --include-web`: the run updated the core but left `web/` as it is, because the updater that started it did not know the flag; the one it installed does. Tell the user, and run the same command once more, `node update-system.mjs apply --include-web --confirm --channel "$UPDATE_CHANNEL" --expect-sha "$PREVIEW_SHA"` (their yes covers this second run). Check CLAUDE.md after it as step 4 does, then read that run's exit code here instead. Do this before steps 6 to 8. The second run makes a backup of its own, but `rollback` still goes back to the one from before the first run (Step 5.1).
   - Exit code `4` (only with `--include-web`) is not a failed update: the core update was applied, and only the `web/` part did not complete. Read the output for which:
     - The core was committed, unless the output says `Update applied but NOT committed`: then it is only staged (a non-default branch without `--commit-on-branch`), and step 8 relays that block in full instead of the success line.
     - `web/ was not updated` or `web/ update failed and was undone`: `web/` is as it was. With `the target's updater predates --include-web`, running the command again changes nothing: the release being installed cannot update `web/`, and `docs/SCRIPTS.md` → update:check has the manual steps. `web/ updated:` followed by a dashboard service that could not be started again: `web/` *was* updated, and only the restart failed; say that, not that `web/` was not updated.
     - `web/ is updated and committed, but its update journal could not be removed`: `web/` *was* updated, but the journal left behind makes `apply` and `rollback` refuse until it is cleared. Say that, explain that `node update-system.mjs recover-web` keeps the new `web/` and only cleans up, and run it only on an explicit yes; then continue with steps 6 to 8.
     - `web/ update failed and could not be undone`: `web/` is in an unknown state. Stop here, before step 6: say that `web/` could not be restored, explain what `node update-system.mjs recover-web` does (as **Web UI update** describes), and run it only on an explicit yes.
     Otherwise relay the updater's `web/` lines verbatim (the files that made it wait, the failure it undid, or the restart command), continue with steps 6 to 8, and repeat those lines in the final status.
   - If any other non-zero, treat apply as failed. Show the captured output and offer:
     > "⚠️ Update apply failed. Want me to show the full error, or try `/career-ops update rollback`?"
   - Stop the flow here if apply failed — do not run doctor, verify-pipeline, or reconciliation on a partially-applied update.
6. Run validation in the updated checkout `TARGET_DIR` (e.g. `(cd "$TARGET_DIR" && node doctor.mjs)`):
   - Run `node doctor.mjs` in `TARGET_DIR` to validate the installation.
     - If it exits with a non-zero code, treat validation as failed. Show the captured output and offer:
       > "⚠️ Validation failed after update. Want me to show the full error, or roll back with `/career-ops update rollback`?"
     - Stop the flow here if validation failed — do not run verify-pipeline, reconciliation, or show the success message.
   - Then run `node verify-pipeline.mjs` in `TARGET_DIR` (e.g. `(cd "$TARGET_DIR" && node verify-pipeline.mjs)`) to check the data layer. Show its output, but treat it as informational only — never as a gate, and never with a rollback offer.
     Reason: unlike doctor, verify-pipeline also fails on pre-existing tracker issues that have nothing to do with this update (a non-canonical status, a moved report file, a duplicate row number) — rolling back the release fixes none of those.
     If it reports errors, note them separately (e.g. "verify-pipeline also flagged N pre-existing data issue(s) — unrelated to this update, worth a look separately") and continue to Step 7 regardless of its exit code.
7. If Step 3 flagged archetype/scoring changes, reconcile `modes/_profile.md` against the new `modes/_shared.md`:
   - Read both the pre-update version (`git -C "$TARGET_DIR" show $PRE_UPDATE_REF:modes/_shared.md`) and the post-update version of `modes/_shared.md` (`$TARGET_DIR/modes/_shared.md`).
   - Extract the canonical archetype identifiers from each version (archetype headings/definitions, plus any slug/alias fields).
   - Read `modes/_profile.md` and look for tokens that match archetype names (inline text, Markdown links, YAML keys, code spans).
   - Classify each reference:
     - **Unchanged**: exact match in the new `_shared.md` → no action.
     - **Renamed**: no exact match, but a single strong fuzzy match in the new `_shared.md` (e.g. Levenshtein similarity ≥ 0.7) → offer to rename.
     - **Removed**: no match at all → offer to delete or replace.
   - When a rename or removal is detected, ask before editing:
     - For renames:
       > "Your _profile.md references archetype '{old_name}' which was renamed to '{new_name}'. Want me to update it?"
     - For removals:
       > "Your _profile.md references archetype '{old_name}' which was removed in the new _shared.md. Want me to delete the reference or replace it with another archetype?"
8. Show final status:
   > "✅ Updated to v{version}. Run `node doctor.mjs` anytime to verify setup, or `node verify-pipeline.mjs` to check your data."

   If the update was applied from a linked worktree (`TARGET_DIR` is not `.`), add: "Run `git merge main` in this worktree to bring the update into it."

   If the updater printed `Update applied but NOT committed`, relay that complete block instead
   of the plain success line: include the staged state, all three recovery options and their exact
   commands, and the `--commit-on-branch` opt-in (#3846).

If no:
1. Run `node update-system.mjs dismiss --version {remote}`
2. Tell the user they will be asked again when a newer release is out, and can run `/career-ops update` anytime to check again.

## Web UI update

When the user explicitly asks to update the web UI (`web/`), or says yes to one of the questions above:

1. Resolve `TARGET_DIR` as **Target Checkout Resolution** says, even when the check reported the core up to date and Step 2 never ran. Then preview and pin the target as Step 2 does, on the same `UPDATE_CHANNEL`: fetch `{target_ref}` in `TARGET_DIR`, record `PREVIEW_SHA`, and show what changes under `web/` (`git -C "$TARGET_DIR" diff --stat HEAD..FETCH_HEAD -- web/`). `apply` also brings the core to that target: show the core stat for the Step 2 paths too, and when it is not empty ask for the user's yes to the core changes as well. If the fetch fails, stop and say so.
2. **A dashboard started by hand.** The updater stops and restarts only the installed dashboard service; it cannot see one started by hand (`npm start` or `npm run dev` in `web/`, or `npm run ui`). Before any command that replaces `web/` (this one, `--include-web` in Step 4, or `rollback --include-web` in Step 5), ask the user to stop such a dashboard, and wait until they say it is stopped or that none is running.
3. Save the local CLAUDE.md additions as Step 4.2 does, run `node update-system.mjs apply --include-web --confirm --channel "$UPDATE_CHANNEL" --expect-sha "$PREVIEW_SHA"` capturing its exit code, and check CLAUDE.md as Step 4.4 does whatever that code is. The channel is the one the check used, so a `main` check takes `web/` from `main`, not from the release; the pin makes `apply` refuse, before changing anything, if the target moved after the preview. It also brings the core to that target; from a linked worktree it redirects to `TARGET_DIR`.

Exit code `0`: tell the user the versions it printed. Exit code `4`: read it as Step 4.5 says (`web/` deferred or undone, or updated with only the dashboard restart failing or its journal left behind) and relay the updater's `web/` lines verbatim. Whatever the exit code, if the output says `The updater that started this run predates --include-web`, the run updated the core and installed an updater that knows the flag: tell the user, and run the same command once more (their yes covers this second run; `rollback` still goes back to the backup from before the first run, as Step 5.1 says), with the same CLAUDE.md check after it. Never run it, or add `--include-web` to any command, without that explicit yes in this conversation.

If any updater command says an interrupted `web/` update was found, show that line and explain what recovery does before asking: `node update-system.mjs recover-web` either puts back the `web/` you had before the interrupted run, or, when that run had already installed and built the new `web/` (the journal's `prepared` or `done` phase), keeps the new one and only finishes cleaning up. Either way it starts the dashboard service again if that run stopped it. Run it only on an explicit yes, then offer to run the update again.

## Step 5 — Rollback (if requested)

If the user says "rollback" or runs `/career-ops update rollback`:
0. Resolve `TARGET_DIR` as **Target Checkout Resolution** says, even though Steps 1 to 4 did not run: from a linked worktree `rollback` acts on the checkout with `main`, so the comparison below must too.
1. Ask first whether to restore the web UI (`web/`) too, before anything is rolled back. The rollback restores `update-system.mjs` itself from the backup, and an updater restored from before `--include-web` cannot restore `web/` in a second command, so the choice is made once, up front. Ask only when the backup's `web/` differs from the current one: `git -C "$TARGET_DIR" diff --quiet HEAD {backup} -- web/` exits `1`. Exit `0` means they are the same, so don't ask. Any other exit is a git error, not a difference: show it to the user and stop before running rollback. `{backup}` is the branch rollback picks: of the `backup-pre-update-*` branches, newest first by the timestamp in the name, the first that has a paired `refs/backup-pre-update-target/{branch}` ref (`git -C "$TARGET_DIR" show-ref --verify --quiet refs/backup-pre-update-target/{branch}`), or the newest when none has one. When that backup is linked to an earlier one (`git -C "$TARGET_DIR" for-each-ref --format='%(refname)' refs/backup-pre-update-continues/{branch}/` names `refs/backup-pre-update-continues/{branch}/{earlier}`), rollback takes the earlier backup instead, and follows its link in turn, so it undoes the core update the user confirmed. `apply` writes the link when a run to the same target starts from the very commit an earlier run's core update made: the `--include-web` retry in Step 4.5 or **Web UI update**. Follow a link only while its `{earlier}` branch still exists (`git -C "$TARGET_DIR" show-ref --verify --quiet refs/heads/{earlier}`). When it is gone, `{backup}` is the last branch reached, as rollback itself does. A backup with no link, such as one taken after a commit of the user's, is a rollback point of its own. When no branch name carries a timestamp (only older backups), the order is by newest commit instead (`git -C "$TARGET_DIR" for-each-ref --sort=-committerdate --format='%(refname:short)' 'refs/heads/backup-pre-update-*'`), with the same paired-ref preference. Keep both sides of that comparison as commits, read before the `git diff`: `BACKUP_SHA=$(git -C "$TARGET_DIR" rev-parse --verify "{backup}^{commit}")` and `HEAD_SHA=$(git -C "$TARGET_DIR" rev-parse --verify "HEAD^{commit}")`, and run the comparison on them (`git -C "$TARGET_DIR" diff --quiet "$HEAD_SHA" "$BACKUP_SHA" -- web/`).
2. Run `node update-system.mjs rollback-pinned --include-web --confirm --expect-backup "$BACKUP_SHA" --expect-head "$HEAD_SHA"` on an explicit yes to the `web/` question (after the user confirms no dashboard started by hand is running, as **Web UI update** → step 2 says), or `node update-system.mjs rollback-pinned --expect-backup "$BACKUP_SHA" --expect-head "$HEAD_SHA"` when the answer was no or the question was not asked. Use `rollback-pinned`, never `rollback`, with these flags: from a linked worktree the rollback runs the updater in `TARGET_DIR`, which can be older than this file, and another rollback can put an older one back at any moment. An updater from before `--include-web` ignores all three flags without saying so, but does not know `rollback-pinned`: it prints a line starting `Usage: node update-system.mjs`, exits `1` and changes nothing. If you see that line, tell the user that the updater in `TARGET_DIR` does not recognize `rollback-pinned`, so it cannot be relied on to check the two commits or to restore `web/`. Offer a plain `node update-system.mjs rollback` instead (the core alone, `web/` left as it is, the backup chosen by that updater), and run it only on an explicit yes. Do not offer to update that checkout first: an update takes a backup of its own, and the rollback after it would return to the version installed now, not the one the user asked for. Run it once. The two flags make rollback act only on the backup and the current commit the question was about. If it answers `Rollback refused: the backup it would restore is now ...` or `Rollback refused: this checkout is now on ...`, an update, a rollback or a commit happened in this checkout in between and nothing was changed: go back to step 1, compare again, and ask again when the two `web/` differ.
3. If it refuses because system files it would overwrite have uncommitted changes, show the files it names and ask the user whether to commit or stash them first, or to roll back anyway. Only on an explicit "roll back anyway", run the same command with `--force` added, and tell the user the directory it printed, where it saved a copy of each of those files.
4. Show what was restored, and relay any `web/` lines verbatim. Exit code `4` means one of these, and the `web/` lines say which: `web/` was not restored (the core was rolled back); `web/` was restored but the dashboard service did not start again (say that, and relay the restart command); or the core was left as it is because the backup's updater has no `recover-web` and `web/` is not settled (relay how to retry). Exit code `1` with `the web/ step left its update journal in place`: the core was left as it is, and `web/` may be restored with its journal not yet cleared. Say that, offer `node update-system.mjs recover-web` (run it only on an explicit yes), then offer the same rollback command again, with the same two commits. If it refuses one of them (restoring or recovering `web/` can move HEAD), go back to step 1 as step 2 says.

## Rules

- NEVER auto-modify User Layer files during update (cv.md, config/profile.yml, user files in data/, reports/, output/, interview-prep/, jds/, article-digest.md, portals.yml). The only exceptions are the exact system-owned `.gitkeep` scaffolds listed in `DATA_CONTRACT.md`; user files beside them remain unchanged.
- `modes/_profile.md` is User Layer too: the compatibility check in Step 3 reads it strictly read-only
- Exception: `modes/_profile.md` may be edited **only** in Step 4.7, and **only** after the user explicitly confirms each individual rename/removal. Never batch-edit without per-change consent.
- User-specific customizations (archetypes, scoring weights, narrative) belong in `modes/_profile.md` or `config/profile.yml`, never in `modes/_shared.md`
- CLAUDE.md's local additions (everything after the two-line `@AGENTS.md` header) MUST be saved before apply and checked immediately after — on both the success AND failure path (Step 4.2, Step 4.4). Restore them only when they are no longer in CLAUDE.md. `apply` keeps a CLAUDE.md this install changed unless `--force` is given, and appending the saved content to a file that still has it duplicates the additions on every update.
- After a successful apply, `node hired-share.mjs --status` may report a hire that was never asked about, or one marked "later" more than 30 days ago. That earns **at most ONE** gentle mention of the Hired Wall, then the answer is respected — never a scheduled reminder. Cadence and wording: `modes/_community-asks.md` → "Celebrating a hire (the Hired Wall)".
- Never trim the staged-but-uncommitted notice or its recovery commands (Step 4.8).
- In a linked git worktree, `update-system.mjs` updates the checkout with `main`. Step 2 preview, Step 4.1 baseline, Step 4.6 validation and the Step 5 rollback comparison must execute in that target checkout (`TARGET_DIR`) rather than the calling worktree.
- Never add `--include-web` or run `recover-web` without the user's explicit yes in this conversation, and never in an unattended run (`modes/_shared.md` → **Unattended runs**).
- If anything goes wrong, tell the user to run `node update-system.mjs rollback`
- Keep the output concise — users don't want walls of text during an update
