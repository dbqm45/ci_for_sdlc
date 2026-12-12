import type { Finding, GroupMember } from '@ci/core';
import { DATE_LOCALE } from './dates';

/**
 * R1: questions people asked, as the item page shows them. The newest question comes first, above the rules'
 * findings (their order is kept). Times are stored in UTC (ISO 8601) and shown in the viewer's own time zone; `Intl`
 * applies that zone's daylight saving time for the date in question, so a question asked at 20:35 UTC shows as 21:35
 * in Warsaw in November and 22:35 in July. R3: a question merged into another is listed under that one, not on its own.
 */
export function orderFindings(list: readonly Finding[]): Finding[] {
  const standing = list.filter((f) => !f.mergedInto);
  const asked = standing.filter((f) => f.human).sort((a, b) => b.human!.askedAt.localeCompare(a.human!.askedAt));
  return [...asked, ...standing.filter((f) => !f.human)];
}

/** A stored UTC time in the viewer's time zone (or the given one, for tests), date and time. */
export const localDateTime = (iso: string, timeZone?: string, locale: string = DATE_LOCALE): string =>
  new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short', ...(timeZone && { timeZone }) }).format(new Date(iso));

/** The line under a person's question: who asked and when, in the viewer's time zone, and whether it counts yet. */
export function askedLine(human: NonNullable<Finding['human']>, timeZone?: string, locale?: string): string {
  const when = localDateTime(human.askedAt, timeZone, locale);
  const state = human.accepted
    ? `accepted for refinement by ${human.acceptedBy ?? 'the Product Owner'}`
    : 'waiting for the Product Owner to accept it — until then it does not change readiness';
  return `Asked by ${human.author} on ${when}; ${state}.`;
}

/** R2: the person's own words under a reworded question, so the team always sees what was really asked. */
export function originalLine(human: NonNullable<Finding['human']>): string | undefined {
  return human.original === undefined ? undefined : `In ${human.author}’s own words: “${human.original}”`;
}

/** R3: one question of a group, with who asked it (a person, the AI reviewer or the rules). */
export function memberLine(m: GroupMember): string {
  const who = m.author ?? (m.origin === 'ai' ? 'the AI reviewer' : 'the rules');
  return `${who}: “${m.text}”`;
}

/** R4: the line on a question put off until a date, or back from such a deferral on that date. */
export function deferredLine(d: NonNullable<Finding['deferred']>): string {
  return d.returned ? `Back from deferral: ${d.by} put it off until ${d.until}; it counts again.` : `Deferred by ${d.by} until ${d.until}; it comes back open on that day.`;
}

/**
 * R4: how many people stand behind a question — who asked it plus who said it is theirs too. A count, never a ranking.
 * Undefined when nobody besides the asker said so.
 */
export function peopleLine(f: Pick<Finding, 'human' | 'alsoAsked'>): string | undefined {
  const others = f.alsoAsked ?? [];
  if (!others.length) return undefined;
  const count = others.length + (f.human ? 1 : 0);
  return f.human ? `${count} people ask this: ${f.human.author}, ${others.join(', ')}` : `${count === 1 ? '1 person says' : `${count} people say`} this is their question too: ${others.join(', ')}`;
}

/** R4: the earliest return date a deferral may have (tomorrow, the viewer's day), as YYYY-MM-DD. */
export function tomorrow(now = new Date()): string {
  const t = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
}
