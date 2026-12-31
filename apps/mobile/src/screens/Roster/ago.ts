import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { formatThreadClockTime, localDayNumber } from '@clawket/inbox';

import { useRelativeTimeTranslator } from '../../hooks/useRelativeTimeTranslator';
import { relativeTime } from '../../utils/chat-message';

const HOUR = 3_600_000;

export function useRelativeTime(): (at: number | null | undefined) => string {
  const translate = useRelativeTimeTranslator();
  return useCallback((at) => relativeTime(at, translate), [translate]);
}

/** The clock for the rest of today: "5h ago" makes the reader do the sum. */
export function useHomeTime(): (at: number | null | undefined) => string {
  const { i18n } = useTranslation('common');
  const ago = useRelativeTime();
  const locale = i18n?.resolvedLanguage;
  return useCallback((at) => {
    const now = Date.now();
    return at && now - at >= HOUR && localDayNumber(at) === localDayNumber(now) ? formatThreadClockTime(at, locale) : ago(at);
  }, [ago, locale]);
}
