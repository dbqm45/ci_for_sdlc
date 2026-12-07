import { describe, expect, it } from 'vitest';
import { analyzeProject, type ProjectContext, type RequirementItem } from '../src/index.js';
import { thresholdsIn } from '../src/analysis/boundary.js';

// AC-005 (TODO.md, "Reguła: próg w historyjce bez scenariusza na granicy"): a threshold needs a scenario at N or just
// on the other side; otherwise the rule asks whether exactly N meets the condition.

const story = (acceptanceCriteria: string[], businessRules: string[] = []): RequirementItem => ({
  key: 'SHOP-1',
  type: 'story',
  title: 'Rabat za koszyk',
  description: 'Jako klient chcę dostać rabat za duży koszyk, aby zapłacić mniej.',
  acceptanceCriteria,
  businessRules,
  status: 'To Do',
  labels: [],
  components: [],
  links: [],
  remoteLinks: [],
  updatedAt: '2026-11-01T10:00:00.000Z',
  url: 'https://demo.atlassian.net/browse/SHOP-1',
});

async function ac005(acceptanceCriteria: string[], businessRules: string[] = []) {
  const ctx: ProjectContext = { project: { key: 'SHOP', name: 'Shop' }, requirements: [story(acceptanceCriteria, businessRules)], documents: [], frames: [], fetchedAt: '2026-11-02T10:00:00.000Z' };
  const run = await analyzeProject(ctx, { now: new Date('2026-11-02T10:00:00Z') });
  return run.result.items[0]!.findings.filter((f) => f.ruleId === 'AC-005');
}

describe('thresholdsIn', () => {
  it.each([
    { id: 'pl co najmniej', text: 'Rabat przysługuje przy koszyku co najmniej 100,00 zł.', phrase: 'co najmniej 100,00', step: 0.01, open: false, upper: false },
    { id: 'pl od', text: 'Rabat od 100,00 zł.', phrase: 'od 100,00', step: 0.01, open: true, upper: false },
    { id: 'pl powyżej', text: 'Darmowa dostawa powyżej 200 zł.', phrase: 'powyżej 200', step: 1, open: true, upper: false },
    { id: 'pl do', text: 'Zwrot jest możliwy do 14 dni od dostawy.', phrase: 'do 14', step: 1, open: true, upper: true },
    { id: 'pl do włącznie', text: 'Zwrot do 14 dni włącznie.', phrase: 'do 14', step: 1, open: false, upper: true },
    { id: 'pl nie więcej niż', text: 'Nie więcej niż 5 kart.', phrase: 'Nie więcej niż 5', step: 1, open: false, upper: true },
    { id: 'en at least', text: 'A discount applies to carts of at least 100.00 EUR.', phrase: 'at least 100.00', step: 0.01, open: false, upper: false },
    { id: 'en above', text: 'Free shipping above 50 EUR.', phrase: 'above 50', step: 1, open: true, upper: false },
    { id: 'en up to', text: 'The user can retry up to 3 times.', phrase: 'up to 3', step: 1, open: true, upper: true },
    { id: 'en or more', text: 'Orders over 50 or more items ship free.', phrase: 'over 50', step: 1, open: false, upper: false },
    { id: 'symbol', text: 'Then the age is ≥ 18.', phrase: '≥ 18', step: 1, open: false, upper: false },
  ])('$id', ({ text, phrase, step, open, upper }) => {
    expect(thresholdsIn(text)).toEqual([expect.objectContaining({ phrase, step, open, upper })]);
  });

  it.each([
    { id: 'date', text: 'Promocja trwa do 1.12.2026.' },
    { id: 'time', text: 'Zamówienia złożone do 10:00 wysyłamy tego dnia.' },
    { id: 'plain number', text: 'The cart holds 3 items.' },
    { id: 'word inside another', text: 'Kod 100 zostaje odrzucony.' },
  ])('no threshold: $id', ({ text }) => {
    expect(thresholdsIn(text)).toEqual([]);
  });
});

