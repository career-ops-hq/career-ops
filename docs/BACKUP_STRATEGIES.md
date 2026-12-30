# Backing up your career-ops data

Your CV, tracker, reports, generated PDFs and `portals.yml` live only on the machine
you run career-ops on. They are git-ignored on purpose, so pushing the project does not
save them, and `node update-system.mjs` does not either. If the laptop dies, or a
[web session's VM expires](SETUP.md#browser-only--claude-code-on-the-web), they are gone.

There is no single right backup tool, so this page covers three patterns. All three
start from the same step: put your data in its own folder.

> Never back up personal data to a public place. A GitHub fork of this repository is
> always public, and so is everything you commit and push to it.

---

## Step 0: move your data into its own folder (data root)

By default your files sit inside the checkout, mixed in with code. career-ops can read
and write all of them from a separate folder instead (see
[External Data Directory](../README.md#external-data-directory-optional) and
[`DATA_CONTRACT.md`](../DATA_CONTRACT.md#custom-data-directory)). Code, `modes/` and
`node_modules/` stay in the checkout; everything in the User Layer moves, with one
exception: `config/local-paths.txt`, if you have one, stays in the checkout because
`update-system.mjs` reads it from there. It is not in the data root, so keep a copy of it
with your backup.

The same applies to any agent-tool files that are still in the checkout rather than the data
root (`.claude/settings.json`, `.claude/hooks/`, `opencode.json`, `plugins.local/`,
`plugins.lock`): `backup.mjs` reads them only from the data root, so copy them separately.

Once your data is in one folder, backing it up is one path, and none of the patterns
below have to know which files under the checkout are yours.

Use a folder **outside** the checkout, for example `~/career-data`:

```bash
cd ~/career-ops
dest="$HOME/career-data"

(
  # Refuse to merge into a folder that already has files in it.
  if [ -e "$dest" ] && [ -n "$(ls -A "$dest")" ]; then
    echo "Stopping: $dest already exists and is not empty." >&2
    exit 1
  fi
  # Move the User Layer files and folders you actually have, skipping any that
  # don't exist. Stop at the first move that fails.
  for p in .env cv.md article-digest.md voice-dna.md portals.yml \
           data reports output jds interview-prep documents writing-samples \
           config/profile.yml config/cv-facts.json config/benchmarks.yml config/plugins.yml \
           modes/_profile.md modes/_custom.md modes/_brief.md batch/tracker-additions; do
    [ -e "$p" ] || continue
    mkdir -p "$dest/$(dirname "$p")" && mv "$p" "$dest/$p" || exit 1
  done
  mkdir -p "$dest/config" "$dest/modes" "$dest/batch"
) && {
  # Moving whole folders also took their tracked scaffolds (.gitkeep, README.md).
  # Those are system files; put them back in the checkout.
  git ls-files --deleted -z | xargs -0 git checkout --

  # Only now point career-ops at the new folder (the marker file is git-ignored).
  echo "$dest" > .career-ops-data
  node doctor.mjs
  git status
}
```

If the block stops, career-ops still reads from the checkout, because the marker file was
not written. Move back anything it already moved into `~/career-data`, fix the cause, and
run it again.

`doctor.mjs` should report nothing missing; if it lists a file, it is still in the
checkout or was never created. `git status` should be clean: your files are no longer
in the checkout, and the scaffolds are back where they were.

You can use `export CAREER_OPS_ROOT=~/career-data` instead of the marker file
(`CAREER_OPS_DATA_DIR` is an alias for it). Either variable takes precedence over the
marker. The marker works without editing your shell profile, and every script and agent
mode picks it up.

---

## The built-in script: `node backup.mjs`

For a plain copy to a folder, career-ops ships a script. You choose where it goes: any
folder with `--dest`, or a cloud drive with `--provider` (Google Drive, Dropbox, OneDrive or
iCloud Drive; it copies into `Backups/career-ops` underneath the drive folder). It skips
unchanged files and never deletes anything in the backup:

```bash
node backup.mjs --dest ~/Backups/career-ops --dry-run   # print counts and bytes that would be copied (no file list)
node backup.mjs --dest ~/Backups/career-ops             # run it
node backup.mjs --provider google-drive                 # or a signed-in cloud drive (creates Backups/career-ops in it)
```

It copies what the updater treats as yours (`USER_PATHS` in `update-system.mjs`) and `config/benchmarks.yml`. It leaves out `config/cv-facts.json`, `config/system-overlay.txt`, pending rows in `batch/tracker-additions/` and a tracker kept at the data root, and says so when it finds one; [SCRIPTS.md](SCRIPTS.md#backupmjs) has the reasons. The files that hold other people's contact details (`data/Connections.csv`, `data/contacts.tsv`, `data/reply-candidates.json`, `data/references.md` (including consent records), `output/contacts.vcf` (and any other `.vcf` file)) are
left out unless you add `--include-contacts`. A default backup to a fresh destination has no `data/references.md` (or its case and editor-name variants) or consent records to restore. The built-in backup recognizes only that canonical path, so keep any other copy, such as `data/references-copy.md`, outside the backed-up tree. Subsequent default runs do not delete a list previously copied with `--include-contacts`; that retained copy remains restorable and may contain stale consent. Reconfirm consent after any restore; keep a separate protected copy if you need recovery. `--include-contacts` includes all of these contact files and is refused with `--provider` or with a `--dest` inside a provider folder at its default location (a sync client would upload them). If you want that anyway, add `--allow-synced-contacts` to say the contact files may be uploaded; the run still prints a warning. A synced folder moved elsewhere is not detected, so keep contact exports out of any synced folder. The backup includes your agent-tool settings (`.claude/`, `opencode.json`, `plugins.local/`), which can
hold API tokens, so back up to a place only you can read. When the destination is inside a recognized
sync folder (including every `--provider` destination) these are left out and the run says so. Claude Code's auto-memory for the
checkout (`~/.claude/projects/<checkout>/memory/`: your saved preferences and corrections) sits outside your data folder, so it is
copied only when you add `--include-claude-memory` (or `--claude-memory-dir <dir>` when Claude Code keeps it somewhere else), into `claude-memory/` in the backup. Several signed-in accounts are
handled with `--account`; see
[SCRIPTS.md](SCRIPTS.md#backupmjs). It keeps no history, so it protects against a lost
machine, not against a mistaken edit. Use Pattern 1 or 3 below when you want to go back to
an earlier version. The script is on-demand; schedule it with
[the same tools as scans](AUTOMATION.md) if you want it recurring.

---

## Pattern 1: a private Git repository (recommended)

Versioned history, works across machines, and you already have Git.

```bash
cd ~/career-data
git init -b main
# Keep your API keys out of Git: they live in this folder's .env.
printf '\n.env\n' >> .gitignore
git check-ignore -q -- .env || exit 1
# Keep referee details out of Git, including private remote history.
printf '\n/data/**/*[rR][eE][fF][eE][rR][eE][nN][cC][eE][sS]*\n' >> .gitignore
git check-ignore -q -- data/references.md || exit 1
tracked=$(git ls-files) || exit 1
if echo "$tracked" | grep -i 'references' >/dev/null; then
  echo 'Stop: a reference list or copy is already tracked; resolve this before pushing.' >&2
  exit 1
fi
git add -A
# A nested .gitignore can re-include a copy, so re-check what is staged.
staged=$(git diff --cached --name-only --diff-filter=d) || exit 1
if echo "$staged" | grep -i 'references' >/dev/null; then
  git reset -q
  echo 'Stop: a reference list or copy is staged; remove it from the data folder before pushing.' >&2
  exit 1
fi
# Check what you staged for API keys and tokens. No output means nothing was found.
git grep --cached -nE 'sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{30,}|AKIA[0-9A-Z]{16}|PRIVATE KEY-----'
git commit -m "career-ops data"
gh repo create career-data --private --source . --push
gh repo view career-data --json visibility -q .visibility   # must print PRIVATE
```

Adding an ignore rule never removes tracked files or copies from existing Git history. If the check above finds any, stop before pushing and handle removal and any remote-history cleanup separately; do not assume a new ignore rule undoes disclosure.

The data folder is its own repository, so career-ops's `.gitignore` does not apply to it
and `git add -A` picks up everything. That is the reason for Step 0: if you instead make a
second repository over the checkout, the project's `.gitignore` silently skips `cv.md`,
`data/` and `reports/`, and the backup looks fine but holds none of your data.

To back up later:

```bash
cd ~/career-data && git add -A && staged=$(git diff --cached --name-only --diff-filter=d) && ! echo "$staged" | grep -i 'references' >/dev/null && git commit -m "backup $(date +%F)" && git push
```

To schedule that, use the same tools as [scheduled scans](AUTOMATION.md) (cron, launchd,
Task Scheduler) with the command above. In a crontab, `%` has a special meaning, so escape
it as `\%`:

```bash
0 20 * * * cd ~/career-data && git add -A && staged=$(git diff --cached --name-only --diff-filter=d) && ! echo "$staged" | grep -i 'references' >/dev/null && git commit -q -m "backup $(date +\%F)" && git push -q
```

**On a new machine** (or at the start of a cloud session):

```bash
git clone https://github.com/career-ops-hq/career-ops.git ~/career-ops
gh repo clone career-data ~/career-data
cd ~/career-ops && npm install && npx playwright install chromium
echo "$HOME/career-data" > .career-ops-data
cp -n .env.example ~/career-data/.env   # the backup leaves .env out; -n keeps one you already filled in
node doctor.mjs
```

The repository holds no `.env`, so the clone arrives without your API keys. Copy them back
into `~/career-data/.env` from wherever you keep them safe, such as a password manager.

The code is a fresh clone, so `node update-system.mjs` keeps working normally. Your data
never passes through it.

In a [web session](SETUP.md#browser-only--claude-code-on-the-web), the VM starts fresh
every time, so clone the data repository at the start and push before you finish. The
session's GitHub access must include the data repository.

Keep secrets out of it. Your API keys sit in the data folder's `.env`, which is where
career-ops reads them, so the first block adds it to the folder's own `.gitignore` before
the first `git add -A`. The `git grep --cached` line checks what you staged before
anything is committed or pushed. Run it again after `git add -A` whenever
you add files you did not write yourself. The later backup commands stop without committing
if any staged path that still exists contains `references` (deleting a file is allowed), anywhere in the repository (the check is deliberately
broad, so a harmless file with that word in its name also stops it); if that happens, run
`git status`, then move a referee copy out of the folder, or rename a harmless file, and unstage it.

If `~/career-data` was already a repository before your `.env` moved into it, open its
`.gitignore` and add `.env` on a line of its own before you move the file. A global ignore
rule is not enough, since a clone on another machine does not have it. Then stop tracking
any copy Git already has:

```bash
cd ~/career-data
if git check-ignore -q --no-index -- .env; then
  git rm --cached --ignore-unmatch .env && git add .gitignore && git status --short
else
  echo 'Stop: .gitignore does not ignore .env yet.' >&2
fi
```

The block checks that `.gitignore` ignores `.env` before `git rm` runs. If it prints the
stop message, something cancels the rule, such as a later `!.env` line: fix `.gitignore`
and run the block again. If `git rm` fails, the block stops there: fix what it reports
before you go on, or the next commit keeps your keys. Otherwise the status should show
`.gitignore` staged, `D  .env` if Git was tracking the file, and nothing else staged. Then
commit:

```bash
git commit -m "Ignore .env"
```

`git rm --cached` keeps the file on disk but leaves earlier commits untouched. If any
earlier commit holds `.env`, pushed or not, its keys are in that history and the next push
sends them: revoke them with each provider and issue new ones before you push.

---

## Pattern 2: sync to a cloud drive with rclone

For Google Drive, Dropbox, OneDrive, S3 and many others, without Git.
[rclone](https://rclone.org) copies a folder to any of them, and its `crypt` remote
encrypts file names and contents before they leave your machine.

```bash
rclone config                         # create a remote, e.g. "gdrive"; optionally a crypt remote on top
rclone sync ~/career-data gdrive:career-data --exclude .env --exclude '/data/**[rR][eE][fF][eE][rR][eE][nN][cC][eE][sS]*' --exclude '/data/**[rR][eE][fF][eE][rR][eE][nN][cC][eE][sS]*/**' --progress
```

`--exclude .env` stops later syncs from uploading the file, but it does not delete a copy an
earlier sync already put on the remote: `rclone sync` leaves excluded files alone there.
Delete it with `rclone deletefile gdrive:career-data/.env`, and if that remote is not a
`crypt` remote, revoke the keys with each provider and issue new ones.

`rclone sync` makes the destination match the source, deletions included. Run it in the
same direction every time, and use `rclone copy` if you would rather never delete on the
remote. To restore, swap the arguments: `rclone copy gdrive:career-data ~/career-data`.
The remote holds no `.env`, so put your keys back in `~/career-data/.env` yourself, as in
Pattern 1.

The example excludes the reference list and consent records, including hidden copies, editor wrappers and backup suffixes such as `.bak`, `.orig`, `.old` and `.save` (also repeated suffixes and case variants). These deliberately broad filename patterns can exclude unrelated files containing `references` anywhere in their name (for example `references-guide.md`); review the exclusions before use. Remove that exclusion only after explicitly choosing to copy third-party details to that destination; encryption alone is not an inclusion decision. An exclusion does not remove copies already uploaded: manage those separately through the provider. Apply the same exclusion to any scheduled sync.

There is no history: a file you damage today is synced over tomorrow's copy. Turn on your
provider's version history, or combine this with Pattern 3.

---

## Pattern 3: encrypted snapshots with restic

For an external drive or any storage you don't fully trust.
[restic](https://restic.net) keeps encrypted, deduplicated snapshots, so you can go back to
any earlier day.

```bash
restic -r /Volumes/Backup/career-data init         # choose a password and store it safely
restic -r /Volumes/Backup/career-data backup ~/career-data --exclude '**/data/**/*[rR][eE][fF][eE][rR][eE][nN][cC][eE][sS]*'
restic -r /Volumes/Backup/career-data snapshots
restic -r /Volumes/Backup/career-data restore latest --target ~/restore
```

`restore` recreates the folder's full original path inside the target directory, so
find `career-data` under `~/restore` and move it into place afterwards.

Snapshots include the folder's `.env`, encrypted with the rest, so a restore brings back
the API keys you had on that day. If you have rotated a key since, keep your current `.env`
when you move the restored folder into place.

If you already run a restic command from an earlier version of this guide, replace it with the command above before you create `data/references.md`; snapshots already written keep any earlier copy. The default example uses the same broad, case-insensitive `references` substring pattern to exclude the list, hidden copies, editor wrappers and backup suffixes. Remove the exclusion only after explicitly choosing to include them in that repository; encryption does not replace that choice. Existing snapshots may already contain the list, so a new exclusion does not remove historical copies.

restic also writes to S3, Backblaze B2, SFTP and rclone remotes. If you lose the password,
the backup cannot be read.

---

## What to check, whichever pattern you use

- **Reconfirm restored reference consent.** Before running Apply, change restored `yes` values to `ask-first` in the stored list; preserve explicit `no` values. Only mark a row `yes` again after the candidate reconfirms current consent; a historical `yes` never overrides a later withdrawal. Keep the list excluded from Git and sync by default, and back it up separately only by explicit choice.
- **Restore once before you rely on it.** Restore into a scratch folder, point
  `CAREER_OPS_ROOT` at it, and run `node doctor.mjs`.
- **Nothing personal in the checkout.** After Step 0, `git status` in `~/career-ops`
  should show no personal files, and nothing you push from the checkout contains them.
- **Updates are unaffected.** `node update-system.mjs` only touches the System Layer in the
  checkout. Your data root is outside it.
