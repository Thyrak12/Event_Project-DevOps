const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { serve, verifyContract } = require("./contract.cjs");

test("creates, lists, retrieves, and marks notifications read", async (t) => {
  const records = new Map();
  const request = await serve(t, {
    async checkHealth() {},
    async create(data) {
      const record = { id: randomUUID(), isRead: false, createdAt: new Date(), ...data };
      records.set(record.id, record);
      return record;
    },
    async list(filters) {
      return [...records.values()].filter((record) =>
        Object.entries(filters).every(([key, value]) => record[key] === value));
    },
    async findById(id) { return records.get(id) ?? null; },
    async markRead(id) {
      const record = records.get(id);
      if (record) record.isRead = true;
      return record ?? null;
    },
  });
  await verifyContract(request);
});

test("reports an unavailable database", async (t) => {
  const request = await serve(t, { async checkHealth() { throw new Error("database offline"); } });
  const response = await request("/health");
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error.code, "DATABASE_UNAVAILABLE");
});
