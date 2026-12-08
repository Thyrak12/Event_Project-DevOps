"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { Action, Dropdown, Icon } from "@/components/editor";
import { useActions } from "@/components/shell";
import { Badge, canManage, TaskRow, TaskView, useTaskActions } from "@/components/tasks";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { displayDate, eventStatuses, label, type Activity, type EventItem, type Member, type Role, type Task, type User } from "@/lib/types";
import { api, ApiError, evictEvent, loadEvent, loadMembers, loadWorkspace, useWorkspace } from "@/lib/workspace";

function Schedule({ event }: { event: EventItem }) {
  return <>{displayDate(event.startDate, true)} – {displayDate(event.endDate, true)}{event.location ? ` · ${event.location}` : ""}</>;
}

function AddMemberLink({ event, primary = false }: { event: EventItem; primary?: boolean }) {
  return <Link className={`button ${primary ? "primary" : "secondary"}`} href={`/events/${event.id}?tab=members`}
    aria-label={primary ? undefined : `Add member to ${event.name}`}>
    <Icon name="user-add" /> Add member
  </Link>;
}

function DeleteEventButton({ event, onDeleted }: { event: EventItem; onDeleted?: () => void }) {
  const { notify } = useActions();
  const [busy, setBusy] = useState(false);
  const title = onDeleted ? "Delete event" : `Delete ${event.name}`;

  async function remove() {
    if (busy || !window.confirm(`Delete “${event.name}”? This removes the event and its tasks for everyone.`)) return;
    setBusy(true);
    try {
      await api(`events/${event.id}`, "DELETE");
      evictEvent(event.id);
      onDeleted?.();
      notify("Event deleted.");
      void loadWorkspace();
    } catch (failure) {
      notify(failure instanceof Error ? failure.message : "Event deletion failed.");
    } finally { setBusy(false); }
  }

  return <Button variant="destructive" className={onDeleted ? undefined : "action-button"} aria-label={title} title={title}
    disabled={busy} onClick={() => void remove()}>
    <Icon name="delete" />{onDeleted && (busy ? "Deleting…" : title)}
  </Button>;
}

export function EventList({ items, tasks, compact = false }: { items: EventItem[]; tasks: Task[]; compact?: boolean }) {
  const { edit } = useActions();
  const actions = useTaskActions();
  const groups = new Map<string, Task[]>();
  for (const item of tasks) {
    if (!groups.has(item.eventId)) groups.set(item.eventId, []);
    groups.get(item.eventId)?.push(item);
  }
  const ids = items.map((item) => item.id).join(",");
  useEffect(() => {
    for (const id of ids.split(",").filter(Boolean)) void loadMembers(id).catch(() => undefined);
  }, [ids]);

  return <div className="entries">
    {items.length === 0 && <p className="empty">No matching events.</p>}
    {items.map((item) => {
      const related = groups.get(item.id) ?? [];
      return <article className="event-entry" key={item.id}>
        <div className="entry">
          <div className="entry-main">
            <span className="date-tile" aria-hidden="true"><small>{new Date(item.startDate).toLocaleDateString(undefined, { month: "short" })}</small>
              <b>{new Date(item.startDate).getDate()}</b></span>
            <div><h3 className="entry-title"><Link className="record-link" href={`/events/${item.id}`}>{item.name}</Link></h3>
              <p className="entry-meta"><Schedule event={item} /></p>
              {!compact && item.description && <p className="entry-detail">{item.description}</p>}
            </div>
          </div>
          <div className="entry-actions">
            <Badge value={item.status} />
            {canManage(item.role) && <Action name="task-add" title={`Add task to ${item.name}`} onClick={() => edit({ kind: "task", eventId: item.id })} />}
            {item.role === "OWNER" && <>
              <AddMemberLink event={item} />
              <Action name="edit" title={`Edit ${item.name}`} onClick={() => edit({ kind: "event", record: item })} />
              <DeleteEventButton event={item} />
            </>}
          </div>
        </div>
        <details className="event-tasks" open={!compact || undefined}>
          <summary>Tasks<span className="badge">{related.length}</span></summary>
          {related.length === 0 ? <p className="empty">No tasks yet.</p> :
            <div className="entries">{related.map((task) => <TaskRow task={task} event={item} key={task.id} compact actions={actions} />)}</div>}
        </details>
      </article>;
    })}
  </div>;
}

