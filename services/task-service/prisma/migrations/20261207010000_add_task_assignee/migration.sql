ALTER TABLE "Task" ADD COLUMN "assigneeId" UUID;
CREATE INDEX "Task_assigneeId_idx" ON "Task"("assigneeId");
