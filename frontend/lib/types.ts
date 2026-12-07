export const statuses = ["TODO", "IN_PROGRESS", "IN_REVIEW", "COMPLETED"] as const;
export const priorities = ["LOW", "MEDIUM", "HIGH", "URGENT"] as const;
export const eventStatuses = ["PLANNING", "ACTIVE", "COMPLETED"] as const;
export type Status = typeof statuses[number];
export type Priority = typeof priorities[number];
export type EventStatus = typeof eventStatuses[number];
export type Role = "OWNER" | "MANAGER" | "MEMBER";

export interface User { id: string; name: string; email: string }
export interface Session { accessToken: string; user: User }
export interface EventItem {
  id: string; name: string; description: string | null; location: string | null;
  startDate: string; endDate: string; status: EventStatus; role: Role; createdBy: string;
}
export interface Task {
  id: string; eventId: string; title: string; description: string | null; assigneeId: string | null;
  createdBy: string | null; priority: Priority; status: Status; dueDate: string | null; createdAt: string; updatedAt: string;
}
export interface Member { userId: string; name: string; email: string; role: Role }
export interface Activity { id: string; type: string; detail: string; createdAt: string }
export interface Notification {
  id: string; eventId: string; relatedTaskId: string | null; referenceEntityId: string;
  title: string; message: string; type: string; isRead: boolean; createdAt: string;
}
export type EditorState =
  | { kind: "event"; record?: EventItem }
  | { kind: "task"; record?: Task; eventId?: string };

export function label(value: string) {
  return value === "TODO" ? "To do" : value.toLowerCase().replaceAll("_", " ").replace(/^./, (char) => char.toUpperCase());
}

export function displayDate(value: string, time = false) {
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", ...(time && { timeStyle: "short" }) }).format(new Date(value));
}

export function localDate(value?: string | Date | null) {
  if (!value) return "";
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
