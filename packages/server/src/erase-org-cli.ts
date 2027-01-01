import { pathToFileURL } from 'node:url';
import { errorMessage } from '@ci/core';

// npm run erase-org -- <alias> --dry-run | --confirm <alias> — the suite operator's removal of an organization
// (dbqm45/pdi docs/plan-usuwanie-organizacji.md, step 5), run in the service's container after DI Identity's
// `org freeze`. It does what the operator's page does, through the running service: POST /api/orgs/:id/erase with the
// admin token (CI_ADMIN_TOKEN) on this machine's own address. The service keeps organizations, people and sessions in
// memory, so a second process writing them would be overwritten by the next change there; this command writes nothing
// itself. One JSON line of counts (no names, no data). Exit codes: 0 done (also when nothing was left), 2 refused,
// 1 failed.

const ALIAS = /^[a-z0-9][a-z0-9._-]{0,62}$/;
const USAGE = 'usage: erase-org-cli.ts <alias> --dry-run | --confirm <alias>';
const PARTS = ['workspaces', 'people', 'invitations', 'usageEvents', 'surveyAnswers', 'betaEnrollments'] as const;

interface Io {
  env: NodeJS.ProcessEnv;
  fetch: typeof fetch;
  out: (line: string) => void;
  err: (line: string) => void;
}

/** Runs the command against the service at 127.0.0.1:PORT; returns its exit code. */
export async function run(args: string[], io: Io): Promise<number> {
  const [alias, ...rest] = args;
  const dryRun = rest.length === 1 && rest[0] === '--dry-run';
  const confirm = rest.length === 2 && rest[0] === '--confirm' ? rest[1] : undefined;
  const home = io.env.CI_SUITE_ORGANIZATION?.trim();
  const token = io.env.CI_ADMIN_TOKEN?.trim();
  const refusal =
    !alias || alias.startsWith('--') || (!dryRun && confirm === undefined) ? USAGE
    : !ALIAS.test(alias) ? 'the organization alias is lowercase letters, digits, dot, dash and underscore'
    : !home ? 'CI_SUITE_ORGANIZATION is not set: the default organization must be known to refuse it'
    : alias === home ? `${alias} is the default organization (CI_SUITE_ORGANIZATION): it is never erased`
    : !dryRun && confirm !== alias ? `--confirm must repeat the alias: --confirm ${alias}`
    : !token ? 'CI_ADMIN_TOKEN is not set: the command speaks to the service with it'
    : null;
  if (refusal) {
    io.err(`✗ ${refusal}`);
    return 2;
  }
  const base = `http://127.0.0.1:${Number(io.env.PORT ?? 4317)}`;
  const headers = { authorization: `Bearer ${token}`, accept: 'application/json' };
  const answer = async (res: Response) => {
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) throw new Error(`the service answered ${res.status}${typeof body.message === 'string' ? `: ${body.message}` : ''}`);
    return body;
  };
  const orgs = (await answer(await io.fetch(`${base}/api/orgs`, { headers }))) as unknown as { id: string; name: string; suite?: string }[];
  const org = Array.isArray(orgs) ? orgs.find((o) => o.suite === alias) : undefined;
  const counts = Object.fromEntries(PARTS.map((k) => [k, 0])) as Record<(typeof PARTS)[number], number>;
  if (org) {
    const res = await io.fetch(`${base}/api/orgs/${encodeURIComponent(org.id)}/erase`, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ confirm: org.name, ...(dryRun && { dryRun: true }) }),
    });
    const body = await answer(res);
    for (const k of PARTS) counts[k] = typeof body[k] === 'number' ? body[k] : 0;
  }
  io.out(JSON.stringify({ organization: alias, dryRun, ...counts }));
  if (!dryRun && !org) io.err(`✓ nothing of ${alias} was left in DI Definition`);
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  run(process.argv.slice(2), { env: process.env, fetch, out: (l) => console.log(l), err: (l) => console.error(l) })
    .then((code) => (process.exitCode = code))
    .catch((e: unknown) => {
      console.error(`✗ ${errorMessage(e)}`);
      process.exitCode = 1;
    });
}
