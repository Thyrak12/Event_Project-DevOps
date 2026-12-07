import { Prisma, type PrismaClient, type EventRole } from "@prisma/client";
import { HttpError, type DomainEvent } from "@eventops/platform";

export function eventRepository(db: Prisma.TransactionClient) {
  return {
    actorEvents(userId: string) {
      return db.eventMember.findMany({
        where: { userId }, include: { event: true }, orderBy: [{ event: { startDate: "asc" } }, { eventId: "asc" }],
      });
    },
    scopes(userId: string) {
      return db.eventMember.findMany({ where: { userId }, select: { eventId: true } });
    },
    member(eventId: string, userId: string) {
      return db.eventMember.findUnique({ where: { eventId_userId: { eventId, userId } } });
    },
    visibleEvent(eventId: string, userId: string) {
      return db.eventMember.findUnique({ where: { eventId_userId: { eventId, userId } }, include: { event: true } });
    },
    get(eventId: string) { return db.event.findUniqueOrThrow({ where: { id: eventId } }); },
    members(eventId: string) { return db.eventMember.findMany({ where: { eventId }, orderBy: [{ role: "asc" }, { name: "asc" }] }); },
    timeline(eventId: string) {
      return db.eventActivity.findMany({ where: { eventId }, take: 100, orderBy: [{ createdAt: "desc" }, { id: "desc" }] });
    },
    create(data: Prisma.EventCreateInput) { return db.event.create({ data }); },
    update(id: string, data: Prisma.EventUpdateInput) { return db.event.update({ where: { id }, data }); },
    remove(id: string) { return db.event.delete({ where: { id } }); },
    addMember(data: Prisma.EventMemberUncheckedCreateInput) { return db.eventMember.create({ data }); },
    updateRole(eventId: string, userId: string, role: EventRole) {
      return db.eventMember.update({ where: { eventId_userId: { eventId, userId } }, data: { role } });
    },
    removeMember(eventId: string, userId: string) { return db.eventMember.delete({ where: { eventId_userId: { eventId, userId } } }); },
    appendActivity(eventId: string, actorId: string, type: string, detail: string) {
      return db.eventActivity.create({ data: { eventId, actorId, type, detail } });
    },
    appendDomain(event: DomainEvent) { return db.outbox.create({ data: { id: event.id, envelope: event } }); },
  };
}

export async function eventTransaction<T>(db: PrismaClient, eventId: string | null, work: (repo: ReturnType<typeof eventRepository>) => Promise<T>) {
  return db.$transaction(async (tx) => {
    if (eventId) await tx.$queryRaw`SELECT id FROM "Event" WHERE id = ${eventId}::uuid FOR UPDATE`;
    return work(eventRepository(tx));
  });
}

export async function publishBatch(db: PrismaClient, send: (event: DomainEvent) => Promise<void>) {
  await db.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<Array<{ id: string; envelope: DomainEvent }>>`
      SELECT id, envelope FROM "Outbox" WHERE "publishedAt" IS NULL ORDER BY "createdAt", id LIMIT 10 FOR UPDATE SKIP LOCKED
    `;
    for (const row of rows) {
      await send(row.envelope);
      await tx.outbox.update({ where: { id: row.id }, data: { publishedAt: new Date() } });
    }
  }, { timeout: 12000 });
}

export function eventNotFound(): never {
  throw new HttpError(404, "EVENT_NOT_FOUND", "Event not found");
}
