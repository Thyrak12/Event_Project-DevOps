const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const { createApp } = require("../dist/app.js");
const token = "notification-test-token";

async function serve(t, store) {
  const server = createApp(store, "http://localhost:8080", token).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  return (path, options) => fetch(base + path, options);
}

async function verifyContract(request, onCreated = () => {}) {
  const recipient = `${randomUUID()}@example.test`;
  const payload = {
    recipient, message: "Prepare registration booth", type: "TASK_ASSIGNED", relatedTaskId: randomUUID(),
  };
  const post = (body, suppliedToken) => request("/notifications/internal", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Internal-Token": suppliedToken, "X-Request-ID": "task-request" },
    body: JSON.stringify(body),
  });
  assert.equal((await request("/health")).status, 200);
  assert.equal((await post(payload, "")).status, 401);
  assert.equal((await post({ ...payload, relatedTaskId: "invalid" }, token)).status, 400);
  const response = await post(payload, token);
  assert.equal(response.status, 201);
  const created = await response.json();
  onCreated(created.data.id);
  assert.equal(created.requestId, "task-request");
  assert.equal(response.headers.get("X-Request-ID"), "task-request");
  assert.equal(created.data.isRead, false);
  const location = response.headers.get("Location");
  assert.deepEqual((await (await request(location)).json()).data, created.data);
  const listPath = `/notifications?recipient=${encodeURIComponent(recipient)}&isRead=`;
  assert.equal((await (await request(listPath + "false")).json()).meta.count, 1);
  for (let attempt = 0; attempt < 2; attempt++) {
    const updated = await request(location + "/read", { method: "PATCH" });
    assert.equal(updated.status, 200);
    assert.equal((await updated.json()).data.isRead, true);
  }
  assert.equal((await (await request(listPath + "false")).json()).meta.count, 0);
  assert.equal((await (await request(listPath + "true")).json()).meta.count, 1);
  assert.equal((await request(listPath + "yes")).status, 400);
  assert.equal((await request(`/notifications/${randomUUID()}/read`, { method: "PATCH" })).status, 404);
}

module.exports = { serve, verifyContract };
