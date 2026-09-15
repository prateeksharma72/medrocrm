import { useMemo } from 'react';
import { useIntl } from 'react-intl';
import type { MessageKey } from './messages';

type Values = Record<string, string | number | boolean | Date | null | undefined>;

/** Typed message lookup: an unknown key is a compile error, not a blank label. */
export function useT() {
  const intl = useIntl();
  // Stable per locale, so components can list t in memo and effect dependencies.
  return useMemo(() => {
  const t = (key: MessageKey, values?: Values): string => intl.formatMessage({ id: key }, values as never) as string;
  return Object.assign(t, {
    number: (value: number, options?: Parameters<typeof intl.formatNumber>[1]) => intl.formatNumber(value, options),
    date: (value: Date | string | number, options?: Parameters<typeof intl.formatDate>[1]) => intl.formatDate(value, options),
    relative: (value: Date | string | number) => formatRelative(intl.locale, value),
  });
  }, [intl]);
}

function formatRelative(locale: string, value: Date | string | number): string {
  const diffSeconds = (new Date(value).getTime() - Date.now()) / 1000;
  const units: Array<[Intl.RelativeTimeFormatUnit, number]> = [
    ['year', 31_536_000],
    ['month', 2_592_000],
    ['week', 604_800],
    ['day', 86_400],
    ['hour', 3_600],
    ['minute', 60],
  ];
  const format = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  for (const [unit, seconds] of units) {
    if (Math.abs(diffSeconds) >= seconds) return format.format(Math.round(diffSeconds / seconds), unit);
  }
  return format.format(0, 'minute');
}
