import { describe, expect, it } from 'vitest';
import { DATE_LOCALE, formatDate, formatDateTime, formatTime } from '../src/lib/dates';

describe('dates as the suite shows them (W9)', () => {
  it('DATES-01: British English, 24-hour clock, in the given time zone', () => {
    expect(DATE_LOCALE).toBe('en-GB');
    expect(formatDate('2026-12-10T13:05:00.000Z', 'Europe/Warsaw')).toBe('10 Dec 2026');
    expect(formatTime('2026-12-10T13:05:00.000Z', 'Europe/Warsaw')).toBe('14:05');
    expect(formatDateTime('2026-12-10T13:05:00.000Z', 'Europe/Warsaw')).toBe('10 Dec 2026, 14:05');
    expect(formatTime('2026-12-10T23:30:00.000Z', 'Europe/Warsaw')).toBe('00:30');
    expect(formatDateTime('2026-07-01T20:35:00.000Z', 'Australia/Sydney')).toBe('2 Jul 2026, 06:35');
  });
});
