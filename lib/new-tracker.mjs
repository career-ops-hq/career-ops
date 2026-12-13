/**
 * The content of a tracker created from nothing, the one skeleton every
 * creator writes (doctor --init-templates, merge-tracker.mjs,
 * import-tracker.mjs). It carries the URL column so posting-URL dedup works
 * from the first merge; a tracker created without it fell back to fuzzy
 * company+role matching until someone ran `merge-tracker.mjs --backfill-urls`.
 * No imports: doctor.mjs loads this before dependencies are installed.
 */
export const NEW_TRACKER_CONTENT = [
  '# Applications Tracker',
  '',
  '| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |',
  '|---|------|---------|------|-------|--------|-----|--------|-------|-----|',
  '',
].join('\n');
