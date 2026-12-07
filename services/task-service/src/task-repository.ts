import type { DomainEvent } from "@eventops/platform";
import { Prisma, type PrismaClient, type Task } from "../generated/client/index.js";

export function taskRepository(db: Prisma.TransactionClient) {
  return {
    find(id: string) { return db.task.findUnique({ where: { id } }); },
    list(where: Prisma.TaskWhereInput) {
      return db.task.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }] });
    },
    create(data: Prisma.TaskUncheckedCreateInput) { return db.task.create({ data }); },
    update(id: string, data: Prisma.TaskUncheckedUpdateInput) { return db.task.update({ where: { id }, data }); },
    remove(id: string) { return db.task.deleteMany({ where: { id } }); },
    append(event: DomainEvent) { return db.outbox.create({ data: { id: event.id, envelope: event } }); },
    dueForReminder() {
      return db.task.findMany({
        where: { reminderQueuedAt: null, assigneeId: { not: null }, createdBy: { not: null },
          status: { not: "COMPLETED" }, dueDate: { gt: new Date(), lte: new Date(Date.now() + 86400000) } },
        orderBy: { dueDate: "asc" }, take: 50,
      });
    },
    reserveReminder({ id, assigneeId, dueDate }: Task) {
      return db.task.updateMany({
        where: { id, assigneeId, dueDate, status: { not: "COMPLETED" }, reminderQueuedAt: null },
        data: { reminderQueuedAt: new Date() },
      });
    },
  };
}

export function taskTransaction<T>(db: PrismaClient, id: string | null, work: (store: ReturnType<typeof taskRepository>) => Promise<T>) {
  return db.$transaction(async (tx) => {
    if (id) await tx.$queryRaw`SELECT id FROM "Task" WHERE id = ${id}::uuid FOR UPDATE`;
    return work(taskRepository(tx));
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
