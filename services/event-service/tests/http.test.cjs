const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { payload, serve, postEvent, verifyCreateAndRetrieve } = require("./test-helpers.cjs");

test("creates an event, retrieves it, and reports database readiness", async (t) => {
  const events = new Map();
  const request = await serve(t, {
    async checkHealth() {},
    async create(data) {
      const event = {
        id: randomUUID(), status: "PLANNING", createdAt: new Date(), updatedAt: new Date(), ...data,
      };
      events.set(event.id, event);
      return event;
    },
    async findById(id) { return events.get(id) ?? null; },
  });
  const live = await request("/live");
  assert.equal(live.status, 200);
  assert.equal((await live.json()).data.status, "alive");
  assert.equal((await request("/health")).status, 200);
  const metrics = await request("/metrics");
  assert.equal(metrics.status, 200);
  assert.match(await metrics.text(), /eventops_http_requests_total/);
  await verifyCreateAndRetrieve(request);
  assert.equal((await request(`/events/${randomUUID()}`)).status, 404);
});

test("rejects invalid dates, event IDs, and JSON", async (t) => {
  const request = await serve(t, {});
  const response = await postEvent(request, { ...payload, endDate: payload.startDate });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error.code, "VALIDATION_ERROR");
  assert.equal((await request("/events/not-a-uuid")).status, 400);
  assert.equal((await request("/events", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{",
  })).status, 400);
});

test("handles database errors without exposing their details", async (t) => {
  const unavailable = async () => { throw new Error("database connection details"); };
  const request = await serve(t, { checkHealth: unavailable, create: unavailable });
  assert.equal((await request("/health")).status, 503);
  const response = await postEvent(request);
  assert.equal(response.status, 500);
  assert.equal((await response.json()).error.message, "Unexpected server error");
});
