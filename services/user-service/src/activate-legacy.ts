import "dotenv/config";
import { readFileSync } from "node:fs";
import { z } from "zod";
import { PrismaClient } from "../generated/client/index.js";
import { hashPassword } from "./accounts-service.js";

async function activate() {
  const email = z.string().trim().email().toLowerCase().parse(process.argv[2]);
  const password = z.string().min(12).max(128).parse(readFileSync(0, "utf8").replace(/\r?\n$/, ""));
  const db = new PrismaClient();
  try {
    const passwordHash = await hashPassword(password);
    const [user] = await db.user.updateManyAndReturn({
      where: { email, passwordHash: null }, data: { passwordHash }, select: { id: true },
    });
    if (!user) throw new Error("No passwordless profile matches that email.");
    console.log(user.id);
  } finally {
    await db.$disconnect();
  }
}

void activate().catch((error: Error) => {
  console.error(error instanceof z.ZodError ? "Provide an email and a password of at least 12 characters over standard input." : error.message);
  process.exitCode = 1;
});
