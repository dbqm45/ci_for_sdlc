import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { SUITE_ICON_SHAPES, type SuiteIconName } from '../src/components/suiteIcons';
import { pillState, ReadinessBadge, SeverityBadge, StatusBadge, StatusPill } from '../src/components/ui';

// Rule 3 of the suite redesign: a state is a dis-pill with the state's icon and a word, never a colour alone.

const icon = (name: string) => readFileSync(fileURLToPath(new URL(`../src/design/icons/${name}.svg`, import.meta.url)), 'utf8');

/** The shapes of an icon file in SUITE_ICON_SHAPES' notation. */
function shapesOf(svg: string): string[] {
  return [...svg.matchAll(/<(path|circle) ([^>]*?)\/>/g)].map(([, tag, attrs]) => {
    const a = Object.fromEntries([...attrs!.matchAll(/(\w+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
    return tag === 'circle' ? `circle:${a.cx},${a.cy},${a.r}` : a.d!;
  });
}

describe('StatusPill', () => {
  it('PILL-01: every icon is drawn as the pinned copy of design/icons has it', () => {
    for (const name of Object.keys(SUITE_ICON_SHAPES) as SuiteIconName[]) expect(shapesOf(icon(name)), name).toEqual([...SUITE_ICON_SHAPES[name]]);
  });

  it("PILL-02: Quorum's tones map onto the suite's states", () => {
    expect([pillState('ok'), pillState('warn'), pillState('bad'), pillState('info')]).toEqual(['ok', 'waiting', 'problem', 'neutral']);
  });

  it('PILL-03: a pill carries its icon and its word', () => {
    const html = renderToStaticMarkup(createElement(StatusPill, { state: 'problem', children: 'Critical' }));
    expect(html).toContain('class="dis-pill dis-pill--problem"');
    expect(html).toContain('<path d="M12 3.5 2.5 20h19z"></path>');
    expect(html).toContain('<span>Critical</span>');
  });

  it('PILL-04: health, readiness and severity are pills', () => {
    const render = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);
    expect(render(createElement(StatusBadge, { status: 'healthy' }))).toContain('dis-pill--ok');
    expect(render(createElement(StatusBadge, { status: 'needs_attention' }))).toContain('dis-pill--waiting');
    expect(render(createElement(ReadinessBadge, { readiness: 'not_ready' }))).toContain('NOT READY');
    expect(render(createElement(SeverityBadge, { severity: 'info' }))).toContain('dis-pill--neutral');
    expect(render(createElement(SeverityBadge, { severity: 'critical' }))).not.toContain('sdot');
  });
});
