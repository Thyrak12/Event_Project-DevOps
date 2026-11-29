require("dotenv/config");
const test = require("node:test");
const assert = require("node:assert/strict");
const { PrismaClient } = require("@prisma/client");
const { prismaEventStore } = require("../dist/events.js");
const { serve, verifyCreateAndRetrieve } = require("./test-helpers.cjs");

test("reads and writes events through Prisma and PostgreSQL", async (t) => {
  const db = new PrismaClient();
  let id;
  t.after(async () => {
    try {
      if (id) await db.event.deleteMany({ where: { id } });
    } finally {
      await db.$disconnect();
    }
  });
  const request = await serve(t, prismaEventStore(db));
  assert.equal((await request("/health")).status, 200);
  id = await verifyCreateAndRetrieve(request);
  assert.equal(await db.event.count({ where: { id } }), 1);
  const path = `/events/${id}`;
  const list = await request("/events");
  assert.equal(list.status, 200);
  assert.ok((await list.json()).data.some((event) => event.id === id));

  const update = (body) => request(path, {
    method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  assert.equal((await update({})).status, 400);
  assert.equal((await update({ startDate: "2026-12-11T00:00:00Z" })).status, 400);
  const updated = await update({ name: "Updated Tech Fair", location: null });
  assert.equal(updated.status, 200);
  assert.equal((await updated.json()).data.name, "Updated Tech Fair");
  assert.equal((await request(path, { method: "DELETE" })).status, 204);
  assert.equal((await request(path)).status, 404);
  assert.equal((await update({ name: "Missing" })).status, 404);
  assert.equal((await request(path, { method: "DELETE" })).status, 404);
});
