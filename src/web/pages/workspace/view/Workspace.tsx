// Workspace shell: project and session navigation, session creation and the chat pane.
import { useCallback, useEffect, useRef, useState, type TouchEvent } from "react";
import { DirectoryPicker } from "@/features/directory-picker";
import { ChatPanel } from "@/widgets/chat";
import { Welcome } from "./Welcome";
import { SessionRow, type SessionActions } from "./SessionRow";
import { api, messageOf } from "@/shared/api/client";
import { useTheme, type ThemePref } from "@/shared/lib/theme";
import { Logo } from "@/shared/ui/Logo";
import { GlassHighlight } from "@/shared/ui/GlassHighlight";
import { useGlass } from "@/shared/ui/glass";
import {
  Archive, ChevronRight, CircleAlert, Folder, FolderOpen, FolderPlus, LogOut, Menu, Monitor, Moon, PanelLeftClose, PanelLeftOpen,
  SquarePen, Sun, SunMoon, X, type LucideIcon,
} from "lucide-react";

const themeOptions: Array<{ value: ThemePref; label: string; icon: LucideIcon }> = [
  { value: "system", label: "System theme", icon: SunMoon },
  { value: "light", label: "Light theme", icon: Sun },
  { value: "dark", label: "Dark theme", icon: Moon },
];

// Read whether the desktop sidebar was left collapsed.
function readCollapsed(): boolean {
  try { return localStorage.getItem("sidebar") === "collapsed"; } catch { return false; }
}
import type { AppConfigDto, ProjectDto, SessionDto } from "@shared/protocol";

