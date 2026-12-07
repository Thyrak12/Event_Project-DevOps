import { randomUUID } from "node:crypto";
import { HttpError, refreshLifetime } from "@eventops/platform";
import { Prisma, type PrismaClient } from "../generated/client/index.js";

const publicProfile = { id: true, name: true, email: true, createdAt: true } as const;
export type Profile = Prisma.UserGetPayload<{ select: typeof publicProfile }>;
export type SessionIdentity = { userId: string; id: string };

function newSession(userId: string, familyId: string = randomUUID()) {
  return { id: randomUUID(), userId, familyId, expiresAt: new Date(Date.now() + refreshLifetime * 1000) };
}

export function accountsRepository(db: PrismaClient) {
  return {
    async create(name: string, email: string, passwordHash: string) {
      const id = randomUUID();
      const session = newSession(id);
      try {
        const user = await db.user.create({
          data: { id, name, email, passwordHash, sessions: { create: {
            id: session.id, familyId: session.familyId, expiresAt: session.expiresAt,
          } } },
          select: publicProfile,
        });
        return { user, id: session.id };
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
          throw new HttpError(409, "EMAIL_EXISTS", "An account already uses this address");
        }
        throw error;
      }
    },
    credentials(email: string) {
      return db.user.findUnique({ where: { email }, select: { ...publicProfile, passwordHash: true } });
    },
    start(userId: string) {
      return db.refreshSession.create({ data: newSession(userId) });
    },
    rotate({ id, userId }: SessionIdentity) {
      return db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId}::uuid FOR UPDATE`;
        const session = await tx.refreshSession.findUnique({ where: { id }, include: { user: { select: publicProfile } } });
        if (!session || session.userId !== userId || session.expiresAt <= new Date()) return null;
        if (session.revokedAt) {
          await tx.refreshSession.updateMany({ where: { familyId: session.familyId, revokedAt: null }, data: { revokedAt: new Date() } });
          return null;
        }
        await tx.refreshSession.update({ where: { id }, data: { revokedAt: new Date() } });
        const next = await tx.refreshSession.create({ data: newSession(userId, session.familyId) });
        return { user: session.user, id: next.id };
      });
    },
    async revoke({ id, userId }: SessionIdentity) {
      await db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId}::uuid FOR UPDATE`;
        const found = await tx.refreshSession.findUnique({ where: { id } });
        if (found?.userId === userId) {
          await tx.refreshSession.updateMany({ where: { familyId: found.familyId, revokedAt: null }, data: { revokedAt: new Date() } });
        }
      });
    },
    profile(id: string) { return db.user.findUnique({ where: { id }, select: publicProfile }); },
    rename(id: string, name: string) { return db.user.update({ where: { id }, data: { name }, select: publicProfile }); },
    findRegistered(where: { id: string } | { email: string }) {
      return db.user.findFirst({ where: { ...where, passwordHash: { not: null } }, select: publicProfile });
    },
  };
}
