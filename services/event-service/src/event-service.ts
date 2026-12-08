import { z } from "zod";
import { domainEvent, HttpError, internalGet, uuid } from "@eventops/platform";
import type { PrismaClient } from "@prisma/client";
import { eventRepository, eventTransaction, eventNotFound } from "./event-repository.js";
import type { eventInput, eventUpdate } from "./events.js";

const person = z.object({ id: uuid, name: z.string(), email: z.string().email() });
type Repo = ReturnType<typeof eventRepository>;
type Role = "MANAGER" | "MEMBER";
type Actor = { id: string; requestId: string };

async function access(repo: Repo, eventId: string, userId: string, owner = false) {
  const record = await repo.member(eventId, userId);
  if (!record) return eventNotFound();
  if (owner && record.role !== "OWNER") throw new HttpError(403, "OWNER_REQUIRED", "Only the event owner can make this change");
  return record;
}

export function eventsService(db: PrismaClient, authUrl: URL, secret: string) {
  const repo = eventRepository(db);
  const lookup = (id: string, requestId: string) => internalGet(authUrl, `/internal/users/${id}`, secret, requestId, person);
  return {
    async scope(userId: string) { return (await repo.scopes(userId)).map(({ eventId }) => eventId); },
    async membership(eventId: string, userId: string) {
      const member = await access(repo, eventId, userId);
      return { eventId: member.eventId, userId: member.userId, role: member.role };
    },
    async list(userId: string) {
      return (await repo.actorEvents(userId)).map(({ role, event }) => ({ ...event, role }));
    },
    async get(eventId: string, userId: string) {
      const record = await repo.visibleEvent(eventId, userId);
      if (!record) return eventNotFound();
      return { ...record.event, role: record.role };
    },
    async create(data: z.infer<typeof eventInput>, actor: Actor) {
      const profile = await lookup(actor.id, actor.requestId);
      const result = await eventTransaction(db, null, async (store) => {
        const event = await store.create({
          ...data, createdBy: actor.id,
          members: { create: { userId: actor.id, role: "OWNER", name: profile.name, email: profile.email } },
          activity: { create: { actorId: actor.id, type: "event.created", detail: data.name } },
        });
        await store.appendDomain(domainEvent("event.created", event.id, actor.id, actor.requestId, { eventName: event.name }));
        return event;
      });
      return { ...result, role: "OWNER" };
    },
    async update(eventId: string, data: z.infer<typeof eventUpdate>, actor: Actor) {
      return eventTransaction(db, eventId, async (store) => {
        await access(store, eventId, actor.id, true);
        const previous = await store.get(eventId);
        if ((data.endDate ?? previous.endDate) <= (data.startDate ?? previous.startDate)) {
          throw new HttpError(400, "INVALID_DATES", "End date must be after start date");
        }
        const event = await store.update(eventId, data);
        const detail = data.status && data.status !== previous.status ? `Status changed to ${data.status}` : "Event details updated";
        await store.appendActivity(eventId, actor.id, "event.updated", detail);
        return { ...event, role: "OWNER" };
      });
    },
    async remove(eventId: string, actor: Actor) {
      await eventTransaction(db, eventId, async (store) => {
        await access(store, eventId, actor.id, true);
        const event = await store.get(eventId);
        for (const member of await store.members(eventId)) {
          if (member.userId === actor.id) continue;
          await store.appendDomain(domainEvent("event.member.removed", eventId, actor.id, actor.requestId,
            { userId: member.userId, role: member.role, eventName: event.name, reason: "event_deleted" }));
        }
        await store.remove(eventId);
      });
    },
    async listMembers(eventId: string, actor: Actor) {
      await access(repo, eventId, actor.id);
      return repo.members(eventId);
    },
    async invite(eventId: string, userId: string, role: Role, actor: Actor) {
      await access(repo, eventId, actor.id, true);
      const profile = await lookup(userId, actor.requestId);
      return eventTransaction(db, eventId, async (store) => {
        await access(store, eventId, actor.id, true);
        const existing = await store.member(eventId, userId);
        if (existing) return { member: existing, status: 200 };
        const event = await store.get(eventId);
        const member = await store.addMember({ eventId, userId, role, name: profile.name, email: profile.email });
        await store.appendActivity(eventId, actor.id, "event.member.invited", profile.name);
        await store.appendDomain(domainEvent("event.member.invited", eventId, actor.id, actor.requestId, { userId, role, eventName: event.name }));
        return { member, status: 201 };
      });
    },
    async changeRole(eventId: string, userId: string, role: Role, actor: Actor) {
      return eventTransaction(db, eventId, async (store) => {
        await access(store, eventId, actor.id, true);
        const current = await access(store, eventId, userId);
        if (current.role === "OWNER") throw new HttpError(409, "OWNER_IMMUTABLE", "The owner role cannot be changed");
        if (current.role === role) return current;
        const updated = await store.updateRole(eventId, userId, role);
        await store.appendActivity(eventId, actor.id, "event.member.role", `${current.name} is now ${role}`);
        return updated;
      });
    },
    async removeMember(eventId: string, userId: string, actor: Actor) {
      await eventTransaction(db, eventId, async (store) => {
        await access(store, eventId, actor.id, true);
        const member = await store.member(eventId, userId);
        if (!member) return;
        if (member.role === "OWNER") throw new HttpError(409, "OWNER_IMMUTABLE", "The owner cannot be removed");
        const event = await store.get(eventId);
        await store.removeMember(eventId, userId);
        await store.appendActivity(eventId, actor.id, "event.member.removed", member.name);
        await store.appendDomain(domainEvent("event.member.removed", eventId, actor.id, actor.requestId,
          { userId, role: member.role, eventName: event.name }));
      });
    },
    async timeline(eventId: string, actor: Actor) {
      await access(repo, eventId, actor.id);
      return repo.timeline(eventId);
    },
  };
}
