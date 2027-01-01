import { cookies } from "next/headers";
import { readLanguageConfig } from "@/lib/career-ops";
import { DEFAULT_LOCALE, LOCALES, LOCALE_COOKIE, makeT, normalizeLocale, type Locale, type T } from "@/lib/i18n";

// A value names a supported locale, or it is skipped so the next source in the
// chain gets its turn: a stale cookie or a typo in CAREER_OPS_LOCALE must not
// hide the language set in config/profile.yml.
function supported(value: unknown): Locale | null {
  if (typeof value !== "string" || !value.trim()) return null;
  // normalizeLocale returns its fallback for an unsupported value, so a value is
  // supported exactly when two different fallbacks give the same answer.
  const [first, second] = LOCALES;
  const locale = normalizeLocale(value, first);
  return locale === normalizeLocale(value, second) ? locale : null;
}

export async function getLocale(): Promise<Locale> {
  try {
    const cookieStore = await cookies();
    const fromCookie = supported(cookieStore.get(LOCALE_COOKIE)?.value);
    if (fromCookie) return fromCookie;
  } catch {
    /* outside request context */
  }

  const fromEnv = supported(process.env.CAREER_OPS_LOCALE);
  if (fromEnv) return fromEnv;

  try {
    const fromProfile = supported(readLanguageConfig().output);
    if (fromProfile) return fromProfile;
  } catch {
    /* no profile yet */
  }

  // Deliberately no LC_ALL/LANG fallback: a server's ambient OS locale must not
  // choose the UI language. The browser suites render on machines whose locale
  // is not English, and the documented chain ends at language.output → en.
  return DEFAULT_LOCALE;
}

export async function getT(): Promise<T> {
  return makeT(await getLocale());
}
