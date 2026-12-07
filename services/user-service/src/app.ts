import cors from "cors";
import express, { type ErrorRequestHandler } from "express";
import helmet from "helmet";
import { z, ZodError } from "zod";
import { createMetrics, metricsHandler, metricsMiddleware, requestLoggingMiddleware } from "@eventops/observability";
import { Prisma, type PrismaClient } from "../generated/client/index.js";

const userInput = z.object({
  name: z.string().trim().min(1).max(200),
  email: z.string().trim().email().max(320).toLowerCase(),
}).strict();
const memberIds = z.object({ eventId: z.string().uuid(), userId: z.string().uuid() });
const eventResponse = z.object({ success: z.literal(true), data: z.object({ id: z.string().uuid() }) });

class HttpError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

export function createApp(db: PrismaClient, eventUrl: URL, allowedOrigin: string) {
  const app = express();
  const metrics = createMetrics("user-service");
  app.disable("x-powered-by");
  app.use(metricsMiddleware(metrics), requestLoggingMiddleware("user-service"));
  app.use(helmet(), cors({ origin: allowedOrigin }), express.json({ limit: "32kb" }));

  app.get("/metrics", metricsHandler(metrics));
  app.get("/live", (_req, res) => {
    res.json({ success: true, data: { status: "alive" }, requestId: res.locals.requestId });
  });
  app.get("/health", async (_req, res) => {
    try {
      await db.$queryRaw`SELECT 1`;
    } catch {
      throw new HttpError(503, "DATABASE_UNAVAILABLE", "User database is unavailable");
    }
    res.json({ success: true, data: { status: "healthy" }, requestId: res.locals.requestId });
  });

  app.get("/users", async (_req, res) => {
    const data = await db.user.findMany({ orderBy: [{ name: "asc" }, { id: "asc" }] });
    res.json({ success: true, data, requestId: res.locals.requestId });
  });

  app.post("/users", async (req, res) => {
    const input = userInput.parse(req.body);
    try {
      const data = await db.user.create({ data: input });
      res.status(201).json({ success: true, data, requestId: res.locals.requestId });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new HttpError(409, "EMAIL_EXISTS", "A user with this email already exists");
      }
      throw error;
    }
  });

  app.get("/event-members", async (_req, res) => {
    const data = await db.eventMember.findMany({ orderBy: [{ eventId: "asc" }, { userId: "asc" }] });
    res.json({ success: true, data, requestId: res.locals.requestId });
  });

  app.get("/event-members/:eventId/:userId", async (req, res) => {
    const ids = memberIds.parse(req.params);
    const data = await db.eventMember.findUnique({ where: { eventId_userId: ids }, include: { user: true } });
    if (!data) throw new HttpError(404, "MEMBER_NOT_FOUND", "This user is not a member of the event");
    res.json({ success: true, data, requestId: res.locals.requestId });
  });

  app.put("/event-members/:eventId/:userId", async (req, res) => {
    const ids = memberIds.parse(req.params);
    await verifyEvent(eventUrl, ids.eventId, res.locals.requestId);
    try {
      // Skip duplicates in PostgreSQL so concurrent adds remain idempotent.
      await db.eventMember.createMany({ data: [ids], skipDuplicates: true });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2003") {
        throw new HttpError(404, "USER_NOT_FOUND", "User not found");
      }
      throw error;
    }
    res.json({ success: true, data: ids, requestId: res.locals.requestId });
  });

  app.delete("/event-members/:eventId/:userId", async (req, res) => {
    const ids = memberIds.parse(req.params);
    await db.eventMember.deleteMany({ where: ids });
    res.status(204).end();
  });

  app.use((_req, _res) => {
    throw new HttpError(404, "ROUTE_NOT_FOUND", "Route not found");
  });

  const handleError: ErrorRequestHandler = (error, _req, res, next) => {
    if (res.headersSent) return next(error);
    let failure = new HttpError(500, "INTERNAL_ERROR", "Unexpected server error");
    if (error instanceof HttpError) failure = error;
    else if (error instanceof ZodError) failure = new HttpError(400, "VALIDATION_ERROR", error.issues[0]?.message ?? "Request validation failed");
    else if (error?.type === "entity.parse.failed") failure = new HttpError(400, "INVALID_JSON", "Malformed JSON body");
    else if (error?.type === "entity.too.large") failure = new HttpError(413, "PAYLOAD_TOO_LARGE", "Request body exceeds 32 KB");
    res.locals.errorCode = failure.code;
    res.locals.errorMessage = failure.message;
    res.status(failure.status).json({
      success: false,
      error: { code: failure.code, message: failure.message },
      requestId: res.locals.requestId,
    });
  };
  app.use(handleError);
  return app;
}

async function verifyEvent(baseUrl: URL, eventId: string, requestId: string) {
  const response = await fetch(new URL(`/events/${eventId}`, baseUrl), {
    headers: { "X-Request-ID": requestId },
    signal: AbortSignal.timeout(3000),
    redirect: "error",
  }).catch(() => {
    throw new HttpError(503, "EVENT_SERVICE_UNAVAILABLE", "Event Service could not be reached");
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    if (response.status === 404) throw new HttpError(404, "EVENT_NOT_FOUND", "Event not found");
    throw new HttpError(503, "EVENT_SERVICE_UNAVAILABLE", "Event Service is unavailable");
  }
  const result = eventResponse.safeParse(await response.json().catch(() => null));
  if (!result.success || result.data.data.id.toLowerCase() !== eventId.toLowerCase()) {
    throw new HttpError(502, "INVALID_EVENT_RESPONSE", "Event Service returned an invalid response");
  }
}
