"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { io } from "socket.io-client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Action, Editor } from "@/components/editor";
import { api, evictEvent, loadInbox, loadWorkspace, refreshSession, signIn, signOut, useWorkspace } from "@/lib/workspace";
import type { EditorState, Notification } from "@/lib/types";

export const notificationUrl = (item: Notification) => item.relatedTaskId
  ? `/events/${item.eventId}?tab=tasks#task-${item.relatedTaskId}` : `/events/${item.eventId}`;

const navigation = [
  ["/", "Overview", "⊞"], ["/events", "Events", "▦"], ["/tasks", "Tasks", "☷"],
  ["/my-tasks", "My tasks", "✓"], ["/notifications", "Notifications", "♢"], ["/profile", "Profile", "♙"],
];
type Actions = {
  edit: (state: EditorState) => void;
  notify: (message: string) => void;
};
const WorkspaceActions = createContext<Actions | null>(null);

export function useActions() {
  const actions = useContext(WorkspaceActions);
  if (!actions) throw new Error("Workspace actions are unavailable");
  return actions;
}

export function AuthPage({ mode }: { mode: "login" | "register" }) {
  const router = useRouter();
  const [hydrated, setHydrated] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const register = mode === "register";
  useEffect(() => setHydrated(true), []);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = Object.fromEntries(new FormData(event.currentTarget));
    setBusy(true);
    setError("");
    try {
      await signIn(mode, input);
      router.replace("/");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not sign in");
    } finally { setBusy(false); }
  }
  return <section className="auth-layout">
    <div className="auth-panel panel">
      <div className="auth-mark" aria-hidden="true">✦</div>
      <h1>{register ? "Create your account" : "Sign in to EventOps"}</h1>
      <form method="post" className="stacked-form" onSubmit={submit}>
        {register && <label>Name<Input name="name" autoComplete="name" maxLength={200} required /></label>}
        <label>Email<Input type="email" name="email" autoComplete="email" maxLength={320} required /></label>
        <label>Password<Input type="password" name="password" autoComplete={register ? "new-password" : "current-password"}
          minLength={register ? 12 : undefined} maxLength={128} required /></label>
        {register && <p className="entry-meta">Use at least 12 characters.</p>}
        {error && <p className="form-error" role="alert">{error}</p>}
        <Button type="submit" disabled={busy || !hydrated}>{busy ? "Please wait…" : register ? "Create account" : "Sign in"}</Button>
      </form>
      <p className="entry-meta">{register ? "Already have an account? " : "New to EventOps? "}
        <Link className="text-button" href={register ? "/login" : "/register"}>{register ? "Sign in" : "Create an account"}</Link></p>
    </div>
  </section>;
}

function NotificationBell() {
  const unread = useWorkspace((store) => store.unread);
  const notifications = useWorkspace((store) => store.notifications);
  const menu = useRef<HTMLDetailsElement>(null);
  return <details className="notification-menu" ref={menu}>
    <summary className="icon-button" aria-label={`Notifications, ${unread} unread`} title="Notifications">
      <span className="bell-icon" aria-hidden="true" />{unread > 0 && <span className="notification-count">{unread > 99 ? "99+" : unread}</span>}
    </summary>
    <div className="notification-popup panel">
      <div className="panel-head"><h2>Notifications</h2><Link className="text-button" href="/notifications" onClick={() => { if (menu.current) menu.current.open = false; }}>View all</Link></div>
      {notifications.length === 0 ? <p className="empty">You’re caught up.</p> : notifications.slice(0, 5).map((item) =>
        <Link href={notificationUrl(item)} className={`inbox-preview ${item.isRead ? "" : "is-unread"}`} key={item.id}
          onClick={() => { if (menu.current) menu.current.open = false; }}>
          <strong>{item.title}</strong><span>{item.message}</span>
        </Link>)}
    </div>
  </details>;
}

