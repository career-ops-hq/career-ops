// @ts-check
// The candidate segment of a tailored CV's file name: lowercase ASCII words
// joined by dashes. Accents and letters NFKD leaves whole (ø, ß, ł) are folded
// through asciiFold, so "José Müller" is "jose-muller", not "jos-m-ller".
// A name with no Latin letters at all falls back to "candidate" instead of
// leaving an empty segment ("cv--007-...").
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { asciiFold } from './ascii-fold.mjs';

/**
 * @param {unknown} name
 * @returns {string}
 */
export function candidateFileSlug(name) {
  return asciiFold(name).replace(/ /g, '-') || 'candidate';
}

/**
 * The candidate segment this tool used before the fold: lowercased, with
 * everything outside `[a-z0-9]` collapsed to a dash, so "José Müller" was
 * "jos-m-ller". Kept only to find an artifact written under the old name.
 *
 * It keeps `main`'s `|| 'candidate'` fallback too: a name with no Latin letters
 * produced `cv-candidate-007-acme.html` before the fold, so the legacy stem has
 * to fall back the same way to find that file.
 *
 * @param {unknown} name
 * @returns {string}
 */
export function legacyCandidateFileSlug(name) {
  return String(name ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '') || 'candidate';
}

/**
 * The file-name stem for this report's tailored CV.
 *
 * The name is folded now, so a CV tailored before the fold sits under a
 * different stem. Writing the folded stem would leave that file in place and
 * put a second copy of the same contact details beside it, without the mode
 * the user set on the first one (a restricted `0600` CV becomes a readable
 * `0644` one). So the artifact that already exists keeps its name and is
 * replaced in place (#8903 review).
 *
 * @param {{candidateName: unknown, legacyName: unknown, reportFilename: string, outputDir: string, exists?: (path: string) => boolean}} options
 * @returns {{stem: string, reusedLegacy: boolean}}
 */
export function artifactStemFor({ candidateName, legacyName, reportFilename, outputDir, exists = existsSync }) {
  const report = String(reportFilename ?? '').replace(/\.md$/i, '');
  const current = `cv-${candidateFileSlug(candidateName)}-${report}`;
  const legacy = `cv-${legacyCandidateFileSlug(legacyName)}-${report}`;
  if (legacy !== current && !exists(join(outputDir, `${current}.html`)) && exists(join(outputDir, `${legacy}.html`))) {
    return { stem: legacy, reusedLegacy: true };
  }
  return { stem: current, reusedLegacy: false };
}
