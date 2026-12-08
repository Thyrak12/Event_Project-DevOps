"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Action, Dropdown } from "@/components/editor";
import { EventList } from "@/components/events";
import { changeRead, notificationUrl, useActions } from "@/components/shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { displayDate, type Notification } from "@/lib/types";
import { api, loadInbox, olderInbox, saveProfile, signOut, useWorkspace } from "@/lib/workspace";

export function Dashboard() {
  const { edit } = useActions();
  const user = useWorkspace((store) => store.session?.user);
  const events = useWorkspace((store) => store.events);
  const tasks = useWorkspace((store) => store.tasks);
  const inbox = useWorkspace((store) => store.notifications);
  const upcoming = events.filter((item) => item.status !== "COMPLETED" && Date.parse(item.endDate) >= Date.now()).slice(0, 5);
  const assigned = tasks.filter((item) => item.assigneeId === user?.id);
  const tiles = [
    { title: "Total events", href: "/events", value: events.length, icon: "▦", color: "" },
    { title: "Assigned to me", href: "/my-tasks", value: assigned.length, icon: "☷", color: "blue" },
    { title: "Pending tasks", href: "/tasks", value: tasks.filter((item) => item.status !== "COMPLETED").length, icon: "◉", color: "amber" },
    { title: "Completed tasks", href: "/tasks", value: tasks.filter((item) => item.status === "COMPLETED").length, icon: "✓", color: "green" },
  ];
  return <>
    <section className="overview-hero">
      <div className="hero-content">
        <p className="hero-date">{new Intl.DateTimeFormat(undefined, { dateStyle: "full" }).format(new Date())}</p>
        <h1>Event overview</h1>
        <p>See what’s coming up and track the work across your events.</p>
        <Action name="event-add" title="New event" onClick={() => edit({ kind: "event" })} />
      </div>
      <div className="hero-art" aria-hidden="true"><span className="hero-calendar"><span /></span><span className="hero-spark">✦</span></div>
    </section>
    <div className="stats" aria-label="Workspace totals">{tiles.map((item) =>
      <Link key={item.title} className="stat" href={item.href}>
        <span className="stat-top"><span className={`tile-icon ${item.color}`} aria-hidden="true">{item.icon}</span>{item.title}</span><strong>{item.value}</strong>
      </Link>)}</div>
    <div className="overview-grid">
      <section className="panel"><div className="panel-head"><h2>Upcoming events</h2><Link href="/events" className="text-button">View events ↗</Link></div>
        <EventList items={upcoming} tasks={tasks} compact /></section>
      <section className="panel"><div className="panel-head"><h2>Recent activity</h2><Link href="/notifications" className="text-button">View inbox ↗</Link></div>
        {inbox.length > 0 ? inbox.slice(0, 5).map((item) => <Link className="inbox-preview" href={notificationUrl(item)} key={item.id}><strong>{item.title}</strong><span>{item.message}</span></Link>)
          : <p className="empty">No recent notifications.</p>}</section>
    </div>
  </>;
}

export function NotificationsPage() {
  const { notify } = useActions();
  const current = useWorkspace((store) => store.notifications);
  const unread = useWorkspace((store) => store.unread);
  const [history, setHistory] = useState<Notification[]>([]);
  const [end, setEnd] = useState(false);
  const [mode, setMode] = useState("");
  const [busy, setBusy] = useState(false);
  const known = new Set(current.map((item) => item.id));
  const list = [...current, ...history.filter((item) => !known.has(item.id))];
  const visible = list.filter((item) => !mode || item.isRead === (mode === "read"));
  async function markAll() {
    setBusy(true);
    try {
      await api("notifications/read-all", "PATCH");
      setHistory((items) => items.map((item) => ({ ...item, isRead: true })));
      await loadInbox();
    } catch (error) { notify(error instanceof Error ? error.message : "Could not mark notifications as read."); }
    finally { setBusy(false); }
  }
  async function mark(item: Notification) {
    setBusy(true);
    try {
      await changeRead(item);
      setHistory((items) => items.map((value) => value.id === item.id ? { ...value, isRead: !value.isRead } : value));
    } catch (error) { notify(error instanceof Error ? error.message : "Could not update the notification."); }
    finally { setBusy(false); }
  }
  async function loadOlder() {
    const cursor = list.at(-1)?.id;
    if (!cursor) return;
    setBusy(true);
    try {
      const batch = await olderInbox(cursor);
      setEnd(batch.length < 50);
      setHistory((items) => [...items, ...batch]);
    } catch (error) { notify(error instanceof Error ? error.message : "Could not load older notifications."); }
    finally { setBusy(false); }
  }
  return <>
    <div className="page-head"><div><h1>Notifications</h1><p>{unread} unread</p></div>
      <Button variant="outline" disabled={!unread || busy} onClick={() => void markAll()}>Mark all as read</Button></div>
    <section className="panel">
      <div className="panel-head"><h2>Inbox</h2>
        <label className="filter-label">Show<Dropdown value={mode} onChange={(event) => setMode(event.target.value)}>
          <option value="">All notifications</option><option value="unread">Unread</option><option value="read">Read</option>
        </Dropdown></label>
      </div>
      {visible.length === 0 && <p className="empty">No notifications in this view.</p>}
      {visible.map((item) => <article className={`entry inbox-entry ${item.isRead ? "" : "is-unread"}`} key={item.id}>
        <Link href={notificationUrl(item)} className="inbox-preview">
          <strong>{item.title}</strong><span>{item.message}</span><time dateTime={item.createdAt}>{displayDate(item.createdAt, true)}</time>
        </Link>
        <Button variant="outline" disabled={busy} onClick={() => void mark(item)}>{item.isRead ? "Mark unread" : "Mark read"}</Button>
      </article>)}
      {!end && current.length === 50 && <Button variant="outline" className="mt-4" disabled={busy} onClick={() => void loadOlder()}>Load older notifications</Button>}
    </section>
  </>;
}

export function ProfilePage() {
  const router = useRouter();
  const user = useWorkspace((store) => store.session?.user);
  const { notify } = useActions();
  const [busy, setBusy] = useState(false);
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true);
    try {
      await saveProfile(String(new FormData(event.currentTarget).get("name") ?? ""));
      notify("Profile updated.");
    } catch (failure) { notify(failure instanceof Error ? failure.message : "Could not update the profile."); }
    finally { setBusy(false); }
  }
  async function logout() {
    setBusy(true);
    try { await signOut(); router.replace("/login"); }
    catch (failure) { notify(failure instanceof Error ? failure.message : "Sign-out failed."); }
    finally { setBusy(false); }
  }
  return <><div className="page-head"><div><h1>Profile</h1><p>Manage your display name.</p></div>
      <Button variant="outline" disabled={busy} onClick={() => void logout()}>Sign out</Button>
    </div>
    <section className="panel profile-panel"><form className="stacked-form" onSubmit={save}>
      <label>Name<Input name="name" defaultValue={user?.name} autoComplete="name" maxLength={200} required /></label>
      <label>Email<Input value={user?.email ?? ""} type="email" readOnly /></label>
      <Button type="submit" disabled={busy}>Save profile</Button>
    </form></section></>;
}
