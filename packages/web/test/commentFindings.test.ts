import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { COMMENT_FINDING_LABELS, CommentFindings } from '../src/components/CommentFindings';
import type { CommentFinding, CommentFindings as Data } from '../src/api';
import type { Me } from '../src/lib/account';

// AN12 step 3b: "From comments" on the story screen. Proposals first with Accept and Strike, then what was decided;
// the quote and its comment (number, author, day) are always shown; a Viewer sees the buttons disabled.

const finding = (id: string, status: CommentFinding['status'], extra: Partial<CommentFinding> = {}): CommentFinding => ({
  id,
  kind: 'rejected',
  text: `Finding ${id}`,
  source: { kind: 'comment', ref: '#2', author: 'Anna Nowak', at: '2026-12-14', quote: 'Skanowanie karty odrzuciliśmy' },
  status,
  proposedAt: '2026-12-30T10:00:00.000Z',
  ...extra,
});
const me = (role: 'member' | 'viewer') => ({ mode: 'accounts', user: { name: 'Marek', role } }) as unknown as Me;
const render = (data: Data | undefined, who?: Me) => renderToStaticMarkup(createElement(CommentFindings, { itemKey: 'PAY-1', data, me: who, toast: () => undefined, onChanged: () => undefined }));

describe('From comments', () => {
  it('CFW-01: nothing to show before the comments were read, or when they hold no finding', () => {
    expect(render(undefined)).toBe('');
    expect(render({ findings: [] })).toBe('');
    expect(render({ findings: [], error: 'Jira: HTTP 401' })).toContain('The last reading of the comments failed: Jira: HTTP 401');
  });

  it('CFW-02: a proposal shows its kind, text, quote and comment, with Accept and Strike', () => {
    const html = render({ findings: [finding('cf:1', 'proposed')] }, me('member'));
    expect(html).toContain('Rejected option');
    expect(html).toContain('Finding cf:1');
    expect(html).toContain('<blockquote class="q-comment-finding__quote">Skanowanie karty odrzuciliśmy</blockquote>');
    expect(html).toContain('Comment #2 · Anna Nowak · 14 Dec 2026');
    expect(html).toMatch(/aria-label="Accept: Finding cf:1"/);
    expect(html).toMatch(/aria-label="Strike: Finding cf:1"/);
    expect(html).not.toMatch(/disabled=""/);
  });

  it('CFW-03: accepted and struck findings are listed apart, with who decided, and can be taken back', () => {
    const html = render({ findings: [finding('cf:1', 'accepted', { decidedBy: { name: 'Ola' }, decidedAt: '2026-12-30T10:00:00.000Z' }), finding('cf:2', 'struck', { decidedBy: { name: 'Ola' }, decidedAt: '2026-12-30T10:00:00.000Z' })] }, me('member'));
    expect(html).toContain('<h3 class="q-comment-findings__h">Accepted</h3>');
    expect(html).toContain('accepted by Ola');
    expect(html).toContain('<summary>Struck (1)</summary>');
    expect(html).toMatch(/aria-label="Undo: Finding cf:1"/);
    expect(html).not.toContain('Accept: ');
  });

  it('CFW-04: a Viewer cannot accept or strike', () => {
    const html = render({ findings: [finding('cf:1', 'proposed')] }, me('viewer'));
    expect(html.match(/disabled=""/g)).toHaveLength(2);
  });

  it('CFW-05: each kind of the contract has a label', () => {
    expect(Object.keys(COMMENT_FINDING_LABELS)).toEqual(['rejected', 'non_goal', 'decision']);
  });
});
