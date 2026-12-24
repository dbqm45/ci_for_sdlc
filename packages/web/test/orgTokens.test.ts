import { describe, expect, it } from 'vitest';
import { TOKEN_SCOPE_OPTIONS, tokenNameProblem, tokenUseHint } from '../src/lib/orgTokens';

// Settings → Organization tokens (docs/plan-wielodostepnosc.md, step 6): what each scope does and when Create is refused.

describe('organization tokens', () => {
  it('OT-01: two scopes, read first, each with a plain description', () => {
    expect(TOKEN_SCOPE_OPTIONS.map((o) => o.id)).toEqual(['read', 'criteria']);
    for (const o of TOKEN_SCOPE_OPTIONS) expect(o.label.length).toBeGreaterThan(3);
  });

  it('OT-02: a blank or too long name is refused before the request', () => {
    expect(tokenNameProblem('')).toMatch(/name/i);
    expect(tokenNameProblem('   ')).toMatch(/name/i);
    expect(tokenNameProblem('x'.repeat(81))).toMatch(/80/);
    expect(tokenNameProblem('DI Quality')).toBeUndefined();
  });

  it('OT-03: the hint says how a machine sends the token for its scope', () => {
    expect(tokenUseHint('read')).toMatch(/Authorization: Bearer/);
    expect(tokenUseHint('criteria')).toMatch(/\/api\/suite\/criteria/);
  });
});
