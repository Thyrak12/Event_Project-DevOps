import cors from "cors";
import express, { type ErrorRequestHandler } from "express";
import helmet from "helmet";
import { ZodError } from "zod";
import { timingSafeEqual } from "node:crypto";
import {
  createMetrics,
  metricsHandler,
  metricsMiddleware,
  requestLoggingMiddleware,
  recordBusinessOperation,
  type ServiceMetrics,
} from "@eventops/observability";
import { notificationId, notificationInput, notificationFilters, type NotificationStore } from "./notifications.js";

class HttpError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

export function createApp(
  store: NotificationStore,
  allowedOrigin: string,
  internalToken: string,
  metrics: ServiceMetrics = createMetrics("notification-service"),
) {
  const app = express();
  app.disable("x-powered-by");
  app.use(metricsMiddleware(metrics));
  app.use(requestLoggingMiddleware("notification-service"));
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

  app.get("/metrics", metricsHandler(metrics));

  app.get("/live", (_req, res) => {
    res.json({ success: true, data: { status: "alive" }, requestId: res.locals.requestId });
  });

  app.get("/health", async (_req, res) => {
    try {
      await store.checkHealth();
    } catch {
      throw new HttpError(503, "DATABASE_UNAVAILABLE", "Notification database is unavailable");
    }
    res.json({ success: true, data: { status: "healthy" }, requestId: res.locals.requestId });
  });

  app.post("/notifications/internal", async (req, res) => {
    const supplied = Buffer.from(req.get("X-Internal-Token") ?? "");
    const expected = Buffer.from(internalToken);
    if (!expected.length || supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      throw new HttpError(401, "UNAUTHORIZED", "Internal service credentials required");
    }
    const notification = await business("notification_create", () => store.create(notificationInput.parse(req.body)));
    res.location(`/notifications/${notification.id}`).status(201).json({
      success: true, data: notification, requestId: res.locals.requestId,
    });
  });

  app.get("/notifications", async (req, res) => {
    const filters = notificationFilters.parse(req.query);
    const data = await business("notification_list", () => store.list(filters));
    res.json({ success: true, data, meta: { count: data.length }, requestId: res.locals.requestId });
  });

  app.get("/notifications/:id", async (req, res) => {
    const data = await business("notification_get", () => store.findById(notificationId.parse(req.params.id)));
    if (!data) throw new HttpError(404, "NOTIFICATION_NOT_FOUND", "Notification not found");
    res.json({ success: true, data, requestId: res.locals.requestId });
  });

  app.patch("/notifications/:id/read", async (req, res) => {
    const data = await business("notification_mark_read", () => store.markRead(notificationId.parse(req.params.id)));
    if (!data) throw new HttpError(404, "NOTIFICATION_NOT_FOUND", "Notification not found");
    res.json({ success: true, data, requestId: res.locals.requestId });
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
