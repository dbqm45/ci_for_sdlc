/** Settings → Organization tokens (docs/plan-wielodostepnosc.md, step 6): tokens an Admin issues for machines. */
export type TokenScope = 'read' | 'criteria';

export const TOKEN_SCOPE_OPTIONS: { id: TokenScope; label: string }[] = [
  { id: 'read', label: 'Read — the organization’s workspaces (MCP, reports, support)' },
  { id: 'criteria', label: 'Criteria — acceptance criteria for DI Quality' },
];

/** Why Create is refused before the request, or undefined. The server checks the same. */
export function tokenNameProblem(name: string): string | undefined {
  const n = name.trim();
  if (!n) return 'Give the token a name, e.g. the machine that uses it';
  if (n.length > 80) return 'The name is at most 80 characters';
  return undefined;
}

/** How a machine sends a token of this scope. */
export function tokenUseHint(scope: TokenScope): string {
  return scope === 'criteria'
    ? 'DI Quality sends it as Authorization: Bearer … to GET /api/suite/criteria, with this organization’s alias.'
    : 'A machine sends it as Authorization: Bearer … to GET routes of this organization’s workspaces; it cannot change anything.';
}