// Own the workspace state: projects, sessions, selection, polling and the chat pane.
export function Workspace({ onLogout }: { onLogout: () => void }) {
  const [config, setConfig] = useState<AppConfigDto | null>(null);
  const [projects, setProjects] = useState<ProjectDto[]>([]);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [sessions, setSessions] = useState<SessionDto[]>([]);
  const [sessionsHaveMore, setSessionsHaveMore] = useState(false);
  const [sessionId, setSessionId] = useState<string | null>(null);
  // Archived sessions of the selected project, loaded when that section is opened.
  const [archived, setArchived] = useState<SessionDto[] | null>(null);
  const [archivedOpen, setArchivedOpen] = useState(false);
  // Read by the list refresh, so an open archived session is not swapped for the newest one.
  const archivedRef = useRef<SessionDto[] | null>(null);
  archivedRef.current = archived;
  const [error, setError] = useState("");
  const [directoryOpen, setDirectoryOpen] = useState(false);
  const [mobileNav, setMobileNav] = useState(false);
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const [theme, setTheme] = useTheme();
  const sidebarGlass = useGlass<HTMLDivElement>("sidebar");
  const toolbarGlass = useGlass<HTMLElement>("toolbar");
  const expandGlass = useGlass<HTMLButtonElement>("toolbar");
  useEffect(() => {
    try { localStorage.setItem("sidebar", collapsed ? "collapsed" : "open"); } catch { /* private mode */ }
  }, [collapsed]);

  // Reload the project list and keep the current selection when it still exists.
  const refreshProjects = useCallback(async () => {
    const values = await api<ProjectDto[]>("/api/projects");
    setProjects(values);
    setProjectId((current) => current && values.some((project) => project.id === current) ? current : values[0]?.id || null);
  }, []);

  // Load the chosen project's sessions, reconcile counters and keep a valid selection.
  const refreshSessions = useCallback(async (targetProject = projectId) => {
    if (!targetProject) { setSessions([]); setSessionsHaveMore(false); return; }
    const values = await api<SessionDto[]>(`/api/projects/${encodeURIComponent(targetProject)}/sessions?limit=60&offset=0`);
    setSessions(values);
    setSessionsHaveMore(values.length === 60);
    setProjects((current) => current.map((project) => project.id === targetProject
      ? { ...project, sessionCount: values.length < 60 ? values.length : Math.max(project.sessionCount, values.length) }
      : project));
    setSessionId((current) => current && [...values, ...archivedRef.current || []].some((session) => session.id === current)
      ? current : values[0]?.id || null);
  }, [projectId]);

  // Append the next page of sessions, skipping duplicates, when more exist.
  const loadMoreSessions = async () => {
    if (!projectId) return;
    try {
      const values = await api<SessionDto[]>(`/api/projects/${encodeURIComponent(projectId)}/sessions?limit=60&offset=${sessions.length}`);
      setSessions((current) => [...current, ...values.filter((value) => !current.some((item) => item.id === value.id))]);
      setSessionsHaveMore(values.length === 60);
    } catch (cause) { setError(messageOf(cause)); }
  };

  useEffect(() => {
    Promise.all([api<AppConfigDto>("/api/config"), refreshProjects()])
      .then(([value]) => setConfig(value)).catch((cause) => setError(messageOf(cause)));
  }, [refreshProjects]);
  useEffect(() => {
    const timer = window.setInterval(() => refreshProjects().catch(() => undefined), 15_000);
    return () => window.clearInterval(timer);
  }, [refreshProjects]);
  useEffect(() => { refreshSessions(projectId).catch((cause) => setError(messageOf(cause))); }, [projectId]);
  useEffect(() => {
    if (!projectId) return;
    const timer = window.setInterval(() => refreshSessions(projectId).catch(() => undefined), 15_000);
    return () => window.clearInterval(timer);
  }, [projectId, refreshSessions]);

  const selectedProject = projects.find((project) => project.id === projectId) || null;
  const selectedSession = sessions.find((session) => session.id === sessionId) || archived?.find((session) => session.id === sessionId) || null;

  // Create a session in the selected project with the default model settings.
  const createSession = async () => {
    if (!config || !projectId || !config.models[0]) return;
    try {
      const created = await api<SessionDto>("/api/sessions", {
        method: "POST", body: JSON.stringify({
          projectId, model: config.models[0], permissionMode: "default", effortLevel: "default",
        }),
      });
      setSessions((current) => [created, ...current]);
      setProjects((current) => current.map((project) => project.id === projectId
        ? { ...project, sessionCount: project.sessionCount + 1 }
        : project));
      setSessionId(created.id);
      setMobileNav(false);
    } catch (cause) { setError(messageOf(cause)); }
  };

  // Replace one session in the list with its updated version.
  const updateSession = (value: SessionDto) => {
    setSessions((current) => current.map((session) => session.id === value.id ? value : session));
    setArchived((current) => current && current.map((session) => session.id === value.id ? value : session));
  };

  // Switch the selected project and clear the previous session selection.
  const selectProject = (id: string) => { setProjectId(id); setSessionId(null); setArchived(null); setArchivedOpen(false); };

  // Load the selected project's archived sessions.
  const loadArchived = useCallback(async () => {
    if (!projectId) return;
    setArchived(await api<SessionDto[]>(`/api/projects/${encodeURIComponent(projectId)}/sessions?archived=1&limit=100`));
  }, [projectId]);
  const toggleArchived = () => {
    const open = !archivedOpen;
    setArchivedOpen(open);
    if (open) loadArchived().catch((cause) => setError(messageOf(cause)));
  };

  // Adjust the project's session counter after sessions leave or rejoin the main list.
  const bumpCount = (delta: number) => setProjects((current) => current.map((project) => project.id === projectId
    ? { ...project, sessionCount: Math.max(0, project.sessionCount + delta) }
    : project));
  // When the open session leaves the list, open its neighbour instead.
  const leaveList = (id: string) => {
    if (sessionId !== id) return;
    const index = sessions.findIndex((session) => session.id === id);
    const rest = sessions.filter((session) => session.id !== id);
    setSessionId(rest[Math.min(Math.max(index, 0), rest.length - 1)]?.id || null);
  };
  const sessionActions: SessionActions = {
    rename: async (session, title) => {
      try {
        const updated = await api<SessionDto>(`/api/sessions/${session.id}`, { method: "PATCH", body: JSON.stringify({ title }) });
        updateSession(updated);
        setArchived((current) => current && current.map((item) => item.id === updated.id ? updated : item));
      } catch (cause) { setError(messageOf(cause)); }
    },
    archive: async (session, value) => {
      try {
        const updated = await api<SessionDto>(`/api/sessions/${session.id}`, { method: "PATCH", body: JSON.stringify({ archived: value }) });
        if (value) {
          leaveList(session.id);
          setSessions((current) => current.filter((item) => item.id !== session.id));
          setArchived((current) => current && [updated, ...current]);
          bumpCount(-1);
        } else {
          setArchived((current) => current && current.filter((item) => item.id !== session.id));
          setSessions((current) => [...current, updated].sort((a, b) => b.updatedAt - a.updatedAt));
          bumpCount(1);
        }
      } catch (cause) { setError(messageOf(cause)); }
    },
    // Errors are left to the confirmation dialog, which shows them.
    remove: async (session) => {
      await api(`/api/sessions/${session.id}`, { method: "DELETE" });
      if (session.archivedAt === null) {
        leaveList(session.id);
        setSessions((current) => current.filter((item) => item.id !== session.id));
        bumpCount(-1);
      } else {
        setArchived((current) => current && current.filter((item) => item.id !== session.id));
      }
    },
  };
  const openSession = (id: string) => { setSessionId(id); setMobileNav(false); };

  // Open the mobile drawer, dismissing the on-screen keyboard first so the
  // drawer is not laid out against a shrunken, shifted viewport.
  const openMobileNav = () => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    setMobileNav(true);
  };
  // On touch screens open the drawer on touchend and cancel the synthetic click. iOS Safari
  // sometimes never sends that click (it holds it back as a possible hover or double tap),
  // and if it does arrive late it would land on the scrim that just appeared and close the drawer.
  const openMobileNavOnTouch = (event: TouchEvent<HTMLButtonElement>) => {
    if (event.changedTouches.length !== 1 || event.touches.length) return;
    const touch = event.changedTouches[0];
    const target = event.currentTarget.getBoundingClientRect();
    if (touch.clientX < target.left || touch.clientX > target.right || touch.clientY < target.top || touch.clientY > target.bottom) return;
    event.preventDefault();
    openMobileNav();
  };

  // End the authenticated session on the backend and return to the login screen.
  const logout = async () => {
    await api("/api/auth/logout", { method: "POST" });
    onLogout();
  };

  return (
    <main className={`app-shell ${collapsed ? "sidebar-collapsed" : ""}`}>
      <div className="glass-backdrop" data-glass-backdrop aria-hidden="true" />
      <aside className={`sidebar ${mobileNav ? "mobile-open" : ""}`} inert={collapsed && !mobileNav ? true : undefined}>
        <div className="sidebar-inner glass-surface" ref={sidebarGlass}>
          <div className="sidebar-head">
            <div className="brand-row"><Logo size={26} /><span>Claude Remoter</span></div>
            <button className="btn ghost icon sm mobile-only" onClick={() => setMobileNav(false)} aria-label="Close navigation"><X size={16} /></button>
            <button className="btn ghost icon sm desktop-only" onClick={() => setCollapsed(true)} aria-label="Collapse sidebar" title="Collapse sidebar"><PanelLeftClose size={16} /></button>
          </div>
          <button className="new-session" data-glass-option onClick={createSession} disabled={!projectId}><GlassHighlight /><SquarePen size={16} /><span>New session</span></button>
          <nav className="project-nav scroll" aria-label="Projects and sessions">
            <div className="section-label"><span>Projects</span><button className="btn ghost icon sm" onClick={() => setDirectoryOpen(true)} aria-label="Add project" title="Add project"><FolderPlus size={14} /></button></div>
            {projects.map((project) => (
              <div key={project.id} className="project-group">
                <button className={`project-button ${project.id === projectId ? "active" : ""}`} data-glass-option onClick={() => selectProject(project.id)}>
                  <GlassHighlight />
                  {project.id === projectId ? <FolderOpen size={16} className="folder-icon" /> : <Folder size={16} className="folder-icon" />}
                  <span className="project-name">{project.name}</span>
                  <span className="count">{project.sessionCount}</span>
                </button>
                {project.id === projectId && <div className="session-list">
                  {sessions.map((session) => <SessionRow key={session.id} session={session} active={session.id === sessionId}
                    onOpen={() => openSession(session.id)} actions={sessionActions} />)}
                  {!sessions.length && <p className="empty-small">No sessions in this project yet</p>}
                  {sessionsHaveMore && <button className="load-more-sessions" onClick={loadMoreSessions}>Load more sessions</button>}
                  <button className={`archived-toggle ${archivedOpen ? "open" : ""}`} onClick={toggleArchived} aria-expanded={archivedOpen}>
                    <Archive size={13} /><span>Archived</span><ChevronRight size={13} className="chev" />
                  </button>
                  {archivedOpen && (archived === null ? <p className="empty-small">Loading…</p>
                    : archived.length ? archived.map((session) => <SessionRow key={session.id} session={session} active={session.id === sessionId}
                      onOpen={() => openSession(session.id)} actions={sessionActions} />)
                    : <p className="empty-small">No archived sessions</p>)}
                </div>}
              </div>
            ))}
            {!projects.length && <p className="empty-small">Add a project directory to get started.</p>}
          </nav>
          <div className="sidebar-footer">
            <div className="host"><Monitor size={14} /><span className="trim">{config?.localHostname || "Local Mac"}</span></div>
            <div className="segmented sm" role="radiogroup" aria-label="Theme">
              {themeOptions.map((option) => <button key={option.value} role="radio" aria-checked={theme === option.value}
                className={theme === option.value ? "on" : ""} title={option.label} aria-label={option.label}
                onClick={() => setTheme(option.value)}><option.icon size={14} /></button>)}
            </div>
            <button className="btn ghost icon sm" onClick={logout} aria-label="Sign out" title="Sign out"><LogOut size={15} /></button>
          </div>
        </div>
      </aside>
      {mobileNav && <button className="nav-scrim" onClick={() => setMobileNav(false)} aria-label="Close navigation" />}

      <section className="main-pane">
        <header className="mobile-bar glass-surface" ref={toolbarGlass}><button className="btn ghost icon" onClick={openMobileNav} onTouchEnd={openMobileNavOnTouch} aria-label="Open navigation"><Menu size={18} /></button>
          <span>{selectedSession?.title || "Claude Remoter"}</span>
          <button className="btn ghost icon" onClick={createSession} disabled={!projectId} aria-label="New session"><SquarePen size={17} /></button></header>
        {collapsed && <button className="expand-sidebar btn ghost icon glass-surface" ref={expandGlass} onClick={() => setCollapsed(false)} aria-label="Expand sidebar" title="Expand sidebar"><PanelLeftOpen size={17} /></button>}
        {error && <div className="global-error"><CircleAlert size={15} /><span>{error}</span><button onClick={() => setError("")} aria-label="Dismiss"><X size={14} /></button></div>}
        {selectedSession && config && selectedProject ? (
          <ChatPanel key={selectedSession.id} session={selectedSession} project={selectedProject} config={config}
            onSessionUpdate={updateSession} onRefreshSessions={() => refreshSessions(projectId)}
            onFork={(fork) => {
              setSessions((current) => [fork, ...current]); setSessionId(fork.id);
              setProjects((current) => current.map((item) => item.id === projectId
                ? { ...item, sessionCount: item.sessionCount + 1 }
                : item));
            }} />
        ) : <Welcome project={selectedProject} onCreate={createSession} onAddProject={() => setDirectoryOpen(true)} />}
      </section>
      {directoryOpen && <DirectoryPicker onClose={() => setDirectoryOpen(false)} onAdded={async (project) => {
        setDirectoryOpen(false);
        // The server discovers a new directory only after its first session is saved.
        setProjects(current => current.some(item => item.id === project.id) ? current : [project, ...current]);
        setProjectId(project.id);
      }} />}
    </main>
  );
}
