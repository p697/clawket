import { closestLanguage } from '@clawket/inbox';
import { getLocales } from 'expo-localization';
import { SUPPORTED_LOCALES } from './supported-locales';

export type AppLocale = (typeof SUPPORTED_LOCALES)[number]['code'];
export type AppLanguage = 'system' | AppLocale;

export const APP_LANGUAGES = SUPPORTED_LOCALES.map((locale) => locale.code) as readonly AppLocale[];

// Autonyms remain recognizable even after accidentally choosing another language.
export const APP_LANGUAGE_NAMES = Object.fromEntries(
  SUPPORTED_LOCALES.map((locale) => [locale.code, locale.name]),
) as Record<AppLocale, string>;

const RTL_LOCALES = new Set<string>(
  SUPPORTED_LOCALES.filter((locale) => 'rtl' in locale && locale.rtl).map((locale) => locale.code),
);

export function isAppLocale(value: unknown): value is AppLocale {
  return typeof value === 'string' && APP_LANGUAGES.includes(value as AppLocale);
}

export function parseAppLanguage(value: string | null): AppLanguage {
  return isAppLocale(value) ? value : 'system';
}

export function isRtlLocale(locale: string | null | undefined): boolean {
  return RTL_LOCALES.has(locale ?? '');
}

// Maps a BCP-47 device tag to the closest supported locale.
export function resolveLocaleTag(tag: string | null | undefined): AppLocale {
  return closestLanguage(tag, APP_LANGUAGES);
}

export function resolveAppLocale(language: AppLanguage): AppLocale {
  if (language !== 'system') return language;
  const device = getLocales()[0];
  return resolveLocaleTag(device?.languageTag ?? device?.languageCode);
}
