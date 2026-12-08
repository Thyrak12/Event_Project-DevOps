import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";

const requireFrontend = createRequire(new URL("../frontend/package.json", import.meta.url));
const { io } = requireFrontend("socket.io-client");
const base = process.env.EVENTOPS_TEST_URL ?? "http://127.0.0.1:8080";
const run = randomUUID().slice(0, 8);
const password = `testing-${randomUUID()}`;

async function api(path, { method = "GET", session, body, status = 200, cookie } = {}) {
  const res = await fetch(`${base}/api/${path}`, {
    method, signal: AbortSignal.timeout(10000),
    headers: {
      ...(session && { Authorization: `Bearer ${session.accessToken}` }),
      ...(cookie && { Cookie: cookie }),
      ...(body && { "Content-Type": "application/json" }),
    },
    ...(body && { body: JSON.stringify(body) }),
  });
  const payload = res.status === 204 ? null : await res.json();
  assert.equal(res.status, status, `${method} ${path}: ${payload?.error?.code ?? payload?.error?.message ?? res.status}`);
  return { data: payload?.data, cookie: res.headers.getSetCookie()[0]?.split(";")[0] };
}

async function account(name) {
  const result = await api("auth/register", { method: "POST", status: 201, body: {
    name, email: `${name.toLowerCase()}-${run}@example.test`, password,
  } });
  return { ...result.data, cookie: result.cookie };
}

async function eventually(check, message, attempts = 65) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const value = await check();
    if (value) return value;
    await delay(400);
  }
  assert.fail(message);
}

function connectSession(session) {
  return io(base, { transports: ["websocket"], auth: { token: session.accessToken }, reconnection: false, timeout: 5000 });
}

await api("events", { status: 401 });
const [owner, manager, member, outsider] = await Promise.all(["Owner", "Manager", "Member", "Outsider"].map(account));
const login = await api("auth/login", { method: "POST", body: { email: owner.user.email, password } });
const first = await api("auth/refresh", { method: "POST", cookie: login.cookie });
assert.notEqual(login.cookie, first.cookie);
await api("auth/refresh", { method: "POST", cookie: login.cookie, status: 401 });
await api("auth/refresh", { method: "POST", cookie: first.cookie, status: 401 });
await api("auth/me", { session: { accessToken: "invalid" }, status: 401 });

const anonymousSocket = connectSession({ accessToken: "invalid" });
try {
  const [error] = await once(anonymousSocket, "connect_error", { signal: AbortSignal.timeout(6000) });
  assert.equal(error.message, "UNAUTHENTICATED");
} finally { anonymousSocket.close(); }

const event = (await api("events", { session: owner, method: "POST", status: 201, body: {
  name: `Release ${run}`, startDate: new Date(Date.now() + 3600000).toISOString(),
  endDate: new Date(Date.now() + 7200000).toISOString(),
} })).data;
assert.equal(event.role, "OWNER");
assert.deepEqual((await api("events", { session: outsider })).data, []);
await api(`events/${event.id}`, { session: outsider, status: 404 });
for (const [person, role] of [[manager, "MANAGER"], [member, "MEMBER"]]) {
  await api(`events/${event.id}/members`, { session: owner, method: "POST", status: 201, body: { userId: person.user.id, role } });
}
assert.equal((await api(`events/${event.id}`, { session: member })).data.role, "MEMBER");
assert.ok((await api("events", { session: member })).data.some((item) => item.id === event.id));
await api(`events/${event.id}/members`, { session: member, method: "POST", status: 403, body: { userId: outsider.user.id } });
await api(`events/${event.id}/members`, { session: manager, method: "POST", status: 403, body: { userId: outsider.user.id } });
await api(`events/${event.id}`, { session: manager, method: "DELETE", status: 403 });
assert.ok((await api(`events/${event.id}/timeline`, { session: member })).data.some((item) => item.type === "event.member.invited"));

