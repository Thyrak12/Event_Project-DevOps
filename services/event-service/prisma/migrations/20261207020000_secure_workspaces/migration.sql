CREATE TYPE "EventRole" AS ENUM ('OWNER', 'MANAGER', 'MEMBER');
ALTER TABLE "Event" ADD COLUMN "createdBy" UUID;
CREATE TABLE "EventMember" (
  "eventId" UUID NOT NULL REFERENCES "Event"("id") ON DELETE CASCADE,
  "userId" UUID NOT NULL,
  "role" "EventRole" NOT NULL DEFAULT 'MEMBER',
  "name" TEXT NOT NULL,
  "email" TEXT NOT NULL,
  PRIMARY KEY ("eventId", "userId")
);
CREATE INDEX "EventMember_userId_idx" ON "EventMember"("userId");
CREATE TABLE "EventActivity" (
  "id" UUID PRIMARY KEY,
  "eventId" UUID NOT NULL REFERENCES "Event"("id") ON DELETE CASCADE,
  "actorId" UUID NOT NULL,
  "type" TEXT NOT NULL,
  "detail" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "EventActivity_eventId_createdAt_idx" ON "EventActivity"("eventId","createdAt");
CREATE TABLE "Outbox" (
  "id" UUID PRIMARY KEY,
  "envelope" JSONB NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "publishedAt" TIMESTAMPTZ(3)
);
CREATE INDEX "Outbox_publishedAt_createdAt_idx" ON "Outbox"("publishedAt","createdAt");
