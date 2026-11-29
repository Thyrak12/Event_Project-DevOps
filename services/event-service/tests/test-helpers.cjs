const assert = require("node:assert/strict");
const { once } = require("node:events");
const { createApp } = require("../dist/app.js");

const payload = {
  name: "University Tech Fair",
  startDate: "2026-12-10T02:00:00.000Z",
  endDate: "2026-12-10T10:00:00.000Z",
};

async function serve(t, store) {
  const server = createApp(store, "http://localhost:8080").listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));
  return (path, init) => fetch(`http://127.0.0.1:${server.address().port}${path}`, init);
}

function postEvent(request, body = payload) {
  return request("/events", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Request-ID": "event-test" },
    body: JSON.stringify(body),
  });
}

async function verifyCreateAndRetrieve(request) {
  const response = await postEvent(request);
  assert.equal(response.status, 201);
  assert.equal(response.headers.get("X-Request-ID"), "event-test");
  const created = await response.json();
  assert.equal(created.requestId, "event-test");
  assert.equal(created.data.name, payload.name);
  assert.equal(created.data.status, "PLANNING");
  assert.equal(created.data.startDate, payload.startDate);

  const fetched = await request(response.headers.get("Location"));
  assert.equal(fetched.status, 200);
  assert.deepEqual((await fetched.json()).data, created.data);
  return created.data.id;
}

module.exports = { payload, serve, postEvent, verifyCreateAndRetrieve };
