import { randomUUID } from "node:crypto";
import cors from "cors";
import express, { type ErrorRequestHandler } from "express";
import helmet from "helmet";
import { ZodError } from "zod";
import { eventId, eventInput, eventUpdate, EventDateOrderError, type EventStore } from "./events.js";

class HttpError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

export function createApp(store: EventStore, allowedOrigin: string) {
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
        service: "event-service",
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
      throw new HttpError(503, "DATABASE_UNAVAILABLE", "Event database is unavailable");
    }
    res.json({ success: true, data: { status: "healthy" }, requestId: res.locals.requestId });
  });

  app.post("/events", async (req, res) => {
    const event = await store.create(eventInput.parse(req.body));
    res.location(`/events/${event.id}`).status(201).json({
      success: true, data: event, requestId: res.locals.requestId,
    });
  });

  app.get("/events", async (_req, res) => {
    const data = await store.list();
    res.json({ success: true, data, meta: { count: data.length }, requestId: res.locals.requestId });
  });

  app.get("/events/:id", async (req, res) => {
    const event = await store.findById(eventId.parse(req.params.id));
    if (!event) throw new HttpError(404, "EVENT_NOT_FOUND", "Event not found");
    res.json({ success: true, data: event, requestId: res.locals.requestId });
  });

  app.put("/events/:id", async (req, res) => {
    const data = await store.update(eventId.parse(req.params.id), eventUpdate.parse(req.body));
    if (!data) throw new HttpError(404, "EVENT_NOT_FOUND", "Event not found");
    res.json({ success: true, data, requestId: res.locals.requestId });
  });

  app.delete("/events/:id", async (req, res) => {
    if (!await store.remove(eventId.parse(req.params.id))) {
      throw new HttpError(404, "EVENT_NOT_FOUND", "Event not found");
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
    } else if (error instanceof EventDateOrderError) {
      failure = new HttpError(400, "VALIDATION_ERROR", "Request validation failed");
      details = [{ path: "endDate", message: "endDate must be later than startDate" }];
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
