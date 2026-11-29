import { EventStatus, Prisma, type Event, type PrismaClient } from "@prisma/client";
import { z } from "zod";

const date = z.string().datetime({ offset: true }).transform((value) => new Date(value));

export const eventId = z.string().uuid();

const eventFields = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().trim().max(4000).optional(),
  location: z.string().trim().max(300).optional(),
  startDate: date,
  endDate: date,
  status: z.nativeEnum(EventStatus).optional(),
}).strict();

export const eventUpdate = eventFields.extend({
  description: eventFields.shape.description.nullable(),
  location: eventFields.shape.location.nullable(),
}).partial().refine((data) => Object.keys(data).length > 0, "At least one field is required");

export class EventDateOrderError extends Error {}

export const eventInput = eventFields.refine(({ startDate, endDate }) => endDate > startDate, {
  path: ["endDate"],
  message: "endDate must be later than startDate",
});

export interface EventStore {
  checkHealth(): Promise<void>;
  create(data: Prisma.EventCreateInput): Promise<Event>;
  findById(id: string): Promise<Event | null>;
  list(): Promise<Event[]>;
  update(id: string, data: z.infer<typeof eventUpdate>): Promise<Event | null>;
  remove(id: string): Promise<boolean>;
}

export function prismaEventStore(db: PrismaClient): EventStore {
  return {
    async checkHealth() {
      await db.$queryRaw`SELECT 1`;
    },
    create: (data) => db.event.create({ data }),
    findById: (id) => db.event.findUnique({ where: { id } }),
    list: () => db.event.findMany({ orderBy: [{ createdAt: "desc" }, { id: "desc" }] }),
    update: (id, data) => db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Event" WHERE "id" = ${id}::uuid FOR UPDATE`;
      const event = await tx.event.findUnique({ where: { id } });
      if (!event) return null;
      if ((data.endDate ?? event.endDate) <= (data.startDate ?? event.startDate)) {
        throw new EventDateOrderError();
      }
      return tx.event.update({ where: { id }, data });
    }),
    async remove(id) {
      try {
        await db.event.delete({ where: { id } });
        return true;
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") return false;
        throw error;
      }
    },
  };
}
