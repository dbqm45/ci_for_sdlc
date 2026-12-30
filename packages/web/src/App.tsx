import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { api, currentUser, currentWorkspace, loginUrl, SUITE_LOGIN_URL, readToken, setAccountsMode, setWorkspace, workspaceApi, type AnalysisResult, errMsg } from './api';
import { disabledReason, loginErrorFrom, offersSuiteLogin, roleLabel, showLogin, startWorkspace, type Me } from './lib/account';
import { WorkspaceSelect } from './components/WorkspaceSelect';
import { hashPath, parseHashPath } from './lib/workspace';
import { ago, Spinner, StatusPill } from './components/ui';
import { ActivityIcon, CircleCheckIcon, ClockIcon, FileTextIcon, GitCompareIcon, ListIcon, RefreshIcon, SettingsIcon, TargetIcon, UserIcon } from './components/icons';
import { SuiteIcon } from './components/suiteIcons';
import { subscribeEvents } from './lib/sse';
import { APP_NAME, initials, pageLabel, PRODUCT_NAME, tabTitle } from './lib/shell';
import mark from './design/marks/di-definition.svg?url';
import { Overview } from './pages/Overview';
import { Backlog } from './pages/Backlog';
import { ItemPage } from './pages/ItemPage';
import { Decisions } from './pages/Decisions';
import { Drift } from './pages/Drift';
import { Impact } from './pages/Impact';
import { Settings } from './pages/Settings';
import { Audit } from './pages/Audit';
import { BetaApply } from './pages/BetaApply';
import { Operator } from './pages/Operator';
import { SurveyPreview } from './pages/SurveyPreview';
import { Survey } from './pages/Survey';
import { LocalBar, LocalLogin, LocalMailbox } from './pages/LocalBeta';
import { betaNow, localPage } from './lib/localBeta';
import { betaBlockReason, betaLabel, sampleDataNotice, surveyDueText } from './lib/beta';
import { SuiteSwitcher } from './components/SuiteSwitcher';
import { OrganizationSwitcher } from './components/OrganizationSwitcher';

type Analysis = AnalysisResult & { running?: boolean; lastReason?: string };

interface AppCtx {
  analysis?: Analysis;
  refresh: () => Promise<void>;
  runAnalysis: () => Promise<void>;
  setAnalysis: (a: Analysis) => void;
  toast: (msg: string) => void;
  navigate: (path: string) => void;
  version: number;
  /** Who is logged in (accounts mode); undefined until GET /api/auth/me answers. */
  me?: Me;
  /** Reads GET /api/auth/me again (after a beta survey, its state changes). */
  refreshMe: () => Promise<void>;
}

const Ctx = createContext<AppCtx>(null as unknown as AppCtx);
export const useApp = () => useContext(Ctx);

/**
 * The page path and the workspace (F5): `#/w/<id>/…` switches to a workspace; a link without it stays in the current
 * one, and the address is rewritten so it can be copied.
 */
function readHashRoute() {
  const hash = location.hash.slice(1);
  const { ws, path } = parseHashPath(hash);
  if (ws) setWorkspace(ws);
  const canonical = hashPath(path, currentWorkspace());
  if (hash && hash !== canonical) history.replaceState(null, '', `#${canonical}`);
  return { ws: currentWorkspace(), path };
}

