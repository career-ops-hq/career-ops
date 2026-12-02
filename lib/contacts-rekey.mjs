// Re-key data/contacts.tsv rows when the tracker row they point at is removed.
//
// Column 8 of a contact row is the tracker number (`-` for none). contacts.tsv
// is an update-in-place store, so the cell is rewritten rather than appended.
import { existsSync, readFileSync } from 'fs';
import { writeFileAtomic } from '../tracker-utils.mjs';
import { withPipelineLock } from '../pipeline-lock.mjs';

/**
 * @param {string} contactsPath
 * @param {Array<{from: number, to: number}>} moves
 * @returns {Promise<{moved: number}>}
 */
export async function rekeyContacts(contactsPath, moves) {
  const target = new Map();
  for (const { from, to } of moves) {
    if (Number.isInteger(from) && Number.isInteger(to) && from !== to) target.set(String(from), String(to));
  }
  if (target.size === 0 || !existsSync(contactsPath)) return { moved: 0 };
  // One batch can hold a chain (#12 -> #9 and #9 -> #7): send each contact to
  // the row that finally kept its place.
  const finalOf = (key) => {
    const seen = new Set([key]);
    let current = key;
    while (target.has(current)) {
      const next = target.get(current);
      if (seen.has(next)) break;
      seen.add(next);
      current = next;
    }
    return current;
  };
  // Read and rewrite under the same lock contact-extract takes, so a contact
  // saved at the same moment is not overwritten by this rewrite.
  return withPipelineLock(contactsPath, () => {
    const existing = readFileSync(contactsPath, 'utf8');
    let moved = 0;
    const out = existing.split('\n').map((line) => {
      if (!line || line.startsWith('#')) return line;
      const cells = line.split('\t');
      const key = (cells[7] ?? '').trim();
      const next = target.has(key) ? finalOf(key) : undefined;
      if (cells.length < 8 || next === undefined) return line;
      cells[7] = next;
      moved++;
      return cells.join('\t');
    });
    if (moved > 0) writeFileAtomic(contactsPath, out.join('\n'));
    return { moved };
  });
}
