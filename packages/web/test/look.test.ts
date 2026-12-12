import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '../src');
const styles = readFileSync(resolve(SRC, 'styles.css'), 'utf8');
const tokens = readFileSync(resolve(SRC, 'design/tokens.css'), 'utf8');
const names = (css: string) => new Set([...css.matchAll(/^\s*(--[\w-]+)\s*:/gm)].map((m) => m[1]!));
// The third-party logos keep their own brand colours (SourceLogo in components/ui.tsx); nothing else is written out.
const BRAND = /^\s*--(src-jira|src-confluence|figma-\d):/;

describe("the suite's look (Q1)", () => {
  it('LOOK-01: no colour is written out, except the brand colours of the third-party logos', () => {
    const lines = styles.split('\n').filter((l) => /#[0-9a-f]{3,8}\b|%23[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i.test(l.replace(/\/\*.*?\*\//g, '')));
    expect(lines.filter((l) => !BRAND.test(l))).toEqual([]);
  });

  it("LOOK-02: the tokens come from the pinned copy and their names are never redefined here", () => {
    expect(styles).toMatch(/^@import url\('\.\/design\/tokens\.css'\);$/m);
    const shared = [...names(styles)].filter((n) => names(tokens).has(n));
    expect(shared).toEqual([]);
  });

  it('LOOK-03: Inter from this application, nothing from another server, no Geist and no dark theme', () => {
    expect(styles).not.toMatch(/https?:\/\//);
    expect(styles).not.toMatch(/Geist/);
    expect(styles).not.toMatch(/prefers-color-scheme:\s*dark|data-theme/);
    const fonts = [...styles.matchAll(/url\('(\.\/design\/fonts\/[^']+)'\)/g)].map((m) => m[1]!);
    expect(fonts.sort()).toEqual(['./design/fonts/inter-latin-ext.woff2', './design/fonts/inter-latin.woff2']);
    for (const f of fonts) expect(existsSync(resolve(SRC, f))).toBe(true);
    expect(tokens).toMatch(/--font-sans:\s*Inter/);
  });
});
