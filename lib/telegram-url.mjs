// lib/telegram-url.mjs — Telegram channel post and channel-link predicates.
//
// Shared by the Telegram channel provider (which decides whether a post's only
// links belong to its own channel), confirm-at-employer.mjs and liveness-core.mjs
// (which must not treat a t.me post permalink as an employer page). Pure: no
// imports, no I/O.

const HANDLE_RE = /^[a-z0-9_]{5,32}$/i;
const TELEGRAM_POST_HOSTS = new Set(['t.me', 'telegram.me']);
// First path segments Telegram reserves for non-channel routes. Some are long
// enough to match HANDLE_RE, so `<reserved>/<numeric id>` would otherwise pass
// as a post permalink (e.g. `t.me/joinchat/12345`, `t.me/share/12345`).
const RESERVED_SEGMENTS = new Set([
  'joinchat', 'share', 'proxy', 'contact', 'invoice', 'boost',
  'addstickers', 'addtheme', 'setlanguage', 'confirmphone',
]);

/**
 * Parse a public Telegram channel post permalink:
 * `https://t.me/<channel>/<id>` (or telegram.me, with or without www).
 *
 * @param {string} raw
 * @returns {{ channel: string, id: number } | null}
 */
export function telegramPostTarget(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  let u;
  try { u = new URL(raw.trim()); } catch { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  const host = u.hostname.replace(/^www\./, '').toLowerCase();
  if (!TELEGRAM_POST_HOSTS.has(host)) return null;
  const segments = u.pathname.split('/').filter(Boolean);
  if (segments.length !== 2) return null;
  const channel = segments[0].toLowerCase();
  if (RESERVED_SEGMENTS.has(channel) || !HANDLE_RE.test(channel) || !/^\d+$/.test(segments[1])) return null;
  const id = Number(segments[1]);
  return Number.isSafeInteger(id) && id > 0 ? { channel, id } : null;
}

/**
 * Whether the URL is a public Telegram channel post permalink — the stand-in
 * vacancy URL the opt-in `post_link_fallback` writes. It points to a message,
 * not to an employer page: a 404/410 there says nothing about the vacancy.
 *
 * @param {string} raw
 * @returns {boolean}
 */
export function isTelegramPostPermalink(raw) {
  return telegramPostTarget(raw) !== null;
}

/**
 * Whether a link in a channel post points at the channel itself: its channel
 * page, its web preview (`t.me/s/<channel>`), its own hashtag/search links
 * (including the relative `?q=%23...` hrefs t.me serves), or one of its own
 * posts. Another channel, an invite link or any non-Telegram host is not the
 * channel itself.
 *
 * @param {string} href
 * @param {string} channel
 * @returns {boolean}
 */
export function isOwnTelegramChannelLink(href, channel) {
  const handle = String(channel || '').replace(/^@/, '').trim().toLowerCase();
  if (RESERVED_SEGMENTS.has(handle) || !HANDLE_RE.test(handle)) return false;
  const raw = typeof href === 'string' ? href.trim() : '';
  // A blank href or a bare fragment resolves to the preview page without
  // linking anywhere; that is a malformed anchor, not a link to the channel.
  if (!raw || raw.startsWith('#')) return false;
  let u;
  try {
    // Relative `?q=...` hashtag hrefs resolve on the channel's preview page.
    u = new URL(raw, `https://t.me/s/${handle}`);
  } catch { return false; }
  if (u.protocol !== 'https:') return false;
  const host = u.hostname.replace(/^www\./, '').toLowerCase();
  if (!TELEGRAM_POST_HOSTS.has(host)) return false;
  const segments = u.pathname.split('/').filter(Boolean).map((s) => s.toLowerCase());
  if (segments.length === 0) return false;
  if (segments[0] === 's') return segments.length === 2 && segments[1] === handle;
  if (segments[0] !== handle) return false;
  return segments.length === 1 || (segments.length === 2 && /^\d+$/.test(segments[1]));
}
