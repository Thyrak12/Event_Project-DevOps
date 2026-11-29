const assert = require("node:assert/strict");
const test = require("node:test");
const { randomUUID } = require("node:crypto");
const { PrismaClient: TaskClient } = require("../generated/client/index.js");
const { PrismaClient: EventClient } = require("@prisma/client");
const { PrismaClient: NotificationClient } = require("../../notification-service/generated/client/index.js");
const eventApp = require("../../event-service/dist/app.js").createApp;
const notificationApp = require("../../notification-service/dist/app.js").createApp;
const { prismaEventStore } = require("../../event-service/dist/events.js");
const { prismaNotificationStore } = require("../../notification-service/dist/notifications.js");
const { createApp } = require("../dist/app.js");
const { prismaTaskStore } = require("../dist/tasks.js");
const { dependencies } = require("../dist/upstream.js");
const { listen, request } = require("./helpers.cjs");

test("validates events and delivers notifications over HTTP with three PostgreSQL databases", async (t) => {
  const keys = ["EVENT_DATABASE_URL", "DATABASE_URL", "NOTIFICATION_DATABASE_URL"];
  for (const key of keys) assert.ok(process.env[key], `Set ${key} to a migrated test database`);
  const eventDb = new EventClient({ datasourceUrl: process.env.EVENT_DATABASE_URL });
  const taskDb = new TaskClient({ datasourceUrl: process.env.DATABASE_URL });
  const notificationDb = new NotificationClient({ datasourceUrl: process.env.NOTIFICATION_DATABASE_URL });
  const token = randomUUID();
  const recipient = `${randomUUID()}@example.test`;
  let eventId;
  t.after(async () => {
    try {
      if (eventId) {
        await taskDb.task.deleteMany({ where: { eventId } });
        await eventDb.event.deleteMany({ where: { id: eventId } });
      }
      await notificationDb.notification.deleteMany({ where: { recipient } });
    } finally {
      await Promise.all([eventDb.$disconnect(), taskDb.$disconnect(), notificationDb.$disconnect()]);
    }
  });

  const { url: eventUrl } = await listen(t, eventApp(prismaEventStore(eventDb), ""));
  // Changing the accepted token simulates notification rejection while keeping its stored records queryable.
  const { url: notificationUrl } = await listen(t, notificationApp(prismaNotificationStore(notificationDb), "", token));
  const store = prismaTaskStore(taskDb);
  const config = { eventUrl, notificationUrl, internalToken: token, timeoutMs: 1500 };
  const { url } = await listen(t, createApp(store, "", dependencies(config)));
  const { url: degradedUrl } = await listen(t, createApp(store, "", dependencies({
    ...config, internalToken: "invalid-token",
  })));

  for (const base of [eventUrl, notificationUrl, url]) assert.equal((await request(base, "/health")).status, 200);
  const event = await request(eventUrl, "/events", "POST", {
    name: "Task integration event", startDate: "2026-12-01T08:00:00Z", endDate: "2026-12-01T10:00:00Z",
  });
  assert.equal(event.status, 201);
  eventId = (await event.json()).data.id;
  const missingId = randomUUID();
  const missing = await request(url, "/tasks", "POST", { eventId: missingId, title: "Invalid" });
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).error.code, "EVENT_NOT_FOUND");
  assert.equal(await taskDb.task.count({ where: { eventId: missingId } }), 0);

  const created = await request(url, "/tasks", "POST", { eventId, title: "Prepare booth", assignedTo: recipient });
  assert.equal(created.status, 201);
  const { task, notificationDelivered } = (await created.json()).data;
  assert.equal(task.status, "TODO");
  assert.equal(task.priority, "MEDIUM");
  assert.equal(notificationDelivered, true);
  const path = `/tasks/${task.id}`;
  assert.equal((await request(url, path)).status, 200);
  assert.equal((await request(url, "/tasks")).status, 200);
  assert.equal((await (await request(url, `/tasks/event/${eventId}`)).json()).meta.count, 1);
  const edit = await request(url, path, "PUT", { title: "Prepare registration booth" });
  assert.equal((await edit.json()).data.notificationDelivered, null);
  const status = await request(url, path + "/status", "PATCH", { status: "IN_PROGRESS" });
  assert.equal(status.status, 200);
  assert.equal((await status.json()).data.notificationDelivered, true);
  const repeat = await request(url, path + "/status", "PATCH", { status: "IN_PROGRESS" });
  assert.equal((await repeat.json()).data.notificationDelivered, null);
  const notifications = await request(notificationUrl, `/notifications?recipient=${encodeURIComponent(recipient)}`);
  const records = (await notifications.json()).data;
  assert.deepEqual(records.map((record) => record.type).sort(), ["TASK_ASSIGNED", "TASK_STATUS_CHANGED"]);
  assert.ok(records.every((record) => record.relatedTaskId === task.id));

  const degraded = await request(degradedUrl, "/tasks", "POST", { eventId, title: "Saved anyway", assignedTo: recipient });
  assert.equal(degraded.status, 201);
  const failed = (await degraded.json()).data;
  assert.equal(failed.notificationDelivered, false);
  assert.ok(await taskDb.task.findUnique({ where: { id: failed.task.id } }));
  assert.equal((await request(eventUrl, `/events/${eventId}`, "DELETE")).status, 204);
  assert.equal((await request(url, path)).status, 200);
  const afterDeletion = await request(url, "/tasks", "POST", { eventId, title: "Event was deleted" });
  assert.equal(afterDeletion.status, 404);
  assert.equal((await afterDeletion.json()).error.code, "EVENT_NOT_FOUND");
  const history = await request(notificationUrl, `/notifications?recipient=${encodeURIComponent(recipient)}`);
  assert.equal((await history.json()).meta.count, 2);
  assert.equal((await request(url, path, "DELETE")).status, 204);
  assert.equal((await request(url, path)).status, 404);
});
