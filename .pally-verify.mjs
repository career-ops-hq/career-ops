import { readFileSync, writeFileSync } from 'node:fs';

function patch(path, find, replace) {
  const s = readFileSync(path, 'utf8');
  const parts = s.split(find);
  if (parts.length !== 2) throw new Error(`${path}: expected exactly one match, got ${parts.length - 1}`);
  writeFileSync(path, parts[0] + replace + parts[1]);
}

patch(
  'providers/_types.js',
  '`isRemote`. Omitted when unknown or unspecified.',
  '`isRemote`; the one exception is an exact work-model entry a source puts\n *                               in its locations field (Instahyre\'s "Work From\n *                               Home"). Place names and free text still never\n *                               count. Omitted when unknown or unspecified.',
);
