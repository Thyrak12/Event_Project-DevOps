import "dotenv/config";
import { createMetrics, logJson } from "@eventops/observability";
import { PrismaClient } from "../generated/client/index.js";
import { createApp } from "./app.js";
import { prismaTaskStore } from "./tasks.js";

import { dependencies } from "./upstream.js";

const port = Number(process.env.PORT ?? "3002");
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("PORT must be an integer between 1 and 65535");
}
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");

const token = process.env.NOTIFICATION_INTERNAL_TOKEN;
if (!token) throw new Error("NOTIFICATION_INTERNAL_TOKEN is required");

const eventUrl = serviceUrl("EVENT_SERVICE_URL");
const notificationUrl = serviceUrl("NOTIFICATION_SERVICE_URL");
const timeoutMs = Number(process.env.UPSTREAM_TIMEOUT_MS ?? "3000");
if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60000) {
  throw new Error("UPSTREAM_TIMEOUT_MS must be an integer from 1 to 60000");
}

function serviceUrl(key: string): string {
  const value = process.env[key];
  if (!value) throw new Error(`${key} is required`);
  const url = new URL(value);
  if (!["http:", "https:"].includes(url.protocol)) throw new Error(`${key} must be an HTTP URL`);
  return url.href;
}

const metrics = createMetrics("task-service");
const upstream = dependencies({ eventUrl, notificationUrl, internalToken: token, timeoutMs, metrics });
const db = new PrismaClient();
const app = createApp(
  prismaTaskStore(db),
  process.env.CORS_ORIGIN ?? "http://localhost:8080",
  upstream,
  metrics,
);
const server = app.listen(port, () => {
  logJson({ level: "info", service: "task-service", port, event: "service_started" });
});

function shutdown() {
  server.close(async () => {
    await db.$disconnect();
  });
}
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
