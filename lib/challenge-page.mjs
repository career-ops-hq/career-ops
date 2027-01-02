/**
 * challenge-page.mjs: whether a page asks its reader to prove they are a person.
 * Pure: every function takes strings. Kept out of jd-parse.mjs, which the
 * tracker scripts load too and which must not pull in liveness-core.mjs.
 */

import { cloudflareInterstitial } from '../liveness-core.mjs';
import { isCloudflareChallenge } from '../providers/_http.mjs';
import { decodeEntities } from '../providers/_html-entities.mjs';
import { hasJdHeading, stripMarkup } from './jd-parse.mjs';

const CAPTCHA_TITLE_RE = /^access to this page has been denied\.?$/i;
const CAPTCHA_TEXT_RE = /\bpress (?:&|and) hold\b[^.\n]{0,60}\b(?:confirm|verify|prove)\b|\b(?:confirm|verify|prove) (?:that )?you(?:'|\u2019)?(?: a)?re (?:a human|human|not a robot)\b/i;

/**
 * Whether a page asks its reader to prove they are a person, whatever its HTTP
 * status and length. A page with a job section is a posting, even when its
 * application form carries such a check.
 *
 * @param {{ title?: string, text?: string }} page
 */
export const isCaptchaPage = ({ title = '', text = '' }) => CAPTCHA_TITLE_RE.test(String(title).trim())
  // The phrase may run over a line break; a heading is a line of its own.
  || (CAPTCHA_TEXT_RE.test(String(text).replace(/\s+/g, ' ')) && !hasJdHeading(text));

/** isCaptchaPage(), or a page under one of Cloudflare's own titles. @param {{ title?: string, text?: string }} page */
export const isChallengePage = (page) => isCaptchaPage(page) || cloudflareInterstitial(page.title ?? '') !== null;

const TITLE_RE = /<title[^<>]*>([^<]*)/i;
const BLOCK_TAG_RE = /<(?=\/?(?:address|article|aside|blockquote|body|button|dd|div|dl|dt|fieldset|figure|footer|form|h[1-6]|header|hr|label|li|main|nav|ol|p|section|table|td|th|tr|ul)[\s/>])/gi;

/** The page's title, and its other text with every block on lines of its own, so a heading stays one. */
function pageParts(markup) {
  const body = markup.replace(TITLE_RE, ' ').replace(BLOCK_TAG_RE, '\n<');
  return { title: decodeEntities(TITLE_RE.exec(markup)?.[1] ?? ''), text: decodeEntities(stripMarkup(body)) };
}

/**
 * The challenge an answer that is still markup shows, such as a page's HTML or
 * an API's error body: a `captcha` only a person can pass, `cloudflare`'s own
 * page, which a browser may simply get past, or null. A page that is both is a
 * `captcha`.
 * @param {unknown} html
 * @returns {'captcha' | 'cloudflare' | null}
 */
export function htmlChallenge(html) {
  const page = pageParts(String(html ?? ''));
  if (isCaptchaPage(page)) return 'captcha';
  return cloudflareInterstitial(page.title) !== null ? 'cloudflare' : null;
}

/**
 * Mark a plain request's error as a `bot_challenge` when its answer is one. With
 * `captcha` no caller sends a browser to it; Cloudflare's own challenge, named by
 * its header or by the page in `err.body`, gets one browser try. Any other error
 * comes back as it is.
 * @param {any} err
 */
export function markChallenge(err) {
  const shown = typeof err?.body === 'string' ? htmlChallenge(err.body) : null;
  if (shown !== 'captcha') return shown || isCloudflareChallenge(err) ? Object.assign(err, { code: 'bot_challenge' }) : err;
  err.message = `${err.status ? `HTTP ${err.status}: ` : ''}the site asks for a CAPTCHA`;
  return Object.assign(err, { code: 'bot_challenge', captcha: true });
}

/** isChallengePage() for markup. */
export const isChallengeHtml = (html) => htmlChallenge(html) !== null;
