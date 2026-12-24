import { useCallback, useEffect, useState } from 'react';
import { api, errMsg, type OrgTokenView } from '../api';
import { TOKEN_SCOPE_OPTIONS, tokenNameProblem, tokenUseHint, type TokenScope } from '../lib/orgTokens';
import { ago, Card } from './ui';

/** Settings → Organization tokens (accounts mode, Admin and Owner): tokens for machines, the secret shown once. */
export function OrgTokens({ toast }: { toast: (m: string) => void }) {
  const [tokens, setTokens] = useState<OrgTokenView[]>([]);
  const [name, setName] = useState('');
  const [scope, setScope] = useState<TokenScope>('read');
  const [secret, setSecret] = useState<{ value: string; scope: TokenScope }>();

  const load = useCallback(async () => {
    try {
      setTokens(await api.orgTokens());
    } catch (e) {
      toast(errMsg(e));
    }
  }, [toast]);
  useEffect(() => void load(), [load]);

  const problem = tokenNameProblem(name);

  const create = async () => {
    if (problem) return toast(problem);
    try {
      const r = await api.createOrgToken(name, scope);
      setSecret({ value: r.secret, scope: r.token.scope });
      setName('');
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };

  const revoke = async (t: OrgTokenView) => {
    if (!window.confirm(`Revoke "${t.name}"? Machines using it are refused at once.`)) return;
    try {
      await api.revokeOrgToken(t.id);
      toast(`Token "${t.name}" revoked`);
    } catch (e) {
      toast(errMsg(e));
    }
    await load();
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(secret?.value ?? '');
      toast('Token copied');
    } catch {
      toast('Copy failed — select the token and copy it by hand');
    }
  };

  return (
    <Card title="Organization tokens">
      <p className="small muted">For machines of this organization only. Each use is noted in the workspace audit; revoke a token you no longer need.</p>
      {tokens.length > 0 && (
        <table className="table">
          <thead>
            <tr>
              <th>Name</th>
              <th>Scope</th>
              <th>Last used</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {tokens.map((t) => (
              <tr key={t.id}>
                <td>
                  <strong>{t.name}</strong>
                  <div className="small muted">by {t.createdBy}</div>
                </td>
                <td>{t.scope}</td>
                <td className="small muted">{t.lastUsedAt ? ago(t.lastUsedAt) : 'never'}</td>
                <td>
                  <button className="btn sm danger" onClick={() => void revoke(t)}>
                    Revoke
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <h3>Create a token</h3>
      <div className="row wrap" style={{ gap: 8, alignItems: 'flex-end' }}>
        <label className="col" style={{ gap: 4 }}>
          <span className="small muted">Name</span>
          <input className="input" value={name} maxLength={80} placeholder="e.g. DI Quality" onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="col" style={{ gap: 4 }}>
          <span className="small muted">Scope</span>
          <select className="input" value={scope} onChange={(e) => setScope(e.target.value as TokenScope)}>
            {TOKEN_SCOPE_OPTIONS.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
        <button className="btn primary" disabled={!!problem} title={problem} onClick={() => void create()}>
          Create token
        </button>
      </div>
      {secret && (
        <div className="col" style={{ gap: 6, marginTop: 12 }}>
          <div className="row wrap" style={{ gap: 8, alignItems: 'center' }}>
            <input className="input grow" readOnly value={secret.value} aria-label="New token" onFocus={(e) => e.target.select()} />
            <button className="btn" onClick={() => void copy()}>
              Copy
            </button>
          </div>
          <span className="small muted">Shown only now — it is not stored. {tokenUseHint(secret.scope)}</span>
        </div>
      )}
    </Card>
  );
}
