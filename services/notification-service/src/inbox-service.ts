import { z } from "zod";
import { uuid, type DomainEvent } from "@eventops/platform";
import { NotificationType } from "../generated/client/index.js";

export function notification(event: DomainEvent) {
  const shared = { sourceEventId: event.id, eventId: event.eventId, createdAt: new Date(event.occurredAt) };
  if (event.type === "event.member.invited") {
    const data = z.object({ userId: uuid, eventName: z.string() }).parse(event.data);
    return { ...shared, recipientUserId: data.userId, type: NotificationType.EVENT_INVITATION,
      referenceEntityId: event.eventId, title: "Event invitation", message: `You were added to ${data.eventName}.` };
  }
  if (event.type === "event.member.removed") {
    const data = z.object({ userId: uuid, eventName: z.string(), reason: z.string().optional() }).parse(event.data);
    const deleted = data.reason === "event_deleted";
    return { ...shared, recipientUserId: data.userId, type: NotificationType.EVENT_MEMBERSHIP_REMOVED,
      referenceEntityId: event.eventId, title: deleted ? "Event deleted" : "Event access removed",
      message: deleted ? `${data.eventName} was deleted.` : `You were removed from ${data.eventName}.` };
  }
  if (event.type !== "task.assigned" && event.type !== "task.reassigned" && event.type !== "task.status.updated"
    && event.type !== "task.deadline.reminder") return null;
  const data = z.object({ assigneeId: uuid.nullable(), taskId: uuid, title: z.string(),
    status: z.string().optional(), dueDate: z.string().datetime().optional() }).parse(event.data);
  if (data.assigneeId === null) return null;
  const task = { ...shared, recipientUserId: data.assigneeId, referenceEntityId: data.taskId, relatedTaskId: data.taskId };
  switch (event.type) {
    case "task.assigned":
      return { ...task, type: NotificationType.TASK_ASSIGNED, title: "New task assignment", message: `You were assigned ${data.title}.` };
    case "task.reassigned":
      return { ...task, type: NotificationType.TASK_REASSIGNED, title: "Task reassigned to you", message: `You were assigned ${data.title}.` };
    case "task.status.updated":
      return { ...task, type: NotificationType.TASK_STATUS_CHANGED, title: "Task status updated",
        message: `${data.title} moved to ${z.string().parse(data.status).replaceAll("_", " ").toLowerCase()}.` };
    case "task.deadline.reminder":
      return { ...task, type: NotificationType.TASK_DEADLINE_REMINDER, title: "Upcoming task deadline",
        message: `${data.title} is due within 24 hours.` };
  }
}

