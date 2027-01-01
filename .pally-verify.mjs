import { readFileSync, writeFileSync } from 'node:fs';

function patch(path, find, replace) {
  const s = readFileSync(path, 'utf8');
  const parts = s.split(find);
  if (parts.length !== 2) throw new Error(`${path}: expected exactly one match, got ${parts.length - 1}`);
  writeFileSync(path, parts[0] + replace + parts[1]);
}

patch(
  'tests/manatal-workplace-type.test.mjs',
  "  location_display: 'Limassol, Cyprus',\n  is_remote: null,\n  ...extra,\n",
  "  location_display: 'Limassol, Cyprus',\n  ...extra,\n",
);

patch(
  'docs/SUPPORTED_JOB_BOARDS.md',
  'A posting flagged `is_remote` gets `Remote` added to its location.',
  'A posting flagged `is_remote` gets `Remote` added to its location; `is_remote: true` also sets `workplaceType: \'remote\'` for `workplace_filter`, while `is_remote: false`, `null` or a missing flag leaves it unknown.',
);
