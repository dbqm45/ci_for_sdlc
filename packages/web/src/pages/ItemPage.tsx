import { Fragment, useCallback, useEffect, useState } from 'react';
import type { ContextRef, Finding, ItemAnalysis } from '@ci/core';
import { useApp } from '../App';
import { api, currentUser, currentWorkspace, type GraphData, type ItemDetail, errMsg } from '../api';
import { FindingCard, GroupProposalBox, QuestionBox } from '../components/FindingCard';
import { CommentFindings } from '../components/CommentFindings';
import { GraphView } from '../components/GraphView';
import { SuiteDecisions } from '../components/SuiteDecisions';
import { Modal } from '../components/Modal';
import { Bar, Chevron, DIMENSION_LABELS, DateTime, EmptyState, Frame, HealthNumber, JOURNEY_LABELS, ReadinessBadge, SOURCE_LABELS, STATE_LABELS, SeverityBadge, Source, SourceLogo, Spinner, StatusBadge, StatusIcon, StatusPill, ago, healthTone, pillState } from '../components/ui';
import { SuiteIcon } from '../components/suiteIcons';
import { ChevronIcon, ListIcon, SearchIcon, SettingsIcon, SlidersIcon, SparkleIcon } from '../components/icons';
import { acTestRows, acTestsSummary } from '../lib/acTests';
import { canAskPdi, changeLabel, changeOfItem, type ChangeState } from '../lib/changes';
import { orderFindings } from '../lib/questions';

type Tab = 'findings' | 'challenge' | 'states' | 'context' | 'claims' | 'history';

