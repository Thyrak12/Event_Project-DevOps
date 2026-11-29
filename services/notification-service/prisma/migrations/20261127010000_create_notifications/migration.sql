CREATE TYPE "NotificationType" AS ENUM ('TASK_CREATED', 'TASK_ASSIGNED', 'TASK_STATUS_CHANGED');

CREATE TABLE "Notification" (
    "id" UUID NOT NULL,
    "recipient" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "type" "NotificationType" NOT NULL,
    "relatedTaskId" UUID NOT NULL,
    "isRead" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "Notification_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "Notification" ALTER COLUMN "createdAt" SET DEFAULT CURRENT_TIMESTAMP;
CREATE INDEX "Notification_recipient_isRead_idx" ON "Notification"("recipient", "isRead");
CREATE INDEX "Notification_relatedTaskId_idx" ON "Notification"("relatedTaskId");
CREATE INDEX "Notification_createdAt_idx" ON "Notification"("createdAt");
