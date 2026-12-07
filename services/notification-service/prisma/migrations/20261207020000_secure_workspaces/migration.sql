ALTER TYPE "NotificationType" ADD VALUE 'TASK_REASSIGNED';
ALTER TYPE "NotificationType" ADD VALUE 'TASK_COMPLETED';
ALTER TYPE "NotificationType" ADD VALUE 'TASK_DEADLINE_REMINDER';
ALTER TYPE "NotificationType" ADD VALUE 'EVENT_INVITATION';
ALTER TABLE "Notification" ALTER COLUMN "recipient" DROP NOT NULL,
                           ALTER COLUMN "relatedTaskId" DROP NOT NULL,
                           ADD COLUMN "recipientUserId" UUID,
                           ADD COLUMN "sourceEventId" UUID,
                           ADD COLUMN "title" TEXT,
                           ADD COLUMN "referenceEntityId" UUID,
                           ADD COLUMN "eventId" UUID;
CREATE UNIQUE INDEX "Notification_sourceEventId_key" ON "Notification"("sourceEventId");
CREATE INDEX "Notification_recipientUserId_isRead_createdAt_idx" ON "Notification"("recipientUserId", "isRead", "createdAt");
