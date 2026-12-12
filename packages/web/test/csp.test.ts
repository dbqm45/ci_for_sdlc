import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Q4 of the suite's look: the server sends `style-src 'self'` with no exception (packages/server/src/production.ts).
// React's `style={…}` goes through the CSSOM (element.style), which CSP does not govern; what CSP blocks is a style
// attribute in markup, a <style> element or injected HTML. None of that may appear in the UI's code.

const SRC = fileURLToPath(new URL('../src', import.meta.url));
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'design' ? [] : files(path);
    return /\.(tsx?|html)$/.test(name) ? [path] : [];
  });

describe('content security policy of the UI', () => {
  it('CSP-02: the code writes no style attribute, style element or raw HTML that style-src would block', () => {
    const sources = [...files(SRC), fileURLToPath(new URL('../index.html', import.meta.url))];
    expect(sources.length).toBeGreaterThan(20);
    for (const file of sources) {
      const text = readFileSync(file, 'utf8');
      expect(text, file).not.toMatch(/dangerouslySetInnerHTML|\.innerHTML\s*=|insertAdjacentHTML|outerHTML\s*=/);
      expect(text, file).not.toMatch(/createElement\(\s*['"]style['"]|<style[\s>]/);
      expect(text, file).not.toMatch(/setAttribute\(\s*['"]style['"]|\.style\.cssText\s*=/);
      expect(text, file).not.toMatch(/\sstyle="/);
    }
  });
});
