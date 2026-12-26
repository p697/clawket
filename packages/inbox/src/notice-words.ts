// Only a computer delivering notifications needs every language at once.
import { closestLanguage } from './language';
import { createWord } from './say';
import l0 from './locales/ar.json';
import l1 from './locales/de.json';
import l2 from './locales/en.json';
import l3 from './locales/es.json';
import l4 from './locales/es-419.json';
import l5 from './locales/fr.json';
import l6 from './locales/hi.json';
import l7 from './locales/it.json';
import l8 from './locales/ja.json';
import l9 from './locales/ko.json';
import l10 from './locales/pt-BR.json';
import l11 from './locales/pt-PT.json';
import l12 from './locales/ru.json';
import l13 from './locales/th.json';
import l14 from './locales/tr.json';
import l15 from './locales/uk.json';
import l16 from './locales/vi.json';
import l17 from './locales/zh-Hans.json';
import l18 from './locales/zh-Hant.json';

const phrases = {
  'ar': l0,
  'de': l1,
  'en': l2,
  'es': l3,
  'es-419': l4,
  'fr': l5,
  'hi': l6,
  'it': l7,
  'ja': l8,
  'ko': l9,
  'pt-BR': l10,
  'pt-PT': l11,
  'ru': l12,
  'th': l13,
  'tr': l14,
  'uk': l15,
  'vi': l16,
  'zh-Hans': l17,
  'zh-Hant': l18,
};

export const noticeLanguages = Object.keys(phrases) as (keyof typeof phrases)[];

export function noticeWords(tag: string) {
  const language = closestLanguage(tag, noticeLanguages);
  return createWord([{ language, phrases: phrases[language] }, { language: 'en', phrases: phrases.en }]);
}
