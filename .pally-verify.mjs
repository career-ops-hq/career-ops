import { readFileSync, writeFileSync } from 'node:fs';

function patch(path, find, replace) {
  const s = readFileSync(path, 'utf8');
  const parts = s.split(find);
  if (parts.length !== 2) throw new Error(`${path}: expected exactly one match, got ${parts.length - 1}`);
  writeFileSync(path, parts[0] + replace + parts[1]);
}

patch(
  'docs/SUPPORTED_JOB_BOARDS.md',
  'There is no posting date. An unknown company answers HTTP 410 and fails the entry.',
  'There is no posting date. `is_remote_job: true` sets `workplaceType: \'remote\'` for `workplace_filter`; `is_remote_job: false` or a missing flag stays unknown. An unknown company answers HTTP 410 and fails the entry.',
);
