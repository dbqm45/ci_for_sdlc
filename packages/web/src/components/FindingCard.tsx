import { useState } from 'react';
import type { Decision, Finding, GroupProposal, Question } from '@ci/core';
import { api, currentUser, errMsg } from '../api';
import { AUTO_CLOSE, pdiDecisionLabel } from '../lib/autoClose';
import { askedLine, deferredLine, localDateTime, memberLine, originalLine, peopleLine, tomorrow } from '../lib/questions';
import { CATEGORY_LABELS, Chevron, DIMENSION_LABELS, QuestionMark, SeverityBadge, Source, StatusIcon } from './ui';
import { formatDateTime } from '../lib/dates';

/**
 * Finding → Explanation → Evidence → Question → Decision. `framed`: inside a conflict's frame on the story screen
 * (Q3), which already shows the finding's title, state and sources, so the card keeps only the rest.
 */
export function FindingCard({ finding, decision, onChanged, framed = false }: { finding: Finding; decision?: Decision; onChanged: () => void; framed?: boolean }) {
  const [why, setWhy] = useState(finding.severity === 'critical');
  const closed = finding.status !== 'open';
  return (
    <div id={`finding-${finding.id}`} className={`finding ${finding.severity} ${closed ? 'closed' : ''} ${framed ? 'finding--framed' : ''}`}>
      {!framed && (
      <div className="row wrap">
        <SeverityBadge severity={finding.severity} />
        <span className="badge">{CATEGORY_LABELS[finding.category]}</span>
        <span className="small muted">{DIMENSION_LABELS[finding.dimension]}</span>
        {finding.origin === 'ai' && <span className="badge accent" title="Found by the semantic AI reviewer — backed by cited evidence">AI</span>}
        {finding.origin === 'drift' && <span className="badge warn">Drift</span>}
        {finding.human && (
          <span className="badge" title={`Asked on ${localDateTime(finding.human.askedAt)}`}>
            Question from {finding.human.author}
          </span>
        )}
        {finding.human && !finding.human.accepted && <span className="badge warn" title="Counts for readiness once the Product Owner accepts it">Not accepted yet</span>}
        {finding.needsConfirmation && <span className="badge warn" title="AI finding — blocks only after a human confirms it">Needs confirmation</span>}
        {finding.confirmation && <span className="badge" title={`Confirmed by ${finding.confirmation.by}`}>Confirmed</span>}
        <span className="right small faint mono" title="Rule that produced this finding">{finding.ruleId}</span>
      </div>
      )}
      {!framed && <div className="title">{finding.title}</div>}
      <p>{finding.human ? askedLine(finding.human) : finding.explanation}</p>
      {finding.human?.original !== undefined && <p className="small muted">{originalLine(finding.human)}</p>}
      {finding.deferred && <p className={`small ${finding.deferred.returned ? 'warn' : 'muted'}`}>{deferredLine(finding.deferred)}</p>}
      {!closed && finding.question && !finding.mergedInto && <MeToo finding={finding} onChanged={onChanged} />}
      {!framed && (
        <div>
          <button className="btn ghost sm row" onClick={() => setWhy(!why)}>
            <Chevron open={why} /> WHY? — {finding.evidence.length} source{finding.evidence.length === 1 ? '' : 's'}
          </button>
        </div>
      )}
      {!framed && why && (
        <div className="evidence">
          {finding.evidence.map((e, i) => (
            <div className="ev" key={i}>
              <Source source={e.source} />
              <div>
                {e.url ? (
                  <a href={e.url} target="_blank" rel="noreferrer">
                    {e.title} ↗
                  </a>
                ) : (
                  <span>{e.title}</span>
                )}
                {e.excerpt && <blockquote>{e.excerpt}</blockquote>}
              </div>
            </div>
          ))}
        </div>
      )}
      {finding.needsConfirmation && finding.question && <ConfirmButton finding={finding} onChanged={onChanged} />}
      {finding.group && <GroupBox finding={finding} onChanged={onChanged} />}
      {finding.human?.suggestion !== undefined && finding.status === 'open' && <WordingBox finding={finding} onChanged={onChanged} />}
      {finding.human && !finding.human.accepted && finding.status === 'open' && <AcceptQuestionButton finding={finding} onChanged={onChanged} />}
      {finding.resolution && (
        <div className="resolution row" style={{ gap: 8 }}>
          <StatusIcon status="ok" />
          {decision?.decisionType === AUTO_CLOSE && (
            <span className="badge accent" title={decision.automation ? `Closed automatically by ${decision.automation.rule}` : 'Closed with an answer found in a source'}>
              Auto-closed
            </span>
          )}
          {decision?.decisionType === AUTO_CLOSE && (
            <span className="badge" title={decision.pdiDecision ? 'Recorded in pdi’s decision register' : 'pdi has not recorded this decision yet'}>
              {pdiDecisionLabel(decision)}
            </span>
          )}
          {finding.status === 'accepted_risk' ? 'Risk accepted' : finding.status === 'dismissed' ? 'Dismissed' : finding.status === 'deferred' ? `Deferred until ${finding.deferred?.until ?? '?'}` : 'Decided'}: {finding.resolution.summary}
          {decision && (
            <span className="small" style={{ color: 'var(--muted)' }}>
              {' '}
              — {decision.decidedBy}, {formatDateTime(decision.decidedAt)}{' '}
              <button className="btn ghost sm" onClick={async () => (await (decision.decisionType === AUTO_CLOSE ? api.reopenAutoClosed(decision.id) : api.reopen(decision.id))) && onChanged()}>
                Re-open
              </button>
            </span>
          )}
        </div>
      )}
      {!closed && finding.answer && <AnswerBox finding={finding} onChanged={onChanged} />}
      {!closed && finding.question && <QuestionBox question={finding.question} findingId={finding.id} itemKey={finding.itemKey} onDecided={onChanged} allowRisk />}
    </div>
  );
}

