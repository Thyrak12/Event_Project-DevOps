import { randomBytes, scrypt as rawScrypt, timingSafeEqual } from "node:crypto";
import { HttpError, signToken, uuid, verifyToken } from "@eventops/platform";
import type { accountsRepository, Profile } from "./accounts-repository.js";

function digest(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    rawScrypt(password, salt, 64, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 ** 2 }, (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
  });
}

export async function hashPassword(password: string) {
  const salt = randomBytes(16);
  return `${salt.toString("hex")}:${(await digest(password, salt)).toString("hex")}`;
}

async function matchesPassword(password: string, stored?: string | null) {
  const [salt = "", hash = ""] = stored?.split(":") ?? [];
  const actual = await digest(password, salt ? Buffer.from(salt, "hex") : Buffer.alloc(16));
  const expected = hash ? Buffer.from(hash, "hex") : Buffer.alloc(actual.length);
  return Boolean(stored) && expected.length === actual.length && timingSafeEqual(expected, actual);
}

export function accountsService(repo: ReturnType<typeof accountsRepository>, privateKey: Buffer, publicKey: Buffer) {
  function identity(token: string) {
    const claims = verifyToken(token, publicKey, "refresh");
    return { userId: claims.sub, id: uuid.parse(claims.jti) };
  }
  function credentials(result: { user: Profile; id: string }) {
    return { user: result.user, accessToken: signToken(privateKey, result.user.id, "access"),
      refreshToken: signToken(privateKey, result.user.id, "refresh", result.id) };
  }
  return {
    async register(name: string, email: string, password: string) {
      return credentials(await repo.create(name, email, await hashPassword(password)));
    },
    async login(email: string, password: string) {
      const candidate = await repo.credentials(email);
      if (!await matchesPassword(password, candidate?.passwordHash) || !candidate) {
        throw new HttpError(401, "INVALID_CREDENTIALS", "The email or password is incorrect");
      }
      const { id, name, createdAt } = candidate;
      const session = await repo.start(id);
      return credentials({ user: { id, name, email, createdAt }, id: session.id });
    },
    async refresh(token: string) {
      const rotated = await repo.rotate(identity(token));
      return rotated ? credentials(rotated) : null;
    },
    async logout(token: string) {
      let session;
      try { session = identity(token); } catch { return; }
      await repo.revoke(session);
    },
  };
}
