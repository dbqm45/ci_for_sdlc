const LOOPBACK_HOSTS = ['127.0.0.1', 'localhost', '::1'];

export interface StartupNotesInput {
  host: string;
  /** True in CI_AUTH_MODE=accounts: every read and change then needs a session or a token (http.ts, accountsGuard). */
  accountsEnabled: boolean;
  adminToken?: string;
  readToken?: string;
}

/**
 * The token warnings printed at start. They describe token mode only: with accounts, reads without a session
 * answer 401 and loopback grants nothing, so warning that the server is open or loopback-only would mislead.
 */
export function startupNotes({ host, accountsEnabled, adminToken, readToken }: StartupNotesInput): string[] {
  if (accountsEnabled) return [];
  const notes: string[] = [];
  const beyondLoopback = !LOOPBACK_HOSTS.includes(host);
  if (!adminToken) {
    notes.push('  No CI_ADMIN_TOKEN: only this machine (loopback) can change data.');
    if (beyondLoopback) notes.push('  Listening beyond loopback: set CI_ADMIN_TOKEN and CI_ALLOWED_HOSTS to use it from other machines.\n');
  }
  if (!readToken && beyondLoopback) {
    notes.push('  No CI_READ_TOKEN: anyone who reaches this server can read the analysis, decisions and drift. Set CI_READ_TOKEN.\n');
  }
  return notes;
}
