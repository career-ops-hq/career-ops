/**
 * challenge-page.mjs: whether a page asks its reader to prove they are a person.
 * Pure: every function takes strings. Kept out of jd-parse.mjs, which the
 * tracker scripts load too and which must not pull in liveness-core.mjs.
 */

import { cloudflareInterstitial } from '../liveness-core.mjs';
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
  || (CAPTCHA_TEXT_RE.test(String(text)) && !hasJdHeading(text));

/** isCaptchaPage(), or a page under one of Cloudflare's own titles. @param {{ title?: string, text?: string }} page */
export const isChallengePage = (page) => isCaptchaPage(page) || cloudflareInterstitial(page.title ?? '') !== null;

/**
 * The challenge an answer that is still markup shows, such as a page's HTML or
 * an API's error body: a `captcha` only a person can pass, `cloudflare`'s own
 * page, which a browser may simply get past, or null.
 * @param {unknown} html
 * @returns {'captcha' | 'cloudflare' | null}
 */
export function htmlChallenge(html) {
  const markup = String(html ?? '');
  const page = { title: decodeEntities(/<title[^>]*>([^<]*)/i.exec(markup)?.[1] ?? ''), text: decodeEntities(stripMarkup(markup)) };
  if (cloudflareInterstitial(page.title) !== null) return 'cloudflare';
  return isCaptchaPage(page) ? 'captcha' : null;
}

/** isChallengePage() for markup. */
export const isChallengeHtml = (html) => htmlChallenge(html) !== null;
