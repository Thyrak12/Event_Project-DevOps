import cors from "cors";
import express, { type ErrorRequestHandler } from "express";
import helmet from "helmet";
import { ZodError } from "zod";
import {
  createMetrics,
  metricsHandler,
  metricsMiddleware,
  requestLoggingMiddleware,
  recordBusinessOperation,
  type ServiceMetrics,
} from "@eventops/observability";
import { HttpError } from "./http-error.js";
import { taskId, taskInput, taskUpdate, statusUpdate, type AssignmentInput, type TaskStore, type TaskUpdate } from "./tasks.js";
import { deliverTaskNotifications } from "./task-service.js";
import type { TaskDependencies } from "./upstream.js";

export function createApp(
  store: TaskStore,
  allowedOrigin: string,
  upstream: TaskDependencies,
  metrics: ServiceMetrics = createMetrics("task-service"),
) {
  const app = express();
  app.disable("x-powered-by");
  app.use(metricsMiddleware(metrics));
  app.use(requestLoggingMiddleware("task-service"));
  app.use(helmet(), cors({ origin: allowedOrigin }), express.json({ limit: "32kb" }));

  async function business<T>(operation: string, action: () => Promise<T>): Promise<T> {
    try {
      const result = await action();
      recordBusinessOperation(metrics, operation, "success");
      return result;
    } catch (error) {
      recordBusinessOperation(metrics, operation, "failure");
      throw error;
    }
  }

  async function resolveAssignment(input: AssignmentInput, eventId: string, requestId: string): Promise<AssignmentInput> {
    const { assigneeId } = input;
    if (assigneeId === undefined) return input.assignedTo === undefined ? {} : { assigneeId: null };
    if (assigneeId === null) return { assignedTo: null };
    const assignedTo = await business("task_verify_member", () => upstream.verifyMember(eventId, assigneeId, requestId));
    return { assignedTo };
  }

  app.get("/metrics", metricsHandler(metrics));

  app.get("/live", (_req, res) => {
    res.json({ success: true, data: { status: "alive" }, requestId: res.locals.requestId });
  });

  app.get("/health", async (_req, res) => {
    try {
      await store.checkHealth();
    } catch {
      throw new HttpError(503, "DATABASE_UNAVAILABLE", "Task database is unavailable");
    }
    res.json({ success: true, data: { status: "healthy" }, requestId: res.locals.requestId });
  });

  app.get("/tasks", async (_req, res) => {
    const data = await business("task_list", () => store.list());
    res.json({ success: true, data, meta: { count: data.length }, requestId: res.locals.requestId });
  });

  app.get("/tasks/event/:eventId", async (req, res) => {
    const data = await business("task_list_by_event", () => store.list(taskId.parse(req.params.eventId)));
    res.json({ success: true, data, meta: { count: data.length }, requestId: res.locals.requestId });
  });

  app.get("/tasks/:id", async (req, res) => {
    const data = await business("task_get", () => store.findById(taskId.parse(req.params.id)));
    if (!data) throw new HttpError(404, "TASK_NOT_FOUND", "Task not found");
    res.json({ success: true, data, requestId: res.locals.requestId });
  });

  app.post("/tasks", async (req, res) => {
    const input = taskInput.parse(req.body);
    const requestId: string = res.locals.requestId;
    await business("task_verify_event", () => upstream.verifyEvent(input.eventId, requestId));
    const assignment = await resolveAssignment(input, input.eventId, requestId);
    const task = await business("task_create", () => store.create({ ...input, ...assignment }));
    const notificationDelivered = await deliverTaskNotifications(upstream, task, requestId, undefined, metrics);
    res.location(`/tasks/${task.id}`).status(201).json({
      success: true, data: { task, notificationDelivered }, requestId,
    });
  });

  const updateTask = (statusOnly: boolean): express.RequestHandler => async (req, res) => {
    const id = taskId.parse(req.params.id);
    const requestId: string = res.locals.requestId;
    const data: TaskUpdate = statusOnly ? statusUpdate.parse(req.body) : taskUpdate.parse(req.body);
    let assignment: AssignmentInput = {};
    if (data.assigneeId) {
      const task = await store.findById(id);
      if (!task) throw new HttpError(404, "TASK_NOT_FOUND", "Task not found");
      await business("task_verify_event", () => upstream.verifyEvent(task.eventId, requestId));
      assignment = await resolveAssignment(data, task.eventId, requestId);
    } else if (data.assigneeId === null) {
      assignment = { assignedTo: null };
    } else if ("assignedTo" in data) {
      assignment = { assigneeId: null };
    }
    const updated = await business("task_update", () => store.update(id, { ...data, ...assignment }));
    if (!updated) throw new HttpError(404, "TASK_NOT_FOUND", "Task not found");
    const notificationDelivered = await deliverTaskNotifications(upstream, updated.after, requestId, updated.before, metrics);
    res.json({ success: true, data: { task: updated.after, notificationDelivered }, requestId });
  };

  app.put("/tasks/:id", updateTask(false));
  app.patch("/tasks/:id/status", updateTask(true));

  app.delete("/tasks/:id", async (req, res) => {
    if (!await business("task_delete", () => store.remove(taskId.parse(req.params.id)))) {
      throw new HttpError(404, "TASK_NOT_FOUND", "Task not found");
    }
    res.status(204).end();
  });

  app.use((_req, _res) => {
    throw new HttpError(404, "ROUTE_NOT_FOUND", "Route not found");
  });

  const handleError: ErrorRequestHandler = (error, _req, res, next) => {
    if (res.headersSent) return next(error);
    let failure = new HttpError(500, "INTERNAL_ERROR", "Unexpected server error");
    let details: Array<{ path: string; message: string }> | undefined;
    if (error instanceof HttpError) {
      failure = error;
    } else if (error instanceof ZodError) {
      failure = new HttpError(400, "VALIDATION_ERROR", "Request validation failed");
      details = error.issues.map(({ path, message }) => ({ path: path.join("."), message }));
    } else if (error?.type === "entity.parse.failed") {
      failure = new HttpError(400, "INVALID_JSON", "Malformed JSON body");
    } else if (error?.type === "entity.too.large") {
      failure = new HttpError(413, "PAYLOAD_TOO_LARGE", "Request body exceeds 32 KB");
    }
    res.locals.errorMessage = failure.message;
    res.locals.errorCode = failure.code;
    res.status(failure.status).json({
      success: false,
      error: { code: failure.code, message: failure.message, details },
      requestId: res.locals.requestId,
    });
  };
  app.use(handleError);
  return app;
}
