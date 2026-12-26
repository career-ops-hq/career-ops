// Re-key data/contacts.tsv rows when the tracker row they point at is removed.
//
// Column 8 of a contact row is the tracker number (`-` for none). contacts.tsv
// is an update-in-place store, so the cell is rewritten rather than appended.
import { existsSync, readFileSync } from 'fs';
import { replaceUserFile } from '../tracker-utils.mjs';
import { withPipelineLock } from '../pipeline-lock.mjs';

/**
 * @param {string} contactsPath
 * @param {Array<{from: number, to: number}>} moves
 * @param {{live?: Set<number>}|Set<number>} [options]
 * @returns {Promise<{moved: number}>}
 */
export async function rekeyContacts(contactsPath, moves, options = {}) {
  const live = options instanceof Set ? options : options?.live;
  const target = new Map();
  for (const { from, to } of moves) {
    if (Number.isInteger(from) && Number.isInteger(to) && from !== to && !(live && live.has(from))) {
      target.set(String(from), String(to));
    }
  }
  if (target.size === 0 || !existsSync(contactsPath)) return { moved: 0 };
  // One batch can hold a chain (#12 -> #9 and #9 -> #7): send each contact to
  // the row that finally kept its place, stopping at any live application.
  const finalOf = (key) => {
    const seen = new Set([key]);
    let current = key;
    while (target.has(current) && !(live && live.has(Number(current)))) {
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
      const keyNum = /^\d+$/.test(key) ? Number(key) : NaN;
      if (cells.length < 8 || (live && !Number.isNaN(keyNum) && live.has(keyNum))) return line;
      const next = target.has(key) ? finalOf(key) : undefined;
      if (next === undefined) return line;
      cells[7] = next;
      moved++;
      return cells.join('\t');
    });
    // A symlinked contacts.tsv is a user's link to a private copy: write through
    // it and keep its mode instead of replacing the link with a fresh file
    // (#9765).
    if (moved > 0) replaceUserFile(contactsPath, out.join('\n'), { requireWritable: false });
    return { moved };
  });
}
