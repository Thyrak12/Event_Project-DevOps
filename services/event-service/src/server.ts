import "dotenv/config";
import { PrismaClient } from "@prisma/client";
import { createApp } from "./app.js";
import { prismaEventStore } from "./events.js";

const port = Number(process.env.PORT ?? "3001");
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("PORT must be an integer between 1 and 65535");
}
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");

const db = new PrismaClient();
const app = createApp(prismaEventStore(db), process.env.CORS_ORIGIN ?? "http://localhost:8080");
const server = app.listen(port, () => {
  console.log(JSON.stringify({
    timestamp: new Date().toISOString(), level: "info", service: "event-service", port,
  }));
});

function shutdown() {
  server.close(async () => {
    await db.$disconnect();
  });
}
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
