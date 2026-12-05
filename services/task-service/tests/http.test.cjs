const assert = require("node:assert/strict");
const test = require("node:test");
const express = require("express");
const { randomUUID } = require("node:crypto");
const { createApp } = require("../dist/app.js");
const { dependencies } = require("../dist/upstream.js");
const { listen, request } = require("./helpers.cjs");

test("invalid and unavailable Event Service responses prevent writes", async (t) => {
  const event = express();
  event.get("/events/:id", (req, res) => {
    if (req.params.id === slowId) return;
    res.json({ success: true, data: { id: randomUUID() } });
  });
  const slowId = randomUUID();
  const { url: eventUrl, server } = await listen(t, event);
  t.after(() => server.closeAllConnections());
  const dep = dependencies({ eventUrl, notificationUrl: eventUrl, internalToken: "test", timeoutMs: 250 });
  const store = { create: () => assert.fail("should not write when the event cannot be verified") };
  const { url } = await listen(t, createApp(store, "", dep));
  const live = await request(url, "/live");
  assert.equal(live.status, 200);
  assert.equal((await live.json()).data.status, "alive");
  const metrics = await request(url, "/metrics");
  assert.equal(metrics.status, 200);
  assert.match(await metrics.text(), /eventops_http_requests_total/);
  const invalid = await request(url, "/tasks", "POST", { title: "A task", eventId: randomUUID() });
  assert.equal(invalid.status, 502);
  const timeout = await request(url, "/tasks", "POST", { title: "A task", eventId: slowId });
  assert.equal(timeout.status, 503);
});

test("rejects invalid requests and reports database outage", async (t) => {
  const store = { async checkHealth() { throw new Error("database offline"); } };
  const { url } = await listen(t, createApp(store, "", {}));
  assert.equal((await request(url, "/health")).status, 503);
  assert.equal((await request(url, "/tasks", "POST", { title: "", eventId: "bad" })).status, 400);
  assert.equal((await request(url, `/tasks/${randomUUID()}/status`, "PATCH", { status: "INVALID" })).status, 400);
});
