// @ts-check
// The candidate segment of a tailored CV's file name: lowercase ASCII words
// joined by dashes. Accents and letters NFKD leaves whole (ø, ß, ł) are folded
// through asciiFold, so "José Müller" is "jose-muller", not "jos-m-ller".
// A name with no Latin letters at all falls back to "candidate" instead of
// leaving an empty segment ("cv--007-...").
import { asciiFold } from './ascii-fold.mjs';

/**
 * @param {unknown} name
 * @returns {string}
 */
export function candidateFileSlug(name) {
  return asciiFold(name).replace(/ /g, '-') || 'candidate';
}