/** R4: who stands behind the question, and "this is my question too" (or taking it back) for the viewer. */
function MeToo({ finding, onChanged }: { finding: Finding; onChanged: () => void }) {
  const me = currentUser();
  const mine = !!finding.alsoAsked?.includes(me);
  const [err, setErr] = useState<string>();
  const line = peopleLine(finding);
  const toggle = async () => {
    setErr(undefined);
    try {
      await api.meToo(finding.itemKey, finding.id, !mine, me);
      onChanged();
    } catch (e) {
      setErr(errMsg(e));
    }
  };
  return (
    <div className="row wrap" style={{ gap: 8 }}>
      {line && <span className="small muted">{line}</span>}
      {finding.human?.author !== me && (
        <button className="btn ghost sm" aria-pressed={mine} onClick={toggle} title="Counts the people who need this answered; the list is not sorted by it">
          {mine ? 'Not my question' : 'My question too'}
        </button>
      )}
      {err && <span className="small bad">{err}</span>}
    </div>
  );
}

/** A2a: the answer to the question found in a source, with its verbatim quote; one click to accept, edit or reject. */
function AnswerBox({ finding, onChanged }: { finding: Finding; onChanged: () => void }) {
  const a = finding.answer!;
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(a.quote);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>();
  const act = async (action: 'accept' | 'edit' | 'reject') => {
    setBusy(true);
    setErr(undefined);
    try {
      await api.answer(finding.itemKey, a.id, action, action === 'edit' ? text : undefined);
      onChanged();
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="answer-found" role="group" aria-label="Answer found in a source">
      <div className="row wrap" style={{ gap: 8 }}>
        <Source source={a.source.source} />
        <span>
          Answer found in{' '}
          {a.source.url ? (
            <a href={a.source.url} target="_blank" rel="noreferrer">
              {a.source.title} ↗
            </a>
          ) : (
            a.source.title
          )}
          :
        </span>
        {a.origin === 'ai' && <span className="badge accent" title="Proposed by the AI reviewer; the quote was checked word for word against the source">AI</span>}
      </div>
      <blockquote>«{a.quote}»</blockquote>
      {editing && <textarea className="input" aria-label="Edited answer" maxLength={5000} value={text} onChange={(e) => setText(e.target.value)} />}
      <div className="row wrap decision-actions">
        {editing ? (
          <button className="btn accent-outline sm" disabled={busy || !text.trim()} onClick={() => act('edit')}>
            Save edited answer
          </button>
        ) : (
          <>
            <button className="btn accent-outline sm" disabled={busy} onClick={() => act('accept')} title="Close the finding with this answer">
              Accept
            </button>
            <button className="btn sm" disabled={busy} onClick={() => setEditing(true)}>
              Edit
            </button>
          </>
        )}
        <button className="btn ghost sm" disabled={busy} onClick={() => act('reject')} title="This does not answer the question; it will not be proposed again">
          Reject
        </button>
      </div>
      {err && <div className="banner bad">{err}</div>}
    </div>
  );
}

/** Runs one change of a question group and reports a refusal beside the buttons. */
function useGroupAction(itemKey: string, groupId: string, onChanged: () => void) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>();
  const act = async (action: 'merge' | 'reject' | 'split' | 'undo', findingId?: string) => {
    setBusy(true);
    setErr(undefined);
    try {
      await api.questionGroup(itemKey, groupId, action, findingId, currentUser());
      onChanged();
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  return { busy, err, act };
}

/** R3: questions that look like the same question; a person merges them or says they are not the same. */
export function GroupProposalBox({ itemKey, proposal, onChanged }: { itemKey: string; proposal: GroupProposal; onChanged: () => void }) {
  const { busy, err, act } = useGroupAction(itemKey, proposal.id, onChanged);
  return (
    <div className="answer-found" role="group" aria-label="Questions that may be the same">
      <div className="row wrap" style={{ gap: 8 }}>
        <span className="badge accent">Same question?</span>
        <span>{proposal.members.length} questions may ask the same thing. {proposal.reason}</span>
      </div>
      <ul className="small">
        {proposal.members.map((m) => (
          <li key={m.findingId}>
            {memberLine(m)}
            {m.findingId === proposal.primary && <span className="muted"> — stands for the group</span>}
          </li>
        ))}
      </ul>
      <div className="row wrap decision-actions">
        <button className="btn accent-outline sm" disabled={busy} onClick={() => act('merge')} title="One question stays; the others are listed under it with their authors and closed with it">
          Merge
        </button>
        <button className="btn ghost sm" disabled={busy} onClick={() => act('reject')} title="They stay apart and are not proposed again">
          Not the same
        </button>
      </div>
      {err && <div className="banner bad">{err}</div>}
    </div>
  );
}

/** R3: the questions merged into this one, each with its own words and author; split one off or undo the merge. */
function GroupBox({ finding, onChanged }: { finding: Finding; onChanged: () => void }) {
  const g = finding.group!;
  const { busy, err, act } = useGroupAction(finding.itemKey, g.id, onChanged);
  return (
    <div className="evidence" role="group" aria-label="Merged questions">
      <div className="small muted">
        Merged by {g.mergedBy}: {g.members.length} questions asking the same thing. {g.reason}
      </div>
      <ul className="small">
        {g.members.map((m) => (
          <li key={m.findingId}>
            {memberLine(m)}{' '}
            {m.findingId !== finding.id && (
              <button className="btn ghost sm" disabled={busy} onClick={() => act('split', m.findingId)} title="This one is a different question: list it on its own again">
                Split off
              </button>
            )}
          </li>
        ))}
      </ul>
      <button className="btn ghost sm" disabled={busy} onClick={() => act('undo')}>
        Undo merge
      </button>
      {err && <div className="banner bad">{err}</div>}
    </div>
  );
}

/** R2: the AI's clearer wording of a person's question; the author uses it, edits it or keeps their own. */
function WordingBox({ finding, onChanged }: { finding: Finding; onChanged: () => void }) {
  const suggested = finding.human!.suggestion!;
  const id = finding.id.split(':').pop()!;
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(suggested);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>();
  const act = async (action: 'accept' | 'edit' | 'reject') => {
    setBusy(true);
    setErr(undefined);
    try {
      await api.wording(finding.itemKey, id, action, action === 'edit' ? text : undefined, currentUser());
      onChanged();
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="answer-found" role="group" aria-label="Suggested wording">
      <div className="row wrap" style={{ gap: 8 }}>
        <span className="badge accent" title="Suggested by the AI; the question keeps your words until you choose">AI</span>
        <span>Suggested wording:</span>
      </div>
      <blockquote>«{suggested}»</blockquote>
      {editing && <textarea className="input" aria-label="Edited wording" maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} />}
      <div className="row wrap decision-actions">
        {editing ? (
          <button className="btn accent-outline sm" disabled={busy || !text.trim()} onClick={() => act('edit')}>
            Save wording
          </button>
        ) : (
          <>
            <button className="btn accent-outline sm" disabled={busy} onClick={() => act('accept')} title="The team sees this wording; your own words stay beside it">
              Use this wording
            </button>
            <button className="btn sm" disabled={busy} onClick={() => setEditing(true)}>
              Edit
            </button>
          </>
        )}
        <button className="btn ghost sm" disabled={busy} onClick={() => act('reject')} title="The question stays as you wrote it">
          Keep mine
        </button>
      </div>
      {err && <div className="banner bad">{err}</div>}
    </div>
  );
}

/** P2: a human confirms an AI finding; it then blocks like a rule finding. */
/** R1: the Product Owner accepts a person's question for refinement (Admin on the server). */
function AcceptQuestionButton({ finding, onChanged }: { finding: Finding; onChanged: () => void }) {
  const [err, setErr] = useState<string>();
  const id = finding.id.split(':').pop()!;
  const accept = async () => {
    try {
      await api.acceptQuestion(finding.itemKey, id, currentUser());
      onChanged();
    } catch (e) {
      setErr(errMsg(e));
    }
  };
  return (
    <div className="row wrap">
      <button className="btn sm" onClick={accept} title="Take the question into refinement: from now on it counts for readiness">
        Accept for refinement
      </button>
      <span className="small muted">Until accepted it does not change readiness.</span>
      {err && <div className="banner bad">{err}</div>}
    </div>
  );
}

function ConfirmButton({ finding, onChanged }: { finding: Finding; onChanged: () => void }) {
  const [err, setErr] = useState<string>();
  const q = finding.question!;
  const confirm = async () => {
    try {
      await api.decide({ questionId: q.id, findingId: finding.id, itemKey: finding.itemKey, topic: q.topic, question: q.text, answer: 'AI finding confirmed', decidedBy: currentUser(), effect: 'confirm' });
      onChanged();
    } catch (e) {
      setErr(errMsg(e));
    }
  };
  return (
    <div className="row wrap">
      <button className="btn sm" onClick={confirm} title="The finding is real — let it block readiness">
        Confirm AI finding
      </button>
      <span className="small muted">Until confirmed it only needs attention.</span>
      {err && <div className="banner bad">{err}</div>}
    </div>
  );
}

export function QuestionBox({
  question,
  findingId,
  itemKey,
  onDecided,
  allowRisk,
  rationale,
}: {
  question: Question;
  findingId: string;
  itemKey: string;
  onDecided: () => void;
  allowRisk?: boolean;
  rationale?: string;
}) {
  const [selected, setSelected] = useState<string>();
  const [other, setOther] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>();
  const [deferring, setDeferring] = useState(false);
  const [until, setUntil] = useState('');
  const isOther = selected === 'Other';
  const answer = isOther ? other.trim() : selected;

  const submit = async (effect: Decision['effect']) => {
    const ans = effect === 'resolve' ? answer : effect === 'accept_risk' ? 'Risk accepted' : effect === 'defer' ? note.trim() || 'Deferred' : 'Not applicable';
    if (!ans || (effect === 'defer' && !until)) return;
    setBusy(true);
    setErr(undefined);
    try {
      await api.decide({
        questionId: question.id,
        findingId,
        itemKey,
        topic: question.topic,
        question: question.text,
        answer: ans,
        note: (effect !== 'defer' && note) || undefined,
        decidedBy: currentUser(),
        effect,
        ...(effect === 'defer' && { revisitOn: until }),
      });
      onDecided();
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="question">
      <div className="q row" style={{ gap: 8 }}><QuestionMark /> {question.text}</div>
      {rationale && <div className="small muted">{rationale}</div>}
      <div className="options">
        {question.options.map((o) => (
          <button key={o.id} className={`option ${selected === o.label ? 'selected' : ''}`} onClick={() => setSelected(o.label)}>
            {o.label}
          </button>
        ))}
      </div>
      {isOther && <input className="input" autoFocus maxLength={500} placeholder="Describe what should happen…" value={other} onChange={(e) => setOther(e.target.value)} />}
      {selected && <textarea className="input" maxLength={2000} placeholder="Note / rationale (optional) — becomes part of the specification" value={note} onChange={(e) => setNote(e.target.value)} />}
      <div className="row wrap decision-actions">
        <button className="btn accent-outline sm" disabled={!answer || busy} onClick={() => submit('resolve')}>
          Record decision
        </button>
        {allowRisk && (
          <>
            <button className="btn sm" disabled={busy} onClick={() => submit('accept_risk')} title="Keep the gap, but consciously accept the risk">
              Accept risk
            </button>
            <button className="btn ghost sm" disabled={busy} onClick={() => submit('dismiss')} title="The finding does not apply">
              Not applicable
            </button>
            <button className="btn ghost sm" disabled={busy} onClick={() => setDeferring(!deferring)} title="Come back to it on a date; until then it does not count for readiness">
              Defer…
            </button>
          </>
        )}
        <span className="small right decision-by">
          <span>Decision by <strong>{currentUser()}</strong></span>
          <span className="decision-by-sub">the human owns the decision</span>
        </span>
      </div>
      {deferring && (
        <div className="row wrap" role="group" aria-label="Defer the question">
          <label className="small">
            Back on <input type="date" className="input" min={tomorrow()} value={until} onChange={(e) => setUntil(e.target.value)} />
          </label>
          <input className="input" maxLength={500} placeholder="Why, or what we wait for (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
          <button className="btn sm" disabled={busy || !until} onClick={() => submit('defer')}>
            Defer until this date
          </button>
        </div>
      )}
      {err && <div className="banner bad">{err}</div>}
    </div>
  );
}
