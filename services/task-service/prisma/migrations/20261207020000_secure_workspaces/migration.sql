ALTER TYPE "TaskPriority" ADD VALUE 'URGENT';
ALTER TYPE "TaskStatus" ADD VALUE 'IN_REVIEW';
ALTER TABLE "Task" ADD COLUMN "createdBy" UUID,
                   ADD COLUMN "reminderQueuedAt" TIMESTAMPTZ(3);
CREATE INDEX "Task_dueDate_reminderQueuedAt_idx" ON "Task"("dueDate","reminderQueuedAt");
CREATE TABLE "Outbox" (
  "id" UUID PRIMARY KEY,
  "envelope" JSONB NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "publishedAt" TIMESTAMPTZ(3)
);
CREATE INDEX "Outbox_publishedAt_createdAt_idx" ON "Outbox"("publishedAt","createdAt");
