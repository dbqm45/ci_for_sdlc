import { useState } from 'react';
import { api, currentUser, errMsg, type CommentFinding, type CommentFindingAction, type CommentFindings as Data } from '../api';
import { disabledReason, type Me } from '../lib/account';
import { Frame, ago } from './ui';

/** AN12: how each kind reads on the story screen. */
export const COMMENT_FINDING_LABELS: Record<CommentFinding['kind'], string> = {
  rejected: 'Rejected option',
  non_goal: 'Not in this story',
  decision: 'Decision',
};

const day = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/**
 * "From comments" (AN12, decision 3): findings the model proposed from the story's Jira comments, each with the comment
 * it quotes. A Member accepts or strikes them; only accepted ones leave DI Definition, and a criterion never comes from
 * a comment by itself.
 */
export function CommentFindings({ itemKey, data, me, toast, onChanged }: { itemKey: string; data?: Data; me?: Me; toast: (msg: string) => void; onChanged: (d: Data) => void }) {
  const [busy, setBusy] = useState<string>();
  if (!data || (!data.findings.length && !data.error)) return null;
  const blocked = disabledReason(me, 'member');
  const proposed = data.findings.filter((f) => f.status === 'proposed');
  const accepted = data.findings.filter((f) => f.status === 'accepted');
  const struck = data.findings.filter((f) => f.status === 'struck');

  const act = async (f: CommentFinding, action: CommentFindingAction) => {
    setBusy(f.id);
    try {
      const r = await api.decideCommentFinding(itemKey, f.id, action, currentUser());
      onChanged(r.commentFindings);
      toast(action === 'accept' ? 'Finding accepted' : action === 'strike' ? 'Finding struck' : 'Back to proposals');
    } catch (e) {
      toast(errMsg(e));
    } finally {
      setBusy(undefined);
    }
  };

  const row = (f: CommentFinding, actions: { label: string; action: CommentFindingAction; primary?: boolean }[]) => (
    <li key={f.id} className="q-comment-finding" data-status={f.status}>
      <div className="row q-comment-finding__head">
        <span className="dis-tag">{COMMENT_FINDING_LABELS[f.kind]}</span>
        <strong>{f.text}</strong>
      </div>
      <blockquote className="q-comment-finding__quote">{f.source.quote}</blockquote>
      <div className="row q-comment-finding__meta">
        <span className="muted">
          Comment {f.source.ref} · {f.source.author} · {day(f.source.at)}
          {f.decidedBy && f.decidedAt && ` · ${f.status === 'accepted' ? 'accepted' : 'struck'} by ${f.decidedBy.name}, ${ago(f.decidedAt)}`}
        </span>
        <span className="dis-actions">
          {actions.map((a) => (
            <button
              key={a.action}
              type="button"
              className={`dis-btn dis-btn--sm${a.primary ? ' dis-btn--primary' : ''}`}
              disabled={!!blocked || busy === f.id}
              title={blocked}
              aria-label={`${a.label}: ${f.text}`}
              onClick={() => void act(f, a.action)}
            >
              {a.label}
            </button>
          ))}
        </span>
      </div>
    </li>
  );

  return (
    <Frame title="From comments" aside={data.readAt && <span className="muted">read {ago(data.readAt)}</span>}>
      <p className="muted q-comment-findings__lead">
        Proposed by the model from the Jira comments, each with the comment it quotes. Only findings a person accepts leave DI Definition; an acceptance criterion never comes from a comment by itself.
      </p>
      {data.error && <p className="dis-banner dis-banner--waiting">The last reading of the comments failed: {data.error}</p>}
      {proposed.length > 0 && <ul className="q-comment-findings">{proposed.map((f) => row(f, [{ label: 'Accept', action: 'accept', primary: true }, { label: 'Strike', action: 'strike' }]))}</ul>}
      {accepted.length > 0 && (
        <>
          <h3 className="q-comment-findings__h">Accepted</h3>
          <ul className="q-comment-findings">{accepted.map((f) => row(f, [{ label: 'Undo', action: 'undo' }]))}</ul>
        </>
      )}
      {struck.length > 0 && (
        <details>
          <summary>Struck ({struck.length})</summary>
          <ul className="q-comment-findings">{struck.map((f) => row(f, [{ label: 'Undo', action: 'undo' }]))}</ul>
        </details>
      )}
    </Frame>
  );
}
