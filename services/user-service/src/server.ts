import "dotenv/config";
import { createServer } from "node:http";
import type { Response } from "express";
import { z } from "zod";
import {
  actorId, assertSameOrigin, cookie, createService, finishService, HttpError, internalToken,
  ok, privateKey, publicKey, rateLimit, refreshLifetime, requireAuth, requireInternal, required, serve, uuid,
} from "@eventops/platform";
import { PrismaClient } from "../generated/client/index.js";
import { accountsRepository, type Profile } from "./accounts-repository.js";
import { accountsService } from "./accounts-service.js";

const nameInput = z.string().trim().min(1).max(200);
const emailInput = z.string().trim().email().max(320).toLowerCase();
const credentials = z.object({ email: emailInput, password: z.string().min(12).max(128) }).strict();
const registerInput = credentials.extend({ name: nameInput });
const cookieName = "eventops_refresh";

export function authApp(db: PrismaClient, privateSigningKey: Buffer, verificationKey: Buffer, serviceSecret: string) {
  const app = createService("user-service", () => db.$queryRaw`SELECT 1`);
  const repository = accountsRepository(db);
  const accounts = accountsService(repository, privateSigningKey, verificationKey);
  const auth = requireAuth(verificationKey);
  const internal = requireInternal(serviceSecret);
  const throttleCredentials = rateLimit(15, 60_000);
  const throttleRefresh = rateLimit(90, 60_000);
  const cookieOptions = {
    httpOnly: true, sameSite: "strict" as const, secure: process.env.COOKIE_SECURE === "1", path: "/api/auth",
  };

  function sendSession(res: Response, session: { user: Profile; accessToken: string; refreshToken: string }, status = 200) {
    const { user, accessToken, refreshToken } = session;
    res.cookie(cookieName, refreshToken, { ...cookieOptions, maxAge: refreshLifetime * 1000 });
    res.setHeader("Cache-Control", "no-store");
    ok(res, { user, accessToken }, status);
  }

  app.post("/auth/register", throttleCredentials, async (req, res) => {
    assertSameOrigin(req);
    const { name, email, password } = registerInput.parse(req.body);
    sendSession(res, await accounts.register(name, email, password), 201);
  });
  app.post("/auth/login", throttleCredentials, async (req, res) => {
    assertSameOrigin(req);
    const { email, password } = credentials.parse(req.body);
    sendSession(res, await accounts.login(email, password));
  });
  app.post("/auth/refresh", throttleRefresh, async (req, res) => {
    assertSameOrigin(req);
    const rotated = await accounts.refresh(cookie(req, cookieName) ?? "");
    if (!rotated) {
      res.clearCookie(cookieName, cookieOptions);
      throw new HttpError(401, "SESSION_EXPIRED", "Sign in again");
    }
    sendSession(res, rotated);
  });
  app.post("/auth/logout", async (req, res) => {
    assertSameOrigin(req);
    await accounts.logout(cookie(req, cookieName) ?? "");
    res.clearCookie(cookieName, cookieOptions).status(204).end();
  });
  app.get("/auth/me", auth, async (_req, res) => {
    const user = await repository.profile(actorId(res));
    if (!user) throw new HttpError(404, "USER_NOT_FOUND", "User not found");
    ok(res, user);
  });
  app.patch("/auth/me", auth, async (req, res) => {
    const { name } = z.object({ name: nameInput }).strict().parse(req.body);
    ok(res, await repository.rename(actorId(res), name));
  });
  app.get("/users", auth, rateLimit(40, 60_000), async (req, res) => {
    const user = await repository.findRegistered({ email: emailInput.parse(req.query.email) });
    ok(res, user ? [user] : []);
  });
  app.get("/internal/users/:id", internal, async (req, res) => {
    const user = await repository.findRegistered({ id: uuid.parse(req.params.id) });
    if (!user) throw new HttpError(404, "USER_NOT_FOUND", "User account not found");
    ok(res, user);
  });
  finishService(app);
  return app;
}

if (require.main === module) {
  required("DATABASE_URL");
  const db = new PrismaClient();
  const app = authApp(db, privateKey(), publicKey(), internalToken());
  serve("user-service", createServer(app), 3004, () => db.$disconnect());
}
