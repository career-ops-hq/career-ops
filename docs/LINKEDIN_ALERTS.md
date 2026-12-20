# LinkedIn job alerts

LinkedIn sends job alerts to your inbox. CareerOps can add those jobs to `data/pipeline.md`. You save the email as a file. CareerOps does not open LinkedIn.

The 15-minute worker from option B in [docs/AUTOMATION.md](AUTOMATION.md) reads the folder. A plain `scan.mjs` schedule does not. Running one saved job by hand does not either.

Each job is stored as `https://www.linkedin.com/jobs/view/{id}`. A job already in the pipeline or the tracker is skipped.

## Save the email in a folder

This path has no password and no API key.

1. Create `data/linkedin-alerts` in your CareerOps data root.
2. In your mail app, write each message to a temporary name that does not end in `.eml`, `.txt`, or `.mbox`, such as `alert.eml.part`. When the write finishes, rename it to one of those three endings. A file already named `draft.eml` can be imported before the write finishes.
3. Run `node linkedin-watch.mjs` once to confirm a job lands in the pipeline. `--dir` points at another folder. `--json` prints the result as JSON. `--dry-run` prints the count and writes nothing.
4. Install the 15-minute worker if you have not already. macOS and Linux use `sh web/scripts/install-scan-schedule.sh`. Windows uses `powershell.exe -NoProfile -ExecutionPolicy Bypass -File web/scripts/install-scan-schedule.ps1`. The steps are in [docs/AUTOMATION.md](AUTOMATION.md).

An imported file moves to `data/linkedin-alerts/imported/`. A file over 2,000,000 characters stays where it is, and so does a file that cannot be read. The command names that file.

## Feed a public jobs watch into the same inbox

For a personal search, the same worker accepts files ending in `.tensorust.ndjson`.
It imports new LinkedIn job events, ignores baseline snapshots and updates, and
checks the job ID against both the pipeline and tracker. A malformed event leaves
the whole file in place for correction. Other NDJSON files are ignored.

To poll hourly on macOS or Linux, save this as `$HOME/poll-jobs.sh`. Set `dir`
to your alert folder. Replace `us-software-jobs` with your public watch ID if needed.

```sh
#!/bin/sh
set -eu
dir="$HOME/career-ops/data/linkedin-alerts"
watch=us-software-jobs
tmp=$(mktemp "$dir/watch.XXXXXXXX")
trap 'rm -f "$tmp"' EXIT
curl -fsS --max-time 45 --max-filesize 2000000 \
  "https://tools.tensorust.com/watches/$watch?format=ndjson&kind=new" -o "$tmp"
if [ -s "$tmp" ]; then
  mv "$tmp" "$tmp.tensorust.ndjson"
fi
```

Run `sh "$HOME/poll-jobs.sh"` once, then `node linkedin-watch.mjs --dry-run`.
To keep it running, add this line to your crontab with `crontab -e` and enable
the 15-minute worker in step 4. Remove the crontab entry to stop downloading.

```cron
10 * * * * sh "$HOME/poll-jobs.sh"
```

Keep cron failure notifications enabled. If curl reports error 63 (file too
large), the temporary file is discarded and nothing reaches the worker. Before
the 24-hour window rolls over, download the same URL outside the inbox with a
larger limit you can safely store. Split the completed download on whole lines
with `split -l 1 -a 4 jobs.ndjson job-`. After splitting finishes, rename each
part under 2,000,000 bytes with a unique `.tensorust.ndjson` suffix and move
it into the inbox. Keep the original until the parts are archived. For any
single oversized event, copy its public job URL into a plain text alert instead.
Choose a narrower public watch if the feed keeps exceeding the limit.

If the worker reports a scan history write failure, check the history file
permissions and available disk space. The next poll retries the pending batch
and skips jobs already saved to the pipeline.

Only this script contacts Tensorust. The request contains the public watch ID
and feed filters. Your CV, pipeline and tracker stay local. The free personal
feed covers the last 24 hours, so a longer gap can miss jobs. Commercial
redistribution requires a separate [license and audience reporting](https://tools.tensorust.com/commercial).

## What this does not do

CareerOps does not log into LinkedIn, does not open LinkedIn search, and does not send messages.
