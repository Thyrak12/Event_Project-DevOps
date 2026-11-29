import "dotenv/config";
import { PrismaClient } from "../generated/client/index.js";
import { createApp } from "./app.js";
import { prismaNotificationStore } from "./notifications.js";

const port = Number(process.env.PORT ?? "3003");
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("PORT must be an integer between 1 and 65535");
}
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");

const token = process.env.NOTIFICATION_INTERNAL_TOKEN;
if (!token) throw new Error("NOTIFICATION_INTERNAL_TOKEN is required");

const db = new PrismaClient();
const app = createApp(prismaNotificationStore(db), process.env.CORS_ORIGIN ?? "http://localhost:8080", token);
const server = app.listen(port, () => {
  console.log(JSON.stringify({
    timestamp: new Date().toISOString(), level: "info", service: "notification-service", port,
  }));
});

function shutdown() {
  server.close(async () => {
    await db.$disconnect();
  });
}
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
