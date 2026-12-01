// Re-key data/contacts.tsv rows when the tracker row they point at is removed.
//
// Column 8 of a contact row is the tracker number (`-` for none). contacts.tsv
// is an update-in-place store, so the cell is rewritten rather than appended.
import { existsSync, readFileSync } from 'fs';
import { writeFileAtomic } from '../tracker-utils.mjs';

/**
 * @param {string} contactsPath
 * @param {Array<{from: number, to: number}>} moves
 * @returns {{moved: number}}
 */
export function rekeyContacts(contactsPath, moves) {
  const target = new Map();
  for (const { from, to } of moves) {
    if (Number.isInteger(from) && Number.isInteger(to) && from !== to) target.set(String(from), String(to));
  }
  if (target.size === 0 || !existsSync(contactsPath)) return { moved: 0 };
  const existing = readFileSync(contactsPath, 'utf8');
  let moved = 0;
  const out = existing.split('\n').map((line) => {
    if (!line || line.startsWith('#')) return line;
    const cells = line.split('\t');
    const next = target.get((cells[7] ?? '').trim());
    if (cells.length < 8 || next === undefined) return line;
    cells[7] = next;
    moved++;
    return cells.join('\t');
  });
  if (moved > 0) writeFileAtomic(contactsPath, out.join('\n'));
  return { moved };
}
