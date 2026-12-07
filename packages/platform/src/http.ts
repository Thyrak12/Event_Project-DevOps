import { createPrivateKey, createPublicKey, randomUUID, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import express, { type ErrorRequestHandler, type Request, type RequestHandler, type Response } from "express";
import cors from "cors";
import { parse as parseCookie } from "cookie";
import helmet from "helmet";
import jwt, { type JwtPayload } from "jsonwebtoken";
import { z, ZodError } from "zod";
import { createMetrics, logJson, metricsHandler, metricsMiddleware, requestLoggingMiddleware } from "@eventops/observability";

export const uuid = z.string().uuid().transform((value) => value.toLowerCase());
export const issuer = "eventops-auth";
export const accessLifetime = 900;
export const refreshLifetime = 30 * 24 * 60 * 60;

export class HttpError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}

export function required(key: string): string {
  const value = process.env[key];
  if (!value) throw new Error(`${key} is required`);
  return value;
}

export function configuredUrl(key: string, protocols = ["http:", "https:"]): URL {
  const value = new URL(required(key));
  if (!protocols.includes(value.protocol)) throw new Error(`${key} has an unsupported protocol`);
  return value;
}

export function publicKey(): Buffer {
  const pem = readFileSync(required("JWT_PUBLIC_KEY_FILE"));
  const key = createPublicKey(pem);
  if (key.asymmetricKeyType !== "rsa" || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048) {
    throw new Error("JWT_PUBLIC_KEY_FILE must contain an RSA key of at least 2048 bits");
  }
  return pem;
}

export function privateKey(): Buffer {
  const pem = readFileSync(required("JWT_PRIVATE_KEY_FILE"));
  const key = createPrivateKey(pem);
  if (key.asymmetricKeyType !== "rsa" || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048) {
    throw new Error("JWT_PRIVATE_KEY_FILE must contain an RSA key of at least 2048 bits");
  }
  const signingPublicKey = createPublicKey(key).export({ type: "spki", format: "der" });
  const configuredPublicKey = createPublicKey(publicKey()).export({ type: "spki", format: "der" });
  if (!signingPublicKey.equals(configuredPublicKey)) throw new Error("JWT signing and verification keys do not match");
  return pem;
}

export function internalToken(): string {
  const token = required("EVENTOPS_INTERNAL_TOKEN");
  if (Buffer.byteLength(token) < 32) throw new Error("EVENTOPS_INTERNAL_TOKEN must be at least 32 bytes");
  return token;
}

export function verifyToken(token: string, key: Buffer, purpose: "access" | "refresh"): JwtPayload & { sub: string; exp: number } {
  try {
    const claims = jwt.verify(token, key, {
      algorithms: ["RS256"], issuer, audience: `eventops-${purpose}`,
    });
    if (typeof claims === "string" || claims.purpose !== purpose || !uuid.safeParse(claims.sub).success || typeof claims.exp !== "number") {
      throw new Error("Invalid token claims");
    }
    return claims as JwtPayload & { sub: string; exp: number };
  } catch {
    throw new HttpError(401, "UNAUTHENTICATED", "Sign in to continue");
  }
}

export function signToken(key: Buffer, subject: string, purpose: "access" | "refresh", tokenId?: string): string {
  return jwt.sign({ purpose }, key, {
    algorithm: "RS256", issuer, subject, audience: `eventops-${purpose}`,
    expiresIn: purpose === "access" ? accessLifetime : refreshLifetime,
    ...(tokenId && { jwtid: tokenId }),
  });
}

export function requireAuth(key: Buffer): RequestHandler {
  return (req, res, next) => {
    const match = /^Bearer ([\w.-]+)$/i.exec(req.get("Authorization") ?? "");
    res.locals.userId = verifyToken(match?.[1] ?? "", key, "access").sub;
    next();
  };
}

export function requireInternal(secret: string): RequestHandler {
  const expected = Buffer.from(secret);
  return (req, _res, next) => {
    const supplied = Buffer.from(req.get("X-Internal-Token") ?? "");
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      throw new HttpError(401, "INTERNAL_AUTH_REQUIRED", "Service credentials are required");
    }
    next();
  };
}

export function requestId(res: Response): string { return res.locals.requestId; }
export function actorId(res: Response): string { return res.locals.userId; }
export function cookie(req: Request, name: string): string | undefined {
  return parseCookie(req.get("Cookie") ?? "")[name];
}
export function ok(res: Response, data: unknown, status = 200): void {
  res.status(status).json({ success: true, data, requestId: requestId(res) });
}

