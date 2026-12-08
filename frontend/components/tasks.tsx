"use client";

import Link from "next/link";
import { useEffect, useState, type DragEvent } from "react";
import { Button } from "@/components/ui/button";
import { Action, Dropdown, TaskDate } from "@/components/editor";
import { useActions } from "@/components/shell";
import { displayDate, label, priorities, statuses, type EventItem, type Status, type Task } from "@/lib/types";
import { api, loadMembers, loadWorkspace, useWorkspace } from "@/lib/workspace";

export function Badge({ value }: { value: string }) {
  return <span className={`badge ${value.toLowerCase()}`}>{label(value)}</span>;
}

export function canManage(role: EventItem["role"] | undefined) {
  return role === "OWNER" || role === "MANAGER";
}

export function useTaskActions() {
  const { notify } = useActions();
  const [busy, setBusy] = useState<string[]>([]);
  async function change(task: Task, status: Status) {
    if (status === task.status || busy.includes(task.id)) return;
    setBusy((current) => [...current, task.id]);
    try {
      await api(`tasks/${task.id}/status`, "PATCH", { status });
      await loadWorkspace();
    } catch (failure) {
      notify(failure instanceof Error ? failure.message : "Status change failed.");
    } finally {
      setBusy((current) => current.filter((id) => id !== task.id));
    }
  }
  async function remove(task: Task) {
    if (!window.confirm(`Delete “${task.title}”?`)) return;
    try {
      await api(`tasks/${task.id}`, "DELETE");
      await loadWorkspace();
      notify("Task deleted.");
    } catch (failure) { notify(failure instanceof Error ? failure.message : "Task deletion failed."); }
  }
  return { change, remove, busy };
}

export function TaskRow({ task, event, compact = false, board = false, actions }: {
  task: Task; event?: EventItem; compact?: boolean; board?: boolean; actions: ReturnType<typeof useTaskActions>;
}) {
  const { edit } = useActions();
  const userId = useWorkspace((store) => store.session?.user.id);
  const members = useWorkspace((store) => store.members[task.eventId]);
  const assignee = members?.find((member) => member.userId === task.assigneeId);
  const manage = canManage(event?.role);
  const canProgress = manage || task.assigneeId === userId;
  const pending = actions.busy.includes(task.id);
  return <article id={`task-${task.id}`} className={board ? "task-board-card panel" : "entry task-line"}
    draggable={board && canProgress && !pending}
    onDragStart={(drag) => {
      if (board && canProgress) { drag.dataTransfer.setData("text/plain", task.id); drag.dataTransfer.effectAllowed = "move"; }
    }}>
    <div className="entry-main">
      <span className="tile-icon blue" aria-hidden="true">☷</span>
      <div>
        <h3 className="entry-title">{task.title}</h3>
        <p className="entry-meta">{!compact && event && <>{event.name} · </>}{assignee?.name ?? (task.assigneeId ? "Assigned" : "Unassigned")}<TaskDate dueDate={task.dueDate} /></p>
        {!compact && task.description && <p className="entry-detail">{task.description}</p>}
      </div>
    </div>
    <div className="entry-actions">
      <Badge value={task.priority} />
      {canProgress
        ? <Dropdown className={`status-select ${task.status.toLowerCase()}`} value={task.status} disabled={pending}
          aria-label={`Status for ${task.title}`} onChange={(event) => void actions.change(task, event.target.value as Status)}>
          {statuses.map((status) => <option key={status} value={status}>{label(status)}</option>)}
        </Dropdown>
        : <Badge value={task.status} />}
      {manage && <>
        <Action name="edit" title={`Edit ${task.title}`} onClick={() => edit({ kind: "task", record: task })} />
        <Action name="delete" title={`Delete ${task.title}`} variant="ghost" onClick={() => void actions.remove(task)} />
      </>}
    </div>
  </article>;
}

