import "dotenv/config";
import { createServer } from "node:http";
import type { Response } from "express";
import { z } from "zod";
import {
  actorId, configuredUrl, createService, finishService, internalToken,
  ok, publicKey, relay, requestId, requireAuth, requireInternal, required, serve, uuid,
} from "@eventops/platform";
import { PrismaClient } from "@prisma/client";
import { eventInput, eventUpdate } from "./events.js";
import { publishBatch } from "./event-repository.js";
import { eventsService } from "./event-service.js";

const roleInput = z.enum(["MANAGER", "MEMBER"]);
const invitation = z.object({ userId: uuid, role: roleInput.default("MEMBER") }).strict();
const roleChange = z.object({ role: roleInput }).strict();

export function eventApp(db: PrismaClient, key: Buffer, secret: string, authUrl: URL) {
  const app = createService("event-service", () => db.$queryRaw`SELECT 1`);
  const events = eventsService(db, authUrl, secret);
  const internal = requireInternal(secret);
  const actor = (res: Response) => ({ id: actorId(res), requestId: requestId(res) });

  app.get("/internal/events/:eventId/:userId", internal, async (req, res) => {
    ok(res, await events.membership(uuid.parse(req.params.eventId), uuid.parse(req.params.userId)));
  });
  app.get("/internal/users/:userId/events", internal, async (req, res) => {
    ok(res, await events.scope(uuid.parse(req.params.userId)));
  });
  app.use("/events", requireAuth(key));
  app.get("/events", async (_req, res) => {
    ok(res, await events.list(actorId(res)));
  });
  app.post("/events", async (req, res) => {
    ok(res, await events.create(eventInput.parse(req.body), actor(res)), 201);
  });
  app.get("/events/:id", async (req, res) => {
    ok(res, await events.get(uuid.parse(req.params.id), actorId(res)));
  });
  app.put("/events/:id", async (req, res) => {
    ok(res, await events.update(uuid.parse(req.params.id), eventUpdate.parse(req.body), actor(res)));
  });
  app.delete("/events/:id", async (req, res) => {
    await events.remove(uuid.parse(req.params.id), actor(res));
    res.status(204).end();
  });
  app.get("/events/:id/members", async (req, res) => {
    ok(res, await events.listMembers(uuid.parse(req.params.id), actor(res)));
  });
  app.post("/events/:id/members", async (req, res) => {
    const { userId, role } = invitation.parse(req.body);
    const { member, status } = await events.invite(uuid.parse(req.params.id), userId, role, actor(res));
    ok(res, member, status);
  });
  app.patch("/events/:id/members/:userId", async (req, res) => {
    const { role } = roleChange.parse(req.body);
    ok(res, await events.changeRole(uuid.parse(req.params.id), uuid.parse(req.params.userId), role, actor(res)));
  });
  app.delete("/events/:id/members/:userId", async (req, res) => {
    await events.removeMember(uuid.parse(req.params.id), uuid.parse(req.params.userId), actor(res));
    res.status(204).end();
  });
  app.get("/events/:id/timeline", async (req, res) => {
    ok(res, await events.timeline(uuid.parse(req.params.id), actor(res)));
  });
  finishService(app);
  return app;
}

if (require.main === module) {
  required("DATABASE_URL");
  const db = new PrismaClient();
  const app = eventApp(db, publicKey(), internalToken(), configuredUrl("AUTH_SERVICE_URL"));
  const stop = relay("event-service", (send) => publishBatch(db, send));
  serve("event-service", createServer(app), 3001, async () => { await stop(); await db.$disconnect(); });
}
