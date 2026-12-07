import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";

const exec = promisify(execFile);
const base = process.env.EVENTOPS_TEST_URL ?? "http://127.0.0.1:8080";
const directory = process.env.EVENTOPS_TEST_COMPOSE_DIR ?? process.cwd();
const suffix = randomUUID().slice(0, 8);
const password = `recovery-${randomUUID()}`;

async function api(path, { method = "GET", body, token } = {}) {
  const response = await fetch(`${base}/api/${path}`, {
    method, signal: AbortSignal.timeout(9000),
    headers: { ...(token && { Authorization: `Bearer ${token}` }), ...(body && { "Content-Type": "application/json" }) },
    ...(body && { body: JSON.stringify(body) }),
  });
  if (response.status === 204) return;
  const result = await response.json();
  assert.ok(response.ok, result.error?.message);
  return result.data;
}

async function user(name) {
  return api("auth/register", { method: "POST", body: { name, email: `${name.toLowerCase()}-${suffix}@example.test`, password } });
}
const owner = await user("RecoveryOwner");
const member = await user("RecoveryMember");
const event = await api("events", { method: "POST", token: owner.accessToken, body: {
  name: `Broker recovery ${suffix}`, startDate: new Date(Date.now() + 3600000).toISOString(),
  endDate: new Date(Date.now() + 7200000).toISOString(),
} });
await api(`events/${event.id}/members`, { method: "POST", token: owner.accessToken, body: { userId: member.user.id } });

let task;
try {
  await exec("docker", ["compose", "stop", "rabbitmq"], { cwd: directory, timeout: 30000 });
  ({ task } = await api("tasks", { method: "POST", token: owner.accessToken, body: {
    title: "Saved during broker outage", eventId: event.id, assigneeId: member.user.id,
  } }));
  const pending = await api("notifications", { token: member.accessToken });
  assert.ok(!pending.some((item) => item.relatedTaskId === task.id));
  assert.equal((await api(`tasks/${task.id}`, { token: owner.accessToken })).id, task.id);
} finally {
  await exec("docker", ["compose", "up", "-d", "--wait", "rabbitmq"], { cwd: directory, timeout: 65000 });
}

let notifications = [];
for (let attempt = 0; attempt < 50; attempt++) {
  notifications = (await api("notifications", { token: member.accessToken })).filter((item) => item.relatedTaskId === task.id);
  if (notifications.length > 0) break;
  await delay(600);
}
assert.equal(notifications.length, 1);
assert.equal(notifications[0].type, "TASK_ASSIGNED");
await api(`tasks/${task.id}`, { method: "DELETE", token: owner.accessToken });
await api(`events/${event.id}`, { method: "DELETE", token: owner.accessToken });
console.log("Passed broker outage recovery. The task remained available and its assignment notification arrived after RabbitMQ restarted.");
