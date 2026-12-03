import { DEFAULT_LOCALE, makeT, type Locale, type T } from "@/lib/i18n";

export async function getLocale(): Promise<Locale> {
  return DEFAULT_LOCALE;
}

export async function getT(): Promise<T> {
  return makeT(await getLocale());
}
