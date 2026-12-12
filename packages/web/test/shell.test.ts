import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { APP_NAME, initials, pageLabel, PRODUCT_NAME, tabTitle } from '../src/lib/shell';

// Q2 of the suite redesign: the suite's shell, its names (W8) and the browser tab.

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');

describe('the shell', () => {
  it("SHELL-01: the suite's name first, the product's under it (W8)", () => {
    expect([APP_NAME, PRODUCT_NAME]).toEqual(['DI Definition', 'Quorum']);
    const html = read('../index.html');
    expect(html).toContain('<title>DI Definition</title>');
    expect(html).toContain('href="./src/design/marks/di-definition.svg"');
  });

  it('SHELL-02: crumbs and the tab name the page; an unknown address is project health', () => {
    expect(pageLabel(undefined)).toBe('Project health');
    expect(pageLabel('nowhere')).toBe('Project health');
    expect(pageLabel('impact')).toBe('Impact analysis');
    expect(pageLabel('item', 'PAY-123')).toBe('PAY-123');
    expect(tabTitle('Backlog')).toBe('DI Definition — Backlog');
    expect(tabTitle()).toBe('DI Definition');
  });

  it("SHELL-03: the person's avatar has two letters", () => {
    expect([initials('Product Owner'), initials('ada'), initials(' ')]).toEqual(['PO', 'AD', '?']);
  });

  it("SHELL-04: the shell is the suite's dis-shell, with no drawer, rail or account menu of its own", () => {
    const app = read('../src/App.tsx');
    for (const cls of ['dis-shell', 'dis-sidebar', 'dis-menu-toggle', 'dis-topbar', 'dis-crumbs', 'dis-sidebar__user']) expect(app).toContain(cls);
    for (const old of ['mobile-topbar', 'rail-tooltip', 'account-menu', 'scrim', 'BrandMark']) expect(app).not.toContain(old);
  });
});
