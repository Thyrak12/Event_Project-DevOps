import "dotenv/config";
import { createServer } from "node:http";
import { Server as SocketServer } from "socket.io";
import { z } from "zod";
import {
  actorId, consumeNotifications, createService, finishService, HttpError, ok, publicKey,
  requireAuth, required, serve, uuid, verifyToken, type DomainEvent, type NotificationDelivery,
} from "@eventops/platform";
import { PrismaClient } from "../generated/client/index.js";
import { inboxRepository } from "./inbox-repository.js";
import { notification } from "./inbox-service.js";

export function notificationServer(db: PrismaClient, key: Buffer) {
  const app = createService("notification-service", () => db.$queryRaw`SELECT 1`);
  const repository = inboxRepository(db);
  const server = createServer(app);
  const io = new SocketServer(server, {
    serveClient: false, maxHttpBufferSize: 4096,
    cors: { origin: process.env.CORS_ORIGIN ?? "http://127.0.0.1:8080", credentials: true },
  });

  io.use((socket, next) => {
    try {
      const { sub, exp } = verifyToken(String(socket.handshake.auth.token ?? ""), key, "access");
      socket.data.userId = sub;
      socket.data.expiresAt = exp * 1000;
      next();
    } catch { next(new Error("UNAUTHENTICATED")); }
  });
  io.on("connection", (socket) => {
    void socket.join(`user:${socket.data.userId}`);
    const timer = setTimeout(() => socket.disconnect(true), Math.max(socket.data.expiresAt - Date.now(), 0));
    timer.unref();
    socket.once("disconnect", () => clearTimeout(timer));
  });
  const room = (userId: string) => io.to(`user:${userId}`);
  app.use("/notifications", requireAuth(key));
  app.get("/notifications", async (req, res) => {
    const query = z.object({
      isRead: z.enum(["true", "false"]).optional(), cursor: uuid.optional(),
    }).strict().parse(req.query);
    const recipientUserId = actorId(res);
    if (query.cursor && !await repository.find(query.cursor, recipientUserId)) {
      throw new HttpError(400, "INVALID_CURSOR", "Invalid notification cursor");
    }
    const data = await repository.list(recipientUserId, query.isRead === undefined ? undefined : query.isRead === "true", query.cursor);
    ok(res, data);
  });
  app.get("/notifications/unread-count", async (_req, res) => {
    ok(res, { count: await repository.unread(actorId(res)) });
  });
  app.patch("/notifications/read-all", async (_req, res) => {
    const userId = actorId(res);
    const count = await repository.readAll(userId);
    room(userId).emit("notifications:changed");
    ok(res, { count });
  });
  app.patch("/notifications/:id/read", async (req, res) => {
    const { isRead } = z.object({ isRead: z.boolean().default(true) }).strict().parse(req.body ?? {});
    const id = uuid.parse(req.params.id);
    const userId = actorId(res);
    const updated = await repository.setRead(id, userId, isRead);
    room(userId).emit("notifications:changed");
    ok(res, updated);
  });
  finishService(app);

  async function persist(event: DomainEvent) {
    const data = notification(event);
    if (!data) return null;
    const delivery = await repository.record(data);
    return event.type === "event.member.removed" ? { ...delivery, revokedEventId: event.eventId } : delivery;
  }
  return { server, io, persist, deliver: ({ id, recipientUserId, revokedEventId }: NotificationDelivery) =>
    room(recipientUserId).emit("notification:new", { id, revokedEventId }) };
}

if (require.main === module) {
  required("DATABASE_URL");
  const db = new PrismaClient();
  const { server, io, persist, deliver } = notificationServer(db, publicKey());
  const stop = consumeNotifications("notification-service", persist, deliver);
  serve("notification-service", server, 3003, async () => {
    await Promise.all([stop(), io.close()]);
    await db.$disconnect();
  });
}