export function rateLimit(limit: number, windowMs: number): RequestHandler {
  const counters = new Map<string, { count: number; resetAt: number }>();
  let sweepAt = 0;
  return (req, res, next) => {
    const now = Date.now();
    if (now >= sweepAt) {
      for (const [key, value] of counters) if (value.resetAt <= now) counters.delete(key);
      sweepAt = now + windowMs;
    }
    const key = req.ip ?? req.socket.remoteAddress ?? "unknown";
    let entry = counters.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      counters.set(key, entry);
    }
    if (++entry.count > limit) {
      res.setHeader("Retry-After", Math.ceil((entry.resetAt - now) / 1000));
      throw new HttpError(429, "RATE_LIMIT", "Too many requests. Try again shortly.");
    }
    next();
  };
}

export function createService(name: string, ready: () => Promise<unknown>) {
  const app = express();
  const metrics = createMetrics(name);
  // The Docker service port is private and the single gateway supplies the client address.
  if (process.env.TRUST_GATEWAY === "1") app.set("trust proxy", 1);
  app.disable("x-powered-by");
  app.use(metricsMiddleware(metrics), requestLoggingMiddleware(name), helmet(), cors({
    origin: process.env.CORS_ORIGIN ?? "http://127.0.0.1:8080", credentials: true,
  }), express.json({ limit: "32kb" }));
  app.get("/live", (_req, res) => ok(res, { status: "alive" }));
  app.get("/health", async (_req, res) => {
    try { await ready(); }
    catch { throw new HttpError(503, "DATABASE_UNAVAILABLE", "Service database is unavailable"); }
    ok(res, { status: "healthy" });
  });
  app.get("/metrics", metricsHandler(metrics));
  app.use(rateLimit(300, 60_000));
  return app;
}

export function finishService(app: ReturnType<typeof express>) {
  app.use(() => { throw new HttpError(404, "ROUTE_NOT_FOUND", "Route not found"); });
  const handleError: ErrorRequestHandler = (error, _req, res, next) => {
    if (res.headersSent) return next(error);
    const failure = error instanceof HttpError ? error
      : error instanceof ZodError ? new HttpError(400, "VALIDATION_ERROR", error.issues.map((issue) => issue.message).join("; "))
      : error?.type === "entity.parse.failed" ? new HttpError(400, "INVALID_JSON", "Invalid request JSON")
      : error?.type === "entity.too.large" ? new HttpError(413, "PAYLOAD_TOO_LARGE", "Request exceeds 32 KB")
      : new HttpError(500, "INTERNAL_ERROR", "Unexpected server error");
    res.locals.errorCode = failure.code;
    res.locals.errorMessage = failure.message;
    res.status(failure.status).json({ success: false, error: { code: failure.code, message: failure.message }, requestId: requestId(res) });
  };
  app.use(handleError);
}

export async function internalGet<T>(base: URL, path: string, secret: string, correlation: string, schema: z.ZodType<T>): Promise<T> {
  let response: globalThis.Response;
  let payload: unknown;
  try {
    response = await fetch(new URL(path, base), {
      redirect: "error", signal: AbortSignal.timeout(2500),
      headers: { "X-Internal-Token": secret, "X-Request-ID": correlation },
    });
    payload = await response.json();
  } catch {
    throw new HttpError(503, "UPSTREAM_UNAVAILABLE", "A required service is unavailable");
  }
  if (response.status === 404) throw new HttpError(404, "RESOURCE_NOT_FOUND", "The requested resource does not exist");
  const result = z.object({ success: z.literal(true), data: z.unknown() }).safeParse(payload);
  if (!response.ok || !result.success) throw new HttpError(502, "UPSTREAM_RESPONSE", "Could not verify the requested resource");
  const data = schema.safeParse(result.data.data);
  if (!data.success) throw new HttpError(502, "UPSTREAM_RESPONSE", "Could not verify the requested resource");
  return data.data;
}

export function serve(name: string, server: Server, defaultPort: number, cleanup: () => Promise<unknown>) {
  const port = Number(process.env.PORT ?? defaultPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("PORT is invalid");
  server.listen(port, () => logJson({ level: "info", service: name, port, event: "service_started", requestId: randomUUID() }));
  function shutdown() {
    const deadline = setTimeout(() => process.exit(1), 12_000);
    deadline.unref();
    server.close();
    void cleanup().then(() => clearTimeout(deadline)).catch(() => process.exit(1));
  }
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

export function assertSameOrigin(req: Request) {
  const origin = req.get("Origin");
  if (origin) {
    const expected = new URL(process.env.CORS_ORIGIN ?? "http://127.0.0.1:8080");
    let originHost;
    try { originHost = new URL(origin).host; } catch { originHost = null; }
    if (origin !== expected.origin && (!originHost || originHost !== req.get("Host"))) {
      throw new HttpError(403, "INVALID_ORIGIN", "Request origin is not allowed");
    }
  }
}