export function Workspace({ children }: { children: ReactNode }) {
  const path = usePathname();
  const router = useRouter();
  const session = useWorkspace((store) => store.session);
  const ready = useWorkspace((store) => store.sessionReady);
  const sessionError = useWorkspace((store) => store.sessionError);
  const error = useWorkspace((store) => store.error);
  const userId = session?.user.id;
  const token = session?.accessToken;
  const publicPage = path === "/login" || path === "/register";
  const [editor, edit] = useState<EditorState | null>(null);
  const [toast, setToast] = useState("");
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const notified = useRef(new Set<string>());
  const notify = useCallback((message: string) => {
    clearTimeout(toastTimer.current);
    setToast(message);
    toastTimer.current = setTimeout(() => setToast(""), 5500);
  }, []);

  useEffect(() => { void refreshSession(); return () => clearTimeout(toastTimer.current); }, []);
  useEffect(() => {
    if (ready && !session && !publicPage && !sessionError) router.replace("/login");
  }, [ready, session, publicPage, router, sessionError]);
  useEffect(() => {
    if (!userId) return;
    notified.current.clear();
    void loadWorkspace();
    void loadInbox().catch(() => undefined);
  }, [userId]);
  useEffect(() => {
    if (!userId) return;
    const refresh = () => { if (document.visibilityState === "visible") void loadWorkspace(); };
    document.addEventListener("visibilitychange", refresh);
    return () => document.removeEventListener("visibilitychange", refresh);
  }, [userId]);
  useEffect(() => {
    if (!token || !userId) return;
    const socket = io(process.env.NEXT_PUBLIC_SOCKET_ORIGIN || undefined, {
      path: "/socket.io", transports: ["websocket"], auth: { token },
    });
    socket.on("connect", () => { void loadInbox().catch(() => undefined); });
    socket.io.on("reconnect", () => { void loadWorkspace(); });
    socket.on("notification:new", ({ id, revokedEventId }: { id: string; revokedEventId?: string }) => {
      if (notified.current.has(id)) return;
      if (notified.current.size > 500) notified.current.clear();
      notified.current.add(id);
      if (revokedEventId) {
        evictEvent(revokedEventId);
        edit((current) => current && (current.kind === "event" ? current.record?.id === revokedEventId
          : (current.record?.eventId ?? current.eventId) === revokedEventId) ? null : current);
        void loadWorkspace();
      }
      void loadInbox().then((items) => {
        if (useWorkspace.getState().session?.user.id !== userId) return;
        const item = items.find((notification) => notification.id === id);
        if (item && ["EVENT_INVITATION", "TASK_ASSIGNED", "TASK_REASSIGNED"].includes(item.type)) {
          void loadWorkspace();
        }
        notify(item?.title ?? "New notification");
      }).catch(() => undefined);
    });
    socket.on("notifications:changed", () => { void loadInbox().catch(() => undefined); });
    socket.on("disconnect", (cause) => { if (cause === "io server disconnect") void refreshSession(); });
    socket.on("connect_error", (failure) => { if (failure.message === "UNAUTHENTICATED") void refreshSession(); });
    return () => { socket.disconnect(); };
  }, [userId, token, notify]);

  if (publicPage) return children;
  if (!ready || !session) {
    return <main className="auth-layout">
      {sessionError ? <div className="panel"><p role="alert">{sessionError}</p><Button onClick={() => void refreshSession()}>Try again</Button></div>
        : <p role="status">Loading your workspace…</p>}
    </main>;
  }
  const section = navigation.find(([href]) => href === path || href !== "/" && path.startsWith(`${href}/`))?.[1] ?? "Workspace";

  async function logout() {
    try {
      await signOut();
      edit(null);
      setToast("");
      router.replace("/login");
    } catch (failure) { notify(failure instanceof Error ? failure.message : "Sign-out failed"); }
  }

  return <WorkspaceActions.Provider value={{ edit, notify }}>
    <aside className="sidebar">
      <Link className="brand" href="/"><span className="brand-icon" aria-hidden="true">✦</span><span>Event<span>Ops</span></span></Link>
      <div className="nav-label">Workspace</div>
      <nav aria-label="Workspace">{navigation.map(([href, title, icon]) => <Link key={href} href={href} aria-current={section === title ? "page" : undefined}>
        <i aria-hidden="true">{icon}</i>{title}
      </Link>)}</nav>
      <div className="workspace"><span className="workspace-icon" aria-hidden="true">{session.user.name.slice(0, 2).toUpperCase()}</span>
        <span><strong>{session.user.name}</strong><small><button className="sign-out" onClick={logout}>Sign out</button></small></span></div>
    </aside>
    <div className="shell">
      <header className="topbar">
        <p className="breadcrumb">Workspace <span aria-hidden="true">/</span> <strong>{section}</strong></p>
        <div className="header-actions">
          <Action name="event-add" title="New event" onClick={() => edit({ kind: "event" })} />
          <NotificationBell />
        </div>
      </header>
      <main id="main">
        {error && <p className="notice" role="alert">{error} <button className="text-button" onClick={() => void loadWorkspace()}>Retry</button></p>}
        {children}
      </main>
    </div>
    {toast && <div className="toast" role="status">{toast}</div>}
    {editor && <Editor state={editor} onClose={() => edit(null)} notify={notify} />}
  </WorkspaceActions.Provider>;
}

export async function changeRead(item: Notification) {
  await api(`notifications/${item.id}/read`, "PATCH", { isRead: !item.isRead });
  await loadInbox();
}
