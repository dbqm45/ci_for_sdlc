import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { api, currentUser, currentWorkspace, loginUrl, SUITE_LOGIN_URL, readToken, setAccountsMode, setWorkspace, workspaceApi, type AnalysisResult, errMsg } from './api';
import { disabledReason, loginErrorFrom, offersSuiteLogin, roleLabel, showLogin, startWorkspace, type Me } from './lib/account';
import { WorkspaceSelect } from './components/WorkspaceSelect';
import { hashPath, parseHashPath } from './lib/workspace';
import { ago, Sdot, Source, Spinner } from './components/ui';
import {
  ActivityIcon,
  ChevronIcon,
  CircleCheckIcon,
  ClockIcon,
  CloseIcon,
  FileTextIcon,
  GitCompareIcon,
  ListIcon,
  LogOutIcon,
  MenuIcon,
  PanelLeftIcon,
  RefreshIcon,
  SettingsIcon,
  TargetIcon,
  UserIcon,
} from './components/icons';
import { disclosureReducer } from './lib/disclosure';
import { subscribeEvents } from './lib/sse';
import { trapTabKey } from './lib/focusTrap';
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
    const on = () => setRoute(readHashRoute());
    window.addEventListener('hashchange', on);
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

/** Quorum brand mark — three arcs around a dot, per docs/redesign-roadmap.md. */
function BrandMark({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden="true">
      <path d="M17.74 6.15A10 10 0 0 1 25.40 19.42" stroke="#fff" strokeWidth={2.6} strokeLinecap="round" />
      <path d="M23.66 22.43A10 10 0 0 1 8.34 22.43" stroke="#fff" strokeWidth={2.6} strokeLinecap="round" />
      <path d="M6.60 19.42A10 10 0 0 1 14.26 6.15" stroke="#fff" strokeWidth={2.6} strokeLinecap="round" />
      <circle cx="16" cy="16" r="3" fill="#fff" />
    </svg>
  );
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const first = parts[0];
  if (!first) return '?';
  if (parts.length === 1) return first.slice(0, 2).toUpperCase();
  const last = parts[parts.length - 1] ?? first;
  return (first.charAt(0) + last.charAt(0)).toUpperCase();
}

/** Avatar button + dropdown menu. Open/close state and focus trap are shared,
 * framework-free building blocks tested in test/disclosure.test.ts and test/focusTrap.test.ts. */
function AccountMenu({ navigate, me }: { navigate: (p: string) => void; me?: Me }) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const user = me?.user;
  const name = user?.name ?? currentUser();

  const close = useCallback(() => {
    setOpen((o) => disclosureReducer(o, 'close'));
    btnRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen((o) => disclosureReducer(o, 'escape'));
        btnRef.current?.focus();
        return;
      }
      if (wrapRef.current) trapTabKey(e, wrapRef.current);
    };
    const onClick = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onClick);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onClick);
    };
  }, [open]);

  return (
    <div className="account-menu-wrap" ref={wrapRef}>
      <button
        ref={btnRef}
        className="avatar-btn"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => disclosureReducer(o, 'toggle'))}
      >
        {initials(name)}
      </button>
      {open && (
        <div className="account-menu" role="menu">
          <div className="account-menu-user">
            <div className="avatar-btn" aria-hidden="true">
              {initials(name)}
            </div>
            <div>
              <div className="account-menu-user-name">{name}</div>
              <div className="account-menu-role">{user ? roleLabel(user.role) : 'Recorded on decisions'}</div>
            </div>
          </div>
          <div className="account-menu-divider" />
          <button
            role="menuitem"
            className="account-menu-item"
            onClick={() => {
              navigate('/settings');
              close();
            }}
          >
            <UserIcon size={16} />
            Account settings
          </button>
          <button
            role="menuitem"
            className="account-menu-item"
            disabled={!user}
            title={user ? undefined : 'No login system is configured yet'}
            onClick={() => void api.logout().finally(() => location.reload())}
          >
            <LogOutIcon size={16} />
            Log out
          </button>
        </div>
      )}
    </div>
  );
}

