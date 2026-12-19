import { cookies } from "next/headers";
import { readLanguageConfig } from "@/lib/career-ops";
import { DEFAULT_LOCALE, LOCALE_COOKIE, makeT, normalizeLocale, type Locale, type T } from "@/lib/i18n";

export async function getLocale(): Promise<Locale> {
  try {
    const cookieStore = await cookies();
    const rawCookie = cookieStore.get(LOCALE_COOKIE)?.value;
    if (rawCookie) {
      return normalizeLocale(rawCookie, DEFAULT_LOCALE);
    }
  } catch {
    /* outside request context */
  }

  if (process.env.CAREER_OPS_LOCALE) {
    return normalizeLocale(process.env.CAREER_OPS_LOCALE, DEFAULT_LOCALE);
  }

  try {
    const { output } = readLanguageConfig();
    if (output) {
      const normalized = normalizeLocale(output, DEFAULT_LOCALE);
      if (normalized !== DEFAULT_LOCALE) return normalized;
    }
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