function useHashRoute(): [string, string, (p: string) => void] {
  const [route, setRoute] = useState(readHashRoute);
  useEffect(() => {
    const on = () => {
      const next = readHashRoute();
      setRoute((prev) => (next.path === prev.path && next.ws === prev.ws ? prev : next));
    };
    window.addEventListener('hashchange', on);
    // The address may have changed between the first render and this effect (a link followed while the page loads):
    // that hashchange had no listener yet, so read it again.
    on();
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return [route.path, route.ws, (p: string) => (location.hash = hashPath(p, currentWorkspace()))];
}

const NAV = [
  { path: '/overview', label: 'Project health', Icon: ActivityIcon },
  { path: '/backlog', label: 'Backlog', Icon: ListIcon },
  { path: '/decisions', label: 'Decisions', Icon: CircleCheckIcon },
  { path: '/drift', label: 'Drift', Icon: GitCompareIcon },
  { path: '/impact', label: 'Impact analysis', Icon: TargetIcon },
];
const ADMIN = [
  { path: '/settings', label: 'Settings', Icon: SettingsIcon },
  { path: '/audit', label: 'Audit log', Icon: FileTextIcon },
];

/** The application's tile: the suite's mark of DI Definition, its name and, under it, the product's (W8). */
function AppTile({ sub }: { sub: string }) {
  return (
    <>
      <span className="dis-mark-tile">
        <img src={mark} alt="" />
      </span>
      <span className="dis-sidebar__app-text">
        <span className="dis-sidebar__app-name">{APP_NAME}</span>
        <span className="dis-sidebar__app-code">{sub}</span>
      </span>
    </>
  );
}

/**
 * Accounts mode without a session (the suite's "Soft: logowanie" look, W12): through the suite when the server offers
 * it, first and as the one black button, else with Atlassian; an invitation link leads here too.
 */
function LoginScreen({ suite }: { suite: boolean }) {
  const error = loginErrorFrom(location.search);
  const [betaOpen, setBetaOpen] = useState(false);
  useEffect(() => void api.betaInfo().then((b) => setBetaOpen(b.open)).catch(() => undefined), []);
  useEffect(() => void (document.title = tabTitle('Sign in')), []);
  return (
    <main className="dis-solo">
      <div className="q-login-app">
        <AppTile sub={`${PRODUCT_NAME} · product definition quality gate`} />
      </div>
      <section className="dis-frame">
        <div className="dis-card dis-card--pad-lg q-login-card">
          <h1 className="dis-h2">Sign in</h1>
          <p className="dis-muted">See your team's product definition quality.</p>
          {error && (
            <div className="dis-banner dis-banner--problem" role="alert">
              <span className="dis-attn__icon dis-attn__icon--problem">
                <SuiteIcon name="problem" />
              </span>
              <div className="dis-banner__text">{error}</div>
            </div>
          )}
          {suite && (
            <a className="dis-btn dis-btn--primary" href={SUITE_LOGIN_URL}>
              Sign in with the suite
            </a>
          )}
          <a className={suite ? 'dis-btn' : 'dis-btn dis-btn--primary'} href={loginUrl()}>
            Sign in with Atlassian
          </a>
          {betaOpen && (
            <p className="dis-muted">
              New here? <a href="#/beta">Apply for the closed beta</a>
            </p>
          )}
        </div>
      </section>
    </main>
  );
}

export function App() {
  const [path, ws, navigate] = useHashRoute();
  const [me, setMe] = useState<Me>();
  const [analysis, setAnalysis] = useState<Analysis>();
  const [error, setError] = useState<string>();
  const [running, setRunning] = useState(false);
  const [toastMsg, setToastMsg] = useState<string>();
  const [version, setVersion] = useState(0);
  const [menuOpen, setMenuOpen] = useState(false);
  const contentRef = useRef<HTMLElement>(null);
  const [demo, setDemo] = useState(false);

  const toast = useCallback((m: string) => {
    setToastMsg(m);
    setTimeout(() => setToastMsg((x) => (x === m ? undefined : x)), 4000);
  }, []);

  const refresh = useCallback(async () => {
    try {
      setAnalysis(await api.analysis());
      setVersion((v) => v + 1);
      setError(undefined);
    } catch (e) {
      setError(errMsg(e));
    }
  }, []);

  const runAnalysis = useCallback(async () => {
    setRunning(true);
    try {
      const r = await api.analyze();
      setAnalysis(r);
      setVersion((v) => v + 1);
      toast(`Analysis complete — ${r.counts.critical} critical, ${r.drift.length} drift events`);
    } catch (e) {
      toast(errMsg(e));
    } finally {
      setRunning(false);
    }
  }, [toast]);

  useEffect(() => {
    // Accounts mode: the server knows the person by a session cookie; a lost session shows the login screen again.
    api
      .me()
      .then((m) => {
        setAccountsMode(m.mode === 'accounts', () => setMe({ mode: 'accounts', user: null }), m.org?.id);
        // A person of another organization does not see `default`: open their own workspace (ORGANIZATIONS-PLAN).
        const home = startWorkspace(m, parseHashPath(location.hash.slice(1)).ws, currentWorkspace());
        if (home) {
          setWorkspace(home);
          location.hash = hashPath(parseHashPath(location.hash.slice(1)).path, home);
        }
        setMe(m);
      })
      .catch(() => setMe({ mode: 'token', user: null }));
  }, []);

  const ready = !!me && !showLogin(me);

  useEffect(() => {
    if (!ready) return;
    // Another workspace is another analysis: drop the one shown before fetching.
    setAnalysis(undefined);
    void refresh();
    // Live updates: server pushes an event after every analysis (schedule, webhook, other users).
    // Read with fetch, not EventSource, so the read token (CI_READ_TOKEN) goes in a header (lib/sse.ts).
    return subscribeEvents(workspaceApi('/api/events'), { analysis: () => void refresh(), comments: () => void refresh(), status: (data) => setRunning(!!JSON.parse(data).running) }, { token: readToken });
  }, [refresh, ws, ready]);

  // A beta team on the demo project is told so (docs/BETA-LOCAL.md §4); read again after every change.
  useEffect(() => {
    if (!ready || !me?.beta) return setDemo(false);
    void api
      .settings()
      .then((s) => setDemo(s.settings.mode === 'demo'))
      .catch(() => setDemo(false));
  }, [ready, ws, version, me?.beta]);

  // Another page starts at its top, not where the previous one was scrolled to.
  useEffect(() => {
    contentRef.current?.scrollTo?.({ top: 0 });
  }, [path]);

  // On a phone the menu folds (a checkbox, as the suite's shell has it); another page closes it.
  useEffect(() => setMenuOpen(false), [path]);

  const refreshMe = useCallback(async () => {
    try {
      setMe(await api.me());
    } catch {
      /* keep what is shown */
    }
  }, []);
  const ctx = useMemo<AppCtx>(
    () => ({ analysis, refresh, runAnalysis, setAnalysis: (a) => (setAnalysis(a), setVersion((v) => v + 1)), toast, navigate, version, me, refreshMe }),
    [analysis, refresh, runAnalysis, toast, navigate, version, me, refreshMe],
  );
  const analyzeBlocked = disabledReason(me, 'member') ?? betaBlockReason(me?.beta);

  const [section, param, focus] = path.split('/').filter(Boolean);
  const label = pageLabel(section, param);
  // The browser tab names the suite's application and the page (W8); the sign-in page sets its own.
  useEffect(() => void (ready && (document.title = tabTitle(label))), [label, ready]);
  // The beta application form is public: no login, no workspace (docs/BETA-ENROLLMENT-PLAN.md).
  if (section === 'beta') return <BetaApply confirmToken={param === 'confirm' && focus ? focus : undefined} />;
  // The local walkthrough's own pages, and its login instead of Atlassian's (docs/BETA-LOCAL.md).
  if (!me)
    return (
      <div className="login-screen">
        <Spinner />
      </div>
    );
  if (me?.local && localPage(location.hash) === 'login') return <LocalLogin />;
  if (me?.local && localPage(location.hash) === 'mail') return <LocalMailbox />;
  if (showLogin(me)) return me?.local ? <LocalLogin /> : <LoginScreen suite={offersSuiteLogin(me)} />;

  let page;
  if (!analysis && !error) page = <div className="empty"><Spinner /> Discovering context and analyzing…</div>;
  else if (!analysis) page = <div className="empty">Could not load analysis: {error}</div>;
  else if (section === 'backlog') page = <Backlog />;
  else if (section === 'item' && param) page = <ItemPage key={param} itemKey={decodeURIComponent(param)} focusFinding={focus && decodeURIComponent(focus)} />;
  else if (section === 'decisions') page = <Decisions />;
  else if (section === 'drift') page = <Drift />;
  else if (section === 'impact') page = <Impact />;
  else if (section === 'settings') page = <Settings />;
  else if (section === 'audit') page = <Audit />;
  else if (section === 'operator' && param === 'surveys' && me?.user?.operator) page = <SurveyPreview kind={focus} />;
  else if (section === 'operator' && me?.user?.operator) page = <Operator />;
  else if (section === 'survey' && me?.beta) page = <Survey id={param && decodeURIComponent(param)} />;
  else page = <Overview />;

  const debt = analysis ? analysis.metrics.decisionDebt.critical + analysis.metrics.decisionDebt.important : 0;
  const activePath = section === 'item' ? '/backlog' : '/' + (section ?? 'overview');

  const navLink = (n: { path: string; label: string; Icon: typeof ActivityIcon }, count?: number, countLabel?: string) => (
    <a key={n.path} className={`dis-snav ${activePath === n.path ? 'is-active' : ''}`} aria-current={activePath === n.path ? 'page' : undefined} href={`#${hashPath(n.path, ws)}`}>
      <n.Icon size={20} />
      <span className="dis-snav__label">{n.label}</span>
      {!!count && (
        <span className="dis-count" title={countLabel && `${count} ${countLabel}`}>
          {count}
          {countLabel && <span className="dis-sr"> {countLabel}</span>}
        </span>
      )}
    </a>
  );

  const statusPills = analysis && (
    <>
      <StatusPill state="problem">{analysis.counts.critical} critical</StatusPill>
      <StatusPill state="waiting">{analysis.counts.needsAttention} need attention</StatusPill>
      <StatusPill state="ok">{analysis.counts.healthy} healthy</StatusPill>
    </>
  );

  const user = me?.user;
  const name = user?.name ?? currentUser();
  const sidebar = (
    <aside className="dis-sidebar">
      <input type="checkbox" id="appMenu" className="dis-menu-toggle" checked={menuOpen} onChange={(e) => setMenuOpen(e.target.checked)} />
      <div className="dis-sidebar__app">
        <AppTile sub={PRODUCT_NAME} />
        <label htmlFor="appMenu" className="dis-iconbtn dis-menu-button" title="Menu">
          <SuiteIcon name="menu" size={20} />
          <span className="dis-sr">Menu</span>
        </label>
      </div>
      <div className="dis-menu">
        <nav className="dis-sidebar__group" aria-label={APP_NAME}>
          {NAV.map((n) =>
            n.path === '/backlog'
              ? navLink(n, analysis && analysis.counts.stories + analysis.counts.bugs, 'stories and bugs')
              : n.path === '/decisions'
                ? navLink(n, analysis && debt, 'open decisions')
                : n.path === '/drift'
                  ? navLink(n, analysis && analysis.metrics.drift, 'drift events')
                  : navLink(n),
          )}
        </nav>
        <div className="dis-sidebar__rule" />
        <nav className="dis-sidebar__group" aria-label="Administration">
          <div className="dis-sidebar__head">
            <span className="dis-sidebar__label">Administration</span>
          </div>
          {ADMIN.map((n) => navLink(n))}
          {me?.user?.operator && navLink({ path: '/operator', label: 'Beta operator', Icon: UserIcon })}
          {me?.beta?.startedAt && navLink({ path: '/survey', label: 'Beta surveys', Icon: FileTextIcon })}
        </nav>
        <div className="dis-sidebar__spacer" />
        <div className="dis-sidebar__user">
          <span className="dis-avatar dis-avatar--me" aria-hidden="true">
            {initials(name)}
          </span>
          <span className="dis-sidebar__user-text">
            <span className="dis-sidebar__user-name">{name}</span>
            <span className="dis-sidebar__user-role">{user ? roleLabel(user.role) : 'Recorded on decisions'}</span>
          </span>
          {user && (
            <button type="button" className="dis-btn dis-btn--ghost dis-btn--sm" onClick={() => void api.logout().finally(() => location.reload())}>
              Sign out
            </button>
          )}
        </div>
      </div>
    </aside>
  );

  return (
    <Ctx.Provider value={ctx}>
      <div className="dis-shell">
        {sidebar}
        <div className="dis-main">
          <div className="dis-page">
            <header className="dis-topbar q-topbar">
              <nav className="dis-crumbs" aria-label="Breadcrumb">
                {APP_NAME}
                <span className="dis-crumbs__sep" aria-hidden="true">
                  /
                </span>
                <span title="Project">{analysis?.project.name ?? '…'}</span>
                <span className="dis-crumbs__sep" aria-hidden="true">
                  /
                </span>
                <span className="dis-crumbs__here" aria-current="page">
                  {label}
                </span>
              </nav>
              <div className="dis-topbar__right q-topbar__right">
                <WorkspaceSelect ws={ws} toast={toast} />
                {betaLabel(me?.beta) && (
                  <StatusPill state={me?.beta?.status === 'ended' || me?.beta?.status === 'paused' ? 'problem' : me?.beta?.status === 'overdue' ? 'waiting' : 'neutral'}>
                    {betaLabel(me?.beta)}
                  </StatusPill>
                )}
                {analysis && <span className="q-topbar__pills">{statusPills}</span>}
                <span className="q-topbar__analysis">
                  <ClockIcon size={14} />
                  <span className="q-topbar__analysis-label">Last analysis: </span>
                  <strong>{ago(analysis?.analyzedAt)}</strong>
                  {analysis && <span className="q-topbar__analysis-ms"> in {analysis.durationMs} ms</span>}
                  {analysis?.ai.enabled && <span className="dis-tag">AI: {analysis.ai.model}</span>}
                </span>
                <button className={`dis-btn ${activePath === '/overview' ? 'dis-btn--primary' : ''}`} onClick={runAnalysis} disabled={running || !!analyzeBlocked} title={analyzeBlocked}>
                  {running ? <Spinner /> : <RefreshIcon size={16} />} Analyze now
                </button>
                <OrganizationSwitcher me={me} />
                <SuiteSwitcher enabled={me?.mode === 'accounts' && !!me.user} />
              </div>
            </header>
            {me?.local && (
              <LocalBar
                offsetDays={me.local.offsetDays}
                now={me.local.now}
                onMoved={() => {
                  void refreshMe();
                  void refresh();
                }}
              />
            )}
            <main className="dis-content q-content" key={ws} ref={contentRef}>
              {sampleDataNotice(me?.beta, demo, !disabledReason(me, 'admin')) && (
                <div className="survey-banner" role="note">
                  <span>{sampleDataNotice(me?.beta, demo, !disabledReason(me, 'admin'))}</span>
                  {!disabledReason(me, 'admin') && (
                    <a className="btn sm" href={`#${hashPath('/settings', ws)}`}>
                      Connect Jira
                    </a>
                  )}
                </div>
              )}
              {surveyDueText(me?.beta, betaNow(me?.local)) && section !== 'survey' && (
                <div className={`survey-banner ${me?.beta?.status === 'paused' ? 'is-paused' : ''}`} role="status">
                  <span>
                    {surveyDueText(me?.beta, betaNow(me?.local))} {me?.beta?.surveyDue?.kind === 'entry' && me.beta.status === 'active' && 'Analyses start once it is in.'}
                  </span>
                  <a className="btn sm primary" href={`#/survey/${me!.beta!.surveyDue!.id}`}>
                    Fill in
                  </a>
                </div>
              )}
              {page}
            </main>
          </div>
        </div>
      </div>
      {toastMsg && <div className="toast" role="status">{toastMsg}</div>}
    </Ctx.Provider>
  );
}
