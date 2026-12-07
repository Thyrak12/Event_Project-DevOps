import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { domainEvent, HttpError, internalGet, uuid } from "@eventops/platform";
import { logJson } from "@eventops/observability";
import type { Prisma, PrismaClient, Task } from "../generated/client/index.js";
import { taskRepository, taskTransaction } from "./task-repository.js";

const role = z.enum(["OWNER", "MANAGER", "MEMBER"]);
const membership = z.object({ eventId: uuid, userId: uuid, role });
type Actor = { id: string; requestId: string };
type TaskFields = Pick<Prisma.TaskUncheckedCreateInput, "title" | "description" | "assigneeId" | "priority" | "status"> & { dueDate?: Date | null };
type TaskFilters = { eventId?: string; assigneeId?: string; status?: Task["status"]; priority?: Task["priority"]; dueBefore?: Date };

function taskData(task: Task) { return { taskId: task.id, title: task.title, assigneeId: task.assigneeId }; }
function manager(value: z.infer<typeof role>) {
  if (value === "MEMBER") throw new HttpError(403, "MANAGER_REQUIRED", "An owner or manager is required");
}
function taskNotFound(): never { throw new HttpError(404, "TASK_NOT_FOUND", "Task not found"); }

export function tasksService(db: PrismaClient, eventUrl: URL, secret: string) {
  const repo = taskRepository(db);
  async function getMembership(eventId: string, userId: string, correlation: string) {
    const member = await internalGet(eventUrl, `/internal/events/${eventId}/${userId}`, secret, correlation, membership);
    if (member.userId !== userId || member.eventId !== eventId) throw new HttpError(502, "MEMBERSHIP_MISMATCH", "Membership could not be verified");
    return member;
  }
  async function recipientIsMember(eventId: string, userId: string, correlation: string) {
    try { await getMembership(eventId, userId, correlation); return true; }
    catch (error) {
      if (error instanceof HttpError && error.status === 404) return false;
      throw error;
    }
  }
  async function checkAssignee(eventId: string, userId: string | null | undefined, correlation: string) {
    if (userId && !await recipientIsMember(eventId, userId, correlation)) {
      throw new HttpError(409, "ASSIGNEE_NOT_MEMBER", "Choose an event member as the assignee");
    }
  }
  async function get(id: string, actor: Actor) {
    const task = await repo.find(id);
    if (!task) return taskNotFound();
    const member = await getMembership(task.eventId, actor.id, actor.requestId);
    return { task, role: member.role };
  }
  return {
    async list(filters: TaskFilters, actor: Actor) {
      const { eventId, assigneeId, status, priority, dueBefore } = filters;
      let eventIds: string[];
      if (eventId) {
        await getMembership(eventId, actor.id, actor.requestId);
        eventIds = [eventId];
      } else {
        eventIds = await internalGet(eventUrl, `/internal/users/${actor.id}/events`, secret, actor.requestId, z.array(uuid));
      }
      return repo.list({ eventId: { in: eventIds }, assigneeId: assigneeId === "me" ? actor.id : assigneeId,
        status, priority, dueDate: dueBefore ? { lte: dueBefore } : undefined });
    },
    async get(id: string, actor: Actor) { return (await get(id, actor)).task; },
    async create(data: TaskFields & { eventId: string }, actor: Actor) {
      manager((await getMembership(data.eventId, actor.id, actor.requestId)).role);
      await checkAssignee(data.eventId, data.assigneeId, actor.requestId);
      return taskTransaction(db, null, async (store) => {
        const task = await store.create({ ...data, createdBy: actor.id });
        await store.append(domainEvent("task.created", task.eventId, actor.id, actor.requestId, taskData(task)));
        if (task.assigneeId) await store.append(domainEvent("task.assigned", task.eventId, actor.id, actor.requestId, taskData(task)));
        return task;
      });
    },
    async change(id: string, data: Partial<TaskFields>, statusOnly: boolean, actor: Actor) {
      const initial = await get(id, actor);
      if (!statusOnly) manager(initial.role);
      await checkAssignee(initial.task.eventId, data.assigneeId, actor.requestId);
      return taskTransaction(db, id, async (store) => {
        const before = await store.find(id);
        if (!before) return taskNotFound();
        if (initial.role === "MEMBER" && before.assigneeId !== actor.id) {
          throw new HttpError(403, "ASSIGNEE_REQUIRED", "Members can change only their assigned tasks");
        }
        const changedAssignee = data.assigneeId !== undefined && data.assigneeId !== before.assigneeId;
        const changedDueDate = data.dueDate !== undefined && data.dueDate?.getTime() !== before.dueDate?.getTime();
        const task = await store.update(id, { ...data, reminderQueuedAt: changedAssignee || changedDueDate ? null : undefined });
        if (changedAssignee && task.assigneeId) {
          await store.append(domainEvent(before.assigneeId ? "task.reassigned" : "task.assigned", task.eventId, actor.id, actor.requestId,
            { ...taskData(task), previousAssigneeId: before.assigneeId }));
        }
        if (task.status !== before.status) {
          const assigneeId = task.assigneeId;
          const recipient = assigneeId && (assigneeId === actor.id || changedAssignee ||
            await recipientIsMember(task.eventId, assigneeId, actor.requestId)) ? assigneeId : null;
          const details = { ...taskData(task), assigneeId: recipient, status: task.status, previousStatus: before.status };
          await store.append(domainEvent("task.status.updated", task.eventId, actor.id, actor.requestId, details));
          if (task.status === "COMPLETED") await store.append(domainEvent("task.completed", task.eventId, actor.id, actor.requestId, details));
        }
        return task;
      });
    },
    async remove(id: string, actor: Actor) {
      manager((await get(id, actor)).role);
      await repo.remove(id);
    },
    startReminders() {
      const stop = new AbortController();
      const running = (async () => {
        while (!stop.signal.aborted) {
          try {
            for (const task of await repo.dueForReminder()) {
              if (stop.signal.aborted) break;
              const { assigneeId, dueDate } = task;
              if (!assigneeId || !dueDate) continue;
              const eligible = await recipientIsMember(task.eventId, assigneeId, task.id);
              await taskTransaction(db, null, async (store) => {
                const { count } = await store.reserveReminder(task);
                if (count && eligible) await store.append(domainEvent("task.deadline.reminder", task.eventId, null, task.id,
                  { ...taskData(task), dueDate: dueDate.toISOString() }));
              });
            }
          } catch {
            logJson({ level: "warn", service: "task-service", event: "reminder_batch_failed" });
          }
          await delay(15000, undefined, { signal: stop.signal }).catch(() => {});
        }
      })();
      return async () => { stop.abort(); await running; };
    },
  };
}
