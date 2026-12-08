"use client";

import { create } from "zustand";
import type { EventItem, Member, Notification, Session, Task, User } from "./types";

export class ApiError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

async function request<T>(path: string, token?: string, method = "GET", body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api/${path}`, {
      method, credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(12000),
      headers: {
        ...(token && { Authorization: `Bearer ${token}` }),
        ...(body !== undefined && { "Content-Type": "application/json" }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
  } catch {
    throw new ApiError(503, "EventOps could not be reached. Try again.");
  }
  if (response.status === 204) return undefined as T;
  const result = await response.json().catch(() => null);
  if (!response.ok || !result?.success) throw new ApiError(response.status, result?.error?.message ?? "EventOps could not complete the request.");
  return result.data as T;
}

interface WorkspaceState {
  session: Session | null;
  sessionReady: boolean;
  sessionError: string;
  events: EventItem[];
  tasks: Task[];
  notifications: Notification[];
  unread: number;
  members: Record<string, Member[]>;
  loading: boolean;
  error: string;
}

const emptyWorkspace = { events: [], tasks: [], notifications: [], unread: 0, members: {}, loading: true, error: "" };
export const useWorkspace = create<WorkspaceState>(() => ({
  session: null, sessionReady: false, sessionError: "", ...emptyWorkspace,
}));

let refreshing: Promise<Session | null> | undefined;
let workspaceVersion = 0;
let inboxVersion = 0;
const eventRevisions = new Map<string, number>();

export function acceptSession(session: Session) {
  const current = useWorkspace.getState().session;
  if (current?.user.id !== session.user.id) {
    workspaceVersion += 1;
    inboxVersion += 1;
    eventRevisions.clear();
    useWorkspace.setState(emptyWorkspace);
  }
  useWorkspace.setState({ session, sessionReady: true, sessionError: "" });
}

function clearSession() {
  workspaceVersion += 1;
  inboxVersion += 1;
  eventRevisions.clear();
  useWorkspace.setState({ ...emptyWorkspace, session: null, sessionReady: true, sessionError: "" });
}

export function refreshSession() {
  if (refreshing) return refreshing;
  const rotate = () => request<Session>("auth/refresh", undefined, "POST");
  const expected = useWorkspace.getState().session;
  refreshing = (typeof navigator !== "undefined" && navigator.locks ? navigator.locks.request("eventops-session", rotate) : rotate())
    .then((session) => {
      if (expected !== useWorkspace.getState().session) return useWorkspace.getState().session;
      acceptSession(session);
      return session;
    })
    .catch((error: unknown) => {
      if (expected === useWorkspace.getState().session) {
        if (error instanceof ApiError && error.status === 401) clearSession();
        else useWorkspace.setState({ sessionReady: true, sessionError: error instanceof Error ? error.message : "Could not restore your session." });
      }
      return null;
    })
    .finally(() => { refreshing = undefined; });
  return refreshing;
}

export async function signIn(mode: "login" | "register", input: Record<string, FormDataEntryValue>) {
  acceptSession(await request<Session>(`auth/${mode}`, undefined, "POST", input));
}

export async function signOut() {
  await request<void>("auth/logout", undefined, "POST");
  clearSession();
}

export async function api<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  const initial = useWorkspace.getState().session;
  if (!initial) throw new ApiError(401, "Sign in to continue");
  try {
    return await request<T>(path, initial.accessToken, method, body);
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 401) throw error;
    const current = useWorkspace.getState().session;
    if (current?.user.id !== initial.user.id) throw error;
    const renewed = current.accessToken === initial.accessToken ? await refreshSession() : current;
    if (!renewed || renewed.user.id !== initial.user.id) throw error;
    return request<T>(path, renewed.accessToken, method, body);
  }
}

export async function loadWorkspace() {
  const id = useWorkspace.getState().session?.user.id;
  const version = ++workspaceVersion;
  const [events, tasks] = await Promise.allSettled([api<EventItem[]>("events"), api<Task[]>("tasks")]);
  if (version === workspaceVersion && id === useWorkspace.getState().session?.user.id) {
    const failed = events.status === "rejected" ? events : tasks.status === "rejected" ? tasks : null;
    const current = useWorkspace.getState();
    const visible = events.status === "fulfilled" ? new Set(events.value.map((event) => event.id)) : null;
    if (visible) {
      for (const event of current.events) {
        if (!visible.has(event.id)) invalidateEvent(event.id);
      }
    }
    const taskList = tasks.status === "fulfilled" ? tasks.value : current.tasks;
    useWorkspace.setState({
      ...(events.status === "fulfilled" && { events: events.value }),
      tasks: visible ? taskList.filter((task) => visible.has(task.eventId)) : taskList,
      members: visible ? Object.fromEntries(Object.entries(current.members).filter(([eventId]) => visible.has(eventId))) : current.members,
      loading: false,
      error: failed ? failed.reason instanceof Error ? failed.reason.message : "Could not load the workspace." : "",
    });
  }
}

function invalidateEvent(eventId: string) {
  eventRevisions.set(eventId, (eventRevisions.get(eventId) ?? 0) + 1);
}

export function evictEvent(eventId: string) {
  workspaceVersion += 1;
  invalidateEvent(eventId);
  useWorkspace.setState((state) => {
    const members = { ...state.members };
    delete members[eventId];
    return {
      events: state.events.filter((event) => event.id !== eventId),
      tasks: state.tasks.filter((task) => task.eventId !== eventId),
      members,
    };
  });
}

export async function loadEvent(eventId: string) {
  const userId = useWorkspace.getState().session?.user.id;
  const revision = eventRevisions.get(eventId);
  const event = await api<EventItem>(`events/${eventId}`);
  if (userId === useWorkspace.getState().session?.user.id && revision === eventRevisions.get(eventId)) {
    useWorkspace.setState((state) => ({
      events: state.events.some((item) => item.id === event.id)
        ? state.events.map((item) => item.id === event.id ? event : item)
        : [...state.events, event],
    }));
    return event;
  }
  throw new ApiError(404, "Event unavailable");
}

export async function loadInbox() {
  const id = useWorkspace.getState().session?.user.id;
  const version = ++inboxVersion;
  const [notifications, unread] = await Promise.all([
    api<Notification[]>("notifications"), api<{ count: number }>("notifications/unread-count"),
  ]);
  if (version === inboxVersion && id === useWorkspace.getState().session?.user.id) {
    useWorkspace.setState({ notifications, unread: unread.count });
  }
  return notifications;
}

export async function olderInbox(cursor: string) {
  return api<Notification[]>(`notifications?cursor=${encodeURIComponent(cursor)}`);
}

export async function loadMembers(eventId: string) {
  const id = useWorkspace.getState().session?.user.id;
  const revision = eventRevisions.get(eventId);
  const members = await api<Member[]>(`events/${eventId}/members`);
  if (id === useWorkspace.getState().session?.user.id && revision === eventRevisions.get(eventId)) {
    useWorkspace.setState((state) => ({ members: { ...state.members, [eventId]: members } }));
  }
  return members;
}

export async function saveProfile(name: string) {
  const session = useWorkspace.getState().session;
  if (!session) return;
  const user = await api<User>("auth/me", "PATCH", { name });
  const current = useWorkspace.getState().session;
  if (current?.user.id === user.id) useWorkspace.setState({ session: { ...current, user } });
}
