"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { displayDate, eventStatuses, label, localDate, priorities, statuses, type EditorState } from "@/lib/types";
import { api, loadMembers, loadWorkspace, useWorkspace } from "@/lib/workspace";

export function Icon({ name }: { name: string }) {
  return <span className={`action-icon action-icon-${name}`} aria-hidden="true"><span /></span>;
}

export function Action({ name, title, onClick, variant = "outline" }: {
  name: string; title: string; onClick: () => void; variant?: "default" | "outline" | "ghost" | "destructive";
}) {
  return <Button className="action-button" variant={variant} title={title} aria-label={title} onClick={onClick}><Icon name={name} /></Button>;
}

export function Dropdown({ children, className = "", ...props }: React.ComponentProps<"select">) {
  return <span className="select-shell"><select {...props} className={`select-control ${className}`}>{children}</select></span>;
}

export function Editor({ state, onClose, notify }: { state: EditorState; onClose: () => void; notify: (text: string) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const events = useWorkspace((store) => store.events);
  const editableEvents = events.filter((event) => event.role !== "MEMBER");
  const initialEventId = state.kind === "task" ? state.record?.eventId ?? state.eventId ?? "" : "";
  const [eventId, setEventId] = useState(initialEventId);
  const [assigneeId, setAssigneeId] = useState(state.kind === "task" ? state.record?.assigneeId ?? "" : "");
  const [loadedEvent, setLoadedEvent] = useState("");
  const [error, setError] = useState("");
  const [memberError, setMemberError] = useState("");
  const [busy, setBusy] = useState(false);
  const members = useWorkspace((store) => store.members[eventId]);
  const [defaultStart] = useState(() => new Date(Math.ceil((Date.now() + 1000) / 1800000) * 1800000));
  const [end, setEnd] = useState(() => state.kind === "event" && state.record
    ? localDate(state.record.endDate) : localDate(new Date(defaultStart.getTime() + 3600000)));
  const [customEnd, setCustomEnd] = useState(Boolean(state.record));

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    element.querySelector("input")?.focus();
    return () => { if (element.open) element.close(); };
  }, []);

  useEffect(() => {
    if (!eventId || state.kind !== "task") return;
    let active = true;
    void loadMembers(eventId).then(() => {
      if (active) setLoadedEvent(eventId);
    }).catch((failure: Error) => { if (active) setMemberError(failure.message); });
    return () => { active = false; };
  }, [eventId, state.kind]);

  const event = events.find((item) => item.id === eventId);
  const currentAssignee = state.kind === "task" ? state.record?.assigneeId : null;
  const formerAssignee = Boolean(currentAssignee && !members?.some((member) => member.userId === currentAssignee));
  const add = !state.record;
  const heading = `${add ? "New" : "Edit"} ${state.kind}`;

  async function save(change: FormEvent<HTMLFormElement>) {
    change.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    const values = new FormData(change.currentTarget);
    const text = (key: string) => String(values.get(key) ?? "").trim();
    const iso = (key: string, stored?: string | null) => text(key)
      ? text(key) === localDate(stored) ? stored : new Date(text(key)).toISOString()
      : null;
    try {
      if (state.kind === "event") {
        const name = text("name");
        const startDate = iso("startDate", state.record?.startDate);
        const endDate = iso("endDate", state.record?.endDate);
        if (!name) throw new Error("Enter an event name");
        if (!startDate || !endDate || Date.parse(endDate) <= Date.parse(startDate)) throw new Error("The end date must follow the start date.");
        await api(add ? "events" : `events/${state.record?.id}`, add ? "POST" : "PUT", {
          name, startDate, endDate, status: text("status"), description: text("description"), location: text("location"),
        });
      } else {
        const title = text("title");
        if (!title || !eventId) throw new Error("Enter a task title and choose an event.");
        const assignment = (assigneeId || null) !== (currentAssignee || null) ? { assigneeId: assigneeId || null } : {};
        await api(add ? "tasks" : `tasks/${state.record?.id}`, add ? "POST" : "PUT", {
          title, priority: text("priority"), status: text("status"), description: text("description") || null,
          dueDate: iso("dueDate", state.record?.dueDate), ...assignment, ...(add && { eventId }),
        });
      }
      onClose();
      await loadWorkspace();
      notify(`${label(state.kind)} ${add ? "created" : "updated"}.`);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The changes could not be saved.");
      setBusy(false);
    }
  }

  return <dialog ref={dialog} className={`editor-drawer editor-${state.kind}`} aria-labelledby="editor-title"
    onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}>
    <form onSubmit={save} aria-busy={busy}>
      <div className="dialog-top">
        <div className="editor-heading"><span className="editor-symbol" aria-hidden="true"><span /></span><h2 id="editor-title">{heading}</h2></div>
        <button type="button" className="icon-button" aria-label="Close dialog" disabled={busy} onClick={onClose}>×</button>
      </div>
      <div className="dialog-body">
        {error && <p className="form-error" role="alert">{error}</p>}
        <fieldset className="fields" disabled={busy}>
          {state.kind === "event" ? <>
            <label className="full">Event name<Input name="name" defaultValue={state.record?.name} maxLength={200} required /></label>
            <section className="schedule-card full" aria-label="Schedule">
              <div className="schedule-heading"><h3>Schedule</h3><span>Local time</span></div>
              <div className="fields">
                <label>Starts<Input type="datetime-local" name="startDate" required defaultValue={localDate(state.record?.startDate ?? defaultStart)}
                  onChange={(event) => { if (!customEnd && event.target.value) setEnd(localDate(new Date(Date.parse(event.target.value) + 3600000))); }} /></label>
                <label>Ends<Input type="datetime-local" name="endDate" required value={end} onChange={(event) => { setCustomEnd(true); setEnd(event.target.value); }} /></label>
              </div>
            </section>
            <label>Location<Input name="location" defaultValue={state.record?.location ?? ""} maxLength={300} /></label>
            <label>Status<Dropdown name="status" defaultValue={state.record?.status ?? "PLANNING"}>
              {eventStatuses.map((value) => <option key={value} value={value}>{label(value)}</option>)}</Dropdown></label>
          </> : <>
            <label className="full">Task title<Input name="title" defaultValue={state.record?.title} maxLength={200} required /></label>
            {add ? <label className="full">Event<Dropdown required value={eventId} onChange={(change) => {
              setLoadedEvent(""); setMemberError(""); setEventId(change.target.value); setAssigneeId("");
            }}><option value="">Choose an event</option>
              {editableEvents.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</Dropdown></label>
              : <p className="task-event full"><span>Event</span><strong>{event?.name ?? "Event"}</strong></p>}
            <label className="full">Assignee<Dropdown value={formerAssignee && assigneeId === currentAssignee ? "" : assigneeId} disabled={!eventId || loadedEvent !== eventId}
              onChange={(event) => setAssigneeId(event.target.value)}>
              <option value="">{formerAssignee && assigneeId === currentAssignee ? "Choose a new assignee" : "Unassigned"}</option>
              {members?.map((member) => <option key={member.userId} value={member.userId}>{member.name} · {member.email}</option>)}
            </Dropdown></label>
            {loadedEvent === eventId && formerAssignee && assigneeId === currentAssignee &&
              <p className="field-hint full">The current assignee has left this event. Choose a member or{" "}
                <button type="button" className="text-button" onClick={() => setAssigneeId("")}>clear the assignment</button>.
              </p>}
            {memberError && <p className="form-error full" role="alert">{memberError}</p>}
            <label>Priority<Dropdown name="priority" defaultValue={state.record?.priority ?? "MEDIUM"}>
              {priorities.map((value) => <option key={value} value={value}>{label(value)}</option>)}</Dropdown></label>
            <label>Status<Dropdown name="status" defaultValue={state.record?.status ?? "TODO"}>
              {statuses.map((value) => <option key={value} value={value}>{label(value)}</option>)}</Dropdown></label>
            <label className="full">Deadline<Input type="datetime-local" name="dueDate" defaultValue={localDate(state.record?.dueDate)} /></label>
          </>}
          <label className="full">Description<textarea name="description" rows={4} maxLength={4000} defaultValue={state.record?.description ?? ""} /></label>
        </fieldset>
      </div>
      <div className="dialog-actions">
        <Button variant="outline" className="action-button" title="Cancel" aria-label="Cancel" disabled={busy} onClick={onClose}><Icon name="close" /></Button>
        <Button type="submit" className="action-button" title={add ? "Create" : "Save changes"} aria-label={add ? `Create ${state.kind}` : "Save changes"} disabled={busy}><Icon name="check" /></Button>
      </div>
    </form>
  </dialog>;
}

export function TaskDate({ dueDate }: { dueDate: string | null }) {
  return dueDate ? <span> · Due {displayDate(dueDate, true)}</span> : null;
}
