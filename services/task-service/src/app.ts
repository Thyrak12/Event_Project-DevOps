import { randomUUID } from "node:crypto";
import cors from "cors";
import express, { type ErrorRequestHandler } from "express";
import helmet from "helmet";
import { ZodError } from "zod";
import { HttpError } from "./http-error.js";
import { taskId, taskInput, taskUpdate, statusUpdate, type TaskStore } from "./tasks.js";
import { deliverTaskNotifications } from "./task-service.js";
import type { TaskDependencies } from "./upstream.js";

export function createApp(store: TaskStore, allowedOrigin: string, upstream: TaskDependencies) {
  const app = express();
  app.disable("x-powered-by");
  app.use((req, res, next) => {
    const incoming = req.get("X-Request-ID");
    const requestId = incoming && /^[A-Za-z0-9_-]{1,100}$/.test(incoming) ? incoming : randomUUID();
    const startedAt = performance.now();
    res.locals.requestId = requestId;
    res.set("X-Request-ID", requestId);
    res.on("finish", () => {
      console.log(JSON.stringify({
        timestamp: new Date().toISOString(),
        level: res.statusCode >= 500 ? "error" : res.statusCode >= 400 ? "warn" : "info",
        service: "task-service",
        requestId,
        method: req.method,
        path: req.path,
        status: res.statusCode,
        durationMs: Math.round((performance.now() - startedAt) * 100) / 100,
        error: res.locals.errorMessage,
      }));
    });
    next();
  });
  app.use(helmet(), cors({ origin: allowedOrigin }), express.json({ limit: "32kb" }));

  app.get("/health", async (_req, res) => {
    try {
      await store.checkHealth();
    } catch {
      throw new HttpError(503, "DATABASE_UNAVAILABLE", "Task database is unavailable");
    }
    res.json({ success: true, data: { status: "healthy" }, requestId: res.locals.requestId });
  });

  app.get("/tasks", async (_req, res) => {
    const data = await store.list();
    res.json({ success: true, data, meta: { count: data.length }, requestId: res.locals.requestId });
  });

  app.get("/tasks/event/:eventId", async (req, res) => {
    const data = await store.list(taskId.parse(req.params.eventId));
    res.json({ success: true, data, meta: { count: data.length }, requestId: res.locals.requestId });
  });

  app.get("/tasks/:id", async (req, res) => {
    const data = await store.findById(taskId.parse(req.params.id));
    if (!data) throw new HttpError(404, "TASK_NOT_FOUND", "Task not found");
    res.json({ success: true, data, requestId: res.locals.requestId });
  });

  app.post("/tasks", async (req, res) => {
    const input = taskInput.parse(req.body);
    const requestId: string = res.locals.requestId;
    await upstream.verifyEvent(input.eventId, requestId);
    const task = await store.create(input);
    const notificationDelivered = await deliverTaskNotifications(upstream, task, requestId);
    res.location(`/tasks/${task.id}`).status(201).json({
      success: true, data: { task, notificationDelivered }, requestId,
    });
  });

  const updateTask = (statusOnly: boolean): express.RequestHandler => async (req, res) => {
    const id = taskId.parse(req.params.id);
    const data = statusOnly ? statusUpdate.parse(req.body) : taskUpdate.parse(req.body);
    const updated = await store.update(id, data);
    if (!updated) throw new HttpError(404, "TASK_NOT_FOUND", "Task not found");
    const requestId: string = res.locals.requestId;
    const notificationDelivered = await deliverTaskNotifications(upstream, updated.after, requestId, updated.before);
    res.json({ success: true, data: { task: updated.after, notificationDelivered }, requestId });
  };

  app.put("/tasks/:id", updateTask(false));
  app.patch("/tasks/:id/status", updateTask(true));

  app.delete("/tasks/:id", async (req, res) => {
    if (!await store.remove(taskId.parse(req.params.id))) {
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
    res.status(failure.status).json({
      success: false,
      error: { code: failure.code, message: failure.message, details },
      requestId: res.locals.requestId,
    });
  };
  app.use(handleError);
  return app;
}
