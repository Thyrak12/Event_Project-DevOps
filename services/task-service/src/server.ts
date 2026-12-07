import "dotenv/config";
import { createServer } from "node:http";
import type { Request, Response } from "express";
import { z } from "zod";
import {
  actorId, configuredUrl, createService, finishService, internalToken,
  ok, publicKey, relay, requestId, requireAuth, required, serve, uuid,
} from "@eventops/platform";
import { PrismaClient, TaskPriority, TaskStatus } from "../generated/client/index.js";
import { publishBatch } from "./task-repository.js";
import { tasksService } from "./workspace-tasks.js";

const date = z.string().datetime({ offset: true }).transform((value) => new Date(value));
const fields = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(4000).nullable().optional(),
  assigneeId: uuid.nullable().optional(),
  priority: z.nativeEnum(TaskPriority).optional(),
  status: z.nativeEnum(TaskStatus).optional(),
  dueDate: date.nullable().optional(),
}).strict();
const createInput = fields.extend({ eventId: uuid });
const updateInput = fields.partial().refine((data) => Object.keys(data).length > 0, "Enter at least one change");
const statusInput = z.object({ status: z.nativeEnum(TaskStatus) }).strict();
const filters = z.object({
  eventId: uuid.optional(), assigneeId: z.union([uuid, z.literal("me")]).optional(),
  status: z.nativeEnum(TaskStatus).optional(), priority: z.nativeEnum(TaskPriority).optional(),
  dueBefore: date.optional(),
}).strict();

export function taskApp(db: PrismaClient, key: Buffer, tasks: ReturnType<typeof tasksService>) {
  const app = createService("task-service", () => db.$queryRaw`SELECT 1`);
  const actor = (res: Response) => ({ id: actorId(res), requestId: requestId(res) });
  app.use("/tasks", requireAuth(key));

  app.get("/tasks", async (req, res) => {
    ok(res, await tasks.list(filters.parse(req.query), actor(res)));
  });
  app.get("/tasks/event/:id", async (req, res) => {
    ok(res, await tasks.list({ eventId: uuid.parse(req.params.id) }, actor(res)));
  });
  app.get("/tasks/:id", async (req, res) => {
    ok(res, await tasks.get(uuid.parse(req.params.id), actor(res)));
  });
  app.post("/tasks", async (req, res) => {
    ok(res, { task: await tasks.create(createInput.parse(req.body), actor(res)) }, 201);
  });
  const change = (statusOnly: boolean) => async (req: Request, res: Response) => {
    const data = statusOnly ? statusInput.parse(req.body) : updateInput.parse(req.body);
    ok(res, { task: await tasks.change(uuid.parse(req.params.id), data, statusOnly, actor(res)) });
  };
  app.put("/tasks/:id", change(false));
  app.patch("/tasks/:id/status", change(true));
  app.delete("/tasks/:id", async (req, res) => {
    await tasks.remove(uuid.parse(req.params.id), actor(res));
    res.status(204).end();
  });
  finishService(app);
  return app;
}

if (require.main === module) {
  required("DATABASE_URL");
  const db = new PrismaClient();
  const tasks = tasksService(db, configuredUrl("EVENT_SERVICE_URL"), internalToken());
  const app = taskApp(db, publicKey(), tasks);
  const stopRelay = relay("task-service", (send) => publishBatch(db, send));
  const stopReminders = tasks.startReminders();
  serve("task-service", createServer(app), 3002, async () => {
    await Promise.all([stopRelay(), stopReminders()]);
    await db.$disconnect();
  });
}