/** `focusFinding`: a finding to scroll to (`#/item/KEY/FINDING`, the link pdi keeps for a decision, A2b). */
export function ItemPage({ itemKey, focusFinding }: { itemKey: string; focusFinding?: string }) {
  const { navigate, toast, refresh, version, analysis, me } = useApp();
  const [d, setD] = useState<ItemDetail>();
  const [err, setErr] = useState<string>();
  const [tab, setTab] = useState<Tab>('findings');
  const [showClosed, setShowClosed] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [forceOpen, setForceOpen] = useState(false);
  const [forceReason, setForceReason] = useState('');
  const [forceBusy, setForceBusy] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const [aiResult, setAiResult] = useState<{ added: number; total: number; errors: string[] } | { error: string }>();

  const load = useCallback(async () => {
    try {
      setD(await api.item(itemKey));
    } catch (e) {
      setErr(errMsg(e));
    }
  }, [itemKey]);
  useEffect(() => void load(), [load, version]);
  const [changes, setChanges] = useState<{ pdi: boolean; changes: ChangeState[] }>({ pdi: false, changes: [] });
  useEffect(() => void api.changes().then(setChanges).catch(() => undefined), [version]);
  const change = changeOfItem(changes.changes, itemKey, currentWorkspace());
  const askPdi = async (c: ChangeState) => {
    try {
      if (!(await api.requestApproval(c.change))) return;
      toast(`Asked pdi to approve ${c.change} — sent to pdi's inbox`);
      setChanges(await api.changes());
    } catch (e) {
      toast(errMsg(e));
    }
  };
  const focusClosed = !!focusFinding && !!d?.item.findings.some((f) => f.id === focusFinding && f.status !== 'open');
  useEffect(() => {
    if (!focusFinding || !d) return;
    if (focusClosed) setShowClosed(true);
    requestAnimationFrame(() => document.getElementById(`finding-${focusFinding}`)?.scrollIntoView({ block: 'center' }));
  }, [focusFinding, focusClosed, d]);

  const changed = useCallback(async () => {
    await load();
    await refresh();
  }, [load, refresh]);

  if (err) return <ItemNotFound itemKey={itemKey} message={err} navigate={navigate} />;
  if (!d) return <div className="empty"><Spinner /></div>;
  const a = d.item;
  const open = orderFindings(a.findings.filter((f) => f.status === 'open'));
  const closed = orderFindings(a.findings.filter((f) => f.status !== 'open'));
  const proposals = a.groupProposals ?? [];
  const openChallenges = a.challenges.filter((c) => !c.answered);
  const decisionFor = (qid?: string) => d.decisions.find((x) => x.questionId === qid);

  const approvable = a.type === 'story' || a.type === 'bug';
  // Only drift blocks: the change needs a review, not a forced approval (P4).
  const reviewNeeded = a.readiness === 'not_ready' && a.findings.some((f) => f.blocks && f.origin === 'drift') && !a.findings.some((f) => f.blocks && f.origin !== 'drift');
  const approve = async (forced?: { reason: string }) => {
    try {
      await api.approve(a.key, currentUser(), forced);
      toast(`${a.key} approved — drift will be monitored from now on`);
      await changed();
      return true;
    } catch (e) {
      toast(errMsg(e));
      return false;
    }
  };
  const closeForce = () => {
    setForceOpen(false);
    setForceReason('');
  };
  const submitForce = async () => {
    const reason = forceReason.trim();
    if (!reason) return;
    setForceBusy(true);
    const ok = await approve({ reason });
    setForceBusy(false);
    if (ok) closeForce();
  };
  const aiEnabled = !!analysis?.ai.enabled;
  const aiModel = [analysis?.ai.provider, analysis?.ai.model].filter(Boolean).join(' · ');
  const openAi = () => {
    setAiResult(undefined);
    setAiOpen(true);
  };
  const closeAi = () => {
    if (aiBusy) return;
    setAiOpen(false);
  };
  const aiReview = async () => {
    setAiBusy(true);
    setAiResult(undefined);
    const before = new Set(a.findings.filter((f) => f.origin === 'ai').map((f) => f.id));
    try {
      const r = await api.aiReview(a.key);
      const aiNow = (r.item?.findings ?? []).filter((f) => f.origin === 'ai');
      setAiResult({ added: aiNow.filter((f) => !before.has(f.id)).length, total: aiNow.length, errors: r.errors });
      await changed();
    } catch (e) {
      setAiResult({ error: errMsg(e) });
    } finally {
      setAiBusy(false);
    }
  };

  const conflicts = open.filter(isFramedConflict);
  const listed = open.filter((f) => !isFramedConflict(f));
  const readyDims = a.dimensions.filter((x) => x.status === 'ok').length;
  const openQuestions = open.filter((f) => f.question && !f.mergedInto).length;
  const sources = [...new Set([...(d.source ? ['jira'] : []), ...[...a.context.documents, ...a.context.frames].map((x) => x.source).filter((x): x is NonNullable<typeof x> => !!x), ...(a.acTests ? ['test'] : [])])];
  const askQuestion = () => {
    setTab('findings');
    requestAnimationFrame(() => document.getElementById('ask-question')?.focus());
  };

  return (
    <div className="page q-item">
      <header className="q-item-head">
        <div className="q-item-head__text">
          <div className="q-item-meta dis-mono">
            <span>{a.key}</span>
            <span aria-hidden="true">·</span>
            <span className="q-item-type">{a.type}</span>
            {a.epicKey && (
              <>
                <span aria-hidden="true">·</span>
                <span>
                  Epic: <a href={`#/item/${a.epicKey}`}>{a.epicKey}</a>
                </span>
              </>
            )}
            {a.featureKey && (
              <>
                <span aria-hidden="true">·</span>
                <span>
                  Feature: <a href={`#/item/${a.featureKey}`}>{a.featureKey}</a>
                </span>
              </>
            )}
            {d.source?.status && (
              <span className="dis-tag" title="Status in Jira">
                {d.source.status}
              </span>
            )}
            {a.domain && (
              <span className="dis-tag" title={a.domain.alternatives.map((x) => `${x.name} ${Math.round(x.confidence * 100)}%`).join(', ') || 'No alternatives'}>
                Domain: {a.domain.name} · {Math.round(a.domain.confidence * 100)}%
              </span>
            )}
          </div>
          <h1 className="q-item-title">
            <span className="dis-sr">{a.key} — </span>
            {a.title}
          </h1>
          <div className="q-item-pills">
            <ReadinessBadge readiness={a.readiness} />
            <StatusBadge status={a.healthStatus} />
            {a.dimensions.length > 0 && (
              <StatusPill state={readyDims === a.dimensions.length ? 'ok' : 'waiting'} title="Readiness dimensions without open problems">
                {readyDims} of {a.dimensions.length} ready
              </StatusPill>
            )}
            {conflicts.length > 0 && (
              <StatusPill state="problem">
                {conflicts.length} conflict{conflicts.length > 1 ? 's' : ''}
              </StatusPill>
            )}
            {openQuestions > 0 && (
              <StatusPill state="progress">
                {openQuestions} open question{openQuestions > 1 ? 's' : ''}
              </StatusPill>
            )}
            {d.approval && (
              <StatusPill state={d.approval.forced ? 'waiting' : 'ok'} title={`Approved by ${d.approval.approvedBy}${d.approval.reason ? ` — reason: ${d.approval.reason}` : ''}`}>
                {d.approval.forced ? 'Force-approved' : 'Approved'} {ago(d.approval.approvedAt)} · drift monitored
              </StatusPill>
            )}
            {change && (
              <span className="dis-tag" title="The pdi change of this story (label change:CHG-n); pdi decides its approval">
                {changeLabel(change)}
              </span>
            )}
            {change?.requested && (
              <span className="muted small" title={`gate.requested ${change.requested.event}`}>
                asked pdi {ago(change.requested.at)} ({change.requested.by})
              </span>
            )}
          </div>
          {d.approval?.reason && <p className="muted small q-item-reason">Reason: {d.approval.reason}</p>}
        </div>
        <div className="q-item-actions">
          {a.url && (
            <a className="dis-btn" href={a.url} target="_blank" rel="noreferrer">
              Open in Jira
            </a>
          )}
          <button className="dis-btn" onClick={askQuestion} title="Ask a question for refinement on this item">
            Ask a question
          </button>
          {canAskPdi(changes.pdi, change) && (
            <button className="dis-btn" onClick={() => void askPdi(change)} title={`Send "Approve for implementation" of ${change.change} to pdi's inbox with what still blocks its stories`}>
              Ask pdi to approve {change.change}
            </button>
          )}
          <button className="dis-btn" onClick={openAi} disabled={aiBusy} title="Semantic review + adversarial questions by the configured AI provider">
            {aiBusy ? <Spinner /> : <SparkleIcon size={15} />} AI review
          </button>
          {d.approval && reviewNeeded && (
            <button className="dis-btn dis-btn--primary" onClick={() => approve()} title="The approved specification changed in meaning. Re-approve to accept the change as the new baseline.">
              Re-approve after review
            </button>
          )}
          {d.approval ? (
            <button className="dis-btn" onClick={async () => (await api.unapprove(a.key), changed())}>
              Withdraw approval
            </button>
          ) : !approvable ? null : a.readiness === 'not_ready' ? (
            <button className="dis-btn dis-btn--danger" onClick={() => setForceOpen(true)} title="Approve despite blocking issues — a reason is required and recorded in the audit log">
              Force approve…
            </button>
          ) : (
            <button className="dis-btn dis-btn--primary" onClick={() => approve()} title="Freeze the current specification as the baseline for drift detection">
              Approve for implementation
            </button>
          )}
        </div>
      </header>

      {a.blockingIssues.length > 0 && (
        <div className="dis-banner dis-banner--problem q-item-banner">
          <div className="dis-banner__text">
            <strong>{a.readiness === 'not_ready' ? `${a.blockingIssues.length} blocking issue${a.blockingIssues.length > 1 ? 's' : ''}` : 'Attention'}:</strong>{' '}
            {a.blockingIssues.map((b, i) => (
              <span key={b}>
                {i > 0 && ' · '}
                {i + 1}. {b}
              </span>
            ))}
          </div>
        </div>
      )}

      <div className="split q-item-split">
        <div className="col q-item-main">
          {conflicts.map((f) => (
            <ConflictFrame key={f.id} finding={f} onChanged={changed} />
          ))}

          {d.source && (d.source.description || d.source.acceptanceCriteria.length > 0) && (
            <Frame title="Specification (Jira)">
              <div className="spec-body">
              {!d.source.description && d.source.acceptanceCriteria.length === 0 && d.source.businessRules.length === 0 && !d.decisions.some((x) => x.effect === 'resolve') && (
                <p className="muted">No description, acceptance criteria or business rules in Jira.</p>
              )}
              {d.source.description && <p style={{ whiteSpace: 'pre-wrap' }}>{d.source.description}</p>}
              {d.source.acceptanceCriteria.length > 0 && (
                <>
                  <h3 style={{ margin: '8px 0 4px' }}>Acceptance criteria</h3>
                  <ol style={{ margin: 0, paddingLeft: 20 }}>
                    {d.source.acceptanceCriteria.map((c) => (
                      <li key={c}>{c}</li>
                    ))}
                  </ol>
                </>
              )}
              {d.source.businessRules.length > 0 && (
                <>
                  <h3 style={{ margin: '8px 0 4px' }}>Business rules</h3>
                  <ul style={{ margin: 0, paddingLeft: 20 }}>
                    {d.source.businessRules.map((c) => (
                      <li key={c}>{c}</li>
                    ))}
                  </ul>
                </>
              )}
              {d.decisions.filter((x) => x.effect === 'resolve').length > 0 && (
                <>
                  <h3 style={{ margin: '10px 0 4px' }}>Decisions</h3>
                  <ul style={{ margin: 0, paddingLeft: 20 }}>
                    {d.decisions
                      .filter((x) => x.effect === 'resolve')
                      .map((x) => (
                        <li key={x.id}>
                          <span className="muted">{x.question}</span> → <strong>{x.answer}</strong>
                          {x.note && <span className="muted"> ({x.note})</span>}
                        </li>
                      ))}
                  </ul>
                </>
              )}
              </div>
            </Frame>
          )}

          <CommentFindings itemKey={a.key} data={d.commentFindings} me={me} toast={toast} onChanged={(commentFindings) => setD({ ...d, commentFindings })} />

          {a.rollup && <EpicRollup a={a} children={d.children} navigate={navigate} />}
          {a.releasePlan && <ReleasePlanPanel a={a} children={d.children} navigate={navigate} />}
          <SuiteDecisions change={change?.change} />

          <section className="dis-frame q-frame q-tabs-frame" aria-label="Analysis">
            <div className="dis-tabs q-tabs">
              <Tabb id="findings" tab={tab} set={setTab} label={`Findings (${listed.length})`} />
              {a.type === 'story' && <Tabb id="challenge" tab={tab} set={setTab} label={`Challenge this feature (${openChallenges.length})`} />}
              {a.states && <Tabb id="states" tab={tab} set={setTab} label="States & journeys" />}
              <Tabb id="context" tab={tab} set={setTab} label={`Context (${a.context.documents.length + a.context.frames.length + a.context.requirements.length})`} />
              <Tabb id="claims" tab={tab} set={setTab} label={`Claims (${a.claims.length})`} />
              <Tabb id="history" tab={tab} set={setTab} label={`Drift (${d.drift.length})`} />
            </div>
            <div className="dis-card q-frame__body col q-tab-body">
              {tab === 'findings' && (
                <>
                  <AskQuestion itemKey={a.key} onAsked={changed} />
                  {proposals.map((p) => (
                    <GroupProposalBox key={p.id} itemKey={a.key} proposal={p} onChanged={changed} />
                  ))}
                  {conflicts.length > 0 && (
                    <p className="small muted">
                      {conflicts.length === 1 ? 'The conflict between sources is' : `The ${conflicts.length} conflicts between sources are`} shown above.
                    </p>
                  )}
                  {open.length === 0 && <div className="empty">No open findings. {a.readiness === 'ready' && 'This item is ready for implementation.'}</div>}
                  {listed.map((f) => (
                    <FindingCard key={f.id} finding={f} onChanged={changed} />
                  ))}
                  {closed.length > 0 && (
                    <button className="btn ghost sm row" onClick={() => setShowClosed(!showClosed)}>
                      <Chevron open={showClosed} /> {closed.length} resolved / accepted finding{closed.length > 1 ? 's' : ''}
                    </button>
                  )}
                  {showClosed && closed.map((f) => <FindingCard key={f.id} finding={f} decision={decisionFor(f.question?.id)} onChanged={changed} />)}
                </>
              )}
              {tab === 'challenge' && <Challenges a={a} onChanged={changed} decisions={d.decisions} />}
              {tab === 'states' && <States a={a} />}
              {tab === 'context' && <ContextTab a={a} />}
              {tab === 'claims' && <Claims a={a} />}
              {tab === 'history' && (
                <div className="list">
                  {d.drift.length === 0 && <div className="empty">No drift recorded for this item.</div>}
                  {d.drift.map((e) => (
                    <div key={e.id} className="li">
                      <SeverityBadge severity={e.severity} />
                      <div className="col" style={{ gap: 2 }}>
                        <span>{e.summary}</span>
                        <span className="small muted"><DateTime iso={e.at} /></span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>
        </div>

        <div className="col q-item-aside">
          <Frame title="Readiness" aside={<span className={`q-score q-score--${pillState(healthTone(a.healthStatus))}`}>{a.health}</span>}>
            <ul className="q-dims">
              {a.dimensions.map((x) => {
                const st = pillState(x.status === 'ok' ? 'ok' : x.status === 'warn' ? 'warn' : 'bad');
                return (
                  <li key={x.dimension} className="q-dim" title={x.notes.join('\n') || undefined}>
                    <span className="q-dim__label">{DIMENSION_LABELS[x.dimension]}</span>
                    <Bar value={x.score} tone={x.status === 'ok' ? 'ok' : x.status === 'warn' ? 'warn' : 'bad'} />
                    <span className="q-dim__num">{x.score}%</span>
                    <span className={`q-dim__state q-dim__state--${st}`}>
                      <SuiteIcon name={st} />
                      <span className="dis-sr">{st === 'ok' ? 'ready' : st === 'waiting' ? 'needs attention' : 'problem'}</span>
                    </span>
                  </li>
                );
              })}
            </ul>
            {sources.length > 0 && (
              <dl className="q-facts">
                <dt>Sources</dt>
                <dd>
                  {sources.map((x) => (
                    <Source key={x} source={x} />
                  ))}
                </dd>
              </dl>
            )}
            <p className="small muted q-note">Health is not a grade: a single critical finding makes the item NOT READY regardless of the average.</p>
          </Frame>

          {a.checklist.length > 0 && (
            <Frame title="Checklist">
              <div className="checklist">
                {a.checklist.map((g) => (
                  <div key={g.group}>
                    <h4>{g.group}</h4>
                    {g.items.map((i) => (
                      <div className="check-item" key={i.label}>
                        <StatusIcon status={i.status === 'ok' ? 'ok' : i.status === 'warn' ? 'warn' : 'bad'} />
                        <span>{i.label}</span>
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            </Frame>
          )}

          {a.tasks && (
            <Frame title={`Story ↔ tasks coverage · ${a.tasks.percent}%`}>
              <div className="col" style={{ gap: 6 }}>
                {a.tasks.requirements.map((r) => (
                  <div className="check-item" key={r.criterion}>
                    <StatusIcon status={r.coveredBy.length ? 'ok' : 'bad'} />
                    <span className="small">
                      {r.criterion} {r.coveredBy.length > 0 && <span className="muted">({r.coveredBy.join(', ')})</span>}
                    </span>
                  </div>
                ))}
              </div>
            </Frame>
          )}

          {a.acTests && (
            <Frame title={`Acceptance criteria ↔ tests · ${acTestsSummary(a.acTests).passing}/${acTestsSummary(a.acTests).total} passing`}>
              <div className="col" style={{ gap: 6 }}>
                {acTestRows(a.acTests, d.source ?? { acceptanceCriteria: [] }).map((r) => (
                  <div className="check-item" key={r.ac}>
                    <StatusIcon status={r.icon} />
                    <span className="small">
                      <strong>{r.ac}</strong> {r.text}
                      {r.tests.length === 0 && <span className="muted"> — no test</span>}
                      {r.tests.map((t) => (
                        <span key={t.name} className="muted" style={{ display: 'block' }}>
                          {t.status === 'failed' ? '✗' : t.status === 'skipped' ? '–' : '✓'} {t.name}
                          {t.message && `: ${t.message}`}
                        </span>
                      ))}
                    </span>
                  </div>
                ))}
              </div>
            </Frame>
          )}

          {a.traits.length > 0 && (
            <Frame title="Detected traits">
              <div className="row wrap">
                {a.traits.map((t) => (
                  <span key={t} className="dis-tag">
                    {t}
                  </span>
                ))}
              </div>
              <p className="small muted" style={{ marginBottom: 0 }}>
                Traits drive which states, journeys and questions are expected.
              </p>
            </Frame>
          )}
        </div>
      </div>
      <Modal
        open={forceOpen}
        title={`Force approve ${a.key}?`}
        onClose={closeForce}
        footer={
          <>
            <button className="btn" onClick={closeForce} disabled={forceBusy}>
              Cancel
            </button>
            <button className="btn danger" onClick={submitForce} disabled={!forceReason.trim() || forceBusy}>
              {forceBusy ? <Spinner /> : null} Force approve
            </button>
          </>
        }
      >
        <p>
          <strong>{a.key}</strong> has {a.blockingIssues.length || 'open'} blocking issue{a.blockingIssues.length === 1 ? '' : 's'}. Approving freezes the current
          specification as the baseline for drift detection.
        </p>
        {a.blockingIssues.length > 0 && (
          <ul className="modal-issues">
            {a.blockingIssues.map((b) => (
              <li key={b}>
                <StatusIcon status="bad" /> {b}
              </li>
            ))}
          </ul>
        )}
        <label className="field">
          <span>
            Why approve it anyway? <span className="faint">(required, stored in the audit log)</span>
          </span>
          <textarea
            className="input"
            data-autofocus
            maxLength={1000}
            rows={3}
            placeholder="e.g. Release deadline agreed with the PO; retry behaviour will be specified in PAY-130."
            value={forceReason}
            onChange={(e) => setForceReason(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void submitForce();
            }}
          />
        </label>
      </Modal>

      <Modal
        open={aiOpen}
        title={`AI review of ${a.key}`}
        onClose={closeAi}
        footer={
          !aiEnabled ? (
            <>
              <button className="btn" onClick={closeAi}>
                Cancel
              </button>
              <button
                className="btn primary"
                onClick={() => {
                  setAiOpen(false);
                  navigate('/settings');
                }}
              >
                <SettingsIcon size={15} /> Open Settings
              </button>
            </>
          ) : aiResult && !('error' in aiResult) && !aiResult.errors.length ? (
            aiResult.added > 0 ? (
              <>
                <button className="btn" onClick={closeAi}>
                  Close
                </button>
                <button
                  className="btn primary"
                  onClick={() => {
                    setTab('findings');
                    setAiOpen(false);
                  }}
                >
                  Show findings
                </button>
              </>
            ) : (
              <button className="btn primary" onClick={closeAi}>
                Close
              </button>
            )
          ) : (
            <>
              <button className="btn" onClick={closeAi} disabled={aiBusy}>
                {aiResult ? 'Close' : 'Cancel'}
              </button>
              <button className="btn primary" onClick={aiReview} disabled={aiBusy} data-autofocus>
                {aiBusy ? <Spinner /> : <SparkleIcon size={15} />} {aiBusy ? 'Reviewing…' : aiResult ? 'Try again' : 'Run AI review'}
              </button>
            </>
          )
        }
      >
        {!aiEnabled ? (
          <>
            <p>
              No AI provider is configured, so only the deterministic rules ran on <strong>{a.key}</strong>.
            </p>
            <p className="muted small">Choose a provider (Amazon Bedrock, Anthropic, OpenAI, Azure OpenAI or a custom endpoint) in Settings → AI provider.</p>
          </>
        ) : aiResult && 'error' in aiResult ? (
          <div className="banner bad">{aiResult.error}</div>
        ) : aiResult ? (
          <>
            <p className="row" style={{ gap: 8 }}>
              <StatusIcon status={aiResult.errors.length ? 'warn' : 'ok'} />
              {aiResult.errors.length ? 'AI review finished with errors.' : 'AI review complete.'}
            </p>
            <p>
              {aiResult.added > 0 ? (
                <>
                  <strong>{aiResult.added}</strong> new AI finding{aiResult.added === 1 ? '' : 's'} added
                </>
              ) : (
                'No new AI findings'
              )}{' '}
              · {aiResult.total} AI finding{aiResult.total === 1 ? '' : 's'} on {a.key} in total. Each one cites its evidence and is marked <span className="badge accent">AI</span>.
            </p>
            {aiResult.errors.length > 0 && (
              <ul className="modal-issues">
                {aiResult.errors.map((e) => (
                  <li key={e}>
                    <StatusIcon status="bad" /> {e}
                  </li>
                ))}
              </ul>
            )}
          </>
        ) : (
          <>
            <p>
              The semantic reviewer reads the Jira story together with its linked Confluence pages and Figma frames, and looks for gaps,
              conflicts and ambiguities that the rules cannot catch.
            </p>
            <ul className="modal-facts">
              <li>
                <span className="faint">Provider</span> {aiModel || 'configured in Settings'}
              </li>
              <li>
                <span className="faint">Scope</span> {a.key} only — the rest of the backlog is not re-reviewed
              </li>
              <li>
                <span className="faint">Data</span> product definition only; source code is never read or sent
              </li>
            </ul>
            <p className="muted small">New findings are added to the Findings tab and marked AI. Findings that would block can require human confirmation, depending on the policy.</p>
          </>
        )}
      </Modal>
    </div>
  );
}

function ItemNotFound({ itemKey, message, navigate }: { itemKey: string; message: string; navigate: (p: string) => void }) {
  const { analysis } = useApp();
  return (
    <div className="page">
      <div className="page-head">
        <div className="col" style={{ gap: 10 }}>
          <a href="#/backlog" className="back-link">
            <ChevronIcon size={14} style={{ transform: 'rotate(180deg)' }} />
            Backlog
          </a>
          <div className="row" style={{ gap: 12 }}>
            <h1>{itemKey}</h1>
            <span className="badge badge-outline">
              <span className="sdot sdot-info" aria-hidden="true" /> Not found
            </span>
          </div>
        </div>
      </div>
      <section className="card" style={{ padding: 12 }}>
        <div className="empty-state empty-state-lg">
          <span className="empty-state-icon">
            <SearchIcon size={22} />
          </span>
          <strong>No work item {itemKey}</strong>
          <p>
            {itemKey} is not part of the latest analysis
            {analysis && (
              <>
                {' '}of <strong>{analysis.project.name}</strong>
              </>
            )}
            . It may have been deleted or moved in Jira, or it does not match the project key and JQL filter in Settings.
            <span className="sr-only"> ({message})</span>
          </p>
          {analysis && (
            <div className="empty-state-chips">
              <span className="chip">
                <span className="faint">Last analysis</span> {ago(analysis.analyzedAt)}
              </span>
              <span className="chip">
                <span className="faint">Items analyzed</span> {analysis.items.length}
              </span>
            </div>
          )}
          <div className="row" style={{ marginTop: 6 }}>
            <button className="btn primary" onClick={() => navigate('/backlog')}>
              <ListIcon size={15} /> Go to backlog
            </button>
            <button className="btn" onClick={() => navigate('/settings')}>
              <SlidersIcon size={15} /> Check Jira filter
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}

/** A conflict between sources gets its own frame on the story screen, its sources side by side (Q3, the canvas). */
function isFramedConflict(f: Finding): boolean {
  return f.category === 'CONFLICT' && !f.mergedInto && f.evidence.length >= 2;
}

function ConflictFrame({ finding, onChanged }: { finding: Finding; onChanged: () => void }) {
  const headId = `conflict-${finding.id}`;
  return (
    <section className="dis-frame q-frame q-conflict" aria-labelledby={headId}>
      <div className="dis-frame__head q-frame__head">
        <h2 className="dis-frame__title q-conflict__title" id={headId}>
          <span className="dis-attn__icon dis-attn__icon--problem q-conflict__icon" aria-hidden="true">
            <SuiteIcon name="problem" size={16} />
          </span>
          {finding.title}
        </h2>
        <span className="q-conflict__meta">
          <SeverityBadge severity={finding.severity} />
          {finding.origin === 'ai' && <span className="dis-tag" title="Found by the semantic AI reviewer — backed by cited evidence">AI</span>}
          <span className="dis-mono dis-muted" title="Rule that produced this finding">{finding.ruleId}</span>
        </span>
      </div>
      <div className="q-conflict__sources">
        {finding.evidence.map((e, i) => (
          <div key={i} className="dis-card q-source">
            <span className="q-source__head">
              <span className="q-source__logo">
                <SourceLogo source={e.source} size={16} />
              </span>
              <strong>{SOURCE_LABELS[e.source] ?? e.source}</strong>
              {e.url ? (
                <a className="dis-muted q-source__title" href={e.url} target="_blank" rel="noreferrer">
                  {e.title} ↗
                </a>
              ) : (
                <span className="dis-muted q-source__title">{e.title}</span>
              )}
            </span>
            {e.excerpt && <blockquote className="q-source__quote">“{e.excerpt}”</blockquote>}
          </div>
        ))}
      </div>
      <div className="dis-card q-frame__body">
        <FindingCard finding={finding} onChanged={onChanged} framed />
      </div>
    </section>
  );
}

function Tabb({ id, tab, set, label }: { id: Tab; tab: Tab; set: (t: Tab) => void; label: string }) {
  return (
    <button className={`dis-tab ${tab === id ? 'is-active' : ''}`} aria-pressed={tab === id} onClick={() => set(id)}>
      {label}
    </button>
  );
}

function EpicRollup({ a, children, navigate }: { a: ItemAnalysis; children: ItemDetail['children']; navigate: (p: string) => void }) {
  const r = a.rollup!;
  return (
    <Frame title={`Epic analysis · ${r.stories} stories`}>
      <div className="grid g3" style={{ marginBottom: 12 }}>
        <div>
          <div className="small muted">Requirements coverage</div>
          <strong>{r.requirementsCoverage}%</strong>
          <Bar value={r.requirementsCoverage} />
        </div>
        <div>
          <div className="small muted">Design coverage</div>
          <strong>{r.designCoverage}%</strong>
          <Bar value={r.designCoverage} />
        </div>
        <div>
          <div className="small muted">Documentation coverage</div>
          <strong>{r.documentationCoverage}%</strong>
          <Bar value={r.documentationCoverage} />
        </div>
      </div>
      {r.highlights.map((h) => (
        <div key={h} className="small row" style={{ gap: 6, color: 'var(--warn)' }}>
          <StatusIcon status="warn" /> {h}
        </div>
      ))}
      <table className="table" style={{ marginTop: 12 }}>
        <tbody>
          {children.map((c) => (
            <tr key={c.key} className="clickable" onClick={() => navigate(`/item/${c.key}`)}>
              <td className="key">{c.key}</td>
              <td className="type">{c.type}</td>
              <td>{c.title}</td>
              <td>
                <StatusBadge status={c.readiness} />
              </td>
              <td style={{ textAlign: 'right' }}>
                <HealthNumber value={c.health} status={c.healthStatus} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Frame>
  );
}

/** G1.2: the epic's release lines R1…Rn (R1 = MVP) from its stories, with the open REL findings. */
function ReleasePlanPanel({ a, children, navigate }: { a: ItemAnalysis; children: ItemDetail['children']; navigate: (p: string) => void }) {
  const p = a.releasePlan!;
  const titleOf = new Map(children.map((c) => [c.key, c.title]));
  const warnings = a.findings.filter((f) => f.status === 'open' && f.dimension === 'delivery');
  const mvp = p.lines.find((l) => l.id === 'R1');
  const rows = [...p.lines.map((l) => ({ id: l.id, label: l.id === 'R1' ? 'R1 · MVP' : l.id, stories: l.stories })), ...(p.unassigned.length ? [{ id: '-', label: 'No release line', stories: p.unassigned }] : [])];
  return (
    <Frame title="Release plan">
      <p className="small muted" style={{ marginTop: 0 }}>
        {p.stories === 0 ? 'No stories yet.' : mvp ? `MVP (R1) holds ${mvp.stories.length} of ${p.stories} stories (${p.mvpPercent}%).` : `No MVP yet: none of the ${p.stories} stories is in release line R1.`} Lines come from the stories&apos; release:R1… labels.
      </p>
      {warnings.map((f) => (
        <div key={f.id} className="small row" style={{ gap: 6, color: f.severity === 'critical' ? 'var(--bad)' : 'var(--warn)' }}>
          <StatusIcon status={f.severity === 'critical' ? 'bad' : 'warn'} /> {f.title}
        </div>
      ))}
      {rows.length > 0 && (
        <table className="table" style={{ marginTop: 12 }} aria-label="Release lines">
          <tbody>
            {rows.map((l) => (
              <tr key={l.id}>
                <th scope="row" className="mono small" style={{ width: 120, textAlign: 'left' }}>{l.label}</th>
                <td>
                  {l.stories.map((k) => (
                    <button key={k} className="btn sm" style={{ margin: '2px 6px 2px 0' }} title={titleOf.get(k)} onClick={() => navigate(`/item/${k}`)}>
                      {k}
                    </button>
                  ))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Frame>
  );
}

/** R1: anyone on the team adds a question or thought to the item; it shows with the author for the whole team. */
function AskQuestion({ itemKey, onAsked }: { itemKey: string; onAsked: () => void }) {
  const [text, setText] = useState('');
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>();
  const ask = async () => {
    setBusy(true);
    setErr(undefined);
    try {
      await api.askQuestion(itemKey, text.trim(), link.trim() || undefined, currentUser());
      setText('');
      setLink('');
      onAsked();
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="col" style={{ gap: 6 }}>
      <label className="small muted" htmlFor="ask-question">
        Add a question or thought for refinement — the team sees it with your name; it counts for readiness once the Product Owner accepts it.
      </label>
      <textarea id="ask-question" rows={2} maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} placeholder="What should happen if…?" />
      <div className="row wrap" style={{ gap: 8 }}>
        <input id="ask-question-link" type="url" maxLength={500} value={link} onChange={(e) => setLink(e.target.value)} placeholder="Link (optional)" style={{ flex: 1, minWidth: 200 }} />
        <button className="btn sm" disabled={busy || !text.trim()} onClick={ask}>
          Add question
        </button>
      </div>
      {err && <div className="banner bad">{err}</div>}
    </div>
  );
}

function Challenges({ a, onChanged, decisions }: { a: ItemAnalysis; onChanged: () => void; decisions: ItemDetail['decisions'] }) {
  const open = a.challenges.filter((c) => !c.answered);
  const answered = a.challenges.filter((c) => c.answered);
  return (
    <>
      <p className="muted" style={{ margin: 0 }}>
        Adversarial review — <em>assume the specification is incomplete and try to break it.</em> Scenarios already answered by Jira, Confluence or a decision are listed below.
      </p>
      {open.length === 0 && <div className="empty">Every probed scenario is answered.</div>}
      {open.map((c) => (
        <div key={c.id} className="col" style={{ gap: 4 }}>
          {c.origin === 'ai' && <span className="badge accent" style={{ alignSelf: 'flex-start' }}>AI</span>}
          <QuestionBox question={c.question} findingId={c.id} itemKey={a.key} onDecided={onChanged} rationale={c.rationale} />
        </div>
      ))}
      {answered.length > 0 && <h3 style={{ marginTop: 8 }}>Answered</h3>}
      {answered.map((c) => (
        <div key={c.id} className="check-item">
          <StatusIcon status="ok" />
          <div className="col" style={{ gap: 2 }}>
            <span>{c.question.text}</span>
            <span className="small muted">
              {c.decision ? `Decision: ${c.decision}` : c.answeredBy ? <>Answered by <Source source={c.answeredBy.source} /> {c.answeredBy.title}{c.answeredBy.excerpt && <> — “{c.answeredBy.excerpt}”</>}</> : 'Answered in the specification'}
              {decisions.find((x) => x.questionId === c.id) && ' · '}
            </span>
          </div>
        </div>
      ))}
    </>
  );
}

function States({ a }: { a: ItemAnalysis }) {
  const s = a.states!;
  return (
    <>
      <h3>State machine coverage</h3>
      <p className="small muted" style={{ margin: 0 }}>
        States required by the feature (from acceptance criteria and detected traits) compared with requirements and Figma.
      </p>
      <div className="states">
        {s.required.map(({ state, because }) => {
          const inD = s.inDesign.includes(state);
          const inR = s.inRequirements.includes(state) || state === 'idle';
          return (
            <div key={state} className={`state ${!inD && !inR ? 'missing' : !inD || !inR ? 'partial' : ''}`}>
              <div className="name">{STATE_LABELS[state]}</div>
              <div className="why">{because}</div>
              <div className="state-flags">
                <span className="row" style={{ gap: 5, color: inR ? 'var(--ok)' : 'var(--bad)' }}><StatusIcon status={inR ? 'ok' : 'bad'} /> Requirements</span>
                <span className="row" style={{ gap: 5, color: inD ? 'var(--ok)' : 'var(--bad)' }}><StatusIcon status={inD ? 'ok' : 'bad'} /> Figma</span>
              </div>
            </div>
          );
        })}
      </div>
      {a.journeys && (
        <>
          <h3 style={{ marginTop: 12 }}>User journey coverage · {a.journeys.percent}%</h3>
          <p className="small muted" style={{ margin: 0 }}>
            Not a quality grade — the share of expected paths that are defined somewhere in the specification.
          </p>
          <table className="table">
            <tbody>
              {a.journeys.journeys.map((j) => (
                <tr key={j.journey}>
                  <td style={{ width: 24 }}>
                    <StatusIcon status={j.covered ? 'ok' : 'bad'} />
                  </td>
                  <td>{JOURNEY_LABELS[j.journey]}</td>
                  <td className="row" style={{ gap: 10 }}>
                    {j.where.map((w) => (
                      <Source key={w} source={w} />
                    ))}
                    {j.where.length === 0 && <span className="small faint">not defined anywhere</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </>
  );
}

function ContextTab({ a }: { a: ItemAnalysis }) {
  const [graph, setGraph] = useState<GraphData>();
  useEffect(() => void api.graph(a.key).then(setGraph).catch(() => undefined), [a.key]);
  // The section header carries the source logo + name; rows only repeat it when they come from another source.
  const group = (source: string, title: string, refs: ContextRef[]) => (
    <div>
      <h3 className="row context-group-head">
        <SourceLogo source={source} size={17} /> {title}
      </h3>
      {refs.length === 0 && <div className="small faint">Nothing found.</div>}
      {refs.map((r) => (
        <div key={r.entityId} className="row small" style={{ padding: '4px 0', alignItems: 'flex-start' }}>
          {r.source !== source && <Source source={r.source} />}
          <div className="col" style={{ gap: 0, flex: 1 }}>
            {r.url ? (
              <a href={r.url} target="_blank" rel="noreferrer">
                {r.title}
              </a>
            ) : (
              <span>{r.title}</span>
            )}
            <span className="faint">
              {r.relation.replace('_', ' ')} · {r.via} · {r.reason}
            </span>
          </div>
          <span className={`badge ${r.confidence >= 0.8 ? 'ok' : r.confidence >= 0.45 ? '' : 'warn'}`} title="Confidence">
            {Math.round(r.confidence * 100)}%
          </span>
        </div>
      ))}
    </div>
  );
  return (
    <>
      <p className="small muted" style={{ margin: 0 }}>
        Context discovery: explicit links from the source systems plus semantically discovered artifacts. Items below 45% confidence are shown but not used as evidence.
      </p>
      {graph && <GraphView data={graph} />}
      <div className="grid">
        {group('jira', 'Jira', a.context.requirements)}
        {group('confluence', 'Confluence', a.context.documents.filter((d) => d.source !== 'code' && d.source !== 'api'))}
        {a.context.documents.some((d) => d.source === 'api') && group('api', 'API (OpenAPI)', a.context.documents.filter((d) => d.source === 'api'))}
        {a.context.documents.some((d) => d.source === 'code') && group('code', 'Code (tf)', a.context.documents.filter((d) => d.source === 'code'))}
        {group('figma', 'Figma', a.context.frames)}
      </div>
    </>
  );
}

function Claims({ a }: { a: ItemAnalysis }) {
  if (!a.claims.length) return <div className="empty">No normalized claims (timeouts, limits, idempotency, processing mode…) found in this item's context.</div>;
  return (
    <>
      <p className="small muted" style={{ margin: 0 }}>
        Claims are normalized statements extracted from every source. Different values for the same subject + attribute are reported as conflicts.
      </p>
      <table className="table">
        <thead>
          <tr>
            <th>Subject</th>
            <th>Attribute</th>
            <th>Value</th>
            <th>Source</th>
            <th>Statement</th>
          </tr>
        </thead>
        <tbody>
          {a.claims.map((c) => (
            <tr key={c.id}>
              <td>{c.subject}</td>
              <td>{c.attribute.replace('_', ' ')}</td>
              <td>
                <strong>
                  {String(c.value)}
                  {c.unit && ` ${c.unit}`}
                </strong>
              </td>
              <td>
                <Source source={c.evidence.source} /> <span className="small">{c.evidence.title}</span>
              </td>
              <td className="small muted">{c.text}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
