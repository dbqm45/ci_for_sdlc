/**
 * The suite's app switcher (di-contract 0.38.0), the menu DI Decision and DI Release have: pure helpers behind
 * components/SuiteSwitcher.tsx. The list comes from GET /api/suite/apps (the server asks the suite's identity service).
 */

export interface SuiteApp {
  app: string;
  name: string;
  url: string | null;
  access: boolean;
}
export interface SuiteAppsList {
  organization: string;
  current: string;
  apps: SuiteApp[];
}

/** Whether an answer of /api/suite/apps is a list to show (`{ apps: null }` and anything else is not). */
export function isSuiteAppsList(v: unknown): v is SuiteAppsList {
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  return (
    typeof o.organization === 'string' &&
    typeof o.current === 'string' &&
    Array.isArray(o.apps) &&
    o.apps.every((a) => !!a && typeof a === 'object' && typeof (a as SuiteApp).app === 'string' && typeof (a as SuiteApp).name === 'string' && typeof (a as SuiteApp).access === 'boolean')
  );
}

/** A page address the contract allows: https (http only on localhost), no user info; else null. */
export function safeAppUrl(url: unknown): string | null {
  if (typeof url !== 'string') return null;
  try {
    const u = new URL(url);
    if (u.username || u.password) return null;
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
    return u.protocol === 'https:' || (u.protocol === 'http:' && local) ? url : null;
  } catch {
    return null;
  }
}

/** Up to two initials, for a tile without a mark. */
export const appInitials = (name: string) =>
  name
    .split(/[\s._-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0])
    .join('')
    .toUpperCase() || '?';

/**
 * "Your apps": the current one (always, even when the list leaves it out) and those with a role and a page. "More in
 * the suite": the rest, with why there is no link.
 */
export function groupApps(list: SuiteAppsList, currentName = 'DI Definition') {
  const all = list.apps.some((a) => a.app === list.current) ? list.apps : [{ app: list.current, name: currentName, url: null, access: true }, ...list.apps];
  const mine = all.filter((a) => a.app === list.current || (a.access && safeAppUrl(a.url)));
  const more = all.filter((a) => !mine.includes(a)).map((a) => ({ ...a, note: !a.access ? 'No access' : 'No page here' }));
  return { mine, more };
}

/** The mark of an application from the pinned copy (design/marks/<client id>.svg), by the file's URL; null when absent. */
export function markOf(app: string, marks: Record<string, string>): string | null {
  return marks[`../design/marks/${app}.svg`] ?? null;
}

/**
 * The menu's stylesheet: the pinned tokens scoped to the popover (`:root` → `.dis-switcher`), because some of their
 * names (--muted, --border…) are also Quorum's own and the app keeps its look, then the shared dis-* components.
 */
export function scopedMenuCss(tokens: string, components: string): string {
  if (tokens.split(':root {').length !== 2) throw new Error('the design copy has exactly one :root block in tokens.css');
  return `${tokens.replace(':root {', '.dis-switcher {')}\n${components}`;
}