const memberSocket = connectSession(member);
const outsiderSocket = connectSession(outsider);
const memberDeliveries = new Map();
let outsiderDeliveries = 0;
memberSocket.on("notification:new", (delivery) => memberDeliveries.set(delivery.id, delivery));
outsiderSocket.on("notification:new", () => { outsiderDeliveries += 1; });
try {
  await Promise.all([memberSocket, outsiderSocket].map((socket) => once(socket, "connect", { signal: AbortSignal.timeout(6000) })));
  const taskInput = { eventId: event.id, title: "Prepare launch", priority: "URGENT", dueDate: new Date(Date.now() + 3600000).toISOString() };
  await api("tasks", { session: manager, method: "POST", status: 409, body: { ...taskInput, assigneeId: outsider.user.id } });
  await api("tasks", { session: member, method: "POST", status: 403, body: taskInput });
  const { task } = (await api("tasks", { session: manager, method: "POST", status: 201, body: { ...taskInput, assigneeId: member.user.id } })).data;
  assert.equal(task.createdBy, manager.user.id);
  assert.equal(task.assigneeId, member.user.id);
  await api(`tasks/${task.id}`, { session: outsider, status: 404 });
  assert.equal((await api("tasks?assigneeId=me&priority=URGENT", { session: member })).data.length, 1);
  const assigned = await eventually(async () => (await api("notifications", { session: member })).data
    .find((item) => item.relatedTaskId === task.id && item.type === "TASK_ASSIGNED"), "assignment notification stored");
  await eventually(() => memberDeliveries.has(assigned.id), "assignment socket delivered");
  await api(`notifications/${assigned.id}/read`, { session: outsider, method: "PATCH", body: { isRead: true }, status: 404 });
  await api(`notifications/${assigned.id}/read`, { session: member, method: "PATCH", body: { isRead: true } });
  await api(`notifications/${assigned.id}/read`, { session: member, method: "PATCH", body: { isRead: false } });
  await api(`tasks/${task.id}`, { session: member, method: "PUT", body: { title: "Changed" }, status: 403 });
  await api(`tasks/${task.id}/status`, { session: member, method: "PATCH", body: { status: "IN_REVIEW" } });
  await eventually(async () => (await api("notifications", { session: member })).data
    .some((item) => item.relatedTaskId === task.id && item.type === "TASK_DEADLINE_REMINDER"), "deadline notification stored");
  await api(`tasks/${task.id}`, { session: manager, method: "PUT", body: { assigneeId: manager.user.id } });
  await eventually(async () => (await api("notifications", { session: manager })).data
    .some((item) => item.relatedTaskId === task.id && item.type === "TASK_REASSIGNED"), "offline reassignment stored");
  await api(`tasks/${task.id}/status`, { session: member, method: "PATCH", body: { status: "COMPLETED" }, status: 403 });
  await api(`tasks/${task.id}/status`, { session: manager, method: "PATCH", body: { status: "COMPLETED" } });
  await api(`events/${event.id}/members/${member.user.id}`, { session: owner, method: "DELETE", status: 204 });
  await api(`events/${event.id}`, { session: member, status: 404 });
  await api(`tasks/${task.id}`, { session: member, status: 404 });
  assert.deepEqual((await api("events", { session: member })).data, []);
  assert.deepEqual((await api("tasks", { session: member })).data, []);
  const removal = await eventually(async () => (await api("notifications", { session: member })).data
    .find((item) => item.eventId === event.id && item.type === "EVENT_MEMBERSHIP_REMOVED"), "membership removal stored");
  await eventually(() => memberDeliveries.get(removal.id)?.revokedEventId === event.id, "membership removal socket delivered");
  assert.equal(outsiderDeliveries, 0);
  assert.deepEqual((await api("notifications", { session: outsider })).data, []);
  await api("notifications/read-all", { session: member, method: "PATCH" });
  assert.equal((await api("notifications/unread-count", { session: member })).data.count, 0);
  await api(`events/${event.id}`, { session: owner, method: "DELETE", status: 204 });
  await api(`events/${event.id}`, { session: manager, status: 404 });
  assert.deepEqual((await api("tasks", { session: manager })).data, []);
  await eventually(async () => (await api("notifications", { session: manager })).data
    .some((item) => item.eventId === event.id && item.title === "Event deleted"), "event deletion stored for remaining members");
} finally {
  memberSocket.close();
  outsiderSocket.close();
}
console.log("Passed signed sessions, event roles, assignments, membership removal, event deletion, private Socket.IO, offline inbox, reminders, and read state.");
