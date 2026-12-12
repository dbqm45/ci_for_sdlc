/**
 * Dates and times as the whole suite shows them (decision W9 of the suite redesign): British English, 24-hour clock,
 * "10 Dec 2026, 14:05". The time zone is the browser's unless one is given.
 */
export const DATE_LOCALE = 'en-GB';

const at = (iso: string | number | Date) => (iso instanceof Date ? iso : new Date(iso));

/** "10 Dec 2026". */
export const formatDate = (iso: string | number | Date, timeZone?: string): string =>
  new Intl.DateTimeFormat(DATE_LOCALE, { day: 'numeric', month: 'short', year: 'numeric', ...(timeZone && { timeZone }) }).format(at(iso));

/** "14:05". */
export const formatTime = (iso: string | number | Date, timeZone?: string): string =>
  new Intl.DateTimeFormat(DATE_LOCALE, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', ...(timeZone && { timeZone }) }).format(at(iso));

/** "10 Dec 2026, 14:05". */
export const formatDateTime = (iso: string | number | Date, timeZone?: string): string => `${formatDate(iso, timeZone)}, ${formatTime(iso, timeZone)}`;