describe('AC-005: scenario at the threshold', () => {
  it('asks about exactly N when no scenario gives it (Polish, "od" leaves it open)', async () => {
    const [f, ...rest] = await ac005(['Mając koszyk o wartości 150,00 zł, gdy klient przechodzi do płatności, wtedy widzi rabat 10%.'], ['Rabat 10% przysługuje od 100,00 zł wartości koszyka.']);
    expect(rest).toEqual([]);
    expect(f).toMatchObject({ category: 'MISSING_COVERAGE', severity: 'warning', title: 'No scenario at the threshold "od 100,00"' });
    expect(f!.explanation).toContain('(such as 99,99)');
    expect(f!.explanation).toContain('"od" alone does not say whether 100,00 meets the condition');
    expect(f!.question?.text).toBe('Does exactly 100,00 meet "od 100,00" in "Rabat za koszyk"?');
    expect(f!.question?.options.slice(0, 3).map((o) => o.label)).toEqual(['Yes — 100,00 meets it', 'No — 100,00 does not meet it', "Don't know"]);
    expect(f!.evidence[0]?.excerpt).toContain('od 100,00');
  });

  it('stays silent when the scenarios have 99,99 and 100,00', async () => {
    expect(
      await ac005(
        ['Mając koszyk o wartości 99,99 zł, gdy klient płaci, wtedy nie widzi rabatu.', 'Mając koszyk o wartości 100,00 zł, gdy klient płaci, wtedy widzi rabat 10%.'],
        ['Rabat 10% przysługuje od 100,00 zł wartości koszyka.'],
      ),
    ).toEqual([]);
  });

  it.each([
    { id: 'N itself', example: 'Given a cart of 100.00 EUR, when the customer pays, then a 10% discount is shown.' },
    { id: 'just below', example: 'Given a cart of 99.99 EUR, when the customer pays, then no discount is shown.' },
    { id: 'cents next to a whole threshold', example: 'Given a cart of 99.99 EUR, when the customer pays, then no discount is shown.', rule: 'A 10% discount applies to carts of at least 100 EUR.' },
  ])('English: a scenario with $id covers the threshold', async ({ example, rule = 'A 10% discount applies to carts of at least 100.00 EUR.' }) => {
    expect(await ac005([example], [rule])).toEqual([]);
  });

  it('English: a precise threshold without a boundary scenario still asks, without calling the wording open', async () => {
    const [f] = await ac005(['Given a cart of 150.00 EUR, when the customer pays, then a 10% discount is shown.'], ['A 10% discount applies to carts of at least 100.00 EUR.']);
    expect(f?.title).toBe('No scenario at the threshold "at least 100.00"');
    expect(f?.explanation).not.toContain('alone does not say');
  });

  it('an upper bound is covered by the value just above it', async () => {
    expect(await ac005(['Zwrot jest możliwy do 14 dni od dostawy.', 'Mając dostawę sprzed 15 dni, gdy klient zgłasza zwrot, wtedy widzi odmowę.'])).toEqual([]);
    const [f] = await ac005(['Zwrot jest możliwy do 14 dni od dostawy.', 'Mając dostawę sprzed 3 dni, gdy klient zgłasza zwrot, wtedy widzi formularz zwrotu.']);
    expect(f?.explanation).toContain('(such as 15)');
  });

  it('asks once per threshold and at most three times', async () => {
    const out = await ac005(['Rabat od 100 zł.', 'Rabat od 100 zł dla stałych klientów.', 'Dostawa powyżej 200 zł.', 'Limit do 5 kart.', 'Co najmniej 18 lat.'], []);
    expect(out.map((f) => f.title)).toEqual(['No scenario at the threshold "od 100"', 'No scenario at the threshold "powyżej 200"', 'No scenario at the threshold "do 5"']);
  });
});
