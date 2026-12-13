import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { artifactStemFor, candidateFileSlug, legacyCandidateFileSlug } from '../lib/candidate-slug.mjs';

test('candidateFileSlug folds accents and letters NFKD leaves whole', () => {
  assert.equal(candidateFileSlug('José Müller'), 'jose-muller');
  assert.equal(candidateFileSlug('Søren Łukasz'), 'soren-lukasz');
  assert.equal(candidateFileSlug('Nguyễn Văn An'), 'nguyen-van-an');
  assert.equal(candidateFileSlug('Jane Q. Smith'), 'jane-q-smith');
});
test('candidateFileSlug falls back when no Latin letter is left', () => {
  assert.equal(candidateFileSlug('李 雷'), 'candidate');
  assert.equal(candidateFileSlug(''), 'candidate');
  assert.equal(candidateFileSlug(undefined), 'candidate');
});
test('openai-tailor builds the CV file name through candidateFileSlug', () => {
  const src = readFileSync(new URL('../openai-tailor.mjs', import.meta.url), 'utf8');
  // main reads the name from profile.yml into rawName, so the fold is applied
  // there; the helper keeps the "candidate" fallback main had.
  assert.match(src, /const candidateName = candidateFileSlug\(rawName\)/);
});

test('legacyCandidateFileSlug keeps the name the tool wrote before the fold', () => {
  assert.equal(legacyCandidateFileSlug('José Müller'), 'jos-m-ller');
  assert.equal(legacyCandidateFileSlug('Jane Q. Smith'), 'jane-q-smith');
  // main's own slug fell back to "candidate", so the pre-fold file it wrote for
  // a name with no Latin letters is cv-candidate-<report>.html.
  assert.equal(legacyCandidateFileSlug('李 雷'), 'candidate');
  assert.equal(legacyCandidateFileSlug(''), 'candidate');
  assert.equal(legacyCandidateFileSlug(undefined), 'candidate');
});

test('a re-tailor reuses the artifact this report already has', () => {
  const output = mkdtempSync(join(tmpdir(), 'slug-'));
  try {
    mkdirSync(output, { recursive: true });
    const legacy = join(output, 'cv-jos-m-ller-007-acme.html');
    writeFileSync(legacy, '<html>restricted</html>');
    chmodSync(legacy, 0o600);

    const reused = artifactStemFor({
      candidateName: 'José Müller',
      legacyName: 'José Müller',
      reportFilename: '007-acme.md',
      outputDir: output,
    });
    assert.equal(reused.stem, 'cv-jos-m-ller-007-acme');
    assert.equal(reused.reusedLegacy, true);
    assert.ok(existsSync(join(output, `${reused.stem}.html`)));

    // Writing the reused path replaces the restricted file in place, so the
    // wider copy the fold would have created never appears and the mode holds.
    writeFileSync(join(output, `${reused.stem}.html`), '<html>restricted again</html>');
    // Windows has no POSIX mode bits: chmod there only toggles the read-only
    // flag, so the exact 0600 assertion can only be made on POSIX.
    if (process.platform !== 'win32') assert.equal(statSync(legacy).mode & 0o777, 0o600);
    assert.ok(!existsSync(join(output, 'cv-jose-muller-007-acme.html')), 'a second artifact was written beside the restricted one');

    // Nothing written yet: the folded name is the one to use.
    const fresh = artifactStemFor({
      candidateName: 'José Müller',
      legacyName: 'José Müller',
      reportFilename: '008-beta.md',
      outputDir: output,
    });
    assert.equal(fresh.stem, 'cv-jose-muller-008-beta');
    assert.equal(fresh.reusedLegacy, false);
  } finally {
    rmSync(output, { recursive: true, force: true });
  }
});

test('openai-tailor picks the artifact stem through artifactStemFor', () => {
  const src = readFileSync(new URL('../openai-tailor.mjs', import.meta.url), 'utf8');
  assert.match(src, /artifactStemFor\(\{/);
  assert.match(src, /legacyName: rawName/);
});
