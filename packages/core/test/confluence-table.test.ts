import { describe, expect, it } from 'vitest';
import { analyzeProject, extractClaims, htmlToText, type ProjectContext } from '../src/index.js';

// A Confluence page that keeps its parameters in a table (TODO: "Tabele w Confluence z nagłówkami"): each row reads
// "Parameter: …; Value: …", so the claim extractors find the values a story can contradict.
const TABLE = `<p>Limits of the saved payment methods service.</p>
<table><colgroup><col/><col/></colgroup><tbody>
<tr><th><p><strong>Parameter</strong></p></th><th><p><strong>Value</strong></p></th></tr>
<tr><td><p>Max saved cards</p></td><td><p>5</p></td></tr>
<tr><td><p>Payment timeout</p></td><td><p>30&nbsp;s</p></td></tr>
</tbody></table>`;

const ev = { source: 'confluence' as const, entityId: 'confluence:9001', title: 'Saved cards: limits' };

describe('Confluence parameter table', () => {
  it('gives one claim per row', () => {
    const claims = extractClaims(htmlToText(TABLE), ev, { defaultSubject: 'card' });
    expect(claims.map((c) => [c.subject, c.attribute, c.value, c.unit])).toEqual([
      ['card', 'max_items', 5, 'cards'],
      ['payment', 'timeout', 30, 's'],
    ]);
    expect(claims[0]!.evidence.excerpt).toBe('Parameter: Max saved cards; Value: 5');
  });


  it('conflicts with a story that allows more cards', async () => {
    const ctx: ProjectContext = {
      project: { key: 'PAY', name: 'Payments' },
      requirements: [
        {
          key: 'PAY-301',
          type: 'story',
          title: 'Save a card for later',
          description: 'As a returning customer I want to save my card so that checkout is faster. See https://demo.atlassian.net/wiki/spaces/PAY/pages/9001',
          acceptanceCriteria: ['The customer can save up to 10 cards.', 'A saved card can be removed from the profile.'],
          businessRules: [],
          status: 'To Do',
          labels: ['payments'],
          components: ['Payments'],
          links: [],
          remoteLinks: ['https://demo.atlassian.net/wiki/spaces/PAY/pages/9001'],
          updatedAt: '2026-11-01T10:00:00.000Z',
          url: 'https://demo.atlassian.net/browse/PAY-301',
        },
      ],
      documents: [
        { id: '9001', title: 'Saved cards: limits', space: 'PAY', labels: ['payments'], updatedAt: '2026-11-01T10:00:00.000Z', url: 'https://demo.atlassian.net/wiki/spaces/PAY/pages/9001', body: htmlToText(TABLE) },
      ],
      frames: [],
      fetchedAt: '2026-11-02T10:00:00.000Z',
    };
    const run = await analyzeProject(ctx, { now: new Date('2026-11-02T10:00:00Z') });
    const f = run.result.items.find((i) => i.key === 'PAY-301')!.findings.find((x) => x.ruleId === 'CON-001');
    expect(f?.title).toBe('Conflicting card item limit: 10 cards vs 5 cards');
    expect(f?.evidence.map((e) => e.excerpt)).toContain('Parameter: Max saved cards; Value: 5');
  });
});