/** Accounts mode without a session: logging in with Atlassian (or an invitation link), or through the suite when offered. */
function LoginScreen({ suite }: { suite: boolean }) {
  const error = loginErrorFrom(location.search);
  const [betaOpen, setBetaOpen] = useState(false);
  useEffect(() => void api.betaInfo().then((b) => setBetaOpen(b.open)).catch(() => undefined), []);
  return (
    <div className="login-screen">
      <div className="card card-pad login-card">
        <div className="brand-mark" style={{ width: 40, height: 40 }}>
          <BrandMark size={24} />
        </div>
        <h1>Quorum</h1>
        <p className="muted">Log in to see your team's product definition quality.</p>
        {error && (
          <div className="login-error" role="alert">
            {error}
          </div>
        )}
        <a className="btn primary" href={loginUrl()}>
          Log in with Atlassian
        </a>
        {suite && (
          <a className="btn" href={SUITE_LOGIN_URL}>
            Log in with the suite
          </a>
        )}
        {betaOpen && (
          <p className="small muted">
            New here? <a href="#/beta">Apply for the closed beta</a>
          </p>
        )}
      </div>
    </div>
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
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [railExpanded, setRailExpanded] = useState(false);
  const sidebarRef = useRef<HTMLElement>(null);
  const contentRef = useRef<HTMLElement>(null);
  const [demo, setDemo] = useState(false);
  const menuBtnRef = useRef<HTMLButtonElement>(null);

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
        setAccountsMode(m.mode === 'accounts', () => setMe({ mode: 'accounts', user: null }));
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
    return subscribeEvents(workspaceApi('/api/events'), { analysis: () => void refresh(), status: (data) => setRunning(!!JSON.parse(data).running) }, { token: readToken });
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

  // Close the drawer/rail-overlay on route change, and whenever the matching
  // breakpoint no longer applies (resize back to desktop).
  useEffect(() => {
    setDrawerOpen(false);
  }, [path]);

  const closeDrawer = useCallback(() => {
    setDrawerOpen((o) => disclosureReducer(o, 'close'));
    menuBtnRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!drawerOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        closeDrawer();
        return;
      }
      if (sidebarRef.current) trapTabKey(e, sidebarRef.current);
    };
    document.addEventListener('keydown', onKey);
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = '';
    };
  }, [drawerOpen, closeDrawer]);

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

  const navLink = (n: { path: string; label: string; Icon: typeof ActivityIcon }, count?: number) => (
    <a
      key={n.path}
      className={`nav-item ${activePath === n.path ? 'active' : ''}`}
      href={`#${hashPath(n.path, ws)}`}
      onClick={() => setDrawerOpen(false)}
    >
      <span className="nav-icon">
        <n.Icon size={17} />
      </span>
      <span className="nav-label">{n.label}</span>
      {!!count && (
        <span className="count">
          <span className="count-text">{count}</span>
        </span>
      )}
      <span className="rail-tooltip">{n.label}</span>
    </a>
  );

  const statusBadges = analysis && (
    <>
      <span className="badge bad"><Sdot tone="bad" size="sm" />{analysis.counts.critical} critical</span>
      <span className="badge warn"><Sdot tone="warn" size="sm" />{analysis.counts.needsAttention} need attention</span>
      <span className="badge ok"><Sdot tone="ok" size="sm" />{analysis.counts.healthy} healthy</span>
    </>
  );

  const sidebar = (
    <aside className={`sidebar ${drawerOpen ? 'is-open' : ''} ${railExpanded ? 'is-expanded' : ''}`} ref={sidebarRef}>
      <div className="brand">
        <div className="brand-mark">
          <BrandMark />
        </div>
        <div className="brand-text">
          <strong className="brand-name">Quorum</strong>
          <small className="brand-sub">Product definition quality gate</small>
        </div>
        <button className="btn ghost sm brand-close" aria-label="Close menu" onClick={closeDrawer}>
          <CloseIcon size={18} />
        </button>
      </div>
      <div className="sidebar-divider brand-divider" />
      <div className="nav-section">Overview</div>
      {NAV.map((n) =>
        navLink(
          n,
          n.path === '/backlog'
            ? analysis && analysis.counts.stories + analysis.counts.bugs
            : n.path === '/decisions'
              ? analysis && debt
              : n.path === '/drift'
                ? analysis && analysis.metrics.drift
                : undefined,
        ),
      )}
      <div className="nav-section">Administration</div>
      {ADMIN.map((n) => navLink(n))}
      {me?.user?.operator && navLink({ path: '/operator', label: 'Beta operator', Icon: UserIcon })}
      {me?.beta?.startedAt && navLink({ path: '/survey', label: 'Beta surveys', Icon: FileTextIcon })}
      <div className="sidebar-divider sources-divider" />
      <div className="nav-section sources-group-label">Sources</div>
      <div className="sources-group col">
        {(['jira', 'confluence', 'figma'] as const).map((s) => (
          <div key={s} className="source-row nav-item" style={{ cursor: 'default' }} title={s.charAt(0).toUpperCase() + s.slice(1)}>
            <Source source={s} size={17} />
          </div>
        ))}
      </div>
      <div className="spacer" />
      <button
        className="nav-expand-btn btn ghost sm"
        aria-label={railExpanded ? 'Collapse sidebar' : 'Expand sidebar'}
        onClick={() => setRailExpanded((o) => disclosureReducer(o, 'toggle'))}
      >
        <PanelLeftIcon size={17} />
      </button>
    </aside>
  );

  return (
    <Ctx.Provider value={ctx}>
      <div className="shell">
        {(drawerOpen || railExpanded) && (
          <div
            className={`scrim ${drawerOpen ? 'scrim-strong' : ''}`}
            onClick={() => {
              setDrawerOpen(false);
              setRailExpanded(false);
            }}
          />
        )}
        {sidebar}
        <div className="main">
          <div className="mobile-topbar">
            <div className="mobile-topbar-row">
              <button
                ref={menuBtnRef}
                className="mobile-topbar-menu-btn"
                aria-label="Open menu"
                aria-controls="sidebar"
                aria-expanded={drawerOpen}
                onClick={() => setDrawerOpen((o) => disclosureReducer(o, 'toggle'))}
              >
                <MenuIcon size={20} />
              </button>
              <div className="mobile-topbar-brand">
                <div className="brand-mark" style={{ width: 28, height: 28 }}>
                  <BrandMark size={16} />
                </div>
                Quorum
              </div>
              <div className="grow" />
              <SuiteSwitcher enabled={me?.mode === 'accounts' && !!me.user} />
              <AccountMenu navigate={navigate} me={me} />
            </div>
            {analysis && (
              <div className="mobile-status-row">
                <div className="mobile-status-row-top">
                  <WorkspaceSelect ws={ws} toast={toast} />
                  <span className="topbar-project">
                    Project: <strong>{analysis.project.name}</strong>
                  </span>
                  <span className="topbar-last-analysis">
                    <ClockIcon size={13} />
                    {ago(analysis.analyzedAt)}
                  </span>
                </div>
                <div className="mobile-status-badges header-badges">{statusBadges}</div>
                <button className="btn primary" onClick={runAnalysis} disabled={running || !!analyzeBlocked} title={analyzeBlocked}>
                  {running ? <Spinner /> : <RefreshIcon size={16} />} Analyze now
                </button>
              </div>
            )}
          </div>
          <header className="topbar">
            <WorkspaceSelect ws={ws} toast={toast} />
            {betaLabel(me?.beta) && <span className={`badge ${me?.beta?.status === 'ended' || me?.beta?.status === 'paused' ? 'bad' : me?.beta?.status === 'overdue' ? 'warn' : 'accent'}`}>{betaLabel(me?.beta)}</span>}
            <div className="topbar-project">
              Project: <strong>{analysis?.project.name ?? '…'}</strong>
            </div>
            <div className="grow" />
            {analysis && <div className="row header-badges">{statusBadges}</div>}
            <div className="topbar-last-analysis">
              <ClockIcon size={14} />
              <span className="topbar-last-analysis-label">Last analysis: </span>
              <strong>{ago(analysis?.analyzedAt)}</strong>
              {analysis && <span className="topbar-last-analysis-ms"> in {analysis.durationMs} ms</span>}
              {analysis?.ai.enabled && <span className="badge accent">AI: {analysis.ai.model}</span>}
            </div>
            <button className="btn primary" onClick={runAnalysis} disabled={running || !!analyzeBlocked} title={analyzeBlocked}>
              {running ? <Spinner /> : <RefreshIcon size={16} />} Analyze now
            </button>
            <SuiteSwitcher enabled={me?.mode === 'accounts' && !!me.user} />
            <AccountMenu navigate={navigate} me={me} />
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
          <main className="content" key={ws} ref={contentRef}>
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
      {toastMsg && <div className="toast" role="status">{toastMsg}</div>}
    </Ctx.Provider>
  );
}
