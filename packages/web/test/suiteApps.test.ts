import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { appInitials, groupApps, isSuiteAppsList, markOf, safeAppUrl, type SuiteAppsList } from '../src/lib/suiteApps';

// The suite's app switcher (di-contract 0.38.0): the menu DI Decision and DI Release have, from GET /api/suite/apps.

const design = (name: string) => readFileSync(fileURLToPath(new URL(`../src/design/${name}`, import.meta.url)), 'utf8');
const LIST: SuiteAppsList = {
  organization: 'acme',
  current: 'di-definition',
  apps: [
    { app: 'di-admin', name: 'Admin Console', url: 'https://id.example.com/admin', access: true },
    { app: 'di-definition', name: 'DI Definition', url: 'https://definition.example.com', access: true },
    { app: 'di-channels', name: 'DI Channels', url: null, access: true },
    { app: 'di-release', name: 'DI Release', url: 'https://release.example.com', access: false },
    { app: 'evil', name: 'Evil', url: 'javascript:alert(1)', access: true },
  ],
};

describe('the suite app switcher', () => {
  it('SW-01: "Your apps" holds the current one and those with a role and a page; the rest say why', () => {
    const { mine, more } = groupApps(LIST);
    expect(mine.map((a) => a.app)).toEqual(['di-admin', 'di-definition']);
    expect(more.map((a) => [a.app, a.note])).toEqual([
      ['di-channels', 'No page here'],
      ['di-release', 'No access'],
      ['evil', 'No page here'],
    ]);
  });

  it('SW-02: the current application is always there, even when the list leaves it out', () => {
    const { mine, more } = groupApps({ ...LIST, apps: [] });
    expect(mine).toEqual([{ app: 'di-definition', name: 'DI Definition', url: null, access: true }]);
    expect(more).toEqual([]);
  });

  it('SW-03: only https (http on localhost) without user info is a link', () => {
    expect(safeAppUrl('https://id.example.com/admin')).toBe('https://id.example.com/admin');
    expect(safeAppUrl('http://localhost:5173/')).toBe('http://localhost:5173/');
    for (const bad of ['javascript:alert(1)', 'http://example.com', 'https://u:p@example.com', null, 7, 'not a url']) expect(safeAppUrl(bad)).toBeNull();
    expect(appInitials('DI Release Control')).toBe('DR');
    expect(appInitials('')).toBe('?');
  });

  it('SW-04: only an answer with a list is shown', () => {
    expect(isSuiteAppsList(LIST)).toBe(true);
    for (const v of [{ apps: null }, null, 'x', { organization: 'acme', current: 'x', apps: [{ app: 'x' }] }]) expect(isSuiteAppsList(v)).toBe(false);
  });

  it("SW-05: the menu's look comes with the app's own stylesheet: no style element of its own, so style-src needs no exception", () => {
    const source = readFileSync(fileURLToPath(new URL('../src/components/SuiteSwitcher.tsx', import.meta.url)), 'utf8');
    expect(source).not.toMatch(/createElement\(['"]style/);
    expect(source).not.toContain('?raw');
    const styles = readFileSync(fileURLToPath(new URL('../src/styles.css', import.meta.url)), 'utf8');
    expect(styles).toContain("@import url('./design/components.css');");
    expect(design('components.css')).toContain('.dis-swtile.is-current');
  });

  it('SW-06: marks come from the pinned copy by client id', () => {
    const marks = { '../design/marks/di-definition.svg': '/assets/di-definition-abc.svg' };
    expect(markOf('di-definition', marks)).toBe('/assets/di-definition-abc.svg');
    expect(markOf('new-app', marks)).toBeNull();
  });

  it("SW-07: the grid icon is the copy's", () => {
    const source = readFileSync(fileURLToPath(new URL('../src/components/SuiteSwitcher.tsx', import.meta.url)), 'utf8');
    const circles = [...design('icons/grid.svg').matchAll(/<circle cx="(\d+)" cy="(\d+)" r="([\d.]+)"\/>/g)].map((m) => [m[1], m[2], m[3]]);
    expect(circles).toHaveLength(9);
    expect(new Set(circles.map((c) => c[2]))).toEqual(new Set(['1.6']));
    expect(source).toContain('[5, 12, 19].flatMap((cy) => [5, 12, 19].map((cx) =>');
    expect(new Set(circles.flatMap((c) => [c[0], c[1]]))).toEqual(new Set(['5', '12', '19']));
  });
});
