require("dotenv/config");
const test = require("node:test");
const { PrismaClient } = require("../generated/client/index.js");
const { prismaNotificationStore } = require("../dist/notifications.js");
const { serve, verifyContract } = require("./contract.cjs");

test("stores and updates notifications in PostgreSQL", async (t) => {
  const db = new PrismaClient();
  let id;
  t.after(async () => {
    try {
      if (id) await db.notification.deleteMany({ where: { id } });
    } finally {
      await db.$disconnect();
    }
  });
  await verifyContract(await serve(t, prismaNotificationStore(db)), (createdId) => { id = createdId; });
});
