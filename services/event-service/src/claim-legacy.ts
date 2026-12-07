import "dotenv/config";
import { PrismaClient } from "@prisma/client";
import { configuredUrl, internalGet, internalToken, uuid } from "@eventops/platform";
import { z } from "zod";
import { eventTransaction } from "./event-repository.js";

async function claim() {
  const id = uuid.parse(process.argv[2]);
  const userId = uuid.parse(process.argv[3]);
  const profile = await internalGet(configuredUrl("AUTH_SERVICE_URL"), `/internal/users/${userId}`, internalToken(), id,
    z.object({ id: uuid, name: z.string(), email: z.string().email() }));
  if (profile.id !== userId) throw new Error("Account ID mismatch");
  const db = new PrismaClient();
  try {
    await eventTransaction(db, id, async (repo) => {
      const event = await repo.get(id);
      if (event.createdBy || (await repo.members(id)).length > 0) throw new Error("This event already has an owner or members.");
      await repo.update(id, { createdBy: userId });
      await repo.addMember({ eventId: id, userId, role: "OWNER", name: profile.name, email: profile.email });
      await repo.appendActivity(id, userId, "event.owner.migrated", profile.name);
    });
    console.log(`Restored event ${id} for account ${userId}.`);
  } finally {
    await db.$disconnect();
  }
}

void claim().catch((error: Error) => {
  console.error(error instanceof z.ZodError ? "Provide the event UUID and registered owner UUID." : error.message);
  process.exitCode = 1;
});
