import { useEffect, useRef, useState } from 'react';
import { api, errMsg } from '../api';
import { orgLabel, roleLabel, switchableOrganizations, type Me } from '../lib/account';

/**
 * The organization switcher (docs/plan-wielodostepnosc.md, step 8): the current organization beside the suite menu and
 * the person's others, each with their role there. Shown only to a person of two or more organizations. After a switch
 * the page loads again on its start, so nothing of the previous organization stays in memory.
 */
export function OrganizationSwitcher({ me }: { me: Me | undefined }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const wrap = useRef<HTMLDivElement>(null);
  const summary = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      summary.current?.focus();
    };
    const onClick = (e: MouseEvent) => wrap.current && !wrap.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onClick);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onClick);
    };
  }, [open]);

  const organizations = switchableOrganizations(me);
  if (!organizations.length) return null;
  const currentId = me?.org?.id;
  const current = organizations.find((o) => o.id === currentId);

  async function choose(id: string) {
    setBusy(true);
    setError('');
    try {
      await api.switchOrganization(id);
      // A full load without the address of a page: the app starts in the new organization's start workspace.
      location.replace(location.pathname + location.search);
    } catch (e) {
      setError(errMsg(e));
      setBusy(false);
    }
  }

  return (
    <div ref={wrap} className="org-switcher">
      <details className="dis-menu-pop" open={open} onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
        <summary ref={summary} className="dis-btn" title="Switch organization">
          <span className="dis-sr">Organization: </span>
          {current?.name ?? me?.org?.name ?? 'Organization'}
        </summary>
        <div className="dis-switcher" role="group" aria-label="Your organizations">
          <div className="dis-switcher__head">
            <span className="dis-switcher__title">Organizations</span>
            <span className="dis-muted">{organizations.length}</span>
          </div>
          <div className="dis-switcher__card">
            {organizations.map((o) =>
              o.id === currentId ? (
                <div key={o.id} className="dis-ws">
                  <span className="dis-ws__text">
                    <span className="dis-ws__name" aria-current="true">
                      {orgLabel(o)}
                    </span>
                    <span className="dis-ws__org">{roleLabel(o.role)} · current</span>
                  </span>
                </div>
              ) : (
                <button key={o.id} type="button" className="dis-ws" disabled={busy} onClick={() => void choose(o.id)}>
                  <span className="dis-ws__text">
                    <span className="dis-ws__name">{orgLabel(o)}</span>
                    <span className="dis-ws__org">{roleLabel(o.role)}</span>
                  </span>
                </button>
              ),
            )}
            {error && (
              <p className="dis-switcher__foot" role="alert">
                {error}
              </p>
            )}
          </div>
        </div>
      </details>
    </div>
  );
}
