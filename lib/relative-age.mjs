// @ts-check
// One reading of the relative "posted" labels a board prints instead of a date
// ("3 days ago", "hace 2 semanas", "vor einem Monat", "il y a 3 jours",
// "3 ngày trước", "yesterday", "just now"). Three providers each kept their own
// copy that knew two or three languages and none of the common shapes around
// them: no "yesterday", no "an hour ago" or "un día", no minutes or years in
// one, no weeks in another. A label this module cannot read gives undefined,
// never a guessed age: a wrong postedAt is worse than none, since date filters
// act on it.
//
// Read: English, Spanish, Portuguese, French, Italian, German, Dutch, Swedish,
// Polish and Vietnamese. Calendar units use the same lengths the providers
// always used: a month is 30 days and a year 365.

const SECOND_MS = 1000;
const MINUTE_MS = 60 * SECOND_MS;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/**
 * Lower-case, accent-free text with apostrophes turned into spaces, so
 * "Hôm qua", "il y a 3 heures", "un'ora fa" and "Đăng" meet the lists below.
 * @param {string} text
 * @returns {string}
 */
function fold(text) {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/đ/g, 'd')
    .replace(/ł/g, 'l')
    .replace(/ß/g, 'ss')
    .replace(/['\u2019`]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Words for fixed relative ages. @type {ReadonlyArray<[number, string]>} */
const DAY_WORDS = [
  [0, 'today|hoy|heute|aujourd hui|hoje|oggi|vandaag|idag|dzisiaj|dzis|hom nay'],
  // The day before yesterday, checked before the one-day words: "day before yesterday",
  // "antes de ayer" and "l'altro ieri" carry a one-day word inside them.
  [2 * DAY_MS, 'avant-hier|day before yesterday|vorgestern|anteayer|antes de ayer|antier|anteontem|antes de ontem|l altro ieri|ieri l altro|altroieri|eergisteren|forrgar|przedwczoraj|hom kia'],
  [DAY_MS, 'yesterday|ayer|gestern|hier|ontem|ieri|gisteren|igar|wczoraj|hom qua'],
  [0, 'just now|ahora mismo|gerade eben|gerade jetzt|a l instant|agora mesmo|adesso|zojuist|nyss|przed chwila|vua xong|vua dang'],
];

/** Unit words, each with the length of one unit. @type {ReadonlyArray<[number, string]>} */
const UNITS = [
  [SECOND_MS, 'seconds?|secs?|segundos?|sekunden?|secondes?|secondi|secondo|seconden|sekunder|sekund[ay]?'],
  [MINUTE_MS, 'minutes?|mins?|minutos?|minuten|minuut|minutes?|minuti|minuto|minuter|minut[ayę]?|phut'],
  [HOUR_MS, 'hours?|hrs?|horas?|stunden?|heures?|ore|ora|uren|uur|timmar|timme|godzin[aey]?|gio'],
  [DAY_MS, 'days?|dias?|tag|tagen?|jours?|giorni|giorno|dagen|dag|dagar|dni|dnia|dzien|ngay'],
  [7 * DAY_MS, 'weeks?|semanas?|wochen?|semaines?|settimane|settimana|weken|week|veckor|vecka|tygodni[ae]?|tygodniu|tydzien|tuan'],
  [30 * DAY_MS, 'months?|meses|mes|monaten?|monate?|mois|mesi|mese|maanden|maand|manader|manad|miesi[aą]ce?|miesiecy|miesiac|thang'],
  [365 * DAY_MS, 'years?|anos?|jahr|jahren?|ans?|anni|anno|jaren|jaar|lata|lat|rok|roku|nam|ar'],
];

// "a day ago", "un día", "une heure", "um dia", "ein Tag", "einem Monat", "een week", "en vecka", "ett år"
const ARTICLE = 'an?|un|una|une|um|uma|ein|eine|einem|einen|einer|een|en|ett';
// An article only stands for one when the label also says it is in the past, so
// "pay a month in advance" is not an age.
const PAST_MARKER = asWord('ago|hace|vor|il y a|ha|fa|geleden|sedan|temu|truoc|zuvor|atras');

function asWord(alternatives) {
  return new RegExp(String.raw`(?<![a-z0-9])(?:${alternatives})(?![a-z0-9])`);
}
const DAY_WORD_RES = DAY_WORDS.map(([ms, words]) => /** @type {[number, RegExp]} */ ([ms, asWord(words)]));
// Polish singular unit words, which stand on their own before "temu". The plural
// and genitive forms (dni, tygodnie, godzin, roku) are deliberately absent: they
// follow a count, so reading them as one unit would invent an age.
/** @type {ReadonlyArray<[number, RegExp]>} */
const POLISH_SINGULAR_UNITS = [
  [MINUTE_MS, /^(?:minuta|minute)$/],
  [HOUR_MS, /^(?:godzina|godzine)$/],
  [DAY_MS, /^(?:dzien)$/],
  [7 * DAY_MS, /^(?:tydzien)$/],
  [30 * DAY_MS, /^(?:miesiac)$/],
  [365 * DAY_MS, /^(?:rok)$/],
];
const UNIT_RES = UNITS.map(([ms, words]) => /** @type {[number, RegExp]} */ ([ms, new RegExp(String.raw`^(?:${words})(?![a-z0-9])`)]));
// The unit peeks instead of consuming, so an invalid pair ("il y a un jour":
// "a" + "un") does not swallow the real article ("un" + "jour").
// A dot or comma can mark a short decimal. Three trailing digits can be
// thousands grouping, so leave those counts unread rather than use their tail.
// A count grouped with a space ("1 000 jours", French typography) is grouped
// thousands too: its 3-digit tail must not be read as a count of 0. Only reject
// that tail when the text before it is actually a space-grouped number, so an
// ordinary count or article after an unrelated number still parses; a rejected
// grouped age ends parsing only when its unit is recognized, so a later valid
// age is not hidden and later matches or fallbacks cannot invent a different one.
const COUNT_RE = new RegExp(String.raw`(?<![a-z0-9]|\d[.,])(\d+(?:[.,]\d{1,2})?|${ARTICLE})\s+(?=([a-z]+))`, 'g');
const SPACE_GROUPED_TAIL = /^\d{3}(?:[.,]\d{1,2})?$/;
const SPACE_GROUPED_PREFIX = /(?:^|[^a-z0-9])\d{1,3}(?: \d{3})* $/;

/**
 * How long ago a relative label says something was posted, in milliseconds, or
 * undefined when the text names no age. "today", "just now" and their
 * translations are 0, "yesterday" is one day, and "the day before yesterday"
 * ("avant-hier", "vorgestern", "anteayer") is two days.
 * A count with a unit is that many units; the articles stand for one.
 *
 * @param {unknown} label
 * @returns {number | undefined}
 */
export function relativeAgeMs(label) {
  if (typeof label !== 'string') return undefined;
  const text = fold(label);
  if (!text) return undefined;
  const past = PAST_MARKER.test(text);
  for (const match of text.matchAll(COUNT_RE)) {
    const [, count, word] = match;
    const counted = /^\d/.test(count);
    if (!counted && !past) continue;
    const unit = UNIT_RES.find(([, re]) => re.test(word));
    if (counted && unit && SPACE_GROUPED_TAIL.test(count) && SPACE_GROUPED_PREFIX.test(text.slice(0, match.index))) return undefined;
    const n = counted ? Number(count.replace(',', '.')) : 1;
    if (!Number.isFinite(n)) continue;
    // "ar" (folded Swedish ar) is short enough to appear in non-age text
    // ("run 5 ar and counting"), so it only counts with a past marker.
    if (word === 'ar' && !past) continue;
    if (unit) return n * unit[0];
  }
  // Polish has no article: a singular unit is written on its own — "tydzień temu"
  // is "a week ago", "miesiąc temu" "a month ago" — so with the past marker
  // present the word right before "temu" counts as one unit (#9548). Keyed to
  // "temu" so no other language's words change meaning, and absent "temu"
  // nothing is read: "tydzień urlopu" is not an age.
  //
  // Only the singular nominative forms count. The plural and genitive ones
  // follow a count this module does not read — "kilka dni temu" (a few days
  // ago), "dwa tygodnie temu" (two weeks), "pół roku temu" (half a year),
  // "1,000 godzin temu" — and reading those as one unit would invent an age
  // COUNT_RE rejected on purpose. A label with no age stays undefined.
  if (past) {
    const bare = /(?:^|\s)([a-z]+)\s+temu(?![a-z0-9])/.exec(text);
    const unit = bare && POLISH_SINGULAR_UNITS.find(([, re]) => re.test(bare[1]));
    if (unit) return unit[0];
  }
  for (const [ms, re] of DAY_WORD_RES) {
    if (re.test(text)) return ms;
  }
  return undefined;
}
