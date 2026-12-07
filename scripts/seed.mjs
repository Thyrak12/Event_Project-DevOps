import { randomBytes, randomUUID } from "node:crypto";

const root = new URL(process.env.EVENTOPS_TEST_URL ?? "http://127.0.0.1:8080");
if (!["localhost", "127.0.0.1", "[::1]"].includes(root.hostname)) throw new Error("The seed target must be local.");
const marker = randomUUID().slice(0, 8);
async function api(route, body, token) {
  const response = await fetch(new URL(`/api/${route}`, root), {
    method: "POST", signal: AbortSignal.timeout(10000),
    headers: { "Content-Type": "application/json", ...(token && { Authorization: `Bearer ${token}` }) },
    body: JSON.stringify(body),
  });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error?.message ?? "Seed request failed");
  return payload.data;
}
async function create(name) {
  const email = `demo-${name.toLowerCase()}-${marker}@example.test`;
  const password = randomBytes(18).toString("base64url");
  const data = await api("auth/register", { name, email, password });
  return { ...data, email, password };
}
const owner = await create("Organizer");
const member = await create("Coordinator");
const event = await api("events", {
  name: "Community Launch Day", description: "Prepare the venue and guest check-in.", location: "Main hall",
  startDate: new Date(Date.now() + 86400000).toISOString(), endDate: new Date(Date.now() + 93600000).toISOString(),
}, owner.accessToken);
await api(`events/${event.id}/members`, { userId: member.user.id, role: "MEMBER" }, owner.accessToken);
await api("tasks", { eventId: event.id, title: "Set up the registration desk", assigneeId: member.user.id, priority: "HIGH" }, owner.accessToken);
console.log(`Organizer:   ${owner.email}  ${owner.password}\nCoordinator: ${member.email}  ${member.password}`);
