/**
 * The suite's shell for DI Definition (Q2 of the suite redesign, pdi docs/plan-redesign-suity.md §6.5): the names the
 * sidebar, the crumbs and the browser tab show. W8: the suite's name first, the product's own under it.
 */
export const APP_NAME = 'DI Definition';
export const PRODUCT_NAME = 'Quorum';

const PAGE_LABELS: Record<string, string> = {
  overview: 'Project health',
  backlog: 'Backlog',
  decisions: 'Decisions',
  drift: 'Drift',
  impact: 'Impact analysis',
  settings: 'Settings',
  audit: 'Audit log',
  operator: 'Beta operator',
  survey: 'Beta surveys',
};

/** What the crumbs and the tab title call the page of `#/<section>/<param>`; an unknown address is project health. */
export function pageLabel(section: string | undefined, param?: string): string {
  if (section === 'item' && param) return decodeURIComponent(param);
  return PAGE_LABELS[section ?? ''] ?? PAGE_LABELS.overview!;
}

/** The browser tab: "DI Definition — Backlog". */
export function tabTitle(label?: string): string {
  return label ? `${APP_NAME} — ${label}` : APP_NAME;
}

/** Two letters for the person's avatar. */
export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const first = parts[0];
  if (!first) return '?';
  if (parts.length === 1) return first.slice(0, 2).toUpperCase();
  const last = parts[parts.length - 1] ?? first;
  return (first.charAt(0) + last.charAt(0)).toUpperCase();
}
