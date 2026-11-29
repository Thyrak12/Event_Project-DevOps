import { NotificationType, Prisma, type PrismaClient, type Notification } from "../generated/client/index.js";
import { z } from "zod";

export const notificationId = z.string().uuid();
const recipient = z.string().trim().min(1).max(320);

export const notificationInput = z.object({
  recipient,
  message: z.string().trim().min(1).max(1000),
  type: z.nativeEnum(NotificationType),
  relatedTaskId: z.string().uuid(),
}).strict();

export const notificationFilters = z.object({
  recipient: recipient.optional(),
  isRead: z.enum(["true", "false"]).transform((value) => value === "true").optional(),
}).strict();

export interface NotificationStore {
  checkHealth(): Promise<void>;
  create(data: z.infer<typeof notificationInput>): Promise<Notification>;
  list(filters: z.infer<typeof notificationFilters>): Promise<Notification[]>;
  findById(id: string): Promise<Notification | null>;
  markRead(id: string): Promise<Notification | null>;
}

export function prismaNotificationStore(db: PrismaClient): NotificationStore {
  return {
    async checkHealth() {
      await db.$queryRaw`SELECT 1`;
    },
    create: (data) => db.notification.create({ data }),
    list: (filters) => db.notification.findMany({
      where: filters,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    }),
    findById: (id) => db.notification.findUnique({ where: { id } }),
    async markRead(id) {
      try {
        return await db.notification.update({ where: { id }, data: { isRead: true } });
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") {
          return null;
        }
        throw error;
      }
    },
  };
}
