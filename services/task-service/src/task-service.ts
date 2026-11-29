import type { Task } from "../generated/client/index.js";
import type { NotificationMessage, TaskDependencies } from "./upstream.js";

export async function deliverTaskNotifications(
  upstream: TaskDependencies, task: Task, requestId: string, before?: Task,
): Promise<boolean | null> {
  if (!task.assignedTo) return null;

  const messages: NotificationMessage[] = [];
  if (before?.assignedTo !== task.assignedTo) {
    messages.push({
      recipient: task.assignedTo,
      message: `New task assigned to you: ${task.title}`,
      type: "TASK_ASSIGNED",
      relatedTaskId: task.id,
    });
  }
  if (before && before.status !== task.status) {
    messages.push({
      recipient: task.assignedTo,
      message: `Task status changed to ${task.status}: ${task.title}`,
      type: "TASK_STATUS_CHANGED",
      relatedTaskId: task.id,
    });
  }
  if (!messages.length) return null;

  const results = await Promise.allSettled(messages.map((message) => upstream.notify(message, requestId)));
  for (const result of results) {
    if (result.status === "rejected") {
      console.log(JSON.stringify({
        timestamp: new Date().toISOString(),
        level: "warn",
        service: "task-service",
        requestId,
        taskId: task.id,
        code: "NOTIFICATION_DELIVERY_FAILED",
        error: result.reason instanceof Error ? result.reason.message : "Notification request failed",
      }));
    }
  }
  return results.every((result) => result.status === "fulfilled");
}
