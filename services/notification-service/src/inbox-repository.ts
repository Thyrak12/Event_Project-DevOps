import { Prisma, type PrismaClient } from "../generated/client/index.js";
import { HttpError } from "@eventops/platform";

export function inboxRepository(db: PrismaClient) {
  return {
    find(id: string, recipientUserId: string) {
      return db.notification.findFirst({ where: { id, recipientUserId } });
    },
    list(recipientUserId: string, isRead?: boolean, cursor?: string) {
      return db.notification.findMany({
        where: { recipientUserId, isRead }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 50,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      });
    },
    unread(recipientUserId: string) { return db.notification.count({ where: { recipientUserId, isRead: false } }); },
    async readAll(recipientUserId: string) {
      await db.notification.updateMany({ where: { recipientUserId, isRead: false }, data: { isRead: true } });
      return this.unread(recipientUserId);
    },
    async setRead(id: string, recipientUserId: string, isRead: boolean) {
      const [updated] = await db.notification.updateManyAndReturn({ where: { id, recipientUserId }, data: { isRead } });
      if (!updated) throw new HttpError(404, "NOTIFICATION_NOT_FOUND", "Notification not found");
      return updated;
    },
    async record(data: Prisma.NotificationCreateInput & { sourceEventId: string; recipientUserId: string }) {
      try {
        const record = await db.notification.create({ data });
        return { id: record.id, recipientUserId: data.recipientUserId };
      } catch (error) {
        if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") throw error;
        const record = await db.notification.findUniqueOrThrow({ where: { sourceEventId: data.sourceEventId } });
        if (!record.recipientUserId) throw new Error("Stored notification has no recipient");
        return { id: record.id, recipientUserId: record.recipientUserId };
      }
    },
  };
}