export function TaskView({ event: scopedEvent, mine = false }: { event?: EventItem; mine?: boolean }) {
  const eventId = scopedEvent?.id;
  const { edit } = useActions();
  const userId = useWorkspace((store) => store.session?.user.id);
  const events = useWorkspace((store) => store.events);
  const tasks = useWorkspace((store) => store.tasks);
  const members = useWorkspace((store) => store.members);
  const actions = useTaskActions();
  const [mode, setMode] = useState("list");
  const [selectedEvent, setSelectedEvent] = useState("");
  const [status, setStatus] = useState("");
  const [member, setMember] = useState("");
  const [priority, setPriority] = useState("");
  const [deadline, setDeadline] = useState("");
  const [dropTarget, setDropTarget] = useState("");
  const selectedId = eventId || selectedEvent;
  const scopeKey = (selectedId ? [selectedId] : events.map((item) => item.id)).join(",");
  useEffect(() => {
    for (const id of scopeKey.split(",").filter(Boolean)) void loadMembers(id).catch(() => undefined);
  }, [scopeKey]);
  const choices = new Map<string, string>();
  for (const event of events) {
    if (selectedId && event.id !== selectedId) continue;
    (members[event.id] ?? []).forEach((person) => choices.set(person.userId, person.name));
  }
  const eventMap = new Map(events.map((event) => [event.id, event]));
  if (scopedEvent) eventMap.set(scopedEvent.id, scopedEvent);
  const now = Date.now();
  const visible = tasks.filter((task) => {
    if (selectedId && task.eventId !== selectedId || mine && task.assigneeId !== userId || status && task.status !== status
      || priority && task.priority !== priority || member && task.assigneeId !== member) return false;
    if (!deadline) return true;
    const due = task.dueDate ? Date.parse(task.dueDate) : 0;
    return deadline === "none" ? !due : due > 0 && (deadline === "overdue" ? due < now && task.status !== "COMPLETED" : due >= now && due <= now + 7 * 86400000);
  });
  const mayCreate = selectedId ? canManage(eventMap.get(selectedId)?.role) : events.some((event) => canManage(event.role));

  function drop(drag: DragEvent, target: Status) {
    drag.preventDefault();
    setDropTarget("");
    const task = visible.find((item) => item.id === drag.dataTransfer.getData("text/plain"));
    if (task && (canManage(eventMap.get(task.eventId)?.role) || task.assigneeId === userId)) void actions.change(task, target);
  }
  return <section className="panel">
    <div className="panel-head panel-title">
      <h2>{mine ? "Assigned to me" : "Tasks"} <span className="badge">{visible.length}</span></h2>
      <div className="header-actions">
        <div className="view-toggle" role="group" aria-label="Task view">
          <Button variant={mode === "list" ? "default" : "outline"} aria-pressed={mode === "list"} onClick={() => setMode("list")}>List</Button>
          <Button variant={mode === "board" ? "default" : "outline"} aria-pressed={mode === "board"} onClick={() => setMode("board")}>Board</Button>
        </div>
        {!mine && mayCreate && <Action name="task-add" title="New task" variant="default" onClick={() => edit({ kind: "task", eventId: selectedId || undefined })} />}
      </div>
    </div>
    <div className="filters workspace-filters">
      {!eventId && <label className="filter-label">Event<Dropdown value={selectedEvent} onChange={(event) => { setSelectedEvent(event.target.value); setMember(""); }}>
        <option value="">All events</option>{events.map((item) => <option value={item.id} key={item.id}>{item.name}</option>)}
      </Dropdown></label>}
      {!mine && <label className="filter-label">Member<Dropdown value={member} onChange={(event) => setMember(event.target.value)}>
        <option value="">All members</option>{Array.from(choices, ([id, name]) => <option value={id} key={id}>{name}</option>)}
      </Dropdown></label>}
      <label className="filter-label">Status<Dropdown value={status} onChange={(event) => setStatus(event.target.value)}>
        <option value="">All statuses</option>{statuses.map((value) => <option key={value} value={value}>{label(value)}</option>)}
      </Dropdown></label>
      <label className="filter-label">Priority<Dropdown value={priority} onChange={(event) => setPriority(event.target.value)}>
        <option value="">All priorities</option>{priorities.map((value) => <option key={value} value={value}>{label(value)}</option>)}
      </Dropdown></label>
      <label className="filter-label">Deadline<Dropdown value={deadline} onChange={(event) => setDeadline(event.target.value)}>
        <option value="">Any deadline</option><option value="overdue">Overdue</option><option value="week">Next 7 days</option><option value="none">No deadline</option>
      </Dropdown></label>
    </div>
    {mode === "list" ? <div className="entries">
      {visible.length ? visible.map((task) => <TaskRow task={task} event={eventMap.get(task.eventId)} key={task.id} compact={Boolean(eventId)} actions={actions} />)
        : <p className="empty">No matching tasks.</p>}
    </div> : <div className="kanban" onDragEnd={() => setDropTarget("")}>
      {statuses.map((column) => {
        const columnTasks = visible.filter((task) => task.status === column);
        return <section className={`kanban-column ${dropTarget === column ? "is-target" : ""}`} key={column}
          onDragOver={(event) => { event.preventDefault(); event.dataTransfer.dropEffect = "move"; setDropTarget(column); }} onDrop={(event) => drop(event, column)}>
          <div className="panel-head"><h3>{label(column)}</h3><span className="badge">{columnTasks.length}</span></div>
          {columnTasks.map((task) => <TaskRow key={task.id} task={task} event={eventMap.get(task.eventId)} compact={Boolean(eventId)} board actions={actions} />)}
        </section>;
      })}
    </div>}
  </section>;
}

export function TaskPage({ mine = false }: { mine?: boolean }) {
  return <>
    <div className="page-head"><div><h1>{mine ? "My tasks" : "Tasks"}</h1>
      <p>{mine ? "Track the work assigned to you across events." : "Manage your event work in a list or board."}</p></div>
      {mine && <Link className="text-button" href="/tasks">All tasks ↗</Link>}
    </div>
    <TaskView mine={mine} />
  </>;
}