export function EventsPage() {
  const { edit } = useActions();
  const events = useWorkspace((store) => store.events);
  const tasks = useWorkspace((store) => store.tasks);
  const [query, search] = useState("");
  const [status, filter] = useState("");
  const displayed = events.filter((event) => (!status || event.status === status) &&
    [event.name, event.description, event.location].some((value) => value?.toLowerCase().includes(query.trim().toLowerCase())));
  return <>
    <div className="page-head"><div><h1>Events</h1><p>Find your events and manage their tasks and members.</p></div>
      <Action name="event-add" title="New event" variant="default" onClick={() => edit({ kind: "event" })} /></div>
    <section className="panel">
      <div className="panel-head panel-title"><h2>Events <span className="badge">{displayed.length}</span></h2>
        <div className="filters"><Input type="search" placeholder="Search events" aria-label="Search events" value={query} onChange={(change) => search(change.target.value)} />
          <label className="filter-label">Status<Dropdown value={status} onChange={(change) => filter(change.target.value)}>
            <option value="">All statuses</option>{eventStatuses.map((value) => <option value={value} key={value}>{label(value)}</option>)}
          </Dropdown></label>
        </div></div>
      <EventList items={displayed} tasks={tasks} />
    </section>
  </>;
}

function Members({ event }: { event: EventItem }) {
  const { notify } = useActions();
  const members = useWorkspace((store) => store.members[event.id]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const owner = event.role === "OWNER";
  useEffect(() => {
    void loadMembers(event.id).catch((failure: Error) => setError(failure.message));
  }, [event.id]);

  async function invite(form: FormEvent<HTMLFormElement>) {
    form.preventDefault();
    if (busy) return;
    const element = form.currentTarget;
    const values = new FormData(element);
    const email = String(values.get("email") ?? "").trim();
    const role = values.get("role");
    setBusy(true); setError("");
    try {
      const [account] = await api<User[]>(`users?email=${encodeURIComponent(email)}`);
      if (!account) throw new Error("No registered account has that email address.");
      const member = await api<Member>(`events/${event.id}/members`, "POST", { userId: account.id, role });
      element.reset();
      notify(member.role === role ? `${account.name} is a member of this event.` : `${account.name} is already a member of this event.`);
      await loadMembers(event.id);
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Could not add this member."); }
    finally { setBusy(false); }
  }

  async function change(member: Member, role?: Role) {
    if (busy || (!role && !window.confirm(`Remove ${member.name} from this event?`))) return;
    setBusy(true); setError("");
    try {
      await api(`events/${event.id}/members/${member.userId}`, role ? "PATCH" : "DELETE", role ? { role } : undefined);
      await loadMembers(event.id);
      notify(role ? "Member role updated." : "Member removed.");
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Membership change failed."); }
    finally { setBusy(false); }
  }

  return <section className="panel">
    <div className="panel-head"><h2>Members <span className="badge">{members?.length ?? 0}</span></h2></div>
    {owner && <form className="member-invite" aria-label="Add member" onSubmit={invite}>
      <label className="field-label">Registered email<Input name="email" type="email" placeholder="colleague@example.com" required disabled={busy} /></label>
      <label className="field-label">Role<Dropdown name="role" defaultValue="MEMBER" disabled={busy}><option value="MEMBER">Member</option><option value="MANAGER">Manager</option></Dropdown></label>
      <Button type="submit" disabled={busy}>Add member</Button>
    </form>}
    {error && <p className="form-error" role="alert">{error}</p>}
    <ul className="member-list">
      {members?.map((member) => <li key={member.userId}>
        <div><strong>{member.name}</strong><p className="entry-meta">{member.email}</p></div>
        <div className="entry-actions">{owner && member.role !== "OWNER" ?
          <><Dropdown value={member.role} aria-label={`Role for ${member.name}`} disabled={busy} onChange={(event) => void change(member, event.target.value as Role)}>
            <option value="MEMBER">Member</option><option value="MANAGER">Manager</option>
          </Dropdown><Action name="delete" title={`Remove ${member.name}`} variant="ghost" onClick={() => void change(member)} /></> : <Badge value={member.role} />}</div>
      </li>)}
    </ul>
  </section>;
}

function Timeline({ eventId }: { eventId: string }) {
  const [items, setItems] = useState<Activity[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    void api<Activity[]>(`events/${eventId}/timeline`).then((entries) => { if (active) setItems(entries); })
      .catch((failure: Error) => { if (active) setError(failure.message); });
    return () => { active = false; };
  }, [eventId]);
  return <section className="panel"><div className="panel-head"><h2>Event timeline</h2></div>
    {error ? <p role="alert">{error}</p> : !items ? <p role="status">Loading activity…</p> : items.length === 0 ? <p className="empty">No activity yet.</p>
      : <ol className="timeline">{items.map((item) => <li key={item.id}><div><strong>{label(item.type.split(".").slice(1).join(" "))}</strong>
        <p>{item.detail}</p></div><time dateTime={item.createdAt}>{displayDate(item.createdAt, true)}</time></li>)}</ol>}
  </section>;
}

export function EventDetail({ id, tab }: { id: string; tab: string }) {
  const router = useRouter();
  const { edit } = useActions();
  const event = useWorkspace((store) => store.events.find((item) => item.id === id));
  const tasks = useWorkspace((store) => store.tasks);
  const [attempt, retry] = useState(0);
  const [result, setResult] = useState<{ id: string; attempt: number; failure?: { unavailable: boolean; message: string } } | null>(null);
  useEffect(() => {
    let active = true;
    const wasListed = useWorkspace.getState().events.some((item) => item.id === id);
    void loadEvent(id).then(() => {
      if (!active) return;
      setResult({ id, attempt });
      if (!wasListed) void loadWorkspace();
    }).catch((failure: unknown) => {
      if (!active) return;
      const unavailable = failure instanceof ApiError && (failure.status === 404 || failure.status === 403);
      if (unavailable && useWorkspace.getState().events.some((item) => item.id === id)) {
        evictEvent(id);
        void loadWorkspace();
      }
      setResult({ id, attempt, failure: { unavailable, message: failure instanceof Error ? failure.message : "Could not load the event." } });
    });
    return () => { active = false; };
  }, [id, attempt]);
  const opened = result?.id === id && result.attempt === attempt ? result : null;
  const record = opened && !opened.failure ? event : null;
  useEffect(() => {
    if (!record || tab !== "tasks" || !location.hash) return;
    document.getElementById(location.hash.slice(1))?.scrollIntoView({ block: "center" });
  }, [record, tab, tasks]);
  if (!record) {
    return <section className="panel">
      {!opened ? <h1>Loading event…</h1> : <>
        <h1>{opened.failure?.unavailable === false ? "Could not load event" : "Event unavailable"}</h1>
        {opened.failure?.unavailable === false && <p role="alert">{opened.failure.message}</p>}
        <button className="text-button" type="button" onClick={() => retry((current) => current + 1)}>Try again</button>
        {" · "}<Link className="text-button" href="/events">Back to events</Link>
      </>}
    </section>;
  }
  const related = tasks.filter((item) => item.eventId === record.id);
  return <>
    <div className="page-head event-page-head"><div><Link className="text-button" href="/events">← Events</Link><h1>{record.name}</h1><p><Schedule event={record} /></p></div>
      <div className="entry-actions"><Badge value={record.status} /><Badge value={record.role} />
        {record.role === "OWNER" && <>{tab !== "members" && <AddMemberLink event={record} primary />}
          <Action name="edit" title="Edit event" onClick={() => edit({ kind: "event", record })} />
          <DeleteEventButton event={record} onDeleted={() => router.push("/events")} /></>}</div>
    </div>
    <div className="event-tabs" aria-label="Event sections">{["overview", "tasks", "members", "timeline"].map((item) =>
      <Link href={`/events/${id}?tab=${item}`} key={item} aria-current={item === tab ? "page" : undefined} scroll={false}>{label(item)}</Link>)}</div>
    {tab === "tasks" ? <TaskView event={record} /> : tab === "members" ? <Members event={record} key={id} />
      : tab === "timeline" ? <Timeline eventId={id} /> : <section className="panel">
        <h2>Event overview</h2><p className="entry-detail">{record.description || "No description."}</p>
        <div className="event-metrics"><span><strong>{related.length}</strong> tasks</span>
          <span><strong>{related.filter((item) => item.status === "COMPLETED").length}</strong> completed</span></div>
        <Link className="text-button" href={`/events/${id}?tab=tasks`}>View tasks ↗</Link>
      </section>}
  </>;
}
