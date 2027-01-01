import { readFileSync, writeFileSync } from 'node:fs';

function patch(path, find, replace) {
  const s = readFileSync(path, 'utf8');
  const parts = s.split(find);
  if (parts.length !== 2) throw new Error(`${path}: expected exactly one match, got ${parts.length - 1}`);
  writeFileSync(path, parts[0] + replace + parts[1]);
}

patch(
  'docs/SUPPORTED_JOB_BOARDS.md',
  'The list has no description, and `salary_pretty` is free text so salary is left unset. An unknown slug is HTTP 422 and fails the entry.',
  'The list has no description, and `salary_pretty` is free text so salary is left unset. `remoteness_pretty` sets `workplaceType` for `workplace_filter`: `Remote` → `\'remote\'`, `Hybrid` → `\'hybrid\'`; `No remote`, unknown labels and a missing value stay unknown. Note that with the default `include_unknown`, a remote-only filter now rejects the newly classified Hybrid postings that previously passed as unknown. An unknown slug is HTTP 422 and fails the entry.',
);
