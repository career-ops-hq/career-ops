/**
 * capture-readiness.mjs: whether a file in jds/ holds a JD that an evaluation
 * can read. Shared by prefetch-jds.mjs, which saves and skips by it, and
 * `capture-jd.mjs --find`, so both name the same copy.
 */

import { closeSync, fstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { extname, join } from 'node:path';
import { jdHtmlToText } from '../browser-extract.mjs';
import { detectNonContentMarker } from '../check-jd-archive.mjs';
import { findCaptureForUrl } from '../jd-capture.mjs';
import { isCaptchaPage } from './challenge-page.mjs';
import { isTruncatedJd } from './jd-page-fetch.mjs';
import { hasJdHeading, wordCount } from './jd-parse.mjs';

/** Whether a PDF was written to its end. */
function finishedPdf(path) {
  let fd;
  try {
    fd = openSync(path, 'r');
    const { size } = fstatSync(fd);
    const tail = Buffer.alloc(Math.min(size, 1024));
    readSync(fd, tail, 0, tail.length, size - tail.length);
    return tail.includes('%%EOF');
  } catch {
    return false;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

// The header captureBody() writes above the text of a capture.
const CAPTURE_HEADER_RE = /^# [^\n]*\n[\s\S]*?\n> Captured verbatim from [^\n]*\n+---\n/;
// A sign-in or error page is this short; a full JD may carry the same phrase.
const WALL_MAX_CHARS = 600;
const CHROME_LINE_RE = /\b(?:cookies?|privacy|sign in|log ?in|all rights reserved|copyright)\b|©/i;
const CHROME_LINE_MAX_WORDS = 40;
const SENTENCE_END_RE = /[.!?](?=["')\]]*(?:\s|$))|[\u3002\uff01\uff1f\u0964]/;

/**
 * Whether a saved text can be a JD: not empty, cut short, a wall, or only page
 * chrome (menus, a cookie banner). Lenient on purpose, since a short JD saved by hand
 * counts: a job section or one sentence outside the chrome is enough.
 */
export function holdsJdText(raw, ext = '.md') {
  // captureBody() drops NUL characters, so they must not decide here either.
  const source = String(raw).replaceAll('\u0000', '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const text = (/^\.html$/i.test(ext) ? jdHtmlToText(source) : source.replace(CAPTURE_HEADER_RE, '')).trim();
  if (!text || isTruncatedJd(text) || isCaptchaPage({ text })) return false;
  if (text.length <= WALL_MAX_CHARS && detectNonContentMarker(text)) return false;
  // A saved Markdown JD writes its sections as `## Requirements` or `**Requirements**`.
  const unmarked = text.replace(/^ {0,3}#{1,6}[ \t]+|\*\*|__/gm, '');
  return hasJdHeading(unmarked) || text.split('\n').some((line) => SENTENCE_END_RE.test(line)
    && !(CHROME_LINE_RE.test(line) && wordCount(line) <= CHROME_LINE_MAX_WORDS));
}

/**
 * Whether the posting has a capture an evaluation can read: modes/pipeline.md
 * skips one that is empty or holds only page chrome, and the web app refuses one
 * that was cut short. archive-posting.mjs writes
 * its PDF under the final name, so one still being written, or cut off by a
 * crash, is not a capture. The text of a PDF is not checked here.
 */
export function hasCapture(jdsDir, url) {
  return (findCaptureForUrl(jdsDir, url)?.candidates ?? []).some((name) => isReadable(jdsDir, name));
}

function isReadable(jdsDir, name) {
  const path = join(jdsDir, name);
  const ext = extname(name).toLowerCase();
  if (ext === '.pdf') return finishedPdf(path);
  try {
    const raw = readFileSync(path, 'utf-8');
    // The web app refuses a file with a NUL character as not text.
    return !raw.includes('\u0000') && holdsJdText(raw, ext);
  } catch {
    return false;
  }
}

/**
 * findCaptureForUrl(), with the copies an evaluation can read first, so that the
 * one path `capture-jd.mjs --find` prints is not an empty file beside a good one.
 * When none is readable the answer is unchanged.
 */
export function findReadableCapture(jdsDir, url) {
  const found = findCaptureForUrl(jdsDir, url);
  if (!found) return null;
  const readable = found.candidates.filter((name) => isReadable(jdsDir, name));
  if (readable.length === 0) return found;
  const filename = readable[0];
  return {
    path: join(jdsDir, filename),
    filename,
    ext: extname(filename),
    candidates: [...readable, ...found.candidates.filter((name) => !readable.includes(name))],
  };
}
